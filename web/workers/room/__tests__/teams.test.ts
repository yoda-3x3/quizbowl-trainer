/**
 * Teams: the public list, my team, requests, admin review, signup team
 * fields, team on profile + leaderboard, and the generated 0016 seed.
 * Runs against node:sqlite with every migration applied (chatTestDb).
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { d1Store, handleAuth } from '../auth';
import { BOT_ROSTER } from '../botRoster';
import {
  BOT_TEAM_ASSIGNMENT,
  SEED_TEAMS,
  SEED_TEAM_MAX,
  SEED_TEAM_MIN,
  botTeamsSql,
} from '../botTeams';
import { d1ProfileStore, handleProfiles } from '../profile';
import { d1RatingStore, handleRatings } from '../ratings';
import { TEAM_NAME_REJECTED, checkTeamName } from '../teamCore';
import { d1TeamStore, handleAdminTeams, handleTeams, type TeamDeps } from '../teams';
import { FakeHub, T0, addUser, makeTestDb, req, type TestDb } from './chatTestDb';

const ctx = { ip: '127.0.0.1', colo: 'local', now: T0 };

let t: TestDb;
let hub: FakeHub;
function deps(): TeamDeps {
  return { auth: d1Store(t.db), store: d1TeamStore(t.db), ctx, hub };
}

async function call(path: string, cookie: string | null, body?: unknown, method?: string) {
  const r = req(path, cookie, { ...(body !== undefined ? { body } : {}), ...(method ? { method } : {}) });
  const res = path.startsWith('/api/admin/')
    ? await handleAdminTeams(r, deps())
    : await handleTeams(r, deps());
  if (!res) throw new Error(`unrouted ${path}`);
  return { status: res.status, body: (await res.json()) as any };
}

function teamId(name: string): number {
  const row = t.raw.prepare("SELECT id FROM teams WHERE name = ? AND status = 'approved'").get(name) as
    | { id: number }
    | undefined;
  if (!row) throw new Error(`no team ${name}`);
  return Number(row.id);
}

function userRow(id: number): { team_id: number | null; team_request_id: number | null } {
  return t.raw.prepare('SELECT team_id, team_request_id FROM users WHERE id = ?').get(id) as any;
}

function teamRow(id: number): Record<string, unknown> | undefined {
  return t.raw.prepare('SELECT * FROM teams WHERE id = ?').get(id) as any;
}

beforeEach(() => {
  t = makeTestDb();
  hub = new FakeHub();
});

// ---------------------------------------------------------------------------
// 0016 seed
// ---------------------------------------------------------------------------

describe('seed teams (0016)', () => {
  const sql = readFileSync(
    fileURLToPath(new URL('../migrations/0016_bot_teams.sql', import.meta.url).href),
    'utf8',
  );

  it('matches the generator exactly', () => {
    expect(sql.replace(/\r\n/g, '\n')).toBe(botTeamsSql());
  });

  it('has ~25 unique, clean school names that never mention bots', () => {
    const names = SEED_TEAMS.map((s) => s.name);
    expect(names.length).toBeGreaterThanOrEqual(20);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
    for (const s of SEED_TEAMS) {
      expect(s.name).not.toMatch(/bot/i);
      expect(checkTeamName(s.name)).toEqual({ name: s.name });
      expect(s.region).toMatch(/^[A-Z]{2}$/);
    }
  });

  it('puts ~80% of the roster on teams, 2-8 per team', () => {
    const roster = new Set(BOT_ROSTER.map((b) => b.username));
    const counts = new Map<string, number>();
    for (const [u, team] of BOT_TEAM_ASSIGNMENT) {
      expect(roster.has(u)).toBe(true);
      counts.set(team, (counts.get(team) ?? 0) + 1);
    }
    const share = BOT_TEAM_ASSIGNMENT.size / BOT_ROSTER.length;
    expect(share).toBeGreaterThan(0.75);
    expect(share).toBeLessThan(0.85);
    expect(counts.size).toBe(SEED_TEAMS.length);
    for (const n of counts.values()) {
      expect(n).toBeGreaterThanOrEqual(SEED_TEAM_MIN);
      expect(n).toBeLessThanOrEqual(SEED_TEAM_MAX);
    }
  });

  it('applies: approved teams exist and the assigned accounts are on them', () => {
    const approved = t.raw.prepare("SELECT COUNT(*) AS c FROM teams WHERE status = 'approved'").get() as any;
    expect(Number(approved.c)).toBe(SEED_TEAMS.length);
    const onTeams = t.raw.prepare('SELECT COUNT(*) AS c FROM users WHERE team_id IS NOT NULL').get() as any;
    expect(Number(onTeams.c)).toBe(BOT_TEAM_ASSIGNMENT.size);
    const [u, team] = [...BOT_TEAM_ASSIGNMENT][0]!;
    const row = t.raw
      .prepare('SELECT t.name FROM users u JOIN teams t ON t.id = u.team_id WHERE u.username = ?')
      .get(u) as any;
    expect(row.name).toBe(team);
  });
});

// ---------------------------------------------------------------------------
// Public list + my team
// ---------------------------------------------------------------------------

describe('GET /api/teams', () => {
  it('lists approved teams publicly with member counts (every account counts)', async () => {
    const r = await call('/api/teams', null);
    expect(r.status).toBe(200);
    expect(r.body.teams).toHaveLength(SEED_TEAMS.length);
    const name = SEED_TEAMS[0]!.name;
    const expected = [...BOT_TEAM_ASSIGNMENT.values()].filter((n) => n === name).length;
    const entry = r.body.teams.find((x: any) => x.name === name);
    expect(entry).toEqual({
      id: teamId(name),
      name,
      city: SEED_TEAMS[0]!.city,
      region: SEED_TEAMS[0]!.region,
      memberCount: expected,
    });
  });

  it('searches by name prefix, word prefix and city prefix', async () => {
    const byName = await call('/api/teams?q=harl', null);
    expect(byName.body.teams.map((x: any) => x.name)).toEqual(['Harlow Ridge High School']);
    const byWord = await call('/api/teams?q=Ridge', null);
    expect(byWord.body.teams.map((x: any) => x.name)).toContain('Harlow Ridge High School');
    const byCity = await call('/api/teams?q=Saltmere', null);
    expect(byCity.body.teams.map((x: any) => x.name)).toEqual(['Saltmere Mesa High School']);
    const none = await call('/api/teams?q=%25', null);
    expect(none.body.teams).toEqual([]);
  });

  it('never lists pending requests', async () => {
    const alice = addUser(t, 'alice');
    await call('/api/teams/requests', alice.cookie, { name: 'Zephyr Cove Academy' });
    const r = await call('/api/teams?q=Zephyr', null);
    expect(r.body.teams).toEqual([]);
  });
});

describe('/api/teams/me', () => {
  it('requires sign-in', async () => {
    expect((await call('/api/teams/me', null)).status).toBe(401);
    expect((await call('/api/teams/me', null, { teamId: null })).status).toBe(401);
    expect((await call('/api/teams/requests', null, { name: 'Xx Team' })).status).toBe(401);
  });

  it('joins, switches and leaves; only approved teams', async () => {
    const alice = addUser(t, 'alice');
    expect((await call('/api/teams/me', alice.cookie)).body).toEqual({ team: null, request: null });

    const a = teamId('Calder Falls Academy');
    const joined = await call('/api/teams/me', alice.cookie, { teamId: a });
    expect(joined).toEqual({ status: 200, body: { team: { id: a, name: 'Calder Falls Academy' } } });
    expect(userRow(alice.id).team_id).toBe(a);
    expect(hub.published).toEqual([{ targets: [alice.id], event: { t: 'groups' } }]);

    const list = await call('/api/teams?q=Calder', null);
    const expected = [...BOT_TEAM_ASSIGNMENT.values()].filter((n) => n === 'Calder Falls Academy').length;
    expect(list.body.teams[0].memberCount).toBe(expected + 1);

    const pending = (await call('/api/teams/requests', alice.cookie, { name: 'Zephyr Cove Academy' })).body
      .request.id;
    expect((await call('/api/teams/me', alice.cookie, { teamId: pending })).status).toBe(400);
    expect((await call('/api/teams/me', alice.cookie, { teamId: 999999 })).status).toBe(400);
    expect((await call('/api/teams/me', alice.cookie, { teamId: 'x' })).status).toBe(400);
    expect((await call('/api/teams/me', alice.cookie, {})).status).toBe(400);

    const left = await call('/api/teams/me', alice.cookie, { teamId: null });
    expect(left.body).toEqual({ team: null });
    expect(userRow(alice.id)).toEqual({ team_id: null, team_request_id: null });
    // Leaving also withdrew the pending request.
    expect(teamRow(pending)).toBeUndefined();
  });
});

describe('POST /api/teams/requests', () => {
  it('files a pending request and replaces the previous one', async () => {
    const alice = addUser(t, 'alice');
    const first = await call('/api/teams/requests', alice.cookie, {
      name: '  Zephyr   Cove Academy ',
      city: 'Zephyr Cove',
      region: 'NV',
    });
    expect(first.status).toBe(200);
    expect(first.body.request).toMatchObject({
      name: 'Zephyr Cove Academy',
      city: 'Zephyr Cove',
      region: 'NV',
      status: 'pending',
    });
    const second = await call('/api/teams/requests', alice.cookie, { name: 'Moonrake Prep' });
    expect(second.body.request).toMatchObject({ name: 'Moonrake Prep', city: null, region: null });
    expect(teamRow(first.body.request.id)).toBeUndefined();
    expect(userRow(alice.id).team_request_id).toBe(second.body.request.id);
    expect((await call('/api/teams/me', alice.cookie)).body.request).toEqual(second.body.request);
  });

  it('runs names through the chat filter and length rules', async () => {
    const alice = addUser(t, 'alice');
    const masked = await call('/api/teams/requests', alice.cookie, { name: 'Shit Creek High' });
    expect(masked).toEqual({ status: 400, body: { error: TEAM_NAME_REJECTED } });
    const blocked = await call('/api/teams/requests', alice.cookie, { name: 'Porn Valley HS' });
    expect(blocked).toEqual({ status: 400, body: { error: TEAM_NAME_REJECTED } });
    expect((await call('/api/teams/requests', alice.cookie, { name: 'X' })).status).toBe(400);
    expect((await call('/api/teams/requests', alice.cookie, { name: 'X'.repeat(61) })).status).toBe(400);
    expect((await call('/api/teams/requests', alice.cookie, { name: 'Fine Name', city: 'Shit Town' })).status).toBe(400);
    expect(userRow(alice.id).team_request_id).toBeNull();
  });

  it('refuses a name that is already listed', async () => {
    const alice = addUser(t, 'alice');
    const r = await call('/api/teams/requests', alice.cookie, { name: 'harlow ridge high school' });
    expect(r.status).toBe(409);
    expect(r.body.team).toEqual({ id: teamId('Harlow Ridge High School'), name: 'Harlow Ridge High School' });
  });
});

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

describe('admin teams', () => {
  let admin: { id: number; cookie: string };
  let alice: { id: number; cookie: string };

  beforeEach(() => {
    admin = addUser(t, 'root', { role: 'admin' });
    alice = addUser(t, 'alice');
  });

  async function request(cookie: string, name: string): Promise<number> {
    return (await call('/api/teams/requests', cookie, { name, city: 'Somewhere' })).body.request.id;
  }

  it('is admin-only', async () => {
    const id = await request(alice.cookie, 'Zephyr Cove Academy');
    expect((await call('/api/admin/teams', null)).status).toBe(401);
    expect((await call('/api/admin/teams', alice.cookie)).status).toBe(403);
    for (const action of ['approve', 'reject', 'rename', 'merge']) {
      expect((await call(`/api/admin/teams/${id}/${action}`, alice.cookie, {})).status).toBe(403);
    }
    expect(teamRow(id)?.status).toBe('pending');
  });

  it('lists pending requests with the requester, and approved teams', async () => {
    const id = await request(alice.cookie, 'Zephyr Cove Academy');
    const pending = await call('/api/admin/teams?status=pending', admin.cookie);
    expect(pending.body.teams).toEqual([
      {
        id,
        name: 'Zephyr Cove Academy',
        city: 'Somewhere',
        region: null,
        status: 'pending',
        requestedBy: { userId: alice.id, username: 'alice' },
        memberCount: 0,
        createdAt: T0,
      },
    ]);
    const approved = await call('/api/admin/teams?status=approved', admin.cookie);
    expect(approved.body.teams).toHaveLength(SEED_TEAMS.length);
    expect(approved.body.teams[0].requestedBy).toBeNull();
  });

  it('approve puts the requester on the new team and lists it', async () => {
    const id = await request(alice.cookie, 'Zephyr Cove Academy');
    hub.clear();
    const r = await call(`/api/admin/teams/${id}/approve`, admin.cookie, {});
    expect(r.status).toBe(200);
    expect(r.body.team.status).toBe('approved');
    expect(userRow(alice.id)).toEqual({ team_id: id, team_request_id: null });
    expect(hub.published).toEqual([{ targets: [alice.id], event: { t: 'groups' } }]);
    const listed = await call('/api/teams?q=Zephyr', null);
    expect(listed.body.teams).toEqual([
      { id, name: 'Zephyr Cove Academy', city: 'Somewhere', region: null, memberCount: 1 },
    ]);
    // Already approved.
    expect((await call(`/api/admin/teams/${id}/approve`, admin.cookie, {})).status).toBe(409);
  });

  it('approve refuses a name clash with a listed team', async () => {
    const id = await request(alice.cookie, 'Zephyr Cove Academy');
    await call(`/api/admin/teams/${id}/rename`, admin.cookie, { name: 'Calder Falls Academy' });
    const r = await call(`/api/admin/teams/${id}/approve`, admin.cookie, {});
    expect(r.status).toBe(409);
    expect(teamRow(id)?.status).toBe('pending');
  });

  it('reject keeps the row for the record and clears the request', async () => {
    const id = await request(alice.cookie, 'Zephyr Cove Academy');
    const r = await call(`/api/admin/teams/${id}/reject`, admin.cookie, {});
    expect(r.body.team.status).toBe('rejected');
    expect(teamRow(id)).toMatchObject({ status: 'rejected', reviewed_by: admin.id, reviewed_at: T0 });
    expect(userRow(alice.id)).toEqual({ team_id: null, team_request_id: null });
    expect((await call('/api/teams/me', alice.cookie)).body).toEqual({ team: null, request: null });
  });

  it('merge folds a request into an existing team', async () => {
    const id = await request(alice.cookie, 'Calder Falls Acad.');
    const into = teamId('Calder Falls Academy');
    expect((await call(`/api/admin/teams/${id}/merge`, admin.cookie, {})).status).toBe(400);
    expect((await call(`/api/admin/teams/${id}/merge`, admin.cookie, { intoId: id })).status).toBe(400);
    const r = await call(`/api/admin/teams/${id}/merge`, admin.cookie, { intoId: into });
    expect(r.status).toBe(200);
    expect(teamRow(id)).toMatchObject({ status: 'rejected', merged_into: into });
    expect(userRow(alice.id)).toEqual({ team_id: into, team_request_id: null });
  });

  it('merge of a listed team moves its members', async () => {
    const from = teamId('Wrenhaven Prep');
    const into = teamId('Grayhallow Prep');
    const before = (await call('/api/teams?q=Grayhallow', null)).body.teams[0].memberCount;
    const moving = (await call('/api/teams?q=Wrenhaven', null)).body.teams[0].memberCount;
    await call(`/api/admin/teams/${from}/merge`, admin.cookie, { intoId: into });
    expect((await call('/api/teams?q=Wrenhaven', null)).body.teams).toEqual([]);
    expect((await call('/api/teams?q=Grayhallow', null)).body.teams[0].memberCount).toBe(before + moving);
  });

  it('rename filters the name and refuses clashes', async () => {
    const id = teamId('Ironmoor High School');
    const bad = await call(`/api/admin/teams/${id}/rename`, admin.cookie, { name: 'Bitch Town HS' });
    expect(bad).toEqual({ status: 400, body: { error: TEAM_NAME_REJECTED } });
    const clash = await call(`/api/admin/teams/${id}/rename`, admin.cookie, { name: 'calder falls academy' });
    expect(clash.status).toBe(409);
    const ok = await call(`/api/admin/teams/${id}/rename`, admin.cookie, { name: 'Ironmoor Senior High' });
    expect(ok.body.team.name).toBe('Ironmoor Senior High');
    // Same-name (case change) rename of itself is fine.
    const self = await call(`/api/admin/teams/${id}/rename`, admin.cookie, { name: 'IRONMOOR Senior High' });
    expect(self.status).toBe(200);
  });

  it('404s unknown teams and actions', async () => {
    expect((await call('/api/admin/teams/999999/approve', admin.cookie, {})).status).toBe(404);
    expect((await call('/api/admin/teams/1/explode', admin.cookie, {})).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Signup
// ---------------------------------------------------------------------------

describe('signup team fields', () => {
  const base = { password: 'password1', acceptTerms: true, birthYear: 2000 };

  async function signup(body: Record<string, unknown>) {
    const res = await handleAuth(
      new Request('https://x.test/api/auth/signup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      d1Store(t.db),
      ctx,
    );
    return { status: res!.status, body: (await res!.json()) as any };
  }

  function userByName(name: string) {
    return t.raw.prepare('SELECT id, team_id, team_request_id FROM users WHERE username = ?').get(name) as any;
  }

  it('joins an approved team', async () => {
    const id = teamId('Fallowmere Academy');
    const r = await signup({ ...base, username: 'newbie', teamId: id });
    expect(r.status).toBe(200);
    expect(userByName('newbie')).toMatchObject({ team_id: id, team_request_id: null });
  });

  it('files a team request', async () => {
    const r = await signup({ ...base, username: 'newbie', teamRequest: { name: 'Zephyr Cove Academy', region: 'NV' } });
    expect(r.status).toBe(200);
    const u = userByName('newbie');
    expect(u.team_id).toBeNull();
    expect(teamRow(Number(u.team_request_id))).toMatchObject({
      name: 'Zephyr Cove Academy',
      region: 'NV',
      status: 'pending',
      requested_by: u.id,
    });
  });

  it('works with no team', async () => {
    expect((await signup({ ...base, username: 'newbie', teamId: null })).status).toBe(200);
    expect(userByName('newbie')).toMatchObject({ team_id: null, team_request_id: null });
  });

  it('refuses a bad choice before creating the account', async () => {
    const pendingId = Number(
      t.raw
        .prepare("INSERT INTO teams (name, status, created_at) VALUES ('Pending One', 'pending', 1)")
        .run().lastInsertRowid,
    );
    expect((await signup({ ...base, username: 'newbie', teamId: 999999 })).status).toBe(400);
    expect((await signup({ ...base, username: 'newbie', teamId: pendingId })).status).toBe(400);
    expect((await signup({ ...base, username: 'newbie', teamId: '1' })).status).toBe(400);
    expect(
      await signup({ ...base, username: 'newbie', teamRequest: { name: 'Shit High' } }),
    ).toEqual({ status: 400, body: { error: TEAM_NAME_REJECTED } });
    expect(
      (await signup({ ...base, username: 'newbie', teamRequest: { name: 'Calder Falls Academy' } })).status,
    ).toBe(409);
    expect(
      (await signup({ ...base, username: 'newbie', teamId: teamId('Fallowmere Academy'), teamRequest: { name: 'Xy Zed' } }))
        .status,
    ).toBe(400);
    expect(userByName('newbie')).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Profile + leaderboard
// ---------------------------------------------------------------------------

describe('team on profile and leaderboard', () => {
  it('shows the same team shape for an AI account and a person', async () => {
    const [botName, teamName] = [...BOT_TEAM_ASSIGNMENT][0]!;
    const bot = t.raw.prepare('SELECT id FROM users WHERE username = ?').get(botName) as any;
    const botId = Number(bot.id);
    const id = teamId(teamName);
    const alice = addUser(t, 'alice');
    await call('/api/teams/me', alice.cookie, { teamId: id });
    // Give alice a rating so she shows on the rated board too.
    t.raw
      .prepare('INSERT INTO player_ratings (user_id, elo, wins, losses, updated_at) VALUES (?, 900, 3, 3, ?)')
      .run(alice.id, T0);
    const loner = addUser(t, 'loner');

    const profile = async (uid: number) => {
      const res = await handleProfiles(
        req(`/api/profile/${uid}`, null),
        d1Store(t.db),
        d1RatingStore(t.db),
        d1ProfileStore(t.db),
        ctx,
      );
      return ((await res!.json()) as any).profile;
    };
    const pBot = await profile(botId);
    const pAlice = await profile(alice.id);
    expect(pBot.team).toEqual({ id, name: teamName });
    expect(pAlice.team).toEqual({ id, name: teamName });
    expect(Object.keys(pBot).sort()).toEqual(Object.keys(pAlice).sort());
    expect((await profile(loner.id)).team).toBeNull();

    for (const path of ['/api/leaderboard?limit=200', '/api/leaderboard?all=1']) {
      const res = await handleRatings(req(path, null), d1Store(t.db), d1RatingStore(t.db), ctx);
      const rows = ((await res!.json()) as any).leaderboard as any[];
      const rBot = rows.find((r) => r.user_id === botId);
      const rAlice = rows.find((r) => r.user_id === alice.id);
      expect(rBot.team).toEqual({ id, name: teamName });
      expect(rAlice.team).toEqual({ id, name: teamName });
      expect(Object.keys(rBot).sort()).toEqual(Object.keys(rAlice).sort());
      const unteamed = rows.find((r) => !BOT_TEAM_ASSIGNMENT.has(r.username) && r.user_id !== alice.id);
      if (unteamed) expect(unteamed.team).toBeNull();
    }
  });
});
