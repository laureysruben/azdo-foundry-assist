import * as SDK from 'azure-devops-extension-sdk';

/** Connects a page to Azure DevOps, builds it, and reports whether that worked. */
export function startPage(build: (root: HTMLElement) => Promise<void>): void {
  const start = async () => {
    await SDK.init({ loaded: false });
    await SDK.ready();
    const root = document.getElementById('root');
    if (!root) throw new Error('The page has no root element');
    await build(root);
    await SDK.notifyLoadSucceeded();
  };
  start().catch((error: unknown) => {
    SDK.notifyLoadFailed(error instanceof Error ? error : String(error));
  });
}
