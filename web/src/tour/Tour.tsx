/**
 * First-run walkthrough: coach marks over the real app.
 *
 * A dim backdrop with a spotlight cut out around the step's target (or a
 * plain dim backdrop for a centered step) and a card with the copy, step
 * dots, Back / Next and Skip tour. It switches tabs through `onTab` so each
 * step's screen is the one underneath.
 *
 * Shown once per user (see `decideOnLoad`); replayed by `startTour()` from
 * Settings. While open it owns the keyboard: a capture-phase listener on
 * window handles Esc / arrows / Tab and stops every keydown from reaching the
 * app's own shortcuts.
 */

import { useCallback, useEffect, useReducer, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../auth';
import { useTermsGatePending } from '../TermsGate';
import { Button } from '../ui';
import { TOUR_STEPS, type TourStep, type TourTab } from './tourSteps';
import { INITIAL_TOUR, decideOnLoad, tourReducer } from './tourState';
import { markTourDone, onStartTour, postTourDone, readLocalTourDone } from './tourStore';
import './tour.css';

export interface TourProps {
  tab: TourTab;
  onTab(tab: TourTab): void;
}

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const PAD = 6;
const NARROW = 640;
const CARD_W = 360;

function findTarget(step: TourStep): Element | null {
  for (const sel of step.targets ?? []) {
    const el = document.querySelector(sel);
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return el;
    }
  }
  return null;
}

function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;
}

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'),
  );
}

