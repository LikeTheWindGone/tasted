import * as vscode from 'vscode';
import { SerialPort } from 'serialport';
import { errorMessage, isUserCancelled } from './common/errors';
import { SerialPanel, openSerialLogFolder } from './serial/panel';
import { SerialPortsProvider } from './serial/portsTree';
import { SerialService, defaultSerialOptions } from './serial/serialService';
import { ServerActions } from './servers/serverActions';
import { FtpServerService } from './servers/ftpServer';
import { ServerStore } from './servers/serverStore';
import { ServersTreeProvider } from './servers/serversTree';
import { TftpServerService } from './servers/tftpServer';

async function openSerial(
  context: vscode.ExtensionContext,
  service: SerialService,
  portPath?: string,
): Promise<void> {
  let path = portPath;

  if (!path) {
    let ports: Awaited<ReturnType<typeof SerialPort.list>>;
    try {
      ports = await SerialPort.list();
    } catch (error) {
      throw new Error(`Unable to enumerate serial ports: ${errorMessage(error)}`);
    }

    const items = ports
      .filter((port) => Boolean(port.path))
      .map((port) => ({
        label: port.path,
        description: [port.manufacturer, port.serialNumber].filter(Boolean).join(' · '),
        value: port.path,
      }));

    if (!items.length) {
      void vscode.window.showWarningMessage(
        'No serial ports found. Check the device connection and permissions, then refresh.',
      );
      return;
    }

    const picked = await vscode.window.showQuickPick(items, {
      title: 'Select Serial Port',
      placeHolder: 'Choose a serial device to open',
      ignoreFocusOut: true,
    });
    if (!picked) {
      return;
    }
    path = picked.value;
  }

  if (!path) {
    return;
  }
  SerialPanel.open(context, service, defaultSerialOptions(path));
}

export function activate(context: vscode.ExtensionContext): void {
  const serialService = new SerialService(context);
  const serialTree = new SerialPortsProvider(serialService);

  const serverStore = new ServerStore(context);
  const ftpServerService = new FtpServerService();
  const tftpServerService = new TftpServerService();
  const serversTree = new ServersTreeProvider(ftpServerService, tftpServerService, serverStore);
  const serverOutput = vscode.window.createOutputChannel('Tasted Servers');
  const serverActions = new ServerActions(
    serverStore,
    ftpServerService,
    tftpServerService,
    serversTree,
    serverOutput,
  );

  const serverStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
  serverStatus.command = 'workbench.view.extension.tasted';
  const updateServerStatus = (): void => {
    const ftp = ftpServerService.status;
    const tftp = tftpServerService.status;
    serverStatus.text = `$(server) ${ftp.running ? `FTP:${ftp.port}` : 'FTP off'} · ${
      tftp.running ? `TFTP:${tftp.port}` : 'TFTP off'
    }`;
    serverStatus.tooltip = [
      `FTP server: ${ftp.running ? `running at ftp://${ftp.host}:${ftp.port}` : 'stopped'}`,
      `TFTP server: ${tftp.running ? `running at tftp://${tftp.host}:${tftp.port}` : 'stopped'}`,
      `TFTP active transfers: ${tftp.activeTransfers}`,
      'Click to open the Tasted view',
    ].join('\n');
    serverStatus.show();
  };
  const onServerChange = (): void => {
    serversTree.refresh();
    updateServerStatus();
  };
  ftpServerService.on('change', onServerChange);
  tftpServerService.on('change', onServerChange);
  updateServerStatus();

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('tasted.serialPorts', serialTree),
    vscode.window.registerTreeDataProvider('tasted.servers', serversTree),
    serialService.onDidChangeState(() => serialTree.refresh()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('tasted.servers')) {
        serversTree.refresh();
      }
    }),
    serverOutput,
    serverStatus,
    new vscode.Disposable(() => {
      ftpServerService.removeListener('change', onServerChange);
      tftpServerService.removeListener('change', onServerChange);
      void ftpServerService.stop();
      void tftpServerService.stop();
    }),
    new vscode.Disposable(() => {
      SerialPanel.disposeAll();
      serialService.dispose();
    }),
  );

  const register = (id: string, handler: (...args: any[]) => unknown): void => {
    context.subscriptions.push(vscode.commands.registerCommand(id, handler));
  };

  const guarded = (
    handler: (...args: any[]) => Promise<unknown>,
  ): ((...args: any[]) => void) => {
    return (...args: any[]) => {
      void handler(...args).catch((error) => {
        if (!isUserCancelled(error)) {
          void vscode.window.showErrorMessage(errorMessage(error));
        }
      });
    };
  };

  // ── 串口 ────────────────────────────────────────────────────────────
  register('tasted.serial.refreshPorts', () => serialTree.refresh());
  register('tasted.serial.openPort', guarded((arg?: string | { path?: string }) => {
    const path = typeof arg === 'string' ? arg : arg?.path;
    return openSerial(context, serialService, path);
  }));
  register('tasted.serial.openTerminal', guarded(() => openSerial(context, serialService)));
  register('tasted.serial.closeTerminal', () => {
    SerialPanel.active?.dispose();
  });
  register('tasted.serial.configure', guarded(async () => {
    const panel = SerialPanel.active;
    if (!panel) {
      void vscode.window.showInformationMessage('Open a serial terminal from the Serial Ports view first.');
      return;
    }
    await panel.configureDialog();
  }));
  register('tasted.serial.sendFile', guarded(async () => {
    const panel = SerialPanel.active;
    if (!panel) {
      void vscode.window.showInformationMessage('Open a serial terminal from the Serial Ports view first.');
      return;
    }
    await panel.sendFileDialog();
  }));
  register('tasted.serial.openLogFolder', guarded(() => openSerialLogFolder(context)));
  register('tasted.serial.openSettings', () =>
    vscode.commands.executeCommand('workbench.action.openSettings', 'tasted.serial'),
  );

  // ── 服务器 ──────────────────────────────────────────────────────────
  register('tasted.servers.refresh', () => serversTree.refresh());
  register('tasted.servers.showLog', () => serverActions.showLog());
  register('tasted.servers.startFtp', guarded(() => serverActions.startFtp()));
  register('tasted.servers.stopFtp', guarded(() => serverActions.stopFtp()));
  register('tasted.servers.configureFtp', guarded(() => serverActions.configureFtp()));
  register('tasted.servers.openFtpRoot', guarded(() => serverActions.openFtpRoot()));
  register('tasted.servers.startTftp', guarded(() => serverActions.startTftp()));
  register('tasted.servers.stopTftp', guarded(() => serverActions.stopTftp()));
  register('tasted.servers.configureTftp', guarded(() => serverActions.configureTftp()));
  register('tasted.servers.openTftpRoot', guarded(() => serverActions.openTftpRoot()));
  register('tasted.servers.setFtpPassword', guarded(() => serverActions.setFtpPassword()));
  register('tasted.servers.grantPrivilegedPorts', guarded(() => serverActions.grantPrivilegedPorts()));
  register('tasted.servers.openSettings', guarded(() => serverActions.openSettings()));
}

export function deactivate(): void {
  // 资源由 context.subscriptions 统一释放
}
