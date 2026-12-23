import { FEATURES, MAX_INSTRUCTIONS_LENGTH, type ProjectSettings } from '@assist/shared';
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
      const reply = await client.saveProjectSettings(projectId, settings, version);
      // A backend from before these rules leaves them out without saying so.
      if (reply.settings.reviewInstructions !== settings.reviewInstructions) throw new Error('The other settings were saved, but not the review rules, because the backend is too old. Copy the rules, deploy the newest backend, reload this page and save again.');
      return reply;
    },
    afterSave: ({ enabled }) => visibility.followProject(projectId, enabled),
    build: async ({ settings, available }) => {
      const profile = await buildProfileForm(settings, profileOptions);
      const enabled = el('input', { type: 'checkbox', checked: settings.enabled });
      const rules = el('textarea', { rows: 8, value: settings.reviewInstructions, maxLength: MAX_INSTRUCTIONS_LENGTH, ariaLabel: 'Review rules for all repositories', placeholder: 'Money is always in cents.' });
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
          el('h2', {}, 'Review rules for all repositories'),
          el('p', {}, 'Reviews in every repository of this project follow these. Put rules for one repository, such as one with only SQL, under "instructions" in the file .foundry-review.json there. Those win where they contradict these. Do not write secrets here.'),
          rules,
        ],
        read: () => ({ ...profile.read(), enabled: enabled.checked, disabledFeatures: features.filter(({ box }) => !box.checked).map(({ feature }) => feature), reviewInstructions: rules.value.trim() }),
      };
    },
  });
}
