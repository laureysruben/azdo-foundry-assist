import { FEATURES, type Outcome, type StatusResponse, type UsageResponse } from '@assist/shared';
import type { UseDailyLimit } from './dailyLimit';
import type { AskModel } from './foundry';
import { describeError, failure, forMembers, success, type Log, type VerifyCaller } from './http';
import type { Policy } from './policy';
import { recordSafely, type UsageLog } from './usage';

const CHECK_TIMEOUT_MS = 30_000;
const CHECK_FEATURE = 'connection test';
const CHECK_PROMPT = { instructions: 'Reply with the word OK.', input: 'Connection test' };

interface StatusDependencies {
  readonly verifyCaller: VerifyCaller;
  readonly useDailyLimit: UseDailyLimit;
  readonly organization: string;
  readonly policy: Pick<Policy, 'getDefaults'>;
  readonly modelFor: (deployment: string) => AskModel;
  readonly recordUsage: UsageLog['record'];
  readonly log: Log;
}

/** Sends one tiny request to every model in use. It counts as one request for the daily limit. */
export function createStatusHandler(dependencies: StatusDependencies) {
  const { verifyCaller, useDailyLimit, organization, policy, modelFor, recordUsage, log } = dependencies;

  const isWorking = async (deployment: string): Promise<boolean> => {
    try {
      const { text, usage } = await modelFor(deployment)(CHECK_PROMPT, AbortSignal.timeout(CHECK_TIMEOUT_MS));
      await recordSafely(() => recordUsage(CHECK_FEATURE, deployment, usage), log);
      return text !== '';
    } catch (error) {
      log('error', 'Model check failed', { deployment, ...describeError(error) });
      await recordSafely(() => recordUsage(CHECK_FEATURE, deployment, null), log);
      return false;
    }
  };

  return forMembers(verifyCaller, async (_request, { userId }) => {
    let defaults: Awaited<ReturnType<Policy['getDefaults']>>;
    try {
      defaults = await policy.getDefaults();
      if (!(await useDailyLimit(userId, defaults.dailyLimit))) return failure(429, 'You reached the daily limit.');
    } catch (error) {
      log('error', 'Settings or daily limit check failed', { userId, ...describeError(error) });
      return failure(503, 'The daily limit could not be checked. Try again shortly.');
    }
    const { deploymentFor } = defaults;
    const deployments = [...new Set(FEATURES.map(deploymentFor))];
    const models = await Promise.all(
      deployments.map(async (deployment) => ({
        deployment,
        features: FEATURES.filter((feature) => deploymentFor(feature) === deployment),
        ok: await isWorking(deployment),
      })),
    );
    return success({ organization, models } satisfies StatusResponse);
  });
}

interface UsageDependencies {
  readonly verifyCaller: VerifyCaller;
  readonly usageLog: UsageLog;
  readonly getOutcomes: () => Promise<readonly Outcome[]>;
  readonly log: Log;
}

export function createUsageHandler({ verifyCaller, usageLog, getOutcomes, log }: UsageDependencies) {
  return forMembers(verifyCaller, async (_request, { userId }) => {
    try {
      const [usage, outcomes] = await Promise.all([usageLog.report(), getOutcomes()]);
      return success({ ...usage, outcomes: [...outcomes] } satisfies UsageResponse);
    } catch (error) {
      log('error', 'Usage report failed', { userId, ...describeError(error) });
      return failure(503, 'Usage could not be read. Try again shortly.');
    }
  });
}
