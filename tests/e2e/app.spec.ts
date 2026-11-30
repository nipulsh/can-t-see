import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { answer, sentApiKey, startMockAnthropic, type MockServer } from '../integration/mock-anthropic';
import { ensureHindiWav16, ensureSpeechWav, MODEL_CACHE } from '../helpers/speech';
import { startMockGemini, type MockGemini } from '../integration/mock-gemini';

// Real built app (out/) + real Electron + real screen capture + real audio pipeline and
// local Whisper, talking to a local mock of the API. Nothing leaves this machine.

const ENV_KEY = 'sk-ant-api03-e2e-env-key-0123456789abcdefghij';
const STORED_KEY = 'sk-ant-api03-e2e-stored-key-0123456789abcdefgh';
const WDA_EXCLUDEFROMCAPTURE = 0x11;

let mock: MockServer;
let gemini: MockGemini;
let app: ElectronApplication | undefined;
let page: Page;
let userData: string;

async function launch(opts: { args?: string[]; settings?: object } = {}) {
  if (opts.settings) writeFileSync(join(userData, 'settings.json'), JSON.stringify(opts.settings));
  const env = { ...process.env } as Record<string, string>;
  for (const name of ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_PROFILE', 'ELECTRON_RENDERER_URL', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']) delete env[name];
  app = await electron.launch({
    args: [resolve('.'), ...(opts.args ?? [])],
    env: {
      ...env,
      ANTHROPIC_BASE_URL: mock.url,
      ANTHROPIC_API_KEY: ENV_KEY,
      CHEEEETING_USER_DATA: userData,
      CHEEEETING_MODEL_CACHE: MODEL_CACHE,
      CHEEEETING_GEMINI_BASE_URL: gemini.url,
    },
  });
  page = await app.firstWindow();
  await expect(page.getByRole('heading', { name: 'Cheeeeting' })).toBeVisible();
}

test.beforeEach(async () => {
  mock = await startMockAnthropic();
  gemini = await startMockGemini();
  userData = mkdtempSync(join(tmpdir(), 'cheeeeting-e2e-'));
});

test.afterEach(async () => {
  await app?.close().catch(() => {});
  app = undefined;
  await mock?.close();
  await gemini?.close();
  rmSync(userData, { recursive: true, force: true });
});

const askBox = () => page.getByRole('textbox', { name: 'Ask a question' });

function windowDisplayAffinity(hwnd: string): number {
  const script = [
    'Add-Type -TypeDefinition @"',
    'using System; using System.Runtime.InteropServices;',
    'public static class Wda { [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr h, out uint a); }',
    '"@',
    `$a = [uint32]0; [void][Wda]::GetWindowDisplayAffinity([IntPtr]::new([long]${hwnd}), [ref]$a); $a`,
  ].join('\n');
  return Number(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]).toString().trim());
}

