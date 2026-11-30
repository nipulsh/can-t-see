import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { ClaudeProvider } from '../../src/main/ai/claude';
import { AskService } from '../../src/main/claude/ask-service';
import { Conversation } from '../../src/main/claude/history';
import { DEFAULT_SETTINGS, type AppEvent, type Settings } from '../../src/shared/types';
import { answer, jsonError, sentApiKey, sse, sseEvents, startMockAnthropic, type MockServer } from './mock-anthropic';

// AskService -> request builder -> real Anthropic SDK -> HTTP/SSE -> stream parsing -> events + history.

const KEY = 'sk-ant-api03-integration-test-key-0123456789';
const shot = { data: Buffer.from('fake-jpeg-bytes').toString('base64'), mediaType: 'image/jpeg' as const, width: 1920, height: 1080 };

let mock: MockServer;
let events: AppEvent[];
let settings: Settings;
let conversation: Conversation;
let service: AskService;

beforeEach(async () => {
  mock = await startMockAnthropic();
  events = [];
  settings = { ...DEFAULT_SETTINGS };
  conversation = new Conversation(20);
  service = new AskService({
    getProvider: () => new ClaudeProvider(() => new Anthropic({ apiKey: KEY, baseURL: mock.url, maxRetries: 0 })),
    capture: async () => shot,
    getSettings: () => settings,
    emit: (e) => events.push(e),
    conversation,
  });
});

afterEach(async () => {
  await mock.close();
});

const text = () =>
  events
    .filter((e): e is Extract<AppEvent, { type: 'answer-delta' }> => e.type === 'answer-delta')
    .map((e) => e.text)
    .join('');

