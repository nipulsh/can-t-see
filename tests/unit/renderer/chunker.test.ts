import { describe, expect, it } from 'vitest';
import { SpeechChunker } from '../../../src/renderer/audio/chunker';

const RATE = 16000;
const samplesFor = (ms: number) => Math.round((RATE * ms) / 1000);

/** Builds audio from [ms, amplitude] parts: amplitude 0 is silence, >0 is a 220 Hz tone. */
function audio(parts: Array<[number, number]>): Float32Array {
  const total = parts.reduce((n, [ms]) => n + samplesFor(ms), 0);
  const out = new Float32Array(total);
  let i = 0;
  for (const [ms, amp] of parts) {
    for (let k = 0; k < samplesFor(ms); k++, i++) out[i] = amp * Math.sin((2 * Math.PI * 220 * i) / RATE);
  }
  return out;
}

function setup() {
  const chunks: Array<{ samples: Float32Array; startedAt: number }> = [];
  const chunker = new SpeechChunker({
    sampleRate: RATE,
    now: () => 50_000,
    onChunk: (samples, startedAt) => chunks.push({ samples, startedAt }),
  });
  return { chunker, chunks };
}

const seconds = (c: { samples: Float32Array }) => c.samples.length / RATE;

describe('SpeechChunker', () => {
  it('emits one chunk per utterance, ended by a pause, with a little lead-in', () => {
    const { chunker, chunks } = setup();
    chunker.push(audio([[1000, 0], [1500, 0.3], [1200, 0]]));
    expect(chunks).toHaveLength(1);
    // 1.5 s of speech + up to 0.3 s lead-in + up to ~0.3 s of trailing pause.
    expect(seconds(chunks[0]!)).toBeGreaterThan(1.5);
    expect(seconds(chunks[0]!)).toBeLessThan(2.2);
    // Speech began ~1 s after the first sample; the chunk starts ~0.3 s earlier.
    expect(chunks[0]!.startedAt).toBeGreaterThanOrEqual(50_000 + 600);
    expect(chunks[0]!.startedAt).toBeLessThanOrEqual(50_000 + 1000);
  });

  it('two utterances separated by a pause become two chunks', () => {
    const { chunker, chunks } = setup();
    chunker.push(audio([[500, 0], [800, 0.3], [1000, 0], [900, 0.3], [1000, 0]]));
    expect(chunks).toHaveLength(2);
  });

  it('a short pause inside a sentence does not split it', () => {
    const { chunker, chunks } = setup();
    chunker.push(audio([[500, 0], [800, 0.3], [250, 0], [800, 0.3], [1000, 0]]));
    expect(chunks).toHaveLength(1);
  });

  it('ignores clicks and blips shorter than real speech', () => {
    const { chunker, chunks } = setup();
    chunker.push(audio([[500, 0], [90, 0.5], [1500, 0]]));
    expect(chunks).toHaveLength(0);
  });

  it('cuts very long non-stop speech into pieces of at most 12 s', () => {
    const { chunker, chunks } = setup();
    chunker.push(audio([[400, 0], [33_000, 0.3], [1000, 0]]));
    expect(chunks.length).toBe(3);
    for (const c of chunks) expect(seconds(c)).toBeLessThanOrEqual(12.01);
  });

  it('ends an utterance after a half-second pause (low latency)', () => {
    const { chunker, chunks } = setup();
    chunker.push(audio([[500, 0], [1000, 0.3], [600, 0]]));
    expect(chunks).toHaveLength(1);
  });

  it('once an utterance is long, a brief breath is enough to cut it, so words are not split mid-way', () => {
    const { chunker, chunks } = setup();
    chunker.push(audio([[500, 0], [8000, 0.3], [330, 0], [1000, 0.3]]));
    expect(chunks).toHaveLength(1);
    expect(seconds(chunks[0]!)).toBeLessThan(9.5);
  });

  it('a brief pause early in an utterance still does not split it', () => {
    const { chunker, chunks } = setup();
    chunker.push(audio([[500, 0], [2000, 0.3], [330, 0], [1000, 0.3], [1000, 0]]));
    expect(chunks).toHaveLength(1);
  });

  it('gives the same result however the audio is split into pushes', () => {
    const whole = setup();
    const pieces = setup();
    const signal = audio([[700, 0], [1200, 0.3], [1000, 0], [600, 0.25], [1000, 0]]);
    whole.chunker.push(signal);
    for (let i = 0; i < signal.length; i += 128) pieces.chunker.push(signal.subarray(i, i + 128));
    expect(pieces.chunks.map(seconds)).toEqual(whole.chunks.map(seconds));
    expect(pieces.chunks.map((c) => c.startedAt)).toEqual(whole.chunks.map((c) => c.startedAt));
  });

  it('adapts to steady background noise instead of treating it as speech', () => {
    const { chunker, chunks } = setup();
    const noise = new Float32Array(samplesFor(4000)).map(() => (Math.random() * 2 - 1) * 0.02);
    chunker.push(noise);
    expect(chunks).toHaveLength(0);
    chunker.push(audio([[1000, 0.3], [1000, 0]]));
    expect(chunks).toHaveLength(1);
  });

  it('catches speech that is already going when listening starts (common in meetings)', () => {
    const { chunker, chunks } = setup();
    chunker.push(audio([[2500, 0.3], [150, 0], [1500, 0.3], [1000, 0]]));
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    const total = chunks.reduce((n, c) => n + seconds(c), 0);
    expect(total).toBeGreaterThan(3);
  });

  it('flush() emits speech that is still in progress', () => {
    const { chunker, chunks } = setup();
    chunker.push(audio([[500, 0], [1000, 0.3]]));
    expect(chunks).toHaveLength(0);
    chunker.flush();
    expect(chunks).toHaveLength(1);
  });

  it('flush() with only silence emits nothing', () => {
    const { chunker, chunks } = setup();
    chunker.push(audio([[2000, 0]]));
    chunker.flush();
    expect(chunks).toHaveLength(0);
  });
});
