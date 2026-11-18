import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { resolveLocalDir } from '../common/paths';
import type { FtpServerConfig, ServerAccessMode } from './serverTypes';
import { realPathInside, resolveInsideRoot } from './securePath';

export type ServerLog = (message: string) => void;

export interface FtpServerStatus {
  running: boolean;
  host: string;
  port: number;
  rootDir: string;
  user: string;
  allowAnonymous: boolean;
  mode: ServerAccessMode;
  maxConnections: number;
  connections: number;
  logins: number;
}

interface ActiveFtpServer {
  config: FtpServerConfig;
  root: string;
  pasvHost: string;
  password: string;
}

interface SessionOptions {
  config: FtpServerConfig;
  root: string;
  pasvHost: string;
  password: string;
  log: ServerLog;
  onLogin: () => void;
  onClose: (session: FtpSession) => void;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const WRITE_COMMANDS = new Set([
  'STOR',
  'APPE',
  'DELE',
  'RNFR',
  'RNTO',
  'MKD',
  'XMKD',
  'RMD',
  'XRMD',
]);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function detectLanIPv4(): string | undefined {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (String(entry.family) === 'IPv4' && !entry.internal) {
        return entry.address;
      }
    }
  }
  return undefined;
}

function choosePasvHost(config: FtpServerConfig): string {
  const configured = config.pasvHost.trim();
  if (net.isIPv4(configured)) {
    return configured;
  }
  if (config.host === '127.0.0.1' || config.host === 'localhost') {
    return '127.0.0.1';
  }
  if (net.isIPv4(config.host) && config.host !== '0.0.0.0') {
    return config.host;
  }
  return detectLanIPv4() ?? '127.0.0.1';
}

function modeString(stats: fs.Stats): string {
  const type = stats.isDirectory() ? 'd' : stats.isSymbolicLink() ? 'l' : '-';
  const mode = stats.mode;
  const read = (bit: number, char: string): string => ((mode & bit) !== 0 ? char : '-');
  return (
    type +
    read(0o400, 'r') +
    read(0o200, 'w') +
    read(0o100, 'x') +
    read(0o040, 'r') +
    read(0o020, 'w') +
    read(0o010, 'x') +
    read(0o004, 'r') +
    read(0o002, 'w') +
    read(0o001, 'x')
  );
}

function formatListDate(date: Date): string {
  const recent = Math.abs(Date.now() - date.getTime()) < 180 * 24 * 60 * 60 * 1000;
  const day = String(date.getDate()).padStart(2, ' ');
  const stamp = recent ? `${pad2(date.getHours())}:${pad2(date.getMinutes())}` : String(date.getFullYear());
  return `${MONTHS[date.getMonth()]} ${day} ${stamp}`;
}

function formatMlsdDate(date: Date): string {
  return (
    `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}` +
    `${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}`
  );
}

function listLine(name: string, stats: fs.Stats): string {
  return `${modeString(stats)} 1 tasted tasted ${stats.size} ${formatListDate(stats.mtime)} ${name}`;
}

function mlsdLine(name: string, stats: fs.Stats): string {
  const type = stats.isDirectory() ? 'dir' : 'file';
  return `type=${type};size=${stats.size};modify=${formatMlsdDate(stats.mtime)}; ${name}`;
}

function safeListName(name: string): string {
  return name.replace(/[\r\n]/g, ' ');
}

