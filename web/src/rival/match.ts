/**
 * One tossup against the AI Rival, as a pure state machine. The screen owns
 * the clocks (reading pace, the rival's typing, your answer clock) and feeds
 * events in; every rule and every point lives here.
 *
 * Rules follow ordinary pyramidal play between two players:
 *   - first buzz gets the question; 15 in power, 10 after, -5 for a wrong
 *     buzz while the question is still being read;
 *   - after a wrong buzz the other side hears the rest and may still buzz;
 *   - a player who reaches the end without buzzing may answer for 10 / 0.
 */

import { scoreTossup } from '../engine/scoring';
import type { RivalPlan } from './model';

export type RoundPhase = 'reading' | 'player' | 'rival' | 'end' | 'resolved';

export interface RoundState {
  totalWords: number;
  powerIndex: number | null;
  plan: RivalPlan | null;
  phase: RoundPhase;
  playerLocked: boolean;
  rivalLocked: boolean;
  playerBuzzWord: number | null;
  rivalBuzzWord: number | null;
  playerPoints: number;
  rivalPoints: number;
  /** null until you answer. */
  playerCorrect: boolean | null;
  rivalCorrect: boolean | null;
  winner: 'player' | 'rival' | null;
  powered: boolean;
}

export function newRound(totalWords: number, powerIndex: number | null, plan: RivalPlan | null): RoundState {
  return {
    totalWords,
    powerIndex,
    plan,
    phase: totalWords > 0 ? 'reading' : 'resolved',
    playerLocked: false,
    rivalLocked: false,
    playerBuzzWord: null,
    rivalBuzzWord: null,
    playerPoints: 0,
    rivalPoints: 0,
    playerCorrect: null,
    rivalCorrect: null,
    winner: null,
    powered: false,
  };
}

/**
 * The reader has shown `revealed` words. The rival buzzes the moment its
 * planned word is on screen; when the text runs out, you get a last answer
 * (or the tossup goes dead).
 */
export function tick(s: RoundState, revealed: number): RoundState {
  if (s.phase !== 'reading') return s;
  if (s.plan && !s.rivalLocked && revealed >= s.plan.word + 1) {
    return { ...s, phase: 'rival', rivalBuzzWord: Math.min(s.plan.word, s.totalWords - 1) };
  }
  if (revealed >= s.totalWords) {
    return s.playerLocked ? { ...s, phase: 'resolved' } : { ...s, phase: 'end' };
  }
  return s;
}

export function playerBuzz(s: RoundState, revealed: number): RoundState {
  if (s.phase !== 'reading' || s.playerLocked) return s;
  const word = Math.max(0, Math.min(revealed, s.totalWords) - 1);
  return { ...s, phase: 'player', playerBuzzWord: word };
}

/** Your answer was judged (or your clock ran out: `correct` false). */
export function playerAnswer(s: RoundState, correct: boolean): RoundState {
  if (s.phase !== 'player' && s.phase !== 'end') return s;
  const atEnd = s.phase === 'end';
  const outcome = scoreTossup({
    buzzWordIndex: atEnd ? null : s.playerBuzzWord,
    powerIndex: s.powerIndex,
    correct,
  });
  const next: RoundState = {
    ...s,
    playerPoints: s.playerPoints + outcome.points,
    playerCorrect: correct,
  };
  if (correct) return { ...next, phase: 'resolved', winner: 'player', powered: outcome.powered };
  next.playerLocked = true;
  // Out of chances: either it was the end of the question or the rival is
  // already out too.
  if (atEnd || s.rivalLocked) return { ...next, phase: 'resolved' };
  return { ...next, phase: 'reading' };
}

/** The rival finished typing its answer. */
export function rivalAnswer(s: RoundState): RoundState {
  if (s.phase !== 'rival' || !s.plan) return s;
  const correct = s.plan.correct;
  const outcome = scoreTossup({ buzzWordIndex: s.rivalBuzzWord, powerIndex: s.powerIndex, correct });
  const next: RoundState = {
    ...s,
    rivalPoints: s.rivalPoints + outcome.points,
    rivalCorrect: correct,
  };
  if (correct) return { ...next, phase: 'resolved', winner: 'rival', powered: outcome.powered };
  next.rivalLocked = true;
  if (s.playerLocked) return { ...next, phase: 'resolved' };
  return { ...next, phase: 'reading' };
}

/** Share of the question heard at your buzz, or null when you didn't buzz. */
export function playerDepth(s: RoundState): number | null {
  if (s.playerBuzzWord === null || s.totalWords <= 0) return null;
  return (s.playerBuzzWord + 1) / s.totalWords;
}
