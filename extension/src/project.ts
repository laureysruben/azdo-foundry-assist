import * as SDK from 'azure-devops-extension-sdk';
import { createAdminClient } from './adminClient';
import { createAzdoApi } from './azdoApi';
import { el } from './dom';
import { showProjectSettings } from './projectSettings';
import { createReviewSetup } from './reviewSetup';
import { showReviewSetup } from './reviewSetupPage';
import { startPage } from './startPage';

declare const BACKEND_URL: string; // filled in by build.mjs

startPage(async (root) => {
  const { project } = SDK.getWebContext();
  const getToken = () => SDK.getAccessToken();
  const client = createAdminClient({ backendUrl: BACKEND_URL, getToken });
  const organization = SDK.getHost().name;
  const [general, reviews] = [el('div'), el('div')];
  root.replaceChildren(general, reviews);
  void showProjectSettings(general, client, project.id);
  void showReviewSetup(reviews, { client, projectId: project.id, setup: createReviewSetup(createAzdoApi({ organization, getToken }), organization, project) });
});
