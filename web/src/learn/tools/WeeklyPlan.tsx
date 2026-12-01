/**
 * Weekly Plan: a tossup goal per category for the week (Monday to Sunday,
 * UTC), progress from the attempt log, and a set drawn from what is left.
 */

import { useMemo, useState } from 'react';
import { Button, PillRow, Sheet, StatPill } from '../../ui';
import { setItem, useUserData } from '../../userData';
import { CATEGORIES, type Category } from '../../types';
import {
  WEEKLY_GOAL_MAX,
  asWeeklyPlan,
  daysLeftInWeek,
  weekProgress,
  whatsLeftMix,
} from '../plans';
import { Bar, ToolShell, type ToolProps } from './shared';

const KEY = 'current';
const STEP = 5;
export const SET_SIZE = 10;

export default function WeeklyPlan({ events, onExit, onPlay }: ToolProps) {
  const stored = useUserData<unknown>('plan');
  const plan = useMemo(() => asWeeklyPlan(stored[KEY]), [stored]);
  const [editing, setEditing] = useState(false);
  const [now] = useState(() => Date.now());
  const rows = useMemo(() => weekProgress(plan, events, now), [plan, events, now]);
  const goal = rows.reduce((s, r) => s + r.goal, 0);
  const done = rows.reduce((s, r) => s + Math.min(r.done, r.goal), 0);
  const left = rows.reduce((s, r) => s + r.left, 0);

  const setGoal = (c: Category, n: number) => {
    const goals = { ...plan.goals, [c]: Math.max(0, Math.min(WEEKLY_GOAL_MAX, n)) };
    if (!goals[c]) delete goals[c];
    setItem('plan', KEY, { goals });
  };

  const showEditor = editing || rows.length === 0;

  return (
    <ToolShell title="Weekly Plan" onExit={onExit}>
      {rows.length > 0 ? (
        <>
          <PillRow>
            <StatPill label="done" value={`${done}/${goal}`} tone={left === 0 ? 'good' : 'neutral'} />
            <StatPill label="left" value={String(left)} tone={left > 0 ? 'accent' : 'good'} />
            <StatPill label="days left" value={String(daysLeftInWeek(now))} />
          </PillRow>
          <Sheet
            title="This week"
            aside={
              <Button small variant="ghost" onClick={() => setEditing((v) => !v)}>
                {editing ? 'Close' : 'Edit goals'}
              </Button>
            }
          >
            <ul className="lt-bars">
              {rows.map((r) => (
                <Bar
                  key={r.category}
                  name={r.category}
                  value={`${r.done}/${r.goal}`}
                  share={r.done / r.goal}
                  tone={r.left === 0 ? 'good' : undefined}
                />
              ))}
            </ul>
            {left > 0 ? (
              <Button
                variant="primary"
                block
                onClick={() =>
                  onPlay({ title: 'Weekly plan', mix: whatsLeftMix(rows), count: Math.min(SET_SIZE, left) })
                }
              >
                Practice what's left ({Math.min(SET_SIZE, left)} tossups)
              </Button>
            ) : (
              <p className="tiny muted">Every goal met this week. Raise one, or enjoy the rest.</p>
            )}
          </Sheet>
        </>
      ) : (
        <p className="lt-empty">
          <strong>No plan yet.</strong> Set how many tossups you want to hear in each category this
          week. Every tossup you play in Practice or Learn counts toward it, and the plan
          resets each Monday (UTC).
        </p>
      )}

      {showEditor ? (
        <Sheet title="Goals per week">
          <div className="lt-goals">
            {CATEGORIES.map((c) => {
              const n = plan.goals[c] ?? 0;
              return (
                <div key={c} className="lt-goal">
                  <span className="lt-goal__name" title={c}>
                    {c}
                  </span>
                  <span className="lt-goal__step">
                    <Button small variant="ghost" aria-label={`Fewer ${c}`} disabled={n === 0} onClick={() => setGoal(c, n - STEP)}>
                      −
                    </Button>
                    <span className="lt-goal__n" aria-label={`${c} goal`}>
                      {n}
                    </span>
                    <Button small variant="ghost" aria-label={`More ${c}`} onClick={() => setGoal(c, n + STEP)}>
                      +
                    </Button>
                  </span>
                </div>
              );
            })}
          </div>
        </Sheet>
      ) : null}
    </ToolShell>
  );
}
