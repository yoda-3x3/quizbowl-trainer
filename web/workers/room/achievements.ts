/**
 * Achievements: definitions and the pure unlock rule.
 *
 * Shared by the Worker (which decides what an account has earned, from the
 * server-side stats every account has) and the client (which renders the
 * catalogue). There is exactly one rule, `earnedAchievements`, and it runs on
 * the same inputs for every account. Nothing here looks at a role, so a bot
 * and a human with the same numbers earn the same set.
 *
 * Each achievement carries two faces: `icon`, a plain symbol in the same
 * family as the tab bar glyphs, and `glyph`, a kanji-style character (百 for a
 * hundred, 千 for a thousand, 萬 for ten thousand ...). Settings → Theme picks
 * which face the profile shows; the achievement itself is the same.
 */

export type AchievementGroup = 'heard' | 'correct' | 'powers' | 'streak' | 'categories' | 'wins';

export interface AchievementStats {
  /** Questions heard: tossups + bonus parts (user_category_stats.heard). */
  heard: number;
  correct: number;
  powers: number;
  /** Categories with at least CATEGORY_PLAYED_MIN questions heard. */
  categoriesPlayed: number;
  /** Categories clearing the tag bar in profile.ts (`qualifies`). */
  categoriesStrong: number;
  /** Longest run of consecutive UTC days with at least one attempt. */
  bestStreakDays: number;
  /** Rated wins (player_ratings.wins): Quick Play public + rated brackets. */
  ratedWins: number;
  /** Finished Quick Play matches won, rated or private. */
  quickPlayWins: number;
}

export interface AchievementDef {
  id: string;
  group: AchievementGroup;
  label: string;
  description: string;
  /** Symbol face, matching the app's glyph tab icons. */
  icon: string;
  /** Kanji-style face. */
  glyph: string;
  /** Which stat it reads and the threshold it needs. */
  stat: keyof AchievementStats;
  threshold: number;
}

/** A category counts as "played" for the explorer achievements at this many heard. */
export const CATEGORY_PLAYED_MIN = 10;

function def(
  id: string,
  group: AchievementGroup,
  stat: keyof AchievementStats,
  threshold: number,
  label: string,
  description: string,
  icon: string,
  glyph: string,
): AchievementDef {
  return { id, group, stat, threshold, label, description, icon, glyph };
}

/** The catalogue, in display order (grouped, easiest first within a group). */
export const ACHIEVEMENTS: readonly AchievementDef[] = [
  def('heard-100', 'heard', 'heard', 100, 'First hundred', 'Hear 100 questions', '◔', '百'),
  def('heard-1000', 'heard', 'heard', 1000, 'A thousand heard', 'Hear 1,000 questions', '◑', '千'),
  def('heard-10000', 'heard', 'heard', 10000, 'Ten thousand heard', 'Hear 10,000 questions', '●', '萬'),

  def('correct-50', 'correct', 'correct', 50, 'Fifty right', 'Answer 50 questions correctly', '✓', '正'),
  def('correct-500', 'correct', 'correct', 500, 'Five hundred right', 'Answer 500 questions correctly', '✔', '答'),
  def('correct-5000', 'correct', 'correct', 5000, 'Five thousand right', 'Answer 5,000 questions correctly', '✪', '賢'),

  def('power-1', 'powers', 'powers', 1, 'First power', 'Buzz in power once', '⚡', '力'),
  def('power-25', 'powers', 'powers', 25, 'Power hitter', 'Get 25 powers', '✦', '剛'),
  def('power-250', 'powers', 'powers', 250, 'Thunder', 'Get 250 powers', '✷', '雷'),

  def('streak-3', 'streak', 'bestStreakDays', 3, 'Three days', 'Practice 3 days in a row', '◇', '三'),
  def('streak-7', 'streak', 'bestStreakDays', 7, 'A full week', 'Practice 7 days in a row', '◆', '七'),
  def('streak-30', 'streak', 'bestStreakDays', 30, 'A month straight', 'Practice 30 days in a row', '❖', '卅'),

  def('cats-6', 'categories', 'categoriesPlayed', 6, 'Explorer', `Hear ${CATEGORY_PLAYED_MIN}+ questions in 6 categories`, '▦', '六'),
  def('cats-12', 'categories', 'categoriesPlayed', 12, 'Every shelf', `Hear ${CATEGORY_PLAYED_MIN}+ questions in all 12 categories`, '▩', '全'),
  def('strong-1', 'categories', 'categoriesStrong', 1, 'Specialist', 'Earn a category tag', '◈', '匠'),
  def('strong-5', 'categories', 'categoriesStrong', 5, 'Polymath', 'Be strong in 5 categories', '❂', '博'),

  def('win-1', 'wins', 'ratedWins', 1, 'First win', 'Win a rated match', '♙', '勝'),
  def('win-10', 'wins', 'ratedWins', 10, 'Ten wins', 'Win 10 rated matches', '♘', '拾'),
  def('win-50', 'wins', 'ratedWins', 50, 'Fifty wins', 'Win 50 rated matches', '♛', '覇'),
  def('qp-1', 'wins', 'quickPlayWins', 1, 'Quick on the draw', 'Win a Quick Play match', '▶', '速'),
  def('qp-10', 'wins', 'quickPlayWins', 10, 'Quick Play regular', 'Win 10 Quick Play matches', '⏩', '疾'),
];

