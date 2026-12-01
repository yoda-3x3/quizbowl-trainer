/**
 * Weekly Plan and Tournament Prep, plus the category "mix" both of them (and
 * Gap Finder) hand to a practice set. Pure: every number derives from the
 * AttemptEvent log and the saved plan.
 */

import { CATEGORIES, type AttemptEvent, type Category } from '../types';

const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Mixes
// ---------------------------------------------------------------------------

export interface MixPart {
  category: Category;
  weight: number;
}

/** Drops zero/negative weights and orders by catalogue. */
export function cleanMix(mix: MixPart[]): MixPart[] {
  const order = new Map<string, number>(CATEGORIES.map((c, i) => [c, i]));
  const merged = new Map<Category, number>();
  for (const p of mix) {
    if (!(p.weight > 0) || !Number.isFinite(p.weight)) continue;
    merged.set(p.category, (merged.get(p.category) ?? 0) + p.weight);
  }
  return [...merged]
    .map(([category, weight]) => ({ category, weight }))
    .sort((a, b) => (order.get(a.category) ?? 99) - (order.get(b.category) ?? 99));
}

/** One category drawn by weight. `rand` in [0, 1). */
export function pickCategory(mix: MixPart[], rand: number): Category | null {
  const parts = cleanMix(mix);
  const total = parts.reduce((s, p) => s + p.weight, 0);
  if (total <= 0) return null;
  let x = rand * total;
  for (const p of parts) {
    x -= p.weight;
    if (x < 0) return p.category;
  }
  return parts[parts.length - 1]!.category;
}

/** Whole-question counts per category summing to `n` (largest remainder). */
export function allocate(mix: MixPart[], n: number): Array<{ category: Category; count: number }> {
  const parts = cleanMix(mix);
  const total = parts.reduce((s, p) => s + p.weight, 0);
  if (total <= 0 || n <= 0) return [];
  const raw = parts.map((p) => ({ category: p.category, exact: (p.weight / total) * n }));
  const out = raw.map((r) => ({ category: r.category, count: Math.floor(r.exact), rem: r.exact % 1 }));
  let left = n - out.reduce((s, r) => s + r.count, 0);
  for (const r of [...out].sort((a, b) => b.rem - a.rem)) {
    if (left <= 0) break;
    r.count += 1;
    left -= 1;
  }
  return out.filter((r) => r.count > 0).map(({ category, count }) => ({ category, count }));
}

// ---------------------------------------------------------------------------
// Per-category accuracy
// ---------------------------------------------------------------------------

export interface CategoryAccuracy {
  category: Category;
  attempts: number;
  correct: number;
  /** null below `minAttempts`. */
  accuracy: number | null;
}

export function categoryAccuracy(events: AttemptEvent[], minAttempts = 5): CategoryAccuracy[] {
  const tally = new Map<Category, { attempts: number; correct: number }>();
  for (const e of events) {
    if (e.mode !== 'tossup') continue;
    const t = tally.get(e.category) ?? { attempts: 0, correct: 0 };
    t.attempts += 1;
    if (e.directive === 'accept') t.correct += 1;
    tally.set(e.category, t);
  }
  return CATEGORIES.map((category) => {
    const t = tally.get(category) ?? { attempts: 0, correct: 0 };
    return {
      category,
      attempts: t.attempts,
      correct: t.correct,
      accuracy: t.attempts >= minAttempts ? t.correct / t.attempts : null,
    };
  });
}

// ---------------------------------------------------------------------------
// Weekly Plan
// ---------------------------------------------------------------------------

export interface WeeklyPlan {
  /** Tossups per week, per category. Missing or 0 = no goal. */
  goals: Partial<Record<Category, number>>;
}

export const WEEKLY_GOAL_MAX = 200;

/** Monday 00:00 UTC of the week containing `now`. */
export function weekStart(now: number): number {
  const day = Math.floor(now / DAY_MS);
  // 1970-01-01 was a Thursday: (day + 3) % 7 is 0 on Mondays.
  return (day - ((day + 3) % 7)) * DAY_MS;
}

export interface PlanRow {
  category: Category;
  goal: number;
  done: number;
  left: number;
}

export function asWeeklyPlan(v: unknown): WeeklyPlan {
  const goals: Partial<Record<Category, number>> = {};
  const raw = v && typeof v === 'object' ? (v as { goals?: unknown }).goals : null;
  if (raw && typeof raw === 'object') {
    for (const c of CATEGORIES) {
      const n = (raw as Record<string, unknown>)[c];
      if (typeof n === 'number' && Number.isFinite(n) && n > 0) {
        goals[c] = Math.min(WEEKLY_GOAL_MAX, Math.round(n));
      }
    }
  }
  return { goals };
}

