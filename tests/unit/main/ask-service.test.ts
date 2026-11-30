import { describe, expect, it, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { ClaudeProvider, type ClaudeClient } from '../../../src/main/ai/claude';
import type { ModelProvider, ModelRequest } from '../../../src/main/ai/provider';
import { AskService } from '../../../src/main/claude/ask-service';
import { Conversation } from '../../../src/main/claude/history';
import type { StreamParams } from '../../../src/main/claude/request';
import { DEFAULT_SETTINGS, type AppEvent, type Settings } from '../../../src/shared/types';

type StreamEvent = Anthropic.Beta.Messages.BetaRawMessageStreamEvent;
type Message = Anthropic.Beta.Messages.BetaMessage;
type Params = StreamParams;

const shot = { data: 'SU1H', mediaType: 'image/jpeg' as const, width: 4, height: 4 };

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function abortable(signal: AbortSignal | undefined, p: Promise<unknown>) {
  return Promise.race([
    p,
    new Promise((_, reject) => {
      if (signal?.aborted) reject(new Anthropic.APIUserAbortError());
      signal?.addEventListener('abort', () => reject(new Anthropic.APIUserAbortError()));
    }),
  ]);
}

const textDelta = (text: string): StreamEvent =>
  ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }) as StreamEvent;
const thinkingDelta = (thinking: string): StreamEvent =>
  ({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking } }) as StreamEvent;

function message(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'text', text: 'Hello', citations: null },
    ],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3 },
    ...overrides,
  } as unknown as Message;
}

interface ScriptedTurn {
  events?: StreamEvent[];
  final?: Message;
  /** Stream waits on this before yielding the event at `holdAt`. */
  hold?: Promise<void>;
  holdAt?: number;
  /** finalMessage() waits on this, ignoring aborts (models a stream that already finished). */
  finalGate?: Promise<void>;
  error?: unknown;
}

function fakeClient(turns: ScriptedTurn[]) {
  const calls: Array<{ params: Params; signal?: AbortSignal }> = [];
  const client: ClaudeClient = {
    beta: {
      messages: {
        stream(params, options) {
          const signal = options?.signal ?? undefined;
          const turn = turns[calls.length] ?? {};
          calls.push({ params: structuredClone(params), signal });
          const events = turn.events ?? [textDelta('Hel'), textDelta('lo')];
          let finished = false;
          return {
            async *[Symbol.asyncIterator]() {
              for (const [i, event] of events.entries()) {
                if (turn.hold && i === (turn.holdAt ?? 0)) await abortable(signal, turn.hold);
                if (signal?.aborted) throw new Anthropic.APIUserAbortError();
                yield event;
              }
              if (turn.error) throw turn.error;
              finished = true;
            },
            async finalMessage() {
              if (turn.finalGate) {
                await turn.finalGate;
                return turn.final ?? message();
              }
              if (signal?.aborted || !finished) throw new Anthropic.APIUserAbortError();
              return turn.final ?? message();
            },
          };
        },
      },
    },
  };
  return { client, calls };
}

function fakeTranscript(initial: string | null = null) {
  const state = { text: initial, upTo: 5, committed: [] as number[], resets: 0, full: initial ?? '' };
  return {
    state,
    source: {
      take: vi.fn(() => (state.text ? { text: state.text, upTo: state.upTo } : null)),
      commit: vi.fn((upTo: number) => void state.committed.push(upTo)),
      reset: vi.fn(() => void (state.resets += 1)),
      full: vi.fn(() => state.full),
    },
  };
}

function setup(
  turns: ScriptedTurn[] = [{}],
  opts: {
    settings?: Partial<Settings>;
    maxTurns?: number;
    transcript?: ReturnType<typeof fakeTranscript>;
    historyByteBudget?: number;
  } = {},
) {
  const events: AppEvent[] = [];
  const { client, calls } = fakeClient(turns);
  const capture = vi.fn(async () => shot);
  const conversation = new Conversation(opts.maxTurns ?? 20);
  const settings: Settings = { ...DEFAULT_SETTINGS, ...opts.settings };
  const onAnswer = vi.fn();
  const service = new AskService({
    getProvider: () => new ClaudeProvider(() => client),
    capture,
    getSettings: () => settings,
    emit: (e) => events.push(e),
    conversation,
    transcript: opts.transcript?.source,
    onAnswer,
    historyByteBudget: opts.historyByteBudget,
  });
  return { service, events, calls, capture, conversation, settings, onAnswer };
}

