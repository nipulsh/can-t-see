import { describe, expect, it } from 'vitest';
import { SessionRecorder, type AppendFs } from '../../../src/main/sessions';

function memoryFs(): AppendFs & { files: Map<string, string>; dirs: string[] } {
  const files = new Map<string, string>();
  const dirs: string[] = [];
  return {
    files,
    dirs,
    mkdir: (d) => void dirs.push(d),
    appendFile: (p, text) => void files.set(p, (files.get(p) ?? '') + text),
  };
}

// 30 Nov 2026, 14:05:09 local time
const start = new Date(2026, 10, 30, 14, 5, 9);
const at = (h: number, m: number, s: number) => new Date(2026, 10, 30, h, m, s).getTime();

function setup(enabled = true) {
  const fs = memoryFs();
  let now = start;
  const rec = new SessionRecorder({ dir: 'C:/data/sessions', fs, now: () => now, enabled: () => enabled });
  return { fs, rec, setNow: (d: Date) => (now = d) };
}

describe('SessionRecorder', () => {
  it('creates nothing until there is something to save', () => {
    const { fs, rec } = setup();
    expect(fs.files.size).toBe(0);
    expect(rec.currentPath).toBeNull();
  });

  it('writes a dated Markdown file with transcript lines and answers in order', () => {
    const { fs, rec } = setup();
    rec.addLine({ id: 1, source: 'system', text: 'What is your price?', at: at(14, 5, 12) });
    rec.addLine({ id: 2, source: 'mic', text: 'Let me check.', at: at(14, 5, 15) });
    rec.addAnswer('ask', 'What should I say?\nBe brief', 'Say **$20/month**.');
    rec.addAnswer('summary', 'Summary of this session', '- Pricing discussed');

    expect(rec.currentPath).toBe('C:/data/sessions/2026-11-30_14-05-09.md');
    expect(fs.dirs).toContain('C:/data/sessions');
    expect(fs.files.get(rec.currentPath!)).toBe(
      [
        '# Cheeeeting session, 30 Nov 2026, 14:05',
        '',
        '**14:05:12 · Them:** What is your price?',
        '',
        '**14:05:15 · You:** Let me check.',
        '',
        '### 14:05:09 · Asked: What should I say? Be brief',
        '',
        'Say **$20/month**.',
        '',
        '## Summary (14:05)',
        '',
        '- Pricing discussed',
        '',
        '',
      ].join('\n'),
    );
  });

  it('starts a new file for a new session', () => {
    const { fs, rec, setNow } = setup();
    rec.addLine({ id: 1, source: 'mic', text: 'one', at: at(14, 5, 10) });
    const first = rec.currentPath;
    rec.newSession();
    setNow(new Date(2026, 10, 30, 15, 0, 0));
    rec.addLine({ id: 2, source: 'mic', text: 'two', at: at(15, 0, 1) });
    expect(rec.currentPath).toBe('C:/data/sessions/2026-11-30_15-00-00.md');
    expect(rec.currentPath).not.toBe(first);
    expect(fs.files.size).toBe(2);
  });

  it('writes nothing when saving is turned off', () => {
    const { fs, rec } = setup(false);
    rec.addLine({ id: 1, source: 'mic', text: 'secret', at: at(14, 5, 10) });
    rec.addAnswer('ask', 'q', 'a');
    expect(fs.files.size).toBe(0);
  });

  it('a disk error is reported, not thrown', () => {
    const errors: unknown[] = [];
    const rec = new SessionRecorder({
      dir: 'C:/x',
      fs: {
        mkdir: () => {},
        appendFile: () => {
          throw new Error('disk full');
        },
      },
      now: () => start,
      enabled: () => true,
      onError: (e) => errors.push(e),
    });
    expect(() => rec.addLine({ id: 1, source: 'mic', text: 'a', at: 0 })).not.toThrow();
    expect(errors).toHaveLength(1);
  });
});
