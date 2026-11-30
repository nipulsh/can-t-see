import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI } from '@google/genai';
import {
  app,
  BrowserWindow,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  safeStorage,
  screen,
  session,
  shell,
  Tray,
  utilityProcess,
  type IpcMainInvokeEvent,
} from 'electron';
import { APP_NAME, DEFAULT_HOTKEYS, IPC, type AppEvent } from '../shared/types';
import { captureScreen } from './capture';
import { ClaudeProvider } from './ai/claude';
import { GeminiProvider } from './ai/gemini';
import type { ModelProvider } from './ai/provider';
import { AutoAnswerer } from './auto-answer';
import { AskService } from './claude/ask-service';
import { Conversation } from './claude/history';
import { createHotkeyHandlers } from './hotkey-actions';
import { registerHotkeys } from './hotkeys';
import { registerIpc } from './ipc';
import { LinkConfirmer } from './link-confirmer';
import { applyOverlayBehavior, overlayWindowOptions, setClickThrough } from './overlay-window';
import { configurePermissions, handleDisplayMediaRequests, hardenWebContents, isTrustedRendererUrl } from './security';
import { SessionRecorder } from './sessions';
import { SettingsStore } from './settings-store';
import { Transcriber, type WorkerHandle } from './transcription/transcriber';
import { TranscriptContext, TranscriptStore } from './transcription/transcript';
import { trayMenuTemplate } from './tray';

const isDev = !app.isPackaged;
// Development and test hooks only. The installed app ignores them.
if (isDev && process.env.CHEEEETING_USER_DATA) app.setPath('userData', process.env.CHEEEETING_USER_DATA);
const devServerUrl = isDev ? process.env.ELECTRON_RENDERER_URL : undefined;
const geminiBaseUrl = isDev ? process.env.CHEEEETING_GEMINI_BASE_URL : undefined;

const rendererFile = join(__dirname, '../renderer/index.html');
const resourcesDir = join(__dirname, '../../resources');
const log = (message: string, detail?: unknown) => console.log(`[cheeeeting] ${message}`, detail ?? '');
const isTrustedUrl = (url: string) => isTrustedRendererUrl(url, { devServerUrl, rendererFile });

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let clickThrough = false;
let listening = false;
let refreshTray = () => {};

function send(event: AppEvent): void {
  if (win && !win.isDestroyed()) win.webContents.send(IPC.event, event);
}

function currentDisplay() {
  return win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
}

function showOverlay(): void {
  // showInactive: the overlay appears without stealing focus from the app you're in.
  if (win && !win.isVisible()) win.showInactive();
}

function setClickThroughMode(enabled: boolean): void {
  if (!win) return;
  clickThrough = enabled;
  setClickThrough(win, enabled);
  send({ type: 'click-through-changed', enabled });
}

/**
 * Listening is started by the page (it owns the audio). Capturing computer audio
 * needs a user gesture, which a hotkey or tray click doesn't give the page, so
 * the toggle runs as a gesture via executeJavaScript.
 */
function toggleListening(): void {
  if (!win) return;
  showOverlay();
  void win.webContents
    .executeJavaScript('window.dispatchEvent(new Event("cheeeeting:toggle-listening"))', true)
    .catch((err) => log('could not toggle listening', err));
}

function createWindow(confirmOpen: (url: string) => Promise<boolean>): BrowserWindow {
  const display = screen.getPrimaryDisplay();
  const window = new BrowserWindow(
    overlayWindowOptions(join(__dirname, '../preload/index.js'), display.workArea, process.platform),
  );
  applyOverlayBehavior(window, process.platform);
  hardenWebContents(window.webContents, {
    openExternal: (url) => shell.openExternal(url),
    confirmOpen,
    isAllowedNavigation: isTrustedUrl,
  });
  window.once('ready-to-show', () => window.showInactive());
  window.on('show', () => refreshTray());
  window.on('hide', () => refreshTray());
  window.on('closed', () => {
    if (win === window) win = null;
  });
  if (devServerUrl) void window.loadURL(devServerUrl);
  else void window.loadFile(rendererFile);
  return window;
}

