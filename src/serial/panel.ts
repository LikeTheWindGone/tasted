import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { encodingLabel } from '../common/encodings';
import { errorMessage, isUserCancelled } from '../common/errors';
import { formatBytes, resolveLogDirectory } from '../common/paths';
import { dim, red } from '../common/hex';
import { pickOne, inputText } from '../common/ui';
import { SerialService } from './serialService';
import {
  DataBits,
  Parity,
  SerialOpenOptions,
  SerialOptionPatch,
  SerialSession,
  SerialState,
  StopBits,
} from './session';
import { getTerminalHtml } from './panelHtml';

export async function openSerialLogFolder(context: vscode.ExtensionContext): Promise<void> {
  const directory = resolveLogDirectory(context);
  await fs.promises.mkdir(directory, { recursive: true });
  await vscode.env.openExternal(vscode.Uri.file(directory));
}

export class SerialPanel {
  /** 以端口路径为键，每个端口同时最多一个标签页。 */
  private static readonly panels = new Map<string, SerialPanel>();
  /** 最近聚焦的串口标签页，供命令面板的 Configure / Send File / Close 使用。 */
  static active: SerialPanel | undefined;

  private readonly disposables: vscode.Disposable[] = [];
  private cleaned = false;
  private ready = false;
  private pendingData: string[] = [];

  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly panel: vscode.WebviewPanel,
    private readonly session: SerialSession,
    private readonly portPath: string,
  ) {
    this.panel.webview.html = getTerminalHtml(this.panel.webview, context.extensionUri);
    this.bindSession();
    this.bindWebview();
  }

  static open(
    context: vscode.ExtensionContext,
    service: SerialService,
    options: SerialOpenOptions,
  ): SerialPanel {
    const existing = SerialPanel.panels.get(options.path);
    if (existing) {
      existing.panel.reveal(vscode.ViewColumn.Active);
      SerialPanel.active = existing;
      if (existing.session.isConnected) {
        existing.post({ type: 'focus' });
      } else {
        void existing.connect(options);
      }
      return existing;
    }

    const panel = vscode.window.createWebviewPanel(
      'tasted.serialTerminal',
      `Serial: ${options.path}`,
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
      },
    );

    const instance = new SerialPanel(context, panel, service.getSession(options.path), options.path);
    SerialPanel.panels.set(options.path, instance);
    SerialPanel.active = instance;
    void instance.connect(options);
    return instance;
  }

  static disposeAll(): void {
    for (const panel of [...SerialPanel.panels.values()]) {
      panel.dispose();
    }
  }

  private bindSession(): void {
    const session = this.session;

    const onData = (data: string): void => this.postData(data);
    const onState = (state: SerialState): void => {
      this.postState();
      this.panel.title = `Serial: ${state.path || this.portPath}`;
    };
    const onError = (error: Error): void => {
      const message = errorMessage(error);
      void vscode.window.showErrorMessage(`Serial error: ${message}`);
      this.postData(`\r\n${red(`[Error] ${message}`)}\r\n`);
    };
    const onClear = (): void => this.post({ type: 'clear' });

    session.on('data', onData);
    session.on('state', onState);
    session.on('error', onError);
    session.on('clear', onClear);

    this.disposables.push(
      new vscode.Disposable(() => {
        session.removeListener('data', onData);
        session.removeListener('state', onState);
        session.removeListener('error', onError);
        session.removeListener('clear', onClear);
      }),
    );
  }

  private bindWebview(): void {
    this.disposables.push(
      this.panel.webview.onDidReceiveMessage((message) => {
        void this.handleMessage(message).catch((error) => {
          if (isUserCancelled(error)) {
            return;
          }
          const text = errorMessage(error);
          void vscode.window.showErrorMessage(`Serial operation failed: ${text}`);
          this.postData(`\r\n${red(`[Error] ${text}`)}\r\n`);
        });
      }),
      this.panel.onDidChangeViewState((event) => {
        if (event.webviewPanel.active) {
          SerialPanel.active = this;
        }
      }),
      this.panel.onDidDispose(() => this.cleanup(false)),
    );
  }

  private post(message: unknown): void {
    void this.panel.webview.postMessage(message);
  }

  private postState(): void {
    this.post({ type: 'state', state: this.session.getState() });
  }

  private postData(data: string): void {
    if (!data) {
      return;
    }
    if (this.ready) {
      this.post({ type: 'data', data });
    } else {
      this.pendingData.push(data);
    }
  }

  private appendSystem(message: string): void {
    this.postData(`\r\n${dim(`[${message}]`)}\r\n`);
  }

  private async connect(options: SerialOpenOptions): Promise<void> {
    try {
      await this.session.open(options);
      this.panel.title = `Serial: ${options.path}`;
      this.appendSystem(
        `Connected to ${options.path} · ${options.baudRate} baud · ${options.dataBits}${options.parity[0].toUpperCase()}${
          options.stopBits
        } · ${encodingLabel(options.encoding)}`,
      );
      this.postState();
    } catch (error) {
      const message = errorMessage(error);
      void vscode.window.showErrorMessage(`Failed to open serial port: ${message}`);
      this.appendSystem(`Failed to open serial port: ${message}`);
      this.postState();
    }
  }

  private async handleMessage(message: { type?: string; [key: string]: unknown }): Promise<void> {
    const session = this.session;

    switch (message.type) {
      case 'ready': {
        this.ready = true;
        if (this.pendingData.length) {
          for (const data of this.pendingData) {
            this.post({ type: 'data', data });
          }
          this.pendingData = [];
        }
        this.postState();
        break;
      }
      case 'input':
        await session.writeText(String(message.data ?? ''));
        break;
      case 'enter':
        await session.writeNewline();
        break;
      case 'sendHex':
        await session.sendHex(String(message.hex ?? ''));
        break;
      case 'requestPaste': {
        const text = await vscode.env.clipboard.readText();
        if (text) {
          await session.writeText(text);
        }
        break;
      }
      case 'copy':
        await vscode.env.clipboard.writeText(String(message.text ?? ''));
        break;
      case 'setOptions': {
        const raw = (message.options ?? {}) as Record<string, unknown>;
        const patch: SerialOptionPatch = {};
        if (typeof raw.encoding === 'string') {
          patch.encoding = raw.encoding;
        }
        if (raw.newline === 'cr' || raw.newline === 'lf' || raw.newline === 'crlf' || raw.newline === 'none') {
          patch.newline = raw.newline;
        }
        if (raw.backspace === 'del' || raw.backspace === 'bs') {
          patch.backspace = raw.backspace;
        }
        if (typeof raw.hexMode === 'boolean') {
          patch.hexMode = raw.hexMode;
        }
        if (typeof raw.timestamps === 'boolean') {
          patch.timestamps = raw.timestamps;
        }
        if (typeof raw.localEcho === 'boolean') {
          patch.localEcho = raw.localEcho;
        }
        if (typeof raw.baudRate === 'number' && raw.baudRate > 0) {
          patch.baudRate = raw.baudRate;
        }
        await session.setOptions(patch);
        break;
      }
      case 'toggleLog': {
        const started = await session.toggleLogging();
        if (started) {
          const state = session.getState();
          const answer = await vscode.window.showInformationMessage(
            `Serial log started: ${state.logPath ?? ''}`,
            'Open log folder',
          );
          if (answer) {
            await openSerialLogFolder(this.context);
          }
        } else {
          void vscode.window.showInformationMessage('Serial logging stopped');
        }
        break;
      }
      case 'sendFile':
        await this.sendFileDialog();
        break;
      case 'configure':
        await this.configureDialog();
        break;
      case 'reconnect':
        await session.reconnect();
        break;
      case 'clear':
        session.clearView();
        break;
      case 'disconnect':
        this.dispose();
        break;
      case 'openLogFolder':
        await openSerialLogFolder(this.context);
        break;
      default:
        break;
    }
  }

  async sendFileDialog(): Promise<void> {
    if (!this.session.isConnected) {
      void vscode.window.showWarningMessage('Serial port is not connected');
      return;
    }

    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      canSelectFiles: true,
      canSelectFolders: false,
      openLabel: 'Send',
      title: 'Select a file to send over serial',
    });
    if (!picked?.length) {
      return;
    }

    const filePath = picked[0].fsPath;
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Sending ${path.basename(filePath)} over serial`,
        cancellable: true,
      },
      async (progress, token) => {
        let lastUpdate = 0;
        await this.session.sendFile(
          filePath,
          (sent, total) => {
            const now = Date.now();
            if (now - lastUpdate < 100) {
              return;
            }
            lastUpdate = now;
            progress.report({ message: `${formatBytes(sent)} / ${formatBytes(total)}` });
          },
          token,
        );
        if (token.isCancellationRequested) {
          void vscode.window.showWarningMessage('Serial file transfer cancelled');
        } else {
          void vscode.window.showInformationMessage(`File sent over serial: ${path.basename(filePath)}`);
        }
      },
    );
  }

  async configureDialog(): Promise<void> {
    const state = this.session.getState();

    const baudRate = await this.askBaudRate(state.baudRate);
    if (baudRate === undefined) {
      return;
    }

    const dataBitsChoice = await pickOne<vscode.QuickPickItem & { value: DataBits }>(
      [
        { label: '5 bits', value: 5 },
        { label: '6 bits', value: 6 },
        { label: '7 bits', value: 7 },
        { label: '8 bits', value: 8 },
      ],
      { title: 'Serial Settings — Data Bits', placeHolder: `Current: ${state.dataBits}` },
    );
    if (!dataBitsChoice) {
      return;
    }

    const parityChoice = await pickOne<vscode.QuickPickItem & { value: Parity }>(
      [
        { label: 'None', value: 'none' },
        { label: 'Even', value: 'even' },
        { label: 'Odd', value: 'odd' },
        { label: 'Mark', value: 'mark' },
        { label: 'Space', value: 'space' },
      ],
      { title: 'Serial Settings — Parity', placeHolder: `Current: ${state.parity}` },
    );
    if (!parityChoice) {
      return;
    }

    const stopBitsChoice = await pickOne<vscode.QuickPickItem & { value: StopBits }>(
      [
        { label: '1 bit', value: 1 },
        { label: '1.5 bits', value: 1.5 },
        { label: '2 bits', value: 2 },
      ],
      { title: 'Serial Settings — Stop Bits', placeHolder: `Current: ${state.stopBits}` },
    );
    if (!stopBitsChoice) {
      return;
    }

    const flowChoice = await pickOne<vscode.QuickPickItem & { value: 'none' | 'rtscts' | 'xonxoff' }>(
      [
        { label: 'None', value: 'none' },
        { label: 'RTS/CTS hardware flow control', value: 'rtscts' },
        { label: 'XON/XOFF software flow control', value: 'xonxoff' },
      ],
      { title: 'Serial Settings — Flow Control', placeHolder: `Current: ${state.flowControl}` },
    );
    if (!flowChoice) {
      return;
    }

    try {
      await this.session.updatePortSettings({
        baudRate,
        dataBits: dataBitsChoice.value,
        parity: parityChoice.value,
        stopBits: stopBitsChoice.value,
        rtscts: flowChoice.value === 'rtscts',
        xonxoff: flowChoice.value === 'xonxoff',
      });
      this.appendSystem(
        `Serial settings updated: ${baudRate} ${dataBitsChoice.value}${parityChoice.value[0].toUpperCase()}${
          stopBitsChoice.value
        }`,
      );
    } catch (error) {
      const message = errorMessage(error);
      void vscode.window.showErrorMessage(`Failed to update serial settings: ${message}`);
      this.appendSystem(`Failed to update serial settings: ${message}`);
    }
  }

  private async askBaudRate(current: number): Promise<number | undefined> {
    const commonRates = [
      300, 600, 1200, 2400, 4800, 9600, 14400, 19200, 28800, 38400, 57600, 115200, 230400, 460800,
      921600, 1000000, 1500000, 2000000,
    ];
    const items: (vscode.QuickPickItem & { value: number | 'custom' })[] = commonRates.map((rate) => ({
      label: String(rate),
      description: rate === current ? 'Current' : undefined,
      value: rate,
    }));
    items.push({ label: 'Custom…', value: 'custom' });

    const picked = await pickOne(items, {
      title: 'Serial Settings — Baud Rate',
      placeHolder: 'Select a baud rate or enter a custom value',
    });
    if (!picked) {
      return undefined;
    }
    if (picked.value !== 'custom') {
      return picked.value;
    }

    const raw = await inputText({
      title: 'Serial Settings — Custom Baud Rate',
      prompt: 'Enter a positive integer baud rate',
      value: String(current),
      validate: (value) => {
        const parsed = Number(value);
        return Number.isInteger(parsed) && parsed > 0 ? undefined : 'Enter a positive integer';
      },
    });
    if (raw === undefined) {
      return undefined;
    }
    return Number(raw);
  }

  dispose(): void {
    this.cleanup(true);
  }

  private cleanup(disposePanel: boolean): void {
    if (this.cleaned) {
      return;
    }
    this.cleaned = true;
    if (SerialPanel.panels.get(this.portPath) === this) {
      SerialPanel.panels.delete(this.portPath);
    }
    if (SerialPanel.active === this) {
      const remaining = [...SerialPanel.panels.values()];
      SerialPanel.active = remaining.length ? remaining[remaining.length - 1] : undefined;
    }
    void this.session.close().catch(() => undefined);
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables.length = 0;
    if (disposePanel) {
      this.panel.dispose();
    }
  }
}
