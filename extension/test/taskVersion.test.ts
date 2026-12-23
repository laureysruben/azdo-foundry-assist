import { expect, test } from 'vitest';
// @ts-expect-error The build script is plain JavaScript.
import { toTaskVersion } from '../taskVersion.mjs';

test.each([['0.9.0', 9, 0], ['1.0.0', 100, 0], ['1.2.3', 102, 3]])('the task of extension %s keeps major version 0', (version, Minor, Patch) => {
  expect(toTaskVersion(version)).toEqual({ Major: 0, Minor, Patch });
});
test('refuses a version that would overlap with the next one', () => expect(() => toTaskVersion('1.100.0')).toThrow('below 100'));
