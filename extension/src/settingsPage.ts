import type { Outcome, StatusResponse, UsageResponse } from '@assist/shared';
import type { AdminClient } from './adminClient';
import type { DirectoryClient } from './directoryClient';
import { el, messageOf, table } from './dom';
import { showOrganizationSettings } from './organizationSettings';

const COST_DIGITS = 4;

export async function showSettingsPage(root: HTMLElement, backendUrl: string, client: AdminClient, directory: DirectoryClient): Promise<void> {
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
      usage.replaceChildren(...describeUsage(await client.getUsage()));
    } catch (error) {
      usage.replaceChildren(el('p', {}, messageOf(error)));
    }
  };
  await Promise.all([showOrganizationSettings(settings, client, directory), showUsage()]);
}

function describeStatus({ organization, models }: StatusResponse): HTMLElement {
  return el(
    'div',
    {},
    el('p', {}, `Organization: ${organization}`),
    table(['Model deployment', 'Used for', 'Result'], models.map((m) => [m.deployment, m.features.join(', '), m.ok ? 'Works' : 'No response'])),
  );
}

function describeUsage({ days, rows, outcomes }: UsageResponse): HTMLElement[] {
  if (rows.length === 0) return [el('p', {}, `No requests in the last ${days} days.`)];
  const cells = rows.map((row) => [
    row.feature,
    row.deployment,
    row.requests.toLocaleString(),
    row.inputTokens.toLocaleString(),
    row.outputTokens.toLocaleString(),
    row.estimatedCost === null ? 'No price set' : row.estimatedCost.toFixed(COST_DIGITS),
  ]);
  return [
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
