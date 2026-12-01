/**
 * AI opponents. Pure: no storage, no Date.now(), randomness passed in.
 *
 * A bot is a real account (role 'bot', see botRoster.ts and migration
 * 0011_bots.sql), so it has an ELO, a leaderboard row and a public profile.
 * In a room it is a PlayerRecord with `bot` set; the engine asks this module
 * for a per-question "plan" (when to buzz, and whether it will be right)
 * the moment a question starts, and the Room DO's alarm carries it out.
 *
 * Skill is simulated, not looked up: a bot never sees the answerline before
 * it "buzzes". It decides up front whether it knows this question and how
 * deep into it the answer clicks, drawn from its level's distribution. That
 * keeps bots free, instant and fair, and makes a stronger bot buzz earlier
 * and neg less rather than being omniscient.
 */

export type BotLevel = 1 | 2 | 3 | 4 | 5;

export interface BotProfile {
  /** Chance the bot knows the answer at all. */
  pKnow: number;
  /** Mean fraction of the question read before it buzzes, when it knows. */
  buzzMean: number;
  /** +/- spread around buzzMean. */
  buzzSpread: number;
  /** Chance, when it does NOT know, that it buzzes anyway and negs. */
  pNeg: number;
}

export const BOT_LEVELS: Record<BotLevel, BotProfile> = {
  1: { pKnow: 0.3, buzzMean: 0.88, buzzSpread: 0.1, pNeg: 0.18 },
  2: { pKnow: 0.45, buzzMean: 0.78, buzzSpread: 0.14, pNeg: 0.16 },
  3: { pKnow: 0.6, buzzMean: 0.66, buzzSpread: 0.16, pNeg: 0.13 },
  4: { pKnow: 0.74, buzzMean: 0.54, buzzSpread: 0.18, pNeg: 0.1 },
  5: { pKnow: 0.86, buzzMean: 0.42, buzzSpread: 0.18, pNeg: 0.07 },
};

export const BOT_LEVEL_NAMES: Record<BotLevel, string> = {
  1: 'Novice',
  2: 'Club',
  3: 'Varsity',
  4: 'Nationals',
  5: 'Legend',
};

/** ELO -> level. Tuned so the ELO a bot shows roughly matches how it plays. */
export function levelForElo(elo: number): BotLevel {
  if (elo < 500) return 1;
  if (elo < 900) return 2;
  if (elo < 1400) return 3;
  if (elo < 2000) return 4;
  return 5;
}

/** How long after buzzing a bot "says" its answer, in ms. */
export const BOT_ANSWER_DELAY_MIN_MS = 1100;
export const BOT_ANSWER_DELAY_MAX_MS = 2400;

export interface BotPlan {
  /** Elapsed reading time (ms) at which the bot buzzes. */
  buzzAt: number;
  correct: boolean;
}

/**
 * Decide this question for one bot. Returns null when it sits this one out.
 * `schedule[i]` is the elapsed ms at which word i appears (pacing.ts).
 */
export function planBuzz(
  level: BotLevel,
  schedule: readonly number[],
  rand: () => number,
): BotPlan | null {
  return planBuzzWith(BOT_LEVELS[level], schedule, rand);
}

/**
 * The same plan from any skill profile, not just a level's. The practice
 * AI Rival (src/rival) builds its profile from the player's own numbers.
 */
export function planBuzzWith(
  p: BotProfile,
  schedule: readonly number[],
  rand: () => number,
): BotPlan | null {
  const n = schedule.length;
  if (n === 0) return null;
  const knows = rand() < p.pKnow;
  let frac: number;
  if (knows) {
    frac = p.buzzMean + (rand() * 2 - 1) * p.buzzSpread;
  } else if (rand() < p.pNeg) {
    // A guess: late-ish, on a hunch.
    frac = 0.55 + rand() * 0.4;
  } else {
    return null;
  }
  frac = Math.min(1, Math.max(0.12, frac));
  // Buzz just after word k appears, so k+1 words are revealed.
  const k = Math.min(n - 1, Math.floor(frac * n));
  return { buzzAt: (schedule[k] ?? 0) + 1, correct: knows };
}

export function answerDelay(rand: () => number): number {
  return Math.round(
    BOT_ANSWER_DELAY_MIN_MS + rand() * (BOT_ANSWER_DELAY_MAX_MS - BOT_ANSWER_DELAY_MIN_MS),
  );
}

/**
 * What a bot types. A correct bot gives the main answer (the answerline
 * before any bracketed alternates); a wrong one blurts a plausible-sounding
 * miss so a neg reads like a person negging.
 */
export function botAnswer(correct: boolean, answerSanitized: string, rand: () => number): string {
  if (correct) {
    const main = answerSanitized.split(/[[(]/)[0]?.trim();
    return main || answerSanitized;
  }
  return WRONG_GUESSES[Math.floor(rand() * WRONG_GUESSES.length)] ?? 'Napoleon';
}

const WRONG_GUESSES = [
  'Napoleon',
  'Otto von Bismarck',
  'Johannes Kepler',
  'Gustav Mahler',
  'Caravaggio',
  'the Hundred Years\' War',
  'Benzene',
  'Antonín Dvořák',
  'The Iliad',
  'Mitochondria',
  'Hokusai',
  'the Treaty of Westphalia',
  'Euler',
  'Claude Debussy',
  'Pieter Bruegel',
];

/** Deterministic PRNG for tests and for seeding (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
