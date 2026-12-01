/**
 * AI Rival: the practice opponent's skill, built from YOUR numbers.
 *
 * Reuses the pure bot skill model (workers/room/bots.ts `planBuzzWith`):
 * the rival decides up front whether it knows a tossup and how deep into it
 * the answer clicks. It never looks at the answerline before it buzzes.
 *
 * Unlike the room bots it is not an account. It has no ELO, never appears on
 * the leaderboard or in Quick Play, and lives only on this device. It is
 * always labelled as an AI.
 *
 * Adaptation: the rival's chance of knowing a tossup tracks your recent
 * accuracy (a little above it), and its buzz point sits a little before your
 * typical correct buzz. As you get earlier and more accurate, so does it.
 */

import { planBuzzWith, type BotPlan, type BotProfile } from '../../workers/room/bots';

export type PersonaId = 'pilot' | 'spark' | 'sage';

export interface RivalPersona {
  id: PersonaId;
  name: string;
  blurb: string;
  /** How far before your typical buzz it aims (fraction of the question). */
  lead: number;
  /** Added to your accuracy for its chance of knowing a tossup. */
  edge: number;
  spread: number;
  /** Chance it guesses (and usually negs) when it doesn't know. */
  pNeg: number;
}

export const PERSONAS: readonly RivalPersona[] = [
  {
    id: 'pilot',
    name: 'Pilot',
    blurb: 'Steady. Buzzes just ahead of you and rarely guesses.',
    lead: 0.06,
    edge: 0.04,
    spread: 0.08,
    pNeg: 0.1,
  },
  {
    id: 'spark',
    name: 'Spark',
    blurb: 'Aggressive. Jumps in early on a hunch, so it negs more.',
    lead: 0.13,
    edge: 0.02,
    spread: 0.12,
    pNeg: 0.28,
  },
  {
    id: 'sage',
    name: 'Sage',
    blurb: 'Patient. Waits until it is sure and hardly ever negs.',
    lead: 0.02,
    edge: 0.07,
    spread: 0.06,
    pNeg: 0.04,
  },
];

export function personaById(id: string | null | undefined): RivalPersona {
  return PERSONAS.find((p) => p.id === id) ?? PERSONAS[0]!;
}

/** One finished rival tossup, as remembered on this device. */
export interface RivalRound {
  at: number;
  /** null = you never answered (the rival took it first, or nobody buzzed). */
  playerCorrect: boolean | null;
  /** Share of the question heard at your buzz; null when you didn't buzz. */
  playerDepth: number | null;
  playerPoints: number;
  rivalPoints: number;
}

/** How you have been playing lately. */
export interface PlayerForm {
  accuracy: number;
  /** Typical share of the question heard at a correct buzz. */
  depth: number;
  /** Rounds that informed this (excluding the seed). */
  samples: number;
}

/** Long-run numbers from the main practice log, used until rival rounds exist. */
export interface FormSeed {
  accuracy: number;
  depth: number | null;
  heard: number;
}

export const DEFAULT_FORM: PlayerForm = { accuracy: 0.5, depth: 0.72, samples: 0 };
/** Newest round weighs 1, the one before 0.88, and so on. */
const DECAY = 0.88;
/** How many recent rounds count. */
export const FORM_WINDOW = 30;
/** Rival rounds needed before the seed stops mattering. */
const SEED_ROUNDS = 8;

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/**
 * Your recent form, newest rounds weighted most. Rounds where you never got
 * to answer say nothing about you and are skipped. With few rounds, the
 * seed (your overall practice numbers) fills in.
 */
export function playerForm(rounds: readonly RivalRound[], seed: FormSeed | null = null): PlayerForm {
  const answered = rounds.filter((r) => r.playerCorrect !== null).slice(-FORM_WINDOW);
  let wSum = 0;
  let accSum = 0;
  let dW = 0;
  let dSum = 0;
  let w = 1;
  for (let i = answered.length - 1; i >= 0; i--) {
    const r = answered[i]!;
    wSum += w;
    accSum += r.playerCorrect ? w : 0;
    if (r.playerCorrect && r.playerDepth !== null) {
      dW += w;
      dSum += r.playerDepth * w;
    }
    w *= DECAY;
  }
  const own = {
    accuracy: wSum > 0 ? accSum / wSum : null,
    depth: dW > 0 ? dSum / dW : null,
  };
  const base: { accuracy: number; depth: number } =
    seed && seed.heard > 0
      ? { accuracy: seed.accuracy, depth: seed.depth ?? DEFAULT_FORM.depth }
      : { accuracy: DEFAULT_FORM.accuracy, depth: DEFAULT_FORM.depth };
  // Blend: the more rival rounds, the less the seed matters.
  const k = Math.min(1, answered.length / SEED_ROUNDS);
  const accuracy = own.accuracy === null ? base.accuracy : k * own.accuracy + (1 - k) * base.accuracy;
  const depth = own.depth === null ? base.depth : k * own.depth + (1 - k) * base.depth;
  return { accuracy: clamp(accuracy, 0, 1), depth: clamp(depth, 0.05, 1), samples: answered.length };
}

