import { assistRequestSchema, projectScopeSchema, RESULT_SCHEMAS } from '@assist/shared';
import { createModelHandler, type ModelDependencies } from './modelHandler';
import { buildPrompt } from './prompt';

// Room for the longest allowed text, including characters that JSON writes as several.
const MAX_BODY_LENGTH = 150_000;

export const createAssistHandler = (dependencies: ModelDependencies) =>
  createModelHandler(
    {
      maxBodyLength: MAX_BODY_LENGTH,
      tooLong: 'The work item is too long.',
      invalid: 'The work item needs a project and a title, and must be within the length limit.',
      prepare: (body) => {
        const request = assistRequestSchema.extend(projectScopeSchema.shape).safeParse(body).data;
        if (!request) return null;
        const { feature, projectId, workItem } = request;
        return { feature, projectId, prompt: buildPrompt(feature, workItem), resultSchema: RESULT_SCHEMAS[feature] };
      },
    },
    dependencies,
  );
