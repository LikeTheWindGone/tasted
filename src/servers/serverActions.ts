import * as fs from 'node:fs';
import * as net from 'node:net';
import * as vscode from 'vscode';
import { promptDirectory } from '../common/dirPrompt';
import { errorMessage } from '../common/errors';
import { resolveLocalDir } from '../common/paths';
import { grantPrivilegedPort } from '../common/privileges';
import { inputPort, inputText, pickOne, required } from '../common/ui';
import { FtpServerService } from './ftpServer';
import { ServerStore } from './serverStore';
import { ServersTreeProvider } from './serversTree';
import type { ServerAccessMode } from './serverTypes';
import { TftpServerService } from './tftpServer';

export class ServerActions {
  constructor(
    private readonly store: ServerStore,
    private readonly ftpServer: FtpServerService,
    private readonly tftpServer: TftpServerService,
    private readonly provider: ServersTreeProvider,
    private readonly output: vscode.OutputChannel,
  ) {}

  showLog(): void {
    this.output.show(true);
  }

  async openSettings(): Promise<void> {
    await vscode.commands.executeCommand('workbench.action.openSettings', 'tasted.servers');
  }

  refresh(): void {
    this.provider.refresh();
  }

  private log(message: string): void {
    this.output.appendLine(`[${new Date().toLocaleTimeString()}] ${message}`);
  }

  async startFtp(): Promise<void> {
    if (this.ftpServer.status.running) {
      void vscode.window.showInformationMessage('The FTP server is already running.');
      return;
    }

    const config = this.store.getFtp();
    let password = (await this.store.getFtpPassword()) ?? '';
    if (!config.allowAnonymous && !password) {
      const entered = await inputText({
        title: 'Start FTP Server',
        prompt: 'No password is configured. Enter the account login password.',
        password: true,
        validate: required('Password'),
      });
      if (!entered) {
        return;
      }
      password = entered;
      await this.store.setFtpPassword(password);
    }

    let started = false;
    let failure: unknown;
    try {
      await this.ftpServer.start(config, password, (message) => this.log(message));
      started = true;
    } catch (error) {
      failure = error;
      if (
        (error as NodeJS.ErrnoException | undefined)?.code === 'EACCES' &&
        config.port < 1024 &&
        this.store.getPrivilegedPorts()
      ) {
        const result = await grantPrivilegedPort(config.port);
        this.log(`FTP privileged-port setup: ${result.message}`);
        if (result.ok) {
          try {
            await this.ftpServer.start(config, password, (message) => this.log(message));
            started = true;
          } catch (retryError) {
            failure = retryError;
          }
        } else {
          failure = new Error(result.message);
        }
      }
    }
    if (!started) {
      this.reportStartError('FTP', config.port, failure);
      return;
    }
    this.provider.refresh();
    const answer = await vscode.window.showInformationMessage(
      `FTP server started: ftp://${config.host}:${config.port}`,
      'Open root folder',
    );
    if (answer) {
      await this.openFtpRoot();
    }
  }

  async stopFtp(): Promise<void> {
    if (!this.ftpServer.status.running) {
      return;
    }
    await this.ftpServer.stop();
    this.log('FTP server stopped.');
    this.provider.refresh();
  }

