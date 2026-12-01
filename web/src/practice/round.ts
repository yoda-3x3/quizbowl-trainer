/**
 * The clock behind the timed rounds (Lightning, Fast Calculations).
 *
 * The round ends at a fixed wall-clock deadline rather than after N ticks, so
 * a throttled background tab or a slow render cannot stretch it.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export const ROUND_SECONDS = 60;

/** Whole seconds left, rounded up so the display reads 60 at the start and 0 at the end. */
export function secondsLeft(endsAt: number, now: number): number {
  return Math.max(0, Math.ceil((endsAt - now) / 1000));
}

export type RoundPhase = 'ready' | 'running' | 'over';

export interface RoundClock {
  phase: RoundPhase;
  secondsLeft: number;
  start(): void;
  /** Back to 'ready', for "play again". */
  reset(): void;
}

/** Counts a round down and flips to 'over' at the deadline. */
export function useRoundClock(seconds = ROUND_SECONDS): RoundClock {
  const [phase, setPhase] = useState<RoundPhase>('ready');
  const [left, setLeft] = useState(seconds);
  const endsAt = useRef(0);

  useEffect(() => {
    if (phase !== 'running') return;
    const tick = () => {
      const s = secondsLeft(endsAt.current, Date.now());
      setLeft(s);
      if (s === 0) setPhase('over');
    };
    const id = window.setInterval(tick, 200);
    return () => window.clearInterval(id);
  }, [phase]);

  const start = useCallback(() => {
    endsAt.current = Date.now() + seconds * 1000;
    setLeft(seconds);
    setPhase('running');
  }, [seconds]);

  const reset = useCallback(() => {
    setLeft(seconds);
    setPhase('ready');
  }, [seconds]);

  return { phase, secondsLeft: left, start, reset };
}
