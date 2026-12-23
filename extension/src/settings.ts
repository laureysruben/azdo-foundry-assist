import * as SDK from 'azure-devops-extension-sdk';
import { createAdminClient } from './adminClient';
import { createAzdoApi } from './azdoApi';
import { createDirectoryClient } from './directoryClient';
import { showSettingsPage } from './settingsPage';
import { startPage } from './startPage';
import { createVisibility } from './visibility';

declare const BACKEND_URL: string; // filled in by build.mjs

startPage(async (root) => {
  const getToken = () => SDK.getAccessToken();
  const organization = SDK.getHost().name;
  const directory = createDirectoryClient({ organization, getToken });
  const visibility = createVisibility(createAzdoApi({ organization, getToken }), SDK.getExtensionContext().id);
  void showSettingsPage(root, BACKEND_URL, createAdminClient({ backendUrl: BACKEND_URL, getToken }), directory, visibility);
});
