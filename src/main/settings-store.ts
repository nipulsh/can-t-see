import * as nodeFs from 'node:fs';
import { z } from 'zod';
import {
  DEFAULT_HOTKEYS,
  DEFAULT_SETTINGS,
  EFFORTS,
  HOTKEY_ACTIONS,
  TRANSCRIPTION_LANGUAGE_KEYS,
  TRANSCRIPTION_MODEL_KEYS,
  type AiProvider,
  type ApiKeySource,
  type HotkeyAction,
  type PublicSettings,
  type Settings,
} from '../shared/types';

/** Electron's safeStorage (DPAPI on Windows) fits this shape. */
export interface Encryptor {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface FileSystem {
  readFile(path: string): Buffer | null;
  writeFile(path: string, data: Buffer | string): void;
  removeFile(path: string): void;
  mkdir(dir: string): void;
}

export const nodeFileSystem: FileSystem = {
  readFile(path) {
    try {
      return nodeFs.readFileSync(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  },
  writeFile(path, data) {
    // Write then rename, so a crash mid-write never leaves a half-written file.
    const tmp = `${path}.${process.pid}.tmp`;
    nodeFs.writeFileSync(tmp, data, { mode: 0o600 });
    nodeFs.renameSync(tmp, path);
  },
  removeFile(path) {
    nodeFs.rmSync(path, { force: true });
  },
  mkdir(dir) {
    nodeFs.mkdirSync(dir, { recursive: true });
  },
};

// Electron accelerators: keys joined by "+", e.g. "Control+Alt+Enter".
const Accelerator = z.string().max(40).regex(/^[A-Za-z0-9]+(\+[A-Za-z0-9]+)*$/, 'not a valid hotkey');
const HotkeysSchema = z
  .object(Object.fromEntries(HOTKEY_ACTIONS.map((a) => [a, Accelerator.optional()])) as Record<HotkeyAction, z.ZodOptional<typeof Accelerator>>)
  .strict();

const SettingsSchema = z.object({
  effort: z.enum(EFFORTS),
  maxImageEdge: z.number().int().min(512).max(2576),
  attachScreenshot: z.boolean(),
  listenMic: z.boolean(),
  listenSystem: z.boolean(),
  transcriptionModel: z.enum(TRANSCRIPTION_MODEL_KEYS as [string, ...string[]]),
  transcriptionLanguage: z.enum(TRANSCRIPTION_LANGUAGE_KEYS as [string, ...string[]]),
  autoAnswer: z.boolean(),
  saveSessions: z.boolean(),
  startWithWindows: z.boolean(),
  hotkeys: HotkeysSchema,
});
const PatchSchema = SettingsSchema.partial().strict();
type SettingsKey = keyof typeof SettingsSchema.shape;

// Any provider's key: Anthropic (sk-ant-…) or Google/Gemini (AIza…, or newer formats).
// Only sanity is checked here; the provider's API decides whether the key is valid.
const API_KEY_PATTERN = /^[A-Za-z0-9_.-]{20,300}$/;

/** sk-ant-… keys are Anthropic's; anything else is treated as a Gemini key. */
export function providerForKey(key: string): AiProvider {
  return key.startsWith('sk-ant-') ? 'claude' : 'gemini';
}

export interface ActiveProvider {
  provider: AiProvider;
  /** undefined: let the SDK find it (e.g. ANTHROPIC_API_KEY). */
  apiKey: string | undefined;
  source: ApiKeySource;
}

export class SettingsStore {
  private readonly settingsPath: string;
  private readonly keyPath: string;

  constructor(
    private readonly opts: {
      dir: string;
      encryptor: Encryptor;
      fs?: FileSystem;
      env?: Record<string, string | undefined>;
    },
  ) {
    this.settingsPath = `${opts.dir}/settings.json`;
    this.keyPath = `${opts.dir}/api-key.bin`;
  }

  private get fs(): FileSystem {
    return this.opts.fs ?? nodeFileSystem;
  }

  get(): Settings {
    const defaults = structuredClone(DEFAULT_SETTINGS);
    const raw = this.fs.readFile(this.settingsPath);
    if (!raw) return defaults;
    let stored: unknown;
    try {
      stored = JSON.parse(raw.toString('utf8'));
    } catch {
      return defaults;
    }
    if (typeof stored !== 'object' || stored === null) return defaults;
    // Field by field: one hand-edited mistake shouldn't wipe every other setting.
    const result: Record<string, unknown> = { ...defaults };
    for (const key of Object.keys(SettingsSchema.shape) as SettingsKey[]) {
      const parsed = SettingsSchema.shape[key].safeParse((stored as Record<string, unknown>)[key]);
      if (parsed.success) result[key] = parsed.data;
    }
    return result as unknown as Settings;
  }

  update(patch: Partial<Settings>): Settings {
    const parsed = PatchSchema.safeParse(patch);
    if (!parsed.success) {
      throw new Error(`Invalid settings: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
    }
    const next = { ...this.get(), ...parsed.data } as Settings;
    this.fs.mkdir(this.opts.dir);
    this.fs.writeFile(this.settingsPath, JSON.stringify(next, null, 2));
    return next;
  }

  setApiKey(rawKey: string): void {
    const key = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (!API_KEY_PATTERN.test(key)) {
      throw new Error("That doesn't look like an API key.");
    }
    if (!this.opts.encryptor.isEncryptionAvailable()) {
      throw new Error(
        "Windows couldn't encrypt the key, so it wasn't saved. Set the GEMINI_API_KEY (or ANTHROPIC_API_KEY) environment variable instead.",
      );
    }
    this.fs.mkdir(this.opts.dir);
    this.fs.writeFile(this.keyPath, this.opts.encryptor.encryptString(key));
  }

  clearApiKey(): void {
    this.fs.removeFile(this.keyPath);
  }

  getApiKey(): string | undefined {
    const encrypted = this.fs.readFile(this.keyPath);
    if (!encrypted) return undefined;
    try {
      return this.opts.encryptor.decryptString(encrypted) || undefined;
    } catch {
      return undefined;
    }
  }

  /** Which AI to use and with which key: a saved key first, then environment variables. */
  activeProvider(): ActiveProvider {
    const stored = this.getApiKey();
    if (stored) return { provider: providerForKey(stored), apiKey: stored, source: 'stored' };
    const env = this.opts.env ?? {};
    if (env.ANTHROPIC_API_KEY?.trim()) return { provider: 'claude', apiKey: undefined, source: 'env' };
    const google = env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim();
    if (google) return { provider: 'gemini', apiKey: google, source: 'env' };
    return { provider: 'claude', apiKey: undefined, source: 'none' };
  }

  apiKeySource(): ApiKeySource {
    return this.activeProvider().source;
  }

  publicSettings(): PublicSettings {
    const settings = this.get();
    const active = this.activeProvider();
    return {
      ...settings,
      apiKeySource: active.source,
      provider: active.provider,
      activeHotkeys: { ...DEFAULT_HOTKEYS, ...settings.hotkeys },
    };
  }
}
