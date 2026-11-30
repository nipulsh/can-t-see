// Contract shared by the main process, the preload bridge and the renderer.
// Keep this file free of Node or DOM imports: it is bundled into all three.

export const APP_NAME = 'Cheeeeting';

export const EFFORTS = ['low', 'medium', 'high'] as const;
export type Effort = (typeof EFFORTS)[number];

export const IMAGE_EDGES = [1280, 1920, 2576] as const;

export const TRANSCRIPTION_MODELS = {
  'base.en': { id: 'onnx-community/whisper-base.en', label: 'Fast (English only)' },
  'small.en': { id: 'onnx-community/whisper-small.en', label: 'More accurate (English only, slower)' },
  base: { id: 'onnx-community/whisper-base', label: 'Multilingual, fast (rough Hindi)' },
  small: { id: 'onnx-community/whisper-small', label: 'Multilingual, recommended for Hindi (~250 MB)' },
  'large-v3-turbo': { id: 'onnx-community/whisper-large-v3-turbo', label: 'Multilingual, best Hindi (~900 MB, slow on CPU)' },
} as const;
export type TranscriptionModel = keyof typeof TRANSCRIPTION_MODELS;
export const TRANSCRIPTION_MODEL_KEYS = Object.keys(TRANSCRIPTION_MODELS) as TranscriptionModel[];

/** Which language(s) people speak. "auto" lets Whisper detect it for each sentence (Hindi, English, ...). */
export const TRANSCRIPTION_LANGUAGES = {
  auto: { label: 'Automatic (Hindi or English)', whisper: undefined },
  english: { label: 'English', whisper: 'english' },
  hindi: { label: 'Hindi (हिन्दी)', whisper: 'hindi' },
} as const;
export type TranscriptionLanguage = keyof typeof TRANSCRIPTION_LANGUAGES;
export const TRANSCRIPTION_LANGUAGE_KEYS = Object.keys(TRANSCRIPTION_LANGUAGES) as TranscriptionLanguage[];

export function isEnglishOnlyModel(model: TranscriptionModel): boolean {
  return model.endsWith('.en');
}

/** English-only models can't hear Hindi, so for any other language they are replaced by "small". */
export function effectiveTranscriptionModel(model: TranscriptionModel, language: TranscriptionLanguage): TranscriptionModel {
  return language !== 'english' && isEnglishOnlyModel(model) ? 'small' : model;
}

/** The language name Whisper should be told, or undefined (detect it, or an English-only model that rejects one). */
export function whisperLanguage(language: TranscriptionLanguage, model: TranscriptionModel): string | undefined {
  return isEnglishOnlyModel(model) ? undefined : TRANSCRIPTION_LANGUAGES[language].whisper;
}

export const HOTKEY_ACTIONS = [
  'ask',
  'focusInput',
  'toggleVisibility',
  'toggleClickThrough',
  'toggleListening',
  'reset',
  'cancel',
  'moveUp',
  'moveDown',
  'moveLeft',
  'moveRight',
] as const;
export type HotkeyAction = (typeof HOTKEY_ACTIONS)[number];
export type HotkeyMap = Record<HotkeyAction, string>;

export const DEFAULT_HOTKEYS: HotkeyMap = {
  ask: 'Control+Alt+Enter',
  focusInput: 'Control+Alt+Space',
  toggleVisibility: 'Control+Alt+H',
  toggleClickThrough: 'Control+Alt+T',
  toggleListening: 'Control+Alt+L',
  reset: 'Control+Alt+R',
  cancel: 'Control+Alt+Backspace',
  moveUp: 'Control+Alt+Up',
  moveDown: 'Control+Alt+Down',
  moveLeft: 'Control+Alt+Left',
  moveRight: 'Control+Alt+Right',
};

export interface Settings {
  /** How hard Claude thinks before answering. Lower is faster and cheaper. */
  effort: Effort;
  /** Screenshots are scaled down so their longest edge is at most this many pixels. */
  maxImageEdge: number;
  /** Attach a screenshot of the screen the overlay is on to every question. */
  attachScreenshot: boolean;
  /** Transcribe the microphone (labelled "You"). */
  listenMic: boolean;
  /** Transcribe what the computer plays, e.g. a call in the browser (labelled "Them"). */
  listenSystem: boolean;
  transcriptionModel: TranscriptionModel;
  /** Language spoken in the audio. English-only speech models are swapped for a multilingual one when this is not English. */
  transcriptionLanguage: TranscriptionLanguage;
  /** While listening, answer questions as they are heard, without being asked. */
  autoAnswer: boolean;
  /** Save each session's transcript and answers as a Markdown file. */
  saveSessions: boolean;
  /** Launch at Windows sign-in (installed app only). */
  startWithWindows: boolean;
  /** Overrides for DEFAULT_HOTKEYS. Takes effect after a restart. */
  hotkeys: Partial<HotkeyMap>;
}

export const DEFAULT_SETTINGS: Settings = {
  effort: 'low',
  maxImageEdge: 1920,
  attachScreenshot: true,
  listenMic: true,
  listenSystem: true,
  transcriptionModel: 'base.en',
  transcriptionLanguage: 'auto',
  autoAnswer: true,
  saveSessions: true,
  startWithWindows: false,
  hotkeys: {},
};

