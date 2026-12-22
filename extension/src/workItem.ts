import type { IWorkItemFormService } from 'azure-devops-extension-api/WorkItemTracking';
import type { SummarizeRequest } from '@assist/shared';
import { htmlToText } from './htmlToText';

const TITLE = 'System.Title';
const DESCRIPTION = 'System.Description';
const REPRO_STEPS = 'Microsoft.VSTS.TCM.ReproSteps';

export type WorkItemForm = Pick<IWorkItemFormService, 'getFields' | 'getFieldValues'>;

/** Reads the open work item, including unsaved edits. */
export async function readWorkItem(form: WorkItemForm): Promise<SummarizeRequest> {
  // Not every work item type has every field, so only ask for the ones that exist.
  const available = new Set((await form.getFields()).map((field) => field.referenceName));
  const wanted = [TITLE, DESCRIPTION, REPRO_STEPS].filter((name) => available.has(name));
  const values = await form.getFieldValues(wanted, { returnOriginalValue: false });

  const description = htmlToText(String(values[DESCRIPTION] ?? ''));
  const reproSteps = htmlToText(String(values[REPRO_STEPS] ?? ''));
  return {
    title: String(values[TITLE] ?? ''),
    description: [description, reproSteps && `Repro steps:\n${reproSteps}`].filter(Boolean).join('\n\n'),
  };
}
