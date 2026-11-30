import { describe, expect, it } from 'vitest';
import { SettingsStore, type Encryptor, type FileSystem } from '../../../src/main/settings-store';
import { DEFAULT_SETTINGS } from '../../../src/shared/types';

function memoryFs(): FileSystem & { files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  return {
    files,
    readFile: (p) => files.get(p) ?? null,
    writeFile: (p, data) => void files.set(p, Buffer.from(data)),
    removeFile: (p) => void files.delete(p),
    mkdir: () => {},
  };
}

function fakeEncryptor(available = true): Encryptor {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (s) => Buffer.from(`ENC(${Buffer.from(s).toString('hex')})`),
    decryptString: (b) => {
      const m = /^ENC\(([0-9a-f]*)\)$/.exec(b.toString());
      if (!m) throw new Error('cannot decrypt');
      return Buffer.from(m[1]!, 'hex').toString();
    },
  };
}

const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';

function make(opts: { fs?: ReturnType<typeof memoryFs>; enc?: Encryptor; env?: Record<string, string | undefined> } = {}) {
  const fs = opts.fs ?? memoryFs();
  const store = new SettingsStore({ dir: '/data', fs, encryptor: opts.enc ?? fakeEncryptor(), env: opts.env ?? {} });
  return { fs, store };
}

describe('SettingsStore settings', () => {
  it('returns the defaults when nothing is saved', () => {
    expect(make().store.get()).toEqual(DEFAULT_SETTINGS);
  });

  it('saves a change and loads it again in a new store', () => {
    const { fs, store } = make();
    expect(store.update({ effort: 'high' })).toEqual({ ...DEFAULT_SETTINGS, effort: 'high' });
    expect(make({ fs }).store.get()).toEqual({ ...DEFAULT_SETTINGS, effort: 'high' });
  });

  it.each([
    [{ effort: 'max' }],
    [{ maxImageEdge: 99999 }],
    [{ maxImageEdge: 1000.5 }],
    [{ attachScreenshot: 'yes' }],
    [{ somethingElse: 1 }],
    [null],
    ['effort=high'],
  ])('rejects an invalid change %j and writes nothing', (patch) => {
    const { fs, store } = make();
    expect(() => store.update(patch as never)).toThrow();
    expect(fs.files.size).toBe(0);
  });

  it('falls back to defaults when the settings file is corrupt', () => {
    const fs = memoryFs();
    fs.files.set('/data/settings.json', Buffer.from('{not json'));
    expect(make({ fs }).store.get()).toEqual(DEFAULT_SETTINGS);
  });

  it('falls back to defaults when the settings file holds invalid values', () => {
    const fs = memoryFs();
    fs.files.set('/data/settings.json', Buffer.from(JSON.stringify({ effort: 'ludicrous' })));
    expect(make({ fs }).store.get()).toEqual(DEFAULT_SETTINGS);
  });

  it('fills in fields missing from an older settings file', () => {
    const fs = memoryFs();
    fs.files.set('/data/settings.json', Buffer.from(JSON.stringify({ effort: 'medium' })));
    expect(make({ fs }).store.get()).toEqual({ ...DEFAULT_SETTINGS, effort: 'medium' });
  });
});

describe('SettingsStore API key', () => {
  it('stores only encrypted bytes on disk', () => {
    const { fs, store } = make();
    store.setApiKey(`  ${KEY}\n`);
    const onDisk = [...fs.files.values()].map((b) => b.toString()).join('\n');
    expect(onDisk).not.toContain(KEY);
    expect(store.getApiKey()).toBe(KEY);
  });

  it.each(['', '   ', 'not-a-key', 'sk-ant-has space inside-1234567890', `sk-ant-${'x'.repeat(400)}`, 'sk-ant-short'])(
    'rejects a malformed key %j',
    (key) => {
      const { fs, store } = make();
      expect(() => store.setApiKey(key)).toThrow();
      expect(fs.files.size).toBe(0);
    },
  );

  it('refuses to store the key when the OS cannot encrypt it (never writes plaintext)', () => {
    const { fs, store } = make({ enc: fakeEncryptor(false) });
    expect(() => store.setApiKey(KEY)).toThrow(/encrypt/i);
    expect(fs.files.size).toBe(0);
  });

  it('returns undefined when there is no key or it cannot be decrypted', () => {
    const fs = memoryFs();
    expect(make({ fs }).store.getApiKey()).toBeUndefined();
    fs.files.set('/data/api-key.bin', Buffer.from('garbage'));
    expect(make({ fs }).store.getApiKey()).toBeUndefined();
  });

  it('clears the key', () => {
    const { store } = make();
    store.setApiKey(KEY);
    store.clearApiKey();
    expect(store.getApiKey()).toBeUndefined();
  });

  it('reports where the key comes from without ever exposing it', () => {
    const { store } = make({ env: { ANTHROPIC_API_KEY: 'sk-ant-from-env-0123456789abcdef' } });
    expect(store.publicSettings().apiKeySource).toBe('env');
    store.setApiKey(KEY);
    const pub = store.publicSettings();
    expect(pub.apiKeySource).toBe('stored');
    expect(JSON.stringify(pub)).not.toContain(KEY);
    expect(make().store.publicSettings().apiKeySource).toBe('none');
  });
});

