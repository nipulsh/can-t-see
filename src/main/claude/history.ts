import type { Anthropic } from '@anthropic-ai/sdk';

type Block = Anthropic.Beta.Messages.BetaContentBlock;
type BlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;

// After a mid-answer fallback, these blocks from before the final `fallback` block
// must be left out when the turn is sent back (the API rejects them otherwise).
const DROP_BEFORE_FALLBACK = new Set(['thinking', 'redacted_thinking', 'tool_use', 'server_tool_use']);

/** Turns a Claude response's content into what we send back next time. Everything else is kept verbatim. */
export function toHistoryContent(content: readonly Block[]): BlockParam[] {
  let lastFallback = -1;
  content.forEach((block, i) => {
    if (block.type === 'fallback') lastFallback = i;
  });
  const kept = content.filter((block, i) => i >= lastFallback || !DROP_BEFORE_FALLBACK.has(block.type));
  return structuredClone(kept) as unknown as BlockParam[];
}

/** True when a Claude response has something worth remembering (not just thinking). */
export function hasAnswerContent(content: readonly Block[]): boolean {
  return toHistoryContent(content).some((b) => b.type === 'text' || b.type === 'tool_use');
}

/**
 * The running conversation, in whichever message format the current AI provider
 * uses. Append-only on purpose: thinking blocks and thought signatures are bound
 * to the exact history that produced them, so earlier turns are never edited.
 * The only ways to shrink it are reset() or starting over at a limit.
 */
export class Conversation {
  private turns: unknown[] = [];
  private count = 0;
  private bytes = 0;

  constructor(readonly maxTurns = 20) {}

  get messages(): unknown[] {
    return structuredClone(this.turns);
  }

  get turnCount(): number {
    return this.count;
  }

  get isFull(): boolean {
    return this.count >= this.maxTurns;
  }

  /** Roughly how much the stored history adds to a request body. */
  get approxBytes(): number {
    return this.bytes;
  }

  commit(messages: readonly unknown[]): void {
    if (messages.length === 0) throw new Error('Cannot store an empty turn.');
    const copy = structuredClone(messages) as unknown[];
    this.turns.push(...copy);
    this.bytes += copy.reduce<number>((n, m) => n + JSON.stringify(m).length, 0);
    this.count += 1;
  }

  reset(): void {
    this.turns = [];
    this.count = 0;
    this.bytes = 0;
  }
}
