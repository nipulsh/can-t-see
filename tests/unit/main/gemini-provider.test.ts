import { describe, expect, it, vi } from 'vitest';
import { GEMINI_MODEL, GeminiProvider, type GeminiChunk, type GeminiClient } from '../../../src/main/ai/gemini';
import type { ModelRequest } from '../../../src/main/ai/provider';

function fakeClient(chunks: GeminiChunk[], opts: { error?: unknown; hold?: Promise<void> } = {}) {
  const calls: Array<Record<string, any>> = [];
  const client: GeminiClient = {
    models: {
      generateContentStream: vi.fn(async (params) => {
        calls.push(params as Record<string, any>);
        const signal = (params as { config?: { abortSignal?: AbortSignal } }).config?.abortSignal;
        return (async function* () {
          for (const [i, chunk] of chunks.entries()) {
            if (i === 1 && opts.hold) await opts.hold;
            if (signal?.aborted) {
              const e = new Error('aborted');
              e.name = 'AbortError';
              throw e;
            }
            yield chunk;
          }
          if (opts.error) throw opts.error;
        })();
      }),
    },
  };
  return { client, calls };
}

const text = (t: string, extra: Record<string, unknown> = {}): GeminiChunk => ({
  candidates: [{ content: { role: 'model', parts: [{ text: t, ...extra }] }, index: 0 }],
  modelVersion: 'gemini-3.8-flash',
});

const finish = (reason: string, extraParts: object[] = []): GeminiChunk => ({
  candidates: [{ content: { role: 'model', parts: extraParts }, finishReason: reason, index: 0 }],
  usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 15, thoughtsTokenCount: 40, cachedContentTokenCount: 800 },
  modelVersion: 'gemini-3.8-flash',
});

function request(overrides: Partial<ModelRequest> = {}): ModelRequest & { deltas: string[] } {
  const deltas: string[] = [];
  return {
    system: 'SYSTEM',
    history: [],
    user: [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'SU1H' } },
      { type: 'text', text: '<live_transcript>\n[Them] hi\n</live_transcript>' },
      { type: 'text', text: 'What is this?' },
    ],
    effort: 'low',
    signal: new AbortController().signal,
    onText: (d) => deltas.push(d),
    deltas,
    ...overrides,
  };
}

describe('GeminiProvider', () => {
  it('uses Gemini 3.8 Flash with the system prompt, image, transcript and question', async () => {
    const { client, calls } = fakeClient([text('ok'), finish('STOP')]);
    const req = request();
    await new GeminiProvider(() => client).run(req);
    expect(GEMINI_MODEL).toBe('gemini-3.8-flash');
    expect(calls[0]).toMatchObject({
      model: 'gemini-3.8-flash',
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: 'image/jpeg', data: 'SU1H' } },
            { text: '<live_transcript>\n[Them] hi\n</live_transcript>' },
            { text: 'What is this?' },
          ],
        },
      ],
      config: { systemInstruction: 'SYSTEM', thinkingConfig: { thinkingLevel: 'LOW' } },
    });
    expect(calls[0]!.config.abortSignal).toBe(req.signal);
  });

  it.each([
    ['low', 'LOW'],
    ['medium', 'MEDIUM'],
    ['high', 'HIGH'],
  ] as const)('maps effort %s to thinking level %s', async (effort, level) => {
    const { client, calls } = fakeClient([text('ok'), finish('STOP')]);
    await new GeminiProvider(() => client).run(request({ effort }));
    expect(calls[0]!.config.thinkingConfig).toEqual({ thinkingLevel: level });
  });

  it('streams only answer text (not thought summaries) and reports usage and the model', async () => {
    const { client } = fakeClient([
      text('secret reasoning', { thought: true }),
      text('Hello '),
      text('world.'),
      finish('STOP'),
    ]);
    const req = request();
    const result = await new GeminiProvider(() => client).run(req);
    expect(req.deltas).toEqual(['Hello ', 'world.']);
    expect(result).toMatchObject({
      outcome: 'done',
      text: 'Hello world.',
      stopReason: 'end_turn',
      model: 'gemini-3.8-flash',
      usage: { inputTokens: 1200, outputTokens: 55, cacheReadTokens: 800 },
    });
  });

  it('remembers the turn with every answer part as received, thought signatures included', async () => {
    const { client } = fakeClient([text('Hello '), text('world.'), finish('STOP', [{ text: '', thoughtSignature: 'sig-final' }])]);
    const result = await new GeminiProvider(() => client).run(request());
    expect(result.turn).toEqual([
      expect.objectContaining({ role: 'user' }),
      { role: 'model', parts: [{ text: 'Hello ' }, { text: 'world.' }, { text: '', thoughtSignature: 'sig-final' }] },
    ]);
  });

  it('sends earlier turns back before the new one', async () => {
    const history = [
      { role: 'user', parts: [{ text: 'one' }] },
      { role: 'model', parts: [{ text: 'first', thoughtSignature: 'sig-1' }] },
    ];
    const { client, calls } = fakeClient([text('ok'), finish('STOP')]);
    await new GeminiProvider(() => client).run(request({ history }));
    expect(calls[0]!.contents.slice(0, 2)).toEqual(history);
    expect(calls[0]!.contents).toHaveLength(3);
  });

  it('reports a cut-off answer as max_tokens', async () => {
    const { client } = fakeClient([text('partial'), finish('MAX_TOKENS')]);
    const result = await new GeminiProvider(() => client).run(request());
    expect(result).toMatchObject({ outcome: 'done', stopReason: 'max_tokens' });
  });

  it.each([
    ['a blocked prompt', [{ promptFeedback: { blockReason: 'SAFETY' } } as GeminiChunk], 'SAFETY'],
    ['a safety stop mid-answer', [text('partial'), finish('SAFETY')], 'SAFETY'],
    ['prohibited content', [finish('PROHIBITED_CONTENT')], 'PROHIBITED_CONTENT'],
  ])('treats %s as a refusal and remembers nothing', async (_name, chunks, category) => {
    const { client } = fakeClient(chunks);
    const result = await new GeminiProvider(() => client).run(request());
    expect(result).toMatchObject({ outcome: 'refused', refusalCategory: category, turn: null });
  });

  it('remembers nothing when the answer is empty', async () => {
    const { client } = fakeClient([finish('STOP')]);
    const result = await new GeminiProvider(() => client).run(request());
    expect(result.turn).toBeNull();
  });

  it('stops with an AbortError when cancelled mid-stream', async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    const { client } = fakeClient([text('a'), text('b'), finish('STOP')], { hold });
    const controller = new AbortController();
    const running = new GeminiProvider(() => client).run(request({ signal: controller.signal }));
    await Promise.resolve();
    controller.abort();
    release();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('lets API errors through for the caller to describe', async () => {
    const boom = Object.assign(new Error('API key not valid'), { status: 400 });
    const { client } = fakeClient([text('a')], { error: boom });
    await expect(new GeminiProvider(() => client).run(request())).rejects.toBe(boom);
  });

  it('keeps history under the 20 MB inline request limit', () => {
    const { client } = fakeClient([]);
    expect(new GeminiProvider(() => client).maxHistoryBytes).toBeLessThanOrEqual(12_000_000);
  });
});
