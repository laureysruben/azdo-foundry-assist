import type { Feature } from '@assist/shared';

export const FEATURE_NAMES: Readonly<Record<Feature, string>> = {
  summary: 'Summarize',
  improve: 'Improve',
  criteria: 'Acceptance criteria',
  children: 'Child items',
  tests: 'Test cases',
  gaps: 'Find gaps',
  review: 'Pull request review',
};
