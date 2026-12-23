import picomatch from 'picomatch';
import { reviewRulesSchema, type ReviewRules } from './review';

/** Never sent to the model: generated files, and files that often hold secrets. */
const ALWAYS_EXCLUDED = [
  '**/{package-lock.json,yarn.lock,pnpm-lock.yaml,packages.lock.json,*.lock}', '**/{dist,node_modules,bin,obj}/**', '**/*.{min.js,min.css,map,snap,svg}',
  '**/.aws/**', '**/{.env,.env.*,*.env,.npmrc,.netrc,.git-credentials,local.settings.json,id_rsa*,id_dsa*,id_ecdsa*,id_ed25519*,*.pem,*.key,*.p8,*.pfx,*.p12,*.jks,*.keystore,*.tfstate,*.tfstate.*,*.tfvars}',
];

/** Takes paths with or without a leading slash. */
export type IsExcluded = (path: string) => boolean;

export function createExclusions(rules: Pick<ReviewRules, 'exclude'>): IsExcluded {
  return createMatcher([...ALWAYS_EXCLUDED, ...rules.exclude.flatMap(toPatterns)]);
}

/** Takes patterns and paths with or without a leading slash. */
export function createMatcher(patterns: readonly string[]): (path: string) => boolean {
  // The same letter with an accent can be written in two ways.
  const usable = patterns.map((pattern) => pattern.replace(/^\//, '').normalize()).filter(Boolean); // an empty pattern is an error
  const matches = picomatch(usable, { dot: true, nocase: true });
  return (path) => matches(path.replace(/^\//, '').normalize());
}

/** "/secrets/" also means everything in that folder. */
function toPatterns(entry: string): string[] {
  const pattern = entry.replace(/^\/|\/$/g, '');
  return [pattern, `${pattern}/**`];
}

/** The review rules of a repository. The assistant follows its exclusions too. */
export const RULES_PATH = '/.foundry-review.json';

/** Broken rules stop the review: guessing could send files that the team meant to exclude. */
export function parseRules(content: string | null | undefined): ReviewRules {
  if (content === undefined) return reviewRulesSchema.parse({});
  if (content === null) throw new Error(`${RULES_PATH} on the target branch is not UTF-8 text, so nothing was reviewed.`);
  try {
    return reviewRulesSchema.parse(JSON.parse(content.replace(/^\uFEFF/, '')));
  } catch (error) {
    throw new Error(`${RULES_PATH} on the target branch is not valid, so nothing was reviewed.`, { cause: error });
  }
}
