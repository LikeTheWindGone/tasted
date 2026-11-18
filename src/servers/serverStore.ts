import * as vscode from 'vscode';
import {
  DEFAULT_FTP_SERVER,
  DEFAULT_TFTP_SERVER,
  FTP_SERVER_PASSWORD_KEY,
} from './serverTypes';
import type { FtpServerConfig, ServerAccessMode, TftpServerConfig } from './serverTypes';

export const SERVER_SECTION = 'tasted.servers';
export const FTP_SERVER_SECTION = 'tasted.servers.ftp';
export const TFTP_SERVER_SECTION = 'tasted.servers.tftp';

function numberValue(value: unknown, fallback: number, minimum: number, maximum: number): number {
  if (typeof value !== 'number' && typeof value !== 'string') {
    return fallback;
  }
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(Math.max(Math.trunc(parsed), minimum), maximum);
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function accessMode(value: unknown, fallback: ServerAccessMode): ServerAccessMode {
  return value === 'read-only' || value === 'read-write' ? value : fallback;
}

/**
 * Server settings live in VS Code configuration so users can edit them in
 * Settings or settings.json. The FTP password stays in SecretStorage.
 */
export class ServerStore {
  constructor(private readonly context: vscode.ExtensionContext) {}

  getFtp(): FtpServerConfig {
    const config = vscode.workspace.getConfiguration(FTP_SERVER_SECTION);
    return {
      host: stringValue(config.get('host'), DEFAULT_FTP_SERVER.host).trim() || DEFAULT_FTP_SERVER.host,
      port: numberValue(config.get('port'), DEFAULT_FTP_SERVER.port, 1, 65535),
      rootDir:
        stringValue(config.get('rootDir'), DEFAULT_FTP_SERVER.rootDir).trim() ||
        DEFAULT_FTP_SERVER.rootDir,
      user: stringValue(config.get('user'), DEFAULT_FTP_SERVER.user).trim() || DEFAULT_FTP_SERVER.user,
      allowAnonymous: booleanValue(
        config.get('allowAnonymous'),
        DEFAULT_FTP_SERVER.allowAnonymous,
      ),
      mode: accessMode(config.get('mode'), DEFAULT_FTP_SERVER.mode),
      pasvHost: stringValue(config.get('pasvHost'), DEFAULT_FTP_SERVER.pasvHost).trim(),
      pasvMin: numberValue(config.get('pasvMin'), DEFAULT_FTP_SERVER.pasvMin, 0, 65535),
      pasvMax: numberValue(config.get('pasvMax'), DEFAULT_FTP_SERVER.pasvMax, 0, 65535),
      maxConnections: numberValue(
        config.get('maxConnections'),
        DEFAULT_FTP_SERVER.maxConnections,
        1,
        1000,
      ),
      idleTimeoutSeconds: numberValue(
        config.get('idleTimeoutSeconds'),
        DEFAULT_FTP_SERVER.idleTimeoutSeconds,
        30,
        86400,
      ),
      dataTimeoutSeconds: numberValue(
        config.get('dataTimeoutSeconds'),
        DEFAULT_FTP_SERVER.dataTimeoutSeconds,
        5,
        3600,
      ),
      passiveTimeoutSeconds: numberValue(
        config.get('passiveTimeoutSeconds'),
        DEFAULT_FTP_SERVER.passiveTimeoutSeconds,
        5,
        3600,
      ),
    };
  }

  getTftp(): TftpServerConfig {
    const config = vscode.workspace.getConfiguration(TFTP_SERVER_SECTION);
    return {
      host: stringValue(config.get('host'), DEFAULT_TFTP_SERVER.host).trim() || DEFAULT_TFTP_SERVER.host,
      port: numberValue(config.get('port'), DEFAULT_TFTP_SERVER.port, 1, 65535),
      rootDir:
        stringValue(config.get('rootDir'), DEFAULT_TFTP_SERVER.rootDir).trim() ||
        DEFAULT_TFTP_SERVER.rootDir,
      mode: accessMode(config.get('mode'), DEFAULT_TFTP_SERVER.mode),
      allowOverwrite: booleanValue(
        config.get('allowOverwrite'),
        DEFAULT_TFTP_SERVER.allowOverwrite,
      ),
      blockSize: numberValue(config.get('blockSize'), DEFAULT_TFTP_SERVER.blockSize, 8, 65464),
      timeoutMs: numberValue(config.get('timeoutMs'), DEFAULT_TFTP_SERVER.timeoutMs, 100, 60000),
      retries: numberValue(config.get('retries'), DEFAULT_TFTP_SERVER.retries, 0, 50),
      maxTransfers: numberValue(
        config.get('maxTransfers'),
        DEFAULT_TFTP_SERVER.maxTransfers,
        1,
        1000,
      ),
    };
  }

  getPrivilegedPorts(): boolean {
    const config = vscode.workspace.getConfiguration(SERVER_SECTION);
    return booleanValue(config.get('privilegedPorts'), false);
  }

  async setPrivilegedPorts(enabled: boolean): Promise<void> {
    await vscode.workspace
      .getConfiguration(SERVER_SECTION)
      .update('privilegedPorts', enabled, vscode.ConfigurationTarget.Global);
  }

  async updateFtp(patch: Partial<FtpServerConfig>): Promise<FtpServerConfig> {
    const config = vscode.workspace.getConfiguration(FTP_SERVER_SECTION);
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) {
        await config.update(key, value, vscode.ConfigurationTarget.Global);
      }
    }
    return this.getFtp();
  }

  async updateTftp(patch: Partial<TftpServerConfig>): Promise<TftpServerConfig> {
    const config = vscode.workspace.getConfiguration(TFTP_SERVER_SECTION);
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) {
        await config.update(key, value, vscode.ConfigurationTarget.Global);
      }
    }
    return this.getTftp();
  }

  async getFtpPassword(): Promise<string | undefined> {
    return this.context.secrets.get(FTP_SERVER_PASSWORD_KEY);
  }

  async setFtpPassword(password: string): Promise<void> {
    if (password) {
      await this.context.secrets.store(FTP_SERVER_PASSWORD_KEY, password);
    } else {
      await this.context.secrets.delete(FTP_SERVER_PASSWORD_KEY);
    }
  }
}
