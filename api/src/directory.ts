import type { Principal } from '@assist/shared';
import { z } from 'zod';
import type { Caller } from './http';

const TIMEOUT_MS = 10_000;
const REMEMBER_MS = 5 * 60_000;
const MAX_REMEMBERED = 1_000;
/** The built-in group Project Collection Administrators, the same in every organization. */
const ORGANIZATION_ADMINISTRATORS = 'microsoft.teamfoundation.identity;s-1-9-1551374245-1204400969-2402986413-2179408616-0-0-0-0-1';
const PROJECT_SECURITY = '52d39943-cb85-4d7f-8fa8-c6baac873819';
const EDIT_PROJECT_INFORMATION = 2;

const identitiesSchema = z.object({ value: z.array(z.object({ id: z.string(), memberOf: z.array(z.string()) }).nullable()) });
const permissionsSchema = z.object({ value: z.array(z.boolean()) });

export interface Directory {
  /** True when the caller is one of these people, or a member of one of these groups. */
  isOneOf(caller: Caller, principals: readonly Principal[]): Promise<boolean>;
  isOrganizationAdmin(caller: Caller): Promise<boolean>;
  isProjectAdmin(caller: Caller, projectId: string): Promise<boolean>;
}

interface DirectoryOptions {
  readonly organization: string;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
}

/** Asks Azure DevOps about the caller, with the caller's own token. Throws when it does not know the answer. */
export function createDirectory({ organization, fetchFn = fetch, now = Date.now }: DirectoryOptions): Directory {
  const remembered = new Map<string, { readonly groups: Promise<ReadonlySet<string>>; readonly until: number }>();
  const name = encodeURIComponent(organization);

  const get = async <T>(url: string, token: string, schema: z.ZodType<T>): Promise<T> => {
    const response = await fetchFn(url, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status !== 200) throw Object.assign(new Error('Azure DevOps did not answer the access question'), { status: response.status });
    return schema.parse(await response.json());
  };

  const readGroups = async ({ userId, token }: Caller): Promise<ReadonlySet<string>> => {
    const query = new URLSearchParams({ identityIds: userId, queryMembership: 'ExpandedUp', 'api-version': '7.1' });
    const { value } = await get(`https://vssps.dev.azure.com/${name}/_apis/identities?${query}`, token, identitiesSchema);
    const self = value.find((identity) => identity?.id.toLowerCase() === userId.toLowerCase());
    if (!self) throw new Error('Azure DevOps did not return the caller');
    return new Set(self.memberOf.map((descriptor) => descriptor.toLowerCase()));
  };

  const groupsOf = (caller: Caller): Promise<ReadonlySet<string>> => {
    const known = remembered.get(caller.userId);
    if (known && known.until > now()) return known.groups;
    const groups = readGroups(caller); // shared by the checks that run at the same time
    if (remembered.size >= MAX_REMEMBERED) remembered.clear();
    remembered.set(caller.userId, { groups, until: now() + REMEMBER_MS });
    groups.catch(() => { if (remembered.get(caller.userId)?.groups === groups) remembered.delete(caller.userId); });
    return groups;
  };

  // Never from memory: someone who just lost this role must not be able to change settings.
  const isOrganizationAdmin = async (caller: Caller) => (await readGroups(caller)).has(ORGANIZATION_ADMINISTRATORS);

  return {
    async isOneOf(caller, principals) {
      if (principals.some(({ isGroup, id }) => !isGroup && id === caller.userId.toLowerCase())) return true;
      const wanted = principals.filter(({ isGroup }) => isGroup);
      if (wanted.length === 0) return false;
      const groups = await groupsOf(caller);
      return wanted.some(({ descriptor }) => groups.has(descriptor.toLowerCase()));
    },
    isOrganizationAdmin,
    async isProjectAdmin(caller, projectId) {
      if (await isOrganizationAdmin(caller)) return true;
      const query = new URLSearchParams({ tokens: `$PROJECT:vstfs:///Classification/TeamProject/${projectId}`, alwaysAllowAdministrators: 'false', 'api-version': '7.1' });
      const url = `https://dev.azure.com/${name}/_apis/permissions/${PROJECT_SECURITY}/${EDIT_PROJECT_INFORMATION}?${query}`;
      const { value } = await get(url, caller.token, permissionsSchema);
      return value.length === 1 && value[0] === true;
    },
  };
}
