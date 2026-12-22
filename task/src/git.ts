import { execFile } from 'node:child_process';

const TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 5_000_000;
const TOO_MUCH_OUTPUT = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';

export interface GitOutput {
  readonly code: number;
  readonly output: Buffer;
  /** True when there was more output than fits. */
  readonly truncated: boolean;
}
/** Runs one Git command in a repository. Only throws when Git itself cannot run or takes too long. */
export type Git = (...parameters: readonly string[]) => Promise<GitOutput>;

/** Without a shell, and without anything a repository could configure. Paths are always taken literally. */
export function createGit(directory: string): Git {
  // The agent can run a task as another user than the one that checked out the code.
  const options = ['-c', 'safe.directory=*', '-c', 'core.quotePath=false', '--literal-pathspecs', '--no-pager'];
  return (...parameters) =>
    new Promise((resolve, reject) => {
      const settings = { cwd: directory, encoding: 'buffer', timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true } as const;
      execFile('git', [...options, ...parameters], settings, (error, output) => {
        if (!error) return resolve({ code: 0, output, truncated: false });
        if (error.code === TOO_MUCH_OUTPUT) return resolve({ code: 0, output, truncated: true });
        if (typeof error.code === 'number') return resolve({ code: error.code, output, truncated: false });
        reject(new Error(`Git could not finish: ${error.killed ? 'it took too long' : error.code}`));
      });
    });
}

/** Undefined when the file does not exist. Null when it is binary or too large. */
export async function readBlob(git: Git, commit: string, path: string, maxBytes: number): Promise<string | null | undefined> {
  const { code, output, truncated } = await git('cat-file', 'blob', `${commit}:${path}`);
  if (code !== 0) return undefined;
  if (truncated || output.byteLength > maxBytes || output.includes(0)) return null;
  return output.toString('utf8');
}
