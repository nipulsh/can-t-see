import { describe, expect, it } from 'vitest';
import { formatLines, TranscriptContext, TranscriptStore } from '../../../src/main/transcription/transcript';

describe('TranscriptStore', () => {
  it('adds lines with increasing ids', () => {
    const s = new TranscriptStore();
    const a = s.add('system', 'Hello', 1000);
    const b = s.add('mic', 'Hi', 2000);
    expect(a).toEqual({ id: 1, source: 'system', text: 'Hello', at: 1000 });
    expect(b.id).toBe(2);
    expect(s.all()).toEqual([a, b]);
    expect(s.after(1)).toEqual([b]);
  });

  it('keeps ids increasing after clear, so old cursors never match new lines', () => {
    const s = new TranscriptStore();
    s.add('mic', 'one', 1);
    s.clear();
    expect(s.all()).toEqual([]);
    expect(s.add('mic', 'two', 2).id).toBe(2);
  });

  it('returns copies', () => {
    const s = new TranscriptStore();
    s.add('mic', 'one', 1);
    s.all().pop();
    expect(s.all()).toHaveLength(1);
  });
});

describe('formatLines', () => {
  const lines = [
    { id: 1, source: 'system' as const, text: 'What is the price?', at: 0 },
    { id: 2, source: 'mic' as const, text: 'Let me check.', at: 0 },
  ];

  it('labels each line with who spoke', () => {
    expect(formatLines(lines)).toBe('[Them] What is the price?\n[You] Let me check.');
  });

  it('keeps the most recent lines when over the limit and says so', () => {
    const text = formatLines(lines, 20);
    expect(text).toBe('[earlier lines omitted]\n[You] Let me check.');
  });

  it('cuts a single huge line from the front rather than dropping everything', () => {
    const huge = [{ id: 1, source: 'mic' as const, text: 'x'.repeat(100), at: 0 }];
    const text = formatLines(huge, 30);
    expect(text.length).toBeLessThanOrEqual(30 + '[earlier lines omitted]\n'.length);
    expect(text.endsWith('xxx')).toBe(true);
  });
});

describe('TranscriptContext', () => {
  function setup(now = 1_000_000) {
    const store = new TranscriptStore();
    const clock = { now };
    const ctx = new TranscriptContext(store, { now: () => clock.now, firstWindowMs: 60_000, maxChars: 10_000 });
    return { store, ctx, clock };
  }

  it('has nothing to give when there is no transcript', () => {
    expect(setup().ctx.take()).toBeNull();
  });

  it('first gives the recent window, then only lines that are new since the last committed ask', () => {
    const { store, ctx } = setup();
    store.add('system', 'too old', 1_000_000 - 120_000);
    store.add('system', 'recent', 1_000_000 - 30_000);
    const first = ctx.take()!;
    expect(first.text).toBe('[Them] recent');
    ctx.commit(first.upTo);
    expect(ctx.take()).toBeNull();
    store.add('mic', 'new line', 1_000_000);
    expect(ctx.take()!.text).toBe('[You] new line');
  });

  it('does not advance when an ask fails (nothing committed)', () => {
    const { store, ctx } = setup();
    store.add('mic', 'hello', 1_000_000);
    ctx.take();
    expect(ctx.take()!.text).toBe('[You] hello');
  });

  it('after reset, gives the recent window again (a fresh conversation has seen nothing)', () => {
    const { store, ctx } = setup();
    store.add('mic', 'hello', 1_000_000);
    ctx.commit(ctx.take()!.upTo);
    ctx.reset();
    expect(ctx.take()!.text).toBe('[You] hello');
  });

  it('full() returns the whole session transcript', () => {
    const { store, ctx } = setup();
    store.add('system', 'a', 0);
    store.add('mic', 'b', 1_000_000);
    expect(ctx.full()).toBe('[Them] a\n[You] b');
  });
});
