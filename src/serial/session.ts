import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { SerialPort } from 'serialport';
import { ENCODINGS, StreamCodec, encodingExists } from '../common/encodings';
import { dim, formatHexLine, parseHexInput } from '../common/hex';
import { timestampForFile } from '../common/paths';

export type NewlineMode = 'cr' | 'lf' | 'crlf' | 'none';
export type BackspaceMode = 'del' | 'bs';
export type DataBits = 5 | 6 | 7 | 8;
export type StopBits = 1 | 1.5 | 2;
export type Parity = 'none' | 'even' | 'odd' | 'mark' | 'space';

export interface SerialOpenOptions {
  path: string;
  baudRate: number;
  dataBits: DataBits;
  stopBits: StopBits;
  parity: Parity;
  rtscts: boolean;
  xonxoff: boolean;
  dtr: boolean;
  rts: boolean;
  encoding: string;
  newline: NewlineMode;
  backspace: BackspaceMode;
  hexMode: boolean;
  timestamps: boolean;
  localEcho: boolean;
}

export type SerialOptionPatch = Partial<
  Pick<
    SerialOpenOptions,
    'encoding' | 'newline' | 'backspace' | 'hexMode' | 'timestamps' | 'localEcho' | 'baudRate'
  >
>;

export type SerialPortPatch = Partial<
  Pick<SerialOpenOptions, 'baudRate' | 'dataBits' | 'stopBits' | 'parity' | 'rtscts' | 'xonxoff'>
>;

export interface SerialState {
  connected: boolean;
  path: string;
  baudRate: number;
  dataBits: DataBits;
  stopBits: StopBits;
  parity: Parity;
  flowControl: 'none' | 'rtscts' | 'xonxoff';
  encoding: string;
  newline: NewlineMode;
  backspace: BackspaceMode;
  hexMode: boolean;
  timestamps: boolean;
  localEcho: boolean;
  logging: boolean;
  logPath: string | undefined;
  fontSize: number;
  scrollback: number;
  encodings: { id: string; label: string }[];
}

function nowStamp(): string {
  const date = new Date();
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0');
  return `[${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(
    date.getMilliseconds(),
    3,
  )}]`;
}

export class SerialSession extends EventEmitter {
  private port: SerialPort | undefined;
  private options: SerialOpenOptions;
  private codec: StreamCodec;
  private hexBuffer: Buffer = Buffer.alloc(0);
  private hexOffset = 0;
  private timestampBuffer = '';
  private logStream: fs.WriteStream | undefined;
  private logPath: string | undefined;

  constructor(private readonly logDirectory: () => string) {
    super();
    this.options = {
      path: '',
      baudRate: 115200,
      dataBits: 8,
      stopBits: 1,
      parity: 'none',
      rtscts: false,
      xonxoff: false,
      dtr: true,
      rts: true,
      encoding: 'utf8',
      newline: 'cr',
      backspace: 'del',
      hexMode: false,
      timestamps: false,
      localEcho: false,
    };
    this.codec = new StreamCodec('utf8');
  }

  get isConnected(): boolean {
    return Boolean(this.port?.isOpen);
  }

  getState(): SerialState {
    const uiConfig = vscode.workspace.getConfiguration('tasted.serial');
    return {
      connected: this.isConnected,
      path: this.options.path,
      baudRate: this.options.baudRate,
      dataBits: this.options.dataBits,
      stopBits: this.options.stopBits,
      parity: this.options.parity,
      flowControl: this.options.rtscts ? 'rtscts' : this.options.xonxoff ? 'xonxoff' : 'none',
      encoding: this.options.encoding,
      newline: this.options.newline,
      backspace: this.options.backspace,
      hexMode: this.options.hexMode,
      timestamps: this.options.timestamps,
      localEcho: this.options.localEcho,
      logging: Boolean(this.logStream),
      logPath: this.logPath,
      fontSize: uiConfig.get<number>('fontSize', 13),
      scrollback: uiConfig.get<number>('scrollback', 10000),
      encodings: ENCODINGS,
    };
  }

