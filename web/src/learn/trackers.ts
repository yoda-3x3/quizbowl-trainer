/**
 * Own-profile trackers, derived from this device's AttemptEvent log only.
 * Nothing here is uploaded: the server never receives answer text, and these
 * views are shown to the owner alone.
 *
 *  - Neg Check: where (how deep) and in which categories you neg, and the
 *    wrong answers you keep giving.
 *  - Buzz Tracker: your average correct-buzz position per category, week by
 *    week, so you can see buzzes moving earlier.
 *  - Gap Finder: for a real packet's category mix, which categories cost you
 *    the most expected points, and a practice mix weighted to them.
 */

import { CATEGORIES, type AttemptEvent, type Category } from '../types';
import { categoryAccuracy, weekStart, type MixPart } from './plans';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function isNeg(e: AttemptEvent): boolean {
  return e.mode === 'tossup' && e.directive !== 'accept' && e.buzzWordIndex !== null && e.points < 0;
}

function fractionOf(e: AttemptEvent): number | null {
  if (e.buzzWordIndex === null || e.totalWords <= 0) return null;
  return Math.min(1, Math.max(0, (e.buzzWordIndex + 1) / e.totalWords));
}

export function normalizeGiven(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------------------
// Neg Check
// ---------------------------------------------------------------------------

export const DEPTH_BANDS = ['0–20%', '20–40%', '40–60%', '60–80%', '80–100%'] as const;

export interface NegCheck {
  tossups: number;
  negs: number;
  negRate: number;
  /** Negs per fifth of the question read. */
  byDepth: number[];
  /** Share of negs in the first 40% of the question. */
  earlyShare: number;
  byCategory: Array<{ category: Category; negs: number; tossups: number; rate: number }>;
  /** Wrong answers given on 2+ negs, most frequent first. */
  repeated: Array<{ given: string; count: number; answers: string[] }>;
}

export function negCheck(events: AttemptEvent[]): NegCheck {
  const tossups = events.filter((e) => e.mode === 'tossup');
  const negs = tossups.filter(isNeg);
  const byDepth = [0, 0, 0, 0, 0];
  for (const e of negs) {
    const f = fractionOf(e) ?? 1;
    byDepth[Math.min(4, Math.max(0, Math.ceil(f * 5) - 1))]! += 1;
  }
  const perCat = new Map<Category, { negs: number; tossups: number }>();
  for (const e of tossups) {
    const c = perCat.get(e.category) ?? { negs: 0, tossups: 0 };
    c.tossups += 1;
    if (isNeg(e)) c.negs += 1;
    perCat.set(e.category, c);
  }
  const byCategory = [...perCat]
    .filter(([, v]) => v.negs > 0)
    .map(([category, v]) => ({ category, negs: v.negs, tossups: v.tossups, rate: v.negs / v.tossups }))
    .sort((a, b) => b.negs - a.negs || b.rate - a.rate);

  const given = new Map<string, { count: number; answers: Set<string> }>();
  for (const e of negs) {
    const g = normalizeGiven(e.givenAnswer);
    if (!g) continue;
    const row = given.get(g) ?? { count: 0, answers: new Set<string>() };
    row.count += 1;
    const ans = e.questionSnapshot?.answerSanitized;
    if (ans) row.answers.add(ans.replace(/\s*\[[^\]]*\]/g, '').trim());
    given.set(g, row);
  }
  const repeated = [...given]
    .filter(([, v]) => v.count >= 2)
    .map(([g, v]) => ({ given: g, count: v.count, answers: [...v.answers].slice(0, 3) }))
    .sort((a, b) => b.count - a.count || a.given.localeCompare(b.given))
    .slice(0, 8);

  return {
    tossups: tossups.length,
    negs: negs.length,
    negRate: tossups.length > 0 ? negs.length / tossups.length : 0,
    byDepth,
    earlyShare: negs.length > 0 ? (byDepth[0]! + byDepth[1]!) / negs.length : 0,
    byCategory,
    repeated,
  };
}

// ---------------------------------------------------------------------------
// Buzz Tracker
// ---------------------------------------------------------------------------

export interface BuzzSeries {
  category: Category;
  /** Mean correct-buzz fraction per week, oldest first; null = no data. */
  points: Array<number | null>;
  /** Correct buzzes in the window. */
  samples: number;
  /** Latest minus earliest non-null point (negative = buzzing earlier). */
  change: number | null;
}

export interface BuzzTracker {
  weekStarts: number[];
  series: BuzzSeries[];
}

export function buzzTracker(events: AttemptEvent[], now: number, weeks = 8): BuzzTracker {
  const last = weekStart(now);
  const weekStarts = Array.from({ length: weeks }, (_, i) => last - (weeks - 1 - i) * WEEK_MS);
  const first = weekStarts[0]!;
  const sums = new Map<Category, Array<{ sum: number; n: number }>>();
  for (const e of events) {
    if (e.mode !== 'tossup' || e.directive !== 'accept' || e.at < first || e.at > now) continue;
    const f = fractionOf(e);
    if (f === null) continue;
    const w = Math.min(weeks - 1, Math.floor((e.at - first) / WEEK_MS));
    const arr = sums.get(e.category) ?? Array.from({ length: weeks }, () => ({ sum: 0, n: 0 }));
    arr[w]!.sum += f;
    arr[w]!.n += 1;
    sums.set(e.category, arr);
  }
  const series: BuzzSeries[] = [];
  for (const category of CATEGORIES) {
    const arr = sums.get(category);
    if (!arr) continue;
    const points = arr.map((b) => (b.n > 0 ? b.sum / b.n : null));
    const known = points.filter((p): p is number => p !== null);
    series.push({
      category,
      points,
      samples: arr.reduce((s, b) => s + b.n, 0),
      change: known.length >= 2 ? known[known.length - 1]! - known[0]! : null,
    });
  }
  series.sort((a, b) => b.samples - a.samples);
  return { weekStarts, series };
}

// ---------------------------------------------------------------------------
// Gap Finder
// ---------------------------------------------------------------------------

export interface GapRow {
  category: Category;
  /** Tossups in the packet. */
  count: number;
  share: number;
  /** Your tossup accuracy, null when you have too few attempts (assumed 50%). */
  accuracy: number | null;
  /** Expected points lost on this packet's tossups in the category (10 per miss). */
  expectedLoss: number;
}

export interface GapReport {
  total: number;
  rows: GapRow[];
  mix: MixPart[];
}

export function gapFinder(packet: Array<{ category: Category }>, events: AttemptEvent[]): GapReport {
  const counts = new Map<Category, number>();
  for (const q of packet) counts.set(q.category, (counts.get(q.category) ?? 0) + 1);
  const acc = new Map(categoryAccuracy(events).map((a) => [a.category, a.accuracy]));
  const total = packet.length;
  const rows: GapRow[] = [...counts].map(([category, count]) => {
    const accuracy = acc.get(category) ?? null;
    const miss = 1 - (accuracy ?? 0.5);
    return {
      category,
      count,
      share: total > 0 ? count / total : 0,
      accuracy,
      expectedLoss: Math.round(count * miss * 10 * 10) / 10,
    };
  });
  rows.sort((a, b) => b.expectedLoss - a.expectedLoss || b.count - a.count);
  return {
    total,
    rows,
    mix: rows.filter((r) => r.expectedLoss > 0).map((r) => ({ category: r.category, weight: r.expectedLoss })),
  };
}
