import type { OrganizationSettings } from '@assist/shared';
import { z } from 'zod';
import type { CallAzdo } from './azdoApi';
import { messageOf } from './dom';

const API_VERSION = '7.1-preview.1';
const CALLS_AT_ONCE = 10;
/** The switches in vss-extension.json. Azure DevOps leaves out the work item group, and the tab and menu item of pull requests, unless both are on. */
const ORGANIZATION_SWITCH = 'available-in-project';
const PROJECT_SWITCH = 'used-in-project';

export interface Visibility {
  /** Shows the assistant only in the projects that the organization turned on. */
  followOrganization(projects: OrganizationSettings['projects'], projectIds: readonly string[]): Promise<void>;
  followProject(projectId: string, enabled: boolean): Promise<void>;
}

/** Only hides or shows: the backend decides what is allowed. The extension ID includes the publisher. */
export function createVisibility(call: CallAzdo, extensionId: string): Visibility {
  const turn = async (name: string, enabled: boolean, projectId?: string): Promise<void> => {
    const featureId = `${extensionId}.${name}`;
    const place = projectId === undefined ? 'host' : `host/project/${encodeURIComponent(projectId)}`;
    await call(`_apis/FeatureManagement/FeatureStates/${place}/${featureId}`, z.unknown(), {
      method: 'PATCH',
      query: { 'api-version': API_VERSION },
      body: { featureId, scope: { settingScope: projectId === undefined ? '' : 'project', userScoped: false }, state: enabled ? 'enabled' : 'disabled' },
    });
  };

  return {
    async followOrganization({ enabledByDefault, exceptions }, projectIds) {
      // Projects without an exception get a state too, because an earlier one could still be there.
      const ids = [...new Set([...projectIds, ...Object.keys(exceptions)])];
      const targets = [{ enabled: enabledByDefault, id: undefined }, ...ids.map((id) => ({ enabled: exceptions[id] ?? enabledByDefault, id }))];
      const failures: unknown[] = [];
      for (let start = 0; start < targets.length; start += CALLS_AT_ONCE) {
        const results = await Promise.allSettled(targets.slice(start, start + CALLS_AT_ONCE).map(({ enabled, id }) => turn(ORGANIZATION_SWITCH, enabled, id)));
        failures.push(...results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : [])));
      }
      if (failures.length > 0) throw new Error(`${failures.length} of ${targets.length} changes failed. ${messageOf(failures[0])}`);
    },
    followProject: (projectId, enabled) => turn(PROJECT_SWITCH, enabled, projectId),
  };
}
