import * as vscode from 'vscode';
import { resolveLocalDir } from '../common/paths';
import { ServerStore } from './serverStore';
import { FtpServerService } from './ftpServer';
import { TftpServerService } from './tftpServer';

export type ServerNodeKind = 'ftp' | 'tftp' | 'detail';

export class ServerTreeItem extends vscode.TreeItem {
  constructor(
    public readonly kind: ServerNodeKind,
    label: string,
    collapsible: vscode.TreeItemCollapsibleState,
  ) {
    super(label, collapsible);
  }
}

export class ServersTreeProvider implements vscode.TreeDataProvider<ServerTreeItem> {
  private readonly emitter = new vscode.EventEmitter<ServerTreeItem | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(
    private readonly ftpServer: FtpServerService,
    private readonly tftpServer: TftpServerService,
    private readonly store: ServerStore,
  ) {}

  refresh(): void {
    this.emitter.fire();
  }

  getTreeItem(element: ServerTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: ServerTreeItem): ServerTreeItem[] {
    if (!element) {
      return [this.ftpItem(), this.tftpItem()];
    }
    if (element.kind === 'ftp') {
      return this.ftpDetails();
    }
    if (element.kind === 'tftp') {
      return this.tftpDetails();
    }
    return [];
  }

  private ftpItem(): ServerTreeItem {
    const status = this.ftpServer.status;
    const config = this.store.getFtp();
    const host = status.running ? status.host : config.host;
    const port = status.running ? status.port : config.port;
    const root = status.running ? status.rootDir : resolveLocalDir(config.rootDir);
    const mode = status.running ? status.mode : config.mode;

    const item = new ServerTreeItem(
      'ftp',
      'FTP Server',
      vscode.TreeItemCollapsibleState.Collapsed,
    );
    item.id = 'server:ftp';
    item.description = status.running ? `Running · ${host}:${port}` : 'Stopped';
    item.iconPath = new vscode.ThemeIcon(status.running ? 'server-process' : 'server');
    item.contextValue = status.running ? 'ftpServerRunning' : 'ftpServerStopped';
    item.tooltip = [
      'FTP Server',
      `Status: ${status.running ? 'running' : 'stopped'}`,
      `Address: ftp://${host}:${port}`,
      `Root: ${root}`,
      `User: ${status.running ? status.user : config.user}`,
      `Anonymous: ${
        (status.running ? status.allowAnonymous : config.allowAnonymous) ? 'allowed' : 'not allowed'
      }`,
      `Mode: ${mode === 'read-only' ? 'read-only' : 'read-write'}`,
      '',
      'Right-click to start, stop, or configure the server',
    ].join('\n');
    return item;
  }

  private tftpItem(): ServerTreeItem {
    const status = this.tftpServer.status;
    const config = this.store.getTftp();
    const host = status.running ? status.host : config.host;
    const port = status.running ? status.port : config.port;
    const root = status.running ? status.rootDir : resolveLocalDir(config.rootDir);
    const mode = status.running ? status.mode : config.mode;

    const item = new ServerTreeItem(
      'tftp',
      'TFTP Server',
      vscode.TreeItemCollapsibleState.Collapsed,
    );
    item.id = 'server:tftp';
    item.description = status.running
      ? `Running · ${host}:${port}${status.activeTransfers ? ` · ${status.activeTransfers} transfers` : ''}`
      : 'Stopped';
    item.iconPath = new vscode.ThemeIcon(status.running ? 'server-process' : 'radio-tower');
    item.contextValue = status.running ? 'tftpServerRunning' : 'tftpServerStopped';
    item.tooltip = [
      'TFTP Server',
      `Status: ${status.running ? 'running' : 'stopped'}`,
      `Address: tftp://${host}:${port}`,
      `Root: ${root}`,
      `Mode: ${mode === 'read-write' ? 'read-write' : 'read-only'}`,
      '',
      'Right-click to start, stop, or configure the server',
    ].join('\n');
    return item;
  }

  private ftpDetails(): ServerTreeItem[] {
    const status = this.ftpServer.status;
    const config = this.store.getFtp();
    const host = status.running ? status.host : config.host;
    const port = status.running ? status.port : config.port;
    const root = status.running ? status.rootDir : resolveLocalDir(config.rootDir);
    const mode = status.running ? status.mode : config.mode;
    const maxConnections = status.running ? status.maxConnections : config.maxConnections;

    return [
      this.detail('Status', status.running ? 'Running' : 'Stopped', status.running ? 'pass' : 'circle-slash'),
      this.detail('Address', `ftp://${host}:${port}`, 'globe'),
      this.detail('Root', root, 'folder'),
      this.detail(
        'Account',
        `${status.running ? status.user : config.user}${
          (status.running ? status.allowAnonymous : config.allowAnonymous) ? ' · anonymous allowed' : ''
        }`,
        'account',
      ),
      this.detail('Mode', mode === 'read-only' ? 'Read-only' : 'Read-write', 'shield'),
      this.detail(
        'Connections',
        `${status.connections}/${maxConnections} active sessions · ${status.logins} logins`,
        'plug',
      ),
    ];
  }

  private tftpDetails(): ServerTreeItem[] {
    const status = this.tftpServer.status;
    const config = this.store.getTftp();
    const host = status.running ? status.host : config.host;
    const port = status.running ? status.port : config.port;
    const root = status.running ? status.rootDir : resolveLocalDir(config.rootDir);
    const mode = status.running ? status.mode : config.mode;

    return [
      this.detail('Status', status.running ? 'Running' : 'Stopped', status.running ? 'pass' : 'circle-slash'),
      this.detail('Address', `tftp://${host}:${port}`, 'globe'),
      this.detail('Root', root, 'folder'),
      this.detail('Mode', mode === 'read-write' ? 'Read-write (WRQ accepted)' : 'Read-only (WRQ rejected)', 'shield'),
      this.detail(
        'Transfers',
        `${status.activeTransfers} active · max block ${status.running ? status.blockSize : config.blockSize} bytes`,
        'sync',
      ),
    ];
  }

  private detail(label: string, description: string, icon: string): ServerTreeItem {
    const item = new ServerTreeItem('detail', label, vscode.TreeItemCollapsibleState.None);
    item.description = description;
    item.contextValue = 'serverDetail';
    item.iconPath = new vscode.ThemeIcon(icon);
    item.tooltip = `${label}: ${description}`;
    return item;
  }
}
