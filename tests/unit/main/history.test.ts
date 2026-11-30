import { describe, expect, it } from 'vitest';
import { Conversation, toHistoryContent } from '../../../src/main/claude/history';
import type { Anthropic } from '@anthropic-ai/sdk';

type Block = Anthropic.Beta.Messages.BetaContentBlock;

const thinking = (sig: string) => ({ type: 'thinking', thinking: '', signature: sig }) as unknown as Block;
const redacted = (data: string) => ({ type: 'redacted_thinking', data }) as unknown as Block;
const text = (t: string) => ({ type: 'text', text: t, citations: null }) as unknown as Block;
const toolUse = (id: string) => ({ type: 'tool_use', id, name: 'x', input: {} }) as unknown as Block;
const fallback = (from: string, to: string) =>
  ({ type: 'fallback', from: { model: from }, to: { model: to }, trigger: { type: 'refusal' } }) as unknown as Block;

describe('toHistoryContent', () => {
  it('returns the blocks unchanged when no fallback happened', () => {
    const blocks = [thinking('a'), text('hello')];
    const result = toHistoryContent(blocks);
    expect(result).toEqual(blocks);
    expect(result).not.toBe(blocks);
  });

  it('drops thinking, redacted thinking and tool_use blocks before the last fallback block', () => {
    const blocks = [
      thinking('a'),
      redacted('r'),
      text('partial'),
      toolUse('t1'),
      fallback('claude-opus-5-5', 'claude-opus-5'),
      thinking('b'),
      text('rest'),
    ];
    expect(toHistoryContent(blocks)).toEqual([
      text('partial'),
      fallback('claude-opus-5-5', 'claude-opus-5'),
      thinking('b'),
      text('rest'),
    ]);
  });

  it('uses the last fallback block as the boundary when there are several', () => {
    const blocks = [
      thinking('a'),
      fallback('claude-opus-5-5', 'claude-opus-5'),
      thinking('b'),
      text('mid'),
      fallback('claude-opus-5', 'claude-opus-4-8'),
      thinking('c'),
      text('end'),
    ];
    expect(toHistoryContent(blocks)).toEqual([
      fallback('claude-opus-5-5', 'claude-opus-5'),
      text('mid'),
      fallback('claude-opus-5', 'claude-opus-4-8'),
      thinking('c'),
      text('end'),
    ]);
  });
});

describe('Conversation (provider-neutral, append-only)', () => {
  const userMsg = (t: string) => ({ role: 'user', content: [{ type: 'text', text: t }] });
  const answerMsg = (t: string) => ({ role: 'assistant', content: [thinking('sig-1'), text(t)] });

  it('starts empty', () => {
    const c = new Conversation();
    expect(c.messages).toEqual([]);
    expect(c.turnCount).toBe(0);
    expect(c.isFull).toBe(false);
  });

  it("appends a turn's messages verbatim, in order", () => {
    const c = new Conversation();
    c.commit([userMsg('q'), answerMsg('a')]);
    expect(c.messages).toEqual([userMsg('q'), answerMsg('a')]);
    expect(c.turnCount).toBe(1);
  });

  it("stores any provider's message shape (e.g. Gemini contents)", () => {
    const c = new Conversation();
    const gemini = [
      { role: 'user', parts: [{ text: 'q' }] },
      { role: 'model', parts: [{ text: 'a', thoughtSignature: 'sig' }] },
    ];
    c.commit(gemini);
    expect(c.messages).toEqual(gemini);
  });

  it('only ever appends: earlier turns stay byte-identical after more commits', () => {
    const c = new Conversation();
    c.commit([userMsg('q1'), answerMsg('a1')]);
    const before = JSON.stringify(c.messages);
    c.commit([userMsg('q2'), answerMsg('a2')]);
    expect(JSON.stringify(c.messages.slice(0, 2))).toBe(before);
  });

  it('hands out copies, and keeps its own copy of what it was given', () => {
    const c = new Conversation();
    const turn = [userMsg('q'), answerMsg('a')];
    c.commit(turn);
    (turn[0]!.content as unknown[]).push({ type: 'text', text: 'changed later' });
    const copy = c.messages as Array<{ content: unknown[] }>;
    copy.pop();
    copy[0]!.content.push({ type: 'text', text: 'injected' });
    expect(c.messages).toEqual([userMsg('q'), answerMsg('a')]);
  });

  it('refuses an empty turn', () => {
    const c = new Conversation();
    expect(() => c.commit([])).toThrow();
    expect(c.messages).toEqual([]);
  });

  it('tracks roughly how many bytes the history will add to a request', () => {
    const c = new Conversation();
    expect(c.approxBytes).toBe(0);
    c.commit([userMsg('x'.repeat(1000)), answerMsg('a')]);
    expect(c.approxBytes).toBeGreaterThan(1000);
    expect(c.approxBytes).toBeLessThan(1300);
    c.reset();
    expect(c.approxBytes).toBe(0);
  });

  it('is full after maxTurns commits and empties on reset', () => {
    const c = new Conversation(2);
    c.commit([userMsg('1'), answerMsg('1')]);
    expect(c.isFull).toBe(false);
    c.commit([userMsg('2'), answerMsg('2')]);
    expect(c.isFull).toBe(true);
    c.reset();
    expect(c.messages).toEqual([]);
    expect(c.isFull).toBe(false);
  });
});