function main(): void {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.setAppUserModelId('app.cheeeeting.overlay');

  app.whenReady().then(() => {
    const userData = app.getPath('userData');
    const sessionsDir = join(userData, 'sessions');
    const modelCache = (isDev && process.env.CHEEEETING_MODEL_CACHE) || join(userData, 'models');

    configurePermissions(session.defaultSession, isTrustedUrl);
    handleDisplayMediaRequests(session.defaultSession, {
      isTrustedUrl,
      getScreenSource: async () =>
        (await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }))[0],
    });

    const settings = new SettingsStore({ dir: userData, encryptor: safeStorage, env: process.env });
    const applyLoginItem = () => {
      if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: settings.get().startWithWindows });
    };
    applyLoginItem();

    const transcript = new TranscriptStore();
    const transcriptContext = new TranscriptContext(transcript, { now: Date.now });
    const recorder = new SessionRecorder({
      dir: sessionsDir,
      enabled: () => settings.get().saveSessions,
      onError: (err) => log('could not save the session file', err),
    });

    // Created below, once the ask service exists.
    let autoAnswer: AutoAnswerer | undefined;

    const transcriber = new Transcriber({
      spawn: () =>
        utilityProcess.fork(join(__dirname, 'transcriber.js'), [], {
          serviceName: `${APP_NAME} speech engine`,
        }) as unknown as WorkerHandle,
      cacheDir: modelCache,
      getModel: () => settings.get().transcriptionModel,
      getLanguage: () => settings.get().transcriptionLanguage,
      onStatus: (state) => send({ type: 'transcriber-status', state }),
      onText: (source, text, startedAt) => {
        const line = transcript.add(source, text, startedAt);
        send({ type: 'transcript-line', line });
        recorder.addLine(line);
        autoAnswer?.onLine(line);
      },
      onDropped: (count) => send({ type: 'transcription-dropped', count }),
    });

    const askService = new AskService({
      // Decided per question by the key, so a newly saved key takes effect at once:
      // sk-ant-… goes to Claude, any other key (AIza…) to Gemini.
      getProvider: (): ModelProvider => {
        const active = settings.activeProvider();
        if (active.provider === 'gemini') {
          return new GeminiProvider(
            () =>
              new GoogleGenAI({
                apiKey: active.apiKey,
                ...(geminiBaseUrl ? { httpOptions: { baseUrl: geminiBaseUrl } } : {}),
              }),
          );
        }
        // With no stored key, the Anthropic SDK falls back to ANTHROPIC_API_KEY.
        return new ClaudeProvider(() => new Anthropic({ apiKey: active.apiKey }), log);
      },
      capture: () => captureScreen({ desktopCapturer, display: currentDisplay(), maxEdge: settings.get().maxImageEdge }),
      getSettings: () => settings.get(),
      emit: send,
      conversation: new Conversation(20),
      transcript: transcriptContext,
      onAnswer: (record) => recorder.addAnswer(record.kind, record.question, record.answer),
      log,
    });

    autoAnswer = new AutoAnswerer({
      enabled: () => settings.get().autoAnswer,
      listening: () => listening,
      busy: () => askService.busy,
      includeMic: () => !settings.get().listenSystem,
      ask: (heard) => void askService.ask('', { auto: { heard } }),
      now: Date.now,
    });

    const resetSession = () => {
      askService.reset();
      transcript.clear();
      recorder.newSession();
    };

    const openSessionsFolder = async () => {
      mkdirSync(sessionsDir, { recursive: true });
      const problem = await shell.openPath(sessionsDir);
      if (problem) log('could not open the sessions folder', problem);
    };

    const links = new LinkConfirmer({ send });
    win = createWindow((url) => {
      showOverlay();
      return links.confirm(url);
    });

    const toggleVisibility = () => {
      if (!win) return;
      if (win.isVisible()) win.hide();
      else win.showInactive();
    };

    const trayIcon = nativeImage.createFromPath(join(resourcesDir, 'tray.png'));
    tray = new Tray(trayIcon.isEmpty() ? nativeImage.createEmpty() : trayIcon.resize({ width: 16, height: 16 }));
    tray.setToolTip(APP_NAME);
    tray.on('click', toggleVisibility);
    refreshTray = () => {
      tray?.setContextMenu(
        Menu.buildFromTemplate(
          trayMenuTemplate(
            { visible: win?.isVisible() ?? false, listening },
            { toggleVisibility, toggleListening, newChat: resetSession, openSessions: () => void openSessionsFolder(), quit: () => app.quit() },
          ),
        ),
      );
    };
    refreshTray();

    registerIpc(ipcMain, {
      isTrustedSender: (event) => {
        const e = event as IpcMainInvokeEvent;
        return !!win && e.sender === win.webContents && !!e.senderFrame && isTrustedUrl(e.senderFrame.url);
      },
      ask: (question) => askService.ask(question),
      summarize: () => askService.summarize(),
      cancel: () => askService.cancel(),
      reset: resetSession,
      settings: {
        publicSettings: () => settings.publicSettings(),
        update: (patch) => {
          const next = settings.update(patch);
          applyLoginItem();
          return next;
        },
        setApiKey: (key) => settings.setApiKey(key),
        clearApiKey: () => settings.clearApiKey(),
      },
      setClickThrough: setClickThroughMode,
      hide: () => win?.hide(),
      quit: () => app.quit(),
      openSessionsFolder,
      prepareTranscriber: () => transcriber.prepare(),
      resolveLink: (id, open) => links.resolve(id, open),
      pushAudio: (chunk) => {
        if (listening) transcriber.push(chunk);
      },
      setListening: (on) => {
        listening = on;
        refreshTray();
      },
      log,
    });

    const hotkeys = registerHotkeys(
      globalShortcut,
      settings.publicSettings().activeHotkeys ?? DEFAULT_HOTKEYS,
      createHotkeyHandlers({
        getWindow: () => win,
        send,
        reset: resetSession,
        cancel: () => askService.cancel(),
        toggleListening,
        isClickThrough: () => clickThrough,
        setClickThrough: setClickThroughMode,
        workArea: () => currentDisplay().workArea,
      }),
      (err) => log('hotkey handler failed', err),
    );
    if (hotkeys.failed.length > 0) {
      log('could not register hotkeys', hotkeys.failed);
      win.webContents.once('did-finish-load', () => send({ type: 'hotkeys-failed', accelerators: hotkeys.failed }));
    }

    app.on('will-quit', () => {
      hotkeys.unregister();
      transcriber.stop();
    });
    app.on('second-instance', () => showOverlay());
  });

  app.on('window-all-closed', () => app.quit());
}

main();
