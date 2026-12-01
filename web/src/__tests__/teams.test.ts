/**
 * Teams client: picker reducer, signup payload, API endpoints, and the team
 * line on Profile / Leaderboard / Settings / admin cards. No jsdom: pure
 * logic plus renderToString, with a stubbed fetch.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import {
  approveTeam,
  choiceIsValid,
  fetchMyTeam,
  initialTeamPicker,
  isTeamError,
  listAdminTeams,
  mergeTeam,
  pickerChoice,
  rejectTeam,
  renameTeam,
  requestTeam,
  searchTeams,
  setMyTeam,
  signupTeamFields,
  teamErrorText,
  teamLabel,
  teamOf,
  teamPickerReducer,
  type AdminTeam,
  type TeamPickerAction,
  type TeamPickerState,
  type TeamSummary,
} from '../teams';
import { signUp, __resetAuth } from '../auth';
import { ProfileHead } from '../screens/Profile';
import { LeaderboardRow } from '../screens/Leaderboard';
import { TeamSettings } from '../screens/Settings';
import { ApprovedTeamRow, PendingTeamCard } from '../screens/admin/Teams';
import AdminTeams from '../screens/admin/Teams';
import TeamPicker from '../TeamPicker';
import type { PublicProfile } from '../profile';
import type { LeaderboardEntry } from '../rank';

const realFetch = globalThis.fetch;

function stubFetch(handler: (path: string, init?: RequestInit) => Promise<Response>) {
  const spy = vi.fn(handler);
  (globalThis as unknown as { fetch: unknown }).fetch = spy;
  return spy;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  (globalThis as unknown as { fetch: unknown }).fetch = realFetch;
  __resetAuth();
  vi.restoreAllMocks();
});

const harlow: TeamSummary = {
  id: 4,
  name: 'Harlow Ridge High School',
  city: 'Harlow Ridge',
  region: 'OH',
  memberCount: 5,
};

function run(actions: TeamPickerAction[], from: TeamPickerState = initialTeamPicker) {
  return actions.reduce(teamPickerReducer, from);
}

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

describe('teamPickerReducer', () => {
  it('defaults to No team', () => {
    expect(pickerChoice(initialTeamPicker)).toEqual({ kind: 'none' });
  });

  it('stores results only for the current query', () => {
    let s = run([{ type: 'query', query: 'har' }, { type: 'loading', query: 'har' }]);
    expect(s.loading).toBe(true);
    s = run([{ type: 'query', query: 'harl' }], s);
    // A late answer for the old query is dropped.
    s = run([{ type: 'results', query: 'har', results: [harlow] }], s);
    expect(s.results).toEqual([]);
    s = run([{ type: 'results', query: 'harl', results: [harlow] }], s);
    expect(s.results).toEqual([harlow]);
    expect(s.resultsFor).toBe('harl');
    expect(s.loading).toBe(false);
  });

  it('clears the list when the box is emptied', () => {
    const s = run([
      { type: 'query', query: 'har' },
      { type: 'results', query: 'har', results: [harlow] },
      { type: 'query', query: '' },
    ]);
    expect(s.results).toEqual([]);
    expect(s.resultsFor).toBeNull();
  });

  it('picking a team selects it and resets the search; clear goes back to No team', () => {
    let s = run([
      { type: 'query', query: 'har' },
      { type: 'results', query: 'har', results: [harlow] },
      { type: 'pick', team: harlow },
    ]);
    expect(pickerChoice(s)).toEqual({ kind: 'team', team: harlow });
    expect(s.query).toBe('');
    s = run([{ type: 'clear' }], s);
    expect(pickerChoice(s)).toEqual({ kind: 'none' });
  });

  it('"My team isn\'t listed" seeds the name from the search and becomes the choice', () => {
    let s = run([
      { type: 'pick', team: harlow },
      { type: 'query', query: 'Quarry Lake' },
      { type: 'openRequest' },
      { type: 'requestField', field: 'city', value: 'Quarry' },
    ]);
    expect(s.selected).toBeNull();
    expect(pickerChoice(s)).toEqual({
      kind: 'request',
      request: { name: 'Quarry Lake', city: 'Quarry', region: '' },
    });
    s = run([{ type: 'closeRequest' }], s);
    expect(pickerChoice(s)).toEqual({ kind: 'none' });
  });

  it('a request needs a 2..60 character name', () => {
    const req = (name: string) => ({ kind: 'request' as const, request: { name } });
    expect(choiceIsValid(req(''))).toBe(false);
    expect(choiceIsValid(req('A'))).toBe(false);
    expect(choiceIsValid(req('AB'))).toBe(true);
    expect(choiceIsValid(req('x'.repeat(61)))).toBe(false);
    expect(choiceIsValid({ kind: 'none' })).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Signup payload
// ---------------------------------------------------------------------------

describe('signupTeamFields', () => {
  it('sends nothing for No team', () => {
    expect(signupTeamFields({ kind: 'none' })).toEqual({});
  });

  it('sends teamId for a picked team', () => {
    expect(signupTeamFields({ kind: 'team', team: harlow })).toEqual({ teamId: 4 });
  });

  it('sends a trimmed teamRequest without empty fields', () => {
    expect(
      signupTeamFields({
        kind: 'request',
        request: { name: '  Quarry Lake HS ', city: ' ', region: 'NV ' },
      }),
    ).toEqual({ teamRequest: { name: 'Quarry Lake HS', region: 'NV' } });
  });

  it('signUp puts the team fields in the request body', async () => {
    const spy = stubFetch(async () => json({ user: { id: 9, username: 'neo', role: 'user' } }));
    await signUp('neo', 'password1', {
      acceptTerms: true,
      birthYear: 2008,
      ...signupTeamFields({ kind: 'team', team: harlow }),
    });
    const body = JSON.parse(String(spy.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({ username: 'neo', teamId: 4 });
    expect(body).not.toHaveProperty('teamRequest');
  });

  it('signUp sends no team keys when none is chosen', async () => {
    const spy = stubFetch(async () => json({ user: { id: 9, username: 'neo', role: 'user' } }));
    await signUp('neo', 'password1', { acceptTerms: true, birthYear: 2008 });
    const body = JSON.parse(String(spy.mock.calls[0]?.[1]?.body));
    expect(body).not.toHaveProperty('teamId');
    expect(body).not.toHaveProperty('teamRequest');
  });

  it('routes team errors to the team field with friendlier copy', () => {
    expect(isTeamError('Pick a different name')).toBe(true);
    expect(isTeamError('team not found')).toBe(true);
    expect(isTeamError('username is taken')).toBe(false);
    expect(teamErrorText('Pick a different name')).toBe('Pick a different team name.');
  });
});

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

describe('teams API', () => {
  it('player calls hit the contract endpoints', async () => {
    const spy = stubFetch(async (path) => {
      if (path.startsWith('/api/teams?')) return json({ teams: [harlow] });
      if (path === '/api/teams/me') return json({ team: { id: 4, name: harlow.name }, request: null });
      return json({ request: { id: 1, name: 'X', city: null, region: null, status: 'pending' } });
    });
    expect(await searchTeams(' harlow ridge ')).toEqual([harlow]);
    expect(spy.mock.calls[0]?.[0]).toBe('/api/teams?q=harlow%20ridge');

    expect((await fetchMyTeam()).team?.id).toBe(4);

    await setMyTeam(null);
    expect(spy.mock.calls[2]?.[0]).toBe('/api/teams/me');
    expect(spy.mock.calls[2]?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(spy.mock.calls[2]?.[1]?.body))).toEqual({ teamId: null });

    await requestTeam({ name: ' Quarry ', city: '', region: 'NV' });
    expect(spy.mock.calls[3]?.[0]).toBe('/api/teams/requests');
    expect(JSON.parse(String(spy.mock.calls[3]?.[1]?.body))).toEqual({ name: 'Quarry', region: 'NV' });
  });

  it('admin calls hit the contract endpoints', async () => {
    const spy = stubFetch(async () => json({ ok: true, teams: [] }));
    await listAdminTeams('pending');
    await approveTeam(3);
    await rejectTeam(3);
    await mergeTeam(3, 4);
    await renameTeam(4, '  New Name ');
    const calls = spy.mock.calls.map(([p, init]) => [p, init?.method ?? 'GET', init?.body ?? null]);
    expect(calls).toEqual([
      ['/api/admin/teams?status=pending', 'GET', null],
      ['/api/admin/teams/3/approve', 'POST', '{}'],
      ['/api/admin/teams/3/reject', 'POST', '{}'],
      ['/api/admin/teams/3/merge', 'POST', JSON.stringify({ intoId: 4 })],
      ['/api/admin/teams/4/rename', 'POST', JSON.stringify({ name: 'New Name' })],
    ]);
  });

  it('surfaces the server error message', async () => {
    stubFetch(async () => json({ error: 'Pick a different name' }, 400));
    await expect(requestTeam({ name: 'bad' })).rejects.toThrow('Pick a different name');
  });
});

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const rank = { tier: 'Knight', subrank: 2, label: 'Knight II', is_god: false };

function profile(team: unknown): PublicProfile {
  return {
    user_id: 7,
    username: 'ada',
    joined_at: 1_800_000_000_000,
    rating: { elo: 1200, wins: 3, losses: 1, rank },
    tags: [],
    totals: { heard: 0, correct: 0, tossups: 0, powers: 0, accuracy: 0, power_rate: 0 },
    categories: [],
    recent_attempts: [],
    recent_matches: [],
    url: '/#/u/7',
    ...(team === undefined ? {} : { team }),
  } as PublicProfile;
}

function entry(team: unknown): LeaderboardEntry {
  return {
    user_id: 7,
    username: 'ada',
    elo: 1200,
    wins: 3,
    losses: 1,
    rank,
    position: 2,
    rated: true,
    team,
  } as LeaderboardEntry;
}

describe('team rendering', () => {
  it('Profile shows the team name under the username', () => {
    const html = renderToString(createElement(ProfileHead, { profile: profile({ id: 4, name: 'Harlow Ridge High School' }) }));
    expect(html).toContain('profile__team');
    expect(html.indexOf('ada')).toBeLessThan(html.indexOf('Harlow Ridge High School'));
  });

  it('Profile shows no team line when team is null or missing', () => {
    expect(renderToString(createElement(ProfileHead, { profile: profile(null) }))).not.toContain('profile__team');
    expect(renderToString(createElement(ProfileHead, { profile: profile(undefined) }))).not.toContain('profile__team');
  });

  it('Leaderboard rows show the team as a second line', () => {
    const html = renderToString(
      createElement(LeaderboardRow, { entry: entry({ id: 4, name: 'Harlow Ridge High School' }), meId: null }),
    );
    expect(html).toContain('leaderboard__team');
    expect(html).toContain('Harlow Ridge High School');
    expect(html).toContain('1200 ELO');
  });

  it('Leaderboard rows without a team have no team line', () => {
    const html = renderToString(createElement(LeaderboardRow, { entry: entry(null), meId: null }));
    expect(html).not.toContain('leaderboard__team');
  });

  it('teamOf ignores malformed values', () => {
    expect(teamOf({ team: { id: '4', name: 'x' } })).toBeNull();
    expect(teamOf({ team: { id: 4, name: '' } })).toBeNull();
    expect(teamOf(null)).toBeNull();
    expect(teamOf({ team: { id: 4, name: 'A' } })).toEqual({ id: 4, name: 'A' });
  });

  it('teamLabel formats "Name — City, ST"', () => {
    expect(teamLabel(harlow)).toBe('Harlow Ridge High School — Harlow Ridge, OH');
    expect(teamLabel({ name: 'Solo', city: null, region: null })).toBe('Solo');
  });

  it('Settings Team section shows the team and a pending request', () => {
    const html = renderToString(
      createElement(TeamSettings, {
        initial: {
          team: { id: 4, name: 'Harlow Ridge High School' },
          request: { id: 9, name: 'Quarry Lake', city: null, region: null, status: 'pending' },
        },
      }),
    );
    expect(html).toContain('Harlow Ridge High School');
    expect(html.replace(/<!-- -->/g, '')).toContain('Waiting for review: Quarry Lake');
    expect(html).toContain('Change');
    expect(html).toContain('Leave team');
  });

  it('Settings Team section says No team and hides Leave', () => {
    const html = renderToString(
      createElement(TeamSettings, { initial: { team: null, request: null } }),
    );
    expect(html).toContain('No team');
    expect(html).not.toContain('Leave team');
  });

  it('picker renders the request form with the review hint', () => {
    const state = run([{ type: 'openRequest' }]);
    const html = renderToString(createElement(TeamPicker, { state, dispatch: () => {} }));
    expect(html).toContain('team name');
    expect(html).toContain('state / region');
    expect(html).toContain('add it to the list');
  });

  it('picker lists results with member counts', () => {
    const state = run([
      { type: 'query', query: 'har' },
      { type: 'results', query: 'har', results: [harlow] },
    ]);
    const html = renderToString(createElement(TeamPicker, { state, dispatch: () => {} }));
    expect(html).toContain('Harlow Ridge, OH');
    expect(html).toContain('5 members');
    expect(html).toContain('My team isn&#x27;t listed');
  });
});

// ---------------------------------------------------------------------------
// Admin tab
// ---------------------------------------------------------------------------

const pendingTeam: AdminTeam = {
  id: 3,
  name: 'Quarry Lake',
  city: 'Quarry',
  region: 'NV',
  status: 'pending',
  requestedBy: { userId: 12, username: 'bob' },
  memberCount: 0,
  createdAt: 1_800_000_000_000,
};

describe('AdminTeams', () => {
  it('server-renders the Pending | Approved toggle with Pending selected', () => {
    stubFetch(async () => json({ teams: [] }));
    const html = renderToString(createElement(AdminTeams));
    expect(html).toContain('Teams');
    expect(html).toMatch(/<button[^>]*aria-selected="true"[^>]*>Pending<\/button>/);
    expect(html).toContain('Approved');
    expect(html).toContain('loading');
  });

  it('a pending card shows the request and its three actions', () => {
    const noop = () => {};
    const html = renderToString(
      createElement(PendingTeamCard, {
        team: pendingTeam,
        mergeTargets: [],
        busy: false,
        onApprove: noop,
        onReject: noop,
        onMerge: noop,
      }),
    );
    for (const s of ['Quarry Lake', 'Quarry, NV', 'bob', 'Approve', 'Reject', 'Merge into…']) {
      expect(html, s).toContain(s);
    }
  });

  it('an approved row shows members and Rename', () => {
    const html = renderToString(
      createElement(ApprovedTeamRow, {
        team: { ...pendingTeam, status: 'approved', memberCount: 6 },
        busy: false,
        onRename: () => true,
      }),
    );
    expect(html).toContain('6 members');
    expect(html).toContain('Rename');
  });
});
