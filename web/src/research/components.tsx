/**
 * Shared pieces for the Research screens: the screen shell (topbar, body,
 * attribution), a search form, loading/empty/error states, and the hook
 * that runs one debounced, abortable QB Reader lookup at a time.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import RankLoader from '../RankLoader';
import { Button, Sheet, TextInput } from '../ui';
import { friendlyMessage, latest } from './qbsearch';
import { ATTRIBUTION, ATTRIBUTION_URL } from './tools';
import './research.css';

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export type LookupState<R> =
  | { status: 'idle' }
  | { status: 'loading'; progress?: string }
  | { status: 'done'; data: R }
  | { status: 'error'; message: string };

export interface Lookup<A, R> {
  state: LookupState<R>;
  run(args: A): void;
  cancel(): void;
}

/**
 * Runs `fn` for the latest arguments only: debounced, and a new run aborts
 * the one in flight. `fn` may report progress through its third argument.
 */
export function useLookup<A, R>(
  fn: (args: A, signal: AbortSignal, progress: (text: string) => void) => Promise<R>,
  debounceMs = 250,
): Lookup<A, R> {
  const [state, setState] = useState<LookupState<R>>({ status: 'idle' });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const runner = useMemo(
    () =>
      latest<A, R>(
        (args, signal) =>
          fnRef.current(args, signal, (text) => {
            if (!signal.aborted) setState({ status: 'loading', progress: text });
          }),
        debounceMs,
      ),
    [debounceMs],
  );
  useEffect(() => () => runner.cancel(), [runner]);

  const run = useCallback(
    (args: A) => {
      setState({ status: 'loading' });
      runner.run(args).then(
        (data) => {
          if (data !== undefined) setState({ status: 'done', data });
        },
        (err: unknown) => setState({ status: 'error', message: friendlyMessage(err) }),
      );
    },
    [runner],
  );
  const cancel = useCallback(() => {
    runner.cancel();
    setState({ status: 'idle' });
  }, [runner]);

  return { state, run, cancel };
}

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

export function Attribution() {
  return (
    <p className="tiny muted research-attrib">
      <a href={ATTRIBUTION_URL} target="_blank" rel="noreferrer">
        {ATTRIBUTION}
      </a>
    </p>
  );
}

export interface ResearchScreenProps {
  title: string;
  onExit(): void;
  /** Label for the exit button. */
  exitLabel?: string;
  children: ReactNode;
}

/** Topbar, body, and the QB Reader attribution at the bottom. */
export function ResearchScreen({ title, onExit, exitLabel = 'Done', children }: ResearchScreenProps) {
  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="topbar__title">{title}</h1>
          <p className="tiny muted" style={{ margin: '2px 0 0' }}>
            research
          </p>
        </div>
        <div className="topbar__right">
          <Button variant="ghost" small onClick={onExit}>
            {exitLabel}
          </Button>
        </div>
      </header>
      <div className="app__body research">
        {children}
        <Attribution />
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Search form
// ---------------------------------------------------------------------------

export interface SearchFormProps {
  label: string;
  placeholder: string;
  initial?: string;
  submitLabel?: string;
  busy?: boolean;
  onSubmit(value: string): void;
  children?: ReactNode;
}

/** A labeled single-line search with a submit button. Submits on Enter. */
export function SearchForm({
  label,
  placeholder,
  initial = '',
  submitLabel = 'Look up',
  busy = false,
  onSubmit,
  children,
}: SearchFormProps) {
  const [value, setValue] = useState(initial);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = value.trim();
    if (v) onSubmit(v);
  };
  return (
    <Sheet>
      <form className="research-form" onSubmit={submit}>
        <label className="field__label" htmlFor={`research-${label}`}>
          <span>{label}</span>
        </label>
        <div className="research-form__row">
          <TextInput
            id={`research-${label}`}
            value={value}
            placeholder={placeholder}
            autoComplete="off"
            enterKeyHint="search"
            onChange={(e) => setValue(e.target.value)}
          />
          <Button type="submit" variant="primary" disabled={busy || value.trim() === ''}>
            {submitLabel}
          </Button>
        </div>
        {children}
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// States
// ---------------------------------------------------------------------------

export function Loading({ label, progress }: { label: string; progress?: string | undefined }) {
  return (
    <>
      <RankLoader label={label} />
      {progress ? <p className="tiny muted research-progress">{progress}</p> : null}
    </>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?(): void }) {
  return (
    <div className="banner banner--bad" role="alert">
      <p style={{ margin: 0 }}>{message}</p>
      {onRetry ? (
        <div style={{ marginTop: 8 }}>
          <Button small onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Sheet title={title}>
      <p className="tiny muted">{children}</p>
    </Sheet>
  );
}

/**
 * Renders the right state for a lookup: nothing while idle (`idle` slot),
 * the loader, the error banner, or `done(data)`.
 */
export function LookupView<R>({
  state,
  loadingLabel,
  idle,
  onRetry,
  done,
}: {
  state: LookupState<R>;
  loadingLabel: string;
  idle?: ReactNode;
  onRetry?(): void;
  done(data: R): ReactNode;
}) {
  switch (state.status) {
    case 'idle':
      return <>{idle ?? null}</>;
    case 'loading':
      return <Loading label={loadingLabel} progress={state.progress} />;
    case 'error':
      return <ErrorState message={state.message} onRetry={onRetry} />;
    default:
      return <>{done(state.data)}</>;
  }
}

// ---------------------------------------------------------------------------
// Small displays
// ---------------------------------------------------------------------------

/** A labeled horizontal bar, 0..1. */
export function Meter({ value, tone = 'accent', label }: { value: number; tone?: 'accent' | 'good' | 'bad' | 'gold'; label?: string }) {
  const pctValue = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <span
      className={`research-meter research-meter--${tone}`}
      role="img"
      aria-label={label ?? `${pctValue}%`}
    >
      <span className="research-meter__fill" style={{ width: `${pctValue}%` }} />
    </span>
  );
}

/** Where in a tossup something usually sits: a track with a dot at `position`. */
export function PositionDot({ position, label }: { position: number; label?: string }) {
  const left = Math.round(Math.max(0, Math.min(1, position)) * 100);
  return (
    <span className="research-track" role="img" aria-label={label ?? `${left}% through the question`}>
      <span className="research-track__dot" style={{ left: `${left}%` }} />
    </span>
  );
}
