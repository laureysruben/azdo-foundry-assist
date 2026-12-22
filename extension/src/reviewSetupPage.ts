import { getReviewMode, REVIEW_MODES, type AutoReview, type ReviewSettings, type ReviewSettingsReply } from '@assist/shared';
import type { AdminClient } from './adminClient';
import { el, messageOf } from './dom';
import { createReviewFile } from './reviewFile';
import { describeHistory } from './settingsSection';
import { getStatus, type RepositorySetup, type ReviewSetup, type SetupStatus } from './reviewSetup';

const MODE_NAMES: Readonly<Record<AutoReview, string>> = { first: 'New pull requests', every: 'Every update', request: 'On request', off: 'Off' };
const STATUS_NAMES: Readonly<Record<SetupStatus, string>> = {
  empty: 'Empty repository',
  off: 'Off',
  new: 'Not set up',
  waiting: 'Waiting for the merge of the setup',
  outdated: 'The pipeline file differs from these settings',
  unfinished: 'File is ready, setup is not finished',
  ready: 'Working',
};

interface Row {
  readonly repository: RepositorySetup;
  readonly box: HTMLInputElement;
  readonly mode: HTMLSelectElement;
  readonly status: HTMLElement;
}
interface PageOptions {
  readonly client: Pick<AdminClient, 'getReviewSettings' | 'saveReviewSettings'>;
  readonly setup: ReviewSetup;
  readonly projectId: string;
}

/** The repositories of a project, when each gets reviews, and buttons to set that up. */
export async function showReviewSetup(root: HTMLElement, { client, setup, projectId }: PageOptions): Promise<void> {
  const load = async (message = '') => {
    try {
      const [reply, repositories] = await Promise.all([client.getReviewSettings(projectId), setup.load()]);
      show(reply, repositories, message);
    } catch (error) {
      root.replaceChildren(heading(), el('p', {}, messageOf(error)));
    }
  };

  const show = (reply: ReviewSettingsReply, repositories: readonly RepositorySetup[], message: string) => {
    const pool = el('input', { type: 'text', value: reply.settings.pool ?? '', maxLength: 100 });
    const rows = repositories.map((repository) => createRow(repository, reply.settings));
    const apply = el('button', { type: 'button' }, 'Save and set up selected');
    const remove = el('button', { type: 'button', className: 'secondary' }, 'Remove from selected');
    const status = el('p', { role: 'status' }, message);
    const form = el('fieldset', {},
      el('label', { className: 'field' }, 'Agent pool (empty for the agents that Microsoft hosts)', pool),
      el('table', {}, el('thead', {}, el('tr', {}, ...['Repository', 'Automatic review', 'Status'].map((text) => el('th', { scope: 'col' }, text)))), el('tbody', {}, ...rows.map(toTableRow))),
      el('div', { className: 'toolbar row' }, apply, remove),
    );

    const runSelected = async (doing: string, before: () => Promise<void>, step: (row: Row) => Promise<string>) => {
      const selected = rows.filter(({ box }) => box.checked);
      form.disabled = true;
      status.textContent = doing;
      const results: string[] = [];
      try {
        await before();
        for (const row of selected) results.push(`${row.repository.name}: ${await step(row).catch(messageOf)}`);
      } catch (error) {
        status.textContent = messageOf(error); // nothing was changed, so the choices stay
        form.disabled = false;
        return;
      }
      await load(results.length > 0 ? results.join('\n') : 'Saved. Select repositories to set them up.');
    };

    apply.addEventListener('click', () => {
      const settings = readSettings(reply.settings, pool, rows);
      const file = createReviewFile(settings.pool);
      void runSelected('Saving…', async () => { await client.saveReviewSettings(projectId, settings, reply.version); }, (row) => setUp(setup, row, file));
    });
    remove.addEventListener('click', () => {
      const names = rows.filter(({ box }) => box.checked).map(({ repository }) => repository.name);
      if (names.length === 0) { status.textContent = 'Select the repositories first.'; return; }
      const confirm = el('button', { type: 'button' }, 'Delete policies and pipelines');
      const cancel = el('button', { type: 'button', className: 'secondary' }, 'Cancel');
      cancel.addEventListener('click', () => status.replaceChildren());
      confirm.addEventListener('click', () => {
        void runSelected('Removing…', async () => undefined, async ({ repository }) => { await setup.remove(repository); return 'removed. The pipeline file stays in the repository.'; });
      });
      status.replaceChildren(`This deletes the review policy, the review pipeline and all its runs for: ${names.join(', ')}. It cannot be undone. `, confirm, ' ', cancel);
    });
    root.replaceChildren(heading(), ...explain(setup.permissionsUrl), form, status, ...describeHistory(reply.history));
  };

  root.replaceChildren(heading(), el('p', {}, 'Loading the repositories…'));
  await load();
}

/** Does the next step for one repository, and says what happened. */
async function setUp(setup: ReviewSetup, { repository, mode }: Row, file: string): Promise<string> {
  const wanted = mode.value as AutoReview;
  const status = getStatus(repository, wanted, file);
  if (status === 'new' || status === 'outdated') return `merge this pull request, then come back here: ${await setup.proposeFile(repository, file)}`;
  if (status !== 'unfinished') return STATUS_NAMES[status];
  await setup.finish(repository, wanted);
  return wanted === 'off' ? 'turned off.' : 'ready.';
}

function createRow(repository: RepositorySetup, settings: ReviewSettings): Row {
  const saved = getReviewMode(settings, repository.id);
  const box = el('input', { type: 'checkbox', ariaLabel: `Select ${repository.name}` });
  const mode = el('select', { ariaLabel: `Automatic review of ${repository.name}` }, ...REVIEW_MODES.map((value) => el('option', { value, selected: value === saved }, MODE_NAMES[value])));
  mode.addEventListener('change', () => { box.checked = true; }); // the policy must follow the new choice
  const link = repository.setupUrl ? [' ', el('a', { href: repository.setupUrl, target: '_blank', rel: 'noopener' }, 'Open pull request')] : [];
  return { repository, box, mode, status: el('span', {}, STATUS_NAMES[getStatus(repository, saved, createReviewFile(settings.pool))], ...link) };
}
const toTableRow = ({ repository, box, mode, status }: Row) => el('tr', {}, el('td', {}, el('label', {}, box, ` ${repository.name}`)), el('td', {}, mode), el('td', {}, status));

function readSettings(old: ReviewSettings, pool: HTMLInputElement, rows: readonly Row[]): ReviewSettings {
  const modes = rows.map(({ repository, mode }) => [repository.id.toLowerCase(), { mode: mode.value as AutoReview }]);
  return { ...old, pool: pool.value.trim() || null, repositories: { ...old.repositories, ...Object.fromEntries(modes) } };
}

const heading = () => el('h2', {}, 'Pull request reviews');
const explain = (permissionsUrl: string) => [
  el('p', {}, '"New pull requests" reviews once. After that, people start a review with "Review with AI" on the pull request. "On request" only does the last. "Off" refuses every review.'),
  el('p', {}, 'Setting up takes two steps: merge the pull request that this page opens, then select the repository again. Reviews never block a merge.'),
  el('p', {}, 'Once per project, the account "Project Build Service" needs "Contribute to pull requests". ', el('a', { href: permissionsUrl, target: '_blank', rel: 'noopener' }, 'Open the permissions')),
];
