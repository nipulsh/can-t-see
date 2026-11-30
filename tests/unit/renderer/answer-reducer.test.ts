import { describe, expect, it } from 'vitest';
import { answerReducer, initialAnswerState, type AnswerState } from '../../../src/renderer/state/answer-reducer';
import type { AppEvent } from '../../../src/shared/types';

const run = (events: AppEvent[], from: AnswerState = initialAnswerState) => events.reduce(answerReducer, from);
const started = (requestId: number, question = 'q'): AppEvent => ({ type: 'answer-started', requestId, question, withScreenshot: true });
const delta = (requestId: number, text: string): AppEvent => ({ type: 'answer-delta', requestId, text });
const done = (requestId: number, stopReason: string | null = 'end_turn'): AppEvent => ({
  type: 'answer-done',
  requestId,
  stopReason,
  model: 'claude-opus-5-5',
  usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
});

describe('answerReducer', () => {
  it('starts idle', () => {
    expect(initialAnswerState).toMatchObject({ status: 'idle', text: '', requestId: null, turns: 0 });
  });

  it('shows thinking until the first text arrives, then streams', () => {
    const s1 = run([started(1, 'what?')]);
    expect(s1).toMatchObject({ status: 'thinking', question: 'what?', text: '', requestId: 1 });
    const s2 = run([delta(1, 'Hel'), delta(1, 'lo')], s1);
    expect(s2).toMatchObject({ status: 'streaming', text: 'Hello' });
  });

  it('finishes and counts the turn', () => {
    expect(run([started(1), delta(1, 'x'), done(1)])).toMatchObject({ status: 'done', text: 'x', turns: 1, notice: undefined });
  });

  it('keeps finished answers in a list, newest first, so automatic answers pile up', () => {
    const auto = (requestId: number, question: string): AppEvent => ({ type: 'answer-started', requestId, question, withScreenshot: false, auto: true });
    const s = run([auto(1, 'Q1'), delta(1, 'A1'), done(1), auto(2, 'Q2'), delta(2, 'A2'), done(2), auto(3, 'Q3'), delta(3, 'A3')]);
    expect(s).toMatchObject({ requestId: 3, text: 'A3', auto: true });
    expect(s.previous.map((p) => [p.question, p.text])).toEqual([['Q2', 'A2'], ['Q1', 'A1']]);
    expect(s.previous[0]).toMatchObject({ auto: true });
  });

  it('does not list answers that failed, were cancelled or were empty', () => {
    const s = run([
      started(1), delta(1, 'part'), { type: 'answer-cancelled', requestId: 1 },
      started(2), { type: 'answer-error', requestId: 2, message: 'x' },
      started(3),
    ]);
    expect(s.previous).toEqual([]);
  });

  it('keeps only the latest ten earlier answers, and a reset empties the list', () => {
    const events: AppEvent[] = [];
    for (let i = 1; i <= 14; i++) events.push(started(i, `Q${i}`), delta(i, `A${i}`), done(i));
    const s = run([...events, started(15)]);
    expect(s.previous).toHaveLength(10);
    expect(s.previous[0]!.question).toBe('Q14');
    expect(run([{ type: 'conversation-reset', reason: 'user' }], s).previous).toEqual([]);
  });

  it('adds a notice when the answer was cut off', () => {
    expect(run([started(1), delta(1, 'x'), done(1, 'max_tokens')]).notice).toMatch(/cut off/i);
  });

  it('ignores events from an older request', () => {
    const s = run([started(1), delta(1, 'old'), started(2), delta(1, ' stale'), delta(2, 'new'), done(1)]);
    expect(s).toMatchObject({ requestId: 2, text: 'new', status: 'streaming', turns: 0 });
  });

  it('shows errors and keeps any partial text', () => {
    const s = run([started(1), delta(1, 'part'), { type: 'answer-error', requestId: 1, message: 'Rate limited' }]);
    expect(s).toMatchObject({ status: 'error', error: 'Rate limited', text: 'part' });
  });

  it('throws away partial text on a refusal', () => {
    const s = run([started(1), delta(1, 'part'), { type: 'answer-refused', requestId: 1, message: 'Claude declined' }]);
    expect(s).toMatchObject({ status: 'refused', error: 'Claude declined', text: '' });
  });

  it('marks a cancelled answer', () => {
    const s = run([started(1), delta(1, 'part'), { type: 'answer-cancelled', requestId: 1 }]);
    expect(s).toMatchObject({ status: 'cancelled', text: 'part' });
  });

  it('a reset clears everything, and says why when the limit was hit', () => {
    const before = run([started(1), delta(1, 'x'), done(1)]);
    expect(run([{ type: 'conversation-reset', reason: 'user' }], before)).toEqual(initialAnswerState);
    expect(run([{ type: 'conversation-reset', reason: 'limit' }], before).notice).toMatch(/fresh conversation/i);
  });

  it('explains a fresh chat after switching AI provider', () => {
    const before = run([started(1), delta(1, 'x'), done(1)]);
    expect(run([{ type: 'conversation-reset', reason: 'provider' }], before).notice).toMatch(/switched AI provider/i);
  });

  it('ignores events it does not handle', () => {
    expect(run([{ type: 'click-through-changed', enabled: true }])).toBe(initialAnswerState);
  });
});