export default function Tour({ tab, onTab }: TourProps) {
  const auth = useAuth();
  const user = auth.user;
  // The Terms gate goes first; the tour starts once it is accepted or put off.
  const termsPending = useTermsGatePending();
  const signedIn = auth.user !== null;
  const [state, dispatch] = useReducer(tourReducer, INITIAL_TOUR);
  const decided = useRef(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const [rect, setRect] = useState<Rect | null>(null);
  const [vw, setVw] = useState(() => (typeof window === 'undefined' ? 1024 : window.innerWidth));
  const [vh, setVh] = useState(() => (typeof window === 'undefined' ? 768 : window.innerHeight));

  const tabRef = useRef(tab);
  tabRef.current = tab;
  const onTabRef = useRef(onTab);
  onTabRef.current = onTab;
  const signedInRef = useRef(signedIn);
  signedInRef.current = signedIn;

  const step = state.open ? TOUR_STEPS[state.index] : undefined;

  // First load: start, sync the account, or do nothing. Decided once.
  useEffect(() => {
    if (decided.current) return;
    const decision = decideOnLoad({
      loading: auth.loading,
      localDone: readLocalTourDone(),
      user,
      hash: window.location.hash,
      blocked: termsPending,
    });
    if (decision === 'wait') return;
    decided.current = true;
    if (decision === 'start') dispatch({ type: 'start', count: TOUR_STEPS.length });
    else if (decision === 'sync') postTourDone();
  }, [auth.loading, user, termsPending]);

  // Replay from Settings.
  useEffect(
    () =>
      onStartTour(() => {
        decided.current = true;
        dispatch({ type: 'start', count: TOUR_STEPS.length });
      }),
    [],
  );

  // A run ended (Done or Skip): remember it.
  useEffect(() => {
    if (!state.open && state.finished) markTourDone(signedInRef.current);
  }, [state.open, state.finished]);

  // Each step shows its own tab.
  useEffect(() => {
    if (step?.tab && step.tab !== tabRef.current) onTabRef.current(step.tab);
  }, [step]);

  // Focus: remember where it was, move into the card on every step, and put
  // it back when the tour closes.
  useEffect(() => {
    if (!state.open) return;
    if (!restoreFocus.current && document.activeElement instanceof HTMLElement) {
      restoreFocus.current = document.activeElement;
    }
    const card = cardRef.current;
    const primary = card?.querySelector<HTMLElement>('[data-tour-primary]');
    primary?.focus({ preventScroll: true });
  }, [state.open, state.index]);
  useEffect(() => {
    if (state.open) return;
    const el = restoreFocus.current;
    restoreFocus.current = null;
    if (el && document.contains(el)) el.focus({ preventScroll: true });
  }, [state.open]);

  // Track the target's position every frame: tab switches, page slides and
  // late-loading content all move it.
  useEffect(() => {
    if (!step) {
      setRect(null);
      return;
    }
    let raf = 0;
    let scrolled = false;
    const tick = () => {
      const el = findTarget(step);
      if (el && !scrolled) {
        scrolled = true;
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      const r = el?.getBoundingClientRect();
      const next = r ? { top: r.top, left: r.left, width: r.width, height: r.height } : null;
      setRect((prev) => (sameRect(prev, next) ? prev : next));
      setVw((p) => (p === window.innerWidth ? p : window.innerWidth));
      setVh((p) => (p === window.innerHeight ? p : window.innerHeight));
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [step]);

  // Own the keyboard while open.
  const onKey = useCallback((ev: KeyboardEvent) => {
    ev.stopPropagation();
    if (ev.key === 'Escape' || ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      ev.preventDefault();
      dispatch({ type: 'key', key: ev.key });
      return;
    }
    if (ev.key === 'Tab') {
      const card = cardRef.current;
      if (!card) return;
      const items = focusables(card);
      if (items.length === 0) return;
      ev.preventDefault();
      const at = items.indexOf(document.activeElement as HTMLElement);
      const next = ev.shiftKey
        ? at <= 0
          ? items.length - 1
          : at - 1
        : at === -1 || at === items.length - 1
          ? 0
          : at + 1;
      items[next]?.focus();
    }
  }, []);
  useEffect(() => {
    if (!state.open) return;
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [state.open, onKey]);

  if (!step || typeof document === 'undefined') return null;

  const narrow = vw < NARROW;
  const last = state.index === state.count - 1;
  const spot: Rect | null = rect
    ? {
        top: rect.top - PAD,
        left: rect.left - PAD,
        width: rect.width + PAD * 2,
        height: rect.height + PAD * 2,
      }
    : null;

  let cardStyle: CSSProperties | undefined;
  let cardClass = 'tour__card';
  if (narrow) {
    cardClass += spot ? ' tour__card--dock' : ' tour__card--center';
  } else if (spot) {
    const below = spot.top + spot.height / 2 < vh / 2;
    const left = Math.min(
      Math.max(16, spot.left + spot.width / 2 - CARD_W / 2),
      Math.max(16, vw - CARD_W - 16),
    );
    cardStyle = below
      ? { top: spot.top + spot.height + 12, left }
      : { bottom: vh - spot.top + 12, left };
  } else {
    cardClass += ' tour__card--center';
  }

  const titleId = `tour-title-${step.id}`;
  const bodyId = `tour-body-${step.id}`;

  return createPortal(
    <div className="tour" data-testid="tour">
      {spot ? (
        <>
          <div className="tour__blocker" aria-hidden="true" />
          <div
            className="tour__spot"
            aria-hidden="true"
            style={{ top: spot.top, left: spot.left, width: spot.width, height: spot.height }}
          />
        </>
      ) : (
        <div className="tour__backdrop" aria-hidden="true" />
      )}
      <div
        ref={cardRef}
        className={cardClass}
        style={cardStyle}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
      >
        <h2 id={titleId} className="tour__title">
          {step.title}
        </h2>
        <p id={bodyId} className="tour__body">
          {step.body}
        </p>
        <div
          className="tour__dots"
          role="img"
          aria-label={`Step ${state.index + 1} of ${state.count}`}
        >
          {TOUR_STEPS.map((s, i) => (
            <span
              key={s.id}
              className={i === state.index ? 'tour__dot tour__dot--on' : 'tour__dot'}
            />
          ))}
        </div>
        <div className="tour__actions">
          {last ? null : (
            <Button variant="ghost" small onClick={() => dispatch({ type: 'skip' })}>
              Skip tour
            </Button>
          )}
          <span className="tour__spacer" />
          {state.index > 0 ? (
            <Button small onClick={() => dispatch({ type: 'back' })}>
              Back
            </Button>
          ) : null}
          <Button
            variant="primary"
            small
            data-tour-primary=""
            onClick={() => dispatch({ type: 'next' })}
          >
            {last ? 'Done' : 'Next'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
