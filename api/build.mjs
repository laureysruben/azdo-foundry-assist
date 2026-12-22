// Bundles the API into dist/, a self-contained folder that can be deployed as is.
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { build } from 'esbuild';

await mkdir('dist', { recursive: true });
await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.cjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['@azure/functions-core'], // provided by the Functions runtime
  sourcemap: true,
  logLevel: 'info',
});
await copyFile('host.json', 'dist/host.json');
await writeFile('dist/package.json', `${JSON.stringify({ name: 'assist-api', version: '0.0.1', main: 'index.cjs' }, null, 2)}\n`);
if (existsSync('local.settings.json')) await copyFile('local.settings.json', 'dist/local.settings.json');
