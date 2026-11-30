import { useState } from 'react';
import {
  AI_PROVIDER_LABELS,
  APP_NAME,
  EFFORTS,
  IMAGE_EDGES,
  isEnglishOnlyModel,
  TRANSCRIPTION_LANGUAGE_KEYS,
  TRANSCRIPTION_LANGUAGES,
  TRANSCRIPTION_MODEL_KEYS,
  TRANSCRIPTION_MODELS,
  type CheeeetingApi,
  type Effort,
  type PublicSettings,
  type Settings,
  type TranscriptionLanguage,
  type TranscriptionModel,
} from '../../shared/types';

/** Electron prefixes errors from the main process: "Error invoking remote method 'x': Error: message". */
export function cleanIpcError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^(\w*Error):\s*/, '');
}

const KEY_STATUS: Record<PublicSettings['apiKeySource'], string> = {
  stored: 'Key saved and encrypted on this PC.',
  env: 'Using an API key from the environment.',
  none: 'No key yet. Paste your Gemini or Anthropic API key below.',
};

const EFFORT_LABELS: Record<Effort, string> = {
  low: 'Low: fastest',
  medium: 'Medium',
  high: 'High: most thorough',
};

function Toggle(props: { id: string; label: string; checked: boolean; onChange(checked: boolean): void }) {
  return (
    <div className="setting">
      <label htmlFor={props.id}>{props.label}</label>
      <input id={props.id} type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
    </div>
  );
}

export function SettingsPanel(props: {
  api: CheeeetingApi;
  settings: PublicSettings;
  onChange(settings: PublicSettings): void;
}) {
  const { api, settings, onChange } = props;
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<PublicSettings>) => {
    setError(null);
    try {
      onChange(await action());
    } catch (err) {
      setError(cleanIpcError(err));
    }
  };

  const saveKey = async () => {
    const value = key;
    setKey(''); // never keep the key around in the UI longer than needed
    await run(() => api.setApiKey(value));
  };

  const update = (patch: Partial<Settings>) => run(() => api.updateSettings(patch));

  return (
    <section className="settings" aria-label="Settings">
      <p className="key-status">{KEY_STATUS[settings.apiKeySource]}</p>
      {settings.apiKeySource !== 'none' && (
        <p className="key-status">Answers come from {AI_PROVIDER_LABELS[settings.provider]}.</p>
      )}
      <form
        className="key-row"
        onSubmit={(e) => {
          e.preventDefault();
          void saveKey();
        }}
      >
        <label htmlFor="api-key">Gemini or Anthropic API key</label>
        <input
          id="api-key"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="AIza… (Gemini) or sk-ant-… (Claude)"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <button type="submit" disabled={!key.trim()}>
          Save key
        </button>
        {settings.apiKeySource === 'stored' && (
          <button type="button" className="secondary" onClick={() => void run(() => api.clearApiKey())}>
            Remove key
          </button>
        )}
      </form>
      {error && <p className="settings-error">{error}</p>}

      <h2>Answers</h2>
      <div className="setting">
        <label htmlFor="effort">Effort</label>
        <select id="effort" value={settings.effort} onChange={(e) => void update({ effort: e.target.value as Effort })}>
          {EFFORTS.map((effort) => (
            <option key={effort} value={effort}>
              {EFFORT_LABELS[effort]}
            </option>
          ))}
        </select>
      </div>
      <div className="setting">
        <label htmlFor="image-edge">Screenshot size</label>
        <select
          id="image-edge"
          value={settings.maxImageEdge}
          onChange={(e) => void update({ maxImageEdge: Number(e.target.value) })}
        >
          {IMAGE_EDGES.map((edge) => (
            <option key={edge} value={edge}>
              {edge}px longest edge
            </option>
          ))}
        </select>
      </div>
      <Toggle
        id="attach"
        label="Attach a screenshot to each question"
        checked={settings.attachScreenshot}
        onChange={(attachScreenshot) => void update({ attachScreenshot })}
      />

      <h2>Listening</h2>
      <Toggle id="listen-mic" label="Microphone (You)" checked={settings.listenMic} onChange={(listenMic) => void update({ listenMic })} />
      <Toggle
        id="listen-system"
        label="Computer audio (Them)"
        checked={settings.listenSystem}
        onChange={(listenSystem) => void update({ listenSystem })}
      />
      <Toggle
        id="auto-answer"
        label="Answer questions automatically while listening"
        checked={settings.autoAnswer}
        onChange={(autoAnswer) => void update({ autoAnswer })}
      />
      <div className="setting">
        <label htmlFor="speech-language">Spoken language</label>
        <select
          id="speech-language"
          value={settings.transcriptionLanguage}
          onChange={(e) => void update({ transcriptionLanguage: e.target.value as TranscriptionLanguage })}
        >
          {TRANSCRIPTION_LANGUAGE_KEYS.map((language) => (
            <option key={language} value={language}>
              {TRANSCRIPTION_LANGUAGES[language].label}
            </option>
          ))}
        </select>
      </div>
      <div className="setting">
        <label htmlFor="speech-model">Speech model</label>
        <select
          id="speech-model"
          value={settings.transcriptionModel}
          onChange={(e) => void update({ transcriptionModel: e.target.value as TranscriptionModel })}
        >
          {TRANSCRIPTION_MODEL_KEYS.map((model) => (
            <option key={model} value={model}>
              {TRANSCRIPTION_MODELS[model].label}
            </option>
          ))}
        </select>
      </div>
      {settings.transcriptionLanguage !== 'english' && isEnglishOnlyModel(settings.transcriptionModel) && (
        <p className="muted small">
          English-only models can't hear Hindi, so the multilingual "small" model is used instead (about 250 MB, downloaded once).
        </p>
      )}
      <p className="muted small">Speech is transcribed on this PC. Audio is never uploaded.</p>

      <h2>App</h2>
      <Toggle
        id="save-sessions"
        label="Save each session (transcript and answers) to disk"
        checked={settings.saveSessions}
        onChange={(saveSessions) => void update({ saveSessions })}
      />
      <Toggle
        id="start-with-windows"
        label="Start with Windows"
        checked={settings.startWithWindows}
        onChange={(startWithWindows) => void update({ startWithWindows })}
      />
      <div className="setting-actions">
        <button type="button" onClick={() => void api.openSessionsFolder()}>
          Open sessions folder
        </button>
        <button type="button" className="secondary" onClick={() => void api.quit()}>
          Quit {APP_NAME}
        </button>
      </div>
      <p className="muted small">Hotkeys can be changed in settings.json in the app folder (restart to apply).</p>
    </section>
  );
}
