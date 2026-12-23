import * as SDK from 'azure-devops-extension-sdk';
import { createAdminClient } from './adminClient';
import { createAzdoApi } from './azdoApi';
import { el } from './dom';
import { checkProfile, findProfilePlaces } from './profileForm';
import { showProjectSettings } from './projectSettings';
import { createReviewSetup } from './reviewSetup';
import { showReviewSetup } from './reviewSetupPage';
import { startPage } from './startPage';
import { createVisibility } from './visibility';

declare const BACKEND_URL: string; // filled in by build.mjs

startPage(async (root) => {
  const { project } = SDK.getWebContext();
  const getToken = () => SDK.getAccessToken();
  const client = createAdminClient({ backendUrl: BACKEND_URL, getToken });
  const organization = SDK.getHost().name;
  const call = createAzdoApi({ organization, getToken });
  const [general, reviews] = [el('div'), el('div')];
  root.replaceChildren(general, reviews);
  void showProjectSettings(general, client, project.id, { getPlaces: () => findProfilePlaces(call, project.id), draft: () => client.draftProfile(project.id), check: (profile) => checkProfile(call, project.id, profile) }, createVisibility(call, SDK.getExtensionContext().id));
  void showReviewSetup(reviews, { client, projectId: project.id, setup: createReviewSetup(call, organization, project) });
});
