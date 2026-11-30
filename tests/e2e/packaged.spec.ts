import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { startMockAnthropic } from '../integration/mock-anthropic';
import { ensureSpeechWav, MODEL_CACHE, readWav16 } from '../helpers/speech';

// Smoke test of the packaged app (npm run dist): the installed layout is different
// (asar archive, unpacked native modules), and dev/test hooks must be ignored.

const EXE = resolve('dist/win-unpacked/Cheeeeting.exe');

test.skip(!existsSync(EXE), 'run `npm run dist` first');

test('the packaged app answers, transcribes speech locally, and ignores dev hooks', async () => {
  test.setTimeout(180_000);
  const mock = await startMockAnthropic();
  const profile = mkdtempSync(join(tmpdir(), 'cheeeeting-packaged-'));
  const hookDir = mkdtempSync(join(tmpdir(), 'cheeeeting-hook-'));
  cpSync(MODEL_CACHE, join(profile, 'models'), { recursive: true }); // skip the first-run download
  const env = { ...process.env } as Record<string, string>;
  for (const name of ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_PROFILE']) delete env[name];

  const app = await electron.launch({
    executablePath: EXE,
    args: [`--user-data-dir=${profile}`],
    env: {
      ...env,
      ANTHROPIC_BASE_URL: mock.url,
      ANTHROPIC_API_KEY: 'sk-ant-api03-packaged-smoke-0123456789abcdef',
      CHEEEETING_USER_DATA: hookDir, // must be ignored when packaged
      ELECTRON_RENDERER_URL: 'https://example.com', // must be ignored when packaged
    },
  });
  try {
    const info = await app.evaluate(({ app: a }) => ({
      packaged: a.isPackaged,
      userData: a.getPath('userData'),
      // Both AI SDKs must ship inside the package.
      sdks: ['@anthropic-ai/sdk', '@google/genai'].map((m) => {
        try {
          return typeof (process as unknown as { mainModule: NodeJS.Module }).mainModule.require(m);
        } catch (err) {
          return String(err);
        }
      }),
    }));
    expect(info.packaged).toBe(true);
    for (const loaded of info.sdks) expect(['object', 'function']).toContain(loaded); // not an error message
    expect(resolve(info.userData).toLowerCase()).toBe(resolve(profile).toLowerCase());

    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { name: 'Cheeeeting' })).toBeVisible();
    expect(page.url()).toMatch(/^file:.*index\.html$/);

    await page.getByRole('textbox', { name: 'Ask a question' }).fill('hello');
    await page.keyboard.press('Enter');
    await expect(page.locator('.markdown')).toHaveText('Hello from the mock.');

    const samples = Array.from(readWav16(ensureSpeechWav()));
    await page.evaluate(async (data) => {
      const api = (window as unknown as { cheeeeting: import('../../src/shared/types').CheeeetingApi }).cheeeeting;
      await api.prepareTranscriber();
      api.reportListening(true);
      api.sendAudio({ source: 'system', samples: new Float32Array(data), startedAt: Date.now() });
    }, samples);
    await expect(page.getByRole('log', { name: 'Live transcript' })).toContainText('enterprise', {
      timeout: 120_000,
      ignoreCase: true,
    });
  } finally {
    await app.close().catch(() => {});
    await mock.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(hookDir, { recursive: true, force: true });
  }
});
