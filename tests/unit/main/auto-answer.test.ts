import { describe, expect, it, vi } from 'vitest';
import { AutoAnswerer, looksLikeQuestion } from '../../../src/main/auto-answer';
import type { TranscriptLine } from '../../../src/shared/types';

describe('looksLikeQuestion', () => {
  it.each([
    'What is your biggest weakness?',
    'how would you scale this service',
    'Can you tell me about a time you failed',
    'so, why do you want this job',
    'tell me about yourself',
    'Is it possible to use a hash map here?',
    'आपका नाम क्या है',
    'यह कैसे काम करता है',
    'आप इस प्रोजेक्ट में क्यों रुचि रखते हैं',
    'aap kaise ho aur kya kaam karte ho',
    'is that right?',
  ])('detects %j', (text) => expect(looksLikeQuestion(text)).toBe(true));

  it.each([
    'Thanks, that makes sense.',
    'I know what you mean about the deadline',
    'Yes.',
    'हाँ ठीक है धन्यवाद',
    '',
    '   ',
  ])('ignores %j', (text) => expect(looksLikeQuestion(text)).toBe(false));
});

const line = (text: string, source: TranscriptLine['source'] = 'system', id = 1): TranscriptLine => ({
  id,
  source,
  text,
  at: 0,
});

function make(over: Partial<ConstructorParameters<typeof AutoAnswerer>[0]> = {}) {
  let t = 100_000;
  const ask = vi.fn();
  const deps = {
    enabled: () => true,
    listening: () => true,
    busy: () => false,
    includeMic: () => false,
    ask,
    now: () => t,
    ...over,
  };
  return { ask, auto: new AutoAnswerer(deps), advance: (ms: number) => (t += ms) };
}

describe('AutoAnswerer', () => {
  it('answers a question heard from the other side', () => {
    const { auto, ask } = make();
    auto.onLine(line('What is a closure in JavaScript?'));
    expect(ask).toHaveBeenCalledWith('What is a closure in JavaScript?');
  });

  it('does nothing when switched off or not listening', () => {
    const off = make({ enabled: () => false });
    off.auto.onLine(line('What is a closure?'));
    const idle = make({ listening: () => false });
    idle.auto.onLine(line('What is a closure?'));
    expect(off.ask).not.toHaveBeenCalled();
    expect(idle.ask).not.toHaveBeenCalled();
  });

  it('ignores the user own microphone unless computer audio is not being listened to', () => {
    const a = make();
    a.auto.onLine(line('What is a closure?', 'mic'));
    expect(a.ask).not.toHaveBeenCalled();
    const b = make({ includeMic: () => true });
    b.auto.onLine(line('What is a closure?', 'mic'));
    expect(b.ask).toHaveBeenCalledTimes(1);
  });

  it('ignores statements and very short lines', () => {
    const { auto, ask } = make();
    auto.onLine(line('Thanks, that makes sense.'));
    auto.onLine(line('why?', 'system', 2));
    expect(ask).not.toHaveBeenCalled();
  });

  it('does not interrupt an answer that is still being written', () => {
    const { auto, ask } = make({ busy: () => true });
    auto.onLine(line('What is a closure in JavaScript?'));
    expect(ask).not.toHaveBeenCalled();
  });

  it('waits between automatic answers, then answers again', () => {
    const { auto, ask, advance } = make();
    auto.onLine(line('What is a closure in JavaScript?', 'system', 1));
    advance(2_000);
    auto.onLine(line('And what is a promise in JavaScript?', 'system', 2));
    expect(ask).toHaveBeenCalledTimes(1);
    advance(10_000);
    auto.onLine(line('And what is a generator in JavaScript?', 'system', 3));
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('does not answer the same line twice', () => {
    const { auto, ask, advance } = make();
    auto.onLine(line('What is a closure in JavaScript?', 'system', 1));
    advance(60_000);
    auto.onLine(line('What is a closure in JavaScript?', 'system', 1));
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('survives an ask that throws', () => {
    const { auto } = make({
      ask: () => {
        throw new Error('boom');
      },
    });
    expect(() => auto.onLine(line('What is a closure in JavaScript?'))).not.toThrow();
  });
});
