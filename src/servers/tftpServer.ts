import { randomUUID } from 'node:crypto';
import * as dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import type { Stats } from 'node:fs';
import * as fsp from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import * as path from 'node:path';
import { resolveLocalDir } from '../common/paths';
import { realPathInside, resolveInsideRoot } from './securePath';
import type { ServerAccessMode, TftpServerConfig } from './serverTypes';

export type ServerLog = (message: string) => void;

const OP_RRQ = 1;
const OP_WRQ = 2;
const OP_DATA = 3;
const OP_ACK = 4;
const OP_ERROR = 5;
const OP_OACK = 6;

export interface TftpServerStatus {
  running: boolean;
  host: string;
  port: number;
  rootDir: string;
  activeTransfers: number;
  mode: ServerAccessMode;
  allowOverwrite: boolean;
  blockSize: number;
}

interface TftpRequest {
  opcode: number;
  fileName: string;
  mode: 'octet' | 'netascii';
  options: Map<string, string>;
}

interface Negotiated {
  accepted: Array<[string, string]>;
  blockSize: number;
  timeoutMs: number;
}

interface Endpoint {
  address: string;
  port: number;
}

interface ReceivedPacket {
  msg: Buffer;
  rinfo: dgram.RemoteInfo;
}

interface TransferOptions {
  request: TftpRequest;
  client: dgram.RemoteInfo;
  config: TftpServerConfig;
  root: string;
  log: ServerLog;
  onDone: () => void;
}

class TftpTimeoutError extends Error {
  constructor() {
    super('TFTP timeout');
    this.name = 'TftpTimeoutError';
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

function uint16(value: number): Buffer {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16BE(value & 0xffff, 0);
  return buffer;
}

function buildAck(block: number): Buffer {
  return Buffer.concat([uint16(OP_ACK), uint16(block)]);
}

function buildData(block: number, data: Buffer): Buffer {
  return Buffer.concat([uint16(OP_DATA), uint16(block), data]);
}

function buildOack(options: Array<[string, string]>): Buffer {
  const chunks: Buffer[] = [uint16(OP_OACK)];
  for (const [key, value] of options) {
    chunks.push(Buffer.from(key, 'ascii'), Buffer.from([0]));
    chunks.push(Buffer.from(value, 'ascii'), Buffer.from([0]));
  }
  return Buffer.concat(chunks);
}

function buildError(code: number, message: string): Buffer {
  return Buffer.concat([
    uint16(OP_ERROR),
    uint16(code),
    Buffer.from(message, 'utf8'),
    Buffer.from([0]),
  ]);
}

function parseRequest(packet: Buffer, opcode: number): TftpRequest | undefined {
  const fileNameEnd = packet.indexOf(0, 2);
  if (fileNameEnd < 0) {
    return undefined;
  }
  const modeEnd = packet.indexOf(0, fileNameEnd + 1);
  if (modeEnd < 0) {
    return undefined;
  }
  const fileName = packet.subarray(2, fileNameEnd).toString('utf8');
  const mode = packet.subarray(fileNameEnd + 1, modeEnd).toString('ascii').toLowerCase();
  if (!fileName || fileName.length > 1024) {
    return undefined;
  }
  if (mode !== 'octet' && mode !== 'netascii') {
    return undefined;
  }
  const options = new Map<string, string>();
  let offset = modeEnd + 1;
  while (offset < packet.length) {
    const keyEnd = packet.indexOf(0, offset);
    if (keyEnd < 0) {
      break;
    }
    const valueEnd = packet.indexOf(0, keyEnd + 1);
    if (valueEnd < 0) {
      break;
    }
    const key = packet.subarray(offset, keyEnd).toString('ascii').toLowerCase();
    const value = packet.subarray(keyEnd + 1, valueEnd).toString('ascii');
    if (key) {
      options.set(key, value);
    }
    offset = valueEnd + 1;
  }
  return { opcode, fileName, mode, options };
}

function intOption(options: Map<string, string>, key: string): number | undefined {
  const raw = options.get(key);
  if (raw === undefined) {
    return undefined;
  }
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) ? value : undefined;
}

function errorFromPacket(packet: Buffer): string {
  const code = packet.length >= 4 ? packet.readUInt16BE(2) : 0;
  const text = packet.subarray(4).toString('utf8').replace(/\0+$/, '').trim();
  return `Client error ${code}: ${text || 'no details'}`;
}

function negotiate(
  request: TftpRequest,
  config: TftpServerConfig,
  fileSize?: number,
): Negotiated {
  const accepted: Array<[string, string]> = [];
  let blockSize = 512;
  let timeoutMs = clamp(config.timeoutMs, 100, 60000);

  const requestedBlockSize = intOption(request.options, 'blksize');
  if (requestedBlockSize !== undefined) {
    blockSize = clamp(requestedBlockSize, 8, clamp(config.blockSize, 8, 65464));
    accepted.push(['blksize', String(blockSize)]);
  }

  const requestedTimeout = intOption(request.options, 'timeout');
  if (requestedTimeout !== undefined) {
    const seconds = clamp(requestedTimeout, 1, 10);
    timeoutMs = seconds * 1000;
    accepted.push(['timeout', String(seconds)]);
  }

  if (request.opcode === OP_RRQ) {
    if (request.options.has('tsize') && fileSize !== undefined && request.mode === 'octet') {
      accepted.push(['tsize', String(fileSize)]);
    }
  } else {
    const requestedSize = intOption(request.options, 'tsize');
    if (request.options.has('tsize') && requestedSize !== undefined && requestedSize >= 0) {
      accepted.push(['tsize', String(requestedSize)]);
    }
  }

  return { accepted, blockSize, timeoutMs };
}

class NetasciiDecoder {
  private pendingCr = false;

