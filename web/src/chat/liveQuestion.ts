/**
 * A tiny global "a live question is being answered" signal.
 *
 * The floating chat bubble hides while any screen is reading a question or
 * holding a buzz open, so it never sits over the buzzer. Screens raise it
 * with one hook call (useLiveQuestionSignal) and it drops on unmount.
 */

import { useEffect, useId, useSyncExternalStore } from 'react';

const active = new Set<string>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

export function setLiveQuestion(source: string, on: boolean): void {
  const had = active.has(source);
  if (on === had) return;
  if (on) active.add(source);
  else active.delete(source);
  emit();
}

export function isLiveQuestion(): boolean {
  return active.size > 0;
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** True while any screen reports a live question. */
export function useLiveQuestion(): boolean {
  return useSyncExternalStore(subscribe, isLiveQuestion, () => false);
}

/** Raise the signal while `on` is true; cleared on unmount. */
export function useLiveQuestionSignal(on: boolean): void {
  const id = useId();
  useEffect(() => {
    setLiveQuestion(id, on);
  }, [id, on]);
  useEffect(() => () => setLiveQuestion(id, false), [id]);
}
