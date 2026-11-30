import { describe, expect, it, vi } from 'vitest';
import {
  cleanTranscript,
  createEngine,
  createProgressTracker,
  maxNewTokensFor,
  type AsrPipeline,
  type WorkerResponse,
} from '../../../src/main/transcription/engine';

describe('cleanTranscript', () => {
  it.each([
    [' Hello there. ', 'Hello there.'],
    ['[BLANK_AUDIO]', ''],
    ['(music) We should ship it. [Music]', 'We should ship it.'],
    ['*laughs* okay', 'okay'],
    ['♪ ♪', ''],
    ['  ...  ', ''],
    [' Thanks for watching!', ''],
    ['Thank you for watching.', ''],
    ['Please subscribe.', ''],
    ['Thank you.', 'Thank you.'],
    ['नमस्ते, आप कैसे हैं?', 'नमस्ते, आप कैसे हैं?'],
    ['देखने के लिए धन्यवाद', ''],
    ['[संगीत] ठीक है', 'ठीक है'],
    ['।', ''],
    // Real Whisper base.en output for 2 s of pure silence (found by the integration test):
    [' you', ''],
    ['You.', ''],
    ['you know what, fine', 'you know what, fine'],
    ['so   many\n spaces', 'so many spaces'],
  ])('%j -> %j', (input, expected) => {
    expect(cleanTranscript(input)).toBe(expected);
  });
});

describe('createProgressTracker', () => {
  it('reports overall download progress across files as a whole percent, without repeats', () => {
    const seen: number[] = [];
    const track = createProgressTracker((p) => seen.push(p));
    track({ status: 'initiate', file: 'a.onnx' });
    track({ status: 'progress', file: 'a.onnx', loaded: 50, total: 100 });
    track({ status: 'progress', file: 'b.onnx', loaded: 0, total: 300 });
    track({ status: 'progress', file: 'b.onnx', loaded: 0, total: 300 });
    track({ status: 'progress', file: 'a.onnx', loaded: 100, total: 100 });
    track({ status: 'done', file: 'a.onnx' });
    track({ status: 'progress', file: 'b.onnx', loaded: 300, total: 300 });
    expect(seen).toEqual([50, 12, 25, 100]);
  });

  it('ignores events without sizes', () => {
    const seen: number[] = [];
    const track = createProgressTracker((p) => seen.push(p));
    track({ status: 'ready' });
    track({ status: 'progress', file: 'x' });
    expect(seen).toEqual([]);
  });
});

function setup(pipelineImpl: AsrPipeline = async () => ({ text: ' hello world ' })) {
  const posted: WorkerResponse[] = [];
  const pipeline = vi.fn(pipelineImpl);
  const load = vi.fn(async (_model: string, opts: { onProgress(p: number): void }) => {
    opts.onProgress(40);
    return pipeline;
  });
  const engine = createEngine(load, (m) => posted.push(m));
  return { engine, posted, load, pipeline };
}

