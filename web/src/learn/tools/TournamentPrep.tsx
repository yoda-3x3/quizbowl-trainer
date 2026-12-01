/**
 * Tournament Prep: pick the date and level of an upcoming tournament and get
 * a daily tossup set until then, weighted to your weaker categories.
 */

import { useMemo, useState } from 'react';
import { Button, Chip, ChipRow, Field, PillRow, Sheet, StatPill } from '../../ui';
import { removeItem, setItem, useUserData } from '../../userData';
import { dayKey } from '../streak';
import {
  PREP_LEVELS,
  PREP_PER_DAY,
  asPrepPlan,
  prepLevel,
  prepToday,
  type PrepPlan,
} from '../plans';
import { Bar, ToolShell, type ToolProps } from './shared';

const KEY = 'current';
const DAY_MS = 24 * 60 * 60 * 1000;

export default function TournamentPrep({ events, onExit, onPlay }: ToolProps) {
  const stored = useUserData<unknown>('prep');
  const plan = useMemo(() => asPrepPlan(stored[KEY]), [stored]);
  const [editing, setEditing] = useState(false);
  const [now] = useState(() => Date.now());

  if (!plan || editing) {
    return (
      <ToolShell title="Tournament Prep" onExit={onExit}>
        {!plan ? (
          <p className="lt-empty">
            <strong>Got a tournament coming up?</strong> Pick its date and level. Each day until
            then you get a set of tossups at that level, weighted toward the categories you miss
            most.
          </p>
        ) : null}
        <PrepEditor
          initial={plan}
          now={now}
          onSave={(p) => {
            setItem('prep', KEY, p);
            setEditing(false);
          }}
          onCancel={plan ? () => setEditing(false) : undefined}
        />
      </ToolShell>
    );
  }

  return (
    <ToolShell title="Tournament Prep" onExit={onExit}>
      <PrepSummary plan={plan} events={events} now={now} onPlay={onPlay} />
      <div className="lt-row">
        <Button small variant="ghost" onClick={() => setEditing(true)}>
          Change tournament
        </Button>
        <Button small variant="ghost" onClick={() => removeItem('prep', KEY)}>
          Clear
        </Button>
      </div>
    </ToolShell>
  );
}

function PrepSummary({
  plan,
  events,
  now,
  onPlay,
}: {
  plan: PrepPlan;
  events: ToolProps['events'];
  now: number;
  onPlay: ToolProps['onPlay'];
}) {
  const today = useMemo(() => prepToday(plan, events, now), [plan, events, now]);
  const level = prepLevel(plan.level);
  const max = Math.max(1, ...today.set.map((s) => s.count));

  if (today.daysLeft < 0) {
    return (
      <p className="lt-empty">
        <strong>That tournament has passed.</strong> Change the date to plan for the next one.
      </p>
    );
  }

  return (
    <>
      <PillRow>
        <StatPill
          label={today.daysLeft === 0 ? 'today' : 'days to go'}
          value={today.daysLeft === 0 ? 'game day' : String(today.daysLeft)}
          tone="accent"
        />
        <StatPill label="level" value={level.label} />
        <StatPill
          label="today"
          value={`${Math.min(today.doneToday, plan.perDay)}/${plan.perDay}`}
          tone={today.remainingToday === 0 ? 'good' : 'neutral'}
        />
      </PillRow>
      <Sheet title="Today's set">
        <ul className="lt-bars">
          {today.set.map((s) => (
            <Bar key={s.category} name={s.category} value={s.count} share={s.count / max} />
          ))}
        </ul>
        {today.remainingToday > 0 ? (
          <Button
            variant="primary"
            block
            onClick={() =>
              onPlay({
                title: 'Tournament prep',
                mix: today.mix,
                difficulties: level.difficulties,
                count: today.remainingToday,
              })
            }
          >
            Start today's set ({today.remainingToday} tossups)
          </Button>
        ) : (
          <p className="tiny muted">Today's set is done. Come back tomorrow for the next one.</p>
        )}
        <p className="tiny muted">
          Weighted toward the categories you miss most, on a standard packet's balance. Counts
          update as you play.
        </p>
      </Sheet>
    </>
  );
}

function PrepEditor({
  initial,
  now,
  onSave,
  onCancel,
}: {
  initial: PrepPlan | null;
  now: number;
  onSave(p: PrepPlan): void;
  onCancel?(): void;
}) {
  const [date, setDate] = useState(initial?.date ?? dayKey(now + 14 * DAY_MS));
  const [level, setLevel] = useState(initial?.level ?? 'hs');
  const [perDay, setPerDay] = useState<number>(initial?.perDay ?? 20);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= dayKey(now);

  return (
    <Sheet title="Your tournament">
      <Field label="Date" htmlFor="prep-date">
        <input
          id="prep-date"
          type="date"
          className="field__input lt-date"
          value={date}
          min={dayKey(now)}
          onChange={(e) => setDate(e.target.value)}
        />
      </Field>
      <p className="tiny muted" style={{ margin: 0 }}>
        Level
      </p>
      <ChipRow>
        {PREP_LEVELS.map((l) => (
          <Chip key={l.id} label={l.label} pressed={level === l.id} onToggle={() => setLevel(l.id)} />
        ))}
      </ChipRow>
      <p className="tiny muted" style={{ margin: 0 }}>
        Tossups per day
      </p>
      <ChipRow>
        {PREP_PER_DAY.map((n) => (
          <Chip key={n} label={String(n)} pressed={perDay === n} onToggle={() => setPerDay(n)} />
        ))}
      </ChipRow>
      <div className="lt-row">
        <Button variant="primary" disabled={!valid} onClick={() => onSave({ date, level, perDay })}>
          Save plan
        </Button>
        {onCancel ? (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
      {!valid ? <p className="tiny muted">Pick today or a later date.</p> : null}
    </Sheet>
  );
}