export type ApiKeySource = 'stored' | 'env' | 'none';

export type AiProvider = 'claude' | 'gemini';
export const AI_PROVIDER_LABELS: Record<AiProvider, string> = {
  claude: 'Claude (Anthropic)',
  gemini: 'Gemini (Google)',
};

export interface PublicSettings extends Settings {
  /** Where the API key comes from. The key itself never leaves the main process. */
  apiKeySource: ApiKeySource;
  /** Which AI answers: decided by the key (sk-ant-… is Claude, anything else is Gemini). */
  provider: AiProvider;
  /** The hotkeys actually in use (defaults merged with overrides). */
  activeHotkeys: HotkeyMap;
}

export const MAX_QUESTION_LENGTH = 8000;

/** Preset questions behind the quick-action buttons. */
export const QUICK_QUESTIONS = {
  suggest:
    'What should I say next? Give me one to three short options I could say out loud, based on the conversation and my screen.',
  recap: 'Recap the conversation so far in a few bullets: what was discussed, what was decided, and any open questions.',
} as const;

export const SUMMARY_QUESTION = 'Summary of this session';

export type AudioSource = 'mic' | 'system';
export const SPEAKER_LABEL: Record<AudioSource, string> = { mic: 'You', system: 'Them' };

/** Audio sent from the renderer for transcription: 16 kHz mono PCM. */
export interface AudioChunk {
  source: AudioSource;
  samples: Float32Array;
  /** When the speech started, epoch ms. */
  startedAt: number;
}
export const AUDIO_SAMPLE_RATE = 16000;
export const MAX_CHUNK_SECONDS = 30;

export interface TranscriptLine {
  id: number;
  source: AudioSource;
  text: string;
  at: number;
}

export type TranscriberStatus =
  | { status: 'idle' }
  | { status: 'loading'; progress: number }
  | { status: 'ready' }
  | { status: 'error'; message: string };

export const IPC = {
  ask: 'answer:ask',
  summarize: 'answer:summarize',
  cancel: 'answer:cancel',
  reset: 'conversation:reset',
  getSettings: 'settings:get',
  updateSettings: 'settings:update',
  setApiKey: 'settings:set-api-key',
  clearApiKey: 'settings:clear-api-key',
  setClickThrough: 'window:set-click-through',
  hide: 'window:hide',
  quit: 'app:quit',
  openSessionsFolder: 'sessions:open-folder',
  prepareTranscriber: 'audio:prepare',
  resolveLink: 'link:resolve',
  // One-way (renderer -> main), not invoke:
  audioChunk: 'audio:chunk',
  listeningState: 'audio:listening',
  // main -> renderer:
  event: 'app:event',
} as const;

export interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

/** Everything the main process pushes to the renderer goes through this one union. */
export type AppEvent =
  | { type: 'answer-started'; requestId: number; question: string; withScreenshot: boolean; auto?: boolean }
  | { type: 'answer-delta'; requestId: number; text: string }
  | {
      type: 'answer-done';
      requestId: number;
      stopReason: string | null;
      model: string;
      usage: UsageSummary;
    }
  | { type: 'answer-error'; requestId: number; message: string }
  | { type: 'answer-refused'; requestId: number; message: string }
  | { type: 'answer-cancelled'; requestId: number }
  | { type: 'conversation-reset'; reason: 'user' | 'limit' | 'provider' }
  | { type: 'hotkey'; action: 'ask' | 'focus-input' | 'toggle-listening' }
  | { type: 'click-through-changed'; enabled: boolean }
  | { type: 'hotkeys-failed'; accelerators: string[] }
  | { type: 'transcript-line'; line: TranscriptLine }
  | { type: 'transcriber-status'; state: TranscriberStatus }
  | { type: 'transcription-dropped'; count: number }
  /** A link in an answer was clicked. Asked inside the overlay: native dialogs show up in screen shares. */
  | { type: 'confirm-link'; id: number; url: string };

/** The API the preload script exposes on `window.cheeeeting`. */
export interface CheeeetingApi {
  ask(question: string): Promise<void>;
  summarize(): Promise<void>;
  cancel(): Promise<void>;
  reset(): Promise<void>;
  getSettings(): Promise<PublicSettings>;
  updateSettings(patch: Partial<Settings>): Promise<PublicSettings>;
  setApiKey(key: string): Promise<PublicSettings>;
  clearApiKey(): Promise<PublicSettings>;
  setClickThrough(enabled: boolean): Promise<void>;
  hide(): Promise<void>;
  quit(): Promise<void>;
  openSessionsFolder(): Promise<void>;
  /** Starts loading the speech model (downloads it the first time). */
  prepareTranscriber(): Promise<void>;
  /** Answer to a confirm-link event. */
  resolveLink(id: number, open: boolean): Promise<void>;
  sendAudio(chunk: AudioChunk): void;
  reportListening(listening: boolean): void;
  onEvent(listener: (event: AppEvent) => void): () => void;
}
