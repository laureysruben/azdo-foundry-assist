import { LOOKUP_TOOLS, type LookupTool, type ProjectSettings } from '@assist/shared';
import { z } from 'zod';
import type { CallAzdo } from './azdoApi';
import { el, messageOf } from './dom';

const LOOKUP_NAMES: Readonly<Record<LookupTool, string>> = {
  workItems: 'Other work items',
  wiki: 'The wiki',
  code: 'The code (needs the Code Search extension)',
};
const listOf = <T extends z.ZodType>(item: T) => z.object({ value: z.array(item) });

export interface ProfileOptions {
  /** Repositories and wikis that can hold the profile. */
  readonly getPlaces: () => Promise<readonly { readonly id: string; readonly name: string }[]>;
  readonly draft: () => Promise<string>;
  /** Fails when the profile cannot be read. */
  readonly check: (profile: NonNullable<ProjectSettings['profile']>) => Promise<void>;
}

export async function checkProfile(call: CallAzdo, projectId: string, { repositoryId, path }: NonNullable<ProjectSettings['profile']>): Promise<void> {
  const query = { path, includeContent: 'true', $format: 'json' };
  const file = await call(`${projectId}/_apis/git/repositories/${repositoryId}/items`, z.object({ content: z.string().default('') }), { query }).catch(() => null);
  if (!file?.content.trim()) throw new Error(`Nothing was saved. The product profile "${path}" does not exist, or is empty.`);
}

export async function findProfilePlaces(call: CallAzdo, projectId: string) {
  const [repositories, wikis] = await Promise.all([
    call(`${projectId}/_apis/git/repositories`, listOf(z.object({ id: z.string(), name: z.string() }))),
    call(`${projectId}/_apis/wiki/wikis`, listOf(z.object({ repositoryId: z.string(), name: z.string(), type: z.string().optional() }))).catch(() => ({ value: [] })),
  ]);
  // Other wikis are folders in a repository, which is in the list already.
  const inWikis = wikis.value.filter(({ type }) => type !== 'codeWiki').map(({ repositoryId, name }) => ({ id: repositoryId, name: `Wiki: ${name}` }));
  const known = new Set(inWikis.map(({ id }) => id));
  return [...inWikis, ...repositories.value.filter(({ id }) => !known.has(id))];
}

/** Where the model learns about the product: one page that the team writes, and places to search. */
export async function buildProfileForm({ profile, lookups }: ProjectSettings, { getPlaces, draft }: ProfileOptions) {
  const found = await getPlaces().catch(() => []);
  const missing = profile && !found.some(({ id }) => id === profile.repositoryId) ? [{ id: profile.repositoryId, name: 'The saved repository' }] : [];
  const place = el('select', {}, el('option', { value: '' }, 'No profile'), ...[...found, ...missing].map(({ id, name }) => el('option', { value: id }, name)));
  place.value = profile?.repositoryId ?? '';
  const path = el('input', { type: 'text', value: profile?.path ?? '', placeholder: '/Product-profile.md', maxLength: 500 });
  const boxes = LOOKUP_TOOLS.map((tool) => ({ tool, box: el('input', { type: 'checkbox', checked: lookups.includes(tool) }) }));

  const button = el('button', { type: 'button', className: 'secondary' }, 'Draft it for me');
  const status = el('p', {});
  const text = el('textarea', { rows: 14, hidden: true, ariaLabel: 'Draft of the profile' });
  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = 'Reading the wiki, README files and recent work items…';
    try {
      text.value = await draft();
      text.hidden = false;
      status.textContent = 'Check this draft and fill in what is missing. Then save it as a page in the wiki or a file in a repository, and choose that place above.';
    } catch (error) {
      status.textContent = messageOf(error);
    } finally {
      button.disabled = false;
    }
  });

  return {
    elements: [
      el('h2', {}, 'Knowledge of the product'),
      el('p', {}, 'One page about what the product does, who uses it, its terms and rules. The model reads it with every work item, with the permissions of the person who asks.'),
      el('label', { className: 'field' }, 'Place ', place),
      el('label', { className: 'field' }, 'File, such as /Product-profile.md (spaces in the name of a wiki page are dashes)', path),
      button, status, text,
      el('p', {}, 'For Improve, Split into child items and Find gaps, the model may also search in:'),
      ...boxes.map(({ tool, box }) => el('label', { className: 'field' }, box, ` ${LOOKUP_NAMES[tool]}`)),
    ],
    read: (): Pick<ProjectSettings, 'profile' | 'lookups'> => {
      const file = path.value.trim();
      if (place.value !== '' && file === '') throw new Error('Fill in the file of the product profile.');
      return {
        profile: place.value === '' ? null : { repositoryId: place.value, path: `/${file.replace(/^\/+/, '')}` },
        lookups: boxes.filter(({ box }) => box.checked).map(({ tool }) => tool),
      };
    },
  };
}
