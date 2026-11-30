# Cheeeeting

A personal AI overlay for Windows. It sees your screen and hears your call, and Claude answers in a small always-on-top window that screen sharing and recordings don't capture.

- **Ask about your screen**: press `Ctrl+Alt+Enter` to send a screenshot (plus whatever you typed) to Claude. The answer streams into the overlay.
- **Hindi, English and Hinglish**: the spoken language is detected automatically (or set it in Settings). Hindi appears in Devanagari, and Claude or Gemini answers in the language you use.
- **Live transcript**: your microphone ("You") and the computer's audio ("Them", e.g. a Meet or Zoom call) are transcribed on your PC with Whisper. Audio is never uploaded.
- **Automatic answers**: while listening, when someone asks a question (Hindi, English or Hinglish) the answer appears on its own, no click needed. Answers are listed newest first. Turn it off in Settings.
- **During a call**: "What should I say?", "Recap", and every question you ask include what was said.
- **After a call**: "Summarize" writes a summary, decisions, action items and a follow-up email draft.
- **Sessions**: each session's transcript and answers are saved as a Markdown file.

## Install

```powershell
npm install
npm run dist        # builds dist\Cheeeeting Setup 1.0.0.exe
```

Run the installer. It isn't code-signed, so Windows SmartScreen shows "Windows protected your PC". Click **More info → Run anyway**. After installing, Cheeeeting starts and sits in the system tray.

For development: `npm run dev`.

## First run

1. **API key**: Settings opens automatically. Paste your Anthropic API key (`sk-ant-…`). It's encrypted with Windows DPAPI. You can use the `ANTHROPIC_API_KEY` environment variable instead.
2. **Microphone access**: in Windows Settings → Privacy & security → Microphone, turn on *Let desktop apps access your microphone*.
3. **Speech model**: the first time you press **Listen**, the speech model downloads once from Hugging Face (about 250 MB for the default Hindi-capable `small` model; 80 MB if you choose English only). After that, transcription works offline.
4. **Headphones**: with speakers, your microphone also hears the other people, so their words show up twice ("Them" and "You").

## Hotkeys

| Keys | Action |
|---|---|
| `Ctrl+Alt+Enter` | Screenshot + ask (uses the typed question, or works out what you need) |
| `Ctrl+Alt+L` | Start / stop listening |
| `Ctrl+Alt+Space` | Type a question |
| `Ctrl+Alt+H` | Show / hide the overlay |
| `Ctrl+Alt+T` | Click-through mode (mouse passes through the overlay) |
| `Ctrl+Alt+R` | New chat (starts a new session) |
| `Ctrl+Alt+Backspace` | Stop the current answer |
| `Ctrl+Alt+Arrows` | Move the overlay |

To change a hotkey, edit `%APPDATA%\Cheeeeting\settings.json` and restart the app:

```json
{ "hotkeys": { "toggleListening": "Control+Shift+L" } }
```

The tray icon menu has Show/Hide, Start/Stop listening, New chat, Open sessions folder and **Quit**.

## Settings

- **Effort**: low (default, fastest), medium or high.
- **Screenshot size**: 1280, 1920 (default) or 2576 px on the longest edge.
- **Answer questions automatically**: on by default; uses the transcript only (no screenshot), at most one answer every 6 seconds.
- **Microphone / Computer audio**: which sources to transcribe.
- **Spoken language**: Automatic (Hindi or English, default), English, or Hindi. Anything other than English automatically uses a multilingual model (`small`).
- **Speech model**: English-only (fast), or multilingual: `base` (rough Hindi), `small` (recommended for Hindi), `large-v3-turbo` (best Hindi, about 900 MB, slow on CPU).
- **Save sessions**: writes `%APPDATA%\Cheeeeting\sessions\<date>.md`. These files are plain text.
- **Start with Windows**: installed app only.

## How it works

- **Overlay**: an Electron window with `setContentProtection(true)`, so Windows excludes it from capture (`WDA_EXCLUDEFROMCAPTURE`). Prompts like "Open this link?" are shown inside the overlay too, because native dialogs would appear in screen shares.
- **Audio**: microphone via `getUserMedia`, computer audio via Windows loopback (`getDisplayMedia` answered by the main process). A voice detector cuts speech into utterances, and Whisper (transformers.js + onnxruntime) transcribes them in a background process.
- **Claude**: model `claude-opus-5-5`, streamed, with adaptive thinking. Server-side refusal fallbacks and prompt caching are on. The chat is append-only. It starts fresh after 20 turns, or when the history nears the API's request size limit.
- **Security**: the page is sandboxed with a strict CSP. IPC is sender-checked and validated. Only our page may use the microphone or capture audio. Text in screenshots and transcripts is marked as data, not instructions.

## Tests

```powershell
npm run test:unit         # Vitest: main-process logic + React UI
npm run test:integration  # Vitest: real SDK vs. a mock API, real Whisper on synthesized speech; then Playwright e2e
npm run test:packaged     # builds the installer layout and smoke-tests it
npm run typecheck
```

The e2e tests drive the real app with a fake microphone that plays synthesized speech, and use real screen capture. All traffic goes to a local mock of the API, so nothing leaves the machine.

## Layout

```
src/shared/types.ts             contract shared by main, preload and renderer
src/main/index.ts               Electron wiring (window, tray, hotkeys, IPC, worker)
src/main/claude/                prompts, request params, history, errors, AskService
src/main/transcription/         transcript store/context, worker engine, Transcriber, worker entry
src/main/sessions.ts            Markdown session files
src/main/capture.ts             screenshot + resize + JPEG under the 5 MB API limit
src/main/security.ts            navigation, link, permission and capture lockdown
src/main/ipc.ts                 validated, sender-checked IPC
src/renderer/audio/             capture (mic + loopback) and the speech chunker
src/renderer/                   React UI
scripts/make-icons.mjs          draws resources/icon.png and tray.png
tests/                          unit, integration, e2e, helpers
```
