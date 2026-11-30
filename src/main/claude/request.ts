import type { Anthropic } from '@anthropic-ai/sdk';
import type { BetaMessageStreamParams } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { Effort } from '../../shared/types';
import { SUMMARY_SYSTEM_PROMPT, SYSTEM_PROMPT } from './prompt';

type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type ContentBlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;
export type StreamParams = BetaMessageStreamParams;

export const MODEL = 'claude-opus-5-5';

// Thinking counts toward max_tokens; streaming means no HTTP timeout concern.
export const MAX_TOKENS = 64000;

export const BETAS = ['server-side-fallback-2026-07-01', 'thinking-binding-controls-2026-08-01'] as const;

export function buildRequestParams(input: {
  history: readonly MessageParam[];
  userContent: ContentBlockParam[];
  effort: Effort;
  system?: string;
}): StreamParams {
  return {
    model: MODEL,
    max_tokens: MAX_TOKENS,
    betas: [...BETAS],
    system: input.system ?? SYSTEM_PROMPT,
    messages: [...input.history, { role: 'user', content: input.userContent }],
    // Thinking is always on for this model; effort is the speed/quality dial.
    // drop_block: if a stored thinking block ever fails the history check, degrade
    // (answer without that reasoning) instead of failing the request.
    thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
    output_config: { effort: input.effort },
    // If a safety classifier declines, the API re-runs the request on the model
    // Anthropic recommends for that category, inside the same call.
    fallbacks: 'default',
    // Caches the system prompt and earlier turns (screenshots included) between asks.
    cache_control: { type: 'ephemeral' },
  };
}

/** A one-off request: no chat history, its own system prompt. */
export function buildSummaryParams(input: { userContent: ContentBlockParam[]; effort: Effort }): StreamParams {
  return buildRequestParams({ history: [], userContent: input.userContent, effort: input.effort, system: SUMMARY_SYSTEM_PROMPT });
}
