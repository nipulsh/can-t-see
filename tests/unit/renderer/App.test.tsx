// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../../../src/renderer/App';
import type { StartAudioCapture } from '../../../src/renderer/audio/capture';
import {
  DEFAULT_HOTKEYS,
  DEFAULT_SETTINGS,
  MAX_QUESTION_LENGTH,
  QUICK_QUESTIONS,
  type AppEvent,
  type AudioChunk,
  type CheeeetingApi,
  type PublicSettings,
} from '../../../src/shared/types';

function fakeApi(settings: Partial<PublicSettings> = {}) {
  let listener: ((e: AppEvent) => void) | undefined;
  const current: PublicSettings = { ...DEFAULT_SETTINGS, apiKeySource: 'stored', provider: 'claude', activeHotkeys: DEFAULT_HOTKEYS, ...settings };
  const api: CheeeetingApi = {
    ask: vi.fn(async () => {}),
    summarize: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    reset: vi.fn(async () => {}),
    getSettings: vi.fn(async () => ({ ...current })),
    updateSettings: vi.fn(async (patch) => ({ ...Object.assign(current, patch) })),
    setApiKey: vi.fn(async () => ({ ...Object.assign(current, { apiKeySource: 'stored' as const }) })),
    clearApiKey: vi.fn(async () => ({ ...Object.assign(current, { apiKeySource: 'none' as const }) })),
    setClickThrough: vi.fn(async () => {}),
    hide: vi.fn(async () => {}),
    quit: vi.fn(async () => {}),
    openSessionsFolder: vi.fn(async () => {}),
    prepareTranscriber: vi.fn(async () => {}),
    resolveLink: vi.fn(async () => {}),
    sendAudio: vi.fn(),
    reportListening: vi.fn(),
    onEvent: vi.fn((fn) => {
      listener = fn;
      return () => (listener = undefined);
    }),
  };
  const emit = (e: AppEvent) => act(() => listener!(e));
  return { api, emit };
}

function fakeAudio(opts: { fail?: Error } = {}) {
  const stop = vi.fn();
  let onChunk: ((c: AudioChunk) => void) | undefined;
  const start = vi.fn<StartAudioCapture>(async (o) => {
    if (opts.fail) throw opts.fail;
    onChunk = o.onChunk;
    return { stop, sources: [o.mic ? 'mic' : null, o.system ? 'system' : null].filter(Boolean) as never };
  });
  return { start, stop, chunk: (c: AudioChunk) => onChunk!(c) };
}

async function renderApp(settings?: Partial<PublicSettings>, audio = fakeAudio()) {
  const fake = fakeApi(settings);
  render(<App api={fake.api} startAudio={audio.start} />);
  await waitFor(() => expect(fake.api.getSettings).toHaveBeenCalled());
  await screen.findByRole('button', { name: /listen/i });
  return { ...fake, audio };
}

const box = () => screen.getByRole('textbox', { name: /ask/i });

