import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';

// electron-vite defaults: src/main/index.ts, src/preload/index.ts, src/renderer/index.html.
// The main build has a second entry: the transcription worker (an Electron utility process).
// No React plugin on purpose: React Refresh injects an inline script that our strict
// Content-Security-Policy (script-src 'self') would block. The renderer reloads fully on change.
export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          transcriber: resolve(__dirname, 'src/main/transcription/worker.ts'),
        },
      },
    },
  },
  preload: {},
  renderer: {
    build: { minify: true },
  },
});
