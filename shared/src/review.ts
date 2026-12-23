import { z } from 'zod';
import { usageSchema } from './assist';

/** Marks the comments of this extension in a pull request. */
export const COMMENT_PROPERTY = 'FoundryAssist.Key';
export const SUMMARY_KEY = 'summary';
export const commentAuthorSchema = z.object({ descriptor: z.string().nullish(), uniqueName: z.string().nullish() });
/** Only a pipeline writes reviews. Someone else could add the same mark to a comment, to stop or steer a review. */
export const isBuildAccount = (author: z.infer<typeof commentAuthorSchema> | null | undefined): boolean =>
  Boolean(author?.descriptor?.startsWith('svc.') || author?.uniqueName?.startsWith('Build\\'));

export const MAX_DIFF_LENGTH = 80_000;
export const MAX_REVIEW_FILES = 100;
/** How often the model can look something up before it must answer. */
export const MAX_REVIEW_STEPS = 12;
/** Every lookup round, plus the answer and the check of the findings. */
export const MAX_REVIEW_CALLS = MAX_REVIEW_STEPS + 2;
export const MAX_REQUESTS_PER_STEP = 5;
/** Longest answer of one lookup. */
export const MAX_LOOKUP_LENGTH = 12_000;
/** All lookups of one review together. */
export const MAX_LOOKUPS_LENGTH = 150_000;
export const MAX_INSTRUCTIONS_LENGTH = 5_000;
/** Files of the team that go along with a review. */
export const MAX_CONVENTIONS = 20;
/** How a review names the rules from the project settings. Other rules have a file. */
export const GENERAL_RULES = 'general rules';
const MAX_KNOWN_COMMENTS = 100;
/** Repositories that one review can look into. */
export const MAX_REPOSITORIES = 20;
export const MAX_EARLIER_LENGTH = 6_000;

export const SEVERITIES = ['high', 'medium', 'low'] as const;
const path = z.string().max(1_000);

const contextSchema = z.object({
  /** The repositories the model can look into. The first one holds the pull request. */
  repositories: z.array(z.object({ name: z.string().max(256), folders: z.string().max(6_000) })).max(MAX_REPOSITORIES).default([]),
  /** Files that say how the team works, from the target branch. */
  conventions: z.array(z.object({ path, text: z.string().max(8_000) })).max(MAX_CONVENTIONS).default([]),
  workItems: z
    .array(z.object({ id: z.number(), type: z.string().max(128), title: z.string().max(1_000), description: z.string().max(4_000), acceptanceCriteria: z.string().max(4_000) }))
    .max(5)
    .default([]),
});
export type ReviewContext = z.infer<typeof contextSchema>;

export const reviewRequestSchema = z
  .object({
    title: z.string().max(1_000),
    description: z.string().max(10_000),
    /** For every repository in the project. */
    generalInstructions: z.string().max(MAX_INSTRUCTIONS_LENGTH).default(''),
    /** Only for this repository. These win. */
    instructions: z.string().max(MAX_INSTRUCTIONS_LENGTH),
    files: z.array(z.object({ path, diff: z.string() })).min(1).max(MAX_REVIEW_FILES),
    /** What earlier runs already said, so the model does not repeat it in other words. */
    known: z.array(z.object({ path, message: z.string().max(2_000) })).max(MAX_KNOWN_COMMENTS),
    /** Only after an earlier review: "files" then holds just what changed since. */
    earlier: z.object({ summary: z.string().max(MAX_EARLIER_LENGTH), files: z.array(path).max(1_000) }).nullable().default(null),
    context: contextSchema.prefault({}),
  })
  .refine(({ files }) => files.reduce((sum, file) => sum + file.diff.length, 0) <= MAX_DIFF_LENGTH, 'too long');
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