describe('App: asking', () => {
  it('shows the name and the main hotkeys', async () => {
    await renderApp();
    expect(screen.getByText('Cheeeeting')).toBeInTheDocument();
    expect(screen.getByText(/Ctrl\+Alt\+Enter/)).toBeInTheDocument();
  });

  it('shows the hotkeys actually in use', async () => {
    await renderApp({ activeHotkeys: { ...DEFAULT_HOTKEYS, ask: 'Control+Shift+Space' } });
    expect(screen.getByText('Ctrl+Shift+Space')).toBeInTheDocument();
  });

  it('asks with the typed question on Enter and clears the box', async () => {
    const { api } = await renderApp();
    await userEvent.type(box(), 'What is on screen?{Enter}');
    expect(api.ask).toHaveBeenCalledWith('What is on screen?');
    expect(box()).toHaveValue('');
  });

  it('Shift+Enter adds a new line instead of asking', async () => {
    const { api } = await renderApp();
    await userEvent.type(box(), 'line one{Shift>}{Enter}{/Shift}line two');
    expect(api.ask).not.toHaveBeenCalled();
    expect(box()).toHaveValue('line one\nline two');
  });

  it('limits the question to what the app accepts', async () => {
    await renderApp();
    expect(box()).toHaveAttribute('maxLength', String(MAX_QUESTION_LENGTH));
  });

  it('puts the question back and explains when it could not be sent', async () => {
    const { api } = await renderApp();
    vi.mocked(api.ask).mockRejectedValueOnce(new Error("Error invoking remote method 'answer:ask': Error: too long"));
    await userEvent.type(box(), 'my long question{Enter}');
    await waitFor(() => expect(box()).toHaveValue('my long question'));
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't send/i);
  });

  it('renders the streamed answer as markdown', async () => {
    const { emit } = await renderApp();
    emit({ type: 'answer-started', requestId: 1, question: 'q', withScreenshot: true });
    expect(screen.getByText(/thinking/i)).toBeInTheDocument();
    emit({ type: 'answer-delta', requestId: 1, text: 'The answer is **42**' });
    expect(screen.getByText('42').tagName).toBe('STRONG');
  });

  it('never turns HTML in an answer into real elements', async () => {
    const { emit } = await renderApp();
    emit({ type: 'answer-started', requestId: 1, question: 'q', withScreenshot: true });
    emit({ type: 'answer-delta', requestId: 1, text: 'hi <img src=x onerror="window.pwned=1"> <script>window.pwned=2</script>' });
    expect(document.querySelector('.answer img')).toBeNull();
    expect(document.querySelector('.answer script')).toBeNull();
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
  });

  it('does not render javascript: links from an answer as clickable', async () => {
    const { emit } = await renderApp();
    emit({ type: 'answer-started', requestId: 1, question: 'q', withScreenshot: true });
    emit({ type: 'answer-delta', requestId: 1, text: '[click me](javascript:alert(1))' });
    const link = screen.queryByRole('link', { name: 'click me' });
    expect(link?.getAttribute('href') ?? '').not.toMatch(/^javascript:/i);
  });

  it('shows errors and refusals', async () => {
    const { emit } = await renderApp();
    emit({ type: 'answer-started', requestId: 1, question: 'q', withScreenshot: true });
    emit({ type: 'answer-error', requestId: 1, message: 'Rate limited by the API.' });
    expect(screen.getByRole('alert')).toHaveTextContent('Rate limited by the API.');
    emit({ type: 'answer-started', requestId: 2, question: 'q', withScreenshot: true });
    emit({ type: 'answer-refused', requestId: 2, message: 'Claude declined to answer.' });
    expect(screen.getByRole('alert')).toHaveTextContent('Claude declined to answer.');
  });

  it('the ask hotkey sends whatever is in the box', async () => {
    const { api, emit } = await renderApp();
    await userEvent.type(box(), 'from hotkey');
    emit({ type: 'hotkey', action: 'ask' });
    expect(api.ask).toHaveBeenCalledWith('from hotkey');
  });

  it('the focus hotkey puts the cursor in the box', async () => {
    const { emit } = await renderApp();
    emit({ type: 'hotkey', action: 'focus-input' });
    expect(box()).toHaveFocus();
  });

  it('Escape cancels an answer in progress', async () => {
    const { api, emit } = await renderApp();
    emit({ type: 'answer-started', requestId: 1, question: 'q', withScreenshot: true });
    await userEvent.type(box(), '{Escape}');
    expect(api.cancel).toHaveBeenCalled();
  });

  it('warns when some hotkeys could not be registered', async () => {
    const { emit } = await renderApp();
    emit({ type: 'hotkeys-failed', accelerators: ['Control+Alt+H'] });
    expect(screen.getByText(/Control\+Alt\+H/)).toBeInTheDocument();
  });
});

describe('App: quick actions', () => {
  it('"What should I say?" and "Recap" ask preset questions; "Summarize" asks for a session summary', async () => {
    const { api } = await renderApp();
    await userEvent.click(screen.getByRole('button', { name: 'What should I say?' }));
    expect(api.ask).toHaveBeenLastCalledWith(QUICK_QUESTIONS.suggest);
    await userEvent.click(screen.getByRole('button', { name: 'Recap' }));
    expect(api.ask).toHaveBeenLastCalledWith(QUICK_QUESTIONS.recap);
    await userEvent.click(screen.getByRole('button', { name: 'Summarize' }));
    expect(api.summarize).toHaveBeenCalled();
  });

  it('a quick action keeps whatever is typed in the box', async () => {
    await renderApp();
    await userEvent.type(box(), 'draft');
    await userEvent.click(screen.getByRole('button', { name: 'Recap' }));
    expect(box()).toHaveValue('draft');
  });
});

