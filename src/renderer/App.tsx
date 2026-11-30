import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  APP_NAME,
  DEFAULT_HOTKEYS,
  MAX_QUESTION_LENGTH,
  QUICK_QUESTIONS,
  type CheeeetingApi,
  type HotkeyAction,
  type PublicSettings,
  type TranscriberStatus,
  type TranscriptLine,
} from '../shared/types';
import { startAudioCapture, type StartAudioCapture } from './audio/capture';
import { AnswerView } from './components/AnswerView';
import { LinkPrompt } from './components/LinkPrompt';
import { cleanIpcError, SettingsPanel } from './components/SettingsPanel';
import { TranscriptView } from './components/TranscriptView';
import { answerReducer, initialAnswerState, isBusy } from './state/answer-reducer';
import { useListening } from './state/use-listening';

declare global {
  interface Window {
    cheeeeting: CheeeetingApi;
  }
}

const pretty = (accelerator: string) => accelerator.replace('Control', 'Ctrl');

const HINTS: Array<[HotkeyAction, string]> = [
  ['ask', 'ask'],
  ['focusInput', 'type'],
  ['toggleListening', 'listen'],
  ['toggleVisibility', 'hide'],
  ['reset', 'new chat'],
];

const MAX_TRANSCRIPT_LINES = 200;

function transcriberMessage(state: TranscriberStatus): string | null {
  if (state.status === 'loading') {
    return state.progress > 0 ? `Downloading speech model… ${state.progress}%` : 'Loading speech model…';
  }
  if (state.status === 'error') return state.message;
  return null;
}

