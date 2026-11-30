import { describe, expect, it, vi } from 'vitest';
import { Transcriber, type WorkerHandle } from '../../../src/main/transcription/transcriber';
import type { WorkerRequest, WorkerResponse } from '../../../src/main/transcription/engine';
import type { AudioChunk, TranscriberStatus, TranscriptionModel } from '../../../src/shared/types';

function fakeWorker() {
  const sent: WorkerRequest[] = [];
  const listeners: { message?: (m: WorkerResponse) => void; exit?: (code: number) => void } = {};
  const handle: WorkerHandle = {
    postMessage: (m) => void sent.push(m),
    on: ((event: 'message' | 'exit', cb: never) => {
      listeners[event] = cb;
    }) as WorkerHandle['on'],
    kill: vi.fn(),
  };
  return {
    handle,
    sent,
    reply: (m: WorkerResponse) => listeners.message!(m),
    exit: (code = 1) => listeners.exit!(code),
  };
}

type Lang = 'auto' | 'english' | 'hindi';
function setup(opts: { maxPending?: number; language?: Lang } = {}) {
  const workers: ReturnType<typeof fakeWorker>[] = [];
  const statuses: TranscriberStatus[] = [];
  const texts: Array<[string, string, number]> = [];
  const dropped: number[] = [];
  let model: TranscriptionModel = 'base.en';
  let language: Lang = opts.language ?? 'english';
  const t = new Transcriber({
    spawn: () => {
      const w = fakeWorker();
      workers.push(w);
      return w.handle;
    },
    cacheDir: 'C:/models',
    getModel: () => model,
    getLanguage: () => language,
    onStatus: (s) => statuses.push(s),
    onText: (source, text, at) => texts.push([source, text, at]),
    onDropped: (n) => dropped.push(n),
    maxPending: opts.maxPending ?? 3,
  });
  return { t, workers, statuses, texts, dropped, setModel: (m: TranscriptionModel) => (model = m), setLanguage: (l: Lang) => (language = l) };
}

const chunk = (source: AudioChunk['source'] = 'mic', startedAt = 1): AudioChunk => ({
  source,
  samples: new Float32Array(1600),
  startedAt,
});

