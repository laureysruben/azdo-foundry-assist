const ESCAPES: Readonly<Record<string, string>> = { '%': '%AZP25', '\r': '%0D', '\n': '%0A' };

/** Agent commands that show a warning. Escaped, so that text cannot start another agent command. */
export function toWarning(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Unknown error';
  const text = message.replace(/[%\r\n]/g, (character) => ESCAPES[character] ?? '');
  return `##vso[task.logissue type=warning]The AI review did not finish. ${text}\n##vso[task.complete result=SucceededWithIssues;]The AI review did not finish.`;
}
