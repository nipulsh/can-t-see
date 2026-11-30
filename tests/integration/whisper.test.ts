import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createEngine, type WorkerResponse } from '../../src/main/transcription/engine';
import { loadWhisper } from '../../src/main/transcription/worker';
import { TRANSCRIPTION_MODELS } from '../../src/shared/types';
import { ensureSpeechWav, MODEL_CACHE, readWav16, SPEECH_SENTENCE, words } from '../helpers/speech';

// Engine -> transformers.js -> onnxruntime-node -> real Whisper model, on speech made by
// Windows' built-in voice. The model downloads once (~80 MB) into .cache/models.

async function loadedEngine() {
  const posted: WorkerResponse[] = [];
  const engine = createEngine(loadWhisper, (m) => posted.push(m));
  await engine.handle({ type: 'load', model: TRANSCRIPTION_MODELS['base.en'].id, cacheDir: MODEL_CACHE });
  return { engine, posted };
}

describe.runIf(process.platform === 'win32')('local Whisper transcription', () => {
  it('loads the model and transcribes real speech accurately', async () => {
    const { engine, posted } = await loadedEngine();
    expect(posted.at(-1)).toEqual({ type: 'ready' });

    const started = Date.now();
    await engine.handle({ type: 'transcribe', id: 1, samples: readWav16(ensureSpeechWav()) });
    const elapsed = Date.now() - started;

    const result = posted.at(-1) as Extract<WorkerResponse, { type: 'result' }>;
    expect(result.type).toBe('result');
    const heard = words(result.text);
    const expected = words(SPEECH_SENTENCE);
    expect(expected.filter((w) => heard.includes(w)).length / expected.length).toBeGreaterThan(0.85);
    expect(elapsed).toBeLessThan(15_000);
  }, 300_000);

  it('returns nothing for silence instead of inventing words', async () => {
    const { engine, posted } = await loadedEngine();
    await engine.handle({ type: 'transcribe', id: 2, samples: new Float32Array(16000 * 2) });
    expect(posted.at(-1)).toEqual({ type: 'result', id: 2, text: '' });
  }, 300_000);
});

// Real Hindi speech (Google FLEURS, hi_in): .cache/hindi-src.wav with its text in .cache/hindi.txt.
const HINDI_WAV = resolve('.cache/hindi-src.wav');
const HINDI_TEXT = resolve('.cache/hindi.txt');

describe.runIf(existsSync(HINDI_WAV) && existsSync(HINDI_TEXT))('local Whisper in Hindi', () => {
  const expected = () => readFileSync(HINDI_TEXT, 'utf8').replace(/[।.,?!]/g, '').split(/\s+/).filter(Boolean);

  async function transcribeHindi(language?: string) {
    const posted: WorkerResponse[] = [];
    const engine = createEngine(loadWhisper, (m) => posted.push(m));
    await engine.handle({ type: 'load', model: TRANSCRIPTION_MODELS.small.id, cacheDir: MODEL_CACHE });
    expect(posted.at(-1)).toEqual({ type: 'ready' });
    await engine.handle({ type: 'transcribe', id: 1, samples: readWav16(HINDI_WAV), language });
    return (posted.at(-1) as Extract<WorkerResponse, { type: 'result' }>).text;
  }

  const devanagariShare = (text: string) => (text.match(/[\u0900-\u097F]/g) ?? []).length / text.replace(/\s/g, '').length;

  it('transcribes Hindi speech into Devanagari, with most words right', async () => {
    const text = await transcribeHindi('hindi');
    expect(devanagariShare(text)).toBeGreaterThan(0.8);
    const heard = new Set(text.replace(/[।.,?!]/g, '').split(/\s+/));
    const exp = expected();
    expect(exp.filter((w) => heard.has(w)).length / exp.length).toBeGreaterThan(0.5);
  }, 900_000);

  it('detects Hindi by itself when no language is given', async () => {
    expect(devanagariShare(await transcribeHindi())).toBeGreaterThan(0.8);
  }, 900_000);
});
