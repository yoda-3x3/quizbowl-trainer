/**
 * Client side of teams.
 *
 * - Fetch helpers for every /api/teams* and /api/admin/teams* endpoint (shapes
 *   mirror the orchestrator contract; the server is workers/room/teams.ts).
 * - The team picker's state as a pure reducer, so signup and Settings share one
 *   piece of logic and the tests can drive it without a DOM.
 * - `signupTeamFields` turns a picker choice into the optional signup fields
 *   (`teamId` or `teamRequest`, never both).
 *
 * Teams are public: a team renders the same way for every player, so nothing
 * here looks at anything but the team itself.
 */

import { useCallback, useEffect, useState } from 'react';
import type { TeamRef } from '../workers/room/chatTypes';

export type { TeamRef };

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** An approved team as the picker lists it. */
export interface TeamSummary {
  id: number;
  name: string;
  city: string | null;
  region: string | null;
  memberCount: number;
}

/** What "My team isn't listed" sends. */
export interface TeamRequestInput {
  name: string;
  city?: string;
  region?: string;
}

export type TeamStatus = 'pending' | 'approved' | 'rejected';

/** The caller's own team request. */
export interface TeamRequest {
  id: number;
  name: string;
  city: string | null;
  region: string | null;
  status: TeamStatus;
}

export interface MyTeam {
  team: TeamRef | null;
  request: TeamRequest | null;
}

export type AdminTeamFilter = 'pending' | 'approved';

export interface AdminTeam {
  id: number;
  name: string;
  city: string | null;
  region: string | null;
  status: TeamStatus;
  requestedBy: { userId: number; username: string } | null;
  memberCount: number;
  createdAt: number;
}

// ---------------------------------------------------------------------------
// Fetch helpers
// ---------------------------------------------------------------------------

async function parseError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body && typeof body.error === 'string' && body.error.length > 0) {
      return body.error;
    }
  } catch {
    // Non-JSON body; fall through.
  }
  return `request failed (${res.status})`;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as T;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// Player endpoints
// ---------------------------------------------------------------------------

/** Approved teams whose name or city matches `q` (all of them, up to 50, when blank). */
export async function searchTeams(q: string): Promise<TeamSummary[]> {
  const body = await getJson<{ teams?: TeamSummary[] }>(
    `/api/teams?q=${encodeURIComponent(q.trim())}`,
  );
  return body.teams ?? [];
}

export async function fetchMyTeam(): Promise<MyTeam> {
  const body = await getJson<Partial<MyTeam>>('/api/teams/me');
  return { team: body.team ?? null, request: body.request ?? null };
}

/** Joins an approved team, or leaves the current one with `null`. Clears a pending request. */
export async function setMyTeam(teamId: number | null): Promise<TeamRef | null> {
  const body = await postJson<{ team?: TeamRef | null }>('/api/teams/me', { teamId });
  return body.team ?? null;
}

/** Asks for a new team to be added. Replaces any earlier pending request. */
export async function requestTeam(input: TeamRequestInput): Promise<TeamRequest> {
  const body = await postJson<{ request: TeamRequest }>(
    '/api/teams/requests',
    cleanRequest(input),
  );
  return body.request;
}

// ---------------------------------------------------------------------------
// Admin endpoints
// ---------------------------------------------------------------------------

export async function listAdminTeams(status: AdminTeamFilter): Promise<AdminTeam[]> {
  const body = await getJson<{ teams?: AdminTeam[] }>(`/api/admin/teams?status=${status}`);
  return body.teams ?? [];
}

export async function approveTeam(id: number): Promise<void> {
  await postJson(`/api/admin/teams/${id}/approve`, {});
}

export async function rejectTeam(id: number): Promise<void> {
  await postJson(`/api/admin/teams/${id}/reject`, {});
}

/** Folds pending request `id` into approved team `intoId`. */
export async function mergeTeam(id: number, intoId: number): Promise<void> {
  await postJson(`/api/admin/teams/${id}/merge`, { intoId });
}

export async function renameTeam(id: number, name: string): Promise<void> {
  await postJson(`/api/admin/teams/${id}/rename`, { name: name.trim() });
}

export interface AdminTeamsHandle {
  data: AdminTeam[] | null;
  loading: boolean;
  error: string | null;
  refresh(): Promise<void>;
  filter: AdminTeamFilter;
  setFilter(next: AdminTeamFilter): void;
}

export function useAdminTeams(initial: AdminTeamFilter = 'pending'): AdminTeamsHandle {
  const [filter, setFilter] = useState<AdminTeamFilter>(initial);
  const [data, setData] = useState<AdminTeam[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setData(await listAdminTeams(filter));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'failed to load');
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { data, loading, error, refresh, filter, setFilter };
}

// ---------------------------------------------------------------------------
// Display
// ---------------------------------------------------------------------------

/** "City, ST", "City", "ST" or "" when neither is set. */
export function teamPlace(t: { city?: string | null; region?: string | null }): string {
  return [t.city, t.region]
    .map((s) => (s ?? '').trim())
    .filter(Boolean)
    .join(', ');
}

/** "Name — City, ST", or just the name when there is no place. */
export function teamLabel(t: { name: string; city?: string | null; region?: string | null }): string {
  const place = teamPlace(t);
  return place ? `${t.name} — ${place}` : t.name;
}

export function memberCountLabel(n: number): string {
  return n === 1 ? '1 member' : `${n} members`;
}

