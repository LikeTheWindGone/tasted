import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * 把 FTP/TFTP 的 POSIX 路径解析到服务器根目录内。
 * 任何 ".." 都会被限制在根目录，不允许逃逸。
 */
export function resolveInsideRoot(root: string, serverPath: string): string | undefined {
  const normalized = path.posix.normalize(`/${serverPath.replace(/\\/g, '/')}`);
  const stack: string[] = [];

  for (const part of normalized.split('/')) {
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      stack.pop();
    } else {
      stack.push(part);
    }
  }

  const candidate = path.resolve(root, ...stack);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    return undefined;
  }
  return candidate;
}

/**
 * 防止根目录内的符号链接指向根目录之外。
 * candidate 必须存在；不存在时返回 false。
 */
export async function realPathInside(root: string, candidate: string): Promise<boolean> {
  try {
    const real = await fs.promises.realpath(candidate);
    return real === root || real.startsWith(root + path.sep);
  } catch {
    return false;
  }
}
