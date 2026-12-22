import { feedbackSchema, USAGE_DAYS, type Outcome } from '@assist/shared';
import { daysAgo, toDayKey, type Counters } from './counters';
import { describeError, failure, forMembers, success, type Log, type VerifyCaller } from './http';

const MAX_BODY_LENGTH = 1_000;

interface FeedbackDependencies {
  readonly verifyCaller: VerifyCaller;
  readonly counters: Counters;
  readonly log: Log;
  readonly now?: () => Date;
}

/** Counts how many suggestions were shown and used. */
export function createFeedbackHandler({ verifyCaller, counters, log, now = () => new Date() }: FeedbackDependencies) {
  return forMembers(verifyCaller, async (request) => {
    const body = await request.text();
    const feedback = body.length <= MAX_BODY_LENGTH ? parse(body) : null;
    if (!feedback) return failure(400, 'The feedback is not valid.');
    const { feature, ...counts } = feedback;
    try {
      await counters.add({ partitionKey: toDayKey(now()), rowKey: feature }, counts);
      return success({});
    } catch (error) {
      log('error', 'Feedback was not recorded', describeError(error));
      return failure(503, 'The feedback could not be saved.');
    }
  });
}

export async function reportOutcomes(counters: Counters, now = new Date()): Promise<readonly Outcome[]> {
  const rows = await counters.listSince(daysAgo(now, USAGE_DAYS - 1));
  return [...new Set(rows.map((row) => row.rowKey))].sort().map((feature) => {
    const total = (name: string) => rows.filter((row) => row.rowKey === feature).reduce((sum, row) => sum + (row.counts[name] ?? 0), 0);
    return { feature, shown: total('shown'), accepted: total('accepted'), edited: total('edited') };
  });
}

function parse(body: string) {
  try {
    return feedbackSchema.parse(JSON.parse(body));
  } catch {
    return null;
  }
}
