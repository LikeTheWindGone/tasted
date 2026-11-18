import * as vscode from 'vscode';
import { resolveLogDirectory } from '../common/paths';
import { encodingExists } from '../common/encodings';
import {
  BackspaceMode,
  DataBits,
  NewlineMode,
  Parity,
  SerialOpenOptions,
  SerialSession,
  SerialState,
  StopBits,
} from './session';

function readNewline(value: string): NewlineMode {
  return value === 'lf' || value === 'crlf' || value === 'none' ? value : 'cr';
}

function readBackspace(value: string): BackspaceMode {
  return value === 'bs' ? 'bs' : 'del';
}

function readParity(value: string): Parity {
  return value === 'even' || value === 'odd' || value === 'mark' || value === 'space' ? value : 'none';
}

function readDataBits(value: number): DataBits {
  return value === 5 || value === 6 || value === 7 ? value : 8;
}

function readStopBits(value: number): StopBits {
  return value === 1.5 || value === 2 ? value : 1;
}

export function defaultSerialOptions(portPath: string): SerialOpenOptions {
  const config = vscode.workspace.getConfiguration('tasted.serial');
  const encoding = config.get<string>('defaultEncoding', 'utf8');

  return {
    path: portPath,
    baudRate: config.get<number>('defaultBaudRate', 115200),
    dataBits: readDataBits(config.get<number>('dataBits', 8)),
    stopBits: readStopBits(config.get<number>('stopBits', 1)),
    parity: readParity(config.get<string>('parity', 'none')),
    rtscts: config.get<boolean>('rtscts', false),
    xonxoff: config.get<boolean>('xonxoff', false),
    dtr: config.get<boolean>('dtr', true),
    rts: config.get<boolean>('rts', true),
    encoding: encodingExists(encoding) ? encoding : 'utf8',
    newline: readNewline(config.get<string>('defaultNewline', 'cr')),
    backspace: readBackspace(config.get<string>('backspace', 'del')),
    hexMode: false,
    timestamps: config.get<boolean>('showTimestamps', false),
    localEcho: config.get<boolean>('localEcho', false),
  };
}

export class SerialService {
  private readonly sessions = new Map<string, SerialSession>();
  private readonly emitter = new vscode.EventEmitter<SerialState>();
  readonly onDidChangeState = this.emitter.event;
  private disposed = false;

  constructor(private readonly context: vscode.ExtensionContext) {}

  /**
   * 每个端口路径对应一个独立会话，可同时打开多个串口。
   */
  getSession(portPath: string): SerialSession {
    let session = this.sessions.get(portPath);
    if (!session) {
      session = new SerialSession(() => resolveLogDirectory(this.context));
      session.on('state', (state: SerialState) => {
        if (!this.disposed) {
          this.emitter.fire(state);
        }
      });
      this.sessions.set(portPath, session);
    }
    return session;
  }

  connectedPaths(): string[] {
    const paths: string[] = [];
    for (const [portPath, session] of this.sessions) {
      if (session.isConnected) {
        paths.push(portPath);
      }
    }
    return paths;
  }

  dispose(): void {
    this.disposed = true;
    for (const session of this.sessions.values()) {
      void session.close().catch(() => undefined);
    }
    this.sessions.clear();
    this.emitter.dispose();
  }
}