  async open(partial: Partial<SerialOpenOptions> & { path: string }): Promise<void> {
    await this.close();

    const merged: SerialOpenOptions = { ...this.options, ...partial };
    if (!encodingExists(merged.encoding)) {
      merged.encoding = 'utf8';
    }
    this.options = merged;
    this.codec = new StreamCodec(merged.encoding);
    this.resetViewBuffers();

    await this.openPort(merged);
    this.emit('state', this.getState());
  }

  private async openPort(options: SerialOpenOptions): Promise<void> {
    const port = new SerialPort({
      path: options.path,
      baudRate: options.baudRate,
      dataBits: options.dataBits,
      stopBits: options.stopBits,
      parity: options.parity,
      rtscts: options.rtscts,
      xon: options.xonxoff,
      xoff: options.xonxoff,
      autoOpen: false,
    });

    this.port = port;
    port.on('data', (data: Buffer) => this.onData(data));
    port.on('error', (error: Error) => this.emit('error', error));
    port.on('close', () => this.emit('state', this.getState()));

    try {
      await new Promise<void>((resolve, reject) => {
        port.open((error) => (error ? reject(error) : resolve()));
      });
    } catch (error) {
      this.detachPort(port);
      this.port = undefined;
      throw error;
    }

    try {
      await new Promise<void>((resolve, reject) => {
        port.set({ dtr: options.dtr, rts: options.rts }, (error) =>
          error ? reject(error) : resolve(),
        );
      });
    } catch {
      // 某些平台/驱动不支持动态设置 DTR/RTS，忽略即可
    }
  }

  private detachPort(port: SerialPort): void {
    port.removeAllListeners('data');
    port.removeAllListeners('error');
    port.removeAllListeners('close');
  }

  private async closePort(): Promise<void> {
    const port = this.port;
    this.port = undefined;
    if (!port) {
      return;
    }
    this.detachPort(port);
    if (port.isOpen) {
      await new Promise<void>((resolve) => {
        port.close(() => resolve());
      });
    }
  }

  async close(): Promise<void> {
    await this.closePort();
    await this.stopLogging();
    this.emit('state', this.getState());
  }

  async reconnect(): Promise<void> {
    await this.open({ ...this.options });
  }

  private onData(data: Buffer): void {
    if (this.options.hexMode) {
      const display = this.appendHex(data);
      this.writeLog(`[HEX] ${data.toString('hex').toUpperCase()}\n`);
      if (display) {
        this.emit('data', display);
      }
      return;
    }

    const text = this.codec.decode(data);
    if (text) {
      this.writeLog(text);
    }
    const display = this.options.timestamps ? this.decorateTimestamp(text) : text;
    if (display) {
      this.emit('data', display);
    }
  }

  private appendHex(data: Buffer): string {
    this.hexBuffer = Buffer.concat([this.hexBuffer, data]);
    let output = '';
    while (this.hexBuffer.length >= 16) {
      output += `${formatHexLine(this.hexBuffer.subarray(0, 16), this.hexOffset)}\r\n`;
      this.hexBuffer = this.hexBuffer.subarray(16);
      this.hexOffset += 16;
    }
    return output;
  }

  private flushHex(): string {
    if (!this.hexBuffer.length) {
      return '';
    }
    const line = `${formatHexLine(this.hexBuffer, this.hexOffset)}\r\n`;
    this.hexOffset += this.hexBuffer.length;
    this.hexBuffer = Buffer.alloc(0);
    return line;
  }

