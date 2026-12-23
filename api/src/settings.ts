import {
  FEATURES, isEnabled, organizationSettingsSchema, projectIdSchema, projectSettingsSchema, reviewSettingsSchema, saveRequestSchema,
  type OrganizationSettingsReply, type ProjectSettingsReply, type ReviewPlan, type ReviewSettingsReply,
} from '@assist/shared';
import type { HttpResponseInit } from '@azure/functions';
import type { Config } from './config';
import type { Directory } from './directory';
import { describeError, failure, forMembers, parseJson, success, type Caller, type IncomingRequest, type Log, type VerifyCaller } from './http';
import type { Policy } from './policy';
import type { AnySettings, Scope, SettingsStore } from './settingsStore';

/** Must stay below what one row in Table storage can hold: 1 MB, with two bytes per character. */
const MAX_BODY_LENGTH = 450_000;
const SAVE_SCHEMAS = {
  organization: saveRequestSchema(organizationSettingsSchema),
  project: saveRequestSchema(projectSettingsSchema),
  reviews: saveRequestSchema(reviewSettingsSchema),
} as const;

interface SettingsDependencies {
  readonly verifyCaller: VerifyCaller;
  readonly store: SettingsStore;
  readonly directory: Pick<Directory, 'isOrganizationAdmin' | 'isProjectAdmin'>;
  readonly config: Pick<Config, 'deployments' | 'dailySummaryLimit' | 'dailyReviewLimit' | 'monthlyTokenLimit'>;
  readonly log: Log;
}

/** GET reads and PUT saves the settings of the organization, of one project with ?project=<id>, or of its reviews with &part=reviews. */
export function createSettingsHandler({ verifyCaller, store, directory, config, log }: SettingsDependencies) {
  const describeOrganization = async (): Promise<OrganizationSettingsReply> => {
    const [saved, history] = await Promise.all([store.getOrganization(), store.getHistory({ kind: 'organization' })]);
    const defaults = { requests: config.dailySummaryLimit, reviews: config.dailyReviewLimit, monthlyTokens: config.monthlyTokenLimit };
    return { ...saved, history, deployments: [...config.deployments], defaults };
  };
  const describeProject = async (projectId: string): Promise<ProjectSettingsReply> => {
    const [organization, saved, history] = await Promise.all([store.getOrganization(), store.getProject(projectId), store.getHistory({ kind: 'project', projectId })]);
    const unrestricted = projectSettingsSchema.parse({});
    return { ...saved, history, available: FEATURES.filter((feature) => isEnabled(organization.settings, unrestricted, projectId, feature)) };
  };

  const describeReviews = async (projectId: string): Promise<ReviewSettingsReply> => {
    const [saved, history] = await Promise.all([store.getReviews(projectId), store.getHistory({ kind: 'reviews', projectId })]);
    return { ...saved, history };
  };
  const describe = (scope: Scope) => {
    if (scope.kind === 'organization') return describeOrganization();
    return scope.kind === 'project' ? describeProject(scope.projectId) : describeReviews(scope.projectId);
  };

  const save = async (request: IncomingRequest, caller: Caller, scope: Scope): Promise<HttpResponseInit | null> => {
    const body = await request.text();
    if (body.length > MAX_BODY_LENGTH) return failure(413, 'The settings are too long.');
    const parsed = SAVE_SCHEMAS[scope.kind].safeParse(parseJson(body)).data;
    if (!parsed) return failure(400, 'The settings are not valid.');
    const { settings, version } = parsed;
    if (hasUnknownModel(settings, config.deployments)) return failure(400, 'Choose a model from the list.');
    const result = await store.save(scope, settings, version, caller.name || caller.userId);
    if (result !== 'saved') return failure(409, 'Someone else changed the settings.');
    log('info', 'Settings saved', { userId: caller.userId, ...scope });
    return null;
  };

  return (method: 'GET' | 'PUT') =>
    forMembers(verifyCaller, async (request, caller) => {
      const scope = readScope(request);
      if (!scope) return failure(400, 'The project is not valid.');
      try {
        const isAdmin = scope.kind === 'organization' ? directory.isOrganizationAdmin(caller) : directory.isProjectAdmin(caller, scope.projectId);
        if (!(await isAdmin)) return failure(403, 'Only administrators can see and change these settings.');
        const problem = method === 'PUT' ? await save(request, caller, scope) : null;
        return problem ?? success(await describe(scope));
      } catch (error) {
        log('error', 'Settings request failed', { userId: caller.userId, ...scope, ...describeError(error) });
        return failure(503, 'The settings are not available right now. Try again shortly.');
      }
    });
}

interface AccessDependencies {
  readonly verifyCaller: VerifyCaller;
  readonly policy: Pick<Policy, 'featuresFor' | 'planReview'>;
  readonly log: Log;
}

/** Tells the extension which buttons to show. The other endpoints check the same rules again. */
export function createAccessHandler({ verifyCaller, policy, log }: AccessDependencies) {
  return forMembers(verifyCaller, async (request, caller) => {
    const [project, repository] = [readId(request, 'project'), readId(request, 'repository')];
    if (!project || repository === undefined) return failure(400, 'The project is not valid.');
    try {
      return success({ features: await policy.featuresFor(caller, project, repository ?? undefined) });
    } catch (error) {
      log('error', 'Access check failed', { userId: caller.userId, ...describeError(error) });
      return failure(503, 'Your access could not be checked. Try again shortly.');
    }
  });
}

/** Tells a pipeline how this repository is reviewed. Refuses in the same cases as the review itself. */
export function createReviewPlanHandler({ verifyCaller, policy, log }: AccessDependencies) {
  return forMembers(verifyCaller, async (request, caller) => {
    const [projectId, repositoryId] = [readId(request, 'project'), readId(request, 'repository')];
    if (!projectId || !repositoryId) return failure(400, 'The project or repository is not valid.');
    try {
      const plan = await policy.planReview(caller, projectId, repositoryId);
      if (plan.ok) return success({ mode: plan.mode, linked: plan.linked, instructions: plan.instructions } satisfies ReviewPlan);
      log('info', 'Review refused', { userId: caller.userId, projectId, repositoryId, reason: plan.reason, accountType: caller.descriptor.split(';')[0] });
      return failure(403, plan.reason === 'turned off'
        ? 'Reviews are turned off for this project or repository in the Foundry Assist settings.'
        : `The backend did not recognize this account (${caller.descriptor.split(';')[0]}) as a pipeline.`);
    } catch (error) {
      log('error', 'Access check failed', { userId: caller.userId, ...describeError(error) });
      return failure(503, 'Your access could not be checked. Try again shortly.');
    }
  });
}

/** Null when it is missing, undefined when it is not an ID. */
function readId(request: IncomingRequest, name: string): string | null | undefined {
  const value = new URL(request.url).searchParams.get(name);
  return value === null ? null : projectIdSchema.safeParse(value).data;
}

function readScope(request: IncomingRequest): Scope | null {
  const [projectId, part] = [readId(request, 'project'), new URL(request.url).searchParams.get('part')];
  if (projectId === null) return part === null ? { kind: 'organization' } : null;
  if (projectId === undefined || (part !== null && part !== 'reviews')) return null;
  return { kind: part ?? 'project', projectId };
}

function hasUnknownModel(settings: AnySettings, deployments: readonly string[]): boolean {
  if (!('features' in settings)) return false;
  return Object.values(settings.features).some(({ deployment }) => deployment !== null && !deployments.includes(deployment));
}
