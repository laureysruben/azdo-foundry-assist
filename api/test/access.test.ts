import { FEATURES, organizationSettingsSchema, projectSettingsSchema, reviewSettingsSchema, type Feature } from '@assist/shared';
import { describe, expect, test, vi } from 'vitest';
import { createDirectory } from '../src/directory';
import type { Caller } from '../src/http';
import { createPolicy } from '../src/policy';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const USER = 'aaaaaaaa-1111-4111-8111-111111111111';
const GROUP = { id: 'bbbbbbbb-1111-4111-8111-111111111111', descriptor: 'Microsoft.TeamFoundation.Identity;S-1-9-TEAM', name: 'Team', isGroup: true };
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
    expect(await policy.planReview(pipeline, PROJECT, other)).toEqual({ ok: true, mode: 'first', linked: [], instructions: '' });
    expect(await policy.planReview(caller, PROJECT, other)).toEqual({ ok: false, reason: 'not a pipeline' });
  });

  test('leaves out linked repositories of a project where the assistant is off', async () => {
    const OFF = '99999999-9999-4999-8999-999999999999';
    const link = (id: string, projectId: string, name: string) => ({ id, projectId, name, branch: 'refs/heads/main' });
    const linked = [link(GROUP.id, PROJECT, 'api'), link(OFF, OFF, 'Secret/plans')];
    const policy = setup({ projects: { exceptions: { [OFF]: false } } }, {}, undefined, { repositories: { [PROJECT]: { linked } } });
    expect(await policy.planReview(pipeline, PROJECT, PROJECT)).toEqual({ ok: true, mode: 'first', linked: [{ id: GROUP.id, name: 'api' }], instructions: '' });
  });

  test('gives a pipeline the general review rules of the project', async () => {
    const policy = setup({}, { reviewInstructions: 'Use cents.' });
    expect(await policy.planReview(pipeline, PROJECT, PROJECT)).toMatchObject({ ok: true, instructions: 'Use cents.' });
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
  const COLLECTION_PERMISSION = '/our-org/_apis/permissions/3e65f728-f8bc-4ecd-8764-7e378b19bfa7/2?tokens=NAMESPACE&';
  const setup = (memberOf: string[], { organization = [false], project = [false], status = 200 }: { organization?: unknown; project?: unknown; status?: number } = {}) => {
    let time = 0;
    const answer = (url: string) => {
      if (url.includes(COLLECTION_PERMISSION)) return organization;
      return url.includes('/permissions/') ? project : [{ id: USER.toUpperCase(), memberOf }];
    };
    const fetchFn = vi.fn<typeof fetch>(async (url) => Response.json({ value: answer(String(url)) }, { status }));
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

  test('always asks again who is an organization administrator', async () => {
    const { directory, fetchFn } = setup([], { organization: [true] });
    expect([await directory.isOrganizationAdmin(caller), await directory.isOrganizationAdmin(caller)]).toEqual([true, true]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(String(url)).toContain(`${COLLECTION_PERMISSION}alwaysAllowAdministrators=false`);
    expect(init?.headers).toMatchObject({ authorization: 'Bearer tok' });
  });

  test.each([[[false]], [[]], [[true, true]]])('is no organization administrator with the answer %j', async (organization) => {
    expect(await setup([], { organization }).directory.isOrganizationAdmin(caller)).toBe(false);
  });

  test('a project administrator is no organization administrator', async () => {
    const { directory } = setup([], { project: [true] });
    expect([await directory.isProjectAdmin(caller, PROJECT), await directory.isOrganizationAdmin(caller)]).toEqual([true, false]);
  });

  test('an organization administrator can change every project', async () => {
    expect(await setup([], { organization: [true] }).directory.isProjectAdmin(caller, PROJECT)).toBe(true);
  });

  test.each([[[true], true], [[false], false], [[], false]])('asks for the project permission: %j', async (project, expected) => {
    const { directory, fetchFn } = setup([], { project });
    expect(await directory.isProjectAdmin(caller, PROJECT)).toBe(expected);
    expect(decodeURIComponent(String(fetchFn.mock.calls[1]![0]))).toContain(`/2?tokens=$PROJECT:vstfs:///Classification/TeamProject/${PROJECT}`);
  });

  test.each([401, 302, 500])('throws when Azure DevOps answers %i', async (status) => {
    await expect(setup([], { organization: [true], status }).directory.isOrganizationAdmin(caller)).rejects.toThrow();
  });

  test('throws when the answer is about someone else', async () => {
    const directory = createDirectory({ organization: 'o', fetchFn: async () => Response.json({ value: [{ id: PROJECT, memberOf: [GROUP.descriptor] }] }) });
    await expect(directory.isOneOf(caller, [GROUP])).rejects.toThrow(/caller/);
  });
});