  write(data: Buffer): Buffer {
    const output: number[] = [];
    for (const byte of data) {
      if (this.pendingCr) {
        this.pendingCr = false;
        if (byte === 0x0a) {
          output.push(0x0a);
          continue;
        }
        if (byte === 0x00) {
          output.push(0x0d);
          continue;
        }
        output.push(0x0d);
      }
      if (byte === 0x0d) {
        this.pendingCr = true;
      } else {
        output.push(byte);
      }
    }
    return Buffer.from(output);
  }

  end(): Buffer {
    if (!this.pendingCr) {
      return Buffer.alloc(0);
    }
    this.pendingCr = false;
    return Buffer.from([0x0d]);
  }
}

function encodeNetascii(data: Buffer): Buffer {
  const output: number[] = [];
  for (const byte of data) {
    if (byte === 0x0a) {
      output.push(0x0d, 0x0a);
    } else if (byte === 0x0d) {
      output.push(0x0d, 0x00);
    } else {
      output.push(byte);
    }
  }
  return Buffer.from(output);
}

class ServerChannel {
  private readonly socket: dgram.Socket;
  private readonly queue: ReceivedPacket[] = [];
  private waiter:
    | {
        resolve: (packet: ReceivedPacket) => void;
        reject: (error: Error) => void;
        timer: NodeJS.Timeout;
      }
    | undefined;
  private failure: Error | undefined;
  private closed = false;

  constructor(family: 'udp4' | 'udp6') {
    this.socket = dgram.createSocket(family);
    this.socket.on('message', (msg, rinfo) => {
      if (this.closed) {
        return;
      }
      const packet: ReceivedPacket = { msg, rinfo };
      if (this.waiter) {
        const waiter = this.waiter;
        this.waiter = undefined;
        clearTimeout(waiter.timer);
        waiter.resolve(packet);
      } else {
        this.queue.push(packet);
      }
    });
    this.socket.on('error', (error) => {
      this.failure = error;
      if (this.waiter) {
        const waiter = this.waiter;
        this.waiter = undefined;
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
    });
  }

  async bind(): Promise<void> {
    if (this.closed) {
      throw this.failure ?? new Error('Transfer cancelled');
    }
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const onError = (error: Error): void => {
        if (!settled) {
          settled = true;
          reject(error);
        }
      };
      this.socket.once('error', onError);
      this.socket.bind(0, () => {
        settled = true;
        this.socket.removeListener('error', onError);
        resolve();
      });
    });
  }

  send(packet: Buffer, endpoint: Endpoint): Promise<void> {
    if (this.closed) {
      return Promise.reject(this.failure ?? new Error('Transfer cancelled'));
    }
    return new Promise<void>((resolve, reject) => {
      this.socket.send(packet, endpoint.port, endpoint.address, (error) =>
        error ? reject(error) : resolve(),
      );
    });
  }

  sendError(endpoint: Endpoint, code: number, message: string): void {
    void this.send(buildError(code, message), endpoint).catch(() => undefined);
  }

