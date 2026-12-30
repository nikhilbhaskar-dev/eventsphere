import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';

const ASK_EVERY_MS = 3000;

/**
 * Joins an event's line and keeps asking for the place in it. It also asks while
 * the tab is hidden, because people do other things while they wait.
 * @returns {{ status: 'idle' | 'joining' | 'waiting' | 'admitted' | 'ended', room: object | null,
 *   error: Error | null, join: () => void, end: () => void }}
 */
export function useWaitingRoom(eventId) {
  // Reloading the page must not look like leaving the line.
  const storageKey = `line:${eventId}`;
  const [status, setStatus] = useState(() => (sessionStorage.getItem(storageKey) ? 'joining' : 'idle'));
  const [room, setRoom] = useState(null);
  const [error, setError] = useState(null);
  const isAsking = status === 'joining' || status === 'waiting';

  useEffect(() => {
    if (!isAsking) return undefined;
    const controller = new AbortController();
    let timer;
    async function ask() {
      try {
        const reply = await api(`/events/${eventId}/queue`, { method: 'POST', signal: controller.signal });
        setRoom(reply);
        setError(null);
        setStatus(reply.state);
        if (reply.state === 'admitted') return;
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err);
        // A pause or a lost connection passes. Other answers will not change.
        if (err.status && err.status < 500 && err.status !== 429) {
          sessionStorage.removeItem(storageKey);
          setStatus('idle');
          return;
        }
      }
      timer = setTimeout(ask, ASK_EVERY_MS);
    }
    ask();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [eventId, isAsking, storageKey]);

  const join = useCallback(() => {
    sessionStorage.setItem(storageKey, '1');
    setRoom(null);
    setError(null);
    setStatus('joining');
  }, [storageKey]);
  const end = useCallback(() => {
    sessionStorage.removeItem(storageKey);
    setStatus('ended');
  }, [storageKey]);
  return { status, room, error, join, end };
}
