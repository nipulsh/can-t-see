import type { Anthropic } from '@anthropic-ai/sdk';
import type { Effort, UsageSummary } from '../../shared/types';

export type { AiProvider as ProviderId } from '../../shared/types';
import type { AiProvider as ProviderId } from '../../shared/types';

export const PROVIDER_NAMES: Record<ProviderId, string> = { claude: 'Claude', gemini: 'Gemini' };

/**
 * What the user sends this turn, as image/text blocks. (Same shape as the
 * Anthropic content blocks; other providers convert it.)
 */
export type UserBlocks = Anthropic.Beta.Messages.BetaContentBlockParam[];

export interface ModelRequest {
  system: string;
  /** Provider-native messages from earlier turns, exactly as that provider returned them. */
  history: readonly unknown[];
  user: UserBlocks;
  effort: Effort;
  signal: AbortSignal;
  onText(delta: string): void;
}

export interface ModelResult {
  outcome: 'done' | 'refused';
  /** The full answer text (empty when refused). */
  text: string;
  /** 'end_turn', 'max_tokens' (cut off), or the provider's own reason. */
  stopReason: string | null;
  refusalCategory?: string | null;
  model: string;
  usage: UsageSummary;
  /** Provider-native messages (this user turn + the answer) to append to the history, or null to remember nothing. */
  turn: unknown[] | null;
}

export interface ModelProvider {
  readonly id: ProviderId;
  /** Start a fresh chat before the stored history passes this size (each provider caps request size). */
  readonly maxHistoryBytes: number;
  run(request: ModelRequest): Promise<ModelResult>;
}

export function abortError(): Error {
  const err = new Error('Request was aborted.');
  err.name = 'AbortError';
  return err;
}