describe('SettingsStore autoAnswer', () => {
  it('is on by default, can be turned off, and rejects non-booleans', () => {
    const { fs, store } = make();
    expect(store.get().autoAnswer).toBe(true);
    store.update({ autoAnswer: false });
    expect(make({ fs }).store.get().autoAnswer).toBe(false);
    expect(() => store.update({ autoAnswer: 'yes' } as never)).toThrow();
  });
});

describe('SettingsStore listening, sessions and hotkeys', () => {
  it('saves the listening, model and session options', () => {
    const { fs, store } = make();
    store.update({ listenSystem: false, transcriptionModel: 'small.en', saveSessions: false, startWithWindows: true });
    expect(make({ fs }).store.get()).toMatchObject({
      listenMic: true,
      listenSystem: false,
      transcriptionModel: 'small.en',
      saveSessions: false,
      startWithWindows: true,
    });
  });

  it.each([
    [{ transcriptionModel: 'large-v3' }],
    [{ listenMic: 1 }],
    [{ hotkeys: { ask: 'Control+Alt+Enter; rm -rf' } }],
    [{ hotkeys: { launchMissiles: 'Control+Alt+M' } }],
    [{ hotkeys: { ask: '' } }],
  ])('rejects %j', (patch) => {
    const { store } = make();
    expect(() => store.update(patch as never)).toThrow();
  });

  it('merges hotkey overrides into the active hotkeys', () => {
    const { store } = make();
    store.update({ hotkeys: { ask: 'Control+Shift+Space' } });
    expect(store.publicSettings().activeHotkeys).toMatchObject({ ask: 'Control+Shift+Space', reset: 'Control+Alt+R' });
  });

  it('keeps the valid fields of a partly broken settings file', () => {
    const fs = memoryFs();
    fs.files.set(
      '/data/settings.json',
      Buffer.from(JSON.stringify({ effort: 'ludicrous', listenMic: false, hotkeys: { ask: 42 }, maxImageEdge: 1280 })),
    );
    expect(make({ fs }).store.get()).toEqual({ ...DEFAULT_SETTINGS, listenMic: false, maxImageEdge: 1280 });
  });
});

describe('SettingsStore with Gemini or Anthropic keys', () => {
  const GEMINI = 'AIzaSyA1234567890abcdefghijklmnopqrstuv';

  it('accepts a Gemini key (no Anthropic-only check) and stores it encrypted', () => {
    const { fs, store } = make();
    store.setApiKey(GEMINI);
    expect(store.getApiKey()).toBe(GEMINI);
    expect([...fs.files.values()].map((b) => b.toString()).join('')).not.toContain(GEMINI);
  });

  it('uses Gemini for a Gemini key and Claude for an Anthropic key', () => {
    const { store } = make();
    store.setApiKey(GEMINI);
    expect(store.activeProvider()).toEqual({ provider: 'gemini', apiKey: GEMINI, source: 'stored' });
    store.setApiKey(KEY);
    expect(store.activeProvider()).toEqual({ provider: 'claude', apiKey: KEY, source: 'stored' });
  });

  it('falls back to environment keys: Anthropic, then Gemini/Google', () => {
    expect(make({ env: { ANTHROPIC_API_KEY: 'sk-ant-env-0123456789abcdef' } }).store.activeProvider()).toEqual({
      provider: 'claude',
      apiKey: undefined,
      source: 'env',
    });
    expect(make({ env: { GEMINI_API_KEY: GEMINI } }).store.activeProvider()).toEqual({ provider: 'gemini', apiKey: GEMINI, source: 'env' });
    expect(make({ env: { GOOGLE_API_KEY: GEMINI } }).store.activeProvider()).toEqual({ provider: 'gemini', apiKey: GEMINI, source: 'env' });
    expect(make().store.activeProvider()).toEqual({ provider: 'claude', apiKey: undefined, source: 'none' });
  });

  it('tells the UI which AI answers, never the key', () => {
    const { store } = make();
    store.setApiKey(GEMINI);
    const pub = store.publicSettings();
    expect(pub).toMatchObject({ apiKeySource: 'stored', provider: 'gemini' });
    expect(JSON.stringify(pub)).not.toContain(GEMINI);
  });

  it('explains a malformed key without naming one provider', () => {
    const { store } = make();
    expect(() => store.setApiKey('nope')).toThrow("That doesn't look like an API key.");
  });
});

describe('SettingsStore transcription language', () => {
  it('saves the language and offers the multilingual models', () => {
    const { fs, store } = make();
    store.update({ transcriptionLanguage: 'hindi', transcriptionModel: 'large-v3-turbo' });
    expect(make({ fs }).store.get()).toMatchObject({ transcriptionLanguage: 'hindi', transcriptionModel: 'large-v3-turbo' });
  });

  it('rejects an unknown language', () => {
    expect(() => make().store.update({ transcriptionLanguage: 'klingon' } as never)).toThrow();
  });
});