const lastUserContent = (params: Params) => params.messages[params.messages.length - 1]!.content;

describe('AskService', () => {
  it('streams text to the renderer and finishes with stop reason, model and usage', async () => {
    const { service, events } = setup();
    await service.ask('What is this?');
    expect(events).toEqual([
      { type: 'answer-started', requestId: 1, question: 'What is this?', withScreenshot: true },
      { type: 'answer-delta', requestId: 1, text: 'Hel' },
      { type: 'answer-delta', requestId: 1, text: 'lo' },
      {
        type: 'answer-done',
        requestId: 1,
        stopReason: 'end_turn',
        model: 'claude-opus-5-5',
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 3 },
      },
    ]);
    expect(service.busy).toBe(false);
  });

  it('sends the screenshot and the question in the new user turn', async () => {
    const { service, calls, capture } = setup();
    await service.ask('  explain  ');
    expect(capture).toHaveBeenCalledTimes(1);
    expect(lastUserContent(calls[0]!.params)).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'SU1H' } },
      { type: 'text', text: 'explain' },
    ]);
  });

  it('skips the screenshot when screenshots are turned off', async () => {
    const { service, calls, capture, events } = setup([{}], { settings: { attachScreenshot: false } });
    await service.ask('just text');
    expect(capture).not.toHaveBeenCalled();
    expect(lastUserContent(calls[0]!.params)).toEqual([{ type: 'text', text: 'just text' }]);
    expect(events[0]).toMatchObject({ type: 'answer-started', withScreenshot: false });
  });

  it('asks for a question instead of calling the API when screenshots are off and the box is empty', async () => {
    const { service, calls, events } = setup([{}], { settings: { attachScreenshot: false } });
    await service.ask('   ');
    expect(calls).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({ type: 'answer-error', message: expect.stringMatching(/question/i) });
  });

  it('uses the effort from the settings at the time of each ask', async () => {
    const { service, calls, settings } = setup([{}, {}]);
    await service.ask('a');
    settings.effort = 'high';
    await service.ask('b');
    expect(calls[0]!.params.output_config).toEqual({ effort: 'low' });
    expect(calls[1]!.params.output_config).toEqual({ effort: 'high' });
  });

  it('forwards only answer text, not thinking deltas', async () => {
    const { service, events } = setup([{ events: [thinkingDelta('secret plan'), textDelta('ok')] }]);
    await service.ask('q');
    const deltas = events.filter((e) => e.type === 'answer-delta');
    expect(deltas).toEqual([{ type: 'answer-delta', requestId: 1, text: 'ok' }]);
  });

  it('remembers the turn and sends it back, thinking blocks included, on the next ask', async () => {
    const first = message({
      content: [
        { type: 'thinking', thinking: '', signature: 'sig-A' },
        { type: 'text', text: 'first answer', citations: null },
      ] as Message['content'],
    });
    const { service, calls, conversation } = setup([{ final: first }, {}]);
    await service.ask('one');
    await service.ask('two');
    expect(conversation.turnCount).toBe(2);
    const second = calls[1]!.params.messages;
    expect(second).toHaveLength(3);
    expect(second[1]).toEqual({ role: 'assistant', content: first.content });
  });

  it('reports a screen capture failure and does not call the API', async () => {
    const { service, calls, capture, events, conversation } = setup();
    capture.mockRejectedValueOnce(new Error('no display'));
    await service.ask('q');
    expect(calls).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({ type: 'answer-error', message: expect.stringMatching(/capture the screen/i) });
    expect(conversation.turnCount).toBe(0);
  });

  it('reports an API error with a friendly message and keeps the history unchanged', async () => {
    const error = Anthropic.APIError.generate(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }, 'slow down', new Headers());
    const { service, events, conversation } = setup([{ error }]);
    await service.ask('q');
    expect(events.at(-1)).toMatchObject({ type: 'answer-error', requestId: 1, message: expect.stringMatching(/rate limit/i) });
    expect(conversation.turnCount).toBe(0);
    expect(service.busy).toBe(false);
  });

  it('reports a client that cannot be created (for example, no API key)', async () => {
    const { events, capture } = setup();
    const service = new AskService({
      getProvider: () =>
        new ClaudeProvider(() => {
          throw new Error('Could not resolve authentication method. Expected one of apiKey, authToken.');
        }),
      capture,
      getSettings: () => DEFAULT_SETTINGS,
      emit: (e) => events.push(e),
      conversation: new Conversation(),
    });
    await service.ask('q');
    expect(events.at(-1)).toMatchObject({ type: 'answer-error', message: expect.stringMatching(/API key/i) });
  });

  it('shows a refusal instead of the partial answer and does not remember the turn', async () => {
    const refused = message({
      stop_reason: 'refusal',
      stop_details: { type: 'refusal', category: 'cyber', explanation: null },
    } as Partial<Message>);
    const { service, events, conversation } = setup([{ final: refused }]);
    await service.ask('q');
    expect(events.at(-1)).toMatchObject({ type: 'answer-refused', requestId: 1, message: expect.stringMatching(/declined/i) });
    expect(conversation.turnCount).toBe(0);
  });

  it('finishes but does not store a turn whose content came back empty', async () => {
    const { service, events, conversation } = setup([{ events: [], final: message({ content: [] }) }]);
    await service.ask('q');
    expect(events.at(-1)).toMatchObject({ type: 'answer-done' });
    expect(conversation.turnCount).toBe(0);
  });

  it('keeps a cut-off answer and reports the max_tokens stop reason', async () => {
    const { service, events, conversation } = setup([{ final: message({ stop_reason: 'max_tokens' }) }]);
    await service.ask('q');
    expect(events.at(-1)).toMatchObject({ type: 'answer-done', stopReason: 'max_tokens' });
    expect(conversation.turnCount).toBe(1);
  });

  it('cancel() stops the stream, reports it and stores nothing', async () => {
    const hold = deferred();
    const { service, events, conversation } = setup([{ hold: hold.promise, holdAt: 1 }]);
    const running = service.ask('q');
    await vi.waitFor(() => expect(events.some((e) => e.type === 'answer-delta')).toBe(true));
    expect(service.busy).toBe(true);
    service.cancel();
    await running;
    expect(events.at(-1)).toEqual({ type: 'answer-cancelled', requestId: 1 });
    expect(conversation.turnCount).toBe(0);
    expect(service.busy).toBe(false);
  });

  it('a new ask cancels the one in flight, and only the new one is remembered', async () => {
    const hold = deferred();
    const { service, events, calls, conversation } = setup([{ hold: hold.promise, holdAt: 1 }, {}]);
    const first = service.ask('first');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const second = service.ask('second');
    await Promise.all([first, second]);
    expect(calls[0]!.signal?.aborted).toBe(true);
    expect(events).toContainEqual({ type: 'answer-cancelled', requestId: 1 });
    expect(events.at(-1)).toMatchObject({ type: 'answer-done', requestId: 2 });
    // The second request must not contain the cancelled first turn.
    expect(calls[1]!.params.messages).toHaveLength(1);
    expect(conversation.turnCount).toBe(1);
    expect((conversation.messages[0] as { content: unknown[] }).content).toContainEqual({ type: 'text', text: 'second' });
  });

  it('never stores a request that completes after a newer ask replaced it', async () => {
    const gate = deferred();
    const { service, events, conversation } = setup([{ finalGate: gate.promise }, {}]);
    const first = service.ask('first');
    await vi.waitFor(() => expect(events.filter((e) => e.type === 'answer-delta')).toHaveLength(2));
    const second = service.ask('second');
    await second;
    gate.resolve(); // the first stream's final message arrives late
    await first;
    expect(conversation.turnCount).toBe(1);
    expect((conversation.messages[0] as { content: unknown[] }).content).toContainEqual({ type: 'text', text: 'second' });
    expect(events.filter((e) => e.type === 'answer-done' && e.requestId === 1)).toHaveLength(0);
  });

  it('a new ask during screen capture supersedes the old one before it reaches the API', async () => {
    const slowShot = deferred<typeof shot>();
    const { service, calls, capture, events } = setup([{}]);
    capture.mockImplementationOnce(() => slowShot.promise);
    const first = service.ask('first');
    const second = service.ask('second');
    slowShot.resolve(shot);
    await Promise.all([first, second]);
    expect(calls).toHaveLength(1);
    expect(lastUserContent(calls[0]!.params)).toContainEqual({ type: 'text', text: 'second' });
    expect(events).toContainEqual({ type: 'answer-cancelled', requestId: 1 });
  });

  it('reset() stops the current answer and forgets the conversation', async () => {
    const hold = deferred();
    const { service, events, conversation } = setup([{}, { hold: hold.promise, holdAt: 1 }]);
    await service.ask('one');
    const running = service.ask('two');
    await vi.waitFor(() => expect(service.busy).toBe(true));
    service.reset();
    await running;
    expect(conversation.turnCount).toBe(0);
    expect(events).toContainEqual({ type: 'conversation-reset', reason: 'user' });
    expect(events).toContainEqual({ type: 'answer-cancelled', requestId: 2 });
  });

  it('starts a fresh conversation automatically once the turn limit is reached', async () => {
    const { service, events, calls } = setup([{}, {}, {}], { maxTurns: 2 });
    await service.ask('1');
    await service.ask('2');
    await service.ask('3');
    const resetIndex = events.findIndex((e) => e.type === 'conversation-reset');
    const startIndex = events.findIndex((e) => e.type === 'answer-started' && e.requestId === 3);
    expect(events[resetIndex]).toEqual({ type: 'conversation-reset', reason: 'limit' });
    expect(resetIndex).toBeLessThan(startIndex);
    expect(calls[2]!.params.messages).toHaveLength(1);
  });
});

