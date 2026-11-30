import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { ClaudeProvider } from '../../src/main/ai/claude';
import { AskService } from '../../src/main/claude/ask-service';
import { Conversation } from '../../src/main/claude/history';
import { registerIpc } from '../../src/main/ipc';
import { SessionRecorder } from '../../src/main/sessions';
import { SettingsStore, type Encryptor } from '../../src/main/settings-store';
import type { WorkerRequest, WorkerResponse } from '../../src/main/transcription/engine';
import { Transcriber, type WorkerHandle } from '../../src/main/transcription/transcriber';
import { TranscriptContext, TranscriptStore } from '../../src/main/transcription/transcript';
import { IPC, type AppEvent } from '../../src/shared/types';
import { sentApiKey, startMockAnthropic, type MockServer } from './mock-anthropic';

// Renderer IPC -> main handlers -> SettingsStore (real disk), Transcriber queue, transcript,
// AskService -> real SDK -> mock API, and the session file (real disk).

const KEY = 'sk-ant-api03-stored-through-ipc-0123456789abcdef';

// Stands in for Windows DPAPI: reversible, and never stores the plaintext.
const encryptor: Encryptor = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a)),
  decryptString: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8'),
};

/** A stand-in speech worker: "hears" a fixed sentence per audio length (1 s -> PHRASES[0]...). */
const PHRASES = ['What is your price for the enterprise plan?', 'We can do twenty dollars a seat.'];
function fakeSpeechWorker(): WorkerHandle {
  let onMessage: (m: WorkerResponse) => void = () => {};
  return {
    postMessage: (m: WorkerRequest) =>
      setTimeout(() => {
        if (m.type === 'load') onMessage({ type: 'ready' });
        else onMessage({ type: 'result', id: m.id, text: PHRASES[Math.round(m.samples.length / 16000) - 1] ?? '' });
      }, 5),
    on: ((event: string, cb: (m: WorkerResponse) => void) => {
      if (event === 'message') onMessage = cb;
    }) as WorkerHandle['on'],
    kill: () => {},
  };
}

type Handler = (event: unknown, ...args: unknown[]) => unknown;

let dir: string;
let mock: MockServer;
let events: AppEvent[];
let handlers: Map<string, Handler>;
let listeners: Map<string, Handler>;

function boot() {
  const settings = new SettingsStore({ dir, encryptor, env: {} });
  const transcript = new TranscriptStore();
  const context = new TranscriptContext(transcript, { now: Date.now });
  const recorder = new SessionRecorder({ dir: join(dir, 'sessions'), enabled: () => settings.get().saveSessions });
  const transcriber = new Transcriber({
    spawn: fakeSpeechWorker,
    cacheDir: join(dir, 'models'),
    getModel: () => settings.get().transcriptionModel,
    onStatus: (state) => events.push({ type: 'transcriber-status', state }),
    onText: (source, text, at) => {
      const line = transcript.add(source, text, at);
      events.push({ type: 'transcript-line', line });
      recorder.addLine(line);
    },
    onDropped: () => {},
  });
  const service = new AskService({
    getProvider: () =>
      new ClaudeProvider(() => new Anthropic({ apiKey: settings.getApiKey(), baseURL: mock.url, maxRetries: 0 })),
    capture: async () => ({ data: 'AAAA', mediaType: 'image/jpeg', width: 2, height: 2 }),
    getSettings: () => settings.get(),
    emit: (e) => events.push(e),
    conversation: new Conversation(),
    transcript: context,
    onAnswer: (r) => recorder.addAnswer(r.kind, r.question, r.answer),
  });
  let listening = false;
  handlers = new Map();
  listeners = new Map();
  registerIpc(
    {
      handle: (channel, fn) => void handlers.set(channel, fn as Handler),
      on: (channel, fn) => void listeners.set(channel, fn as Handler),
    },
    {
      isTrustedSender: (e) => (e as { trusted?: boolean }).trusted === true,
      ask: (q) => service.ask(q),
      summarize: () => service.summarize(),
      cancel: () => service.cancel(),
      reset: () => {
        service.reset();
        transcript.clear();
        recorder.newSession();
      },
      settings,
      setClickThrough: () => {},
      hide: () => {},
      quit: () => {},
      openSessionsFolder: async () => {},
      prepareTranscriber: () => transcriber.prepare(),
      resolveLink: () => {},
      pushAudio: (chunk) => {
        if (listening) transcriber.push(chunk);
      },
      setListening: (on) => (listening = on),
    },
  );
  return { settings, service, recorder };
}

