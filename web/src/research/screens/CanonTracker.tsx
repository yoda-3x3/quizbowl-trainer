import { useEffect, useMemo, useState } from 'react';
import { all } from '../../engine/log';
import Tossup from '../../screens/Tossup';
import { snapshotSource } from '../../screens/Starred';
import { Button, Chip, ChipRow, PillRow, Sheet, StatPill, filtersFrom, useSettings } from '../../ui';
import { CATEGORIES, DIFFICULTY_LABELS, type AttemptEvent, type Category, type Tossup as TossupQ } from '../../types';
import { canonStatus, canonSummary, drillRegex, pickDrill, type CanonRow, type CanonStatus } from '../analysis';
import { frequencyList, friendlyMessage, searchTossups } from '../qbsearch';
import { Empty, ErrorState, Loading, LookupView, ResearchScreen, useLookup } from '../components';

const LIST_SIZE = 30;
/** Answers per drill; the drill is a single regex search request. */
const DRILL_ANSWERS = 8;

export interface CanonResult {
  category: Category;
  rows: CanonRow[];
}

export async function lookupCanon(
  args: { category: Category; difficulties: number[]; events: readonly AttemptEvent[] },
  signal: AbortSignal,
): Promise<CanonResult> {
  const common = await frequencyList(
    { category: args.category, difficulties: args.difficulties, limit: LIST_SIZE },
    { signal },
  );
  return { category: args.category, rows: canonStatus(common, args.events, args.category) };
}

/** Fetches tossups on the given answers with one regex search, two per answer. */
export async function fetchDrill(
  category: Category,
  answers: readonly string[],
  difficulties: number[],
  signal?: AbortSignal,
): Promise<TossupQ[]> {
  const res = await searchTossups(
    {
      q: drillRegex(answers),
      regex: true,
      searchType: 'answer',
      categories: [category],
      difficulties,
      randomize: true,
      max: 40,
    },
    signal ? { signal } : {},
  );
  return pickDrill(res.tossups, answers, 2);
}

const STATUS_LABEL: Record<CanonStatus, string> = {
  converted: 'Converted',
  missed: 'Missed',
  unheard: 'Never heard',
};

type DrillState =
  | { phase: 'off' }
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'playing'; list: TossupQ[]; round: number }
  | { phase: 'done'; count: number };

export default function CanonTrackerScreen({ onExit }: { onExit(): void }) {
  const [settings] = useSettings();
  const difficulties = useMemo(() => filtersFrom(settings).difficulties, [settings]);
  const [category, setCategory] = useState<Category>('Literature');
  const [events, setEvents] = useState<AttemptEvent[] | null>(null);
  const [filter, setFilter] = useState<CanonStatus | 'all'>('all');
  const [drill, setDrill] = useState<DrillState>({ phase: 'off' });
  const lookup = useLookup(lookupCanon, 0);

  const reloadEvents = () => void all().then(setEvents, () => setEvents([]));
  useEffect(reloadEvents, []);

  useEffect(() => {
    // lookup.run is stable; rerun only when the inputs change.
    if (events) lookup.run({ category, difficulties, events });
  }, [category, difficulties, events]);

  const startDrill = async (rows: readonly CanonRow[]) => {
    const targets = rows.filter((r) => r.status !== 'converted').slice(0, DRILL_ANSWERS);
    if (targets.length === 0) return;
    setDrill({ phase: 'loading' });
    try {
      const list = await fetchDrill(category, targets.map((r) => r.answer), difficulties);
      setDrill(list.length === 0 ? { phase: 'error', message: 'No tossups came back for those answers at your difficulty. Widen it in Settings and try again.' } : { phase: 'playing', list, round: Date.now() });
    } catch (err) {
      setDrill({ phase: 'error', message: friendlyMessage(err) });
    }
  };

  if (drill.phase === 'playing') {
    return (
      <Tossup
        key={drill.round}
        title={`Canon drill · ${drill.list.length}`}
        onExit={() => {
          setDrill({ phase: 'off' });
          reloadEvents();
        }}
        source={snapshotSource(drill.list, () => {
          setDrill({ phase: 'done', count: drill.list.length });
          reloadEvents();
        })}
      />
    );
  }

  const band =
    settings.minDifficulty === settings.maxDifficulty
      ? DIFFICULTY_LABELS[settings.minDifficulty]
      : `${DIFFICULTY_LABELS[settings.minDifficulty]} to ${DIFFICULTY_LABELS[settings.maxDifficulty]}`;

  return (
    <ResearchScreen title="Canon Tracker" onExit={onExit}>
      <Sheet title="Category">
        <ChipRow>
          {CATEGORIES.map((c) => (
            <Chip key={c} label={c} pressed={c === category} onToggle={() => setCategory(c)} />
          ))}
        </ChipRow>
        <p className="tiny muted" style={{ margin: 0 }}>
          The {LIST_SIZE} most-asked answers at your difficulty ({band}), checked against the
          tossups you have played on this device.
        </p>
      </Sheet>

      {drill.phase === 'loading' ? <Loading label="Building your drill" /> : null}
      {drill.phase === 'error' ? <ErrorState message={drill.message} /> : null}
      {drill.phase === 'done' ? (
        <Sheet title="Drill finished">
          <p className="tiny muted" style={{ margin: 0 }}>
            You played {drill.count} tossups. Your list below is updated.
          </p>
        </Sheet>
      ) : null}

      {events === null ? (
        <Loading label="Reading your history" />
      ) : (
        <LookupView
          state={lookup.state}
          loadingLabel={`Loading the ${category} canon`}
          onRetry={() => lookup.run({ category, difficulties, events })}
          done={(r) => (
            <CanonView
              result={r}
              filter={filter}
              onFilter={setFilter}
              drillBusy={drill.phase === 'loading'}
              onDrill={() => void startDrill(r.rows)}
            />
          )}
        />
      )}
    </ResearchScreen>
  );
}

