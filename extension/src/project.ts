import * as SDK from 'azure-devops-extension-sdk';
import { createAdminClient } from './adminClient';
import { showProjectSettings } from './projectSettings';
import { startPage } from './startPage';

declare const BACKEND_URL: string; // filled in by build.mjs

startPage(async (root) => {
  const project = SDK.getWebContext().project;
  void showProjectSettings(root, createAdminClient({ backendUrl: BACKEND_URL, getToken: () => SDK.getAccessToken() }), project.id);
});
