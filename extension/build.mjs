import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const TASK_FOLDER = 'FoundryReview'; // must match the task contribution in vss-extension.json
const backendUrl = process.env.BACKEND_URL;
if (!backendUrl) throw new Error('Set BACKEND_URL, for example: BACKEND_URL=https://my-app.azurewebsites.net npm run build');
const { protocol, hostname } = new URL(backendUrl);
if (protocol !== 'https:' && hostname !== 'localhost') throw new Error('BACKEND_URL must use https');

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
await build({
  entryPoints: ['src/main.ts', 'src/settings.ts'],
  outdir: 'dist',
  bundle: true,
  minify: true,
  platform: 'browser',
  target: 'es2022',
  format: 'iife',
  define: { BACKEND_URL: JSON.stringify(backendUrl) },
  logLevel: 'info',
});
await rm(TASK_FOLDER, { recursive: true, force: true });
await build({
  entryPoints: ['../task/src/index.ts'],
  outfile: `${TASK_FOLDER}/index.js`,
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  define: { BACKEND_URL: JSON.stringify(backendUrl) },
  logLevel: 'info',
});
// The agent must read the bundle as CommonJS, whatever folder it is in.
await writeFile(`${TASK_FOLDER}/package.json`, '{ "type": "commonjs" }\n');
await cp('../task/task.json', `${TASK_FOLDER}/task.json`);
await cp('static', 'dist', { recursive: true });
