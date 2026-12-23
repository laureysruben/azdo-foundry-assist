import type { Outcome, StatusResponse, UsageResponse } from '@assist/shared';
import type { AdminClient } from './adminClient';
import type { DirectoryClient } from './directoryClient';
import { el, messageOf, table } from './dom';
import { showOrganizationSettings } from './organizationSettings';
import type { Visibility } from './visibility';

const COST_DIGITS = 4;
/** From this part of the monthly limit on, the total stands out. */
const WARNING_SHARE = 0.8;

export async function showSettingsPage(root: HTMLElement, backendUrl: string, client: AdminClient, directory: DirectoryClient, visibility: Pick<Visibility, 'followOrganization'>): Promise<void> {
  const testButton = el('button', { type: 'button' }, 'Test connection');
  const testStatus = el('p', { role: 'status' });
  const testResult = el('div');
  const settings = el('div');
  const usage = el('div', {}, el('p', {}, 'Loading…'));

  testButton.addEventListener('click', async () => {
    testButton.disabled = true;
    testResult.replaceChildren();
    testStatus.textContent = 'Testing…';
    try {
      const status = await client.getStatus();
      testStatus.textContent = status.models.every((model) => model.ok)
        ? 'Everything works.'
        : 'The backend works, but a model does not respond. Check its deployment name in the Function App settings.';
      testResult.replaceChildren(describeStatus(status));
    } catch (error) {
      testStatus.textContent = messageOf(error);
    } finally {
      testButton.disabled = false;
    }
  });

  root.replaceChildren(
    el('h1', {}, 'Foundry Assist'),
    el('h2', {}, 'Connection'),
    el('p', {}, `Backend: ${backendUrl}`),
    el('p', {}, 'The backend address is part of the extension. A test counts as one request.'),
    testButton,
    testStatus,
    testResult,
    settings,
    el('h2', {}, 'Usage'),
    usage,
  );

  const showUsage = async () => {
    try {
      const report = await client.getUsage();
      usage.replaceChildren(...describeUsage(report), ...describePlaces(report.places, await findNames(report.places, directory)));
    } catch (error) {
      usage.replaceChildren(el('p', {}, messageOf(error)));
    }
  };
  await Promise.all([showOrganizationSettings(settings, client, directory, visibility), showUsage()]);
}

function describeStatus({ organization, models }: StatusResponse): HTMLElement {
  return el(
    'div',
    {},
    el('p', {}, `Organization: ${organization}`),
    table(['Model deployment', 'Used for', 'Result'], models.map((m) => [m.deployment, m.features.join(', '), m.ok ? 'Works' : 'No response'])),
  );
}

type Places = UsageResponse['places'];
const formatCost = (cost: number | null) => (cost === null ? 'No price set' : cost.toFixed(COST_DIGITS));

/** Names by ID. Without them the page shows the IDs. */
async function findNames(places: Places, directory: DirectoryClient): Promise<ReadonlyMap<string, string>> {
  if (places.length === 0) return new Map();
  const lists = await Promise.all([directory.getProjects(), directory.getRepositories()].map((list) => list.catch(() => [])));
  return new Map(lists.flat().map(({ id, name }) => [id, name]));
}

function describePlaces(places: Places, names: ReadonlyMap<string, string>): HTMLElement[] {
  if (places.length === 0) return [];
  const nameOf = (id: string) => names.get(id) ?? id;
  const cells = places.map(({ projectId, repositoryId, requests, inputTokens, outputTokens, estimatedCost }) => [
    nameOf(projectId), repositoryId === null ? 'Work items' : `Reviews of ${nameOf(repositoryId)}`,
    requests.toLocaleString(), inputTokens.toLocaleString(), outputTokens.toLocaleString(), formatCost(estimatedCost),
  ]);
  return [el('h2', {}, 'Usage per project'), table(['Project', 'Used for', 'Requests', 'Tokens in', 'Tokens out', 'Estimated cost'], cells)];
}

function describeUsage({ days, rows, outcomes, month }: UsageResponse): HTMLElement[] {
  const total = el('p', month.tokens >= month.limit * WARNING_SHARE ? { className: 'warning' } : {}, `This month: ${month.tokens.toLocaleString()} of ${month.limit.toLocaleString()} tokens.`);
  if (rows.length === 0) return [total, el('p', {}, `No requests in the last ${days} days.`)];
  const cells = rows.map((row) => [
    row.feature,
    row.deployment,
    row.requests.toLocaleString(),
    row.inputTokens.toLocaleString(),
    row.outputTokens.toLocaleString(),
    formatCost(row.estimatedCost),
  ]);
  return [
    total,
    el('p', {}, `Last ${days} days, for the whole organization. Costs are estimates in the currency of your MODEL_PRICES setting.`),
    table(['Feature', 'Model deployment', 'Requests', 'Tokens in', 'Tokens out', 'Estimated cost'], cells),
    ...describeOutcomes(outcomes),
  ];
}

function describeOutcomes(outcomes: readonly Outcome[]): HTMLElement[] {
  if (outcomes.length === 0) return [];
  const cells = outcomes.map(({ feature, shown, accepted, edited }) =>
    [feature, ...[shown, accepted, edited, Math.max(0, shown - accepted - edited)].map((count) => count.toLocaleString())]);
  return [el('h2', {}, 'Suggestions'), table(['Feature', 'Shown', 'Used as is', 'Used after edits', 'Not used'], cells)];
}
