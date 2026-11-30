import { useEffect, useRef } from 'react';
import { SPEAKER_LABEL, type TranscriptLine } from '../../shared/types';

export function TranscriptView({ lines }: { lines: TranscriptLine[] }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight; // follow the conversation
  }, [lines]);

  if (lines.length === 0) return null;
  return (
    <section ref={ref} className="transcript" role="log" aria-label="Live transcript">
      {lines.map((line) => (
        <p key={line.id} className={`line ${line.source}`}>
          <span className="speaker">{SPEAKER_LABEL[line.source]}</span> {line.text}
        </p>
      ))}
    </section>
  );
}
