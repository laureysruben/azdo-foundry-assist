import OpenAI from 'openai';
import type { StreamEvent, Usage } from '@assist/shared';

const MAX_OUTPUT_TOKENS = 4_000;

export interface Prompt {
  readonly instructions: string;
  readonly input: string;
}
type ModelEvent = Exclude<StreamEvent, { type: 'error' }>;
export type StreamText = (prompt: Prompt, signal: AbortSignal) => AsyncIterable<ModelEvent>;

interface StreamerOptions {
  readonly client: OpenAI;
  readonly deployment: string;
}

/** Streams from the Responses API, or from Chat Completions for models without Responses support. */
export function createTextStreamer({ client, deployment }: StreamerOptions): StreamText {
  return async function* streamText(prompt, signal) {
    const responses = await openResponsesStream(client, deployment, prompt, signal);
    if (responses) yield* readResponses(responses);
    else yield* streamChat(client, deployment, prompt, signal);
  };
}

async function openResponsesStream(client: OpenAI, model: string, prompt: Prompt, signal: AbortSignal) {
  try {
    return await client.responses.create(
      // store: false stops Foundry from keeping work item text for later retrieval.
      { model, instructions: prompt.instructions, input: prompt.input, stream: true, store: false, max_output_tokens: MAX_OUTPUT_TOKENS },
      { signal },
    );
  } catch (error) {
    const unsupported = error instanceof OpenAI.APIError && error.status === 400 && /model not supported/i.test(error.message);
    if (unsupported) return null;
    throw error;
  }
}

async function* readResponses(stream: AsyncIterable<OpenAI.Responses.ResponseStreamEvent>): AsyncGenerator<ModelEvent> {
  for await (const event of stream) {
    switch (event.type) {
      case 'response.output_text.delta':
        yield { type: 'delta', text: event.delta };
        break;
      case 'response.completed':
      case 'response.incomplete': {
        const usage = event.response.usage;
        yield {
          type: 'done',
          usage: usage ? { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens } : null,
          truncated: event.type === 'response.incomplete',
        };
        return;
      }
      case 'response.failed':
      case 'error':
        throw new Error('The model reported a failure');
    }
  }
  throw new Error('The model stream ended early');
}

async function* streamChat(client: OpenAI, model: string, prompt: Prompt, signal: AbortSignal): AsyncGenerator<ModelEvent> {
  const stream = await client.chat.completions.create(
    {
      model,
      messages: [{ role: 'system', content: prompt.instructions }, { role: 'user', content: prompt.input }],
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: MAX_OUTPUT_TOKENS,
    },
    { signal },
  );
  let usage: Usage | null = null;
  let finishReason: string | null = null;
  for await (const chunk of stream) {
    const choice = chunk.choices[0];
    if (choice?.delta.content) yield { type: 'delta', text: choice.delta.content };
    finishReason = choice?.finish_reason ?? finishReason;
    if (chunk.usage) usage = { inputTokens: chunk.usage.prompt_tokens, outputTokens: chunk.usage.completion_tokens };
  }
  if (!finishReason) throw new Error('The model stream ended early');
  yield { type: 'done', usage, truncated: finishReason === 'length' };
}