  async configureFtp(): Promise<void> {
    const current = this.store.getFtp();

    const root = await promptDirectory(
      'FTP Server Root Directory',
      current.rootDir,
      resolveLocalDir(current.rootDir),
    );
    if (root === undefined) {
      return;
    }

    const host = await inputText({
      title: 'FTP Server Bind Address',
      prompt: 'Use 0.0.0.0 for all interfaces, or 127.0.0.1 for localhost only.',
      value: current.host,
      validate: required('Bind address'),
    });
    if (host === undefined) {
      return;
    }

    const port = await inputPort(
      'FTP Server Port',
      'Listening port (default 21; privileged ports require administrator authorization)',
      current.port,
    );
    if (port === undefined) {
      return;
    }

    const user = await inputText({
      title: 'FTP Username',
      prompt: 'Username used for account login.',
      value: current.user,
      validate: required('Username'),
    });
    if (user === undefined) {
      return;
    }

    const anonymous = await pickOne(
      [
        { label: 'Require username and password', value: false },
        { label: 'Allow anonymous login', value: true },
      ],
      {
        title: 'FTP Anonymous Login',
        placeHolder: `Current: ${current.allowAnonymous ? 'allowed' : 'not allowed'}`,
      },
    );
    if (!anonymous) {
      return;
    }

    const mode = await pickOne(
      [
        { label: 'Read-write (allow uploads, deletes, renames)', value: 'read-write' as ServerAccessMode },
        { label: 'Read-only (reject write commands)', value: 'read-only' as ServerAccessMode },
      ],
      {
        title: 'FTP Access Mode',
        placeHolder: `Current: ${current.mode === 'read-only' ? 'read-only' : 'read-write'}`,
      },
    );
    if (!mode) {
      return;
    }

    const password = await inputText({
      title: 'FTP Password',
      prompt: 'Leave empty to keep the current password. Optional when anonymous login is allowed.',
      password: true,
    });
    if (password === undefined) {
      return;
    }

    const pasvHost = await inputText({
      title: 'FTP Passive Mode Address',
      prompt: 'IPv4 address returned for passive mode. Leave empty to auto-detect.',
      value: current.pasvHost,
      validate: (value) =>
        !value.trim() || net.isIPv4(value.trim()) ? undefined : 'Enter an IPv4 address or leave empty',
    });
    if (pasvHost === undefined) {
      return;
    }

    const range = await inputText({
      title: 'FTP Passive Port Range',
      prompt: 'For example 30000-30100. Leave empty to use random ports.',
      value: current.pasvMin > 0 ? `${current.pasvMin}-${current.pasvMax}` : '',
      validate: (value) => {
        const raw = value.trim();
        if (!raw) {
          return undefined;
        }
        const match = /^(\d+)\s*-\s*(\d+)$/.exec(raw);
        if (!match) {
          return 'Use startPort-endPort, for example 30000-30100';
        }
        const start = Number(match[1]);
        const end = Number(match[2]);
        if (start < 1024 || end > 65535 || start > end) {
          return 'Ports must be between 1024 and 65535, with start <= end';
        }
        return undefined;
      },
    });
    if (range === undefined) {
      return;
    }

    let pasvMin = 0;
    let pasvMax = 0;
    if (range.trim()) {
      const match = /^(\d+)\s*-\s*(\d+)$/.exec(range.trim());
      if (match) {
        pasvMin = Number(match[1]);
        pasvMax = Number(match[2]);
      }
    }

    await this.store.updateFtp({
      host: host.trim(),
      port,
      rootDir: root,
      user: user.trim(),
      allowAnonymous: anonymous.value,
      mode: mode.value,
      pasvHost: pasvHost.trim(),
      pasvMin,
      pasvMax,
    });
    if (password) {
      await this.store.setFtpPassword(password);
    }
    this.provider.refresh();

    await this.offerRestart('FTP', this.ftpServer.status.running, () => this.stopFtp(), () => this.startFtp());
  }

  async grantPrivilegedPorts(): Promise<void> {
    const ports = [this.store.getFtp().port, this.store.getTftp().port].filter((port) => port < 1024);
    if (!ports.length) {
      void vscode.window.showInformationMessage(
        'Neither FTP nor TFTP is configured to use a privileged port.',
      );
      return;
    }

    const port = Math.min(...ports);
    const result = await grantPrivilegedPort(port);
    this.log(`Privileged-port setup: ${result.message}`);
    if (!result.ok) {
      void vscode.window.showErrorMessage(result.message, 'Show log').then((answer) => {
        if (answer === 'Show log') {
          this.output.show(true);
        }
      });
      return;
    }

    await this.store.setPrivilegedPorts(true);
    void vscode.window.showInformationMessage(result.message);
  }

  async setFtpPassword(): Promise<void> {
    const password = await inputText({
      title: 'FTP Server Password',
      prompt: 'Password for the FTP account. Leave empty to clear the stored password.',
      password: true,
    });
    if (password === undefined) {
      return;
    }
    await this.store.setFtpPassword(password);
    void vscode.window.showInformationMessage(
      password ? 'FTP server password saved.' : 'FTP server password cleared.',
    );
    await this.offerRestart('FTP', this.ftpServer.status.running, () => this.stopFtp(), () => this.startFtp());
  }

  async openFtpRoot(): Promise<void> {
    const root = resolveLocalDir(this.store.getFtp().rootDir);
    await fs.promises.mkdir(root, { recursive: true });
    await vscode.env.openExternal(vscode.Uri.file(root));
  }

  async startTftp(): Promise<void> {
    if (this.tftpServer.status.running) {
      void vscode.window.showInformationMessage('The TFTP server is already running.');
      return;
    }

    const config = this.store.getTftp();
    let started = false;
    let failure: unknown;
    try {
      await this.tftpServer.start(config, (message) => this.log(message));
      started = true;
    } catch (error) {
      failure = error;
      if (
        (error as NodeJS.ErrnoException | undefined)?.code === 'EACCES' &&
        config.port < 1024 &&
        this.store.getPrivilegedPorts()
      ) {
        const result = await grantPrivilegedPort(config.port);
        this.log(`TFTP privileged-port setup: ${result.message}`);
        if (result.ok) {
          try {
            await this.tftpServer.start(config, (message) => this.log(message));
            started = true;
          } catch (retryError) {
            failure = retryError;
          }
        } else {
          failure = new Error(result.message);
        }
      }
    }
    if (!started) {
      this.reportStartError('TFTP', config.port, failure);
      return;
    }
    this.provider.refresh();
    const answer = await vscode.window.showInformationMessage(
      `TFTP server started: tftp://${config.host}:${config.port}`,
      'Open root folder',
    );
    if (answer) {
      await this.openTftpRoot();
    }
  }

