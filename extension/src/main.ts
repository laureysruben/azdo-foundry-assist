import type { IWorkItemFormService } from 'azure-devops-extension-api/WorkItemTracking';
import * as SDK from 'azure-devops-extension-sdk';
import type { StreamEvent } from '@assist/shared';
import { requestSummary } from './backendClient';
import { createPanel } from './panel';
import { startPage } from './startPage';
import { readWorkItem } from './workItem';

declare const BACKEND_URL: string; // filled in by build.mjs

const WORK_ITEM_FORM_SERVICE = 'ms.vss-work-web.work-item-form';

async function* summarizeOpenWorkItem(signal: AbortSignal): AsyncGenerator<StreamEvent> {
  const form = await SDK.getService<IWorkItemFormService>(WORK_ITEM_FORM_SERVICE);
  const [workItem, token] = await Promise.all([readWorkItem(form), SDK.getAccessToken()]);
  yield* requestSummary({ backendUrl: BACKEND_URL, token, workItem, signal });
}

startPage(async (root) => {
  const panel = createPanel(root, summarizeOpenWorkItem);
  SDK.register(SDK.getContributionId(), () => ({ onLoaded: panel.reset, onUnloaded: panel.reset }));
});
