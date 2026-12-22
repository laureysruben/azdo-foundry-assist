import { answerSchemaFor, assistRequestSchema, projectScopeSchema, RESULT_SCHEMAS, type ProjectSettings, type Source, type WorkItemFeature } from '@assist/shared';
import type { ReadAs } from './azdoReader';
import { createModelHandler, type AskFor, type ModelDependencies } from './modelHandler';
import { loadProductContext, type ProductContext } from './productContext';
import { createProductLookups, type RunProductLookup } from './productLookups';
import { buildPrompt, type LookupStep } from './prompt';

// Room for the longest allowed text, including characters that JSON writes as several.
const MAX_BODY_LENGTH = 150_000;
const MAX_LOOKUP_ROUNDS = 4;
const MAX_LOOKUPS_PER_ROUND = 4;
/** After this time it answers with what it knows, because the connection ends after 230 seconds. */
const LOOKUP_TIME_MS = 75_000;
/** A round that started in time must end by then, so that the final answer still has time. */
const LAST_ROUND_ENDS_MS = 110_000;
/** Features that answer better when the model can search. The others stay fast. */
const SEARCHING_FEATURES: readonly WorkItemFeature[] = ['improve', 'children', 'gaps'];

export interface AssistDependencies extends ModelDependencies {
  readonly readAs: ReadAs;
  readonly organization: string;
  readonly getProjectSettings: (projectId: string) => Promise<ProjectSettings>;
}

export const createAssistHandler = (dependencies: AssistDependencies) =>
  createModelHandler(
    {
      maxBodyLength: MAX_BODY_LENGTH,
      tooLong: 'The work item is too long.',
      invalid: 'The work item needs a project and a title, and must be within the length limit.',
      prepare: (body) => {
        const request = assistRequestSchema.extend(projectScopeSchema.shape).safeParse(body).data;
        if (!request) return null;
        const { feature, projectId, workItem, workItemId } = request;
        return {
          feature,
          projectId,
          answer: async (ask, caller) => {
            const [read, root] = [dependencies.readAs(caller), `https://dev.azure.com/${encodeURIComponent(dependencies.organization)}`];
            const settings = await dependencies.getProjectSettings(projectId);
            const context = await loadProductContext({ read, root, projectId, workItemId, settings, log: dependencies.log });
            const mayLookUp = SEARCHING_FEATURES.includes(feature) && settings.lookups.length > 0;
            const runLookup = mayLookUp ? createProductLookups({ read, root, projectId, log: dependencies.log }) : null;
            return converse({ ask, feature, workItem, context, settings, runLookup });
          },
        };
      },
    },
    dependencies,
  );

interface ConversationOptions {
  readonly ask: AskFor;
  readonly feature: WorkItemFeature;
  readonly workItem: Parameters<typeof buildPrompt>[1];
  readonly context: ProductContext;
  readonly settings: Pick<ProjectSettings, 'lookups'>;
  readonly runLookup: RunProductLookup | null;
  readonly now?: () => number;
}

/** Lets the model search a few times, then answer. Returns only sources that it was really shown. */
export async function converse({ ask, feature, workItem, context, settings: { lookups }, runLookup, now = Date.now }: ConversationOptions) {
  const startedAt = now();
  const steps: LookupStep[] = [];
  const problems = new Set<string>();
  const shown = new Map(context.sources.map((source) => [source.label, source]));

  while (runLookup && steps.length < MAX_LOOKUP_ROUNDS && now() - startedAt < LOOKUP_TIME_MS) {
    const schema = answerSchemaFor(feature, lookups);
    const timeLeft = LAST_ROUND_ENDS_MS - (now() - startedAt);
    const answer = await ask(buildPrompt(feature, workItem, { context, steps, lookups }), schema, timeLeft).catch((error: unknown) => {
      if (now() - startedAt >= LAST_ROUND_ENDS_MS) return null;
      throw error;
    });
    if (!answer) break;
    const requests = (answer.requests ?? []).slice(0, MAX_LOOKUPS_PER_ROUND);
    if (requests.length === 0) return { ...toReply(feature, answer, shown), problems: [...problems] };
    const results = await Promise.all(requests.map(runLookup));
    results.flatMap(({ sources }) => sources).forEach((source) => shown.set(source.label, source));
    results.forEach(({ problem }) => problem && problems.add(problem));
    steps.push({ requests, results: results.map(({ text }) => text) });
  }
  const answer = await ask(buildPrompt(feature, workItem, { context, steps }), answerSchemaFor(feature));
  return { ...toReply(feature, answer, shown), problems: [...problems] };
}

function toReply(feature: WorkItemFeature, answer: { readonly usedSources: readonly string[] }, shown: ReadonlyMap<string, Source>) {
  const result: unknown = RESULT_SCHEMAS[feature].parse(answer);
  if (feature !== 'improve') return { result, sources: pick(answer.usedSources, shown) };
  // A change that names a source must name a real one. Otherwise the new fact could be made up.
  const changes = RESULT_SCHEMAS.improve.parse(answer).changes.flatMap((change) => {
    const labels = readLabels(change.source, shown);
    return labels ? [{ ...change, source: labels.join(', ') }] : [];
  });
  return { result: { changes }, sources: pick([...answer.usedSources, ...changes.flatMap(({ source }) => readLabels(source, shown) ?? [])], shown) };
}

/** The labels in a text such as "[#12], profile". Null when one of them was never shown. */
function readLabels(text: string, shown: ReadonlyMap<string, Source>): readonly string[] | null {
  if (text.trim() === '') return [];
  if (shown.has(text)) return [text]; // a path can hold a comma itself
  const labels = text.split(/[,;]/).map((part) => part.trim().replace(/^\[(.*)\]$/, '$1')).filter(Boolean);
  return labels.every((label) => shown.has(label)) ? labels : null;
}

const pick = (labels: readonly string[], shown: ReadonlyMap<string, Source>): readonly Source[] =>
  [...new Set(labels)].flatMap((label) => shown.get(label) ?? []);