  async stopTftp(): Promise<void> {
    if (!this.tftpServer.status.running) {
      return;
    }
    await this.tftpServer.stop();
    this.log('TFTP server stopped.');
    this.provider.refresh();
  }

  async configureTftp(): Promise<void> {
    const current = this.store.getTftp();

    const root = await promptDirectory(
      'TFTP Server Root Directory',
      current.rootDir,
      resolveLocalDir(current.rootDir),
    );
    if (root === undefined) {
      return;
    }

    const host = await inputText({
      title: 'TFTP Server Bind Address',
      prompt: 'Use 0.0.0.0 for all interfaces, or 127.0.0.1 for localhost only.',
      value: current.host,
      validate: required('Bind address'),
    });
    if (host === undefined) {
      return;
    }

    const port = await inputPort(
      'TFTP Server Port',
      'Listening port (default 69; ports below 1024 require administrator privileges)',
      current.port,
    );
    if (port === undefined) {
      return;
    }

    const mode = await pickOne(
      [
        { label: 'Read-only (reject uploads)', value: 'read-only' as ServerAccessMode },
        { label: 'Read-write (accept WRQ uploads)', value: 'read-write' as ServerAccessMode },
      ],
      {
        title: 'TFTP Access Mode',
        placeHolder: `Current: ${current.mode === 'read-write' ? 'read-write' : 'read-only'}`,
      },
    );
    if (!mode) {
      return;
    }

    const overwrite = await pickOne(
      [
        { label: 'Allow overwriting existing files', value: true },
        { label: 'Reject overwriting existing files', value: false },
      ],
      {
        title: 'TFTP Overwrite Policy',
        placeHolder: `Current: ${current.allowOverwrite ? 'overwrite allowed' : 'overwrite rejected'}`,
      },
    );
    if (!overwrite) {
      return;
    }

    const blockSize = await this.inputInteger(
      'TFTP Maximum Block Size',
      'Maximum blksize accepted by the server (8-65464, default 1468)',
      current.blockSize,
      8,
      65464,
    );
    if (blockSize === undefined) {
      return;
    }

    const timeoutMs = await this.inputInteger(
      'TFTP Timeout',
      'Timeout in milliseconds while waiting for ACK/DATA (100-60000)',
      current.timeoutMs,
      100,
      60000,
    );
    if (timeoutMs === undefined) {
      return;
    }

    const retries = await this.inputInteger(
      'TFTP Retries',
      'Number of retries after a timeout (0-50)',
      current.retries,
      0,
      50,
    );
    if (retries === undefined) {
      return;
    }

    const maxTransfers = await this.inputInteger(
      'TFTP Maximum Concurrent Transfers',
      'Maximum number of simultaneous transfers (1-100)',
      current.maxTransfers,
      1,
      100,
    );
    if (maxTransfers === undefined) {
      return;
    }

    await this.store.updateTftp({
      host: host.trim(),
      port,
      rootDir: root,
      mode: mode.value,
      allowOverwrite: overwrite.value,
      blockSize,
      timeoutMs,
      retries,
      maxTransfers,
    });
    this.provider.refresh();
    await this.offerRestart(
      'TFTP',
      this.tftpServer.status.running,
      () => this.stopTftp(),
      () => this.startTftp(),
    );
  }

  async openTftpRoot(): Promise<void> {
    const root = resolveLocalDir(this.store.getTftp().rootDir);
    await fs.promises.mkdir(root, { recursive: true });
    await vscode.env.openExternal(vscode.Uri.file(root));
  }

  private async inputInteger(
    title: string,
    prompt: string,
    value: number,
    minimum: number,
    maximum: number,
  ): Promise<number | undefined> {
    const raw = await inputText({
      title,
      prompt,
      value: String(value),
      validate: (input) => {
        const parsed = Number(input);
        if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
          return `Enter an integer between ${minimum} and ${maximum}`;
        }
        return undefined;
      },
    });
    if (raw === undefined) {
      return undefined;
    }
    return Number(raw);
  }

  private async offerRestart(
    kind: string,
    running: boolean,
    stop: () => Promise<void>,
    start: () => Promise<void>,
  ): Promise<void> {
    if (!running) {
      return;
    }
    const answer = await vscode.window.showInformationMessage(
      `${kind} server configuration saved. Restart now to apply it?`,
      'Restart now',
    );
    if (answer) {
      await stop();
      await start();
    }
  }

  private reportStartError(kind: string, port: number, error: unknown): void {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    let text = `${kind} server failed to start: ${errorMessage(error)}`;
    if (code === 'EACCES') {
      text += `\nPort ${port} requires administrator privileges. Run "Tasted Servers: Grant Privileged Port Access" (Linux), enable tasted.servers.privilegedPorts, or use a port above 1024.`;
    } else if (code === 'EADDRINUSE') {
      text += `\nPort ${port} is already in use by another process.`;
    }
    this.log(text.replace(/\n/g, ' '));
    void vscode.window.showErrorMessage(text, 'Show log').then((answer) => {
      if (answer === 'Show log') {
        this.output.show(true);
      }
    });
  }
}
