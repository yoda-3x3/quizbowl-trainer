/**
 * Seed teams for the AI player accounts (GENERATED source of truth for
 * migrations/0016_bot_teams.sql; botTeams.test.ts checks they match).
 *
 * Teams are public (profiles, leaderboard, the signup picker), so most of the
 * bots belong to one, the same way people do. Every school below is
 * invented: made-up town names, real US state abbreviations. The seeded rows
 * are ordinary approved teams; nothing marks them as different from a team a
 * person asked for.
 *
 * Regenerate the migration after changing anything here:
 *   npx vite-node scripts/gen-bot-teams.ts
 */

import { BOT_ROSTER } from './botRoster';

export interface SeedTeam {
  name: string;
  city: string;
  region: string;
}

export const SEED_TEAMS: readonly SeedTeam[] = [
  { name: 'Harlow Ridge High School', city: 'Harlow Ridge', region: 'OR' },
  { name: 'Calder Falls Academy', city: 'Calder Falls', region: 'VT' },
  { name: 'Brannock Hollow HS', city: 'Brannock Hollow', region: 'KY' },
  { name: 'Tessaly Point Prep', city: 'Tessaly Point', region: 'ME' },
  { name: 'Quillon Bay Regional', city: 'Quillon Bay', region: 'WA' },
  { name: 'Vellacourt High School', city: 'Vellacourt', region: 'OH' },
  { name: 'Marrowind Valley High School', city: 'Marrowind', region: 'CO' },
  { name: 'Dunmarren Ferry HS', city: 'Dunmarren Ferry', region: 'NC' },
  { name: 'Ambleford Academy', city: 'Ambleford', region: 'NH' },
  { name: 'Wrenhaven Prep', city: 'Wrenhaven', region: 'CT' },
  { name: 'Saltmere Mesa High School', city: 'Saltmere', region: 'NM' },
  { name: 'Hollin Creek Regional', city: 'Hollin Creek', region: 'PA' },
  { name: 'Tamsin Lake High School', city: 'Tamsin Lake', region: 'WI' },
  { name: 'Quarrystone Junction HS', city: 'Quarrystone Junction', region: 'IN' },
  { name: 'Fallowmere Academy', city: 'Fallowmere', region: 'MI' },
  { name: 'Grayhallow Prep', city: 'Grayhallow', region: 'MA' },
  { name: 'Ironmoor High School', city: 'Ironmoor', region: 'MT' },
  { name: 'Sablewood Regional', city: 'Sablewood', region: 'GA' },
  { name: 'Wickerby Lake HS', city: 'Wickerby', region: 'ID' },
  { name: 'Brisbury High School', city: 'Brisbury', region: 'SC' },
  { name: 'Ottermere Academy', city: 'Ottermere', region: 'MN' },
  { name: 'Halvering Prep', city: 'Halvering', region: 'IA' },
  { name: 'Cinder Bluff High School', city: 'Cinder Bluff', region: 'NE' },
  { name: 'Tarrow Glen Regional', city: 'Tarrow Glen', region: 'TN' },
  { name: 'Fernhallow HS', city: 'Fernhallow', region: 'AR' },
];

export const SEED_TEAM_MIN = 2;
export const SEED_TEAM_MAX = 8;
/** Share of the roster that is on a team; the rest have none, like many people. */
export const SEED_TEAM_SHARE = 0.8;

/** Small seeded PRNG (mulberry32) so the assignment never changes between runs. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministically puts ~80% of the roster on the seed teams, 2-8 each.
 * Returns username -> team name (usernames absent from the map have no team).
 */
export function assignBotTeams(
  usernames: readonly string[] = BOT_ROSTER.map((b) => b.username),
  teams: readonly SeedTeam[] = SEED_TEAMS,
  seed = 20261130,
): Map<string, string> {
  const rand = seeded(seed);
  const order = [...usernames];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const want = Math.min(
    Math.round(usernames.length * SEED_TEAM_SHARE),
    teams.length * SEED_TEAM_MAX,
  );
  const sizes = teams.map(() => SEED_TEAM_MIN);
  let left = want - sizes.length * SEED_TEAM_MIN;
  while (left > 0) {
    const k = Math.floor(rand() * sizes.length);
    if (sizes[k]! < SEED_TEAM_MAX) {
      sizes[k]! += 1;
      left -= 1;
    }
  }
  const out = new Map<string, string>();
  let next = 0;
  teams.forEach((team, k) => {
    for (let n = 0; n < sizes[k]!; n++) {
      const u = order[next++];
      if (u !== undefined) out.set(u, team.name);
    }
  });
  return out;
}

/** The assignment the migration seeds. */
export const BOT_TEAM_ASSIGNMENT: ReadonlyMap<string, string> = assignBotTeams();

/** Same epoch as the 0011 roster, so the rows look like they predate everyone. */
const SEED_CREATED_AT = 1793000000000;
const SEED_CREATED_STEP = 7_200_000;

function sqlString(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

/** The text of migrations/0016_bot_teams.sql (LF; the file on disk is CRLF). */
export function botTeamsSql(): string {
  const lines = [
    '-- Seed teams: invented high schools (made-up towns) with ~80% of the AI',
    '-- player accounts spread over them, 2-8 each, so teams on profiles and the',
    '-- leaderboard look the same for everyone. These are ordinary approved teams',
    '-- and appear in the team picker. Bot rows are matched by username and',
    "-- role = 'bot'. GENERATED from workers/room/botTeams.ts.",
    '',
  ];
  SEED_TEAMS.forEach((t, i) => {
    lines.push(
      `INSERT OR IGNORE INTO teams (name, city, region, status, created_at) VALUES (${sqlString(t.name)}, ${sqlString(t.city)}, ${sqlString(t.region)}, 'approved', ${SEED_CREATED_AT + i * SEED_CREATED_STEP});`,
    );
  });
  lines.push('');
  for (const b of BOT_ROSTER) {
    const team = BOT_TEAM_ASSIGNMENT.get(b.username);
    if (!team) continue;
    lines.push(
      `UPDATE users SET team_id = (SELECT id FROM teams WHERE name = ${sqlString(team)} AND status = 'approved') WHERE username = ${sqlString(b.username)} AND role = 'bot';`,
    );
  }
  return lines.join('\n') + '\n';
}
