import { FEATURES, organizationSettingsSchema, projectSettingsSchema, reviewSettingsSchema, type Feature } from '@assist/shared';
import { describe, expect, test, vi } from 'vitest';
import { createDirectory } from '../src/directory';
import type { Caller } from '../src/http';
import { createPolicy } from '../src/policy';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const USER = 'aaaaaaaa-1111-4111-8111-111111111111';
const GROUP = { id: 'bbbbbbbb-1111-4111-8111-111111111111', descriptor: 'Microsoft.TeamFoundation.Identity;S-1-9-TEAM', name: 'Team', isGroup: true };
const ADMINS = 'Microsoft.TeamFoundation.Identity;S-1-9-1551374245-1204400969-2402986413-2179408616-0-0-0-0-1';
const caller: Caller = { userId: USER, name: 'Ann', descriptor: 'd;ann', token: 'tok' };
const pipeline: Caller = { ...caller, descriptor: 'Microsoft.TeamFoundation.ServiceIdentity;org:Build:1' };

describe('policy', () => {
  const setup = (organization: unknown = {}, project: unknown = {}, isOneOf = vi.fn(async () => false), reviews: unknown = {}) => createPolicy({
    store: {
      getOrganization: async () => ({ settings: organizationSettingsSchema.parse(organization), version: null }),
      getReviews: async () => ({ settings: reviewSettingsSchema.parse(reviews), version: null }),
      getProject: async () => ({ settings: projectSettingsSchema.parse(project), version: null }),
    },
    directory: { isOneOf },
    config: { deploymentFor: () => 'default-model', deployments: ['default-model', 'big'], dailySummaryLimit: 50, dailyReviewLimit: 100, monthlyTokenLimit: 1_000 },
  });

  test('allows everything until settings are saved', async () => {
    const policy = setup();
    expect(await policy.authorize(caller, 'summary', PROJECT)).toEqual({ ok: true, deployment: 'default-model', dailyLimit: 50, monthlyTokens: 1_000 });
    expect(await policy.authorize(pipeline, 'review', PROJECT)).toEqual({ ok: true, deployment: 'default-model', dailyLimit: 100, monthlyTokens: 1_000 });
    expect(await policy.featuresFor(caller, PROJECT)).toEqual(FEATURES);
  });

  test('keeps people out of the review endpoint, where they could avoid limits on other features', async () => {
    expect(await setup().authorize(caller, 'review', PROJECT)).toEqual({ ok: false, reason: 'not a pipeline' });
  });

  test.each<[string, unknown, unknown, boolean]>([
    ['the organization turns the feature off', { features: { summary: { enabled: false } } }, {}, false],
    ['the project turns the feature off', {}, { disabledFeatures: ['summary'] }, false],
    ['the project turns everything off', {}, { enabled: false }, false],
    ['the organization turns the project off', { projects: { exceptions: { [PROJECT]: false } } }, {}, false],
    ['projects are off by default', { projects: { enabledByDefault: false } }, {}, false],
    ['the project is an exception to that', { projects: { enabledByDefault: false, exceptions: { [PROJECT]: true } } }, {}, true],
    ['a project tries to widen what the organization turned off', { features: { summary: { enabled: false } } }, { enabled: true, disabledFeatures: [] }, false],
  ])('when %s', async (_name, organization, project, ok) => {
    const policy = setup(organization, project);
    expect((await policy.authorize(caller, 'summary', PROJECT)).ok).toBe(ok);
    expect((await policy.featuresFor(caller, PROJECT)).includes('summary')).toBe(ok);
  });

  test('limits a feature to a group, but never the reviews of a pipeline', async () => {
    const rule = { access: [GROUP] };
    const settings = { features: { summary: rule, review: rule } };
    const allowed = async (feature: Feature, member: boolean) => (await setup(settings, {}, vi.fn(async () => member)).authorize(feature === 'review' ? pipeline : caller, feature, PROJECT)).ok;
    expect([await allowed('summary', false), await allowed('summary', true), await allowed('review', false)]).toEqual([false, true, true]);
  });

  test('applies the setting of a repository to reviews', async () => {
    const policy = setup({}, {}, undefined, { repositories: { [PROJECT]: { mode: 'off' } } });
    const other = GROUP.id;
    expect(await policy.authorize(pipeline, 'review', PROJECT, PROJECT.toUpperCase())).toEqual({ ok: false, reason: 'turned off' });
    expect(await policy.featuresFor(caller, PROJECT, PROJECT)).not.toContain('review');
    expect(await policy.featuresFor(caller, PROJECT, other)).toContain('review');
    expect(await policy.planReview(pipeline, PROJECT, PROJECT)).toEqual({ ok: false, reason: 'turned off' });
    expect(await policy.planReview(pipeline, PROJECT, other)).toEqual({ ok: true, mode: 'first', linked: [] });
    expect(await policy.planReview(caller, PROJECT, other)).toEqual({ ok: false, reason: 'not a pipeline' });
  });

  test('leaves out linked repositories of a project where the assistant is off', async () => {
    const OFF = '99999999-9999-4999-8999-999999999999';
    const link = (id: string, projectId: string, name: string) => ({ id, projectId, name, branch: 'refs/heads/main' });
    const linked = [link(GROUP.id, PROJECT, 'api'), link(OFF, OFF, 'Secret/plans')];
    const policy = setup({ projects: { exceptions: { [OFF]: false } } }, {}, undefined, { repositories: { [PROJECT]: { linked } } });
    expect(await policy.planReview(pipeline, PROJECT, PROJECT)).toEqual({ ok: true, mode: 'first', linked: [{ id: GROUP.id, name: 'api' }] });
  });

  test('refuses by failing when membership is unknown', async () => {
    const policy = setup({ features: { summary: { access: [GROUP] } } }, {}, vi.fn(async () => { throw new Error('down'); }));
    await expect(policy.authorize(caller, 'summary', PROJECT)).rejects.toThrow('down');
  });

  test('uses the chosen model and limits, and falls back when a model was removed', async () => {
    const policy = setup({ features: { summary: { deployment: 'big' }, gaps: { deployment: 'gone' } }, dailyLimits: { requests: 5, reviews: 6 } });
    expect(await policy.authorize(caller, 'summary', PROJECT)).toEqual({ ok: true, deployment: 'big', dailyLimit: 5, monthlyTokens: 1_000 });
    expect(await policy.authorize(caller, 'gaps', PROJECT)).toMatchObject({ deployment: 'default-model' });
    expect(await policy.authorize(pipeline, 'review', PROJECT)).toMatchObject({ dailyLimit: 6, monthlyTokens: 1_000 });
    expect((await policy.getDefaults()).dailyLimit).toBe(5);
  });
});