const invoke = (channel: string, ...args: unknown[]) =>
  Promise.resolve().then(() => handlers.get(channel)!({ trusted: true }, ...args));
const send = (channel: string, payload: unknown) => listeners.get(channel)!({ trusted: true }, payload);
const doneCount = () => events.filter((e) => e.type === 'answer-done').length;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cheeeeting-it-'));
  mock = await startMockAnthropic();
  events = [];
});

afterEach(async () => {
  await mock.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('IPC to API', () => {
  it('a key saved through IPC is encrypted on disk and used for the next question', async () => {
    boot();
    const pub = await invoke(IPC.setApiKey, `  ${KEY}  `);
    expect(pub).toMatchObject({ apiKeySource: 'stored' });
    expect(JSON.stringify(pub)).not.toContain(KEY);

    for (const file of readdirSync(dir)) {
      expect(readFileSync(join(dir, file)).toString('utf8')).not.toContain(KEY);
    }

    await invoke(IPC.ask, { question: 'hi' });
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'answer-done' }));
    expect(sentApiKey(mock.requests[0]!)).toBe(KEY);
  });

  it('settings survive a restart and change the next request', async () => {
    boot();
    await invoke(IPC.setApiKey, KEY);
    await invoke(IPC.updateSettings, { effort: 'high', attachScreenshot: false });

    boot(); // simulate restarting the app with the same profile folder
    await expect(invoke(IPC.getSettings)).resolves.toMatchObject({ effort: 'high', attachScreenshot: false, apiKeySource: 'stored' });

    await invoke(IPC.ask, { question: 'text only please' });
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'answer-done' }));
    const body = mock.requests[0]!.body;
    expect(body.output_config).toEqual({ effort: 'high' });
    expect(body.messages[0].content).toEqual([{ type: 'text', text: 'text only please' }]);
  });

  it('an invalid settings change is rejected and the file on disk is untouched', async () => {
    boot();
    await invoke(IPC.updateSettings, { effort: 'medium' });
    const before = readFileSync(join(dir, 'settings.json'), 'utf8');
    await expect(invoke(IPC.updateSettings, { effort: 'max', maxImageEdge: -1 })).rejects.toThrow(/Invalid settings/);
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe(before);
  });

  it('reset over IPC clears the conversation so the next request starts fresh', async () => {
    boot();
    await invoke(IPC.setApiKey, KEY);
    await invoke(IPC.ask, { question: 'one' });
    await vi.waitFor(() => expect(doneCount()).toBe(1));
    await invoke(IPC.reset);
    await invoke(IPC.ask, { question: 'two' });
    await vi.waitFor(() => expect(doneCount()).toBe(2));
    expect(mock.requests[1]!.body.messages).toHaveLength(1);
    expect(events).toContainEqual({ type: 'conversation-reset', reason: 'user' });
  });

  it('calls from an untrusted sender never reach the API or the disk', async () => {
    boot();
    const evil = (channel: string, ...args: unknown[]) =>
      Promise.resolve().then(() => handlers.get(channel)!({ trusted: false }, ...args));
    await expect(evil(IPC.setApiKey, KEY)).rejects.toThrow(/untrusted/i);
    await expect(evil(IPC.ask, { question: 'q' })).rejects.toThrow(/untrusted/i);
    listeners.get(IPC.listeningState)!({ trusted: false }, true);
    expect(readdirSync(dir)).toEqual([]);
    expect(mock.requests).toHaveLength(0);
  });
});