function escapeQuotes(text: string): string {
  return text.replace(/"/g, '""');
}

function listenOnce(server: net.Server, port: number, host: string): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.removeListener('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.removeListener('error', onError);
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Unable to determine passive listener port'));
        return;
      }
      resolve(address.port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

async function listenPassive(
  server: net.Server,
  host: string,
  minimum: number,
  maximum: number,
): Promise<number> {
  if (minimum > 0 && maximum >= minimum) {
    let lastError: Error | undefined;
    const upper = Math.min(maximum, minimum + 50);
    for (let port = minimum; port <= upper; port += 1) {
      try {
        return await listenOnce(server, port, host);
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
          throw error;
        }
      }
    }
    if (lastError) {
      throw lastError;
    }
  }
  return listenOnce(server, 0, host);
}

function connectSocket(host: string, port: number, timeoutMs = 15000): Promise<net.Socket> {
  return new Promise<net.Socket>((resolve, reject) => {
    const socket = net.connect({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Connection timed out'));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    });
  });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Data connection timed out')), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export class FtpServerService extends EventEmitter {
  private server?: net.Server;
  private active?: ActiveFtpServer;
  private readonly sessions = new Set<FtpSession>();
  private logins = 0;

  get status(): FtpServerStatus {
    const active = this.active;
    return {
      running: Boolean(this.server && active),
      host: active?.config.host ?? '',
      port: active?.config.port ?? 0,
      rootDir: active?.root ?? '',
      user: active?.config.user ?? '',
      allowAnonymous: active?.config.allowAnonymous ?? false,
      mode: active?.config.mode ?? 'read-write',
      maxConnections: active?.config.maxConnections ?? 0,
      connections: this.sessions.size,
      logins: this.logins,
    };
  }

  async start(config: FtpServerConfig, password: string, log: ServerLog): Promise<void> {
    if (this.server) {
      throw new Error('FTP server is already running');
    }

    const rawRoot = resolveLocalDir(config.rootDir);
    await fs.promises.mkdir(rawRoot, { recursive: true });
    const rootStats = await fs.promises.stat(rawRoot);
    if (!rootStats.isDirectory()) {
      throw new Error(`FTP root is not a directory: ${rawRoot}`);
    }
    const root = await fs.promises.realpath(rawRoot);
    const pasvHost = choosePasvHost(config);

    const maxConnections = Math.max(1, config.maxConnections);
    const server = net.createServer({ allowHalfOpen: false }, (socket) => {
      if (this.sessions.size >= maxConnections) {
        socket.end('421 Too many connections.\r\n');
        return;
      }
      const session = new FtpSession(socket, {
        config,
        root,
        pasvHost,
        password,
        log,
        onLogin: () => {
          this.logins += 1;
          this.emit('change');
        },
        onClose: (closedSession) => {
          this.sessions.delete(closedSession);
          this.emit('change');
        },
      });
      this.sessions.add(session);
      session.start();
      this.emit('change');
    });

    server.on('error', (error) => log(`FTP server error: ${messageOf(error)}`));

    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => {
          server.removeListener('listening', onListening);
          reject(error);
        };
        const onListening = (): void => {
          server.removeListener('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(config.port, config.host);
      });
    } catch (error) {
      try {
        server.close();
      } catch {
        // ignore
      }
      throw error;
    }

    this.server = server;
    this.active = { config: { ...config }, root, pasvHost, password };
    log(`FTP server started: ftp://${config.host}:${config.port}  Root: ${root}`);
    this.emit('change');
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.active = undefined;
    if (server) {
      const closed = new Promise<void>((resolve) => {
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
      });
      for (const session of [...this.sessions]) {
        session.destroy();
      }
      await closed;
    }
    this.sessions.clear();
    this.emit('change');
  }
}

class FtpSession {
  private readonly socket: net.Socket;
  private readonly opts: SessionOptions;
  private buffer = '';
  private authenticated = false;
  private username = '';
  private cwd = '/';
  private type: 'I' | 'A' = 'I';
  private restOffset = 0;
  private renameFrom?: string;
  private closed = false;
  private commandQueue: Promise<void> = Promise.resolve();
  private idleTimer?: NodeJS.Timeout;
  private pasvServer?: net.Server;
  private pasvSocketPromise?: Promise<net.Socket>;
  private pasvResolve?: (socket: net.Socket) => void;
  private pasvReject?: (error: Error) => void;
  private pasvTimer?: NodeJS.Timeout;
  private acceptedDataSocket?: net.Socket;
  private dataSocket?: net.Socket;
  private activeEndpoint?: { host: string; port: number };
  private transferAbort?: () => void;

  constructor(socket: net.Socket, opts: SessionOptions) {
    this.socket = socket;
    this.opts = opts;
  }

  private get idleTimeoutMs(): number {
    return Math.max(30, this.opts.config.idleTimeoutSeconds) * 1000;
  }

  private get dataTimeoutMs(): number {
    return Math.max(5, this.opts.config.dataTimeoutSeconds) * 1000;
  }

  private get passiveTimeoutMs(): number {
    return Math.max(5, this.opts.config.passiveTimeoutSeconds) * 1000;
  }

  start(): void {
    this.socket.setEncoding('utf8');
    this.socket.setNoDelay(true);
    this.socket.on('data', (chunk: string) => this.onData(chunk));
    this.socket.on('error', () => this.cleanup());
    this.socket.on('close', () => this.cleanup());
    this.resetIdle();
    this.reply(220, 'Tasted FTP Server ready');
    this.opts.log(`FTP connection: ${this.socket.remoteAddress ?? '?'}:${this.socket.remotePort ?? 0}`);
  }

  destroy(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.disposeResources();
    try {
      this.socket.end('421 Service not available, closing control connection.\r\n');
    } catch {
      // ignore
    }
    setTimeout(() => this.socket.destroy(), 250).unref();
    this.opts.onClose(this);
  }

  private cleanup(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.disposeResources();
    this.opts.onClose(this);
  }

  private disposeResources(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    this.abortTransfer();
    void this.closePassive();
    this.destroyDataSocket();
    this.renameFrom = undefined;
  }

  private resetIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }
    const timer = setTimeout(() => {
      if (this.transferAbort || this.acceptedDataSocket || this.pasvServer) {
        this.resetIdle();
        return;
      }
      this.destroy();
    }, this.idleTimeoutMs);
    timer.unref();
    this.idleTimer = timer;
  }

  private reply(code: number, text: string): void {
    if (this.closed) {
      return;
    }
    try {
      this.socket.write(`${code} ${text}\r\n`);
    } catch {
      // ignore
    }
  }

  private replyRaw(line: string): void {
    if (this.closed) {
      return;
    }
    try {
      this.socket.write(`${line}\r\n`);
    } catch {
      // ignore
    }
  }

  private onData(chunk: string): void {
    if (this.closed) {
      return;
    }
    this.resetIdle();
    this.buffer += chunk;
    if (this.buffer.length > 64 * 1024) {
      this.reply(500, 'Command line too long');
      this.destroy();
      return;
    }

    for (;;) {
      const newline = this.buffer.indexOf('\n');
      if (newline < 0) {
        break;
      }
      let line = this.buffer.slice(0, newline).replace(/\0/g, '');
      this.buffer = this.buffer.slice(newline + 1);
      if (line.endsWith('\r')) {
        line = line.slice(0, -1);
      }
      if (!line.trim()) {
        continue;
      }
      const space = line.indexOf(' ');
      const command = (space < 0 ? line : line.slice(0, space)).toUpperCase();

      if (command === 'QUIT') {
        this.quit();
        return;
      }
      if (command === 'ABOR') {
        this.abortTransfer();
        this.reply(226, 'Abort successful');
        continue;
      }

      this.commandQueue = this.commandQueue
        .then(() => this.handleCommand(line))
        .catch((error) => {
          this.reply(451, `Requested action aborted: ${messageOf(error)}`);
          this.opts.log(`FTP command error (${command}): ${messageOf(error)}`);
        });
    }
  }

  private async handleCommand(line: string): Promise<void> {
    if (this.closed) {
      return;
    }
    const space = line.indexOf(' ');
    const command = (space < 0 ? line : line.slice(0, space)).toUpperCase();
    const argument = space < 0 ? '' : line.slice(space + 1).trim();

    if (this.requiresLogin(command) && !this.authenticated) {
      this.reply(530, 'Please login with USER and PASS');
      return;
    }

    if (this.opts.config.mode === 'read-only' && WRITE_COMMANDS.has(command)) {
      this.reply(550, 'Server is in read-only mode');
      return;
    }

    switch (command) {
      case 'USER':
        this.authenticated = false;
        this.username = argument;
        this.cwd = '/';
        this.reply(331, 'Password required');
        return;
      case 'PASS':
        this.login(argument);
        return;
      case 'SYST':
        this.reply(215, 'UNIX Type: L8');
        return;
      case 'FEAT':
        this.sendFeatures();
        return;
      case 'OPTS':
        if (/^UTF8(\s+ON)?$/i.test(argument)) {
          this.reply(200, 'UTF8 mode enabled');
        } else {
          this.reply(501, 'Option not supported');
        }
        return;
      case 'CLNT':
        this.reply(200, 'Client noted');
        return;
      case 'TYPE':
        this.setType(argument);
        return;
      case 'MODE':
        this.reply(argument.toUpperCase().startsWith('S') ? 200 : 504, 'Transfer mode');
        return;
      case 'STRU':
        this.reply(argument.toUpperCase().startsWith('F') ? 200 : 504, 'File structure');
        return;
      case 'NOOP':
        this.reply(200, 'NOOP ok');
        return;
      case 'PWD':
      case 'XPWD':
        this.reply(257, `"${escapeQuotes(this.cwd)}" is the current directory`);
        return;
      case 'CWD':
        await this.changeDir(argument);
        return;
      case 'CDUP':
      case 'XCUP':
        await this.changeDir('..');
        return;
      case 'PASV':
        await this.enterPassive(false);
        return;
      case 'EPSV':
        await this.enterPassive(true);
        return;
      case 'PORT':
        await this.setPort(argument);
        return;
      case 'EPRT':
        await this.setEprt(argument);
        return;
      case 'LIST':
        await this.list(argument, 'list');
        return;
      case 'NLST':
        await this.list(argument, 'nlst');
        return;
      case 'MLSD':
        await this.list(argument, 'mlsd');
        return;
      case 'RETR':
        await this.retrieve(argument);
        return;
      case 'STOR':
        await this.store(argument, false);
        return;
      case 'APPE':
        await this.store(argument, true);
        return;
      case 'SIZE':
        await this.size(argument);
        return;
      case 'DELE':
        await this.removeFile(argument);
        return;
      case 'RNFR':
        await this.renameFromCmd(argument);
        return;
      case 'RNTO':
        await this.renameToCmd(argument);
        return;
      case 'MKD':
      case 'XMKD':
        await this.makeDir(argument);
        return;
      case 'RMD':
      case 'XRMD':
        await this.removeDir(argument);
        return;
      case 'REST':
        this.setRest(argument);
        return;
      case 'ALLO':
        this.reply(202, 'ALLO not needed');
        return;
      case 'HELP':
        this.reply(214, 'Commands supported');
        return;
      case 'AUTH':
      case 'PBSZ':
      case 'PROT':
        this.reply(502, 'TLS is not supported by this server');
        return;
      case 'QUIT':
        this.quit();
        return;
      default:
        this.reply(502, `Command not implemented: ${command}`);
        return;
    }
  }

  private requiresLogin(command: string): boolean {
    return !['USER', 'PASS', 'QUIT', 'NOOP', 'SYST', 'FEAT', 'OPTS', 'AUTH', 'HELP', 'CLNT'].includes(
      command,
    );
  }

  private login(password: string): void {
    const anonymous = this.opts.config.allowAnonymous && this.username.toLowerCase() === 'anonymous';
    const passwordMatches = Boolean(this.opts.password) && password === this.opts.password;
    const authorized = anonymous || (this.username === this.opts.config.user && passwordMatches);
    if (!authorized) {
      this.opts.log(`FTP login failed: ${this.username || '(empty)'}@${this.socket.remoteAddress ?? '?'}`);
      this.reply(530, 'Invalid username or password');
      return;
    }
    this.authenticated = true;
    this.cwd = '/';
    this.opts.log(`FTP login successful: ${this.username}@${this.socket.remoteAddress ?? '?'}`);
    this.opts.onLogin();
    this.reply(230, 'Login successful');
  }

  private sendFeatures(): void {
    this.replyRaw('211-Features:');
    for (const feature of [' UTF8', ' MLSD', ' SIZE', ' REST STREAM', ' EPSV', ' PASV']) {
      this.replyRaw(feature);
    }
    this.replyRaw('211 End');
  }

  private setType(argument: string): void {
    const value = argument.toUpperCase();
    if (value.startsWith('A')) {
      this.type = 'A';
      this.reply(200, 'Type set to A');
    } else if (value.startsWith('I') || value.startsWith('L')) {
      this.type = 'I';
      this.reply(200, 'Type set to I');
    } else {
      this.reply(504, 'Type not supported');
    }
  }

  private setRest(argument: string): void {
    const value = Number(argument);
    if (!Number.isInteger(value) || value < 0) {
      this.reply(501, 'Invalid REST offset');
      return;
    }
    this.restOffset = value;
    this.reply(350, 'Restart position accepted');
  }

  private async changeDir(argument: string): Promise<void> {
    const ftpPath = this.absoluteFtpPath(argument);
    const local = resolveInsideRoot(this.opts.root, ftpPath);
    if (!local) {
      this.reply(550, 'Invalid path');
      return;
    }
    try {
      const stats = await fs.promises.stat(local);
      if (!stats.isDirectory()) {
        this.reply(550, 'Not a directory');
        return;
      }
      if (!(await realPathInside(this.opts.root, local))) {
        this.reply(550, 'Invalid path');
        return;
      }
    } catch {
      this.reply(550, 'Directory not found');
      return;
    }
    this.cwd = ftpPath;
    this.reply(250, 'Directory changed');
  }

  private absoluteFtpPath(argument: string): string {
    const raw = (argument || '').replace(/\\/g, '/').trim();
    if (!raw) {
      return this.cwd;
    }
    const combined = raw.startsWith('/') ? raw : `${this.cwd.replace(/\/+$/, '')}/${raw}`;
    const normalized = path.posix.normalize(`/${combined.replace(/^\/+/, '')}`);
    return normalized || '/';
  }

  private async enterPassive(extended: boolean): Promise<void> {
    await this.closePassive();
    this.destroyDataSocket();

    const server = net.createServer();
    this.pasvServer = server;
    const socketPromise = new Promise<net.Socket>((resolve, reject) => {
      this.pasvResolve = resolve;
      this.pasvReject = reject;
    });
    socketPromise.catch(() => undefined);
    this.pasvSocketPromise = socketPromise;

    server.on('connection', (socket) => {
      const resolve = this.pasvResolve;
      this.pasvResolve = undefined;
      this.pasvReject = undefined;
      if (!resolve || this.closed) {
        socket.destroy();
        return;
      }
      if (this.pasvTimer) {
        clearTimeout(this.pasvTimer);
        this.pasvTimer = undefined;
      }
      this.acceptedDataSocket = socket;
      socket.pause();
      socket.setNoDelay(true);
      socket.setTimeout(this.dataTimeoutMs, () => socket.destroy());
      socket.once('close', () => {
        if (this.acceptedDataSocket === socket) {
          this.acceptedDataSocket = undefined;
        }
      });
      resolve(socket);
    });

    let port: number;
    try {
      port = await listenPassive(
        server,
        this.opts.config.host,
        this.opts.config.pasvMin,
        this.opts.config.pasvMax,
      );
    } catch (error) {
      await this.closePassive();
      this.reply(425, `Cannot open passive port: ${messageOf(error)}`);
      return;
    }

    const passiveTimer = setTimeout(() => {
      this.pasvTimer = undefined;
      this.rejectPassive(new Error('Data connection timed out'));
      void this.closePassive();
    }, this.passiveTimeoutMs);
    passiveTimer.unref();
    this.pasvTimer = passiveTimer;

    if (extended) {
      this.reply(229, `Entering Extended Passive Mode (|||${port}|)`);
      return;
    }

    const address = this.pasvAddress();
    if (!address) {
      this.reply(522, 'Network protocol not supported, use EPSV');
      await this.closePassive();
      return;
    }
    const octets = address.split('.').map(Number);
    if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value))) {
      this.reply(425, 'Invalid passive address');
      await this.closePassive();
      return;
    }
    this.reply(
      227,
      `Entering Passive Mode (${octets.join(',')},${Math.floor(port / 256)},${port % 256}).`,
    );
  }

  private pasvAddress(): string | undefined {
    const localAddress = this.socket.localAddress;
    if (localAddress && net.isIP(localAddress) === 6) {
      return undefined;
    }
    const remote = this.socket.remoteAddress ?? '';
    if (remote === '127.0.0.1' || remote.startsWith('::ffff:127.')) {
      return '127.0.0.1';
    }
    const configured = this.opts.pasvHost;
    if (net.isIPv4(configured)) {
      return configured;
    }
    const bindHost = this.opts.config.host;
    if (net.isIPv4(bindHost) && bindHost !== '0.0.0.0') {
      return bindHost;
    }
    if (localAddress && net.isIPv4(localAddress) && localAddress !== '0.0.0.0') {
      return localAddress;
    }
    return '127.0.0.1';
  }

  private rejectPassive(error: Error): void {
    const reject = this.pasvReject;
    this.pasvReject = undefined;
    this.pasvResolve = undefined;
    if (reject) {
      reject(error);
    }
  }

  private async closePassive(): Promise<void> {
    if (this.pasvTimer) {
      clearTimeout(this.pasvTimer);
      this.pasvTimer = undefined;
    }
    const server = this.pasvServer;
    this.pasvServer = undefined;
    const reject = this.pasvReject;
    this.pasvResolve = undefined;
    this.pasvReject = undefined;
    this.pasvSocketPromise = undefined;
    if (reject) {
      reject(new Error('Passive data connection closed'));
    }
    if (this.acceptedDataSocket) {
      this.acceptedDataSocket.destroy();
      this.acceptedDataSocket = undefined;
    }
    if (server) {
      // 不等待 close 回调：已接受的 data socket 仍属于该 server，
      // 若等待其关闭会阻塞即将开始的传输。
      try {
        server.close();
      } catch {
        // ignore
      }
    }
  }

  private destroyDataSocket(): void {
    if (this.dataSocket) {
      this.dataSocket.destroy();
      this.dataSocket = undefined;
    }
    if (this.acceptedDataSocket) {
      this.acceptedDataSocket.destroy();
      this.acceptedDataSocket = undefined;
    }
  }

  private async acquireDataSocket(): Promise<net.Socket | undefined> {
    if (this.activeEndpoint) {
      try {
        const socket = await connectSocket(
          this.activeEndpoint.host,
          this.activeEndpoint.port,
          this.dataTimeoutMs,
        );
        socket.setNoDelay(true);
        socket.setTimeout(this.dataTimeoutMs, () => socket.destroy());
        this.dataSocket = socket;
        return socket;
      } catch (error) {
        this.reply(425, `Cannot open active data connection: ${messageOf(error)}`);
        return undefined;
      }
    }

    const promise = this.pasvSocketPromise;
    if (!promise) {
      this.reply(425, 'Use PASV or EPSV first');
      return undefined;
    }

    try {
      const socket = await withTimeout(promise, this.dataTimeoutMs);
      if (this.acceptedDataSocket === socket) {
        this.acceptedDataSocket = undefined;
      }
      socket.setNoDelay(true);
      socket.setTimeout(this.dataTimeoutMs, () => socket.destroy());
      this.dataSocket = socket;
      return socket;
    } catch (error) {
      this.reply(425, `Data connection failed: ${messageOf(error)}`);
      return undefined;
    } finally {
      await this.closePassive();
    }
  }

  private async setPort(argument: string): Promise<void> {
    const parts = argument.split(',').map((value) => Number(value));
    if (parts.length !== 6 || parts.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
      this.reply(501, 'Invalid PORT command');
      return;
    }
    const host = parts.slice(0, 4).join('.');
    const port = parts[4] * 256 + parts[5];
    if (port === 0) {
      this.reply(501, 'Invalid PORT port');
      return;
    }
    if (!this.isControlPeer(host)) {
      this.reply(501, 'PORT address does not match control connection');
      return;
    }
    await this.closePassive();
    this.activeEndpoint = { host, port };
    this.reply(200, 'PORT command successful');
  }

  private async setEprt(argument: string): Promise<void> {
    const parts = argument.split('|');
    if (parts.length < 4) {
      this.reply(501, 'Invalid EPRT command');
      return;
    }
    const protocol = Number(parts[1]);
    const host = parts[2];
    const port = Number(parts[3]);
    if ((protocol !== 1 && protocol !== 2) || !host || !Number.isInteger(port) || port <= 0 || port > 65535) {
      this.reply(501, 'Invalid EPRT command');
      return;
    }
    if (!this.isControlPeer(host)) {
      this.reply(501, 'EPRT address does not match control connection');
      return;
    }
    await this.closePassive();
    this.activeEndpoint = { host, port };
    this.reply(200, 'EPRT command successful');
  }

  private isControlPeer(host: string): boolean {
    const remote = this.socket.remoteAddress ?? '';
    const normalize = (value: string): string => (value.startsWith('::ffff:') ? value.slice(7) : value);
    const candidate = normalize(host);
    return candidate === normalize(remote) || candidate === remote;
  }

  private async list(argument: string, style: 'list' | 'nlst' | 'mlsd'): Promise<void> {
    const payload = await this.buildListing(argument, style);
    if (payload === undefined) {
      return;
    }
    const data = await this.acquireDataSocket();
    if (!data) {
      return;
    }
    this.reply(150, 'Opening data connection for directory listing');
    await this.sendDataPayload(data, payload);
  }

  private async sendDataPayload(data: net.Socket, payload: string): Promise<void> {
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = (code: number, text: string): void => {
        if (done) {
          return;
        }
        done = true;
        this.dataSocket = undefined;
        data.destroy();
        this.reply(code, text);
        resolve();
      };
      data.once('error', () => finish(426, 'Data connection error'));
      data.once('close', () => {
        if (!done) {
          finish(426, 'Data connection closed');
        }
      });
      data.end(payload, 'utf8', () => finish(226, 'Transfer complete'));
    });
  }

  private async buildListing(argument: string, style: 'list' | 'nlst' | 'mlsd'): Promise<string | undefined> {
    let targetArg = argument.trim();
    if (style === 'list') {
      while (targetArg.startsWith('-')) {
        const space = targetArg.indexOf(' ');
        if (space < 0) {
          targetArg = '';
          break;
        }
        targetArg = targetArg.slice(space + 1).trim();
      }
    }

    const ftpPath = this.absoluteFtpPath(targetArg);
    const local = resolveInsideRoot(this.opts.root, ftpPath);
    if (!local) {
      this.reply(550, 'Invalid path');
      return undefined;
    }

    let stats: fs.Stats;
    try {
      stats = await fs.promises.stat(local);
    } catch {
      this.reply(550, 'Path not found');
      return undefined;
    }
    if (!(await realPathInside(this.opts.root, local))) {
      this.reply(550, 'Invalid path');
      return undefined;
    }

    const entries: Array<{ name: string; stats: fs.Stats }> = [];
    if (stats.isDirectory()) {
      let dirents: fs.Dirent[];
      try {
        dirents = await fs.promises.readdir(local, { withFileTypes: true });
      } catch {
        this.reply(550, 'Cannot list directory');
        return undefined;
      }
      for (const dirent of dirents) {
        try {
          const childStats = await fs.promises.lstat(path.join(local, dirent.name));
          entries.push({ name: dirent.name, stats: childStats });
        } catch {
          // 忽略读取失败的条目
        }
      }
    } else {
      entries.push({ name: path.basename(local), stats });
    }

    entries.sort((left, right) => left.name.localeCompare(right.name));

    let output = '';
    for (const entry of entries) {
      const name = safeListName(entry.name);
      if (style === 'nlst') {
        output += `${name}\r\n`;
      } else if (style === 'mlsd') {
        output += `${mlsdLine(name, entry.stats)}\r\n`;
      } else {
        output += `${listLine(name, entry.stats)}\r\n`;
      }
    }
    return output;
  }

  private async retrieve(argument: string): Promise<void> {
    const ftpPath = this.absoluteFtpPath(argument);
    const local = resolveInsideRoot(this.opts.root, ftpPath);
    if (!local) {
      this.reply(550, 'Invalid path');
      return;
    }

    let stats: fs.Stats;
    try {
      stats = await fs.promises.stat(local);
    } catch {
      this.reply(550, 'File not found');
      return;
    }
    if (!stats.isFile()) {
      this.reply(550, 'Not a file');
      return;
    }
    if (!(await realPathInside(this.opts.root, local))) {
      this.reply(550, 'Invalid path');
      return;
    }

    const start = this.restOffset;
    this.restOffset = 0;
    if (start < 0 || start > stats.size) {
      this.reply(550, 'Invalid restart offset');
      return;
    }

    const data = await this.acquireDataSocket();
    if (!data) {
      return;
    }

    this.reply(150, `Opening ${this.type === 'I' ? 'BINARY' : 'ASCII'} mode data connection`);
    this.opts.log(
      `FTP RETR ${this.socket.remoteAddress ?? '?'}:${this.socket.remotePort ?? 0} ${ftpPath} (${stats.size} bytes)`,
    );

    const stream = fs.createReadStream(local, { start });
    this.transferAbort = () => {
      stream.destroy();
      data.destroy();
    };

    await new Promise<void>((resolve) => {
      let done = false;
      let streamEnded = false;
      const finish = (code: number, text: string): void => {
        if (done) {
          return;
        }
        done = true;
        this.transferAbort = undefined;
        this.dataSocket = undefined;
        stream.destroy();
        data.destroy();
        this.reply(code, text);
        resolve();
      };
      stream.on('end', () => {
        streamEnded = true;
      });
      stream.on('error', () => finish(550, 'Failed to read file'));
      data.on('error', () => finish(426, 'Data connection error'));
      data.on('close', () => {
        finish(streamEnded ? 226 : 426, streamEnded ? 'Transfer complete' : 'Data connection closed');
      });
      stream.pipe(data);
    });
  }

  private async store(argument: string, append: boolean): Promise<void> {
    const ftpPath = this.absoluteFtpPath(argument);
    const local = resolveInsideRoot(this.opts.root, ftpPath);
    if (!local || local === this.opts.root) {
      this.reply(550, 'Invalid path');
      return;
    }

    const parent = path.dirname(local);
    if (!(await realPathInside(this.opts.root, parent))) {
      this.reply(550, 'Invalid path');
      return;
    }

    let exists = false;
    try {
      const existing = await fs.promises.lstat(local);
      if (existing.isSymbolicLink()) {
        this.reply(550, 'Cannot write to a symbolic link');
        return;
      }
      if (existing.isDirectory()) {
        this.reply(550, 'Target is a directory');
        return;
      }
      exists = true;
    } catch {
      // 文件不存在
    }

    const data = await this.acquireDataSocket();
    if (!data) {
      return;
    }

    const temporary = append ? undefined : path.join(parent, `.tasted-upload-${randomUUID()}.part`);
    const target = temporary ?? local;
    let openedStream: fs.WriteStream | undefined;
    try {
      openedStream = fs.createWriteStream(target, append ? { flags: 'a' } : { flags: 'w' });
    } catch (error) {
      data.destroy();
      this.reply(550, `Cannot write file: ${messageOf(error)}`);
      return;
    }
    if (!openedStream) {
      data.destroy();
      this.reply(550, 'Cannot write file');
      return;
    }
    const stream = openedStream;

    this.reply(150, 'Ok to send data');
    this.opts.log(
      `FTP ${append ? 'APPE' : 'STOR'} ${this.socket.remoteAddress ?? '?'}:${this.socket.remotePort ?? 0} ${ftpPath}`,
    );
    this.transferAbort = () => {
      stream.destroy();
      data.destroy();
    };

    await new Promise<void>((resolve) => {
      let done = false;
      const fail = (text: string): void => {
        if (done) {
          return;
        }
        done = true;
        this.transferAbort = undefined;
        this.dataSocket = undefined;
        data.destroy();
        stream.destroy();
        if (temporary) {
          void fs.promises.unlink(temporary).catch(() => undefined);
        }
        this.reply(426, text);
        resolve();
      };

      stream.on('error', () => fail('Failed to write local file'));
      data.on('error', () => fail('Data connection error'));
      data.on('close', () => {
        if (!done && !stream.writableEnded) {
          fail('Upload interrupted');
        }
      });
      stream.on('finish', () => {
        if (done) {
          return;
        }
        done = true;
        this.transferAbort = undefined;
        this.dataSocket = undefined;
        void (async () => {
          try {
            if (temporary) {
              try {
                await fs.promises.rename(temporary, local);
              } catch (error) {
                if (!exists) {
                  throw error;
                }
                // Windows 不允许 rename 覆盖已存在的文件
                await fs.promises.unlink(local).catch(() => undefined);
                await fs.promises.rename(temporary, local);
              }
            }
            data.destroy();
            this.reply(226, 'Transfer complete');
            this.opts.log(`FTP ${append ? 'APPE' : 'STOR'} complete: ${ftpPath}`);
          } catch (error) {
            if (temporary) {
              await fs.promises.unlink(temporary).catch(() => undefined);
            }
            this.reply(451, `Failed to save file: ${messageOf(error)}`);
          }
          resolve();
        })();
      });

      data.pipe(stream);
    });

    this.restOffset = 0;
  }

  private async size(argument: string): Promise<void> {
    const ftpPath = this.absoluteFtpPath(argument);
    const local = resolveInsideRoot(this.opts.root, ftpPath);
    if (!local) {
      this.reply(550, 'Invalid path');
      return;
    }
    try {
      const stats = await fs.promises.stat(local);
      if (!stats.isFile()) {
        this.reply(550, 'Not a file');
        return;
      }
      if (!(await realPathInside(this.opts.root, local))) {
        this.reply(550, 'Invalid path');
        return;
      }
      this.reply(213, String(stats.size));
    } catch {
      this.reply(550, 'File not found');
    }
  }

  private async removeFile(argument: string): Promise<void> {
    const ftpPath = this.absoluteFtpPath(argument);
    const local = resolveInsideRoot(this.opts.root, ftpPath);
    if (!local) {
      this.reply(550, 'Invalid path');
      return;
    }
    try {
      const stats = await fs.promises.lstat(local);
      if (stats.isDirectory()) {
        this.reply(550, 'Is a directory');
        return;
      }
      await fs.promises.unlink(local);
      this.reply(250, 'File deleted');
    } catch {
      this.reply(550, 'Delete failed');
    }
  }

  private async renameFromCmd(argument: string): Promise<void> {
    const ftpPath = this.absoluteFtpPath(argument);
    const local = resolveInsideRoot(this.opts.root, ftpPath);
    if (!local) {
      this.reply(550, 'Invalid path');
      return;
    }
    try {
      await fs.promises.lstat(local);
    } catch {
      this.reply(550, 'Path not found');
      return;
    }
    this.renameFrom = local;
    this.reply(350, 'Ready for RNTO');
  }

  private async renameToCmd(argument: string): Promise<void> {
    const source = this.renameFrom;
    this.renameFrom = undefined;
    if (!source) {
      this.reply(503, 'RNFR required before RNTO');
      return;
    }
    const ftpPath = this.absoluteFtpPath(argument);
    const target = resolveInsideRoot(this.opts.root, ftpPath);
    if (!target || target === this.opts.root) {
      this.reply(550, 'Invalid path');
      return;
    }
    if (!(await realPathInside(this.opts.root, path.dirname(target)))) {
      this.reply(550, 'Invalid path');
      return;
    }
    try {
      const existing = await fs.promises.lstat(target).catch(() => undefined);
      if (existing?.isDirectory()) {
        this.reply(550, 'Target is a directory');
        return;
      }
      try {
        await fs.promises.rename(source, target);
      } catch (error) {
        if (!existing) {
          throw error;
        }
        await fs.promises.unlink(target).catch(() => undefined);
        await fs.promises.rename(source, target);
      }
      this.reply(250, 'Rename successful');
    } catch (error) {
      this.reply(550, `Rename failed: ${messageOf(error)}`);
    }
  }

  private async makeDir(argument: string): Promise<void> {
    const ftpPath = this.absoluteFtpPath(argument);
    const local = resolveInsideRoot(this.opts.root, ftpPath);
    if (!local || local === this.opts.root) {
      this.reply(550, 'Invalid path');
      return;
    }
    if (!(await realPathInside(this.opts.root, path.dirname(local)))) {
      this.reply(550, 'Invalid path');
      return;
    }
    try {
      await fs.promises.mkdir(local);
      this.reply(257, `"${escapeQuotes(ftpPath)}" created`);
    } catch (error) {
      this.reply(550, `Create directory failed: ${messageOf(error)}`);
    }
  }

  private async removeDir(argument: string): Promise<void> {
    const ftpPath = this.absoluteFtpPath(argument);
    const local = resolveInsideRoot(this.opts.root, ftpPath);
    if (!local || local === this.opts.root) {
      this.reply(550, 'Invalid path');
      return;
    }
    try {
      const stats = await fs.promises.lstat(local);
      if (!stats.isDirectory()) {
        this.reply(550, 'Not a directory');
        return;
      }
      await fs.promises.rmdir(local);
      this.reply(250, 'Directory removed');
    } catch {
      this.reply(550, 'Remove directory failed');
    }
  }

  private abortTransfer(): void {
    const abort = this.transferAbort;
    this.transferAbort = undefined;
    if (abort) {
      abort();
    }
    this.destroyDataSocket();
  }

  private quit(): void {
    if (this.closed) {
      return;
    }
    this.reply(221, 'Goodbye');
    this.closed = true;
    this.disposeResources();
    try {
      this.socket.end();
    } catch {
      // ignore
    }
    this.opts.onClose(this);
  }
}
