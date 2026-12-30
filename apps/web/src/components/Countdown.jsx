import { useEffect, useState } from 'react';

/** Counts from the server's remaining seconds, so a wrong clock on this device does not matter. */
export function Countdown({ label, seconds, onEnd, className = 'mt-6' }) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    const end = performance.now() + seconds * 1000;
    const timer = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((end - performance.now()) / 1000));
      setLeft(remaining);
      if (remaining === 0) {
        clearInterval(timer);
        onEnd();
      }
    }, 500);
    return () => clearInterval(timer);
  }, [seconds, onEnd]);
  return (
    <p className={`${className} rounded-md bg-ticket px-5 py-4 text-lg`}>
      {label} <strong role="timer" className="text-2xl tabular-nums">{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</strong>
    </p>
  );
}