/** The `team` field a profile or leaderboard row may carry (older servers omit it). */
export function teamOf(row: unknown): TeamRef | null {
  if (!row || typeof row !== 'object') return null;
  const team = (row as { team?: unknown }).team;
  if (!team || typeof team !== 'object') return null;
  const { id, name } = team as { id?: unknown; name?: unknown };
  if (typeof id !== 'number' || typeof name !== 'string' || name.length === 0) return null;
  return { id, name };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export const TEAM_NAME_MIN = 2;
export const TEAM_NAME_MAX = 60;
export const TEAM_PLACE_MAX = 60;

/** Inline hint for a requested team name; null when fine (or still empty). */
export function teamNameHint(name: string): string | null {
  const n = name.trim();
  if (n.length === 0) return null;
  if (n.length < TEAM_NAME_MIN) return 'Team name is too short.';
  if (n.length > TEAM_NAME_MAX) return 'Team name is too long.';
  return null;
}

/**
 * True when a server error from signup / a team request is about the team
 * (so it belongs under the team field rather than at the bottom of the form).
 */
export function isTeamError(message: string): boolean {
  if (/username/i.test(message)) return false;
  return /\bteam\b|different name/i.test(message);
}

/** Server copy for a filtered name is terse; say which name we mean. */
export function teamErrorText(message: string): string {
  return /^pick a different name\.?$/i.test(message.trim())
    ? 'Pick a different team name.'
    : message;
}

function cleanRequest(input: TeamRequestInput): TeamRequestInput {
  const out: TeamRequestInput = { name: input.name.trim() };
  const city = (input.city ?? '').trim();
  const region = (input.region ?? '').trim();
  if (city) out.city = city;
  if (region) out.region = region;
  return out;
}

// ---------------------------------------------------------------------------
// Picker state
// ---------------------------------------------------------------------------

/** What the player has picked. */
export type TeamChoice =
  | { kind: 'none' }
  | { kind: 'team'; team: TeamSummary }
  | { kind: 'request'; request: TeamRequestInput };

export interface TeamPickerState {
  /** Search box text. */
  query: string;
  /** Results for `resultsFor`; stale responses are dropped. */
  results: TeamSummary[];
  resultsFor: string | null;
  loading: boolean;
  error: string | null;
  /** The approved team picked from the list, or null for "No team". */
  selected: TeamSummary | null;
  /** "My team isn't listed" form is open; while open, it is the choice. */
  requestOpen: boolean;
  request: { name: string; city: string; region: string };
}

export type TeamPickerAction =
  | { type: 'query'; query: string }
  | { type: 'loading'; query: string }
  | { type: 'results'; query: string; results: TeamSummary[] }
  | { type: 'error'; query: string; error: string }
  | { type: 'pick'; team: TeamSummary }
  | { type: 'clear' }
  | { type: 'openRequest' }
  | { type: 'closeRequest' }
  | { type: 'requestField'; field: 'name' | 'city' | 'region'; value: string }
  | { type: 'reset' };

export const initialTeamPicker: TeamPickerState = {
  query: '',
  results: [],
  resultsFor: null,
  loading: false,
  error: null,
  selected: null,
  requestOpen: false,
  request: { name: '', city: '', region: '' },
};

export function teamPickerReducer(
  state: TeamPickerState,
  action: TeamPickerAction,
): TeamPickerState {
  switch (action.type) {
    case 'query':
      return {
        ...state,
        query: action.query,
        error: null,
        // An empty box shows no list; anything else waits for the debounce.
        ...(action.query.trim() === '' ? { results: [], resultsFor: null, loading: false } : {}),
      };
    case 'loading':
      if (action.query !== state.query) return state;
      return { ...state, loading: true, error: null };
    case 'results':
      if (action.query !== state.query) return state;
      return {
        ...state,
        results: action.results,
        resultsFor: action.query,
        loading: false,
        error: null,
      };
    case 'error':
      if (action.query !== state.query) return state;
      return { ...state, loading: false, error: action.error };
    case 'pick':
      return {
        ...state,
        selected: action.team,
        requestOpen: false,
        query: '',
        results: [],
        resultsFor: null,
        loading: false,
        error: null,
      };
    case 'clear':
      return { ...state, selected: null, requestOpen: false };
    case 'openRequest':
      return {
        ...state,
        requestOpen: true,
        selected: null,
        // Seed the name with what they were searching for.
        request:
          state.request.name === '' && state.query.trim() !== ''
            ? { ...state.request, name: state.query.trim() }
            : state.request,
      };
    case 'closeRequest':
      return { ...state, requestOpen: false };
    case 'requestField':
      return { ...state, request: { ...state.request, [action.field]: action.value } };
    case 'reset':
      return initialTeamPicker;
  }
}

/** The choice the picker currently represents. */
export function pickerChoice(state: TeamPickerState): TeamChoice {
  if (state.requestOpen) {
    return {
      kind: 'request',
      request: {
        name: state.request.name,
        city: state.request.city,
        region: state.request.region,
      },
    };
  }
  if (state.selected) return { kind: 'team', team: state.selected };
  return { kind: 'none' };
}

/** False only when the request form is open with a missing or invalid name. */
export function choiceIsValid(choice: TeamChoice): boolean {
  if (choice.kind !== 'request') return true;
  const name = choice.request.name.trim();
  return name.length >= TEAM_NAME_MIN && name.length <= TEAM_NAME_MAX;
}

/** Extra fields for POST /api/auth/signup: `teamId`, `teamRequest`, or nothing. */
export interface SignupTeamFields {
  teamId?: number;
  teamRequest?: TeamRequestInput;
}

export function signupTeamFields(choice: TeamChoice): SignupTeamFields {
  if (choice.kind === 'team') return { teamId: choice.team.id };
  if (choice.kind === 'request') {
    const request = cleanRequest(choice.request);
    return request.name ? { teamRequest: request } : {};
  }
  return {};
}

/** How long the search box waits after the last keystroke. */
export const TEAM_SEARCH_DEBOUNCE_MS = 250;
