import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const TASK_FOLDER = 'FoundryReview'; // must match the task contribution in vss-extension.json
const backendUrl = process.env.BACKEND_URL;
if (!backendUrl) throw new Error('Set BACKEND_URL, for example: BACKEND_URL=https://my-app.azurewebsites.net npm run build');
const { protocol, hostname } = new URL(backendUrl);
if (protocol !== 'https:' && hostname !== 'localhost') throw new Error('BACKEND_URL must use https');

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
await build({
  entryPoints: ['src/main.ts', 'src/settings.ts', 'src/project.ts', 'src/pullRequest.ts'],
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
// Azure DevOps only updates a task when its own version rises, so it follows the extension.
// The major version stays 0, because pipelines name it as FoundryReview@0. Extension 1.2.3 has task 0.102.3.
const MINORS_PER_MAJOR = 100;
const { version } = JSON.parse(await readFile('vss-extension.json', 'utf8'));
const [Major, Minor, Patch] = version.split('.').map(Number);
const task = JSON.parse(await readFile('../task/task.json', 'utf8'));
await writeFile(`${TASK_FOLDER}/task.json`, `${JSON.stringify({ ...task, version: { Major: 0, Minor: Major * MINORS_PER_MAJOR + Minor, Patch } }, null, 2)}\n`);
await cp('static', 'dist', { recursive: true });