describe('AskService with a live transcript', () => {
  it('adds the new transcript lines to the question and marks them used once the answer is stored', async () => {
    const transcript = fakeTranscript('[Them] What is the price?');
    const { service, calls } = setup([{}], { transcript });
    await service.ask('What should I say?');
    expect(lastUserContent(calls[0]!.params)).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'SU1H' } },
      { type: 'text', text: '<live_transcript>\n[Them] What is the price?\n</live_transcript>' },
      { type: 'text', text: 'What should I say?' },
    ]);
    expect(transcript.state.committed).toEqual([5]);
  });

  it('does not mark transcript lines as used when the answer fails', async () => {
    const transcript = fakeTranscript('[Them] hi');
    const error = Anthropic.APIError.generate(500, undefined, 'boom', new Headers());
    const { service } = setup([{ error }], { transcript });
    await service.ask('q');
    expect(transcript.state.committed).toEqual([]);
  });

  it('with screenshots off, an empty question is fine when there is a transcript', async () => {
    const transcript = fakeTranscript('[Them] hi');
    const { service, calls, events } = setup([{}], { transcript, settings: { attachScreenshot: false } });
    await service.ask('');
    expect(calls).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: 'answer-done' });
  });

  it('a user reset also resets the transcript cursor', () => {
    const transcript = fakeTranscript();
    const { service } = setup([{}], { transcript });
    service.reset();
    expect(transcript.state.resets).toBe(1);
  });

  it('starts fresh before the history gets too big for one request', async () => {
    const transcript = fakeTranscript();
    const { service, events, calls, conversation } = setup([{}, {}], { transcript, historyByteBudget: 100 });
    await service.ask('first question that makes the history big enough');
    expect(conversation.approxBytes).toBeGreaterThan(100);
    await service.ask('second');
    expect(events).toContainEqual({ type: 'conversation-reset', reason: 'limit' });
    expect(calls[1]!.params.messages).toHaveLength(1);
    expect(transcript.state.resets).toBe(1);
  });

  it('reports each finished answer (for the session file), but not refusals or errors', async () => {
    const refused = message({ stop_reason: 'refusal', stop_details: null } as Partial<Message>);
    const error = Anthropic.APIError.generate(500, undefined, 'boom', new Headers());
    const { service, onAnswer } = setup([{}, { final: refused }, { error }]);
    await service.ask('one');
    await service.ask('two');
    await service.ask('three');
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith({ kind: 'ask', question: 'one', answer: 'Hello' });
  });
});

