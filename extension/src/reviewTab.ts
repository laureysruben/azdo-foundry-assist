import type { Feature } from '@assist/shared';
import { el, messageOf } from './dom';
import type { ReviewPipeline, ReviewRun } from './reviewPipeline';

const REFRESH_MS = 10_000;

interface TabOptions {
  readonly pipeline: ReviewPipeline;
  readonly getFeatures: (projectId: string, repositoryId: string) => Promise<readonly Feature[]>;
}

/** Starts a review and follows it. The comments themselves appear in the pull request. */
export async function showReviewTab(root: HTMLElement, { pipeline, getFeatures }: TabOptions): Promise<void> {
  const button = el('button', { type: 'button', disabled: true }, 'Review with AI');
  const status = el('p', { role: 'status' }, 'Loading…');
  const last = el('div');
  root.replaceChildren(el('div', { className: 'toolbar' }, button), status, last);

  const showRun = (run: ReviewRun | null) => {
    button.disabled = run?.isRunning ?? false;
    if (!run) { status.textContent = 'There is no review of this pull request yet.'; return; }
    const text = run.isRunning ? 'The review is running. This can take a few minutes.' : run.hasFailed ? 'The last review did not finish.' : 'The last review is done.';
    status.replaceChildren(`${text} `, el('a', { href: run.url, target: '_blank', rel: 'noopener' }, 'Open the pipeline run'));
  };
  const refresh = async (): Promise<void> => {
    const [run, summary] = await Promise.all([pipeline.getLastRun(), pipeline.getSummary()]);
    showRun(run);
    last.replaceChildren(...(summary ? [el('h2', {}, 'Last result'), el('p', {}, toPlainText(summary))] : []));
    if (run?.isRunning) setTimeout(() => void refresh().catch(showError), REFRESH_MS);
  };
  const showError = (error: unknown) => {
    status.textContent = messageOf(error);
    button.disabled = false;
  };

  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = 'Starting…';
    try {
      showRun(await pipeline.start());
      setTimeout(() => void refresh().catch(showError), REFRESH_MS);
    } catch (error) {
      showError(error);
    }
  });

  try {
    const { projectId, repositoryId } = await pipeline.getIds();
    if (!(await getFeatures(projectId, repositoryId)).includes('review')) status.textContent = 'Reviews are turned off for this project or repository.';
    else if (!(await pipeline.isSetUp())) status.textContent = 'Reviews are not set up for this repository. A project administrator can do that under Project settings > Foundry Assist.';
    else await refresh();
  } catch (error) {
    status.textContent = messageOf(error);
  }
}

/** The summary is Markdown with only a few marks. */
const toPlainText = (markdown: string) => markdown.replaceAll('**', '').replace(/\\([^\w\s])/g, '$1');
