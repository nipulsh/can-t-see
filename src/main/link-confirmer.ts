import type { AppEvent } from '../shared/types';

/**
 * Asks "open this link?" inside the overlay rather than with a native dialog,
 * because native dialogs are not hidden from screen sharing. One question at a
 * time; a newer link, or no answer within the timeout, counts as "no".
 */
export class LinkConfirmer {
  private nextId = 1;
  private pending: { id: number; settle(open: boolean): void } | null = null;

  constructor(private readonly opts: { send(event: AppEvent): void; timeoutMs?: number }) {}

  confirm(url: string): Promise<boolean> {
    this.pending?.settle(false);
    const id = this.nextId++;
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => this.resolve(id, false), this.opts.timeoutMs ?? 60_000);
      this.pending = {
        id,
        settle: (open) => {
          clearTimeout(timer);
          if (this.pending?.id === id) this.pending = null;
          resolve(open);
        },
      };
      this.opts.send({ type: 'confirm-link', id, url });
    });
  }

  resolve(id: number, open: boolean): void {
    if (this.pending?.id === id) this.pending.settle(open);
  }
}