  private decorateTimestamp(text: string): string {
    if (!text) {
      return text;
    }
    this.timestampBuffer += text;
    let output = '';
    const lineBreak = /(\r\n|\r|\n)/;

    for (;;) {
      const match = lineBreak.exec(this.timestampBuffer);
      if (!match) {
        break;
      }
      const line = this.timestampBuffer.slice(0, match.index);
      const delimiter = match[0];
      this.timestampBuffer = this.timestampBuffer.slice(match.index + delimiter.length);
      output += `${nowStamp()} ${line}${delimiter}`;
    }

    // 设备长时间不发送换行时避免缓冲无限增长
    if (this.timestampBuffer.length > 16384) {
      output += `${nowStamp()} ${this.timestampBuffer}`;
      this.timestampBuffer = '';
    }

    return output;
  }

  private flushTimestamp(): string {
    if (!this.timestampBuffer) {
      return '';
    }
    const pending = this.timestampBuffer;
    this.timestampBuffer = '';
    return `${nowStamp()} ${pending}`;
  }

  private resetViewBuffers(): void {
    this.hexBuffer = Buffer.alloc(0);
    this.hexOffset = 0;
    this.timestampBuffer = '';
  }

  async setOptions(patch: SerialOptionPatch): Promise<void> {
    if (patch.encoding !== undefined && patch.encoding !== this.options.encoding) {
      if (!encodingExists(patch.encoding)) {
        throw new Error(`Unsupported encoding: ${patch.encoding}`);
      }
      this.options.encoding = patch.encoding;
      this.codec = new StreamCodec(patch.encoding);
      this.resetViewBuffers();
    }

    if (patch.hexMode !== undefined && patch.hexMode !== this.options.hexMode) {
      if (patch.hexMode) {
        this.codec.reset();
        this.resetViewBuffers();
        this.options.hexMode = true;
        this.emit('data', `\r\n${dim('── HEX mode (16 bytes per line) ──')}\r\n`);
      } else {
        const tail = this.flushHex();
        this.options.hexMode = false;
        this.codec = new StreamCodec(this.options.encoding);
        this.emit('data', `${tail}\r\n${dim('── Text mode ──')}\r\n`);
      }
    }

    if (patch.timestamps !== undefined && patch.timestamps !== this.options.timestamps) {
      if (!patch.timestamps) {
        const pending = this.flushTimestamp();
        if (pending) {
          this.emit('data', pending);
        }
      }
      this.options.timestamps = patch.timestamps;
    }

    if (patch.localEcho !== undefined) {
      this.options.localEcho = patch.localEcho;
    }

    if (patch.newline !== undefined) {
      this.options.newline = patch.newline;
    }

    if (patch.backspace !== undefined) {
      this.options.backspace = patch.backspace;
    }

    if (patch.baudRate !== undefined && patch.baudRate !== this.options.baudRate) {
      await this.updateBaudRate(patch.baudRate);
      this.options.baudRate = patch.baudRate;
    }

    this.emit('state', this.getState());
  }

  async updatePortSettings(patch: SerialPortPatch): Promise<void> {
    const next: SerialOpenOptions = { ...this.options, ...patch };

    if (!this.port?.isOpen) {
      this.options = next;
      this.emit('state', this.getState());
      return;
    }

    const requiresReopen =
      next.dataBits !== this.options.dataBits ||
      next.stopBits !== this.options.stopBits ||
      next.parity !== this.options.parity ||
      next.rtscts !== this.options.rtscts ||
      next.xonxoff !== this.options.xonxoff;

    if (requiresReopen) {
      // serialport 12 的 update() 只支持波特率，帧格式/流控变更必须重开串口
      try {
        await this.closePort();
        await this.openPort(next);
        this.options = next;
      } catch (error) {
        try {
          await this.openPort(this.options);
        } catch {
          // 恢复旧参数失败则保持断开状态
        }
        this.emit('state', this.getState());
        throw error;
      }
    } else if (next.baudRate !== this.options.baudRate) {
      await this.updateBaudRate(next.baudRate);
      this.options = next;
    } else {
      this.options = next;
    }

    this.emit('state', this.getState());
  }

