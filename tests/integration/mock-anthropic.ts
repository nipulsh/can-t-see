import * as http from 'node:http';
import type { AddressInfo } from 'node:net';

// A local stand-in for api.anthropic.com that speaks the real Messages streaming
// wire format (SSE), so the real SDK runs unmodified against it.

export interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

export type Scenario = (req: RecordedRequest, res: http.ServerResponse) => void | Promise<void>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function startMockAnthropic() {
  const requests: RecordedRequest[] = [];
  const queue: Scenario[] = [];
  const closedEarly: number[] = [];

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const record: RecordedRequest = {
      method: req.method ?? '',
      url: req.url ?? '',
      headers: req.headers,
      body: text ? JSON.parse(text) : null,
    };
    const index = requests.push(record) - 1;
    res.on('close', () => {
      if (!res.writableEnded) closedEarly.push(index);
    });
    const scenario = queue.shift() ?? answer({ text: ['Hello ', 'from the mock.'] });
    await scenario(record, res);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    /** Indexes of requests whose client hung up before the response finished. */
    closedEarly,
    enqueue: (...scenarios: Scenario[]) => void queue.push(...scenarios),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export type MockServer = Awaited<ReturnType<typeof startMockAnthropic>>;

/** The API key a request carried. SDK 1.x sends `Authorization: Bearer <key>`; older ones used `x-api-key`. */
export function sentApiKey(req: RecordedRequest): string | undefined {
  const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  return (req.headers['x-api-key'] as string | undefined) ?? bearer;
}

type Block =
  | { kind: 'thinking'; signature: string }
  | { kind: 'text'; chunks: string[] }
  | { kind: 'fallback'; from: string; to: string };

export function sseEvents(opts: {
  blocks: Block[];
  stopReason?: string;
  stopDetails?: unknown;
  model?: string;
}): object[] {
  const events: object[] = [
    {
      type: 'message_start',
      message: {
        id: 'msg_mock',
        type: 'message',
        role: 'assistant',
        model: opts.model ?? 'claude-opus-5-5',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1200, output_tokens: 1, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 },
      },
    },
  ];
  opts.blocks.forEach((block, index) => {
    if (block.kind === 'thinking') {
      events.push(
        { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } },
        { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: block.signature } },
        { type: 'content_block_stop', index },
      );
    } else if (block.kind === 'text') {
      events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      for (const chunk of block.chunks) {
        events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: chunk } });
      }
      events.push({ type: 'content_block_stop', index });
    } else {
      events.push(
        {
          type: 'content_block_start',
          index,
          content_block: {
            type: 'fallback',
            from: { model: block.from },
            to: { model: block.to },
            trigger: { type: 'refusal', category: 'cyber' },
          },
        },
        { type: 'content_block_stop', index },
      );
    }
  });
  events.push(
    {
      type: 'message_delta',
      delta: { stop_reason: opts.stopReason ?? 'end_turn', stop_sequence: null, stop_details: opts.stopDetails ?? null },
      usage: { output_tokens: 42 },
    },
    { type: 'message_stop' },
  );
  return events;
}

/** Streams events; with holdAfter, stops after that many events until `release` resolves. */
export function sse(events: object[], opts: { holdAfter?: number; release?: Promise<void>; delayMs?: number } = {}): Scenario {
  return async (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'request-id': 'req_mock' });
    for (const [i, event] of events.entries()) {
      if (opts.holdAfter !== undefined && i === opts.holdAfter) await opts.release;
      if (res.destroyed) return;
      res.write(`event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`);
      if (opts.delayMs) await sleep(opts.delayMs);
    }
    res.end();
  };
}

export function answer(opts: { text: string[]; signature?: string }): Scenario {
  return sse(
    sseEvents({
      blocks: [
        { kind: 'thinking', signature: opts.signature ?? 'sig-default' },
        { kind: 'text', chunks: opts.text },
      ],
    }),
  );
}

export function jsonError(status: number, type: string, message: string): Scenario {
  return (_req, res) => {
    res.writeHead(status, { 'content-type': 'application/json', 'request-id': 'req_err' });
    res.end(JSON.stringify({ type: 'error', error: { type, message } }));
  };
}
