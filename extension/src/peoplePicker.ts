import type { Principal } from '@assist/shared';
import type { DirectoryClient } from './directoryClient';
import { el, messageOf } from './dom';

const MIN_SEARCH_LENGTH = 2;

export interface PeoplePicker {
  readonly element: HTMLElement;
  /** Null means everyone. */
  value(): Principal[] | null;
}

/** "Everyone", or a list of people and groups that can be searched and removed. */
export function createPeoplePicker(label: string, initial: readonly Principal[] | null, findPeople: DirectoryClient['findPeople']): PeoplePicker {
  let selected: readonly Principal[] = initial ?? [];
  const mode = el('select', { ariaLabel: `Who can use ${label}` }, el('option', { value: 'everyone' }, 'Everyone'), el('option', { value: 'selected' }, 'Selected people and groups'));
  mode.value = initial === null ? 'everyone' : 'selected';
  const chosen = el('ul', { className: 'people' });
  const results = el('div', { className: 'results' });
  const status = el('p', { role: 'status' });
  const search = el('input', { type: 'text', ariaLabel: `Find people or groups for ${label}`, placeholder: 'Name or email address' });
  const find = el('button', { type: 'button', className: 'secondary' }, 'Find');
  const details = el('div', {}, chosen, el('div', { className: 'search' }, search, find), status, results);

  const describe = ({ name, isGroup }: Principal) => (isGroup ? `${name} (group)` : name);
  const show = () => {
    details.hidden = mode.value === 'everyone';
    chosen.replaceChildren(...selected.map((person) => {
      const remove = el('button', { type: 'button', className: 'secondary', ariaLabel: `Remove ${person.name}` }, 'Remove');
      remove.addEventListener('click', () => { selected = selected.filter(({ id }) => id !== person.id); show(); });
      return el('li', {}, `${describe(person)} `, remove);
    }));
    if (selected.length === 0) chosen.append(el('li', {}, 'Nobody yet, so nobody can use it.'));
  };
  const add = (person: Principal) => {
    if (!selected.some(({ id }) => id === person.id)) selected = [...selected, person];
    results.replaceChildren();
    search.value = '';
    show();
  };
  const run = async () => {
    const text = search.value.trim();
    results.replaceChildren();
    if (text.length < MIN_SEARCH_LENGTH) { status.textContent = 'Type at least two characters.'; return; }
    find.disabled = true;
    status.textContent = 'Searching…';
    try {
      const people = await findPeople(text);
      status.textContent = people.length === 0 ? 'Nobody found. Try the full name or email address.' : '';
      results.replaceChildren(...people.map((person) => {
        const button = el('button', { type: 'button', className: 'secondary' }, `Add ${describe(person)}`);
        button.addEventListener('click', () => add(person));
        return button;
      }));
    } catch (error) {
      status.textContent = messageOf(error);
    } finally {
      find.disabled = false;
    }
  };
  mode.addEventListener('change', show);
  find.addEventListener('click', () => void run());
  search.addEventListener('keydown', (event) => { if (event.key === 'Enter') void run(); });
  show();

  return { element: el('div', {}, mode, details), value: () => (mode.value === 'everyone' ? null : [...selected]) };
}
