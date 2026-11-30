/**
 * Walkthrough persistence and the replay trigger.
 *
 * Completion lives in localStorage ('qb.tourDone') on every device and, for a
 * signed-in user, on the account via POST /api/auth/tour-done. Both writes
 * are best-effort: storage can throw in private mode and the request can fail
 * offline, and neither should ever break the app.
 */

export const TOUR_DONE_KEY = 'qb.tourDone';

export function readLocalTourDone(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(TOUR_DONE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeLocalTourDone(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(TOUR_DONE_KEY, '1');
  } catch {
    /* best-effort */
  }
}

export function postTourDone(): void {
  try {
    void fetch('/api/auth/tour-done', {
      method: 'POST',
      credentials: 'same-origin',
    }).catch(() => undefined);
  } catch {
    /* best-effort */
  }
}

/** Mark the tour finished on this device and, when signed in, the account. */
export function markTourDone(signedIn: boolean): void {
  writeLocalTourDone();
  if (signedIn) postTourDone();
}

const listeners = new Set<() => void>();

/** Start (or restart) the walkthrough from the first step. */
export function startTour(): void {
  for (const l of listeners) l();
}

export function onStartTour(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