describe('App: listening', () => {
  it('Listen starts the mic and computer audio, loads the speech model and forwards audio', async () => {
    const { api, audio } = await renderApp();
    await userEvent.click(screen.getByRole('button', { name: 'Listen' }));
    expect(api.prepareTranscriber).toHaveBeenCalled();
    expect(audio.start).toHaveBeenCalledWith(expect.objectContaining({ mic: true, system: true }));
    await waitFor(() => expect(api.reportListening).toHaveBeenCalledWith(true));
    const chunk = { source: 'mic' as const, samples: new Float32Array(1600), startedAt: 1 };
    audio.chunk(chunk);
    expect(api.sendAudio).toHaveBeenCalledWith(chunk);
    expect(screen.getByRole('button', { name: 'Stop listening' })).toBeInTheDocument();
  });

  it('Stop listening stops capture and reports it', async () => {
    const { api, audio } = await renderApp();
    await userEvent.click(screen.getByRole('button', { name: 'Listen' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop listening' }));
    expect(audio.stop).toHaveBeenCalled();
    expect(api.reportListening).toHaveBeenLastCalledWith(false);
  });

  it('only uses the sources turned on in settings', async () => {
    const { audio } = await renderApp({ listenSystem: false });
    await userEvent.click(screen.getByRole('button', { name: 'Listen' }));
    expect(audio.start).toHaveBeenCalledWith(expect.objectContaining({ mic: true, system: false }));
  });

  it('explains when both sources are off instead of starting', async () => {
    const { audio } = await renderApp({ listenMic: false, listenSystem: false });
    await userEvent.click(screen.getByRole('button', { name: 'Listen' }));
    expect(audio.start).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/turn on the microphone or computer audio/i);
  });

  it('explains a blocked microphone in plain words', async () => {
    const audio = fakeAudio({ fail: new DOMException('Permission denied', 'NotAllowedError') });
    const { api } = await renderApp({}, audio);
    await userEvent.click(screen.getByRole('button', { name: 'Listen' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Privacy & security/i);
    expect(api.reportListening).not.toHaveBeenCalledWith(true);
    expect(screen.getByRole('button', { name: 'Listen' })).toBeInTheDocument();
  });

  it('the listening hotkey toggles listening', async () => {
    const { emit, audio } = await renderApp();
    emit({ type: 'hotkey', action: 'toggle-listening' });
    await waitFor(() => expect(audio.start).toHaveBeenCalledTimes(1));
    await screen.findByRole('button', { name: 'Stop listening' });
    emit({ type: 'hotkey', action: 'toggle-listening' });
    await waitFor(() => expect(audio.stop).toHaveBeenCalled());
  });

  it('toggles when the main process fires the gesture event (tray / hotkey path)', async () => {
    const { audio } = await renderApp();
    act(() => void window.dispatchEvent(new Event('cheeeeting:toggle-listening')));
    await waitFor(() => expect(audio.start).toHaveBeenCalledTimes(1));
  });

  it('shows speech-model download progress and errors', async () => {
    const { emit } = await renderApp();
    emit({ type: 'transcriber-status', state: { status: 'loading', progress: 42 } });
    expect(screen.getByText(/speech model.*42%/i)).toBeInTheDocument();
    emit({ type: 'transcriber-status', state: { status: 'error', message: 'Download failed.' } });
    expect(screen.getByText('Download failed.')).toBeInTheDocument();
    emit({ type: 'transcriber-status', state: { status: 'ready' } });
    expect(screen.queryByText(/speech model/i)).toBeNull();
  });

  it('shows the live transcript with who said what, and clears it on a new chat', async () => {
    const { emit } = await renderApp();
    emit({ type: 'transcript-line', line: { id: 1, source: 'system', text: 'What is the price?', at: 1 } });
    emit({ type: 'transcript-line', line: { id: 2, source: 'mic', text: 'Let me check.', at: 2 } });
    const transcript = screen.getByRole('log', { name: /transcript/i });
    expect(transcript).toHaveTextContent('Them');
    expect(transcript).toHaveTextContent('What is the price?');
    expect(transcript).toHaveTextContent('You');
    emit({ type: 'conversation-reset', reason: 'user' });
    expect(screen.queryByRole('log', { name: /transcript/i })).toBeNull();
  });

  it('keeps the transcript when only the chat history hits its limit', async () => {
    const { emit } = await renderApp();
    emit({ type: 'transcript-line', line: { id: 1, source: 'mic', text: 'still here', at: 1 } });
    emit({ type: 'conversation-reset', reason: 'limit' });
    expect(screen.getByRole('log', { name: /transcript/i })).toHaveTextContent('still here');
  });
});

describe('App: settings', () => {
  it('opens settings when there is no API key, and saves a key without showing it again', async () => {
    const { api } = await renderApp({ apiKeySource: 'none' });
    const keyBox = await screen.findByLabelText(/api key/i);
    expect(keyBox).toHaveAttribute('type', 'password');
    await userEvent.type(keyBox, 'sk-ant-api03-secret');
    await userEvent.click(screen.getByRole('button', { name: /save key/i }));
    expect(api.setApiKey).toHaveBeenCalledWith('sk-ant-api03-secret');
    await waitFor(() => expect(screen.getByText(/key saved/i)).toBeInTheDocument());
    expect(screen.queryByDisplayValue('sk-ant-api03-secret')).toBeNull();
  });

  it('shows the error when the key is rejected', async () => {
    const { api } = await renderApp({ apiKeySource: 'none' });
    vi.mocked(api.setApiKey).mockRejectedValueOnce(
      new Error("Error invoking remote method 'settings:set-api-key': Error: That doesn't look like an Anthropic API key."),
    );
    await userEvent.type(await screen.findByLabelText(/api key/i), 'nope');
    await userEvent.click(screen.getByRole('button', { name: /save key/i }));
    expect(await screen.findByText("That doesn't look like an Anthropic API key.")).toBeInTheDocument();
  });

  it('changes effort, listening sources and the speech model', async () => {
    const { api } = await renderApp();
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await userEvent.selectOptions(screen.getByLabelText(/effort/i), 'high');
    expect(api.updateSettings).toHaveBeenCalledWith({ effort: 'high' });
    await userEvent.click(screen.getByLabelText(/computer audio/i));
    expect(api.updateSettings).toHaveBeenCalledWith({ listenSystem: false });
    await userEvent.selectOptions(screen.getByLabelText(/speech model/i), 'small.en');
    expect(api.updateSettings).toHaveBeenCalledWith({ transcriptionModel: 'small.en' });
  });

  it('turns automatic answers on and off', async () => {
    const { api } = await renderApp();
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await userEvent.click(screen.getByLabelText(/answer questions automatically/i));
    expect(api.updateSettings).toHaveBeenCalledWith({ autoAnswer: false });
  });

  it('says which AI answers, based on the key', async () => {
    await renderApp({ provider: 'gemini' });
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByText(/answers come from Gemini/i)).toBeInTheDocument();
  });

  it('lets you pick the spoken language, including Hindi', async () => {
    const { api } = await renderApp();
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await userEvent.selectOptions(screen.getByLabelText(/spoken language/i), 'hindi');
    expect(api.updateSettings).toHaveBeenCalledWith({ transcriptionLanguage: 'hindi' });
    expect(screen.getByRole('option', { name: /^Hindi \(/ })).toBeInTheDocument();
  });

  it('explains that an English-only speech model is replaced when the language is not English', async () => {
    await renderApp({ transcriptionLanguage: 'hindi', transcriptionModel: 'base.en' });
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByText(/English-only.*multilingual/i)).toBeInTheDocument();
  });

  it('can open the sessions folder and quit the app', async () => {
    const { api } = await renderApp();
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await userEvent.click(screen.getByRole('button', { name: /open sessions folder/i }));
    expect(api.openSessionsFolder).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: /quit/i }));
    expect(api.quit).toHaveBeenCalled();
  });
});

