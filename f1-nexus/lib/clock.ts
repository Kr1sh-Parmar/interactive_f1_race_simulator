'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Playback clock for the replay.
 *
 * The current frame lives in a ref, not in state: the canvas reads it at 60 fps, while
 * React only re-renders the timing tower and telemetry panels at 10 Hz. Putting the frame
 * in state would re-render a 20-row table every animation frame for no visible gain.
 */
export function useReplay(frames: number, step: number, initial = 0) {
  const frameRef = useRef(initial);
  const [displayFrame, setDisplayFrame] = useState(initial);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);

  const playingRef = useRef(playing);
  const speedRef = useRef(speed);
  playingRef.current = playing;
  speedRef.current = speed;

  useEffect(() => {
    if (frames <= 0) return;
    let raf = 0;
    let last = performance.now();
    let published = 0;

    const loop = (now: number) => {
      const dt = Math.min(now - last, 250); // a backgrounded tab must not fast-forward
      last = now;

      if (playingRef.current) {
        const next = frameRef.current + (dt / step) * speedRef.current;
        if (next >= frames - 1) {
          frameRef.current = frames - 1;
          setPlaying(false);
        } else {
          frameRef.current = next;
        }
      }
      if (now - published > 100) {
        published = now;
        setDisplayFrame(frameRef.current);
      }
      raf = requestAnimationFrame(loop);
    };

    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [frames, step]);

  const seek = useCallback(
    (f: number) => {
      const clamped = Math.max(0, Math.min(frames - 1, f));
      frameRef.current = clamped;
      setDisplayFrame(clamped);
    },
    [frames],
  );

  return { frameRef, displayFrame, playing, setPlaying, speed, setSpeed, seek };
}

/** Respects the OS reduced-motion setting; the replay still runs, it just stops tweening. */
export function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}