export function App({
  api = window.cheeeeting,
  startAudio = startAudioCapture,
}: {
  api?: CheeeetingApi;
  startAudio?: StartAudioCapture;
}) {
  const [state, dispatch] = useReducer(answerReducer, initialAnswerState);
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [clickThrough, setClickThrough] = useState(false);
  const [failedHotkeys, setFailedHotkeys] = useState<string[]>([]);
  const [question, setQuestion] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [transcriber, setTranscriber] = useState<TranscriberStatus>({ status: 'idle' });
  const [dropped, setDropped] = useState(false);
  const [link, setLink] = useState<{ id: number; url: string } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const questionRef = useRef(question);
  questionRef.current = question;

  const listening = useListening(api, settings, startAudio);
  const toggleRef = useRef(listening.toggle);
  toggleRef.current = listening.toggle;

  /** With no argument, sends what's in the box; with one, sends a preset and leaves the box alone. */
  const ask = useCallback(
    (preset?: string) => {
      const text = preset ?? questionRef.current;
      if (preset === undefined) setQuestion('');
      setSendError(null);
      api.ask(text).catch((err) => {
        if (preset === undefined) setQuestion((current) => current || text);
        setSendError(`Couldn't send that question: ${cleanIpcError(err)}`);
      });
    },
    [api],
  );

  useEffect(() => {
    void api.getSettings().then((s) => {
      setSettings(s);
      if (s.apiKeySource === 'none') setSettingsOpen(true);
    });
    return api.onEvent((event) => {
      dispatch(event);
      switch (event.type) {
        case 'hotkey':
          if (event.action === 'ask') ask();
          else if (event.action === 'focus-input') inputRef.current?.focus();
          else toggleRef.current();
          break;
        case 'click-through-changed':
          setClickThrough(event.enabled);
          break;
        case 'hotkeys-failed':
          setFailedHotkeys(event.accelerators);
          break;
        case 'transcript-line':
          setLines((prev) => [...prev, event.line].slice(-MAX_TRANSCRIPT_LINES));
          setDropped(false);
          break;
        case 'transcriber-status':
          setTranscriber(event.state);
          break;
        case 'transcription-dropped':
          setDropped(true);
          break;
        case 'conversation-reset':
          if (event.reason === 'user') setLines([]);
          break;
        case 'confirm-link':
          setLink({ id: event.id, url: event.url });
          break;
        default:
          break;
      }
    });
  }, [api, ask]);

  // The main process toggles listening through this event so it runs as a user gesture
  // (capturing computer audio requires one).
  useEffect(() => {
    const onToggle = () => toggleRef.current();
    window.addEventListener('cheeeeting:toggle-listening', onToggle);
    return () => window.removeEventListener('cheeeeting:toggle-listening', onToggle);
  }, []);

  const busy = isBusy(state);
  const hotkeys = settings?.activeHotkeys ?? DEFAULT_HOTKEYS;
  const alerts = [sendError, listening.error, state.error].filter((m): m is string => !!m);
  const transcriberText = transcriberMessage(transcriber);
  const isListening = listening.status !== 'off';

  return (
    <div className={`overlay${clickThrough ? ' click-through' : ''}`}>
      <header className="titlebar">
        <h1>{APP_NAME}</h1>
        {isListening && <span className="badge live">● listening</span>}
        {state.turns > 0 && <span className="turns">{state.turns} in this chat</span>}
        {clickThrough && <span className="badge">click-through</span>}
        <div className="actions">
          <button type="button" onClick={() => void api.reset()} title="New chat">
            New
          </button>
          <button type="button" aria-expanded={settingsOpen} onClick={() => setSettingsOpen((open) => !open)}>
            Settings
          </button>
          <button type="button" onClick={() => void api.hide()} aria-label="Hide window" title="Hide">
            ✕
          </button>
        </div>
      </header>

      {failedHotkeys.length > 0 && (
        <p className="warning">Couldn&apos;t register {failedHotkeys.join(', ')}. Another app is probably using them.</p>
      )}

      {settingsOpen && settings && <SettingsPanel api={api} settings={settings} onChange={setSettings} />}

      {(transcriberText || listening.warning || dropped) && (
        <div className="status-line">
          {transcriberText && <p>{transcriberText}</p>}
          {listening.warning && <p>{listening.warning}</p>}
          {dropped && <p>Transcription is falling behind, so some audio was skipped.</p>}
        </div>
      )}

      {link && (
        <LinkPrompt
          url={link.url}
          onAnswer={(open) => {
            void api.resolveLink(link.id, open);
            setLink(null);
          }}
        />
      )}

      <TranscriptView lines={lines} />

      <main className="content">
        <AnswerView state={state} />
        {alerts.length > 0 && (
          <div className="error" role="alert">
            {alerts.map((message) => (
              <p key={message}>{message}</p>
            ))}
          </div>
        )}
        {state.notice && <p className="notice">{state.notice}</p>}
      </main>

      <div className="quick-actions">
        <button
          type="button"
          className={isListening ? 'listening' : undefined}
          onClick={() => listening.toggle()}
          disabled={listening.status === 'starting'}
        >
          {isListening ? 'Stop listening' : 'Listen'}
        </button>
        <button type="button" onClick={() => ask(QUICK_QUESTIONS.suggest)}>
          What should I say?
        </button>
        <button type="button" onClick={() => ask(QUICK_QUESTIONS.recap)}>
          Recap
        </button>
        <button type="button" onClick={() => void api.summarize()}>
          Summarize
        </button>
      </div>

      <form
        className="ask-bar"
        onSubmit={(e) => {
          e.preventDefault();
          ask();
        }}
      >
        <textarea
          ref={inputRef}
          aria-label="Ask a question"
          placeholder={settings?.attachScreenshot === false ? 'Ask anything…' : 'Ask about your screen…'}
          rows={1}
          maxLength={MAX_QUESTION_LENGTH}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              ask();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              if (busy) void api.cancel();
              else inputRef.current?.blur();
            }
          }}
        />
        {busy ? (
          <button type="button" onClick={() => void api.cancel()}>
            Stop
          </button>
        ) : (
          <button type="submit">Ask</button>
        )}
      </form>

      <footer className="hints">
        {HINTS.map(([action, label]) => (
          <span key={action}>
            <kbd>{pretty(hotkeys[action])}</kbd> {label}
          </span>
        ))}
      </footer>
    </div>
  );
}
