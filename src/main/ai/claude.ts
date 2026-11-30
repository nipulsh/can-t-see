import Anthropic from '@anthropic-ai/sdk';
import { hasAnswerContent, toHistoryContent } from '../claude/history';
import { buildRequestParams, type StreamParams } from '../claude/request';
import type { ModelProvider, ModelRequest, ModelResult } from './provider';

type StreamEvent = Anthropic.Beta.Messages.BetaRawMessageStreamEvent;
type Message = Anthropic.Beta.Messages.BetaMessage;
type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;

/** The slice of the Anthropic client we use. The real `Anthropic` instance satisfies it. */
export interface ClaudeClient {
  beta: {
    messages: {
      stream(
        params: StreamParams,
        options?: { signal?: AbortSignal | null },
      ): AsyncIterable<StreamEvent> & { finalMessage(): Promise<Message> };
    };
  };
}

/** Claude (Anthropic Messages API): streaming, adaptive thinking, refusal fallbacks, prompt caching. */
export class ClaudeProvider implements ModelProvider {
  readonly id = 'claude' as const;
  // Requests cap at 32 MB; leave room for the new turn (up to ~5 MB of screenshot).
  readonly maxHistoryBytes = 16_000_000;

  constructor(
    private readonly createClient: () => ClaudeClient,
    private readonly log?: (message: string, detail?: unknown) => void,
  ) {}

  async run(req: ModelRequest): Promise<ModelResult> {
    const params = buildRequestParams({
      history: req.history as MessageParam[],
      userContent: req.user,
      effort: req.effort,
      system: req.system,
    });
    const stream = this.createClient().beta.messages.stream(params, { signal: req.signal });
    for await (const event of stream) {
      if (req.signal.aborted) throw new Anthropic.APIUserAbortError();
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') req.onText(event.delta.text);
    }
    const final = await stream.finalMessage();

    const dropped = final.input_transformations?.filter((t) => t.type === 'thinking_dropped') ?? [];
    if (dropped.length > 0) this.log?.('API dropped thinking blocks', dropped);

    const usage = {
      inputTokens: final.usage.input_tokens,
      outputTokens: final.usage.output_tokens,
      cacheReadTokens: final.usage.cache_read_input_tokens ?? 0,
    };
    if (final.stop_reason === 'refusal') {
      return {
        outcome: 'refused',
        text: '',
        stopReason: 'refusal',
        refusalCategory: final.stop_details?.category ?? null,
        model: final.model,
        usage,
        turn: null,
      };
    }
    const text = final.content
      .filter((b): b is Extract<Message['content'][number], { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('');
    return {
      outcome: 'done',
      text,
      stopReason: final.stop_reason,
      model: final.model,
      usage,
      turn: hasAnswerContent(final.content)
        ? [
            { role: 'user', content: req.user },
            { role: 'assistant', content: toHistoryContent(final.content) },
          ]
        : null,
    };
  }
}
