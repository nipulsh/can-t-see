import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { AnswerState } from '../state/answer-reducer';

// react-markdown never renders raw HTML (no rehype-raw) and strips javascript:/data: URLs
// from links by default. Answers can echo text read off the screen, so both matter.
function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
    </div>
  );
}

export function AnswerView({ state }: { state: AnswerState }) {
  if (state.status === 'idle') {
    return (
      <div className="answer answer-empty">
        <p>Type a question, or just press Enter to get help with what&apos;s on your screen.</p>
        <p className="muted">This window is hidden from screen sharing and recordings.</p>
      </div>
    );
  }

  return (
    <>
      <div className="answer" aria-live="polite">
        {state.question && (
          <p className="question">
            {state.auto && <span className="auto-tag">Heard</span>}
            {state.question}
          </p>
        )}
        {state.status === 'thinking' && (
          <p className="thinking">
            <span className="pulse" aria-hidden="true" />
            {state.withScreenshot ? 'Looking at your screen and thinking…' : 'Thinking…'}
          </p>
        )}
        {state.text && <Markdown text={state.text} />}
        {state.status === 'cancelled' && <p className="muted">Cancelled.</p>}
      </div>
      {state.previous.length > 0 && (
        <section className="earlier" aria-label="Earlier answers">
          <h2>Earlier</h2>
          {state.previous.map((item) => (
            <div className="answer past" key={item.requestId}>
              {item.question && (
                <p className="question">
                  {item.auto && <span className="auto-tag">Heard</span>}
                  {item.question}
                </p>
              )}
              <Markdown text={item.text} />
            </div>
          ))}
        </section>
      )}
    </>
  );
}
