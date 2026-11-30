import { SPEAKER_LABEL, type AudioSource, type TranscriptLine } from '../../shared/types';

/** Every transcript line of the current session, in order. */
export class TranscriptStore {
  private lines: TranscriptLine[] = [];
  private nextId = 1;

  add(source: AudioSource, text: string, at: number): TranscriptLine {
    const line = { id: this.nextId++, source, text, at };
    this.lines.push(line);
    return { ...line };
  }

  all(): TranscriptLine[] {
    return this.lines.map((l) => ({ ...l }));
  }

  after(id: number): TranscriptLine[] {
    return this.all().filter((l) => l.id > id);
  }

  /** Ids keep counting up after a clear, so a stale cursor can never match a new line. */
  clear(): void {
    this.lines = [];
  }
}

const OMITTED = '[earlier lines omitted]';

/** "[Them] …" / "[You] …", keeping the most recent lines within maxChars. */
export function formatLines(lines: TranscriptLine[], maxChars = Number.POSITIVE_INFINITY): string {
  const rendered = lines.map((l) => `[${SPEAKER_LABEL[l.source]}] ${l.text}`);
  const all = rendered.join('\n');
  if (all.length <= maxChars) return all;

  const kept: string[] = [];
  let size = 0;
  for (let i = rendered.length - 1; i >= 0; i--) {
    const line = rendered[i]!;
    if (size + line.length + 1 > maxChars) {
      if (kept.length === 0) kept.unshift(line.slice(line.length - maxChars));
      break;
    }
    kept.unshift(line);
    size += line.length + 1;
  }
  return `${OMITTED}\n${kept.join('\n')}`;
}

/**
 * Decides which transcript lines go into the next question. The chat history is
 * append-only, so each line is sent once: the first question of a conversation
 * gets the recent window, later ones only what was said since.
 */
export class TranscriptContext {
  private cursor: number | null = null;
  private readonly firstWindowMs: number;
  private readonly maxChars: number;

  constructor(
    private readonly store: TranscriptStore,
    private readonly opts: { now: () => number; firstWindowMs?: number; maxChars?: number },
  ) {
    this.firstWindowMs = opts.firstWindowMs ?? 10 * 60_000;
    this.maxChars = opts.maxChars ?? 12_000;
  }

  take(): { text: string; upTo: number } | null {
    const lines =
      this.cursor === null
        ? this.store.all().filter((l) => l.at >= this.opts.now() - this.firstWindowMs)
        : this.store.after(this.cursor);
    const last = lines.at(-1);
    if (!last) return null;
    return { text: formatLines(lines, this.maxChars), upTo: last.id };
  }

  commit(upTo: number): void {
    this.cursor = Math.max(this.cursor ?? 0, upTo);
  }

  reset(): void {
    this.cursor = null;
  }

  full(maxChars = 300_000): string {
    return formatLines(this.store.all(), maxChars);
  }
}
