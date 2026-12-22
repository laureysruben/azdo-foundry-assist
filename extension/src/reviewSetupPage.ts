import { getLinked, getReviewMode, REVIEW_MODES, type AutoReview, type LinkedRepository, type ReviewSettings, type ReviewSettingsReply } from '@assist/shared';
import type { AdminClient } from './adminClient';
import { el, messageOf } from './dom';
import { createLinkPicker, type LinkPicker } from './linkPicker';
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
  mismatch: 'The branch policy starts reviews at another moment than chosen here',
  ready: 'Working',
};

interface Row {
  readonly repository: RepositorySetup;
  readonly box: HTMLInputElement;
  readonly mode: HTMLSelectElement;
  /** The mode before any change on this page. */
  readonly saved: AutoReview;
  readonly links: LinkPicker;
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
      const [reply, repositories, linkable] = await Promise.all([client.getReviewSettings(projectId), setup.load(), setup.loadLinkable()]);
      show(reply, repositories, linkable, message);
    } catch (error) {
      root.replaceChildren(heading(), el('p', {}, messageOf(error)));
    }
  };

  const show = (reply: ReviewSettingsReply, repositories: readonly RepositorySetup[], linkable: readonly LinkedRepository[], message: string) => {
    const pool = el('input', { type: 'text', value: reply.settings.pool ?? '', maxLength: 100 });
    const rows = repositories.map((repository) => createRow(repository, reply.settings, linkable, projectId));
    const apply = el('button', { type: 'button' }, 'Save and set up selected');
    const remove = el('button', { type: 'button', className: 'secondary' }, 'Remove from selected');
    const status = el('p', { role: 'status' }, message);
    const form = el('fieldset', {},
      el('label', { className: 'field' }, 'Agent pool (empty for the agents that Microsoft hosts)', pool),
      el('table', {}, el('thead', {}, el('tr', {}, ...['Repository', 'Automatic review', 'Also reads', 'Status'].map((text) => el('th', { scope: 'col' }, text)))), el('tbody', {}, ...rows.map(toTableRow))),
      el('div', { className: 'toolbar row' }, apply, remove),
    );

    const getSelected = () => rows.filter(({ box }) => box.checked);
    const runSelected = async (selected: readonly Row[], doing: string, before: () => Promise<void>, step: (row: Row) => Promise<string>) => {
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
      const selected = getSelected();
      const settings = readSettings(reply.settings, pool, selected);
      void runSelected(selected, 'Saving…', async () => { await client.saveReviewSettings(projectId, settings, reply.version); }, (row) => setUp(setup, row, createReviewFile(settings.pool, row.links.value())));
    });
    remove.addEventListener('click', () => {
      const selected = getSelected();
      const names = selected.flatMap(({ repository: { pipelines } }) => pipelines.filter(({ isOwn }) => isOwn).map(({ name }) => name));
      if (names.length === 0) { status.textContent = 'Select repositories that this page has set up. Pipelines made by hand are not removed here.'; return; }
      form.disabled = true; // so that the choice cannot change while confirming
      const confirm = el('button', { type: 'button' }, 'Delete policies and pipelines');
      const cancel = el('button', { type: 'button', className: 'secondary' }, 'Cancel');
      cancel.addEventListener('click', () => { status.replaceChildren(); form.disabled = false; });
      confirm.addEventListener('click', () => {
        void runSelected(selected, 'Removing…', async () => undefined, async ({ repository }) => {
          if (!repository.pipelines.some(({ isOwn }) => isOwn)) return 'nothing to remove.';
          await setup.remove(repository);
          return 'removed. The pipeline file stays in the repository, and so does everything made by hand.';
        });
      });
      status.replaceChildren(`This deletes these pipelines with all their runs and policies: ${names.join(', ')}. It cannot be undone. `, confirm, ' ', cancel);
    });
    root.replaceChildren(heading(), ...explain(setup.permissionsUrl), form, status, ...describeHistory(reply.history));
  };

  root.replaceChildren(heading(), el('p', {}, 'Loading the repositories…'));
  await load();
}

