export function LinkPrompt(props: { url: string; onAnswer(open: boolean): void }) {
  return (
    <div className="link-prompt" role="dialog" aria-label="Open link?">
      <p>Open this link in your browser?</p>
      <p className="url">{props.url}</p>
      <div className="setting-actions">
        <button type="button" onClick={() => props.onAnswer(true)}>
          Open link
        </button>
        <button type="button" className="secondary" onClick={() => props.onAnswer(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}
