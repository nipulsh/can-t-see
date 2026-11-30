import { useCallback, useEffect, useRef, useState } from 'react';
import type { CheeeetingApi, PublicSettings } from '../../shared/types';
import { describeCaptureError, type AudioCaptureHandle, type StartAudioCapture } from '../audio/capture';

export type ListeningStatus = 'off' | 'starting' | 'on';

/** Owns the microphone/computer-audio capture and keeps the main process informed. */
export function useListening(api: CheeeetingApi, settings: PublicSettings | null, startAudio: StartAudioCapture) {
  const [status, setStatus] = useState<ListeningStatus>('off');
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const statusRef = useRef<ListeningStatus>('off');
  const handleRef = useRef<AudioCaptureHandle | null>(null);

  const update = (next: ListeningStatus) => {
    statusRef.current = next;
    setStatus(next);
  };

  const start = useCallback(async () => {
    if (statusRef.current !== 'off' || !settings) return;
    setError(null);
    setWarning(null);
    if (!settings.listenMic && !settings.listenSystem) {
      setError('Turn on the microphone or computer audio in Settings first.');
      return;
    }
    update('starting');
    // Loads (and the first time, downloads) the speech model. Problems arrive as transcriber-status events.
    void api.prepareTranscriber().catch(() => {});
    try {
      const handle = await startAudio({
        mic: settings.listenMic,
        system: settings.listenSystem,
        onChunk: (chunk) => api.sendAudio(chunk),
        onWarning: setWarning,
      });
      // The ref may have changed while we awaited (the user pressed stop).
      if ((statusRef.current as ListeningStatus) !== 'starting') {
        handle.stop(); // stopped while we were starting
        return;
      }
      handleRef.current = handle;
      update('on');
      api.reportListening(true);
    } catch (err) {
      update('off');
      setError(describeCaptureError(err, settings.listenMic ? 'mic' : 'system'));
    }
  }, [api, settings, startAudio]);

  const stop = useCallback(() => {
    const wasOn = statusRef.current === 'on';
    handleRef.current?.stop();
    handleRef.current = null;
    update('off');
    if (wasOn) api.reportListening(false);
  }, [api]);

  const toggle = useCallback(() => {
    if (statusRef.current === 'off') void start();
    else stop();
  }, [start, stop]);

  useEffect(() => () => handleRef.current?.stop(), []);

  return { status, error, warning, start, stop, toggle };
}
