import { structuredPatch } from 'diff';

const CONTEXT_LINES = 5;
const DIFF_TIMEOUT_MS = 5_000;

export interface FileDiff {
  readonly text: string;
  /** Lines of the new file that appear in the diff. Comments can only be placed on these. */
  readonly lines: ReadonlyMap<number, string>;
}

/** A diff with new-file line numbers on every line, so the model does not have to count. Null when it takes too long. */
export function createDiff(before: string, after: string): FileDiff | null {
  const patch = structuredPatch('', '', normalize(before), normalize(after), '', '', { context: CONTEXT_LINES, timeout: DIFF_TIMEOUT_MS });
  if (!patch) return null;
  const lines = new Map<number, string>();
  const output = patch.hunks.flatMap((hunk) => {
    let number = hunk.newStart;
    const rows = hunk.lines
      .filter((line) => !line.startsWith('\\')) // "\ No newline at end of file"
      .map((line) => {
        const [sign, content] = [line.slice(0, 1), line.slice(1)];
        if (sign === '-') return `- ${content}`;
        lines.set(number, content);
        return `${sign}${number++} ${content}`;
      });
    return ['@@', ...rows];
  });
  return { text: output.join('\n'), lines };
}

const normalize = (text: string) => text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
