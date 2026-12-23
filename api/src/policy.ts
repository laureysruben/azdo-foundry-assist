import { FEATURES, getLinked, getReviewMode, isEnabled, type AutoReview, type Feature, type OrganizationSettings, type ProjectSettings, type ReviewPlan } from '@assist/shared';
import type { Config } from './config';
import type { Directory } from './directory';
import type { Caller } from './http';
import type { SettingsStore } from './settingsStore';

export type Decision =
  | { readonly ok: true; readonly deployment: string; readonly dailyLimit: number; readonly monthlyTokens: number }
  | { readonly ok: false; readonly reason: 'turned off' | 'no access' | 'not a pipeline' };
export type Authorize = (caller: Caller, feature: Feature, projectId: string, repositoryId?: string) => Promise<Decision>;

/** How Azure DevOps describes the build accounts that pipelines run as. */
const PIPELINE_ACCOUNT = 'microsoft.teamfoundation.serviceidentity;';
const isPipeline = ({ descriptor }: Caller): boolean => descriptor.toLowerCase().startsWith(PIPELINE_ACCOUNT);

interface PolicyOptions {
  readonly store: Pick<SettingsStore, 'getOrganization' | 'getProject' | 'getReviews'>;
  readonly directory: Pick<Directory, 'isOneOf'>;
  readonly config: Pick<Config, 'deploymentFor' | 'deployments' | 'dailySummaryLimit' | 'dailyReviewLimit' | 'monthlyTokenLimit'>;
}
export type Policy = ReturnType<typeof createPolicy>;

/** Applies the saved settings. Throws when they cannot be read, so that callers refuse the request. */
export function createPolicy({ store, directory, config }: PolicyOptions) {
  const readBoth = async (projectId: string): Promise<[OrganizationSettings, ProjectSettings]> => {
    const [organization, project] = await Promise.all([store.getOrganization(), store.getProject(projectId)]);
    return [organization.settings, project.settings];
  };
  const hasAccess = async (caller: Caller, { features }: OrganizationSettings, feature: Feature): Promise<boolean> => {
    // Reviews take free text, so a person could use them to avoid the limits on other features.
    if (feature === 'review') return isPipeline(caller);
    const { access } = features[feature];
    return access === null || directory.isOneOf(caller, access);
  };
  /** A model that was removed from the Function App settings falls back to the default. */
  const deploymentIn = ({ features }: OrganizationSettings) => (feature: Feature): string => {
    const { deployment } = features[feature];
    return deployment !== null && config.deployments.includes(deployment) ? deployment : config.deploymentFor(feature);
  };
  const limitIn = ({ dailyLimits }: OrganizationSettings, feature: Feature): number =>
    feature === 'review' ? (dailyLimits.reviews ?? config.dailyReviewLimit) : (dailyLimits.requests ?? config.dailySummaryLimit);

  const monthIn = ({ monthlyTokens }: OrganizationSettings): number => monthlyTokens ?? config.monthlyTokenLimit;

  const getMode = async (projectId: string, repositoryId: string): Promise<AutoReview> => getReviewMode((await store.getReviews(projectId)).settings, repositoryId);

  const authorize: Authorize = async (caller, feature, projectId, repositoryId) => {
    const [organization, project] = await readBoth(projectId);
    if (!isEnabled(organization, project, projectId, feature)) return { ok: false, reason: 'turned off' };
    if (repositoryId !== undefined && (await getMode(projectId, repositoryId)) === 'off') return { ok: false, reason: 'turned off' };
    if (!(await hasAccess(caller, organization, feature))) return { ok: false, reason: feature === 'review' ? 'not a pipeline' : 'no access' };
    return { ok: true, deployment: deploymentIn(organization)(feature), dailyLimit: limitIn(organization, feature), monthlyTokens: monthIn(organization) };
  };

  return {
    authorize,
    async planReview(caller: Caller, projectId: string, repositoryId: string): Promise<({ readonly ok: true } & ReviewPlan) | Extract<Decision, { ok: false }>> {
      const [decision, { settings }, project] = await Promise.all([authorize(caller, 'review', projectId, repositoryId), store.getReviews(projectId), store.getProject(projectId)]);
      if (!decision.ok) return decision;
      const linked = getLinked(settings, repositoryId);
      // Code of a project where the assistant is off must not reach the model.
      const isAllowed = await Promise.all(linked.map(async (link) => isEnabled(...(await readBoth(link.projectId)), link.projectId, 'review')));
      return { ok: true, mode: getReviewMode(settings, repositoryId), linked: linked.filter((_link, index) => isAllowed[index]).map(({ id, name }) => ({ id, name })), instructions: project.settings.reviewInstructions };
    },
    /** What this person can use in the project. "Review" means that they can start one, which their own Azure DevOps permissions decide. */
    async featuresFor(caller: Caller, projectId: string, repositoryId?: string): Promise<Feature[]> {
      const [organization, project] = await readBoth(projectId);
      const enabled = FEATURES.filter((feature) => isEnabled(organization, project, projectId, feature));
      const allowed = await Promise.all(enabled.map(async (feature) => {
        if (feature !== 'review') return hasAccess(caller, organization, feature);
        return repositoryId === undefined || (await getMode(projectId, repositoryId)) !== 'off';
      }));
      return enabled.filter((_feature, index) => allowed[index]);
    },
    async getDefaults() {
      const { settings } = await store.getOrganization();
      return { deploymentFor: deploymentIn(settings), dailyLimit: limitIn(settings, 'summary'), monthlyTokens: monthIn(settings) };
    },
  };
}
