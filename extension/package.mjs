import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { forPublisher } from './publisherManifest.mjs';

const MANIFEST = 'vss-extension.publisher.json';
const { publisher } = parseArgs({ options: { publisher: { type: 'string' } } }).values;
await writeFile(MANIFEST, `${JSON.stringify(forPublisher(await readFile('vss-extension.json', 'utf8'), publisher), null, 2)}\n`);
// Started with Node itself, because Windows cannot start the "tfx" command without a shell.
const tfx = createRequire(import.meta.url).resolve('tfx-cli/_build/tfx-cli.js');
const { status, error } = spawnSync(process.execPath, [tfx, 'extension', 'create', '--manifest-globs', MANIFEST, '--output-path', 'dist-package/'], { stdio: 'inherit' });
if (error) throw error;
process.exitCode = status ?? 1;
