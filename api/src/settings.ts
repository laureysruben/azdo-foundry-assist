import {
  FEATURES, isEnabled, organizationSettingsSchema, projectIdSchema, projectSettingsSchema, saveRequestSchema,
  type OrganizationSettings, type OrganizationSettingsReply, type ProjectSettings, type ProjectSettingsReply,
} from '@assist/shared';
import type { HttpResponseInit } from '@azure/functions';
import type { Config } from './config';
import type { Directory } from './directory';
import { describeError, failure, forMembers, parseJson, success, type Caller, type IncomingRequest, type Log, type VerifyCaller } from './http';
import type { Policy } from './policy';
import { MAX_SETTINGS_LENGTH, type SettingsStore } from './settingsStore';

const MAX_BODY_LENGTH = 60_000;
const saveOrganizationSchema = saveRequestSchema(organizationSettingsSchema);
const saveProjectSchema = saveRequestSchema(projectSettingsSchema);

interface SettingsDependencies {
  readonly verifyCaller: VerifyCaller;
  readonly store: SettingsStore;
  readonly directory: Pick<Directory, 'isOrganizationAdmin' | 'isProjectAdmin'>;
  readonly config: Pick<Config, 'deployments' | 'dailySummaryLimit' | 'dailyReviewLimit'>;
  readonly log: Log;
}

/** GET reads and PUT saves the settings of the organization, or of one project with ?project=<id>. */
export function createSettingsHandler({ verifyCaller, store, directory, config, log }: SettingsDependencies) {
  const describeOrganization = async (): Promise<OrganizationSettingsReply> => {
    const [saved, history] = await Promise.all([store.getOrganization(), store.getHistory(null)]);
    const defaults = { requests: config.dailySummaryLimit, reviews: config.dailyReviewLimit };
    return { ...saved, history, deployments: [...config.deployments], defaults };
  };
  const describeProject = async (projectId: string): Promise<ProjectSettingsReply> => {
    const [organization, saved, history] = await Promise.all([store.getOrganization(), store.getProject(projectId), store.getHistory(projectId)]);
    const unrestricted = projectSettingsSchema.parse({});
    return { ...saved, history, available: FEATURES.filter((feature) => isEnabled(organization.settings, unrestricted, projectId, feature)) };
  };

  const save = async (request: IncomingRequest, caller: Caller, projectId: string | null): Promise<HttpResponseInit | null> => {
    const body = await request.text();
    if (body.length > MAX_BODY_LENGTH) return failure(413, 'The settings are too long.');
    const schema = projectId === null ? saveOrganizationSchema : saveProjectSchema;
    const parsed = schema.safeParse(parseJson(body)).data;
    if (!parsed) return failure(400, 'The settings are not valid.');
    const { settings, version } = parsed;
    if (JSON.stringify(settings).length > MAX_SETTINGS_LENGTH) return failure(413, 'The settings are too long.');
    if (hasUnknownModel(settings, config.deployments)) return failure(400, 'Choose a model from the list.');
    const result = await store.save(projectId, settings, version, caller.name || caller.userId);
    if (result !== 'saved') return failure(409, 'Someone else changed the settings.');
    log('info', 'Settings saved', { userId: caller.userId, projectId });
    return null;
  };

  return (method: 'GET' | 'PUT') =>
    forMembers(verifyCaller, async (request, caller) => {
      const project = readProject(request);
      if (project === undefined) return failure(400, 'The project is not valid.');
      try {
        const isAdmin = project === null ? directory.isOrganizationAdmin(caller) : directory.isProjectAdmin(caller, project);
        if (!(await isAdmin)) return failure(403, 'Only administrators can see and change these settings.');
        const problem = method === 'PUT' ? await save(request, caller, project) : null;
        return problem ?? success(await (project === null ? describeOrganization() : describeProject(project)));
      } catch (error) {
        log('error', 'Settings request failed', { userId: caller.userId, projectId: project, ...describeError(error) });
        return failure(503, 'The settings are not available right now. Try again shortly.');
      }
    });
}

interface AccessDependencies {
  readonly verifyCaller: VerifyCaller;
  readonly policy: Pick<Policy, 'featuresFor'>;
  readonly log: Log;
}

/** Tells the extension which buttons to show. The other endpoints check the same rules again. */
export function createAccessHandler({ verifyCaller, policy, log }: AccessDependencies) {
  return forMembers(verifyCaller, async (request, caller) => {
    const project = readProject(request);
    if (!project) return failure(400, 'The project is not valid.');
    try {
      return success({ features: await policy.featuresFor(caller, project) });
    } catch (error) {
      log('error', 'Access check failed', { userId: caller.userId, ...describeError(error) });
      return failure(503, 'Your access could not be checked. Try again shortly.');
    }
  });
}

/** Null without a project, undefined when it is not a project ID. */
function readProject(request: IncomingRequest): string | null | undefined {
  const project = new URL(request.url).searchParams.get('project');
  return project === null ? null : projectIdSchema.safeParse(project).data;
}

function hasUnknownModel(settings: OrganizationSettings | ProjectSettings, deployments: readonly string[]): boolean {
  if (!('features' in settings)) return false;
  return Object.values(settings.features).some(({ deployment }) => deployment !== null && !deployments.includes(deployment));
}