  private async updateBaudRate(baudRate: number): Promise<void> {
    const port = this.port;
    if (!port?.isOpen) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      port.update({ baudRate }, (error) => (error ? reject(error) : resolve()));
    });
  }

  private async write(data: Buffer): Promise<void> {
    const port = this.port;
    if (!port?.isOpen) {
      throw new Error('Serial port is not connected');
    }
    await new Promise<void>((resolve, reject) => {
      port.write(data, (error) => (error ? reject(error) : resolve()));
    });
  }

  async writeText(text: string): Promise<void> {
    if (!text) {
      return;
    }
    const wireText = this.options.backspace === 'bs' ? text.replace(/\x7f/g, '\x08') : text;
    const encoded = this.codec.encode(wireText);
    if (!encoded.length) {
      return;
    }
    await this.write(encoded);
    if (this.options.localEcho && !this.options.hexMode && !text.includes('\x1b')) {
      this.emit('data', text.replace(/\x7f/g, '\b \b'));
    }
  }

  async writeNewline(): Promise<void> {
    const mode = this.options.newline;
    if (mode === 'none') {
      return;
    }
    const sequence = mode === 'cr' ? '\r' : mode === 'lf' ? '\n' : '\r\n';
    await this.write(this.codec.encode(sequence));
    if (this.options.localEcho && !this.options.hexMode) {
      this.emit('data', '\r\n');
    }
  }

  async sendHex(input: string): Promise<void> {
    const bytes = parseHexInput(input);
    await this.write(bytes);
    if (this.options.localEcho) {
      this.emit('data', dim(`[TX HEX] ${bytes.toString('hex').toUpperCase()}\r\n`));
    }
  }

  async sendFile(
    filePath: string,
    onProgress?: (sent: number, total: number) => void,
    token?: vscode.CancellationToken,
  ): Promise<void> {
    if (!this.isConnected) {
      throw new Error('Serial port is not connected');
    }
    const stat = await fs.promises.stat(filePath);
    const delay = vscode.workspace.getConfiguration('tasted.serial').get<number>('sendFileDelayMs', 20);
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 });
    let sent = 0;

    try {
      for await (const rawChunk of stream) {
        if (token?.isCancellationRequested) {
          break;
        }
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as Uint8Array);
        await this.write(chunk);
        sent += chunk.length;
        onProgress?.(sent, stat.size);
        if (delay > 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, delay));
        }
      }
    } finally {
      stream.destroy();
    }
  }

  async toggleLogging(): Promise<boolean> {
    if (this.logStream) {
      await this.stopLogging();
      this.emit('state', this.getState());
      return false;
    }

    const directory = this.logDirectory();
    await fs.promises.mkdir(directory, { recursive: true });
    const safePort = (path.basename(this.options.path) || 'serial').replace(/[^\w.-]+/g, '_');
    const logPath = path.join(directory, `serial-${safePort}-${timestampForFile()}.log`);
    const stream = fs.createWriteStream(logPath, { flags: 'a' });
    stream.on('error', () => {
      // 磁盘错误时静默关闭日志，避免影响串口主流程
      if (this.logStream === stream) {
        this.logStream = undefined;
      }
    });
    this.logStream = stream;
    this.logPath = logPath;
    stream.write(
      [
        '# Tasted Serial Log',
        `# Port: ${this.options.path}`,
        `# Serial: ${this.options.baudRate} ${this.options.dataBits}${this.options.parity[0].toUpperCase()}${
          this.options.stopBits
        }`,
        `# Encoding: ${this.options.encoding}`,
        `# Started: ${new Date().toISOString()}`,
        '',
      ].join('\n'),
    );
    this.emit('state', this.getState());
    return true;
  }

  private writeLog(text: string): void {
    if (this.logStream && text) {
      this.logStream.write(text);
    }
  }

  private async stopLogging(): Promise<void> {
    const stream = this.logStream;
    this.logStream = undefined;
    if (stream) {
      await new Promise<void>((resolve) => stream.end(() => resolve()));
    }
  }

  clearView(): void {
    this.resetViewBuffers();
    this.emit('clear');
  }
}