describe('directory', () => {
  const setup = (memberOf: string[], permission: unknown = [false], status = 200) => {
    let time = 0;
    const fetchFn = vi.fn<typeof fetch>(async (url) =>
      Response.json(String(url).includes('/permissions/') ? { value: permission } : { value: [{ id: USER.toUpperCase(), memberOf }] }, { status }));
    return { fetchFn, directory: createDirectory({ organization: 'our-org', fetchFn, now: () => time }), wait: (ms: number) => { time += ms; } };
  };

  test('recognizes people by ID without asking', async () => {
    const { directory, fetchFn } = setup([]);
    expect(await directory.isOneOf(caller, [{ ...GROUP, id: USER, isGroup: false }])).toBe(true);
    expect(await directory.isOneOf(caller, [])).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  test('recognizes group members, and remembers that for five minutes', async () => {
    const { directory, fetchFn, wait } = setup([GROUP.descriptor.toUpperCase()]);
    expect(await directory.isOneOf(caller, [GROUP])).toBe(true);
    expect(await directory.isOneOf(caller, [{ ...GROUP, descriptor: 'other' }])).toBe(false);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(String(fetchFn.mock.calls[0]![0])).toContain(`identityIds=${USER}&queryMembership=ExpandedUp`);
    wait(5 * 60_000);
    await directory.isOneOf(caller, [GROUP]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  test('asks once when several checks run together, and again after a failure', async () => {
    const { directory, fetchFn } = setup([GROUP.descriptor]);
    fetchFn.mockRejectedValueOnce(new Error('offline'));
    const failed = await Promise.allSettled([directory.isOneOf(caller, [GROUP]), directory.isOneOf(caller, [GROUP])]);
    expect(failed.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    expect(await Promise.all([directory.isOneOf(caller, [GROUP]), directory.isOneOf(caller, [GROUP])])).toEqual([true, true]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  test('always asks again who is an administrator', async () => {
    const { directory, fetchFn } = setup([ADMINS]);
    expect([await directory.isOrganizationAdmin(caller), await directory.isOrganizationAdmin(caller)]).toEqual([true, true]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(await setup([GROUP.descriptor]).directory.isOrganizationAdmin(caller)).toBe(false);
  });

  test.each([[[true], true], [[false], false], [[], false]])('asks for the project permission: %j', async (permission, expected) => {
    const { directory, fetchFn } = setup([], permission);
    expect(await directory.isProjectAdmin(caller, PROJECT)).toBe(expected);
    expect(decodeURIComponent(String(fetchFn.mock.calls[1]![0]))).toContain(`/2?tokens=$PROJECT:vstfs:///Classification/TeamProject/${PROJECT}`);
  });

  test.each([401, 302, 500])('throws when Azure DevOps answers %i', async (status) => {
    await expect(setup([ADMINS], [true], status).directory.isOrganizationAdmin(caller)).rejects.toThrow();
  });

  test('throws when the answer is about someone else', async () => {
    const directory = createDirectory({ organization: 'o', fetchFn: async () => Response.json({ value: [{ id: PROJECT, memberOf: [ADMINS] }] }) });
    await expect(directory.isOrganizationAdmin(caller)).rejects.toThrow(/caller/);
  });
});
