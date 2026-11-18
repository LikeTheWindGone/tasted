import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';

function workspaceRoot(): string {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? os.homedir();
}

function expandDirectory(raw: string): string {
  const root = workspaceRoot();
  let expanded = raw.replace(/\$\{workspaceFolder\}|\$\{workspaceRoot\}/gi, root);
  expanded = expanded.replace(/^~(?=$|[\\/])/, os.homedir());
  if (!path.isAbsolute(expanded)) {
    expanded = path.resolve(root, expanded);
  }
  return path.normalize(expanded);
}

/**
 * 把配置的目录展开为绝对路径。
 * 空值回退到工作区根目录。
 */
export function resolveLocalDir(raw: string | undefined): string {
  return expandDirectory((raw && raw.trim()) || '${workspaceFolder}');
}

export function resolveLogDirectory(context: vscode.ExtensionContext): string {
  const configured = vscode.workspace
    .getConfiguration('tasted.serial')
    .get<string>('logDirectory', '')
    .trim();
  if (!configured) {
    return path.join(context.globalStorageUri.fsPath, 'logs');
  }
  return expandDirectory(configured);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, index);
  return `${index === 0 || value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

export function timestampForFile(date = new Date()): string {
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}
