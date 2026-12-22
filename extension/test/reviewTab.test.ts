// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createAzdoApi } from '../src/azdoApi';
import { readPullRequestPage } from '../src/pullRequestPage';
import { createReviewPipeline } from '../src/reviewPipeline';
import { showReviewTab } from '../src/reviewTab';

const [PROJECT, REPOSITORY] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];

function createPipeline({ isSetUp = true, refuse = '', isFork = false } = {}) {
  const state = { build: null as null | { id: number; status: string; result?: string }, started: [] as any[], failing: false };
  const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
    const { pathname, searchParams } = new URL(String(input));
    if (state.failing) return Response.json({ message: 'Down' }, { status: 500 });
    if (pathname.endsWith('/threads')) return Response.json({ value: [
      { comments: [{ content: 'Someone' }] },
      { properties: { 'FoundryAssist.Key': { $value: 'summary' } }, comments: [{ content: 'Forged' }] },
      { properties: { 'FoundryAssist.Key': { $value: 'summary' } }, comments: [{ author: { uniqueName: 'Build\\1' }, content: '**AI review**\n\nAdds \\<b\\>' }] },
    ] });
    if (pathname.endsWith('/pullRequests/5')) return Response.json(isFork ? { forkSource: { name: 'refs/heads/x' } } : {});
    if (pathname.includes('/git/repositories/')) return Response.json({ id: REPOSITORY, name: 'web', project: { id: PROJECT, name: 'My Project' } });
    if (pathname.endsWith('/definitions')) return Response.json({ value: isSetUp ? [{ id: 6 }, { id: 7, process: { yamlFilename: '/foundry-review.yml' } }] : [] });
    if (init?.method !== 'POST') return Response.json({ value: state.build && searchParams.get('branchName') === 'refs/pull/5/merge' ? [state.build] : [] });
    if (refuse) return Response.json({ message: refuse }, { status: 400 });
    state.started.push(JSON.parse(String(init.body)));
    state.build = { id: 88, status: 'notStarted' };
    return Response.json(state.build);
  });
  const call = createAzdoApi({ organization: 'our-org', getToken: async () => 'tok', fetchFn });
  return { state, pipeline: createReviewPipeline(call, 'our-org', { pullRequestId: 5, repository: 'web', project: 'My Project' }) };
}

let root: HTMLElement;
beforeEach(() => { vi.useFakeTimers(); document.body.innerHTML = '<div id="root"></div>'; root = document.getElementById('root')!; });
afterEach(() => { vi.useRealTimers(); });
const button = () => root.querySelector('button')!;
const status = () => root.querySelector('[role=status]')!.textContent;
const features = async () => ['review' as const];

describe('the review tab', () => {
  test('starts a review of this pull request and follows it', async () => {
    const { pipeline, state } = createPipeline();
    const getFeatures = vi.fn(features);
    await showReviewTab(root, { pipeline, getFeatures });
    expect(getFeatures).toHaveBeenCalledWith(PROJECT, REPOSITORY);
    expect(status()).toContain('no review');
    expect(root.textContent).toContain('Adds <b>');
    expect(root.querySelector('b')).toBeNull();
    button().click();
    await vi.advanceTimersByTimeAsync(100);
    expect(state.started).toEqual([{ definition: { id: 7 }, sourceBranch: 'refs/pull/5/merge' }]);
    expect(status()).toContain('running');
    expect(root.querySelector('a')!.href).toBe('https://dev.azure.com/our-org/My%20Project/_build/results?buildId=88');
    expect(button().disabled).toBe(true);
    state.build = { id: 88, status: 'completed', result: 'succeeded' };
    await vi.advanceTimersByTimeAsync(10_000);
    expect(status()).toContain('is done');
    expect(button().disabled).toBe(false);
  });

  test('does not call a run with a problem done', async () => {
    const { pipeline, state } = createPipeline();
    state.build = { id: 88, status: 'completed', result: 'partiallySucceeded' };
    await showReviewTab(root, { pipeline, getFeatures: features });
    expect(status()).toContain('had a problem');
  });

  test('does not start the pipeline for a fork', async () => {
    const { pipeline, state } = createPipeline({ isFork: true });
    await showReviewTab(root, { pipeline, getFeatures: features });
    button().click();
    await vi.advanceTimersByTimeAsync(100);
    expect(status()).toContain('fork');
    expect(state.started).toEqual([]);
  });

  test('passes on why a review cannot start', async () => {
    const { pipeline } = createPipeline({ refuse: 'The branch refs/pull/5/merge does not exist.' });
    await showReviewTab(root, { pipeline, getFeatures: features });
    button().click();
    await vi.advanceTimersByTimeAsync(100);
    expect(status()).toContain('does not exist');
    expect(button().disabled).toBe(false);
  });

  test('explains when reviews are off, not set up, or cannot be checked', async () => {
    await showReviewTab(root, { pipeline: createPipeline().pipeline, getFeatures: async () => ['summary'] });
    expect(status()).toContain('turned off');
    const { pipeline } = createPipeline({ isSetUp: false });
    await showReviewTab(root, { pipeline, getFeatures: features });
    expect(status()).toContain('not set up');
    expect(await pipeline.getLastRun()).toBeNull();
    await expect(pipeline.start()).rejects.toThrow(/not set up/);
    const broken = createPipeline();
    broken.state.failing = true;
    await showReviewTab(root, { pipeline: broken.pipeline, getFeatures: features });
    expect(status()).toBe('Down');
    broken.state.failing = false;
    expect(await broken.pipeline.isSetUp()).toBe(true); // a failed lookup is not remembered
  });
});

describe('finding the pull request', () => {
  const noRoute = async () => { throw new Error('no route'); };
  const expected = { pullRequestId: 5, repository: 'r', project: 'p' };
  test.each<[string, unknown[], unknown]>([
    ['the configuration of the tab', [{ pullRequestId: 5, repositoryId: 'r' }], null],
    ['a nested pull request', [{ pullRequest: { pullRequestId: 5, repository: { id: 'r' } } }], null],
    ['a menu context with an ID', [{ id: '5', repositoryId: 'r' }, {}], null],
    ['the address of the page', [null, undefined], { parameters: '5', GitRepositoryName: 'r', project: 'p' }],
  ])('reads %s', async (_name, contexts, route) => {
    expect(await readPullRequestPage(contexts, route ? async () => route : noRoute, route ? undefined : 'p')).toEqual(expected);
  });
  test('says so when it cannot', async () => {
    await expect(readPullRequestPage([{ pullRequestId: 'x' }], noRoute, 'p')).rejects.toThrow(/did not say/);
  });
});
