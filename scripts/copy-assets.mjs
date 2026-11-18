import { cp, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dest = path.join(root, 'media', 'vendor');

const assets = [
  ['node_modules/@xterm/xterm/lib/xterm.js', 'xterm.js'],
  ['node_modules/@xterm/xterm/css/xterm.css', 'xterm.css'],
  ['node_modules/@xterm/addon-fit/lib/addon-fit.js', 'addon-fit.js'],
];

await mkdir(dest, { recursive: true });

for (const [relativeSource, targetName] of assets) {
  const source = path.join(root, relativeSource);
  if (!existsSync(source)) {
    console.error(`[copy-assets] 缺少 ${relativeSource}`);
    console.error('[copy-assets] 请先在扩展目录执行 npm install');
    process.exit(1);
  }
  await cp(source, path.join(dest, targetName));
  const mapSource = `${source}.map`;
  if (existsSync(mapSource)) {
    await cp(mapSource, path.join(dest, `${targetName}.map`));
  }
}

console.log('[copy-assets] xterm 资源已复制到 media/vendor');