describe('App: links in answers', () => {
  it('asks inside the overlay before opening a link, showing the full address', async () => {
    const { api, emit } = await renderApp();
    emit({ type: 'confirm-link', id: 4, url: 'https://example.com/a?b=1' });
    const prompt = screen.getByRole('dialog', { name: /open link/i });
    expect(prompt).toHaveTextContent('https://example.com/a?b=1');
    await userEvent.click(screen.getByRole('button', { name: 'Open link' }));
    expect(api.resolveLink).toHaveBeenCalledWith(4, true);
    expect(screen.queryByRole('dialog', { name: /open link/i })).toBeNull();
  });

  it('Cancel declines and closes the prompt', async () => {
    const { api, emit } = await renderApp();
    emit({ type: 'confirm-link', id: 5, url: 'https://phish.example' });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.resolveLink).toHaveBeenCalledWith(5, false);
    expect(screen.queryByRole('dialog', { name: /open link/i })).toBeNull();
  });
});

describe('App: automatic answers', () => {
  const done = (requestId: number): AppEvent => ({
    type: 'answer-done',
    requestId,
    stopReason: 'end_turn',
    model: 'm',
    usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
  });

  it('lists each automatic answer, newest on top, with what was heard', async () => {
    const { emit } = await renderApp();
    for (const [id, q, a] of [
      [1, 'What is a closure?', 'A function that remembers its scope.'],
      [2, 'आपका नाम क्या है', 'मेरा नाम चीटिंग है।'],
    ] as const) {
      emit({ type: 'answer-started', requestId: id, question: q, withScreenshot: false, auto: true });
      emit({ type: 'answer-delta', requestId: id, text: a });
      emit(done(id));
    }
    expect(await screen.findByText('मेरा नाम चीटिंग है।')).toBeInTheDocument();
    const earlier = screen.getByRole('region', { name: /earlier answers/i });
    expect(earlier).toHaveTextContent('What is a closure?');
    expect(earlier).toHaveTextContent('A function that remembers its scope.');
    expect(screen.getAllByText('Heard')).toHaveLength(2);
  });
});