describe('IPC audio to transcript to API to session file', () => {
  const audio = (seconds: number, source: 'mic' | 'system') => ({
    source,
    samples: new Float32Array(16000 * seconds),
    startedAt: Date.now(),
  });

  it('heard speech is transcribed, sent with the next question once, and saved to the session file', async () => {
    boot();
    await invoke(IPC.setApiKey, KEY);
    await invoke(IPC.prepareTranscriber);
    send(IPC.listeningState, true);
    send(IPC.audioChunk, audio(1, 'system'));
    send(IPC.audioChunk, audio(2, 'mic'));
    await vi.waitFor(() => expect(events.filter((e) => e.type === 'transcript-line')).toHaveLength(2));

    await invoke(IPC.ask, { question: 'What should I say?' });
    await vi.waitFor(() => expect(doneCount()).toBe(1));
    const first = mock.requests[0]!.body.messages[0].content;
    expect(first[1].text).toBe(
      '<live_transcript>\n[Them] What is your price for the enterprise plan?\n[You] We can do twenty dollars a seat.\n</live_transcript>',
    );

    // A follow-up without new speech must not resend the same lines.
    await invoke(IPC.ask, { question: 'Shorter please' });
    await vi.waitFor(() => expect(doneCount()).toBe(2));
    const second = mock.requests[1]!.body.messages.at(-1).content;
    expect(JSON.stringify(second)).not.toContain('live_transcript');

    const [file] = readdirSync(join(dir, 'sessions'));
    const saved = readFileSync(join(dir, 'sessions', file!), 'utf8');
    expect(saved).toContain('Them:** What is your price for the enterprise plan?');
    expect(saved).toContain('You:** We can do twenty dollars a seat.');
    expect(saved).toContain('Asked: What should I say?');
    expect(saved).toContain('Hello from the mock.');
  });

  it('audio is ignored unless the page says it is listening', async () => {
    boot();
    await invoke(IPC.prepareTranscriber);
    send(IPC.audioChunk, audio(1, 'mic'));
    await new Promise((r) => setTimeout(r, 50));
    expect(events.filter((e) => e.type === 'transcript-line')).toHaveLength(0);
  });

  it('summarize sends the whole session and appends the summary to the session file', async () => {
    boot();
    await invoke(IPC.setApiKey, KEY);
    send(IPC.listeningState, true);
    send(IPC.audioChunk, audio(1, 'system'));
    await vi.waitFor(() => expect(events.filter((e) => e.type === 'transcript-line')).toHaveLength(1));

    await invoke(IPC.summarize);
    await vi.waitFor(() => expect(doneCount()).toBe(1));
    const body = mock.requests[0]!.body;
    expect(body.system).toMatch(/summar/i);
    expect(body.messages[0].content[0].text).toContain('[Them] What is your price for the enterprise plan?');

    const [file] = readdirSync(join(dir, 'sessions'));
    expect(readFileSync(join(dir, 'sessions', file!), 'utf8')).toMatch(/## Summary \(\d\d:\d\d\)\n\nHello from the mock\./);
  });

  it('with session saving off, nothing is written', async () => {
    boot();
    await invoke(IPC.setApiKey, KEY);
    await invoke(IPC.updateSettings, { saveSessions: false });
    send(IPC.listeningState, true);
    send(IPC.audioChunk, audio(1, 'system'));
    await vi.waitFor(() => expect(events.filter((e) => e.type === 'transcript-line')).toHaveLength(1));
    await invoke(IPC.ask, { question: 'q' });
    await vi.waitFor(() => expect(doneCount()).toBe(1));
    expect(readdirSync(dir)).not.toContain('sessions');
  });
});
