import { describe, expect, it, vi } from 'vitest';
import { LinkConfirmer } from '../../../src/main/link-confirmer';
import type { AppEvent } from '../../../src/shared/types';

function setup(timeoutMs = 1000) {
  const sent: AppEvent[] = [];
  const c = new LinkConfirmer({ send: (e) => sent.push(e), timeoutMs });
  return { c, sent };
}

describe('LinkConfirmer', () => {
  it('asks the overlay and resolves with the answer', async () => {
    const { c, sent } = setup();
    const answer = c.confirm('https://example.com');
    expect(sent).toEqual([{ type: 'confirm-link', id: 1, url: 'https://example.com' }]);
    c.resolve(1, true);
    await expect(answer).resolves.toBe(true);
  });

  it('a new link replaces the question about the previous one (which counts as "no")', async () => {
    const { c } = setup();
    const first = c.confirm('https://a.example');
    const second = c.confirm('https://b.example');
    await expect(first).resolves.toBe(false);
    c.resolve(2, true);
    await expect(second).resolves.toBe(true);
  });

  it('times out as "no"', async () => {
    vi.useFakeTimers();
    try {
      const { c } = setup(500);
      const answer = c.confirm('https://example.com');
      vi.advanceTimersByTime(501);
      await expect(answer).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores answers for unknown or already-settled ids', async () => {
    const { c } = setup();
    const answer = c.confirm('https://example.com');
    c.resolve(99, true);
    c.resolve(1, false);
    c.resolve(1, true);
    await expect(answer).resolves.toBe(false);
  });
});
