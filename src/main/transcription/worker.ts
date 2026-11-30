// Entry point of the transcription utility process (built to out/main/transcriber.js).
// Runs Whisper locally with transformers.js + onnxruntime-node. Audio never leaves the PC.
import { createEngine, createProgressTracker, type AsrPipeline, type LoadPipeline, type WorkerRequest } from './engine';

interface ParentPort {
  on(event: 'message', listener: (e: { data: WorkerRequest }) => void): void;
  postMessage(message: unknown): void;
}

export const loadWhisper: LoadPipeline = async (model, { cacheDir, onProgress }) => {
  const { pipeline, env, Tensor } = await import('@huggingface/transformers');
  const tensor = Tensor as unknown as new (type: string, data: BigInt64Array, dims: number[]) => unknown;
  env.cacheDir = cacheDir;
  env.allowLocalModels = false;
  const asr = await pipeline('automatic-speech-recognition', model, {
    dtype: 'q8',
    device: 'cpu',
    progress_callback: createProgressTracker(onProgress) as never,
  });
  return Object.assign(asr as unknown as AsrPipeline, {
    detectLanguage: (samples: Float32Array) => detectEnglishOrHindi(asr, tensor, samples),
  });
};

interface WhisperInternals {
  tokenizer: { encode(text: string, options: { add_special_tokens: boolean }): number[] };
  processor(audio: Float32Array): Promise<{ input_features: unknown }>;
  model(inputs: Record<string, unknown>): Promise<{ logits: { data: Float32Array } }>;
}

/**
 * Whisper predicts the spoken language as the first token it decodes. Reading that
 * prediction is cheap, and comparing only English against Hindi stops Hindi being
 * mistaken for Urdu (they sound alike).
 */
export async function detectEnglishOrHindi(
  asr: unknown,
  Tensor: new (type: string, data: BigInt64Array, dims: number[]) => unknown,
  samples: Float32Array,
): Promise<'english' | 'hindi'> {
  const whisper = asr as WhisperInternals;
  const { tokenizer } = whisper;
  const id = (token: string) => tokenizer.encode(token, { add_special_tokens: false })[0]!;
  const { input_features } = await whisper.processor(samples);
  const start = new Tensor('int64', BigInt64Array.from([BigInt(id('<|startoftranscript|>'))]), [1, 1]);
  const { logits } = await whisper.model({ input_features, decoder_input_ids: start });
  return logits.data[id('<|hi|>')]! > logits.data[id('<|en|>')]! ? 'hindi' : 'english';
}

const port = (process as unknown as { parentPort?: ParentPort }).parentPort;
if (port) {
  const engine = createEngine(loadWhisper, (msg) => port.postMessage(msg));
  port.on('message', (e) => void engine.handle(e.data));
}