export function CanonView({
  result,
  filter,
  onFilter,
  onDrill,
  drillBusy = false,
}: {
  result: CanonResult;
  filter: CanonStatus | 'all';
  onFilter(f: CanonStatus | 'all'): void;
  onDrill(): void;
  drillBusy?: boolean;
}) {
  if (result.rows.length === 0) {
    return (
      <Empty title="No list for this category">
        QB Reader has no frequency list for {result.category} at this difficulty. Try another category or widen
        your difficulty in Settings.
      </Empty>
    );
  }
  const counts = canonSummary(result.rows);
  const shown = filter === 'all' ? result.rows : result.rows.filter((r) => r.status === filter);
  const toDrill = Math.min(DRILL_ANSWERS, counts.missed + counts.unheard);
  return (
    <Sheet title={`${result.category} canon`} aside={<span className="tiny muted">{result.rows.length} answers</span>}>
      <PillRow>
        <StatPill label="converted" value={String(counts.converted)} tone="good" />
        <StatPill label="missed" value={String(counts.missed)} tone={counts.missed > 0 ? 'bad' : 'neutral'} />
        <StatPill label="never heard" value={String(counts.unheard)} />
      </PillRow>
      <ChipRow>
        <Chip label="All" pressed={filter === 'all'} onToggle={() => onFilter('all')} />
        {(['converted', 'missed', 'unheard'] as const).map((s) => (
          <Chip key={s} label={STATUS_LABEL[s]} pressed={filter === s} onToggle={() => onFilter(s)} />
        ))}
      </ChipRow>
      {toDrill > 0 ? (
        <Button variant="primary" block disabled={drillBusy} onClick={onDrill}>
          Drill {toDrill} you haven't converted
        </Button>
      ) : (
        <p className="tiny research-ok" style={{ margin: 0 }}>
          You have converted every answer on this list.
        </p>
      )}
      {shown.length === 0 ? (
        <p className="tiny muted">Nothing in this group yet.</p>
      ) : (
        <ul className="research-list">
          {shown.map((r) => (
            <li key={r.answer} className="research-item">
              <div className="research-item__head">
                <span className="research-item__title">{r.answer}</span>
                <span
                  className={`research-item__aside${r.status === 'missed' ? ' research-flag' : r.status === 'converted' ? ' research-ok' : ''}`}
                >
                  {STATUS_LABEL[r.status]}
                  {r.heard > 0 ? ` · ${r.correct}/${r.heard}` : ''}
                </span>
              </div>
              <p className="tiny muted" style={{ margin: 0 }}>
                asked {r.frequency} times in QB Reader
              </p>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