  async receive(timeoutMs: number): Promise<ReceivedPacket> {
    if (this.queue.length) {
      return this.queue.shift() as ReceivedPacket;
    }
    if (this.closed) {
      throw this.failure ?? new Error('Transfer cancelled');
    }
    return new Promise<ReceivedPacket>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = undefined;
        reject(new TftpTimeoutError());
      }, timeoutMs);
      this.waiter = {
        resolve: (packet) => {
          clearTimeout(timer);
          resolve(packet);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
        timer,
      };
    });
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (this.waiter) {
      const waiter = this.waiter;
      this.waiter = undefined;
      clearTimeout(waiter.timer);
      waiter.reject(this.failure ?? new Error('Transfer cancelled'));
    }
    try {
      this.socket.close();
    } catch {
      // 尚未绑定
    }
  }
}

export class TftpServerService extends EventEmitter {
  private socket?: dgram.Socket;
  private config?: TftpServerConfig;
  private root?: string;
  private log: ServerLog = () => undefined;
  private readonly transfers = new Map<string, TftpServerTransfer>();
  private readonly keys = new Set<string>();

  get status(): TftpServerStatus {
    return {
      running: Boolean(this.socket),
      host: this.config?.host ?? '',
      port: this.config?.port ?? 0,
      rootDir: this.root ?? '',
      activeTransfers: this.transfers.size,
      mode: this.config?.mode ?? 'read-only',
      allowOverwrite: this.config?.allowOverwrite ?? false,
      blockSize: this.config?.blockSize ?? 0,
    };
  }

