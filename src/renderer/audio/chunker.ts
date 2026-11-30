/**
 * Splits a live 16 kHz mono stream into utterances for Whisper, using a simple
 * energy-based voice detector with an adaptive noise floor. Pure logic, no browser APIs.
 */
export interface ChunkerOptions {
  sampleRate: number;
  onChunk(samples: Float32Array, startedAt: number): void;
  now?: () => number;
  /** Quietest level that can count as speech (RMS). */
  minThreshold?: number;
  /** A pause this long ends an utterance. */
  silenceMs?: number;
  /** Once an utterance is this long, a shorter pause (a breath) is enough to end it, instead of cutting mid-word at the max. */
  longUtteranceMs?: number;
  longUtteranceSilenceMs?: number;
  /** Utterances are cut at this length so captions keep flowing during long monologues. */
  maxChunkMs?: number;
  /** Less voiced audio than this is treated as a click, not speech. */
  minSpeechMs?: number;
  prerollMs?: number;
  /** The first moments are used only to learn the background noise level. */
  calibrationMs?: number;
}

const FRAME_MS = 30;
const TRAILING_KEEP_MS = 200;
// Background noise is never assumed louder than this, so normal speech always clears the bar.
const MAX_FLOOR = 0.02;

export class SpeechChunker {
  private readonly frame: number;
  private readonly opts: Required<Omit<ChunkerOptions, 'now' | 'onChunk'>>;
  private pending = new Float32Array(0);
  private t0: number | null = null;
  private framesSeen = 0;

  private floor = 0;
  private calibrationFrames = 0;

  private preroll: Float32Array[] = [];
  private segment: Float32Array[] = [];
  private segmentStartFrame = 0;
  private inSpeech = false;
  private voicedFrames = 0;
  private silentFrames = 0;
  private loudStreak = 0;

  constructor(private readonly options: ChunkerOptions) {
    this.opts = {
      sampleRate: options.sampleRate,
      minThreshold: options.minThreshold ?? 0.01,
      silenceMs: options.silenceMs ?? 500,
      longUtteranceMs: options.longUtteranceMs ?? 7_000,
      longUtteranceSilenceMs: options.longUtteranceSilenceMs ?? 300,
      maxChunkMs: options.maxChunkMs ?? 12_000,
      minSpeechMs: options.minSpeechMs ?? 300,
      prerollMs: options.prerollMs ?? 300,
      calibrationMs: options.calibrationMs ?? 300,
    };
    this.frame = Math.round((options.sampleRate * FRAME_MS) / 1000);
  }

  push(samples: Float32Array): void {
    if (this.t0 === null) this.t0 = (this.options.now ?? Date.now)();
    const data = new Float32Array(this.pending.length + samples.length);
    data.set(this.pending);
    data.set(samples, this.pending.length);
    let offset = 0;
    for (; offset + this.frame <= data.length; offset += this.frame) {
      this.processFrame(data.slice(offset, offset + this.frame));
    }
    this.pending = data.slice(offset);
  }

  flush(): void {
    if (this.inSpeech) this.endSegment();
    this.pending = new Float32Array(0);
  }

  private framesFor(ms: number): number {
    return Math.max(1, Math.round(ms / FRAME_MS));
  }

  private processFrame(frame: Float32Array): void {
    const index = this.framesSeen++;
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i]! * frame[i]!;
    const rms = Math.sqrt(sum / frame.length);

    if (index < this.framesFor(this.opts.calibrationMs)) {
      // The quietest frame, not the average: someone may already be talking when listening starts.
      this.floor = this.calibrationFrames === 0 ? rms : Math.min(this.floor, rms);
      this.calibrationFrames += 1;
      this.floor = Math.min(this.floor, MAX_FLOOR);
      this.remember(frame);
      return;
    }

    const threshold = Math.max(this.opts.minThreshold, this.floor * 3);

    if (!this.inSpeech) {
      this.loudStreak = rms > threshold ? this.loudStreak + 1 : 0;
      if (this.loudStreak >= 2) {
        // Speech confirmed: start the segment with the lead-in (which already holds the first loud frame).
        this.inSpeech = true;
        this.segment = [...this.preroll, frame];
        this.segmentStartFrame = index - this.preroll.length;
        this.preroll = [];
        this.voicedFrames = 2;
        this.silentFrames = 0;
        return;
      }
      if (rms <= threshold) this.floor = Math.min(MAX_FLOOR, this.floor * 0.95 + rms * 0.05);
      this.remember(frame);
      return;
    }

    this.segment.push(frame);
    if (rms > threshold * 0.6) {
      this.voicedFrames += 1;
      this.silentFrames = 0;
    } else {
      this.silentFrames += 1;
    }

    const long = this.segment.length >= this.framesFor(this.opts.longUtteranceMs);
    const pauseMs = long ? this.opts.longUtteranceSilenceMs : this.opts.silenceMs;
    if (this.silentFrames >= this.framesFor(pauseMs)) {
      this.endSegment();
    } else if (this.segment.length >= this.framesFor(this.opts.maxChunkMs)) {
      this.endSegment();
      // Still talking: carry straight on into a new segment, no lead-in needed.
      this.inSpeech = true;
      this.segment = [];
      this.segmentStartFrame = index + 1;
      this.voicedFrames = 0;
      this.silentFrames = 0;
    }
  }

  private remember(frame: Float32Array): void {
    this.preroll.push(frame);
    const keep = this.framesFor(this.opts.prerollMs);
    if (this.preroll.length > keep) this.preroll.shift();
  }

  private endSegment(): void {
    const trailingKeep = this.framesFor(TRAILING_KEEP_MS);
    const drop = Math.max(0, this.silentFrames - trailingKeep);
    const frames = drop > 0 ? this.segment.slice(0, this.segment.length - drop) : this.segment;
    const voicedMs = this.voicedFrames * FRAME_MS;
    const startFrame = this.segmentStartFrame;

    this.inSpeech = false;
    this.segment = [];
    this.preroll = [];
    this.loudStreak = 0;
    this.silentFrames = 0;
    this.voicedFrames = 0;

    if (voicedMs < this.opts.minSpeechMs || frames.length === 0) return;
    const out = new Float32Array(frames.length * this.frame);
    frames.forEach((f, i) => out.set(f, i * this.frame));
    const startedAt = (this.t0 ?? 0) + Math.round((startFrame * this.frame * 1000) / this.opts.sampleRate);
    this.options.onChunk(out, startedAt);
  }
}
