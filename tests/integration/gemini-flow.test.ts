import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GoogleGenAI } from '@google/genai';
import { GeminiProvider } from '../../src/main/ai/gemini';
import { AskService } from '../../src/main/claude/ask-service';
import { Conversation } from '../../src/main/claude/history';
import { TranscriptContext, TranscriptStore } from '../../src/main/transcription/transcript';
import { DEFAULT_SETTINGS, type AppEvent, type Settings } from '../../src/shared/types';
import { geminiAnswer, geminiChunks, geminiError, geminiSse, startMockGemini, type MockGemini } from './mock-gemini';

// AskService -> GeminiProvider -> real @google/genai SDK -> HTTP/SSE -> parsing -> events + history.

const KEY = 'AIzaSyA1234567890abcdefghijklmnopqrstuv';
const shot = { data: Buffer.from('jpeg-bytes').toString('base64'), mediaType: 'image/jpeg' as const, width: 4, height: 4 };

let mock: MockGemini;
let events: AppEvent[];
let settings: Settings;
let conversation: Conversation;
let service: AskService;

beforeEach(async () => {
  mock = await startMockGemini();
  events = [];
  settings = { ...DEFAULT_SETTINGS };
  conversation = new Conversation();
  service = new AskService({
    getProvider: () => new GeminiProvider(() => new GoogleGenAI({ apiKey: KEY, httpOptions: { baseUrl: mock.url } })),
    capture: async () => shot,
    getSettings: () => settings,
    emit: (e) => events.push(e),
    conversation,
  });
});

afterEach(async () => {
  await mock.close();
});

const streamed = () =>
  events
    .filter((e): e is Extract<AppEvent, { type: 'answer-delta' }> => e.type === 'answer-delta')
    .map((e) => e.text)
    .join('');

describe('ask flow against the Gemini API wire format', () => {
  it('sends a well-formed streaming request with the key, screenshot and question, and streams the answer', async () => {
    await service.ask('What is on my screen?');

    expect(streamed()).toBe('Hello from Gemini.');
    expect(events.at(-1)).toEqual({
      type: 'answer-done',
      requestId: 1,
      stopReason: 'end_turn',
      model: 'gemini-3.8-flash',
      usage: { inputTokens: 1500, outputTokens: 55, cacheReadTokens: 0 },
    });

    const [req] = mock.requests;
    expect(req!.method).toBe('POST');
    expect(req!.model).toBe('gemini-3.8-flash');
    expect(req!.url).toMatch(/:streamGenerateContent\?alt=sse/);
    expect(req!.headers['x-goog-api-key']).toBe(KEY);
    expect(req!.body.contents).toEqual([
      {
        role: 'user',
        parts: [{ inlineData: { mimeType: 'image/jpeg', data: shot.data } }, { text: 'What is on my screen?' }],
      },
    ]);
    expect(JSON.stringify(req!.body.systemInstruction)).toContain('Cheeeeting');
    expect(req!.body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
  });

  it('sends the earlier turn back with its thought signature', async () => {
    mock.enqueue(geminiAnswer(['First.'], 'sig-turn-1'), geminiAnswer(['Second.']));
    await service.ask('one');
    await service.ask('two');
    const contents = mock.requests[1]!.body.contents;
    expect(contents).toHaveLength(3);
    expect(contents[0]).toEqual(mock.requests[0]!.body.contents[0]);
    expect(contents[1]).toEqual({ role: 'model', parts: [{ text: 'First.' }, { text: '', thoughtSignature: 'sig-turn-1' }] });
  });

  it('a safety block shows as a refusal and is left out of the next request', async () => {
    mock.enqueue(geminiSse(geminiChunks(['Partial'], { finish: 'SAFETY' })), geminiAnswer(['ok']));
    await service.ask('first');
    expect(events.at(-1)).toMatchObject({ type: 'answer-refused', message: expect.stringMatching(/Gemini declined.*SAFETY/) });
    await service.ask('second');
    expect(mock.requests[1]!.body.contents).toHaveLength(1);
  });

  it('turns Gemini errors into readable messages', async () => {
    mock.enqueue(geminiError(400, 'API key not valid. Please pass a valid API key.', 'INVALID_ARGUMENT'));
    await service.ask('q');
    expect(events.at(-1)).toMatchObject({ type: 'answer-error', message: expect.stringMatching(/API key was rejected/) });

    mock.enqueue(geminiError(429, 'Resource has been exhausted (e.g. check quota).', 'RESOURCE_EXHAUSTED'));
    await service.ask('q');
    expect(events.at(-1)).toMatchObject({ type: 'answer-error', message: expect.stringMatching(/rate limit|quota/i) });

    expect(conversation.turnCount).toBe(0);
  });

  it('cancelling mid-stream closes the connection and stores nothing', async () => {
    let release!: () => void;
    mock.enqueue(geminiSse(geminiChunks(['a', 'b', 'c']), { holdAfter: 1, release: new Promise<void>((r) => (release = r)) }));
    const running = service.ask('q');
    await vi.waitFor(() => expect(streamed()).toBe('a'));
    service.cancel();
    await running;
    expect(events.at(-1)).toEqual({ type: 'answer-cancelled', requestId: 1 });
    await vi.waitFor(() => expect(mock.closedEarly).toEqual([0]));
    release();
    expect(conversation.turnCount).toBe(0);
  });

  it('summaries work on Gemini too', async () => {
    await service.ask('one');
    await service.summarize();
    const body = mock.requests[1]!.body;
    expect(JSON.stringify(body.systemInstruction)).toMatch(/summar/i);
    expect(body.contents).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: 'answer-done', requestId: 2 });
  });
});

describe('automatic answers against the Gemini API wire format', () => {
  it('answers a heard question from the transcript alone, with no screenshot', async () => {
    const lines = new TranscriptStore();
    const context = new TranscriptContext(lines, { now: Date.now });
    lines.add('system', 'What is the difference between a process and a thread?', Date.now());
    const auto = new AskService({
      getProvider: () => new GeminiProvider(() => new GoogleGenAI({ apiKey: KEY, httpOptions: { baseUrl: mock.url } })),
      capture: async () => {
        throw new Error('auto answers must not capture the screen');
      },
      getSettings: () => settings,
      emit: (e) => events.push(e),
      conversation,
      transcript: context,
    });
    await auto.ask('', { auto: { heard: 'What is the difference between a process and a thread?' } });

    const [req] = mock.requests;
    const parts = (req!.body.contents as Array<{ parts: Array<Record<string, unknown>> }>)[0]!.parts;
    expect(parts.some((p) => 'inlineData' in p)).toBe(false);
    expect(JSON.stringify(parts)).toContain('process and a thread');
    expect(events[0]).toMatchObject({ type: 'answer-started', auto: true, withScreenshot: false });
    expect(events.at(-1)).toMatchObject({ type: 'answer-done' });
  });
});
