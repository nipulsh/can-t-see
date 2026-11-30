import * as http from 'node:http';
import type { AddressInfo } from 'node:net';

// A local stand-in for generativelanguage.googleapis.com that speaks the real
// streamGenerateContent SSE format, so the real @google/genai SDK runs unmodified against it.

export interface GeminiRequest {
  method: string;
  url: string;
  model: string;
  headers: http.IncomingHttpHeaders;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

export type GeminiScenario = (req: GeminiRequest, res: http.ServerResponse) => void | Promise<void>;

export async function startMockGemini() {
  const requests: GeminiRequest[] = [];
  const queue: GeminiScenario[] = [];
  const closedEarly: number[] = [];

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const model = /\/models\/([^:/?]+):/.exec(req.url ?? '')?.[1] ?? '';
    const record: GeminiRequest = { method: req.method ?? '', url: req.url ?? '', model, headers: req.headers, body: text ? JSON.parse(text) : null };
    const index = requests.push(record) - 1;
    res.on('close', () => {
      if (!res.writableEnded) closedEarly.push(index);
    });
    await (queue.shift() ?? geminiAnswer(['Hello ', 'from Gemini.']))(record, res);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    closedEarly,
    enqueue: (...s: GeminiScenario[]) => void queue.push(...s),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export type MockGemini = Awaited<ReturnType<typeof startMockGemini>>;

export function geminiSse(chunks: object[], opts: { holdAfter?: number; release?: Promise<void> } = {}): GeminiScenario {
  return async (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const [i, chunk] of chunks.entries()) {
      if (opts.holdAfter !== undefined && i === opts.holdAfter) await opts.release;
      if (res.destroyed) return;
      res.write(`data: ${JSON.stringify(chunk)}\r\n\r\n`);
    }
    res.end();
  };
}

const MODEL_VERSION = 'gemini-3.8-flash';

export function geminiChunks(texts: string[], opts: { finish?: string; signature?: string } = {}): object[] {
  const out: object[] = texts.map((t) => ({
    candidates: [{ content: { role: 'model', parts: [{ text: t }] }, index: 0 }],
    modelVersion: MODEL_VERSION,
  }));
  out.push({
    candidates: [
      {
        content: { role: 'model', parts: [{ text: '', thoughtSignature: opts.signature ?? 'sig-default' }] },
        finishReason: opts.finish ?? 'STOP',
        index: 0,
      },
    ],
    usageMetadata: { promptTokenCount: 1500, candidatesTokenCount: 20, thoughtsTokenCount: 35, totalTokenCount: 1555 },
    modelVersion: MODEL_VERSION,
  });
  return out;
}

export const geminiAnswer = (texts: string[], signature?: string) => geminiSse(geminiChunks(texts, { signature }));

export function geminiError(status: number, message: string, code: string): GeminiScenario {
  return (_req, res) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code: status, message, status: code } }));
  };
}
