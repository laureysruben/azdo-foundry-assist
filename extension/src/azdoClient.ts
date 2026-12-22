import type { AssistResult } from '@assist/shared';
import { z } from 'zod';
import { escapeHtml, listToHtml, textToHtml } from './textToHtml';
import type { OpenWorkItem } from './workItem';

const API_VERSION = '7.1';
const CHILD_OF = 'System.LinkTypes.Hierarchy-Reverse';
const TESTS = 'Microsoft.VSTS.Common.TestedBy-Reverse';
const TEST_CASE = 'Test Case';
const FIRST_STEP_ID = 2; // the numbering the Azure DevOps test editor uses

export type ChildItem = AssistResult<'children'>['items'][number];
export type TestCase = AssistResult<'tests'>['testCases'][number];
export interface CreatedItem {
  readonly id: number;
  readonly url: string;
}
export interface ChildTypes {
  readonly names: readonly string[];
  readonly suggested: string;
}

const category = z.object({ workItemTypes: z.array(z.object({ name: z.string() })) });
const processSchema = z.object({ portfolioBacklogs: z.array(category), requirementBacklog: category, taskBacklog: category, bugWorkItems: category.optional() });
const projectSchema = z.object({ id: z.guid() });
const createdSchema = z.object({ id: z.number() });

interface AzdoClientOptions {
  readonly organization: string;
  readonly getToken: () => Promise<string>;
  readonly fetchFn?: typeof fetch;
}
export type AzdoClient = ReturnType<typeof createAzdoClient>;

/** Uses the signed-in user's own permissions. */
export function createAzdoClient({ organization, getToken, fetchFn = fetch }: AzdoClientOptions) {
  const root = `https://dev.azure.com/${encodeURIComponent(organization)}`;

  const call = async <T>(path: string, schema: z.ZodType<T>, init: RequestInit = {}): Promise<T> => {
    const headers = { ...init.headers, authorization: `Bearer ${await getToken()}` };
    const response = await fetchFn(`${root}/${path}?api-version=${API_VERSION}`, { ...init, headers });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) throw new Error(z.object({ message: z.string() }).safeParse(body).data?.message ?? `Azure DevOps refused the request (${response.status}).`);
    return schema.parse(body);
  };

  const create = async (source: OpenWorkItem, type: string, fields: Record<string, string>, link: string): Promise<CreatedItem> => {
    if (!source.id) throw new Error('Save this work item, then run the assistant again. New items need a saved work item to link to.');
    const all = { ...fields, 'System.AreaPath': source.areaPath, 'System.IterationPath': source.iterationPath };
    const operations = [
      ...Object.entries(all).map(([name, value]) => ({ op: 'add', path: `/fields/${name}`, value })),
      { op: 'add', path: '/relations/-', value: { rel: link, url: `${root}/_apis/wit/workItems/${source.id}` } },
    ];
    const project = encodeURIComponent(source.project);
    const { id } = await call(`${project}/_apis/wit/workitems/$${encodeURIComponent(type)}`, createdSchema, {
      method: 'POST',
      headers: { 'content-type': 'application/json-patch+json' },
      body: JSON.stringify(operations),
    });
    return { id, url: `${root}/${project}/_workitems/edit/${id}` };
  };

  return {
    getProjectId: async (project: string): Promise<string> => (await call(`_apis/projects/${encodeURIComponent(project)}`, projectSchema)).id,
    async getChildTypes(source: OpenWorkItem): Promise<ChildTypes> {
      const process = await call(`${encodeURIComponent(source.project)}/_apis/work/processconfiguration`, processSchema);
      const namesOf = (level: z.infer<typeof category> | undefined) => (level?.workItemTypes ?? []).map((type) => type.name);
      const requirements = namesOf(process.requirementBacklog);
      const tasks = namesOf(process.taskBacklog);
      const splitsIntoTasks = [...requirements, ...tasks, ...namesOf(process.bugWorkItems)].includes(source.text.type);
      const names = [...new Set([...tasks, ...requirements, ...process.portfolioBacklogs.flatMap(namesOf)])];
      return { names, suggested: (splitsIntoTasks ? tasks[0] : requirements[0]) ?? names[0] ?? 'Task' };
    },
    createChild: (source: OpenWorkItem, type: string, item: ChildItem) => {
      const criteria = item.acceptanceCriteria.length > 0 ? `<div><b>Acceptance criteria</b></div>${listToHtml(item.acceptanceCriteria)}` : '';
      return create(source, type, { 'System.Title': item.title, 'System.Description': textToHtml(item.description) + criteria }, CHILD_OF);
    },
    createTestCase: (source: OpenWorkItem, test: TestCase) =>
      create(source, TEST_CASE, { 'System.Title': test.title, 'Microsoft.VSTS.TCM.Steps': toStepsXml(test.steps) }, TESTS),
  };
}

function toStepsXml(steps: TestCase['steps']): string {
  // Each cell holds HTML inside XML, so the text is escaped twice.
  const cell = (text: string) => `<parameterizedString isformatted="true">${escapeHtml(`<P>${escapeHtml(text)}</P>`)}</parameterizedString>`;
  const rows = steps.map(({ action, expected }, index) => {
    const type = expected.trim() ? 'ValidateStep' : 'ActionStep';
    return `<step id="${index + FIRST_STEP_ID}" type="${type}">${cell(action)}${cell(expected)}<description/></step>`;
  });
  return `<steps id="0" last="${steps.length + FIRST_STEP_ID - 1}">${rows.join('')}</steps>`;
}
