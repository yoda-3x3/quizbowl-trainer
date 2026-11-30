/**
 * Pure logic for the walkthrough: the step reducer and the on-load decision.
 * No DOM, no storage, so it runs under vitest's node environment.
 */

export interface TourState {
  open: boolean;
  index: number;
  count: number;
  /** How the last run ended; null while running or before any run. */
  finished: 'done' | 'skipped' | null;
}

export type TourAction =
  | { type: 'start'; count: number }
  | { type: 'next' }
  | { type: 'back' }
  | { type: 'skip' }
  | { type: 'key'; key: string };

export const INITIAL_TOUR: TourState = { open: false, index: 0, count: 0, finished: null };

export function tourReducer(state: TourState, action: TourAction): TourState {
  if (action.type === 'start') {
    if (action.count <= 0) return state;
    return { open: true, index: 0, count: action.count, finished: null };
  }
  if (!state.open) return state;
  switch (action.type) {
    case 'next':
      if (state.index >= state.count - 1) {
        return { ...state, open: false, finished: 'done' };
      }
      return { ...state, index: state.index + 1 };
    case 'back':
      return state.index === 0 ? state : { ...state, index: state.index - 1 };
    case 'skip':
      return { ...state, open: false, finished: 'skipped' };
    case 'key':
      if (action.key === 'Escape') return tourReducer(state, { type: 'skip' });
      if (action.key === 'ArrowRight') return tourReducer(state, { type: 'next' });
      if (action.key === 'ArrowLeft') return tourReducer(state, { type: 'back' });
      return state;
  }
}

export type LoadDecision = 'wait' | 'start' | 'sync' | 'none';

/**
 * What to do when the app loads (or auth settles).
 * - wait: auth is still loading, or the Terms gate is still asking (`blocked`);
 *   the tour waits so the two never stack.
 * - start: neither this device nor the account says the tour is done.
 * - sync: this device finished it but the signed-in account does not know yet.
 * - none: done everywhere that matters, or a #/... route (a profile, Terms,
 *   Contact) is open and the tour would cover it.
 */
export function decideOnLoad(input: {
  loading: boolean;
  localDone: boolean;
  user: { tourDone?: boolean } | null;
  hash: string;
  /** True while another first-run modal (the Terms gate) is showing. */
  blocked?: boolean;
}): LoadDecision {
  if (input.loading) return 'wait';
  const accountDone = input.user?.tourDone === true;
  if (input.localDone) {
    return input.user && !accountDone ? 'sync' : 'none';
  }
  if (accountDone) return 'none';
  if (input.hash.startsWith('#/')) return 'none';
  return input.blocked ? 'wait' : 'start';
}