describe('ask flow against the Messages API wire format', () => {
  it('sends a well-formed streaming request and streams the answer back', async () => {
    await service.ask('What is on my screen?');

    expect(text()).toBe('Hello from the mock.');
    expect(events.at(-1)).toEqual({
      type: 'answer-done',
      requestId: 1,
      stopReason: 'end_turn',
      model: 'claude-opus-5-5',
      usage: { inputTokens: 1200, outputTokens: 42, cacheReadTokens: 900 },
    });

    const [req] = mock.requests;
    expect(req!.method).toBe('POST');
    expect(req!.url).toBe('/v1/messages');
    expect(sentApiKey(req!)).toBe(KEY);
    expect(String(req!.headers['anthropic-beta']).split(',')).toEqual([
      'server-side-fallback-2026-07-01',
      'thinking-binding-controls-2026-08-01',
    ]);
    expect(req!.body).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 64000,
      stream: true,
      fallbacks: 'default',
      cache_control: { type: 'ephemeral' },
      output_config: { effort: 'low' },
      thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
    });
    expect(req!.body).not.toHaveProperty('betas'); // betas travel as a header, not in the body
    expect(req!.body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: shot.data } },
          { type: 'text', text: 'What is on my screen?' },
        ],
      },
    ]);
  });

  it('sends the previous turn back byte-for-byte, thinking signature included', async () => {
    mock.enqueue(answer({ text: ['First.'], signature: 'sig-turn-1' }), answer({ text: ['Second.'] }));
    await service.ask('one');
    await service.ask('two');

    const firstRequest = mock.requests[0]!.body;
    const secondRequest = mock.requests[1]!.body;
    expect(secondRequest.messages).toHaveLength(3);
    // The earlier user turn is unchanged (keeps the prompt cache and thinking blocks valid).
    expect(JSON.stringify(secondRequest.messages[0])).toBe(JSON.stringify(firstRequest.messages[0]));
    expect(secondRequest.messages[1].role).toBe('assistant');
    expect(secondRequest.messages[1].content[0]).toMatchObject({ type: 'thinking', signature: 'sig-turn-1' });
    expect(secondRequest.messages[1].content[1]).toMatchObject({ type: 'text', text: 'First.' });
    // System prompt and settings that affect the cache prefix are identical across turns.
    expect(secondRequest.system).toBe(firstRequest.system);
  });

  it('handles a refusal: shows it, and leaves the refused turn out of the next request', async () => {
    mock.enqueue(
      sse(
        sseEvents({
          blocks: [{ kind: 'text', chunks: ['Partial'] }],
          stopReason: 'refusal',
          stopDetails: { type: 'refusal', category: 'cyber', explanation: null },
        }),
      ),
      answer({ text: ['Fine.'] }),
    );
    await service.ask('first');
    expect(events.at(-1)).toMatchObject({ type: 'answer-refused', message: expect.stringContaining('cyber') });

    await service.ask('second');
    expect(mock.requests[1]!.body.messages).toHaveLength(1);
    expect(mock.requests[1]!.body.messages[0].content[1].text).toBe('second');
  });

  it('after a mid-answer fallback, drops thinking from before the switch and keeps the fallback block in place', async () => {
    mock.enqueue(
      sse(
        sseEvents({
          blocks: [
            { kind: 'thinking', signature: 'sig-before' },
            { kind: 'text', chunks: ['Partial'] },
            { kind: 'fallback', from: 'claude-opus-5-5', to: 'claude-opus-5' },
            { kind: 'thinking', signature: 'sig-after' },
            { kind: 'text', chunks: [' answer.'] },
          ],
        }),
      ),
      answer({ text: ['ok'] }),
    );
    await service.ask('one');
    expect(events.at(-1)).toMatchObject({ type: 'answer-done', model: 'claude-opus-5' });
    await service.ask('two');

    const assistant = mock.requests[1]!.body.messages[1].content as Array<{ type: string; signature?: string }>;
    expect(assistant.map((b) => b.type)).toEqual(['text', 'fallback', 'thinking', 'text']);
    expect(assistant[2]!.signature).toBe('sig-after');
  });

  it('turns HTTP errors into readable messages and does not retry forever', async () => {
    mock.enqueue(jsonError(401, 'authentication_error', 'invalid x-api-key'));
    await service.ask('q');
    expect(events.at(-1)).toMatchObject({ type: 'answer-error', message: expect.stringMatching(/API key was rejected/) });

    mock.enqueue(jsonError(529, 'overloaded_error', 'Overloaded'));
    await service.ask('q');
    expect(events.at(-1)).toMatchObject({ type: 'answer-error', message: expect.stringMatching(/overloaded/i) });

    mock.enqueue(jsonError(400, 'invalid_request_error', 'messages.0.content.0.image.source.base64: image exceeds 5 MB maximum'));
    await service.ask('q');
    expect(events.at(-1)).toMatchObject({ type: 'answer-error', message: expect.stringContaining('image exceeds 5 MB') });

    expect(mock.requests).toHaveLength(3);
    expect(conversation.turnCount).toBe(0);
  });

  it('cancelling mid-stream closes the HTTP connection and stores nothing', async () => {
    let release!: () => void;
    mock.enqueue(
      sse(sseEvents({ blocks: [{ kind: 'text', chunks: ['a', 'b', 'c'] }] }), {
        holdAfter: 3,
        release: new Promise<void>((r) => (release = r)),
      }),
    );
    const running = service.ask('q');
    await vi.waitFor(() => expect(text()).toBe('a'));
    service.cancel();
    await running;

    expect(events.at(-1)).toEqual({ type: 'answer-cancelled', requestId: 1 });
    // The client hung up while the server still had data to send.
    await vi.waitFor(() => expect(mock.closedEarly).toEqual([0]));
    release();
    expect(conversation.turnCount).toBe(0);
  });

  it('an unreachable API produces a connection error, not a crash', async () => {
    const dead = new AskService({
      getProvider: () => new ClaudeProvider(() => new Anthropic({ apiKey: KEY, baseURL: 'http://127.0.0.1:9', maxRetries: 0 })),
      capture: async () => shot,
      getSettings: () => settings,
      emit: (e) => events.push(e),
      conversation,
    });
    await dead.ask('q');
    expect(events.at(-1)).toMatchObject({ type: 'answer-error', message: expect.stringMatching(/reach the AI service/) });
  });
});
