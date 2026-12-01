/**
 * Achievements on a profile. Every profile shows the match-result
 * achievements it has earned (the server decides, by one rule and one public
 * filter for every account). Your own profile also shows your practice-stat
 * achievements and the ones still ahead, with progress toward each; those
 * come from /api/me/achievements and are never shown to anyone else.
 * Settings → Theme picks the face: symbols or kanji-style glyphs.
 */

import { useEffect, useState } from 'react';
import { Sheet, useSettings, type AchievementGlyphs } from '../../ui';
import {
  ACHIEVEMENTS,
  PUBLIC_ACHIEVEMENTS,
  achievementById,
  publicAchievements,
  progressToward,
  type AchievementDef,
  type AchievementStats,
} from '../../../workers/room/achievements';
import '../tools/tools.css';

export interface EarnedRow {
  id: string;
  unlocked_at: number;
}

export async function fetchMyAchievements(): Promise<{ achievements: EarnedRow[]; stats: AchievementStats }> {
  const res = await fetch('/api/me/achievements', { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`request failed (${res.status})`);
  return (await res.json()) as { achievements: EarnedRow[]; stats: AchievementStats };
}

function Face({ def, glyphs }: { def: AchievementDef; glyphs: AchievementGlyphs }) {
  return glyphs === 'kanji' ? (
    <span className="ach__face ach__face--kanji" aria-hidden="true">
      {def.glyph}
    </span>
  ) : (
    <span className="ach__face" aria-hidden="true">
      {def.icon}
    </span>
  );
}

export function AchievementGrid({
  earned,
  glyphs,
  stats,
}: {
  earned: EarnedRow[];
  glyphs: AchievementGlyphs;
  /** When given (your own profile), unearned ones show with progress. */
  stats?: AchievementStats | null;
}) {
  const at = new Map(earned.map((e) => [e.id, e.unlocked_at]));
  const defs = stats ? ACHIEVEMENTS : earned.map((e) => achievementById(e.id)).filter((d): d is AchievementDef => !!d);
  return (
    <div className="ach-grid">
      {defs.map((def) => {
        const when = at.get(def.id);
        const got = when !== undefined;
        const prog = !got && stats ? progressToward(def, stats) : null;
        return (
          <div
            key={def.id}
            className={`ach${got ? ' ach--earned' : ''}`}
            title={got ? `${def.description}. Earned ${new Date(when).toLocaleDateString()}` : def.description}
          >
            <Face def={def} glyphs={glyphs} />
            <span className="ach__label">{def.label}</span>
            <span className="ach__desc">
              {got
                ? new Date(when).toLocaleDateString()
                : prog
                  ? `${prog.value.toLocaleString()} / ${prog.threshold.toLocaleString()}`
                  : def.description}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export default function AchievementsSheet({ earned, isMe }: { earned: EarnedRow[]; isMe: boolean }) {
  const [settings] = useSettings();
  const [mine, setMine] = useState<{ achievements: EarnedRow[]; stats: AchievementStats } | null>(null);

  useEffect(() => {
    if (!isMe) return;
    let live = true;
    fetchMyAchievements()
      .then((r) => live && setMine(r))
      .catch(() => {
        // Progress is a nicety; the earned list from the profile still shows.
      });
    return () => {
      live = false;
    };
  }, [isMe]);

  // Someone else's profile (or yours before /api/me/achievements answers)
  // shows only the public, match-result achievements.
  const rows = isMe && mine ? mine.achievements : publicAchievements(earned);
  const count = rows.filter((r) => achievementById(r.id)).length;
  const total = isMe ? ACHIEVEMENTS.length : PUBLIC_ACHIEVEMENTS.length;

  return (
    <Sheet title="Achievements" aside={<span className="tiny muted">{count} / {total}</span>}>
      {count === 0 && !(isMe && mine) ? (
        <p className="tiny muted">
          {isMe
            ? 'No achievements yet. Play tossups while signed in; your first comes at 100 questions heard or your first power.'
            : 'No achievements yet.'}
        </p>
      ) : (
        <AchievementGrid earned={rows} glyphs={settings.achievementGlyphs} stats={isMe ? (mine?.stats ?? null) : null} />
      )}
      {isMe ? (
        <p className="tiny muted">
          Earned from your synced stats: questions heard, correct answers, powers, days in a row,
          categories and match wins. Others see only your match-win achievements. Switch between
          icons and kanji in Settings → Theme.
        </p>
      ) : null}
    </Sheet>
  );
}
