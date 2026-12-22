import type { Usage } from '@assist/shared';
import OpenAI from 'openai';

const MAX_OUTPUT_TOKENS = 8_000;

export interface Prompt {
  readonly instructions: string;
  readonly input: string;
  /** JSON schema the answer must follow. Plain text when left out. */
  readonly format?: { readonly name: string; readonly schema: Record<string, unknown> };
}
export interface ModelReply {
  readonly text: string;
  readonly truncated: boolean;
  readonly usage: Usage | null;
}
export type AskModel = (prompt: Prompt, signal: AbortSignal) => Promise<ModelReply>;

interface ModelOptions {
  readonly client: OpenAI;
  readonly deployment: string;
}

/** Uses the Responses API, or Chat Completions for models without Responses support. */
export function createModel({ client, deployment }: ModelOptions): AskModel {
  return async (prompt, signal) =>
    (await askResponses(client, deployment, prompt, signal)) ?? (await askChat(client, deployment, prompt, signal));
}

async function askResponses(client: OpenAI, model: string, { instructions, input, format }: Prompt, signal: AbortSignal): Promise<ModelReply | null> {
  try {
    const response = await client.responses.create(
      {
        model,
        instructions,
        input,
        store: false, // stops Foundry from keeping work item text for later retrieval
        max_output_tokens: MAX_OUTPUT_TOKENS,
        ...(format ? { text: { format: { type: 'json_schema' as const, strict: true, ...format } } } : {}),
      },
      { signal },
    );
    if (response.status === 'failed') throw new Error('The model reported a failure');
    const { usage } = response;
    return {
      text: response.output_text,
      truncated: response.status === 'incomplete',
      usage: usage ? { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens } : null,
    };
  } catch (error) {
    const unsupported = error instanceof OpenAI.APIError && error.status === 400 && /model not supported/i.test(error.message);
    if (unsupported) return null;
    throw error;
  }
}

async function askChat(client: OpenAI, model: string, { instructions, input, format }: Prompt, signal: AbortSignal): Promise<ModelReply> {
  const completion = await client.chat.completions.create(
    {
      model,
      messages: [{ role: 'system', content: instructions }, { role: 'user', content: input }],
      max_tokens: MAX_OUTPUT_TOKENS,
      ...(format ? { response_format: { type: 'json_schema' as const, json_schema: { strict: true, ...format } } } : {}),
    },
    { signal },
  );
  const choice = completion.choices[0];
  const { usage } = completion;
  return {
    text: choice?.message.content ?? '',
    truncated: choice?.finish_reason === 'length',
    usage: usage ? { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens } : null,
  };
}
