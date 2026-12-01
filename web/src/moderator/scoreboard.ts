/**
 * Moderator mode scorekeeping. Pure: the game is a list of teams plus an
 * append-only log of scoring actions, and every total is derived from the
 * log. Undo is therefore exact: it drops the last action and nothing else.
 */

export type TossupValue = 15 | 10 | -5;

export type ModAction =
  | { kind: 'tossup'; team: number; points: TossupValue; question: number }
  | { kind: 'bonus'; team: number; points: number; question: number };

export interface ModGame {
  teams: string[];
  log: ModAction[];
  /** 1-based number of the tossup being read. */
  question: number;
}

export const MIN_TEAMS = 1;
export const MAX_TEAMS = 12;
export const BONUS_MAX_PER_QUESTION = 30;
export const BONUS_STEP = 10;

export function newGame(count = 2): ModGame {
  const n = Math.min(MAX_TEAMS, Math.max(MIN_TEAMS, Math.round(count)));
  return { teams: Array.from({ length: n }, (_, i) => `Team ${i + 1}`), log: [], question: 1 };
}

export interface TeamLine {
  name: string;
  score: number;
  powers: number;
  tens: number;
  negs: number;
  bonus: number;
}

export function scoreboard(g: ModGame): TeamLine[] {
  const lines = g.teams.map((name) => ({ name, score: 0, powers: 0, tens: 0, negs: 0, bonus: 0 }));
  for (const a of g.log) {
    const l = lines[a.team];
    if (!l) continue;
    l.score += a.points;
    if (a.kind === 'bonus') l.bonus += a.points;
    else if (a.points === 15) l.powers++;
    else if (a.points === 10) l.tens++;
    else l.negs++;
  }
  return lines;
}

/** Bonus points a team already has on this question. */
export function bonusOn(g: ModGame, team: number, question: number): number {
  return g.log
    .filter((a) => a.kind === 'bonus' && a.team === team && a.question === question)
    .reduce((s, a) => s + a.points, 0);
}

export function scoreTossup(g: ModGame, team: number, points: TossupValue): ModGame {
  if (team < 0 || team >= g.teams.length) return g;
  return { ...g, log: [...g.log, { kind: 'tossup', team, points, question: g.question }] };
}

/** Adds bonus points, capped at 30 per team per question. */
export function scoreBonus(g: ModGame, team: number, points = BONUS_STEP): ModGame {
  if (team < 0 || team >= g.teams.length || points <= 0) return g;
  const room = BONUS_MAX_PER_QUESTION - bonusOn(g, team, g.question);
  const add = Math.min(points, room);
  if (add <= 0) return g;
  return { ...g, log: [...g.log, { kind: 'bonus', team, points: add, question: g.question }] };
}

export function undo(g: ModGame): ModGame {
  if (g.log.length === 0) return g;
  return { ...g, log: g.log.slice(0, -1) };
}

export function lastAction(g: ModGame): ModAction | null {
  return g.log[g.log.length - 1] ?? null;
}

export function setQuestion(g: ModGame, question: number): ModGame {
  return { ...g, question: Math.max(1, Math.round(question)) };
}

export function renameTeam(g: ModGame, team: number, name: string): ModGame {
  if (team < 0 || team >= g.teams.length) return g;
  const teams = [...g.teams];
  teams[team] = name.slice(0, 40);
  return { ...g, teams };
}

/** Grows or shrinks the field. Scores of removed teams go with them. */
export function setTeamCount(g: ModGame, count: number): ModGame {
  const n = Math.min(MAX_TEAMS, Math.max(MIN_TEAMS, Math.round(count)));
  const teams = Array.from({ length: n }, (_, i) => g.teams[i] ?? `Team ${i + 1}`);
  return { ...g, teams, log: g.log.filter((a) => a.team < n) };
}

/** Plain-language description of an action, for the undo button. */
export function describe(g: ModGame, a: ModAction): string {
  const who = g.teams[a.team] ?? `Team ${a.team + 1}`;
  if (a.kind === 'bonus') return `${who} bonus +${a.points}`;
  return `${who} ${a.points > 0 ? '+' : ''}${a.points}`;
}

export function normalizeGame(raw: unknown): ModGame {
  if (!raw || typeof raw !== 'object') return newGame();
  const r = raw as Record<string, unknown>;
  const teams = Array.isArray(r.teams)
    ? r.teams.filter((t): t is string => typeof t === 'string').slice(0, MAX_TEAMS).map((t) => t.slice(0, 40))
    : [];
  if (teams.length < MIN_TEAMS) return newGame();
  const log: ModAction[] = [];
  if (Array.isArray(r.log)) {
    for (const x of r.log) {
      if (!x || typeof x !== 'object') continue;
      const a = x as Record<string, unknown>;
      const team = typeof a.team === 'number' && Number.isInteger(a.team) && a.team >= 0 && a.team < teams.length ? a.team : -1;
      const question = typeof a.question === 'number' && a.question >= 1 ? Math.round(a.question) : 1;
      if (team < 0) continue;
      if (a.kind === 'tossup' && (a.points === 15 || a.points === 10 || a.points === -5)) {
        log.push({ kind: 'tossup', team, points: a.points, question });
      } else if (a.kind === 'bonus' && typeof a.points === 'number' && a.points > 0 && a.points <= BONUS_MAX_PER_QUESTION) {
        log.push({ kind: 'bonus', team, points: a.points, question });
      }
    }
  }
  const question = typeof r.question === 'number' && r.question >= 1 ? Math.round(r.question) : 1;
  return { teams, log, question };
}

const KEY = 'qbt.moderator.v1';

export function loadGame(): ModGame {
  try {
    if (typeof localStorage === 'undefined') return newGame();
    const text = localStorage.getItem(KEY);
    return normalizeGame(text ? JSON.parse(text) : null);
  } catch {
    return newGame();
  }
}

export function saveGame(g: ModGame): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, JSON.stringify(g));
  } catch {
    /* lasts this session only */
  }
}
