import { describe, expect, it, vi } from 'vitest';
import { registerIpc, type IpcDeps } from '../../../src/main/ipc';
import {
  DEFAULT_HOTKEYS,
  DEFAULT_SETTINGS,
  IPC,
  MAX_QUESTION_LENGTH,
  type PublicSettings,
} from '../../../src/shared/types';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

const ONE_WAY: string[] = [IPC.audioChunk, IPC.listeningState, IPC.event];

function setup() {
  const handlers = new Map<string, Handler>();
  const listeners = new Map<string, Handler>();
  const ipcMain = {
    handle: vi.fn((channel: string, fn: Handler) => void handlers.set(channel, fn)),
    on: vi.fn((channel: string, fn: Handler) => void listeners.set(channel, fn)),
  };
  const pub: PublicSettings = { ...DEFAULT_SETTINGS, apiKeySource: 'none', provider: 'claude', activeHotkeys: DEFAULT_HOTKEYS };
  const deps: IpcDeps = {
    isTrustedSender: (event) => (event as { senderFrame?: { url: string } }).senderFrame?.url === 'app://trusted',
    ask: vi.fn(() => new Promise<void>(() => {})), // never settles, like a long stream
    summarize: vi.fn(() => new Promise<void>(() => {})),
    cancel: vi.fn(),
    reset: vi.fn(),
    settings: {
      publicSettings: vi.fn(() => pub),
      update: vi.fn(),
      setApiKey: vi.fn(),
      clearApiKey: vi.fn(),
    },
    setClickThrough: vi.fn(),
    hide: vi.fn(),
    quit: vi.fn(),
    openSessionsFolder: vi.fn(async () => {}),
    prepareTranscriber: vi.fn(async () => {}),
    resolveLink: vi.fn(),
    pushAudio: vi.fn(),
    setListening: vi.fn(),
  };
  registerIpc(ipcMain, deps);
  const trusted = { senderFrame: { url: 'app://trusted' } };
  const untrusted = { senderFrame: { url: 'https://evil.example' } };
  const call = (channel: string, ...args: unknown[]) =>
    Promise.resolve().then(() => handlers.get(channel)!(trusted, ...args));
  const send = (channel: string, payload: unknown, event: unknown = trusted) => listeners.get(channel)!(event, payload);
  return { handlers, listeners, deps, call, send, pub, untrusted };
}

