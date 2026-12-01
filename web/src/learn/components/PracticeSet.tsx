/**
 * A fixed-length tossup set built on the Tossup screen through its
 * `TossupSource` hook (the same seam lessons and tournaments use), so the
 * reader, judge and scoring stay in one place. The set either replays a
 * pinned list (a question folder, missed clues) or draws each question's
 * category from a weighted mix (Weekly Plan, Tournament Prep, Gap Finder).
 */

import { useMemo, useRef, useState } from 'react';
import Tossup, { type TossupSource } from '../../screens/Tossup';
import { TossupQueue } from '../../data/qbreader';
import { cachedTossups, pickUnseen } from '../../data/cache';
import { Button, PillRow, Sheet, StatPill, filtersFrom, pct, useSettings } from '../../ui';
import { pickCategory, type MixPart } from '../plans';
import type { AttemptEvent, Category, Tossup as TossupQuestion } from '../../types';

export interface PracticeSetSpec {
  title: string;
  /** Replay exactly these, in order. */
  pinned?: TossupQuestion[];
  /** Otherwise draw categories by weight. */
  mix?: MixPart[];
  /** Overrides the Settings difficulty band (Tournament Prep levels). */
  difficulties?: number[];
  /** Questions in the set (pinned sets are capped at their length). */
  count: number;
}

export default function PracticeSet({ spec, onExit }: { spec: PracticeSetSpec; onExit(): void }) {
  const [settings] = useSettings();
  const [done, setDone] = useState<{ correct: number; total: number; points: number } | null>(null);
  const totals = useRef({ correct: 0, total: 0, points: 0 });
  const served = useRef(0);
  const seen = useRef(new Set<string>());
  const pinned = useRef<TossupQuestion[] | null>(spec.pinned ? [...spec.pinned] : null);
  const queues = useRef(new Map<Category, TossupQueue>());
  const limit = spec.pinned ? Math.min(spec.count, spec.pinned.length) : spec.count;

  const source: TossupSource = useMemo(
    () => ({
      async next() {
        if (served.current >= limit) return null;
        let q: TossupQuestion | null = null;
        if (pinned.current) {
          q = pinned.current.shift() ?? null;
        } else {
          const category = pickCategory(spec.mix ?? [], Math.random());
          if (category) {
            let queue = queues.current.get(category);
            if (!queue) {
              const base = filtersFrom(settings);
              queue = new TossupQueue({
                ...base,
                categories: [category],
                subcategories: [],
                difficulties: spec.difficulties ?? base.difficulties,
              });
              queues.current.set(category, queue);
            }
            q = await queue.next();
          }
          if (!q) q = pickUnseen(await cachedTossups(), seen.current);
        }
        if (q) {
          seen.current.add(q.id);
          served.current += 1;
        }
        return q;
      },
      onResolved(e: AttemptEvent) {
        totals.current = {
          correct: totals.current.correct + (e.directive === 'accept' ? 1 : 0),
          total: totals.current.total + 1,
          points: totals.current.points + e.points,
        };
      },
      onEnd() {
        setDone({ ...totals.current });
      },
    }),
    // The set is fixed for the life of this screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  if (done) {
    return (
      <>
        <header className="topbar">
          <h1 className="topbar__title">{spec.title}</h1>
          <div className="topbar__right">
            <Button variant="ghost" small onClick={onExit}>
              Done
            </Button>
          </div>
        </header>
        <div className="app__body">
          <Sheet title="Set complete">
            {done.total === 0 ? (
              <p className="tiny muted">No questions were played in this set.</p>
            ) : (
              <PillRow>
                <StatPill label="correct" value={`${done.correct}/${done.total}`} tone="good" />
                <StatPill label="acc" value={pct(done.correct / done.total)} />
                <StatPill label="points" value={String(done.points)} tone="gold" />
              </PillRow>
            )}
            <Button variant="primary" block onClick={onExit}>
              Back to Learn
            </Button>
          </Sheet>
        </div>
      </>
    );
  }

  return <Tossup onExit={onExit} source={source} title={`${spec.title} · ${limit}`} />;
}
