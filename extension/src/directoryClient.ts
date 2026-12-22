import type { Principal } from '@assist/shared';
import { z } from 'zod';

const API_VERSION = '7.1';
const PAGE_SIZE = 200;
const MAX_RESULTS = 20;

const projectsSchema = z.object({ value: z.array(z.object({ id: z.string(), name: z.string() })) });
const identitiesSchema = z.object({
  value: z.array(
    z.object({
      id: z.string(),
      descriptor: z.string(),
      providerDisplayName: z.string().nullish(),
      customDisplayName: z.string().nullish(),
      isContainer: z.boolean().nullish(),
      isActive: z.boolean().nullish(),
    }).nullable(),
  ),
});

export interface Project {
  readonly id: string;
  readonly name: string;
}
export interface DirectoryClient {
  getProjects(): Promise<readonly Project[]>;
  /** The repositories in every project that this person can read. */
  getRepositories(): Promise<readonly Project[]>;
  /** Finds people and groups by name or email address. */
  findPeople(text: string): Promise<readonly Principal[]>;
}

interface DirectoryClientOptions {
  readonly organization: string;
  readonly getToken: () => Promise<string>;
  readonly fetchFn?: typeof fetch;
}

export function createDirectoryClient({ organization, getToken, fetchFn = fetch }: DirectoryClientOptions): DirectoryClient {
  const name = encodeURIComponent(organization);
  const get = async <T>(url: string, query: Record<string, string>, schema: z.ZodType<T>): Promise<T> => {
    const response = await fetchFn(`${url}?${new URLSearchParams({ ...query, 'api-version': API_VERSION })}`, {
      headers: { authorization: `Bearer ${await getToken()}`, accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`Azure DevOps refused the request (${response.status}).`);
    return schema.parse(await response.json());
  };

  return {
    async getProjects() {
      const projects: Project[] = [];
      for (;;) {
        const { value } = await get(`https://dev.azure.com/${name}/_apis/projects`, { $top: String(PAGE_SIZE), $skip: String(projects.length) }, projectsSchema);
        projects.push(...value.map(({ id, name: title }) => ({ id: id.toLowerCase(), name: title })));
        if (value.length < PAGE_SIZE) return projects.sort((a, b) => a.name.localeCompare(b.name));
      }
    },
    async getRepositories() {
      const { value } = await get(`https://dev.azure.com/${name}/_apis/git/repositories`, {}, projectsSchema);
      return value.map(({ id, name: title }) => ({ id: id.toLowerCase(), name: title }));
    },
    async findPeople(text) {
      const { value } = await get(`https://vssps.dev.azure.com/${name}/_apis/identities`, { searchFilter: 'General', filterValue: text, queryMembership: 'None' }, identitiesSchema);
      return value
        .flatMap((found) => (found && found.isActive !== false ? [{
          id: found.id.toLowerCase(),
          descriptor: found.descriptor,
          name: found.customDisplayName || found.providerDisplayName || text,
          isGroup: found.isContainer === true,
        }] : []))
        .slice(0, MAX_RESULTS);
    },
  };
}
