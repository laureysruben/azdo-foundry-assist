import { copyFile, mkdir } from 'node:fs/promises';
import { build } from 'esbuild';

const backendUrl = process.env.BACKEND_URL;
if (!backendUrl) throw new Error('Set BACKEND_URL, for example: BACKEND_URL=https://my-app.azurewebsites.net npm run build');
const { protocol, hostname } = new URL(backendUrl);
if (protocol !== 'https:' && hostname !== 'localhost') throw new Error('BACKEND_URL must use https');

await mkdir('dist', { recursive: true });
await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/summary.js',
  bundle: true,
  minify: true,
  platform: 'browser',
  target: 'es2022',
  format: 'iife',
  define: { BACKEND_URL: JSON.stringify(backendUrl) },
  logLevel: 'info',
});
await copyFile('static/summary.html', 'dist/summary.html');