describe('createEngine', () => {
  it('loads the model, relays progress and says when it is ready', async () => {
    const { engine, posted, load } = setup();
    await engine.handle({ type: 'load', model: 'onnx-community/whisper-base.en', cacheDir: 'C:/cache' });
    expect(load).toHaveBeenCalledWith('onnx-community/whisper-base.en', expect.objectContaining({ cacheDir: 'C:/cache' }));
    expect(posted).toEqual([{ type: 'progress', progress: 40 }, { type: 'ready' }]);
  });

  it('does not reload a model that is already loaded', async () => {
    const { engine, posted, load } = setup();
    await engine.handle({ type: 'load', model: 'm', cacheDir: 'c' });
    await engine.handle({ type: 'load', model: 'm', cacheDir: 'c' });
    expect(load).toHaveBeenCalledTimes(1);
    expect(posted.filter((m) => m.type === 'ready')).toHaveLength(2);
  });

  it('reports a load failure', async () => {
    const posted: WorkerResponse[] = [];
    const engine = createEngine(async () => {
      throw new Error('fetch failed');
    }, (m) => posted.push(m));
    await engine.handle({ type: 'load', model: 'm', cacheDir: 'c' });
    expect(posted).toEqual([{ type: 'load-error', message: 'fetch failed' }]);
  });

  it('transcribes and cleans the text', async () => {
    const { engine, posted, pipeline } = setup();
    await engine.handle({ type: 'load', model: 'm', cacheDir: 'c' });
    const samples = new Float32Array(16000);
    await engine.handle({ type: 'transcribe', id: 7, samples });
    expect(pipeline).toHaveBeenCalledWith(samples, expect.anything());
    expect(posted.at(-1)).toEqual({ type: 'result', id: 7, text: 'hello world' });
  });

  it('tells a multilingual model which language to transcribe (and never to translate)', async () => {
    const { engine, pipeline } = setup();
    await engine.handle({ type: 'load', model: 'm', cacheDir: 'c' });
    await engine.handle({ type: 'transcribe', id: 1, samples: new Float32Array(10), language: 'hindi' });
    expect(pipeline).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ language: 'hindi', task: 'transcribe' }));
  });

  it('with no language, lets the model detect it, still as a transcription', async () => {
    const { engine, pipeline } = setup();
    await engine.handle({ type: 'load', model: 'm', cacheDir: 'c' });
    await engine.handle({ type: 'transcribe', id: 1, samples: new Float32Array(10) });
    const options = pipeline.mock.calls.at(-1)![1] as Record<string, unknown>;
    expect(options).not.toHaveProperty('language');
    expect(options).toMatchObject({ task: 'transcribe' });
  });

  describe('automatic language detection', () => {
    function withDetector(detect: (samples: Float32Array) => Promise<string>) {
      const posted: WorkerResponse[] = [];
      const run = vi.fn(async (_samples: Float32Array, _options?: Record<string, unknown>) => ({ text: 'x' }));
      const pipeline = Object.assign(run, { detectLanguage: vi.fn(detect) });
      let clock = 0;
      const engine = createEngine(async () => pipeline, (m) => posted.push(m), { now: () => clock, languageTtlMs: 20_000 });
      return { engine, run, detect: pipeline.detectLanguage, posted, advance: (ms: number) => (clock += ms) };
    }

    const SMALL = 'onnx-community/whisper-small';
    const chunk = () => new Float32Array(10);

    it('reuses a recent detection instead of paying for another encoder pass', async () => {
      const { engine, run, detect } = withDetector(async () => 'hindi');
      await engine.handle({ type: 'load', model: SMALL, cacheDir: 'c' });
      await engine.handle({ type: 'transcribe', id: 1, samples: chunk() });
      await engine.handle({ type: 'transcribe', id: 2, samples: chunk() });
      expect(detect).toHaveBeenCalledTimes(1);
      expect(run).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ language: 'hindi' }));
    });

    it('detects again once the cached language is stale, so a language switch is noticed', async () => {
      let heard = 'hindi';
      const { engine, run, detect, advance } = withDetector(async () => heard);
      await engine.handle({ type: 'load', model: SMALL, cacheDir: 'c' });
      await engine.handle({ type: 'transcribe', id: 1, samples: chunk() });
      heard = 'english';
      advance(20_001);
      await engine.handle({ type: 'transcribe', id: 2, samples: chunk() });
      expect(detect).toHaveBeenCalledTimes(2);
      expect(run).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ language: 'english' }));
    });

    it('does not cache a failed detection', async () => {
      let fail = true;
      const { engine, detect } = withDetector(async () => {
        if (fail) throw new Error('x');
        return 'hindi';
      });
      await engine.handle({ type: 'load', model: SMALL, cacheDir: 'c' });
      await engine.handle({ type: 'transcribe', id: 1, samples: chunk() });
      fail = false;
      await engine.handle({ type: 'transcribe', id: 2, samples: chunk() });
      expect(detect).toHaveBeenCalledTimes(2);
    });

    it('forgets the cached language when another model is loaded', async () => {
      const { engine, detect } = withDetector(async () => 'hindi');
      await engine.handle({ type: 'load', model: SMALL, cacheDir: 'c' });
      await engine.handle({ type: 'transcribe', id: 1, samples: chunk() });
      await engine.handle({ type: 'load', model: 'onnx-community/whisper-base', cacheDir: 'c' });
      await engine.handle({ type: 'transcribe', id: 2, samples: chunk() });
      expect(detect).toHaveBeenCalledTimes(2);
    });

    it('detects the language when none is given, and transcribes in it', async () => {
      const { engine, run, detect } = withDetector(async () => 'hindi');
      await engine.handle({ type: 'load', model: 'onnx-community/whisper-small', cacheDir: 'c' });
      const samples = new Float32Array(100);
      await engine.handle({ type: 'transcribe', id: 1, samples });
      expect(detect).toHaveBeenCalledWith(samples);
      expect(run).toHaveBeenLastCalledWith(samples, expect.objectContaining({ language: 'hindi', task: 'transcribe' }));
    });

    it('does not detect when a language is fixed', async () => {
      const { engine, run, detect } = withDetector(async () => 'english');
      await engine.handle({ type: 'load', model: 'onnx-community/whisper-small', cacheDir: 'c' });
      await engine.handle({ type: 'transcribe', id: 1, samples: new Float32Array(10), language: 'hindi' });
      expect(detect).not.toHaveBeenCalled();
      expect(run).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ language: 'hindi' }));
    });

    it('never detects or passes options for English-only models', async () => {
      const { engine, run, detect } = withDetector(async () => 'hindi');
      await engine.handle({ type: 'load', model: 'onnx-community/whisper-base.en', cacheDir: 'c' });
      await engine.handle({ type: 'transcribe', id: 1, samples: new Float32Array(10) });
      expect(detect).not.toHaveBeenCalled();
      expect((run.mock.calls.at(-1) as unknown as [unknown, Record<string, unknown>])[1]).toMatchObject({ return_timestamps: false });
      expect(run.mock.calls.at(-1)![1]).not.toHaveProperty('language');
      expect(run.mock.calls.at(-1)![1]).not.toHaveProperty('task');
    });

    it('still transcribes (without a language) if detection fails', async () => {
      const { engine, run, posted } = withDetector(async () => {
        throw new Error('detector broke');
      });
      await engine.handle({ type: 'load', model: 'onnx-community/whisper-small', cacheDir: 'c' });
      await engine.handle({ type: 'transcribe', id: 1, samples: new Float32Array(10) });
      expect((run.mock.calls.at(-1) as unknown as [unknown, Record<string, unknown>])[1]).not.toHaveProperty('language');
      expect(posted.at(-1)).toEqual({ type: 'result', id: 1, text: 'x' });
    });
  });

  it('accepts array-shaped pipeline output', async () => {
    const { engine, posted } = setup(async () => [{ text: 'a' }, { text: 'b' }]);
    await engine.handle({ type: 'load', model: 'm', cacheDir: 'c' });
    await engine.handle({ type: 'transcribe', id: 1, samples: new Float32Array(10) });
    expect(posted.at(-1)).toEqual({ type: 'result', id: 1, text: 'a b' });
  });

  it('refuses to transcribe before a model is loaded', async () => {
    const { engine, posted } = setup();
    await engine.handle({ type: 'transcribe', id: 1, samples: new Float32Array(10) });
    expect(posted).toEqual([{ type: 'error', id: 1, message: expect.stringMatching(/not loaded/i) }]);
  });

  it('reports a failed transcription for that chunk only', async () => {
    let calls = 0;
    const { engine, posted } = setup(async () => {
      calls += 1;
      if (calls === 1) throw new Error('bad audio');
      return { text: 'fine' };
    });
    await engine.handle({ type: 'load', model: 'm', cacheDir: 'c' });
    await engine.handle({ type: 'transcribe', id: 1, samples: new Float32Array(10) });
    await engine.handle({ type: 'transcribe', id: 2, samples: new Float32Array(10) });
    expect(posted.slice(-2)).toEqual([
      { type: 'error', id: 1, message: 'bad audio' },
      { type: 'result', id: 2, text: 'fine' },
    ]);
  });
});

describe('maxNewTokensFor', () => {
  it('scales with audio length so a runaway decode is cut short, within sane bounds', () => {
    expect(maxNewTokensFor(16000 * 1)).toBeLessThan(maxNewTokensFor(16000 * 10));
    expect(maxNewTokensFor(16000 * 10)).toBeGreaterThanOrEqual(100); // dense Hindi needs many tokens per second
    expect(maxNewTokensFor(0)).toBeGreaterThanOrEqual(24);
    expect(maxNewTokensFor(16000 * 600)).toBe(440);
  });

  it('is passed to the pipeline', async () => {
    const { engine, pipeline } = setup();
    await engine.handle({ type: 'load', model: 'm', cacheDir: 'c' });
    await engine.handle({ type: 'transcribe', id: 1, samples: new Float32Array(16000 * 5) });
    expect(pipeline.mock.calls.at(-1)![1]).toMatchObject({ max_new_tokens: maxNewTokensFor(16000 * 5) });
  });
});