describe('AskService.summarize', () => {
  it('summarises the session transcript and earlier answers in a separate request', async () => {
    const transcript = fakeTranscript();
    transcript.state.full = '[Them] Price?\n[You] $20.';
    const { service, calls, events, capture, conversation, onAnswer } = setup([{}, {}], { transcript });
    await service.ask('What should I say?');
    await service.summarize();

    const params = calls[1]!.params;
    expect(capture).toHaveBeenCalledTimes(1); // no screenshot for the summary
    expect(params.messages).toHaveLength(1); // no chat history
    expect(String(params.system)).toMatch(/summar/i);
    const text = JSON.stringify(params.messages[0]!.content);
    expect(text).toContain('[Them] Price?');
    expect(text).toContain('What should I say?');
    expect(text).toContain('Hello');
    expect(events).toContainEqual({ type: 'answer-started', requestId: 2, question: 'Summary of this session', withScreenshot: false });
    expect(events.at(-1)).toMatchObject({ type: 'answer-done', requestId: 2 });
    expect(conversation.turnCount).toBe(1); // the summary is not added to the chat
    expect(onAnswer).toHaveBeenLastCalledWith({ kind: 'summary', question: 'Summary of this session', answer: 'Hello' });
  });

  it('says there is nothing to summarise instead of calling the API', async () => {
    const { service, calls, events } = setup([{}], { transcript: fakeTranscript() });
    await service.summarize();
    expect(calls).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({ type: 'answer-error', message: expect.stringMatching(/nothing to summari[sz]e/i) });
  });

  it('cancels an answer that is still streaming', async () => {
    const hold = deferred();
    const transcript = fakeTranscript();
    transcript.state.full = '[You] hi';
    const { service, events } = setup([{ hold: hold.promise, holdAt: 1 }, {}], { transcript });
    const running = service.ask('q');
    await vi.waitFor(() => expect(service.busy).toBe(true));
    await service.summarize();
    await running;
    expect(events).toContainEqual({ type: 'answer-cancelled', requestId: 1 });
    expect(events.at(-1)).toMatchObject({ type: 'answer-done', requestId: 2 });
  });
});

