import { describe, expect, it, vi } from 'vitest';
import type { ModelProvider, ModelRequest } from '../../../src/main/ai/provider';
import { AskService, AUTO_QUESTION } from '../../../src/main/claude/ask-service';
import { Conversation } from '../../../src/main/claude/history';
import { DEFAULT_SETTINGS, type AppEvent } from '../../../src/shared/types';

function setup() {
  const requests: ModelRequest[] = [];
  const provider: ModelProvider = {
    id: 'claude',
    maxHistoryBytes: 1_000_000,
    async run(req) {
      requests.push(req);
      req.onText('Answer');
      return {
        outcome: 'done',
        text: 'Answer',
        stopReason: 'end_turn',
        model: 'm',
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
        turn: [{ role: 'user' }, { role: 'assistant' }],
      };
    },
  };
  const events: AppEvent[] = [];
  const capture = vi.fn(async () => ({ data: 'SU1H', mediaType: 'image/jpeg' as const, width: 1, height: 1 }));
  const onAnswer = vi.fn();
  const transcript = {
    take: () => ({ text: '[Them] What is a closure?', upTo: 1 }),
    commit: vi.fn(),
    reset: vi.fn(),
    full: () => '',
  };
  const service = new AskService({
    getProvider: () => provider,
    capture,
    getSettings: () => ({ ...DEFAULT_SETTINGS, attachScreenshot: true }),
    emit: (e) => events.push(e),
    conversation: new Conversation(20),
    transcript,
    onAnswer,
  });
  return { service, requests, events, capture, onAnswer };
}

describe('AskService.ask with auto', () => {
  it('answers from the transcript alone, without a screenshot, and shows what was heard', async () => {
    const { service, requests, events, capture, onAnswer } = setup();
    await service.ask('', { auto: { heard: 'What is a closure?' } });

    expect(capture).not.toHaveBeenCalled();
    expect(events[0]).toMatchObject({
      type: 'answer-started',
      auto: true,
      withScreenshot: false,
      question: 'What is a closure?',
    });
    const text = JSON.stringify(requests[0]!.user);
    expect(text).toContain(AUTO_QUESTION);
    expect(text).toContain('live_transcript');
    expect(text).not.toContain('"type":"image"');
    expect(onAnswer).toHaveBeenCalledWith({ kind: 'ask', question: 'What is a closure?', answer: 'Answer' });
    expect(events.at(-1)).toMatchObject({ type: 'answer-done' });
  });

  it('ordinary questions still take a screenshot', async () => {
    const { service, capture, events } = setup();
    await service.ask('hello');
    expect(capture).toHaveBeenCalledTimes(1);
    expect(events[0]).toMatchObject({ type: 'answer-started', withScreenshot: true });
    expect((events[0] as { auto?: boolean }).auto).toBeUndefined();
  });
});
