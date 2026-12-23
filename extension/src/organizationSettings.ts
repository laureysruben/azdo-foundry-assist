import { FEATURES, MAX_DAILY_LIMIT, MAX_MONTHLY_TOKENS, type Feature, type FeatureRule, type OrganizationSettings, type OrganizationSettingsReply } from '@assist/shared';
import type { AdminClient } from './adminClient';
import type { DirectoryClient, Project } from './directoryClient';
import { el, messageOf } from './dom';
import { FEATURE_NAMES } from './featureNames';
import { createPeoplePicker } from './peoplePicker';
import { showSettingsSection } from './settingsSection';
import type { Visibility } from './visibility';

type ProjectChoice = 'default' | 'on' | 'off';

export async function showOrganizationSettings(root: HTMLElement, client: AdminClient, directory: DirectoryClient, visibility: Pick<Visibility, 'followOrganization'>): Promise<void> {
  // Without the list of projects, the other settings can still be changed.
  const loading = directory.getProjects().then((projects) => ({ projects, problem: '' }), (error: unknown) => ({ projects: [] as Project[], problem: messageOf(error) }));
  let found: Awaited<typeof loading> = { projects: [], problem: '' };
  await showSettingsSection(root, {
    load: async () => {
      const [reply, projects] = await Promise.all([client.getOrganizationSettings(), loading]);
      found = projects;
      return reply;
    },
    save: client.saveOrganizationSettings,
    afterSave: async ({ projects }) => {
      await visibility.followOrganization(projects, found.projects.map(({ id }) => id));
      if (found.problem) throw new Error('The list of projects could not be loaded. Reload the page before you save again.');
    },
    build: (reply) => buildForm(reply, found, directory.findPeople),
  });
}

function buildForm(reply: OrganizationSettingsReply, { projects, problem }: { projects: readonly Project[]; problem: string }, findPeople: DirectoryClient['findPeople']) {
  const { settings, deployments, defaults } = reply;
  const features = FEATURES.map((feature) => featureRow(feature, settings.features[feature], deployments, findPeople));
  const projectList = projectChoices(settings.projects, projects);
  const requests = limitInput('Requests per person per day', settings.dailyLimits.requests, defaults.requests);
  const month = limitInput('Tokens per month for the whole organization', settings.monthlyTokens, defaults.monthlyTokens, MAX_MONTHLY_TOKENS);
  const reviews = limitInput('Pull request reviews per pipeline account per day', settings.dailyLimits.reviews, defaults.reviews);

  return {
    elements: [
      el('h2', {}, 'Features'),
      el('p', {}, 'Turn features on or off for the whole organization, and choose who can use them.'),
      ...features.map(({ element }) => element),
      el('h2', {}, 'Projects'),
      ...(problem ? [el('p', { className: 'warning' }, `The projects could not be loaded. ${problem}`)] : []),
      projectList.element,
      el('h2', {}, 'Limits'),
      el('p', {}, 'Leave a limit empty to use the one from the Function App settings.'),
      requests.element,
      reviews.element,
      month.element,
      el('p', {}, 'At the monthly limit everything stops until the next month (UTC), or until you raise it.'),
    ],
    read: (): OrganizationSettings => ({
      features: Object.fromEntries(features.map(({ feature, read }) => [feature, read()])) as OrganizationSettings['features'],
      projects: projectList.read(),
      dailyLimits: { requests: requests.read(), reviews: reviews.read() },
      monthlyTokens: month.read(),
    }),
  };
}

function featureRow(feature: Feature, rule: FeatureRule, deployments: readonly string[], findPeople: DirectoryClient['findPeople']) {
  const name = FEATURE_NAMES[feature];
  const enabled = el('input', { type: 'checkbox', checked: rule.enabled });
  const model = el('select', { ariaLabel: `Model for ${name}` }, el('option', { value: '' }, 'Default model'), ...deployments.map((deployment) => el('option', { value: deployment }, deployment)));
  model.value = rule.deployment !== null && deployments.includes(rule.deployment) ? rule.deployment : '';
  // Pipelines run the reviews, so projects decide about those instead of people.
  const people = feature === 'review' ? null : createPeoplePicker(name, rule.access, findPeople);
  const element = el('div', { className: 'row' }, el('label', {}, enabled, ` ${name}`), el('div', { className: 'columns' }, people?.element ?? el('p', {}, 'For all pipelines in the enabled projects.'), model));
  return { feature, element, read: (): FeatureRule => ({ enabled: enabled.checked, access: people?.value() ?? null, deployment: model.value || null }) };
}

function projectChoices(settings: OrganizationSettings['projects'], projects: readonly Project[]) {
  const byDefault = el('input', { type: 'checkbox', checked: settings.enabledByDefault });
  const rows = projects.map(({ id, name }) => {
    const options: [ProjectChoice, string][] = [['default', 'Default'], ['on', 'On'], ['off', 'Off']];
    const choice = el('select', { ariaLabel: `Assistant in ${name}` }, ...options.map(([value, text]) => el('option', { value }, text)));
    const exception = settings.exceptions[id];
    choice.value = exception === undefined ? 'default' : exception ? 'on' : 'off';
    return { id, name, choice };
  });
  const element = el(
    'div', {},
    el('label', {}, byDefault, ' On by default, also for new projects'),
    el('table', {}, el('tbody', {}, ...rows.map(({ name, choice }) => el('tr', {}, el('td', {}, name), el('td', {}, choice))))),
  );
  const read = (): OrganizationSettings['projects'] => {
    const shown = new Set(rows.map(({ id }) => id));
    // Projects this administrator cannot see keep their setting.
    const unseen = Object.entries(settings.exceptions).filter(([id]) => !shown.has(id));
    const chosen = rows.filter(({ choice }) => choice.value !== 'default').map(({ id, choice }) => [id, choice.value === 'on'] as const);
    return { enabledByDefault: byDefault.checked, exceptions: Object.fromEntries([...unseen, ...chosen]) };
  };
  return { element, read };
}

function limitInput(label: string, value: number | null, fallback: number, maximum = MAX_DAILY_LIMIT) {
  const input = el('input', { type: 'text', inputMode: 'numeric', className: 'number', value: value === null ? '' : String(value), placeholder: String(fallback) });
  const read = (): number | null => {
    const text = input.value.trim();
    if (text === '') return null;
    const limit = Number(text);
    if (!Number.isInteger(limit) || limit < 1 || limit > maximum) throw new Error(`"${label}" must be a whole number from 1 to ${maximum.toLocaleString()}.`);
    return limit;
  };
  return { element: el('label', { className: 'field' }, label, input), read };
}