const BY_ID = new Map(ACHIEVEMENTS.map((a) => [a.id, a]));

export function achievementById(id: string): AchievementDef | undefined {
  return BY_ID.get(id);
}

/**
 * Stats whose inputs exist on equal terms for every account: match results
 * (player_ratings.wins, finished Quick Play matches). Practice stats (heard,
 * correct, powers, day streaks, categories) come from synced attempts, which
 * not every account writes, so an achievement built on them would make
 * accounts without attempts stand out. Those are shown to the account's
 * owner only (GET /api/me/achievements); every other viewer gets just the
 * achievements below, through the same filter for every account.
 */
export const PUBLIC_ACHIEVEMENT_STATS: ReadonlySet<keyof AchievementStats> = new Set<keyof AchievementStats>([
  'ratedWins',
  'quickPlayWins',
]);

export function isPublicAchievement(a: AchievementDef): boolean {
  return PUBLIC_ACHIEVEMENT_STATS.has(a.stat);
}

/** The achievements anyone may see on anyone's profile, in catalogue order. */
export const PUBLIC_ACHIEVEMENTS: readonly AchievementDef[] = ACHIEVEMENTS.filter(isPublicAchievement);

/** Keeps only the public achievements (and drops unknown ids), preserving order. */
export function publicAchievements<T extends { id: string }>(earned: readonly T[]): T[] {
  return earned.filter((e) => {
    const a = BY_ID.get(e.id);
    return a !== undefined && isPublicAchievement(a);
  });
}

function count(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Ids of every achievement `stats` clears, in catalogue order. */
export function earnedAchievements(stats: AchievementStats): string[] {
  return ACHIEVEMENTS.filter((a) => count(stats[a.stat]) >= a.threshold).map((a) => a.id);
}

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Longest run of consecutive UTC day numbers (`floor(epochMs / DAY_MS)`) in
 * `days`. Order and duplicates do not matter.
 */
export function bestStreak(days: Iterable<number>): number {
  const sorted = [...new Set([...days].filter((d) => Number.isFinite(d)).map(Math.floor))].sort(
    (a, b) => a - b,
  );
  let best = 0;
  let run = 0;
  let prev: number | null = null;
  for (const d of sorted) {
    run = prev !== null && d === prev + 1 ? run + 1 : 1;
    if (run > best) best = run;
    prev = d;
  }
  return best;
}

export interface EarnedAchievement {
  id: string;
  unlocked_at: number;
}

/**
 * Progress toward one achievement: current value, threshold and 0..1 share.
 * Used on the owner's own profile to show what is next.
 */
export function progressToward(a: AchievementDef, stats: AchievementStats): {
  value: number;
  threshold: number;
  share: number;
} {
  const value = count(stats[a.stat]);
  return { value, threshold: a.threshold, share: Math.min(1, value / a.threshold) };
}

/** The next unearned achievement in each group, for a "next up" strip. */
export function nextUp(stats: AchievementStats): AchievementDef[] {
  const seen = new Set<AchievementGroup>();
  const out: AchievementDef[] = [];
  for (const a of ACHIEVEMENTS) {
    if (seen.has(a.group)) continue;
    if (count(stats[a.stat]) >= a.threshold) continue;
    seen.add(a.group);
    out.push(a);
  }
  return out;
}
