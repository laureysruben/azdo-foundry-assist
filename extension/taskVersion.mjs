const MINORS_PER_MAJOR = 100;

/**
 * Azure DevOps only updates a task when its own version rises, so it follows the extension. The major version
 * stays 0, because pipelines name it as FoundryReview@0. Extension 1.2.3 has task 0.102.3.
 */
export function toTaskVersion(extensionVersion) {
  const [major, minor, patch] = extensionVersion.split('.').map(Number);
  if (minor >= MINORS_PER_MAJOR) throw new Error(`The minor version must stay below ${MINORS_PER_MAJOR}.`);
  return { Major: 0, Minor: major * MINORS_PER_MAJOR + minor, Patch: patch };
}
