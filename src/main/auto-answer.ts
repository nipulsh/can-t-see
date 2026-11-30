import type { TranscriptLine } from '../shared/types';

const MIN_GAP_MS = 6_000;
const MIN_WORDS = 3;

// Whisper often leaves out question marks, so the opening words decide.
const ENGLISH_STARTERS = new Set([
  'what', "what's", 'why', 'how', "how's", 'when', 'where', 'who', 'whom', 'whose', 'which',
  'can', 'could', 'would', 'should', 'do', 'does', 'did', 'is', 'are', 'was', 'were', 'will', 'have', 'has',
  'tell', 'explain', 'describe', 'walk', 'give', 'name', 'define',
]);
const LEADING_FILLERS = new Set(['so', 'and', 'but', 'okay', 'ok', 'now', 'well', 'then', 'also', 'alright']);

// Hindi question words are questions wherever they appear in the sentence.
const HINDI_WORDS = new Set([
  'क्या', 'कैसे', 'क्यों', 'कब', 'कहाँ', 'कहां', 'कौन', 'किस', 'कितना', 'कितने', 'कितनी', 'बताओ', 'बताइए', 'बताइये', 'समझाओ', 'समझाइए',
  'kya', 'kaise', 'kyun', 'kyu', 'kab', 'kahan', 'kaun', 'kitna', 'kitne', 'kitni', 'batao', 'bataiye', 'samjhao',
]);

const tokens = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}']+/u)
    .filter(Boolean);

/** A cheap check for "someone just asked something", good enough for Hindi, English and Hinglish. */
export function looksLikeQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const words = tokens(trimmed);
  if (trimmed.includes('?') || trimmed.includes('？')) return words.length >= 2;
  if (words.length < MIN_WORDS) return false;
  if (words.some((w) => HINDI_WORDS.has(w))) return true;
  const start = words.find((w) => !LEADING_FILLERS.has(w));
  return start !== undefined && ENGLISH_STARTERS.has(start);
}

export interface AutoAnswerDeps {
  enabled(): boolean;
  listening(): boolean;
  /** An answer is being written right now. */
  busy(): boolean;
  /** Also answer the user's own microphone (when computer audio isn't being heard). */
  includeMic(): boolean;
  ask(heard: string): void;
  now(): number;
}

/** Watches new transcript lines while listening and asks for an answer when someone asks a question. */
export class AutoAnswerer {
  private lastAt = -Infinity;
  private lastLineId = -1;

  constructor(private readonly deps: AutoAnswerDeps) {}

  onLine(line: TranscriptLine): void {
    const { deps } = this;
    if (!deps.enabled() || !deps.listening()) return;
    if (line.source === 'mic' && !deps.includeMic()) return;
    if (line.id === this.lastLineId) return;
    if (!looksLikeQuestion(line.text)) return;
    if (deps.busy() || deps.now() - this.lastAt < MIN_GAP_MS) return;
    this.lastAt = deps.now();
    this.lastLineId = line.id;
    try {
      deps.ask(line.text);
    } catch {
      // An automatic answer must never break transcription.
    }
  }
}
