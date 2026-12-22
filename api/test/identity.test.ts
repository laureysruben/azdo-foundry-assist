import { describe, expect, test, vi } from 'vitest';
import { verifyCaller } from '../src/identity';

const ANONYMOUS_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const user = (id: string, descriptor: string) => ({ authenticatedUser: { id, descriptor } });
const member = user('11111111-2222-3333-4444-555555555555', 'Microsoft.IdentityModel.Claims.ClaimsIdentity;tenant\\someone');
const verify = (response: () => Promise<Response>, token = 'token') => {
  const fetchFn = vi.fn<typeof fetch>(response);
  return { fetchFn, result: verifyCaller({ token, organization: 'our-org', fetchFn }) };
};

describe('verifyCaller', () => {
  test('accepts a signed-in member and asks only the configured organization', async () => {
    const { fetchFn, result } = verify(async () => json(member));
    expect(await result).toEqual({ ok: true, userId: '11111111-2222-3333-4444-555555555555', name: expect.any(String), descriptor: expect.any(String) });
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(String(url)).toMatch(/^https:\/\/dev\.azure\.com\/our-org\/_apis\/connectionData\?/);
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token');
    expect(init?.redirect).toBe('manual');
  });

  // Azure DevOps really answers 200 with this identity when a token is invalid and the organization has public projects.
  test('rejects the anonymous identity even though Azure DevOps answers 200', async () => {
    const { result } = verify(async () => json(user(ANONYMOUS_ID, `System:PublicAccess;${ANONYMOUS_ID}`)));
    expect(await result).toEqual({ ok: false, reason: 'unauthorized' });
  });

  test('rejects any other built-in system identity', async () => {
    const { result } = verify(async () => json(user('99999999-0000-0000-0000-000000000000', 'System:Something;x')));
    expect(await result).toEqual({ ok: false, reason: 'unauthorized' });
  });

  test.each([
    ['redirect to sign-in', () => new Response(null, { status: 302 })],
    ['401', () => json({}, 401)],
    ['403 for another organization', () => json({}, 403)],
    ['HTML sign-in page with status 203', () => new Response('<html>', { status: 203, headers: { 'content-type': 'text/html' } })],
    ['HTML with status 200', () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } })],
    ['unexpected JSON', () => json({ hello: 'world' })],
  ])('rejects %s', async (_name, response) => {
    expect(await verify(async () => response()).result).toEqual({ ok: false, reason: 'unauthorized' });
  });

  test.each([
    ['server error', async () => json({}, 503)],
    ['throttling', async () => json({}, 429)],
    ['network failure', async () => { throw new TypeError('fetch failed'); }],
  ])('reports %s as unavailable, never as signed in', async (_name, response) => {
    expect(await verify(response).result).toEqual({ ok: false, reason: 'unavailable' });
  });

  test('rejects an empty token without calling Azure DevOps', async () => {
    const { fetchFn, result } = verify(async () => json(member), '');
    expect(await result).toEqual({ ok: false, reason: 'unauthorized' });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
