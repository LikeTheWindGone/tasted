import { build, context } from 'esbuild';

const watch = process.argv.includes('--watch');

/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: 'dist/extension.js',
  sourcemap: true,
  minify: false,
  logLevel: 'info',
  // 原生模块与带二进制的依赖不打包，运行时从 node_modules 加载
  external: ['vscode', 'serialport', '@serialport/*', 'iconv-lite'],
};

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  console.log('[esbuild] watching...');
} else {
  await build(options);
  console.log('[esbuild] dist/extension.js 构建完成');
}