/** Does the next step for one repository, and says what happened. */
async function setUp(setup: ReviewSetup, { repository: loaded, mode, saved }: Row, file: string): Promise<string> {
  const wanted = mode.value as AutoReview;
  const repository = { ...loaded, policies: await alignPolicies(setup, loaded, saved, wanted, file) };
  const status = getStatus(repository, wanted, file);
  if (status === 'new' || status === 'outdated') return `merge this pull request, then come back here: ${await setup.proposeFile(repository, file)}`;
  if (status === 'waiting') return `merge the pull request ${(await setup.updateProposal(repository, file)) ? 'again after its update' : 'first'}, then come back here.`;
  if (status !== 'unfinished') return STATUS_NAMES[status];
  await setup.finish(repository, wanted);
  return 'ready.';
}

/** Returns the policies as they are after the change. */
async function alignPolicies(setup: ReviewSetup, repository: RepositorySetup, saved: AutoReview, wanted: AutoReview, file: string): Promise<RepositorySetup['policies']> {
  try {
    if (saved === 'off' && wanted !== 'off') return await setup.restore(repository, wanted);
    if (getStatus(repository, wanted, file) !== 'mismatch') return repository.policies;
    await setup.applyMode(repository, wanted);
    return withoutMismatch(repository, wanted);
  } catch (error) {
    throw new Error(`the policy was not changed, so reviews still start as before. ${messageOf(error)}`, { cause: error });
  }
}
/** The policies as they are after applying the mode. */
const withoutMismatch = ({ policies }: RepositorySetup, mode: AutoReview) =>
  policies.map((policy) => (policy.isEnabled ? { ...policy, isEnabled: mode !== 'off', settings: { ...policy.settings, manualQueueOnly: mode === 'request' } } : policy));

function createRow(repository: RepositorySetup, settings: ReviewSettings, linkable: readonly LinkedRepository[], projectId: string): Row {
  const saved = getReviewMode(settings, repository.id);
  const box = el('input', { type: 'checkbox', ariaLabel: `Select ${repository.name}` });
  const mode = el('select', { ariaLabel: `Automatic review of ${repository.name}` }, ...REVIEW_MODES.map((value) => el('option', { value, selected: value === saved }, MODE_NAMES[value])));
  const select = () => { box.checked = true; };
  const linked = getLinked(settings, repository.id);
  const links = createLinkPicker({ repository, projectId, linked, linkable, onChange: select });
  mode.addEventListener('change', select); // the policy must follow the new choice
  const link = repository.setupUrl ? [' ', el('a', { href: repository.setupUrl, target: '_blank', rel: 'noopener' }, 'Open pull request')] : [];
  return { repository, box, mode, saved, links, status: el('span', {}, STATUS_NAMES[getStatus(repository, saved, createReviewFile(settings.pool, links.value()))], ...link) };
}
const toTableRow = ({ repository, box, mode, links, status }: Row) => el('tr', {}, el('td', {}, el('label', {}, box, ` ${repository.name}`)), el('td', {}, mode), el('td', {}, links.element), el('td', {}, status));

/** Only the selected ones, because only their policies follow the new choice. */
function readSettings(old: ReviewSettings, pool: HTMLInputElement, rows: readonly Row[]): ReviewSettings {
  const modes = rows.map(({ repository, mode, links }) => [repository.id.toLowerCase(), { mode: mode.value as AutoReview, linked: [...links.value()] }]);
  return { ...old, pool: pool.value.trim() || null, repositories: { ...old.repositories, ...Object.fromEntries(modes) } };
}

const heading = () => el('h2', {}, 'Pull request reviews');
const explain = (permissionsUrl: string) => [
  el('p', {}, '"New pull requests" reviews once. After that, people start a review with "Review with AI" on the pull request. "On request" only does the last. "Off" refuses every review.'),
  el('p', {}, 'Setting up takes two steps: merge the pull request that this page opens, then select the repository again. Reviews never block a merge.'),
  el('p', {}, 'Once per project, the account "Project Build Service" needs "Contribute to pull requests". ', el('a', { href: permissionsUrl, target: '_blank', rel: 'noopener' }, 'Open the permissions')),
];