test.describe('overlay and answers', () => {
  test.beforeEach(() => launch());

  test('the window is an always-on-top overlay that Windows excludes from screen capture', async () => {
    // The DOM can be ready before Electron's ready-to-show has revealed the window.
    await expect
      .poll(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible()))
      .toBe(true);
    const info = await app!.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]!;
      return {
        onTop: w.isAlwaysOnTop(),
        contentProtected: w.isContentProtected(),
        hwnd: w.getNativeWindowHandle().readBigUInt64LE(0).toString(),
      };
    });
    expect(info).toMatchObject({ onTop: true, contentProtected: true });
    test.skip(process.platform !== 'win32', 'display affinity is a Windows API');
    expect(windowDisplayAffinity(info.hwnd)).toBe(WDA_EXCLUDEFROMCAPTURE);
  });

  test('asking a question captures the screen, calls the API and streams the answer', async () => {
    await askBox().fill('What is on my screen?');
    await page.keyboard.press('Enter');
    await expect(page.locator('.markdown')).toHaveText('Hello from the mock.');

    const body = mock.requests[0]!.body;
    expect(sentApiKey(mock.requests[0]!)).toBe(ENV_KEY);
    const [image, text] = body.messages[0].content;
    expect(text).toEqual({ type: 'text', text: 'What is on my screen?' });
    const jpeg = Buffer.from(image.source.data, 'base64');
    expect(jpeg.subarray(0, 3).toString('hex')).toBe('ffd8ff'); // a real JPEG from desktopCapturer
  });

  test('HTML in an answer is shown as text, never executed', async () => {
    mock.enqueue(answer({ text: ['hi <img src=x onerror="document.title=\'pwned\'"> <script>document.title="pwned"</script>'] }));
    await askBox().fill('q');
    await page.keyboard.press('Enter');
    await expect(page.locator('.markdown')).toContainText('hi');
    await expect(page.locator('.markdown img, .markdown script')).toHaveCount(0);
    expect(await page.title()).toBe('Cheeeeting');
  });

  test('a link in an answer asks inside the overlay first, and Cancel keeps you here', async () => {
    mock.enqueue(answer({ text: ['See [the docs](https://example.com/docs).'] }));
    await askBox().fill('q');
    await page.keyboard.press('Enter');
    const before = page.url();
    // The app blocks the navigation the click starts. Playwright then keeps waiting for that
    // navigation to finish, so from here the test reads and clicks through the DOM directly.
    await page.getByRole('link', { name: 'the docs' }).click({ noWaitAfter: true });
    const promptText = () =>
      page.evaluate(() => document.querySelector('[role="dialog"][aria-label="Open link?"]')?.textContent ?? null);
    await expect.poll(promptText).toContain('https://example.com/docs');
    await page.evaluate(() =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === 'Cancel')!.click(),
    );
    await expect.poll(promptText).toBeNull();
    expect(await page.evaluate(() => location.href)).toBe(before);
  });

  test('"Summarize" with nothing yet explains instead of calling the API', async () => {
    await page.getByRole('button', { name: 'Summarize' }).click();
    await expect(page.getByRole('alert')).toContainText('Nothing to summarize yet');
    expect(mock.requests).toHaveLength(0);
  });

  test('a key saved in Settings is encrypted on disk and replaces the environment key', async () => {
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByLabel('Anthropic API key').fill(STORED_KEY);
    await page.getByRole('button', { name: 'Save key' }).click();
    await expect(page.getByText('Key saved and encrypted on this PC.')).toBeVisible();

    const keyFile = join(userData, 'api-key.bin');
    expect(existsSync(keyFile)).toBe(true);
    expect(readFileSync(keyFile).toString('latin1')).not.toContain('sk-ant-');

    await askBox().fill('q');
    await page.keyboard.press('Enter');
    await expect(page.locator('.markdown')).toHaveText('Hello from the mock.');
    expect(sentApiKey(mock.requests[0]!)).toBe(STORED_KEY);
  });

  test('a Gemini key works: it is saved encrypted and questions go to Gemini with the screenshot', async () => {
    const GEMINI_KEY = 'AIzaSyE2e-0123456789abcdefghijklmnopqrstu';
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByLabel('API key').fill(GEMINI_KEY);
    await page.getByRole('button', { name: 'Save key' }).click();
    await expect(page.getByText('Answers come from Gemini (Google).')).toBeVisible();
    expect(readFileSync(join(userData, 'api-key.bin')).toString('latin1')).not.toContain('AIza');

    await askBox().fill('What is on my screen?');
    await page.keyboard.press('Enter');
    await expect(page.locator('.markdown')).toHaveText('Hello from Gemini.');

    expect(mock.requests).toHaveLength(0); // nothing went to Anthropic
    const req = gemini.requests[0]!;
    expect(req.model).toBe('gemini-3.8-flash');
    expect(req.headers['x-goog-api-key']).toBe(GEMINI_KEY);
    const [image, text] = req.body.contents[0].parts;
    expect(text).toEqual({ text: 'What is on my screen?' });
    expect(Buffer.from(image.inlineData.data, 'base64').subarray(0, 3).toString('hex')).toBe('ffd8ff');
  });

  test('the page has no Node access and only the small bridge API', async () => {
    const globals = await page.evaluate(() => ({
      require: typeof (window as unknown as { require?: unknown }).require,
      process: typeof (window as unknown as { process?: unknown }).process,
      bridge: Object.keys((window as unknown as { cheeeeting: object }).cheeeeting).sort(),
    }));
    expect(globals.require).toBe('undefined');
    expect(globals.process).toBe('undefined');
    expect(globals.bridge).toEqual(
      [
        'ask', 'cancel', 'clearApiKey', 'getSettings', 'hide', 'onEvent', 'openSessionsFolder', 'prepareTranscriber',
        'quit', 'reportListening', 'reset', 'resolveLink', 'sendAudio', 'setApiKey', 'setClickThrough', 'summarize',
        'updateSettings',
      ].sort(),
    );
  });

  test('the page cannot navigate away to a local file', async () => {
    const before = page.url();
    await page.evaluate(() => {
      window.location.href = 'file:///C:/Windows/win.ini';
    });
    await page.waitForTimeout(500);
    expect(page.url()).toBe(before);
  });

  test('global hotkeys are registered while the app runs', async () => {
    const registered = await app!.evaluate(({ globalShortcut }) =>
      ['Control+Alt+Enter', 'Control+Alt+Space', 'Control+Alt+H', 'Control+Alt+L', 'Control+Alt+R'].map((a) =>
        globalShortcut.isRegistered(a),
      ),
    );
    if (registered.every(Boolean)) return;
    // Another copy of the app (e.g. the installed one) owns them: the user must be told.
    await expect(page.getByText(/Couldn't register .*Control\+Alt/)).toBeVisible();
  });

  test('Quit really quits', async () => {
    const closed = app!.waitForEvent('close');
    await page.evaluate(() => void (window as unknown as { cheeeeting: { quit(): Promise<void> } }).cheeeeting.quit());
    await closed;
  });
});

