import * as SDK from 'azure-devops-extension-sdk';
import { createAdminClient } from './adminClient';
import { createDirectoryClient } from './directoryClient';
import { showSettingsPage } from './settingsPage';
import { startPage } from './startPage';

declare const BACKEND_URL: string; // filled in by build.mjs

startPage(async (root) => {
  const getToken = () => SDK.getAccessToken();
  const directory = createDirectoryClient({ organization: SDK.getHost().name, getToken });
  void showSettingsPage(root, BACKEND_URL, createAdminClient({ backendUrl: BACKEND_URL, getToken }), directory);
});
