import {
  organizationSettingsReplySchema, projectSettingsReplySchema, reviewSettingsReplySchema, statusResponseSchema, usageResponseSchema,
  type OrganizationSettings, type OrganizationSettingsReply, type ProjectSettings, type ProjectSettingsReply, type ReviewSettings, type ReviewSettingsReply, type StatusResponse, type UsageResponse,
} from '@assist/shared';
import { z } from 'zod';
import { explainStatus, UNREACHABLE } from './backendClient';

interface AdminClientOptions {
  readonly backendUrl: string;
  readonly getToken: () => Promise<string>;
  readonly fetchFn?: typeof fetch;
}

const SETTINGS_MESSAGES: Readonly<Record<number, string>> = {
  400: 'The backend did not accept these settings. Check the values, then try again.',
  403: 'Only administrators can see and change these settings.',
  409: 'Someone else changed the settings in the meantime. Reload the page, then make your change again.',
  413: 'These settings are too long. Use groups instead of many separate people.',
};
const SAVE_MESSAGES = { ...SETTINGS_MESSAGES, 503: 'It is not certain that the settings were saved. Reload the page to check.' };

export interface AdminClient {
  getStatus(): Promise<StatusResponse>;
  getUsage(): Promise<UsageResponse>;
  getOrganizationSettings(): Promise<OrganizationSettingsReply>;
  saveOrganizationSettings(settings: OrganizationSettings, version: string | null): Promise<OrganizationSettingsReply>;
  getProjectSettings(projectId: string): Promise<ProjectSettingsReply>;
  saveProjectSettings(projectId: string, settings: ProjectSettings, version: string | null): Promise<ProjectSettingsReply>;
  getReviewSettings(projectId: string): Promise<ReviewSettingsReply>;
  saveReviewSettings(projectId: string, settings: ReviewSettings, version: string | null): Promise<ReviewSettingsReply>;
  /** A first version of the product profile, written by the model. */
  draftProfile(projectId: string): Promise<string>;
}

export function createAdminClient({ backendUrl, getToken, fetchFn = fetch }: AdminClientOptions): AdminClient {
  const call = async <T>(path: string, schema: z.ZodType<T>, messages: Readonly<Record<number, string>> = {}, body?: unknown, method: 'PUT' | 'POST' = 'PUT'): Promise<T> => {
    const headers = { authorization: `Bearer ${await getToken()}`, ...(body ? { 'content-type': 'application/json' } : {}) };
    const init = body ? { method, headers, body: JSON.stringify(body) } : { headers };
    const response = await fetchFn(new URL(path, backendUrl), init).catch((error: unknown) => {
      throw new Error(UNREACHABLE, { cause: error });
    });
    if (!response.ok) throw new Error(messages[response.status] ?? explainStatus(response.status));
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new Error('The assistant sent an unexpected reply. Is the backend up to date?');
    return parsed.data;
  };
  const projectPath = (projectId: string) => `/api/settings?${new URLSearchParams({ project: projectId })}`;
  const reviewsPath = (projectId: string) => `${projectPath(projectId)}&part=reviews`;
  return {
    getStatus: () => call('/api/status', statusResponseSchema),
    getUsage: () => call('/api/usage', usageResponseSchema),
    getOrganizationSettings: () => call('/api/settings', organizationSettingsReplySchema, SETTINGS_MESSAGES),
    saveOrganizationSettings: (settings, version) => call('/api/settings', organizationSettingsReplySchema, SAVE_MESSAGES, { settings, version }),
    getProjectSettings: (projectId) => call(projectPath(projectId), projectSettingsReplySchema, SETTINGS_MESSAGES),
    saveProjectSettings: (projectId, settings, version) => call(projectPath(projectId), projectSettingsReplySchema, SAVE_MESSAGES, { settings, version }),
    getReviewSettings: (projectId) => call(reviewsPath(projectId), reviewSettingsReplySchema, SETTINGS_MESSAGES),
    saveReviewSettings: (projectId, settings, version) => call(reviewsPath(projectId), reviewSettingsReplySchema, SAVE_MESSAGES, { settings, version }),
    draftProfile: async (projectId) => (await call('/api/profile/draft', z.object({ markdown: z.string() }), {}, { projectId }, 'POST')).markdown,
  };
}
