import * as nodeFs from 'node:fs';
import { APP_NAME, SPEAKER_LABEL, type TranscriptLine } from '../shared/types';

export interface AppendFs {
  mkdir(dir: string): void;
  appendFile(path: string, text: string): void;
}

const nodeAppendFs: AppendFs = {
  mkdir: (dir) => nodeFs.mkdirSync(dir, { recursive: true }),
  appendFile: (path, text) => nodeFs.appendFileSync(path, text, { encoding: 'utf8', mode: 0o600 }),
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');
const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const hms = (d: Date) => `${hm(d)}:${pad(d.getSeconds())}`;
const fileStamp = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;

/**
 * Writes each session (transcript + answers) to its own Markdown file as it
 * happens, append-only, so a crash never loses what came before.
 */
export class SessionRecorder {
  private path: string | null = null;

  constructor(
    private readonly opts: {
      dir: string;
      enabled(): boolean;
      fs?: AppendFs;
      now?: () => Date;
      onError?(err: unknown): void;
    },
  ) {}

  get currentPath(): string | null {
    return this.path;
  }

  newSession(): void {
    this.path = null;
  }

  addLine(line: TranscriptLine): void {
    this.write(`**${hms(new Date(line.at))} · ${SPEAKER_LABEL[line.source]}:** ${line.text}\n\n`);
  }

  addAnswer(kind: 'ask' | 'summary', question: string, answer: string): void {
    const now = this.now();
    const heading =
      kind === 'summary' ? `## Summary (${hm(now)})` : `### ${hms(now)} · Asked: ${question.replace(/\s+/g, ' ').trim()}`;
    this.write(`${heading}\n\n${answer.trim()}\n\n`);
  }

  private now(): Date {
    return this.opts.now?.() ?? new Date();
  }

  private write(text: string): void {
    if (!this.opts.enabled()) return;
    const fs = this.opts.fs ?? nodeAppendFs;
    try {
      if (!this.path) {
        const started = this.now();
        fs.mkdir(this.opts.dir);
        this.path = `${this.opts.dir}/${fileStamp(started)}.md`;
        const date = `${started.getDate()} ${MONTHS[started.getMonth()]} ${started.getFullYear()}`;
        fs.appendFile(this.path, `# ${APP_NAME} session, ${date}, ${hm(started)}\n\n`);
      }
      fs.appendFile(this.path, text);
    } catch (err) {
      this.opts.onError?.(err);
    }
  }
}
