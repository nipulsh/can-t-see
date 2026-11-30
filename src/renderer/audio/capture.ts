import { AUDIO_SAMPLE_RATE, type AudioChunk, type AudioSource } from '../../shared/types';
import { SpeechChunker } from './chunker';

export interface AudioCaptureHandle {
  stop(): void;
  sources: AudioSource[];
}

export type StartAudioCapture = (opts: {
  mic: boolean;
  system: boolean;
  onChunk(chunk: AudioChunk): void;
  onWarning(message: string): void;
}) => Promise<AudioCaptureHandle>;

/** Explains a getUserMedia/getDisplayMedia failure in words a user can act on. */
export function describeCaptureError(err: unknown, source: AudioSource): string {
  const name = (err as { name?: string } | null)?.name;
  if (source === 'mic') {
    if (name === 'NotAllowedError') {
      return "Microphone access is blocked. In Windows Settings → Privacy & security → Microphone, turn on \"Let desktop apps access your microphone\".";
    }
    if (name === 'NotFoundError') return 'No microphone was found. Plug one in, or turn off the microphone in Settings.';
    if (name === 'NotReadableError') return 'The microphone is busy or failed to start. Close other apps using it and try again.';
    return `Couldn't start the microphone: ${(err as Error)?.message ?? err}`;
  }
  return `Couldn't capture the computer's audio: ${(err as Error)?.message ?? err}`;
}

/**
 * Real capture: microphone via getUserMedia, computer audio via getDisplayMedia
 * (the main process answers with Windows loopback audio). Both are resampled to
 * 16 kHz mono by the AudioContext and split into utterances by SpeechChunker.
 */
export const startAudioCapture: StartAudioCapture = async ({ mic, system, onChunk, onWarning }) => {
  const streams: MediaStream[] = [];
  const sources: AudioSource[] = [];
  const context = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE });
  const chunkers: SpeechChunker[] = [];

  const stopAll = () => {
    chunkers.forEach((c) => c.flush());
    streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    void context.close().catch(() => {});
  };

  try {
    await context.audioWorklet.addModule(new URL('./pcm-worklet.js', document.baseURI).href);

    const attach = (stream: MediaStream, source: AudioSource) => {
      const input = context.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(context, 'pcm-capture');
      const chunker = new SpeechChunker({
        sampleRate: AUDIO_SAMPLE_RATE,
        onChunk: (samples, startedAt) => onChunk({ source, samples, startedAt }),
      });
      chunkers.push(chunker);
      node.port.onmessage = (e: MessageEvent<Float32Array>) => chunker.push(e.data);
      input.connect(node);
      node.connect(context.destination); // keeps the graph running; the node outputs silence
      sources.push(source);
    };

    if (mic) {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      streams.push(stream);
      attach(stream, 'mic');
    }

    if (system) {
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
        stream.getVideoTracks().forEach((t) => t.stop()); // we only want the sound
        streams.push(stream);
        if (stream.getAudioTracks().length === 0) {
          onWarning("Windows didn't provide the computer's audio, so only the microphone is transcribed.");
        } else {
          attach(new MediaStream(stream.getAudioTracks()), 'system');
        }
      } catch (err) {
        if (!mic) throw err;
        onWarning(`${describeCaptureError(err, 'system')} Only the microphone is transcribed.`);
      }
    }

    await context.resume();
    return { stop: stopAll, sources };
  } catch (err) {
    stopAll();
    throw err;
  }
};
