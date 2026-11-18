import * as vscode from 'vscode';
import { SerialPort } from 'serialport';
import { errorMessage } from '../common/errors';
import { SerialService } from './serialService';

export class SerialPortsProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly emitter = new vscode.EventEmitter<vscode.TreeItem | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly service: SerialService) {}

  refresh(): void {
    this.emitter.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    if (element) {
      return [];
    }

    let ports: Awaited<ReturnType<typeof SerialPort.list>>;
    try {
      ports = await SerialPort.list();
    } catch (error) {
      const item = new vscode.TreeItem('Unable to enumerate serial ports', vscode.TreeItemCollapsibleState.None);
      item.description = errorMessage(error).split('\n')[0];
      item.tooltip = errorMessage(error);
      item.iconPath = new vscode.ThemeIcon('warning');
      item.contextValue = 'serialError';
      return [item];
    }

    if (!ports.length) {
      return [];
    }

    const connectedPaths = new Set(this.service.connectedPaths());
    return ports
      .filter((port) => Boolean(port.path))
      .map((port) => {
        const active = connectedPaths.has(port.path);
        const item = new vscode.TreeItem(port.path, vscode.TreeItemCollapsibleState.None);
        const details = [port.manufacturer, port.serialNumber].filter(Boolean).join(' · ');
        item.description = active ? 'Connected' : details;
        item.tooltip = [
          `Device: ${port.path}`,
          port.manufacturer ? `Manufacturer: ${port.manufacturer}` : '',
          port.serialNumber ? `Serial number: ${port.serialNumber}` : '',
          port.pnpId ? `PnP ID: ${port.pnpId}` : '',
          port.vendorId ? `VID: ${port.vendorId}` : '',
          port.productId ? `PID: ${port.productId}` : '',
          '',
          'Click to open the serial terminal',
        ]
          .filter((line) => line !== '')
          .join('\n');
        item.iconPath = new vscode.ThemeIcon(active ? 'debug-connected' : 'plug');
        item.contextValue = 'serialPort';
        item.command = {
          command: 'tasted.serial.openPort',
          title: 'Open Serial Port',
          arguments: [port.path],
        };
        return item;
      });
  }
}
