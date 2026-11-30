import { z } from 'zod';
import {
  AUDIO_SAMPLE_RATE,
  IPC,
  MAX_CHUNK_SECONDS,
  MAX_QUESTION_LENGTH,
  type AudioChunk,
  type PublicSettings,
  type Settings,
} from '../shared/types';

export interface IpcMainLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches Electron's own signatures
  handle(channel: string, listener: (event: any, ...args: any[]) => unknown): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(channel: string, listener: (event: any, ...args: any[]) => void): void;
}

export interface IpcDeps {
  isTrustedSender(event: unknown): boolean;
  ask(question: string): Promise<void>;
  summarize(): Promise<void>;
  cancel(): void;
  reset(): void;
  settings: {
    publicSettings(): PublicSettings;
    update(patch: Partial<Settings>): unknown;
    setApiKey(key: string): void;
    clearApiKey(): void;
  };
  setClickThrough(enabled: boolean): void;
  hide(): void;
  quit(): void;
  openSessionsFolder(): Promise<void>;
  prepareTranscriber(): Promise<void>;
  resolveLink(id: number, open: boolean): void;
  pushAudio(chunk: AudioChunk): void;
  setListening(listening: boolean): void;
  log?(message: string, detail?: unknown): void;
}

const AskPayload = z.object({ question: z.string().max(MAX_QUESTION_LENGTH) }).strict();
const ApiKeyPayload = z.string().max(1000);
const BooleanPayload = z.boolean();
const LinkId = z.number().int().positive();
const AudioPayload = z
  .object({
    source: z.enum(['mic', 'system']),
    samples: z
      .instanceof(Float32Array)
      .refine((s) => s.length > 0 && s.length <= AUDIO_SAMPLE_RATE * MAX_CHUNK_SECONDS, 'bad audio length'),
    startedAt: z.number().finite(),
  })
  .strict();

/** Every channel checks the sender first and validates its payload: the renderer is not trusted blindly. */
export function registerIpc(ipcMain: IpcMainLike, deps: IpcDeps): void {
  const handle = (channel: string, fn: (...args: unknown[]) => unknown) => {
    ipcMain.handle(channel, (event: unknown, ...args: unknown[]) => {
      if (!deps.isTrustedSender(event)) throw new Error('Untrusted sender');
      return fn(...args);
    });
  };
  // One-way messages can't report errors back, so bad ones are dropped (and logged).
  const listen = <T>(channel: string, schema: z.ZodType<T>, fn: (payload: T) => void) => {
    ipcMain.on(channel, (event: unknown, payload: unknown) => {
      if (!deps.isTrustedSender(event)) return;
      const parsed = schema.safeParse(payload);
      if (!parsed.success) {
        deps.log?.(`dropped malformed ${channel} message`);
        return;
      }
      fn(parsed.data);
    });
  };

  handle(IPC.ask, (payload) => {
    const { question } = AskPayload.parse(payload);
    // Fire and forget: progress and errors reach the renderer as events.
    void deps.ask(question).catch(() => {});
  });
  handle(IPC.summarize, () => {
    void deps.summarize().catch(() => {});
  });
  handle(IPC.cancel, () => deps.cancel());
  handle(IPC.reset, () => deps.reset());
  handle(IPC.getSettings, () => deps.settings.publicSettings());
  handle(IPC.updateSettings, (patch) => {
    deps.settings.update(patch as Partial<Settings>);
    return deps.settings.publicSettings();
  });
  handle(IPC.setApiKey, (key) => {
    deps.settings.setApiKey(ApiKeyPayload.parse(key));
    return deps.settings.publicSettings();
  });
  handle(IPC.clearApiKey, () => {
    deps.settings.clearApiKey();
    return deps.settings.publicSettings();
  });
  handle(IPC.setClickThrough, (enabled) => deps.setClickThrough(BooleanPayload.parse(enabled)));
  handle(IPC.hide, () => deps.hide());
  handle(IPC.quit, () => deps.quit());
  handle(IPC.openSessionsFolder, () => deps.openSessionsFolder());
  handle(IPC.prepareTranscriber, () => deps.prepareTranscriber());
  handle(IPC.resolveLink, (id, open) => deps.resolveLink(LinkId.parse(id), BooleanPayload.parse(open)));

  listen(IPC.audioChunk, AudioPayload, (chunk) => deps.pushAudio(chunk));
  listen(IPC.listeningState, BooleanPayload, (listening) => deps.setListening(listening));
}
