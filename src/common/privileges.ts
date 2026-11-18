import { execFile } from 'node:child_process';

export interface PrivilegeResult {
  ok: boolean;
  message: string;
}

function messageOf(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const stderr = (error as NodeJS.ErrnoException & { stderr?: string | Buffer }).stderr;
  const detail = stderr ? String(stderr).trim() : '';
  return detail || error.message;
}

function runPkexec(arguments_: string[]): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    execFile('pkexec', arguments_, { timeout: 120000 }, (error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

/**
 * VS Code extensions cannot elevate their own extension host. On Linux, this
 * asks polkit for authorization to lower the kernel's unprivileged-port
 * boundary so the current process can bind ports such as FTP 21 or TFTP 69.
 * The change is system-wide and lasts until the next reboot.
 */
export async function grantPrivilegedPort(port: number): Promise<PrivilegeResult> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, message: `Invalid port: ${port}` };
  }

  if (process.platform !== 'linux') {
    return {
      ok: false,
      message:
        'Automatic privileged-port setup is only supported on Linux. Start VS Code as administrator, or use a port above 1024.',
    };
  }

  const getuid = (process as NodeJS.Process & { getuid?: () => number }).getuid;
  if (typeof getuid === 'function' && getuid() === 0) {
    return {
      ok: true,
      message: `Tasted is running as root; privileged port ${port} is already allowed.`,
    };
  }

  try {
    await runPkexec(['sysctl', '-w', `net.ipv4.ip_unprivileged_port_start=${port}`]);
    return {
      ok: true,
      message: `Administrator authorization granted. Unprivileged processes can bind ports ${port}-65535 until the next reboot.`,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
      return {
        ok: false,
        message:
          'pkexec was not found. Install polkit, start VS Code as administrator, or use a port above 1024.',
      };
    }
    return { ok: false, message: `Administrator authorization failed: ${messageOf(error)}` };
  }
}
