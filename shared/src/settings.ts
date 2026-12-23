import { z } from 'zod';
import { LOOKUP_TOOLS } from './assist';
import { MAX_INSTRUCTIONS_LENGTH, MAX_REPOSITORIES } from './review';
import { FEATURES, featureSchema, type Feature } from './admin';

const MAX_PEOPLE = 100;
const MAX_PROJECTS = 1_000;
export const MAX_DAILY_LIMIT = 10_000;
export const MAX_MONTHLY_TOKENS = 100_000_000_000;

export const projectIdSchema = z.guid().toLowerCase();
/** Every request that uses a model says for which project it is. */
export const projectScopeSchema = z.object({ projectId: projectIdSchema });

/** A person or group, as Azure DevOps identifies them. */
export const principalSchema = z.object({
  id: z.guid().toLowerCase(),
  descriptor: z.string().min(1).max(500),
  name: z.string().max(256),
  isGroup: z.boolean(),
});
export type Principal = z.infer<typeof principalSchema>;

const featureRuleSchema = z.object({
  enabled: z.boolean().default(true),
  /** Null means everyone in the organization. */
  access: z.array(principalSchema).max(MAX_PEOPLE).nullable().default(null),
  /** Null means the model from the Function App settings. */
  deployment: z.string().max(64).nullable().default(null),
});
export type FeatureRule = z.infer<typeof featureRuleSchema>;

const featureRules = Object.fromEntries(FEATURES.map((feature) => [feature, featureRuleSchema.prefault({})])) as Record<
  Feature,
  z.ZodPrefault<typeof featureRuleSchema>
>;
const dailyLimit = z.number().int().min(1).max(MAX_DAILY_LIMIT).nullable().default(null);

/** Without saved settings everything is on for everyone. */
export const organizationSettingsSchema = z.object({
  features: z.object(featureRules).prefault({}),
  projects: z
    .object({
      enabledByDefault: z.boolean().default(true),
      exceptions: z
        .record(projectIdSchema, z.boolean())
        .refine((exceptions) => Object.keys(exceptions).length <= MAX_PROJECTS, 'too many projects')
        .default({}),
    })
    .prefault({}),
  /** Null means the limit from the Function App settings. */
  dailyLimits: z.object({ requests: dailyLimit, reviews: dailyLimit }).prefault({}),
  /** Tokens in and out of all models together, per calendar month (UTC). Null means the limit from the Function App settings. */
  monthlyTokens: z.number().int().min(1).max(MAX_MONTHLY_TOKENS).nullable().default(null),
});
export type OrganizationSettings = z.infer<typeof organizationSettingsSchema>;

/** A project can only restrict what the organization allows. */
export const projectSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  disabledFeatures: z.array(featureSchema).default([]),
  /** A Markdown file about the product, which the model reads with every work item. */
  profile: z.object({ repositoryId: z.guid(), path: z.string().trim().min(2).max(500).startsWith('/') }).nullable().default(null),
  /** Where the model may search for more background. */
  lookups: z.array(z.enum(LOOKUP_TOOLS)).default([...LOOKUP_TOOLS]),
  /** Rules for reviews in every repository. A repository adds its own in .foundry-review.json. */
  reviewInstructions: z.string().trim().max(MAX_INSTRUCTIONS_LENGTH).default(''),
});
export type ProjectSettings = z.infer<typeof projectSettingsSchema>;

/** When a repository gets reviews. "Off" also refuses reviews that someone asks for. */
export const REVIEW_MODES = ['first', 'every', 'request', 'off'] as const;
export const reviewModeSchema = z.enum(REVIEW_MODES);
export type AutoReview = z.infer<typeof reviewModeSchema>;

/** One less than a review can look into, because the repository of the pull request counts too. */
export const MAX_LINKED = MAX_REPOSITORIES - 1;
// The name and branch end up in a pipeline file, where this starts an expression.
const pipelineText = z.string().min(1).max(400).refine((text) => !text.includes('${{') && !/\p{Cc}/u.test(text), 'not allowed in a pipeline');
/** Another repository that reviews may look into, for example because it uses this one. */
export const linkedRepositorySchema = z.object({
  id: projectIdSchema,
  projectId: projectIdSchema,
  /** "Repository", or "Project/Repository" when it is in another project. */
  name: pipelineText,
  branch: pipelineText,
});
/** Where the pipeline puts a linked repository. Names can be the same in two projects. */
export const linkedFolder = (id: string): string => `linked-${id}`;
export type LinkedRepository = z.infer<typeof linkedRepositorySchema>;

/** How pull requests in a project are reviewed. Saved apart from the other settings of the project. */
export const reviewSettingsSchema = z.object({
  /** An agent pool of your own. Null uses the agents that Microsoft hosts. */
  pool: z.string().trim().pipe(pipelineText.max(100)).nullable().default(null),
  /** Repositories that are not listed follow the default. */
  repositories: z
    .record(projectIdSchema, z.object({ mode: reviewModeSchema.default('first'), linked: z.array(linkedRepositorySchema).max(MAX_LINKED).default([]) }))
    .refine((repositories) => Object.keys(repositories).length <= MAX_PROJECTS, 'too many repositories')
    .default({}),
});
export type ReviewSettings = z.infer<typeof reviewSettingsSchema>;
export const getReviewMode = ({ repositories }: ReviewSettings, repositoryId: string): AutoReview => repositories[repositoryId.toLowerCase()]?.mode ?? 'first';
export const getLinked = ({ repositories }: ReviewSettings, repositoryId: string): readonly LinkedRepository[] => repositories[repositoryId.toLowerCase()]?.linked ?? [];

/** What a pipeline must know before it starts a review. */
export const reviewPlanSchema = z.object({ mode: reviewModeSchema, linked: z.array(linkedRepositorySchema.pick({ id: true, name: true })).default([]), instructions: z.string().default('') });
export type ReviewPlan = z.infer<typeof reviewPlanSchema>;

const version = z.string().max(200).nullable();
const historySchema = z.array(z.object({ at: z.string(), by: z.string(), changes: z.array(z.string()) }));
export type History = z.infer<typeof historySchema>;

export const organizationSettingsReplySchema = z.object({
  settings: organizationSettingsSchema,
  version,
  history: historySchema,
  /** The models an administrator can choose from. */
  deployments: z.array(z.string()),
  defaults: z.object({ requests: z.number(), reviews: z.number(), monthlyTokens: z.number() }),
});
export type OrganizationSettingsReply = z.infer<typeof organizationSettingsReplySchema>;

export const projectSettingsReplySchema = z.object({
  settings: projectSettingsSchema,
  version,
  history: historySchema,
  /** What the organization allows in this project. */
  available: z.array(featureSchema),
});
export type ProjectSettingsReply = z.infer<typeof projectSettingsReplySchema>;

export const reviewSettingsReplySchema = z.object({ settings: reviewSettingsSchema, version, history: historySchema });
export type ReviewSettingsReply = z.infer<typeof reviewSettingsReplySchema>;

/** The version that was read. Saving fails when someone else saved in the meantime. */
export const saveRequestSchema = <T extends z.ZodType>(settings: T) => z.object({ version, settings });

export const accessReplySchema = z.object({ features: z.array(featureSchema) });

export function isEnabled(organization: OrganizationSettings, project: ProjectSettings, projectId: string, feature: Feature): boolean {
  const { enabledByDefault, exceptions } = organization.projects;
  return (exceptions[projectId] ?? enabledByDefault) && project.enabled && organization.features[feature].enabled && !project.disabledFeatures.includes(feature);
}