test.describe('listening', () => {
  test('microphone speech is transcribed locally, shown live, used in the next question and saved', async () => {
    test.setTimeout(180_000);
    const wav = ensureSpeechWav();
    await launch({
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${wav}%noloop`],
      settings: { listenMic: true, listenSystem: false },
    });
    await page.getByRole('button', { name: 'Listen' }).click();
    await expect(page.getByRole('button', { name: 'Stop listening' })).toBeVisible();

    const transcript = page.getByRole('log', { name: 'Live transcript' });
    await expect(transcript).toContainText('enterprise', { timeout: 120_000, ignoreCase: true });
    await expect(transcript).toContainText('You');

    await page.getByRole('button', { name: 'What should I say?' }).click();
    await expect(page.locator('.markdown')).toHaveText('Hello from the mock.');
    const content = mock.requests[0]!.body.messages[0].content as Array<{ type: string; text?: string }>;
    const block = content.find((b) => b.text?.startsWith('<live_transcript>'));
    expect(block?.text).toMatch(/\[You\] .*enterprise/i);

    await page.getByRole('button', { name: 'Stop listening' }).click();
    const sessions = join(userData, 'sessions');
    const [file] = readdirSync(sessions);
    const saved = readFileSync(join(sessions, file!), 'utf8');
    expect(saved).toMatch(/You:\*\* .*enterprise/i);
    expect(saved).toContain('Hello from the mock.');
  });

  test('Hindi speech is transcribed into Devanagari with automatic language detection, and goes to the AI', async () => {
    test.setTimeout(240_000);
    const wav = ensureHindiWav16();
    // Default settings: English-only model + automatic language -> the app must switch to the multilingual model by itself.
    await launch({
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${wav}%noloop`],
      settings: { listenMic: true, listenSystem: false, transcriptionModel: 'base.en' },
    });
    await page.getByRole('button', { name: 'Listen' }).click();
    const transcript = page.getByRole('log', { name: 'Live transcript' });
    await expect(transcript).toContainText('खाना', { timeout: 180_000 });
    const shown = (await transcript.textContent()) ?? '';
    expect((shown.match(/[ऀ-ॿ]/g) ?? []).length).toBeGreaterThan(40);

    await page.getByRole('button', { name: 'What should I say?' }).click();
    await expect(page.locator('.markdown')).toHaveText('Hello from the mock.');
    const content = mock.requests[0]!.body.messages[0].content as Array<{ type: string; text?: string }>;
    expect(content.find((b) => b.text?.startsWith('<live_transcript>'))?.text).toContain('खाना');
  });

  test('computer audio starts from the button and from the hotkey/tray path', async () => {
    await launch({ settings: { listenMic: false, listenSystem: true } });
    await page.getByRole('button', { name: 'Listen' }).click();
    await expect(page.getByRole('button', { name: 'Stop listening' })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.getByRole('button', { name: 'Stop listening' }).click();

    // What the hotkey and tray do: run the toggle as a user gesture from the main process.
    await app!.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(
        'window.dispatchEvent(new Event("cheeeeting:toggle-listening"))',
        true,
      ),
    );
    await expect(page.getByRole('button', { name: 'Stop listening' })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('the microphone permission is not available to anything but our page', async () => {
    await launch();
    const result = await page.evaluate(async () => {
      const frame = document.createElement('iframe');
      frame.src = 'https://example.com';
      document.body.appendChild(frame);
      await new Promise((r) => setTimeout(r, 300));
      return document.querySelectorAll('iframe').length;
    });
    // The iframe element exists, but CSP (frame-src 'none') keeps any page from loading into it.
    expect(result).toBe(1);
    const frames = page.frames().map((f) => f.url());
    expect(frames.some((u) => u.includes('example.com'))).toBe(false);
  });
});