/** The bot skill profile this persona plays at against this form. */
export function rivalProfile(form: PlayerForm, persona: RivalPersona): BotProfile {
  return {
    pKnow: clamp(form.accuracy + persona.edge, 0.15, 0.92),
    buzzMean: clamp(form.depth - persona.lead, 0.15, 0.97),
    buzzSpread: persona.spread,
    pNeg: persona.pNeg,
  };
}

export interface RivalPlan {
  /** 0-based index of the last word revealed when the rival buzzes. */
  word: number;
  correct: boolean;
}

/**
 * Plans the rival's buzz for one tossup. `schedule[i]` is when word i
 * appears (pacing.ts). Returns null when it sits this one out.
 */
export function planRival(
  profile: BotProfile,
  schedule: readonly number[],
  rand: () => number,
): RivalPlan | null {
  const p: BotPlan | null = planBuzzWith(profile, schedule, rand);
  if (!p) return null;
  // planBuzzWith buzzes 1ms after word k appears; recover k.
  let k = 0;
  for (let i = 0; i < schedule.length; i++) {
    if ((schedule[i] ?? 0) < p.buzzAt) k = i;
  }
  return { word: k, correct: p.correct };
}

// ---------------------------------------------------------------------------
// Local record (this device only)
// ---------------------------------------------------------------------------

const KEY = 'qbt.rival.v1';
const MAX_ROUNDS = 200;

export interface RivalRecord {
  persona: PersonaId;
  rounds: RivalRound[];
  /** Lifetime points, you vs the rival. */
  you: number;
  rival: number;
  /** Tossups each side took. */
  youTook: number;
  rivalTook: number;
}

export const EMPTY_RECORD: RivalRecord = {
  persona: 'pilot',
  rounds: [],
  you: 0,
  rival: 0,
  youTook: 0,
  rivalTook: 0,
};

function n(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

export function normalizeRecord(raw: unknown): RivalRecord {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_RECORD, rounds: [] };
  const r = raw as Record<string, unknown>;
  const rounds = Array.isArray(r.rounds)
    ? r.rounds
        .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
        .map((x) => ({
          at: n(x.at),
          playerCorrect: typeof x.playerCorrect === 'boolean' ? x.playerCorrect : null,
          playerDepth: typeof x.playerDepth === 'number' ? clamp(x.playerDepth, 0, 1) : null,
          playerPoints: n(x.playerPoints),
          rivalPoints: n(x.rivalPoints),
        }))
        .slice(-MAX_ROUNDS)
    : [];
  return {
    persona: personaById(typeof r.persona === 'string' ? r.persona : null).id,
    rounds,
    you: n(r.you),
    rival: n(r.rival),
    youTook: n(r.youTook),
    rivalTook: n(r.rivalTook),
  };
}

export function addRound(rec: RivalRecord, round: RivalRound): RivalRecord {
  return {
    ...rec,
    rounds: [...rec.rounds, round].slice(-MAX_ROUNDS),
    you: rec.you + round.playerPoints,
    rival: rec.rival + round.rivalPoints,
    youTook: rec.youTook + (round.playerCorrect ? 1 : 0),
    rivalTook: rec.rivalTook + (round.rivalPoints > 0 ? 1 : 0),
  };
}

export function loadRecord(): RivalRecord {
  try {
    if (typeof localStorage === 'undefined') return normalizeRecord(null);
    const text = localStorage.getItem(KEY);
    return normalizeRecord(text ? JSON.parse(text) : null);
  } catch {
    return normalizeRecord(null);
  }
}

export function saveRecord(rec: RivalRecord): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, JSON.stringify(rec));
  } catch {
    /* private mode: the record lasts this session only */
  }
}
