import * as SDK from 'azure-devops-extension-sdk';
import { createAdminClient } from './adminClient';
import { showSettingsPage } from './settingsPage';
import { startPage } from './startPage';

declare const BACKEND_URL: string; // filled in by build.mjs

startPage(async (root) => {
  void showSettingsPage(root, BACKEND_URL, createAdminClient({ backendUrl: BACKEND_URL, getToken: () => SDK.getAccessToken() }));
});