const commentSchema = z.object({
  path: z.string(),
  line: z.number().int(),
  severity: z.enum(SEVERITIES),
  message: z.string(),
  /** Places that prove it, such as "src/orders.ts:42". */
  evidence: z.array(z.string()),
});
export type ReviewComment = z.infer<typeof commentSchema>;

export const COVERAGE = ['yes', 'no', 'unclear'] as const;
export const reviewResultSchema = z.object({
  summary: z.string(),
  comments: z.array(commentSchema),
  /** The acceptance criteria of the linked work items. */
  criteria: z.array(z.object({ criterion: z.string(), covered: z.enum(COVERAGE), explanation: z.string() })),
  /** Rules or instructions that the change makes out of date. The source is a path, or the general rules. */
  outdated: z.array(z.object({ source: z.string(), explanation: z.string() })),
});
export type ReviewResult = z.infer<typeof reviewResultSchema>;

/** Every field is always present, because strict model output has no optional fields. */
export const lookupSchema = z.object({
  tool: z.enum(['list', 'search', 'read']),
  repository: z.string(),
  path: z.string(),
  query: z.string(),
  startLine: z.number().int(),
  endLine: z.number().int(),
});
export type Lookup = z.infer<typeof lookupSchema>;

const stepSchema = z.object({
  requests: z.array(lookupSchema).max(MAX_REQUESTS_PER_STEP),
  results: z.array(z.string().max(MAX_LOOKUP_LENGTH)).max(MAX_REQUESTS_PER_STEP),
});
export type ReviewStep = z.infer<typeof stepSchema>;

/** What the model returns for each kind of question. */
export const REVIEW_ANSWERS = {
  /** Either asks for lookups, or answers when it needs none. */
  investigate: reviewResultSchema.extend({ requests: z.array(lookupSchema) }),
  /** Must answer with what it knows. */
  finish: reviewResultSchema,
  /** Tries to disprove each finding. */
  verify: z.object({ verdicts: z.array(z.object({ finding: z.number().int(), correct: z.boolean(), reason: z.string() })) }),
} as const;
export type ReviewMode = keyof typeof REVIEW_ANSWERS;
export type ReviewAnswer<M extends ReviewMode> = z.infer<(typeof REVIEW_ANSWERS)[M]>;

/** Room for everything the model can reasonably write, but not for any amount of text. */
const MAX_MODEL_TEXT_LENGTH = 200_000;
const isShort = (value: unknown): boolean => JSON.stringify(value).length <= MAX_MODEL_TEXT_LENGTH;

export const reviewStepRequestSchema = z.object({
  mode: z.enum(['investigate', 'finish', 'verify']),
  repositoryId: z.guid(),
  review: reviewRequestSchema,
  steps: z
    .array(stepSchema)
    .max(MAX_REVIEW_STEPS)
    .refine((steps) => steps.flatMap(({ results }) => results).reduce((sum, { length }) => sum + length, 0) <= MAX_LOOKUPS_LENGTH, 'too long')
    .refine((steps) => isShort(steps.map(({ requests }) => requests)), 'too long'),
  /** Only for "verify". */
  findings: z.array(commentSchema).max(100).refine(isShort, 'too long').default([]),
});
export type ReviewStepRequest = z.infer<typeof reviewStepRequestSchema>;

export const reviewStepReplySchema = <M extends ReviewMode>(mode: M) => z.object({ result: REVIEW_ANSWERS[mode], usage: usageSchema.nullable() });

/** The review settings file in the repository, always read from the target branch. */
export const reviewRulesSchema = z.strictObject({
  instructions: z.string().max(MAX_INSTRUCTIONS_LENGTH).default(''),
  exclude: z.array(z.string().min(1)).default([]),
  maxComments: z.number().int().min(0).max(30).default(10),
  /** 0 reviews only the changed lines, which costs least. */
  maxLookups: z.number().int().min(0).max(MAX_REVIEW_STEPS).default(MAX_REVIEW_STEPS),
});
export type ReviewRules = z.infer<typeof reviewRulesSchema>;
