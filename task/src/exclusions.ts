import type { ReviewRules } from '@assist/shared';
import picomatch from 'picomatch';

/** Never sent to the model: generated files, and files that often hold secrets. */
const ALWAYS_EXCLUDED = [
  '**/{package-lock.json,yarn.lock,pnpm-lock.yaml,packages.lock.json,*.lock}', '**/{dist,node_modules,bin,obj}/**', '**/*.{min.js,min.css,map,snap,svg}',
  '**/{.env,.env.*,.npmrc,local.settings.json,id_rsa*,id_ed25519*,*.pem,*.key,*.p8,*.pfx,*.p12,*.jks,*.keystore,*.tfstate,*.tfstate.*,*.tfvars}',
];

/** Takes paths with or without a leading slash. */
export type IsExcluded = (path: string) => boolean;

export function createExclusions(rules: ReviewRules): IsExcluded {
  // The same letter with an accent can be written in two ways.
  const matches = picomatch([...ALWAYS_EXCLUDED, ...rules.exclude.flatMap(toPatterns)].map((pattern) => pattern.normalize()), { dot: true, nocase: true });
  return (path) => matches(path.replace(/^\//, '').normalize());
}

/** "/secrets/" also means everything in that folder. */
function toPatterns(entry: string): string[] {
  const pattern = entry.replace(/^\/|\/$/g, '');
  return [pattern, `${pattern}/**`];
}