/** A provider that answers "ok" and records what it was asked. */
function fakeProvider(id: 'claude' | 'gemini', opts: { maxHistoryBytes?: number; refuse?: boolean } = {}) {
  const requests: ModelRequest[] = [];
  const provider: ModelProvider = {
    id,
    maxHistoryBytes: opts.maxHistoryBytes ?? 1e9,
    run: async (req) => {
      requests.push(req);
      req.onText('ok');
      return opts.refuse
        ? { outcome: 'refused', text: '', stopReason: 'SAFETY', refusalCategory: 'SAFETY', model: id, usage: { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0 }, turn: null }
        : {
            outcome: 'done',
            text: 'ok',
            stopReason: 'end_turn',
            model: id,
            usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
            turn: [{ role: 'user', parts: [{ text: 'q' }] }, { role: 'model', parts: [{ text: 'ok' }] }],
          };
    },
  };
  return { provider, requests };
}

function withProviders(...providers: ModelProvider[]) {
  const events: AppEvent[] = [];
  const conversation = new Conversation();
  let i = 0;
  const service = new AskService({
    getProvider: () => providers[Math.min(i++, providers.length - 1)]!,
    capture: async () => shot,
    getSettings: () => DEFAULT_SETTINGS,
    emit: (e) => events.push(e),
    conversation,
  });
  return { service, events, conversation };
}

describe('AskService with different AI providers', () => {
  it('sends the provider its own earlier turns', async () => {
    const gemini = fakeProvider('gemini');
    const { service } = withProviders(gemini.provider);
    await service.ask('one');
    await service.ask('two');
    expect(gemini.requests[1]!.history).toEqual([
      { role: 'user', parts: [{ text: 'q' }] },
      { role: 'model', parts: [{ text: 'ok' }] },
    ]);
  });

  it('switching to another provider (a different key) starts a fresh chat', async () => {
    const claude = fakeProvider('claude');
    const gemini = fakeProvider('gemini');
    const { service, events, conversation } = withProviders(claude.provider, gemini.provider);
    await service.ask('one');
    await service.ask('two');
    expect(events).toContainEqual({ type: 'conversation-reset', reason: 'provider' });
    expect(gemini.requests[0]!.history).toEqual([]);
    expect(conversation.turnCount).toBe(1);
  });

  it("starts fresh before the history passes the provider's size limit", async () => {
    const small = fakeProvider('gemini', { maxHistoryBytes: 10 });
    const { service, events } = withProviders(small.provider);
    await service.ask('one');
    await service.ask('two');
    expect(events).toContainEqual({ type: 'conversation-reset', reason: 'limit' });
    expect(small.requests[1]!.history).toEqual([]);
  });

  it('names the provider in a refusal', async () => {
    const { service, events } = withProviders(fakeProvider('gemini', { refuse: true }).provider);
    await service.ask('q');
    expect(events.at(-1)).toMatchObject({ type: 'answer-refused', message: expect.stringMatching(/^Gemini declined/) });
  });
});
