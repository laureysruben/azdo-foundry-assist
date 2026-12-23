import { MAX_LINKED, type LinkedRepository } from '@assist/shared';
import { el } from './dom';

const MAX_SHOWN = 50;

interface LinkPickerOptions {
  readonly repository: { readonly id: string; readonly name: string };
  readonly projectId: string;
  readonly linked: readonly LinkedRepository[];
  readonly linkable: readonly LinkedRepository[];
  readonly onChange: () => void;
}
export interface LinkPicker {
  readonly element: HTMLElement;
  readonly value: () => readonly LinkedRepository[];
}

/** Chooses the other repositories that reviews of one repository may read. */
export function createLinkPicker({ repository, projectId, linked, linkable, onChange }: LinkPickerOptions): LinkPicker {
  const others = linkable.filter(({ id }) => id !== repository.id.toLowerCase());
  const isHere = (link: LinkedRepository) => link.projectId === projectId.toLowerCase();
  const isMissing = (link: LinkedRepository) => !others.some(({ id }) => id === link.id);
  const describe = (link: LinkedRepository) => (isMissing(link) ? `${link.name} (not found, or you cannot open it)` : link.name);
  // With the name and branch of today. One that this person cannot see stays as it was saved.
  let chosen: readonly LinkedRepository[] = linked.map((link) => others.find(({ id }) => id === link.id) ?? link);

  const names = el('span', {});
  const notice = el('p', { className: 'warning' });
  const list = el('div', {});
  const filter = el('input', { type: 'text', ariaLabel: 'Filter repositories', placeholder: 'Filter' });
  const open = el('button', { type: 'button', className: 'secondary', ariaLabel: `Choose what reviews of ${repository.name} also read` }, 'Choose');
  const all = el('button', { type: 'button', className: 'secondary' }, 'Link everything in this project');
  const panel = el('div', { hidden: true },
    el('p', {}, 'Reviews may quote code from these repositories. Everyone who can read the pull request sees those quotes, also without access to the other repository. Someone who can change the pipeline file in a pull request can read all of their code.'),
    all, filter, list, notice);

  const choose = (next: readonly LinkedRepository[]) => {
    const isTooMany = next.length > MAX_LINKED;
    if (!isTooMany) {
      chosen = next;
      onChange();
    }
    show(isTooMany ? `At most ${MAX_LINKED} repositories can be linked.` : '');
  };
  const show = (problem = '') => {
    names.textContent = chosen.map(describe).join(', ') || 'Only itself';
    const needsRights = chosen.some((link) => !isHere(link));
    notice.textContent = [problem, chosen.some(isMissing) ? 'Untick a repository that no longer exists: reviews cannot start while the pipeline file names it.' : '', needsRights ? 'For another project, its administrator must let the build account of this project read that repository, and "Limit job authorization scope to current project" must be off. This page does not change that.' : ''].filter(Boolean).join('\n');
    const isChosen = ({ id }: LinkedRepository) => chosen.some((link) => link.id === id);
    const wanted = filter.value.trim().toLowerCase();
    const matches = [...chosen, ...others.filter((link) => !isChosen(link) && link.name.toLowerCase().includes(wanted))];
    const rows = matches.slice(0, Math.max(MAX_SHOWN, chosen.length)).map((link) => {
      const box = el('input', { type: 'checkbox', checked: isChosen(link) });
      box.addEventListener('change', () => choose(box.checked ? [...chosen, link] : chosen.filter(({ id }) => id !== link.id)));
      return el('label', { className: 'field' }, box, ` ${describe(link)}`);
    });
    list.replaceChildren(...rows, ...(matches.length > rows.length ? [el('p', {}, `And ${matches.length - rows.length} more. Use the filter.`)] : []));
  };

  open.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) show();
  });
  filter.addEventListener('input', () => show());
  all.addEventListener('click', () => choose([...chosen, ...others.filter((link) => isHere(link) && !chosen.some(({ id }) => id === link.id))]));
  names.textContent = chosen.map(describe).join(', ') || 'Only itself';
  return { element: el('div', {}, names, ' ', open, panel), value: () => chosen };
}