describe('Transcriber', () => {
  it('prepare() starts the worker, loads the chosen model and resolves when ready', async () => {
    const { t, workers, statuses } = setup();
    const ready = t.prepare();
    expect(workers).toHaveLength(1);
    expect(workers[0]!.sent).toEqual([{ type: 'load', model: 'onnx-community/whisper-base.en', cacheDir: 'C:/models' }]);
    workers[0]!.reply({ type: 'progress', progress: 30 });
    workers[0]!.reply({ type: 'ready' });
    await expect(ready).resolves.toBeUndefined();
    expect(statuses).toEqual([
      { status: 'loading', progress: 0 },
      { status: 'loading', progress: 30 },
      { status: 'ready' },
    ]);
  });

  it('prepare() rejects with the load error', async () => {
    const { t, workers, statuses } = setup();
    const ready = t.prepare();
    workers[0]!.reply({ type: 'load-error', message: 'fetch failed' });
    await expect(ready).rejects.toThrow(/fetch failed/);
    expect(statuses.at(-1)).toEqual({ status: 'error', message: expect.stringContaining('fetch failed') });
  });

  it('calling prepare() twice while loading sends one load', () => {
    const { t, workers } = setup();
    void t.prepare();
    void t.prepare();
    expect(workers[0]!.sent).toHaveLength(1);
  });

  it('queues audio until ready, then transcribes one chunk at a time in order', async () => {
    const { t, workers, texts } = setup();
    t.push(chunk('mic', 10));
    t.push(chunk('system', 20));
    const w = workers[0]!;
    expect(w.sent.map((m) => m.type)).toEqual(['load']);
    w.reply({ type: 'ready' });
    await Promise.resolve();
    expect(w.sent.map((m) => m.type)).toEqual(['load', 'transcribe']);
    const first = w.sent[1] as Extract<WorkerRequest, { type: 'transcribe' }>;
    w.reply({ type: 'result', id: first.id, text: 'hello' });
    const second = w.sent[2] as Extract<WorkerRequest, { type: 'transcribe' }>;
    expect(second.type).toBe('transcribe');
    w.reply({ type: 'result', id: second.id, text: '' });
    expect(texts).toEqual([['mic', 'hello', 10]]);
  });

  it('drops the oldest waiting chunks when transcription falls behind', async () => {
    const { t, workers, dropped } = setup({ maxPending: 2 });
    for (let i = 0; i < 5; i++) t.push(chunk('mic', i));
    expect(dropped).toEqual([1, 1, 1]);
    workers[0]!.reply({ type: 'ready' });
    await Promise.resolve();
    const sent = workers[0]!.sent[1] as Extract<WorkerRequest, { type: 'transcribe' }>;
    expect(sent.samples).toBeInstanceOf(Float32Array);
  });

  it('keeps going after one chunk fails', async () => {
    const { t, workers, texts } = setup();
    t.push(chunk('mic', 1));
    t.push(chunk('mic', 2));
    const w = workers[0]!;
    w.reply({ type: 'ready' });
    await Promise.resolve();
    w.reply({ type: 'error', id: (w.sent[1] as { id: number }).id, message: 'bad' });
    w.reply({ type: 'result', id: (w.sent[2] as { id: number }).id, text: 'ok' });
    expect(texts).toEqual([['mic', 'ok', 2]]);
  });

  it('a crashed worker is reported and replaced on the next use', async () => {
    const { t, workers, statuses } = setup();
    const ready = t.prepare();
    workers[0]!.exit(3);
    await expect(ready).rejects.toThrow();
    expect(statuses.at(-1)).toMatchObject({ status: 'error' });
    void t.prepare();
    expect(workers).toHaveLength(2);
  });

  it('reloads when the model setting changes', async () => {
    const { t, workers, setModel } = setup();
    const ready = t.prepare();
    workers[0]!.reply({ type: 'ready' });
    await ready;
    setModel('small.en');
    void t.prepare();
    expect(workers[0]!.sent.at(-1)).toEqual({ type: 'load', model: 'onnx-community/whisper-small.en', cacheDir: 'C:/models' });
  });

  it('Hindi with an English-only model setting loads the multilingual model instead', () => {
    const { t, workers } = setup({ language: 'hindi' });
    void t.prepare();
    expect(workers[0]!.sent[0]).toEqual({ type: 'load', model: 'onnx-community/whisper-small', cacheDir: 'C:/models' });
  });

  it('sends the chosen language with each chunk of a multilingual model', async () => {
    const { t, workers } = setup({ language: 'hindi' });
    t.push(chunk());
    workers[0]!.reply({ type: 'ready' });
    await Promise.resolve();
    expect(workers[0]!.sent[1]).toMatchObject({ type: 'transcribe', language: 'hindi' });
  });

  it('sends no language for automatic detection or an English-only model', async () => {
    const auto = setup({ language: 'auto' });
    auto.t.push(chunk());
    auto.workers[0]!.reply({ type: 'ready' });
    await Promise.resolve();
    expect(auto.workers[0]!.sent[1]).not.toHaveProperty('language');

    const english = setup({ language: 'english' });
    english.t.push(chunk());
    english.workers[0]!.reply({ type: 'ready' });
    await Promise.resolve();
    expect(english.workers[0]!.sent[1]).not.toHaveProperty('language');
  });

  it('reloads when only the language change swaps the effective model', async () => {
    const { t, workers, setLanguage } = setup({ language: 'english' });
    const ready = t.prepare();
    workers[0]!.reply({ type: 'ready' });
    await ready;
    setLanguage('hindi');
    void t.prepare();
    expect(workers[0]!.sent.at(-1)).toEqual({ type: 'load', model: 'onnx-community/whisper-small', cacheDir: 'C:/models' });
  });

  it('stop() kills the worker and forgets queued audio', () => {
    const { t, workers } = setup();
    t.push(chunk());
    t.stop();
    expect(workers[0]!.handle.kill).toHaveBeenCalled();
  });
});
