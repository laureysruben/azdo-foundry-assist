import type { IWorkItemFormService } from 'azure-devops-extension-api/WorkItemTracking';
import * as SDK from 'azure-devops-extension-sdk';
import { createAzdoClient } from './azdoClient';
import { requestAssist, sendFeedback } from './backendClient';
import { createPanel } from './panel';
import { startPage } from './startPage';
import { addCriteria, changeFields, readWorkItem } from './workItem';

declare const BACKEND_URL: string; // filled in by build.mjs

const WORK_ITEM_FORM_SERVICE = 'ms.vss-work-web.work-item-form';
const getForm = () => SDK.getService<IWorkItemFormService>(WORK_ITEM_FORM_SERVICE);

startPage(async (root) => {
  const azdo = createAzdoClient({ organization: SDK.getHost().name, getToken: () => SDK.getAccessToken() });
  const panel = createPanel(root, {
    readItem: async () => readWorkItem(await getForm()),
    ask: async (feature, item, signal) =>
      requestAssist({ backendUrl: BACKEND_URL, token: await SDK.getAccessToken(), feature, workItem: item.text, signal }),
    actions: {
      ...azdo,
      track: (feedback) => {
        void SDK.getAccessToken().then((token) => sendFeedback(BACKEND_URL, token, feedback)).catch(() => undefined); // only counting
      },
      changeFields: async (item, changes) => changeFields(await getForm(), item, changes),
      addCriteria: async (item, criteria) => addCriteria(await getForm(), item, criteria),
    },
  });
  new ResizeObserver(() => SDK.resize()).observe(root); // the form does not grow by itself
  SDK.register(SDK.getContributionId(), () => ({ onLoaded: panel.reset, onUnloaded: panel.reset }));
});
