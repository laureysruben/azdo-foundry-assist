import type { IWorkItemFormService } from 'azure-devops-extension-api/WorkItemTracking';
import * as SDK from 'azure-devops-extension-sdk';
import type { StreamEvent } from '@assist/shared';
import { requestSummary } from './backendClient';
import { htmlToText } from './htmlToText';
import { createPanel } from './panel';

declare const BACKEND_URL: string; // filled in by build.mjs

const WORK_ITEM_FORM_SERVICE = 'ms.vss-work-web.work-item-form';
const TITLE = 'System.Title';
const DESCRIPTION = 'System.Description';

async function* summarizeOpenWorkItem(signal: AbortSignal): AsyncGenerator<StreamEvent> {
  const form = await SDK.getService<IWorkItemFormService>(WORK_ITEM_FORM_SERVICE);
  const [fields, token] = await Promise.all([
    form.getFieldValues([TITLE, DESCRIPTION], { returnOriginalValue: false }), // includes unsaved edits
    SDK.getAccessToken(),
  ]);
  const workItem = {
    title: String(fields[TITLE] ?? ''),
    description: htmlToText(String(fields[DESCRIPTION] ?? '')),
  };
  yield* requestSummary({ backendUrl: BACKEND_URL, token, workItem, signal });
}

async function start(): Promise<void> {
  await SDK.init({ loaded: false });
  await SDK.ready();
  const root = document.getElementById('root');
  if (!root) throw new Error('The page has no root element');
  const panel = createPanel(root, summarizeOpenWorkItem);
  SDK.register(SDK.getContributionId(), () => ({ onLoaded: panel.reset, onUnloaded: panel.reset }));
  await SDK.notifyLoadSucceeded();
}

start().catch((error: unknown) => {
  SDK.notifyLoadFailed(error instanceof Error ? error : String(error));
});
