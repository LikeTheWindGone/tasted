export type ServerAccessMode = 'read-write' | 'read-only';

export interface FtpServerConfig {
  host: string;
  port: number;
  rootDir: string;
  user: string;
  allowAnonymous: boolean;
  mode: ServerAccessMode;
  pasvHost: string;
  pasvMin: number;
  pasvMax: number;
  maxConnections: number;
  idleTimeoutSeconds: number;
  dataTimeoutSeconds: number;
  passiveTimeoutSeconds: number;
}

export interface TftpServerConfig {
  host: string;
  port: number;
  rootDir: string;
  mode: ServerAccessMode;
  allowOverwrite: boolean;
  blockSize: number;
  timeoutMs: number;
  retries: number;
  maxTransfers: number;
}

export const DEFAULT_FTP_SERVER: FtpServerConfig = {
  host: '0.0.0.0',
  port: 21,
  rootDir: '${workspaceFolder}',
  user: 'tasted',
  allowAnonymous: false,
  mode: 'read-write',
  pasvHost: '',
  pasvMin: 0,
  pasvMax: 0,
  maxConnections: 20,
  idleTimeoutSeconds: 300,
  dataTimeoutSeconds: 120,
  passiveTimeoutSeconds: 30,
};

export const DEFAULT_TFTP_SERVER: TftpServerConfig = {
  host: '0.0.0.0',
  port: 69,
  rootDir: '${workspaceFolder}',
  mode: 'read-only',
  allowOverwrite: true,
  blockSize: 1468,
  timeoutMs: 3000,
  retries: 5,
  maxTransfers: 16,
};

export const FTP_SERVER_PASSWORD_KEY = 'tasted.ftpserver.password';