/** This week's progress for every category that has a goal. */
export function weekProgress(plan: WeeklyPlan, events: AttemptEvent[], now: number): PlanRow[] {
  const from = weekStart(now);
  const done = new Map<Category, number>();
  for (const e of events) {
    if (e.mode !== 'tossup' || e.at < from || e.at > now) continue;
    done.set(e.category, (done.get(e.category) ?? 0) + 1);
  }
  const rows: PlanRow[] = [];
  for (const c of CATEGORIES) {
    const goal = plan.goals[c] ?? 0;
    if (goal <= 0) continue;
    const d = done.get(c) ?? 0;
    rows.push({ category: c, goal, done: d, left: Math.max(0, goal - d) });
  }
  return rows;
}

/** "Practice what's left": weight each category by its remaining tossups. */
export function whatsLeftMix(rows: PlanRow[]): MixPart[] {
  return rows.filter((r) => r.left > 0).map((r) => ({ category: r.category, weight: r.left }));
}

/** Days left in the week, counting today. */
export function daysLeftInWeek(now: number): number {
  return 7 - Math.floor((now - weekStart(now)) / DAY_MS);
}

// ---------------------------------------------------------------------------
// Tournament Prep
// ---------------------------------------------------------------------------

export interface PrepLevel {
  id: string;
  label: string;
  difficulties: number[];
}

export const PREP_LEVELS: readonly PrepLevel[] = [
  { id: 'ms', label: 'Middle school', difficulties: [1, 2] },
  { id: 'hs', label: 'Regular high school', difficulties: [2, 3] },
  { id: 'hs-hard', label: 'Hard high school', difficulties: [3, 4] },
  { id: 'hs-nats', label: 'High school nationals', difficulties: [4, 5] },
  { id: 'college', label: 'College', difficulties: [6, 7] },
  { id: 'college-hard', label: 'Hard college', difficulties: [8, 9] },
];

/**
 * Rough share of tossups per category in a standard high school packet. Only
 * the shape matters (it is renormalised), so it does not need to match any
 * one tournament's distribution.
 */
export const STANDARD_SHARE: Record<Category, number> = {
  Literature: 0.2,
  History: 0.2,
  Science: 0.2,
  'Fine Arts': 0.1,
  Religion: 0.05,
  Mythology: 0.05,
  Philosophy: 0.04,
  'Social Science': 0.04,
  'Current Events': 0.03,
  Geography: 0.04,
  'Other Academic': 0.03,
  'Pop Culture': 0.02,
};

export interface PrepPlan {
  /** YYYY-MM-DD, the tournament day. */
  date: string;
  level: string;
  /** Tossups per day. */
  perDay: number;
}

export const PREP_PER_DAY = [10, 20, 30, 40] as const;

export function asPrepPlan(v: unknown): PrepPlan | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  if (typeof p.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(p.date)) return null;
  const level = PREP_LEVELS.find((l) => l.id === p.level)?.id ?? 'hs';
  const perDay = typeof p.perDay === 'number' && p.perDay > 0 ? Math.min(100, Math.round(p.perDay)) : 20;
  return { date: p.date, level, perDay };
}

/** Whole UTC days from today until `date` (0 = the tournament is today). */
export function daysUntil(date: string, now: number): number {
  const target = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(target)) return -1;
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  return Math.round((target - today) / DAY_MS);
}

/**
 * Daily mix weighted to weak categories: each category's standard share
 * times (0.5 + miss rate). Unknown categories (too few attempts) count as a
 * 50% miss rate, so they are neither skipped nor over-drilled.
 */
export function prepMix(events: AttemptEvent[]): MixPart[] {
  return categoryAccuracy(events).map((a) => ({
    category: a.category,
    weight: STANDARD_SHARE[a.category] * (0.5 + (1 - (a.accuracy ?? 0.5))),
  }));
}

export interface PrepToday {
  daysLeft: number;
  doneToday: number;
  remainingToday: number;
  /** The day's set, as question counts per category. */
  set: Array<{ category: Category; count: number }>;
  mix: MixPart[];
}

export function prepToday(plan: PrepPlan, events: AttemptEvent[], now: number): PrepToday {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const doneToday = events.filter((e) => e.mode === 'tossup' && e.at >= today && e.at <= now).length;
  const mix = prepMix(events);
  return {
    daysLeft: daysUntil(plan.date, now),
    doneToday,
    remainingToday: Math.max(0, plan.perDay - doneToday),
    set: allocate(mix, plan.perDay),
    mix,
  };
}

export function prepLevel(id: string): PrepLevel {
  return PREP_LEVELS.find((l) => l.id === id) ?? PREP_LEVELS[1]!;
}
