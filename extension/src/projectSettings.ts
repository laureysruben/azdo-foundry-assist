import { FEATURES, type ProjectSettings } from '@assist/shared';
import type { AdminClient } from './adminClient';
import { el } from './dom';
import { FEATURE_NAMES } from './featureNames';
import { buildProfileForm, type ProfileOptions } from './profileForm';
import { showSettingsSection } from './settingsSection';
import type { Visibility } from './visibility';

export async function showProjectSettings(root: HTMLElement, client: Pick<AdminClient, 'getProjectSettings' | 'saveProjectSettings'>, projectId: string, profileOptions: ProfileOptions, visibility: Pick<Visibility, 'followProject'>): Promise<void> {
  const section = el('div');
  root.replaceChildren(el('h1', {}, 'Foundry Assist'), el('p', {}, 'Turn the assistant off for this project, or only some features. An organization administrator decides what is available and who can use it.'), section);
  await showSettingsSection(section, {
    load: () => client.getProjectSettings(projectId),
    save: async (settings: ProjectSettings, version) => {
      if (settings.profile) await profileOptions.check(settings.profile);
      return client.saveProjectSettings(projectId, settings, version);
    },
    afterSave: ({ enabled }) => visibility.followProject(projectId, enabled),
    build: async ({ settings, available }) => {
      const profile = await buildProfileForm(settings, profileOptions);
      const enabled = el('input', { type: 'checkbox', checked: settings.enabled });
      const features = FEATURES.map((feature) => ({
        feature,
        box: el('input', { type: 'checkbox', checked: !settings.disabledFeatures.includes(feature) }),
        note: available.includes(feature) ? '' : ' (turned off by the organization)',
      }));
      return {
        elements: [
          ...(available.length === 0 ? [el('p', { className: 'warning' }, 'The organization has turned the assistant off for this project.')] : []),
          el('label', { className: 'field' }, enabled, ' Use the assistant in this project'),
          el('h2', {}, 'Features'),
          ...features.map(({ feature, box, note }) => el('label', { className: 'field' }, box, ` ${FEATURE_NAMES[feature]}${note}`)),
          ...profile.elements,
        ],
        read: () => ({ ...profile.read(), enabled: enabled.checked, disabledFeatures: features.filter(({ box }) => !box.checked).map(({ feature }) => feature) }),
      };
    },
  });
}
