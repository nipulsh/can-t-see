import { describe, expect, it } from 'vitest';
import { BETAS, buildRequestParams, MAX_TOKENS, MODEL } from '../../../src/main/claude/request';
import { SYSTEM_PROMPT } from '../../../src/main/claude/prompt';
import type { Anthropic } from '@anthropic-ai/sdk';

type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;

const userContent = [{ type: 'text' as const, text: 'hello' }];

describe('buildRequestParams', () => {
  it('targets Claude Opus 5.5 with streaming-sized max_tokens', () => {
    const params = buildRequestParams({ history: [], userContent, effort: 'low' });
    expect(MODEL).toBe('claude-opus-5-5');
    expect(params.model).toBe(MODEL);
    expect(params.max_tokens).toBe(MAX_TOKENS);
    expect(MAX_TOKENS).toBe(64000);
  });

  it('uses the frozen system prompt, adaptive thinking and the chosen effort', () => {
    const params = buildRequestParams({ history: [], userContent, effort: 'medium' });
    expect(params.system).toBe(SYSTEM_PROMPT);
    expect(params.output_config).toEqual({ effort: 'medium' });
    expect(params.thinking).toEqual({
      type: 'adaptive',
      block_binding: { prefix_mismatch_behavior: 'drop_block' },
    });
  });

  it('opts into server-side refusal fallbacks and thinking-binding controls', () => {
    const params = buildRequestParams({ history: [], userContent, effort: 'low' });
    expect(params.fallbacks).toBe('default');
    expect(BETAS).toEqual(['server-side-fallback-2026-07-01', 'thinking-binding-controls-2026-08-01']);
    expect(params.betas).toEqual(BETAS);
  });

  it('turns on automatic prompt caching', () => {
    const params = buildRequestParams({ history: [], userContent, effort: 'low' });
    expect(params.cache_control).toEqual({ type: 'ephemeral' });
  });

  it('appends the new user turn after the history without mutating the history', () => {
    const history: MessageParam[] = [
      { role: 'user', content: [{ type: 'text', text: 'first' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'answer' }] },
    ];
    const snapshot = structuredClone(history);
    const params = buildRequestParams({ history, userContent, effort: 'low' });
    expect(params.messages).toEqual([...snapshot, { role: 'user', content: userContent }]);
    expect(history).toEqual(snapshot);
  });

  it('never sends sampling parameters or forced tool choice (both 400 on this model)', () => {
    const params = buildRequestParams({ history: [], userContent, effort: 'high' }) as unknown as Record<string, unknown>;
    for (const key of ['temperature', 'top_p', 'top_k', 'tool_choice', 'tools']) {
      expect(params).not.toHaveProperty(key);
    }
  });
});
