// Runs inside the transcription worker (an Electron utility process), so a slow
// model never blocks the window. Pure logic: the real Whisper pipeline is injected.

export type WorkerRequest =
  | { type: 'load'; model: string; cacheDir: string }
  | { type: 'transcribe'; id: number; samples: Float32Array; language?: string };

export type WorkerResponse =
  | { type: 'progress'; progress: number }
  | { type: 'ready' }
  | { type: 'load-error'; message: string }
  | { type: 'result'; id: number; text: string }
  | { type: 'error'; id: number; message: string };

export type AsrOutput = { text: string } | Array<{ text: string }>;
export type AsrPipeline = ((samples: Float32Array, options?: Record<string, unknown>) => Promise<AsrOutput>) & {
  /** Multilingual models only: which of the supported languages is being spoken. */
  detectLanguage?(samples: Float32Array): Promise<string>;
};
export type LoadPipeline = (
  model: string,
  opts: { cacheDir: string; onProgress(percent: number): void },
) => Promise<AsrPipeline>;

// Whisper "hears" these in silence or noise; on their own they are never real speech here.
const HALLUCINATIONS = [
  /^thanks? (you )?for watching[.!]*$/i,
  /^please subscribe[.!]*$/i,
  /^subtitles? by .*$/i,
  /^you[.!]?$/i, // base.en's favourite word for silence
  /^(देखने के लिए धन्यवाद|धन्यवाद दोस्तों|सब्सक्राइब करें|सबटाइटल.*)[.!।]*$/,
  /^[।|.…\-\s]*$/,
  /^(\.|…|-|\s)*$/,
];

export function cleanTranscript(raw: string): string {
  const text = raw
    .replace(/\[[^\]]*\]/g, ' ') // [BLANK_AUDIO], [Music], [संगीत]
    .replace(/\((?:music|silence|applause|laughs?|laughter|inaudible|noise)[^)]*\)/gi, ' ')
    .replace(/\*[^*]{1,30}\*/g, ' ') // *laughs*
    .replace(/[♪♫]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return HALLUCINATIONS.some((re) => re.test(text)) ? '' : text;
}

interface ProgressEvent {
  status: string;
  file?: string;
  loaded?: number;
  total?: number;
}

/** Turns transformers.js per-file download events into one overall whole percent. */
export function createProgressTracker(onProgress: (percent: number) => void) {
  const files = new Map<string, { loaded: number; total: number }>();
  let last = -1;
  return (event: ProgressEvent) => {
    if (event.status !== 'progress' || !event.file || typeof event.total !== 'number' || typeof event.loaded !== 'number') {
      return;
    }
    files.set(event.file, { loaded: event.loaded, total: event.total });
    let loaded = 0;
    let total = 0;
    for (const f of files.values()) {
      loaded += f.loaded;
      total += f.total;
    }
    if (total <= 0) return;
    const percent = Math.floor((loaded / total) * 100);
    if (percent !== last) {
      last = percent;
      onProgress(percent);
    }
  };
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Caps how many tokens Whisper may decode for a chunk. Dense Hindi is ~10 tokens per second,
 * so this leaves headroom, but a repetition loop on noise is cut off long before Whisper's 448 limit.
 */
export function maxNewTokensFor(sampleCount: number, sampleRate = 16_000): number {
  const seconds = sampleCount / sampleRate;
  return Math.min(440, Math.max(24, Math.ceil(seconds * 12) + 32));
}

export interface EngineOptions {
  now?: () => number;
  /** How long one language detection is trusted for the following chunks of the same conversation. */
  languageTtlMs?: number;
}

export function createEngine(loadPipeline: LoadPipeline, post: (msg: WorkerResponse) => void, engineOptions: EngineOptions = {}) {
  const now = engineOptions.now ?? Date.now;
  const languageTtlMs = engineOptions.languageTtlMs ?? 10_000;
  let detected: { language: string; at: number } | null = null;
  let model: string | null = null;
  let pipeline: AsrPipeline | null = null;
  let loading: Promise<void> | null = null;
  let queue: Promise<void> = Promise.resolve();

  const load = async (requested: string, cacheDir: string) => {
    if (pipeline && model === requested) {
      post({ type: 'ready' });
      return;
    }
    loading ??= (async () => {
      try {
        pipeline = await loadPipeline(requested, {
          cacheDir,
          onProgress: (progress) => post({ type: 'progress', progress }),
        });
        model = requested;
        detected = null;
        post({ type: 'ready' });
      } catch (err) {
        post({ type: 'load-error', message: messageOf(err) });
      } finally {
        loading = null;
      }
    })();
    await loading;
  };

  const transcribe = async (id: number, samples: Float32Array, language?: string) => {
    if (!pipeline) {
      post({ type: 'error', id, message: 'The speech model is not loaded yet.' });
      return;
    }
    try {
      // Multilingual models: always transcribe (never translate to English). English-only models reject both options.
      const multilingual = !!model && !model.endsWith('.en');
      // transformers.js assumes English when no language is given (and then *translates*), so detect it ourselves.
      // Detection costs a whole extra encoder pass (~1.5 s), so a recent result is reused for follow-up chunks.
      let spoken = language;
      if (multilingual && !spoken && pipeline.detectLanguage) {
        if (detected && now() - detected.at <= languageTtlMs) {
          spoken = detected.language;
        } else {
          try {
            spoken = await pipeline.detectLanguage(samples);
            detected = { language: spoken, at: now() };
          } catch {
            spoken = undefined;
            detected = null;
          }
        }
      }
      const base = { return_timestamps: false, max_new_tokens: maxNewTokensFor(samples.length) };
      const options = multilingual ? { ...base, task: 'transcribe', ...(spoken ? { language: spoken } : {}) } : base;
      const output = await pipeline(samples, options);
      const text = Array.isArray(output) ? output.map((o) => o.text).join(' ') : output.text;
      post({ type: 'result', id, text: cleanTranscript(text) });
    } catch (err) {
      post({ type: 'error', id, message: messageOf(err) });
    }
  };

  return {
    /** Requests run strictly one after another. */
    handle(msg: WorkerRequest): Promise<void> {
      queue = queue.then(() => (msg.type === 'load' ? load(msg.model, msg.cacheDir) : transcribe(msg.id, msg.samples, msg.language)));
      return queue;
    },
  };
}
