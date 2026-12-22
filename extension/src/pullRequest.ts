import type { IGlobalMessagesService, IHostNavigationService } from 'azure-devops-extension-api/Common';
import * as SDK from 'azure-devops-extension-sdk';
import { createAzdoApi } from './azdoApi';
import { getAccess } from './backendClient';
import { messageOf } from './dom';
import { readPullRequestPage } from './pullRequestPage';
import { createReviewPipeline } from './reviewPipeline';
import { showReviewTab } from './reviewTab';
import { startPage } from './startPage';

declare const BACKEND_URL: string; // filled in by build.mjs

const NAVIGATION_SERVICE = 'ms.vss-features.host-navigation-service';
const MESSAGES_SERVICE = 'ms.vss-tfs-web.tfs-global-messages-service';
const MENU_ID = 'review-menu';
const TOAST_MS = 8_000;

const getRoute = async () => (await (await SDK.getService<IHostNavigationService>(NAVIGATION_SERVICE)).getPageRoute()).routeValues;

async function openPipeline(...contexts: unknown[]) {
  const organization = SDK.getHost().name;
  const page = await readPullRequestPage([...contexts, SDK.getConfiguration()], getRoute, SDK.getWebContext().project?.id);
  return createReviewPipeline(createAzdoApi({ organization, getToken: () => SDK.getAccessToken() }), organization, page);
}

async function startFromMenu(context: unknown): Promise<void> {
  const messages = await SDK.getService<IGlobalMessagesService>(MESSAGES_SERVICE);
  try {
    const { url } = await (await openPipeline(context)).start();
    messages.addToast({ message: 'The AI review started.', duration: TOAST_MS, callToAction: 'Open', onCallToActionClick: () => window.open(url, '_blank', 'noopener') });
  } catch (error) {
    messages.addToast({ message: messageOf(error), duration: TOAST_MS });
  }
}

// The tab and the menu item share this page.
startPage(async (root) => {
  if (SDK.getContributionId().endsWith(`.${MENU_ID}`)) {
    SDK.register(MENU_ID, () => ({ execute: startFromMenu }));
    return;
  }
  void showReviewTab(root, {
    pipeline: await openPipeline(),
    getFeatures: async (projectId) => getAccess(BACKEND_URL, await SDK.getAccessToken(), projectId),
  });
});