describe('registerIpc', () => {
  it('handles every request channel and listens on the one-way ones', () => {
    const { handlers, listeners } = setup();
    const invokeChannels = Object.values(IPC).filter((c) => !ONE_WAY.includes(c));
    expect([...handlers.keys()].sort()).toEqual([...invokeChannels].sort());
    expect([...listeners.keys()].sort()).toEqual([IPC.audioChunk, IPC.listeningState].sort());
  });

  it('rejects every request when the sender is not our renderer', async () => {
    const { handlers, deps, untrusted } = setup();
    for (const handler of handlers.values()) {
      await expect(Promise.resolve().then(() => handler(untrusted, 'x'))).rejects.toThrow(/untrusted/i);
      await expect(Promise.resolve().then(() => handler({}, 'x'))).rejects.toThrow(/untrusted/i);
    }
    expect(deps.ask).not.toHaveBeenCalled();
    expect(deps.quit).not.toHaveBeenCalled();
    expect(deps.settings.setApiKey).not.toHaveBeenCalled();
  });

  it('starts an answer or a summary without waiting for the stream to finish', async () => {
    const { call, deps } = setup();
    await expect(call(IPC.ask, { question: 'hi' })).resolves.toBeUndefined();
    expect(deps.ask).toHaveBeenCalledWith('hi');
    await expect(call(IPC.summarize)).resolves.toBeUndefined();
    expect(deps.summarize).toHaveBeenCalled();
  });

  it.each([[undefined], [{}], [{ question: 42 }], ['hi'], [{ question: 'x'.repeat(MAX_QUESTION_LENGTH + 1) }]])(
    'rejects a malformed ask payload %#',
    async (payload) => {
      const { call, deps } = setup();
      await expect(call(IPC.ask, payload)).rejects.toThrow();
      expect(deps.ask).not.toHaveBeenCalled();
    },
  );

  it('passes the simple actions through', async () => {
    const { call, deps } = setup();
    await call(IPC.cancel);
    await call(IPC.reset);
    await call(IPC.hide);
    await call(IPC.quit);
    await call(IPC.openSessionsFolder);
    await call(IPC.prepareTranscriber);
    expect(deps.cancel).toHaveBeenCalled();
    expect(deps.reset).toHaveBeenCalled();
    expect(deps.hide).toHaveBeenCalled();
    expect(deps.quit).toHaveBeenCalled();
    expect(deps.openSessionsFolder).toHaveBeenCalled();
    expect(deps.prepareTranscriber).toHaveBeenCalled();
  });

  it('surfaces a speech-model load failure to the renderer', async () => {
    const { call, deps } = setup();
    vi.mocked(deps.prepareTranscriber).mockRejectedValueOnce(new Error('download failed'));
    await expect(call(IPC.prepareTranscriber)).rejects.toThrow(/download failed/);
  });

  it('returns public settings, never the key', async () => {
    const { call, pub } = setup();
    await expect(call(IPC.getSettings)).resolves.toEqual(pub);
  });

  it('updates settings through the store and surfaces its validation errors', async () => {
    const { call, deps } = setup();
    await call(IPC.updateSettings, { effort: 'high' });
    expect(deps.settings.update).toHaveBeenCalledWith({ effort: 'high' });
    vi.mocked(deps.settings.update).mockImplementationOnce(() => {
      throw new Error('bad effort');
    });
    await expect(call(IPC.updateSettings, { effort: 'nope' })).rejects.toThrow(/bad effort/);
  });

  it('accepts only a string API key of sane length', async () => {
    const { call, deps } = setup();
    await call(IPC.setApiKey, 'sk-ant-abc');
    expect(deps.settings.setApiKey).toHaveBeenCalledWith('sk-ant-abc');
    await expect(call(IPC.setApiKey, { key: 'x' })).rejects.toThrow();
    await expect(call(IPC.setApiKey, 'x'.repeat(1001))).rejects.toThrow();
    expect(deps.settings.setApiKey).toHaveBeenCalledTimes(1);
  });

  it('clears the key and returns public settings', async () => {
    const { call, deps, pub } = setup();
    await expect(call(IPC.clearApiKey)).resolves.toEqual(pub);
    expect(deps.settings.clearApiKey).toHaveBeenCalled();
  });

  it('accepts only a boolean for click-through', async () => {
    const { call, deps } = setup();
    await call(IPC.setClickThrough, true);
    expect(deps.setClickThrough).toHaveBeenCalledWith(true);
    await expect(call(IPC.setClickThrough, 'true')).rejects.toThrow();
  });
});

describe('link confirmation', () => {
  it('passes a valid answer through', async () => {
    const { call, deps } = setup();
    await call(IPC.resolveLink, 3, true);
    expect(deps.resolveLink).toHaveBeenCalledWith(3, true);
  });

  it.each([[['3', true]], [[3, 'yes']], [[1.5, true]], [[-1, false]]])('rejects %j', async (args) => {
    const { call, deps } = setup();
    await expect(call(IPC.resolveLink, ...args)).rejects.toThrow();
    expect(deps.resolveLink).not.toHaveBeenCalled();
  });
});

describe('audio channels', () => {
  const good = { source: 'mic', samples: new Float32Array(16000), startedAt: 1700000000000 };

  it('forwards a valid audio chunk', () => {
    const { send, deps } = setup();
    send(IPC.audioChunk, good);
    expect(deps.pushAudio).toHaveBeenCalledWith(good);
  });

  it.each([
    ['unknown source', { ...good, source: 'camera' }],
    ['plain array', { ...good, samples: [0, 0, 0] }],
    ['empty audio', { ...good, samples: new Float32Array(0) }],
    ['over 30 s', { ...good, samples: new Float32Array(16000 * 31) }],
    ['bad time', { ...good, startedAt: Number.NaN }],
    ['extra fields', { ...good, path: 'C:/x' }],
    ['not an object', 'hello'],
  ])('drops a malformed chunk (%s) without throwing', (_name, payload) => {
    const { send, deps } = setup();
    expect(() => send(IPC.audioChunk, payload)).not.toThrow();
    expect(deps.pushAudio).not.toHaveBeenCalled();
  });

  it('ignores audio and listening reports from other senders', () => {
    const { send, deps, untrusted } = setup();
    send(IPC.audioChunk, good, untrusted);
    send(IPC.listeningState, true, untrusted);
    expect(deps.pushAudio).not.toHaveBeenCalled();
    expect(deps.setListening).not.toHaveBeenCalled();
  });

  it('forwards the listening state (booleans only)', () => {
    const { send, deps } = setup();
    send(IPC.listeningState, true);
    send(IPC.listeningState, 'yes');
    expect(vi.mocked(deps.setListening).mock.calls).toEqual([[true]]);
  });
});