  async start(config: TftpServerConfig, log: ServerLog): Promise<void> {
    if (this.socket) {
      throw new Error('TFTP server is already running');
    }

    const rawRoot = resolveLocalDir(config.rootDir);
    await fsp.mkdir(rawRoot, { recursive: true });
    const rootStats = await fsp.stat(rawRoot);
    if (!rootStats.isDirectory()) {
      throw new Error(`TFTP root is not a directory: ${rawRoot}`);
    }
    const root = await fsp.realpath(rawRoot);
    const family: 'udp4' | 'udp6' = config.host.includes(':') ? 'udp6' : 'udp4';
    const socket = dgram.createSocket(family);

    socket.on('message', (msg, rinfo) => this.handleMessage(msg, rinfo));
    socket.on('error', (error) => this.log(`TFTP listener error: ${messageOf(error)}`));

    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => {
          socket.removeListener('listening', onListening);
          reject(error);
        };
        const onListening = (): void => {
          socket.removeListener('error', onError);
          resolve();
        };
        socket.once('error', onError);
        socket.once('listening', onListening);
        socket.bind(config.port, config.host);
      });
    } catch (error) {
      try {
        socket.close();
      } catch {
        // ignore
      }
      throw error;
    }

    this.socket = socket;
    this.config = { ...config };
    this.root = root;
    this.log = log;
    log(`TFTP server started: ${config.host}:${config.port}  Root: ${root}`);
    this.emit('change');
  }

  async stop(): Promise<void> {
    const socket = this.socket;
    this.socket = undefined;
    this.config = undefined;
    this.root = undefined;
    if (socket) {
      await new Promise<void>((resolve) => {
        try {
          socket.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
    for (const transfer of [...this.transfers.values()]) {
      transfer.abort();
    }
    await Promise.allSettled([...this.transfers.values()].map((transfer) => transfer.done));
    this.transfers.clear();
    this.keys.clear();
    this.emit('change');
  }

  private handleMessage(msg: Buffer, rinfo: dgram.RemoteInfo): void {
    const config = this.config;
    const root = this.root;
    if (!this.socket || !config || !root) {
      return;
    }
    if (msg.length < 4) {
      return;
    }
    const opcode = msg.readUInt16BE(0);
    if (opcode !== OP_RRQ && opcode !== OP_WRQ) {
      return;
    }

    const request = parseRequest(msg, opcode);
    if (!request) {
      this.sendListenerError(rinfo, 4, 'Illegal TFTP request');
      return;
    }
    if (this.transfers.size >= config.maxTransfers) {
      this.sendListenerError(rinfo, 0, 'Server busy');
      return;
    }

    const key = `${rinfo.address}|${rinfo.port}|${opcode}|${request.fileName}|${request.mode}`;
    if (this.keys.has(key)) {
      return;
    }
    this.keys.add(key);

    const family: 'udp4' | 'udp6' = String(rinfo.family) === 'IPv6' ? 'udp6' : 'udp4';
    try {
      const transfer = new TftpServerTransfer(
        {
          request,
          client: rinfo,
          config,
          root,
          log: this.log,
          onDone: () => {
            this.transfers.delete(key);
            this.keys.delete(key);
            this.emit('change');
          },
        },
        family,
      );
      this.transfers.set(key, transfer);
      this.emit('change');
      void transfer.done;
    } catch (error) {
      this.keys.delete(key);
      this.sendListenerError(rinfo, 0, messageOf(error));
    }
  }

  private sendListenerError(client: dgram.RemoteInfo, code: number, message: string): void {
    if (!this.socket) {
      return;
    }
    const packet = buildError(code, message);
    this.socket.send(packet, client.port, client.address, () => undefined);
  }
}

class TftpServerTransfer {
  readonly done: Promise<void>;
  private readonly channel: ServerChannel;
  private readonly opts: TransferOptions;
  private handle?: FileHandle;
  private tempPath?: string;
  private success = false;
  private aborted = false;

  constructor(opts: TransferOptions, family: 'udp4' | 'udp6' = 'udp4') {
    this.opts = opts;
    this.channel = new ServerChannel(family);
    this.done = this.runLifecycle(opts, this.channel);
  }

  private async runLifecycle(opts: TransferOptions, channel: ServerChannel): Promise<void> {
    try {
      await this.run();
    } catch (error) {
      if (!this.aborted) {
        opts.log(`TFTP transfer failed for ${opts.request.fileName}: ${messageOf(error)}`);
      }
    } finally {
      await this.cleanup();
      channel.close();
      opts.onDone();
    }
  }

  abort(): void {
    this.aborted = true;
    this.channel.close();
    if (this.handle) {
      void this.handle.close().catch(() => undefined);
      this.handle = undefined;
    }
    if (this.tempPath) {
      void fsp.unlink(this.tempPath).catch(() => undefined);
    }
  }

  private async run(): Promise<void> {
    await this.channel.bind();
    if (this.opts.request.opcode === OP_RRQ) {
      await this.readFile();
    } else {
      await this.writeFile();
    }
  }

  private async readFile(): Promise<void> {
    const request = this.opts.request;
    const local = resolveInsideRoot(this.opts.root, request.fileName);
    if (!local) {
      await this.fail(2, 'Access violation');
      return;
    }

    let stats: Stats;
    try {
      stats = await fsp.stat(local);
    } catch {
      await this.fail(1, 'File not found');
      return;
    }
    if (!stats.isFile()) {
      await this.fail(1, 'Not a regular file');
      return;
    }
    if (!(await realPathInside(this.opts.root, local))) {
      await this.fail(2, 'Access violation');
      return;
    }

    const negotiated = negotiate(request, this.opts.config, stats.size);
    this.opts.log(
      `TFTP RRQ ${this.opts.client.address}:${this.opts.client.port} "${request.fileName}" (${stats.size} bytes)`,
    );

    let opened: FileHandle | undefined;
    try {
      opened = await fsp.open(local, 'r');
    } catch {
      await this.fail(2, 'Cannot read file');
      return;
    }
    if (!opened) {
      await this.fail(2, 'Cannot read file');
      return;
    }
    const fileHandle = opened;
    this.handle = fileHandle;

    if (negotiated.accepted.length) {
      await this.sendOackAndWait(negotiated.accepted, negotiated.timeoutMs);
    }

    const netascii = request.mode === 'netascii';
    let pending = Buffer.alloc(0);
    let eof = false;
    let offset = 0;
    let block = 1;

    const fill = async (): Promise<void> => {
      while (pending.length < negotiated.blockSize && !eof) {
        const buffer = Buffer.alloc(Math.max(negotiated.blockSize * 4, 65536));
        const { bytesRead } = await fileHandle.read(buffer, 0, buffer.length, offset);
        if (bytesRead <= 0) {
          eof = true;
          break;
        }
        offset += bytesRead;
        const raw = buffer.subarray(0, bytesRead);
        pending = Buffer.concat([pending, netascii ? encodeNetascii(raw) : raw]);
      }
    };

    for (;;) {
      if (this.aborted) {
        throw new Error('Transfer cancelled');
      }
      await fill();
      const chunk = pending.subarray(0, Math.min(negotiated.blockSize, pending.length));
      pending = pending.subarray(chunk.length);
      await this.sendDataAndWaitAck(chunk, block, negotiated.timeoutMs);
      if (chunk.length < negotiated.blockSize) {
        break;
      }
      block = (block + 1) & 0xffff;
    }

    this.success = true;
    this.opts.log(
      `TFTP RRQ complete ${this.opts.client.address}:${this.opts.client.port} "${request.fileName}"`,
    );
  }

  private async writeFile(): Promise<void> {
    const request = this.opts.request;
    if (this.opts.config.mode !== 'read-write') {
      await this.fail(2, 'Write access disabled');
      return;
    }

    const target = resolveInsideRoot(this.opts.root, request.fileName);
    if (!target || target === this.opts.root) {
      await this.fail(2, 'Access violation');
      return;
    }
    const parent = path.dirname(target);
    if (!(await realPathInside(this.opts.root, parent))) {
      await this.fail(2, 'Access violation');
      return;
    }

    let existed = false;
    try {
      const existing = await fsp.lstat(target);
      if (existing.isSymbolicLink() || existing.isDirectory()) {
        await this.fail(2, 'Invalid target');
        return;
      }
      existed = true;
    } catch {
      // 文件不存在
    }
    if (existed && !this.opts.config.allowOverwrite) {
      await this.fail(6, 'File already exists');
      return;
    }

    const negotiated = negotiate(request, this.opts.config);
    const expectedSize = intOption(request.options, 'tsize');
    const temporary = path.join(parent, `.tasted-tftp-${randomUUID()}.part`);
    this.tempPath = temporary;

    let opened: FileHandle | undefined;
    try {
      opened = await fsp.open(temporary, 'w');
    } catch {
      await this.fail(3, 'Cannot write file');
      return;
    }
    if (!opened) {
      await this.fail(3, 'Cannot write file');
      return;
    }
    const fileHandle = opened;
    this.handle = fileHandle;
    this.opts.log(
      `TFTP WRQ ${this.opts.client.address}:${this.opts.client.port} "${request.fileName}"${
        expectedSize !== undefined ? ` (${expectedSize} bytes)` : ''
      }`,
    );

    const firstReply =
      negotiated.accepted.length > 0 ? buildOack(negotiated.accepted) : buildAck(0);
    await this.channel.send(firstReply, { address: this.opts.client.address, port: this.opts.client.port });

    const netascii = request.mode === 'netascii' ? new NetasciiDecoder() : undefined;
    let block = 1;
    let lastReply = firstReply;
    let total = 0;

    for (;;) {
      if (this.aborted) {
        throw new Error('Transfer cancelled');
      }
      const data = await this.receiveData(block, lastReply, negotiated.timeoutMs);
      const output = netascii ? netascii.write(data) : data;
      if (output.length) {
        await fileHandle.write(output);
      }
      total += output.length;

      if (data.length < negotiated.blockSize) {
        if (netascii) {
          const tail = netascii.end();
          if (tail.length) {
            await fileHandle.write(tail);
            total += tail.length;
          }
        }
        await fileHandle.close();
        this.handle = undefined;
        try {
          await fsp.rename(temporary, target);
        } catch (error) {
          if (!existed) {
            throw error;
          }
          await fsp.unlink(target).catch(() => undefined);
          await fsp.rename(temporary, target);
        }
        this.tempPath = undefined;
        const finalAck = buildAck(block);
        await this.channel.send(finalAck, {
          address: this.opts.client.address,
          port: this.opts.client.port,
        });
        await this.dally(block, finalAck, negotiated.timeoutMs);
        this.success = true;
        this.opts.log(
          `TFTP WRQ complete ${this.opts.client.address}:${this.opts.client.port} "${request.fileName}" (${total} bytes)`,
        );
        return;
      }

      const ack = buildAck(block);
      await this.channel.send(ack, {
        address: this.opts.client.address,
        port: this.opts.client.port,
      });
      lastReply = ack;
      block = (block + 1) & 0xffff;
    }
  }

  private async receiveClient(timeoutMs: number): Promise<ReceivedPacket> {
    for (;;) {
      const packet = await this.channel.receive(timeoutMs);
      if (
        packet.rinfo.address === this.opts.client.address &&
        packet.rinfo.port === this.opts.client.port
      ) {
        return packet;
      }
      this.channel.sendError(
        { address: packet.rinfo.address, port: packet.rinfo.port },
        5,
        'Unknown transfer ID',
      );
    }
  }

  private async sendOackAndWait(options: Array<[string, string]>, timeoutMs: number): Promise<void> {
    const packet = buildOack(options);
    const endpoint = { address: this.opts.client.address, port: this.opts.client.port };
    let attempts = this.opts.config.retries;

    for (;;) {
      await this.channel.send(packet, endpoint);
      for (;;) {
        let received: ReceivedPacket;
        try {
          received = await this.receiveClient(timeoutMs);
        } catch (error) {
          if (error instanceof TftpTimeoutError) {
            if (attempts-- <= 0) {
              throw new Error('Timed out waiting for ACK of OACK');
            }
            break;
          }
          throw error;
        }
        const opcode = received.msg.length >= 2 ? received.msg.readUInt16BE(0) : -1;
        if (opcode === OP_ERROR) {
          throw new Error(errorFromPacket(received.msg));
        }
        if (opcode === OP_ACK && received.msg.length >= 4 && received.msg.readUInt16BE(2) === 0) {
          return;
        }
      }
    }
  }

  private async sendDataAndWaitAck(data: Buffer, block: number, timeoutMs: number): Promise<void> {
    const packet = buildData(block, data);
    const endpoint = { address: this.opts.client.address, port: this.opts.client.port };
    let attempts = this.opts.config.retries;

    for (;;) {
      await this.channel.send(packet, endpoint);
      for (;;) {
        let received: ReceivedPacket;
        try {
          received = await this.receiveClient(timeoutMs);
        } catch (error) {
          if (error instanceof TftpTimeoutError) {
            if (attempts-- <= 0) {
              throw new Error(`Timed out waiting for ACK ${block}`);
            }
            break;
          }
          throw error;
        }
        const opcode = received.msg.length >= 2 ? received.msg.readUInt16BE(0) : -1;
        if (opcode === OP_ERROR) {
          throw new Error(errorFromPacket(received.msg));
        }
        if (opcode === OP_ACK && received.msg.length >= 4) {
          const ack = received.msg.readUInt16BE(2);
          if (ack === block) {
            return;
          }
          if (ack === ((block - 1) & 0xffff)) {
            continue;
          }
        }
      }
    }
  }

  private async receiveData(expected: number, lastReply: Buffer, timeoutMs: number): Promise<Buffer> {
    const endpoint = { address: this.opts.client.address, port: this.opts.client.port };
    let attempts = this.opts.config.retries;

    for (;;) {
      try {
        const received = await this.receiveClient(timeoutMs);
        const opcode = received.msg.length >= 2 ? received.msg.readUInt16BE(0) : -1;
        if (opcode === OP_ERROR) {
          throw new Error(errorFromPacket(received.msg));
        }
        if (opcode === OP_DATA && received.msg.length >= 4) {
          const block = received.msg.readUInt16BE(2);
          if (block === expected) {
            return received.msg.subarray(4);
          }
          if (block === ((expected - 1) & 0xffff)) {
            await this.channel.send(buildAck(block), endpoint);
            continue;
          }
        }
      } catch (error) {
        if (error instanceof TftpTimeoutError) {
          if (attempts-- <= 0) {
            throw new Error(`Timed out waiting for DATA ${expected}`);
          }
          await this.channel.send(lastReply, endpoint);
          continue;
        }
        throw error;
      }
    }
  }

  private async dally(block: number, ack: Buffer, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + Math.min(Math.max(timeoutMs, 250), 5000);
    const endpoint = { address: this.opts.client.address, port: this.opts.client.port };
    while (Date.now() < deadline) {
      try {
        const received = await this.receiveClient(Math.max(50, deadline - Date.now()));
        const opcode = received.msg.length >= 2 ? received.msg.readUInt16BE(0) : -1;
        if (opcode === OP_ERROR) {
          return;
        }
        if (opcode === OP_DATA && received.msg.length >= 4 && received.msg.readUInt16BE(2) === block) {
          await this.channel.send(ack, endpoint);
        }
      } catch (error) {
        if (!(error instanceof TftpTimeoutError)) {
          throw error;
        }
      }
    }
  }

  private async fail(code: number, message: string): Promise<void> {
    try {
      await this.channel.send(
        buildError(code, message),
        { address: this.opts.client.address, port: this.opts.client.port },
      );
    } catch {
      // ignore
    }
  }

  private async cleanup(): Promise<void> {
    if (this.handle) {
      await this.handle.close().catch(() => undefined);
      this.handle = undefined;
    }
    if (!this.success && this.tempPath) {
      await fsp.unlink(this.tempPath).catch(() => undefined);
      this.tempPath = undefined;
    }
  }
}
