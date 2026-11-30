import { ThinkingLevel } from '@google/genai';
import type { Effort } from '../../shared/types';
import { abortError, type ModelProvider, type ModelRequest, type ModelResult } from './provider';

// Stable, accepts images, 1M-token context, thinking levels low/medium/high (no "minimal").
export const GEMINI_MODEL = 'gemini-3.8-flash';

const THINKING_LEVEL: Record<Effort, ThinkingLevel> = {
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH,
};

// Finish/block reasons that mean "declined", not "finished".
const REFUSAL_REASONS = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY']);

export interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  inlineData?: { mimeType?: string; data?: string };
}

export interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

/** One streamed chunk, as the API sends it (only the fields we read). */
export interface GeminiChunk {
  candidates?: Array<{ content?: { role?: string; parts?: GeminiPart[] }; finishReason?: string; index?: number }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    cachedContentTokenCount?: number;
    totalTokenCount?: number;
  };
  modelVersion?: string;
}

/** The slice of @google/genai's GoogleGenAI we use. */
export interface GeminiClient {
  models: {
    generateContentStream(params: {
      model: string;
      contents: GeminiContent[];
      config: {
        systemInstruction: string;
        thinkingConfig: { thinkingLevel: ThinkingLevel };
        abortSignal: AbortSignal;
      };
    }): Promise<AsyncIterable<GeminiChunk>>;
  };
}

function toParts(user: ModelRequest['user']): GeminiPart[] {
  return user.flatMap((block): GeminiPart[] => {
    if (block.type === 'text') return [{ text: block.text }];
    if (block.type === 'image' && block.source.type === 'base64') {
      return [{ inlineData: { mimeType: block.source.media_type, data: block.source.data } }];
    }
    return [];
  });
}

/** Gemini (Google Gen AI SDK, generateContent streaming). */
export class GeminiProvider implements ModelProvider {
  readonly id = 'gemini' as const;
  // Inline images and text are capped at 20 MB per request; leave room for the new turn.
  readonly maxHistoryBytes = 12_000_000;

  constructor(
    private readonly createClient: () => GeminiClient,
    private readonly model = GEMINI_MODEL,
  ) {}

  async run(req: ModelRequest): Promise<ModelResult> {
    const userTurn: GeminiContent = { role: 'user', parts: toParts(req.user) };
    const stream = await this.createClient().models.generateContentStream({
      model: this.model,
      contents: [...(req.history as GeminiContent[]), userTurn],
      config: {
        systemInstruction: req.system,
        thinkingConfig: { thinkingLevel: THINKING_LEVEL[req.effort] },
        abortSignal: req.signal,
      },
    });

    let text = '';
    const answerParts: GeminiPart[] = [];
    let finishReason: string | undefined;
    let blockReason: string | undefined;
    let usage: GeminiChunk['usageMetadata'] = {};
    let modelVersion: string | undefined;

    for await (const chunk of stream) {
      if (req.signal.aborted) throw abortError();
      if (chunk.promptFeedback?.blockReason) blockReason = chunk.promptFeedback.blockReason;
      const candidate = chunk.candidates?.[0];
      for (const part of candidate?.content?.parts ?? []) {
        if (part.thought) continue; // thought summaries are not part of the answer
        if (part.text) {
          text += part.text;
          req.onText(part.text);
        }
        // Keep answer parts as received: a thought signature can ride on an empty text part.
        if (part.text || part.thoughtSignature) answerParts.push({ ...part });
      }
      if (candidate?.finishReason) finishReason = candidate.finishReason;
      if (chunk.usageMetadata) usage = chunk.usageMetadata;
      if (chunk.modelVersion) modelVersion = chunk.modelVersion;
    }
    if (req.signal.aborted) throw abortError();

    const result = {
      model: modelVersion ?? this.model,
      usage: {
        inputTokens: usage.promptTokenCount ?? 0,
        outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
        cacheReadTokens: usage.cachedContentTokenCount ?? 0,
      },
    };

    const refusal = blockReason ?? (finishReason && REFUSAL_REASONS.has(finishReason) ? finishReason : undefined);
    if (refusal) {
      return { ...result, outcome: 'refused', text: '', stopReason: finishReason ?? 'blocked', refusalCategory: refusal, turn: null };
    }

    return {
      ...result,
      outcome: 'done',
      text,
      stopReason: finishReason === 'MAX_TOKENS' ? 'max_tokens' : finishReason === 'STOP' || !finishReason ? 'end_turn' : finishReason.toLowerCase(),
      turn: text.trim() ? [userTurn, { role: 'model', parts: answerParts }] : null,
    };
  }
}
