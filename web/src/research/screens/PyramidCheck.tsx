import { useState } from 'react';
import { Button, Sheet } from '../../ui';
import { cluesForCheck, pyramidCheck, type PyramidReport, type PyramidRow } from '../analysis';
import { searchTossups, sequential } from '../qbsearch';
import { Empty, LookupView, PositionDot, ResearchScreen, useLookup } from '../components';

/** At most this many clues are looked up (one request each). */
export const MAX_CLUES = 10;
const PER_CLUE = 15;

export async function lookupPyramid(
  pasted: string,
  signal: AbortSignal,
  progress: (text: string) => void = () => {},
): Promise<PyramidReport> {
  const clues = cluesForCheck(pasted).slice(0, MAX_CLUES);
  const inputs = await sequential(
    clues,
    async (c, i) => {
      progress(`Looking up clue ${i + 1} of ${clues.length}`);
      if (c.giveaway || c.phrase === '') return { ...c, hits: [], total: 0 };
      const r = await searchTossups(
        { q: c.phrase, searchType: 'question', exactPhrase: true, max: PER_CLUE },
        { signal },
      );
      return { ...c, hits: r.tossups, total: r.count };
    },
    signal,
  );
  return pyramidCheck(inputs);
}

export default function PyramidCheckScreen({ onExit }: { onExit(): void }) {
  const [text, setText] = useState('');
  const lookup = useLookup(lookupPyramid);
  const clueCount = cluesForCheck(text).length;
  return (
    <ResearchScreen title="Pyramid Check" onExit={onExit}>
      <Sheet title="Your tossup">
        <textarea
          className="research-textarea"
          aria-label="Paste a tossup"
          placeholder="Paste a full tossup, one clue per sentence, ending with the For 10 points giveaway."
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="row row--split">
          <span className="tiny muted">
            {clueCount === 0
              ? 'Each sentence is one clue.'
              : `${clueCount} clue${clueCount === 1 ? '' : 's'}${clueCount > MAX_CLUES ? `; the first ${MAX_CLUES} are checked` : ''}`}
          </span>
          <Button
            variant="primary"
            disabled={clueCount === 0 || lookup.state.status === 'loading'}
            onClick={() => lookup.run(text)}
          >
            Check order
          </Button>
        </div>
      </Sheet>
      <LookupView
        state={lookup.state}
        loadingLabel="Checking your clues"
        onRetry={() => lookup.run(text)}
        idle={
          <Empty title="How it works">
            A distinctive phrase from each clue is searched in QB Reader to see where that clue usually
            sits in other tossups. A pyramidal tossup runs from clues usually seen early to clues usually
            seen late; any clue that is usually seen later than one after it is flagged.
          </Empty>
        }
        done={(r) => <PyramidView report={r} />}
      />
    </ResearchScreen>
  );
}

function pctText(n: number): string {
  return `${Math.round(n * 100)}%`;
}

export function rowNote(row: PyramidRow): { text: string; flag: boolean } {
  if (row.giveaway) return { text: 'Giveaway: late by design, not looked up.', flag: false };
  if (row.median === null) {
    return { text: 'Not found elsewhere: new or hard material. Fine early, risky late.', flag: false };
  }
  if (row.outOfOrder) {
    return {
      text: `Usually seen around ${pctText(row.median)} of the way through, later than clue ${row.outOfOrder.laterIndex + 1} (${pctText(row.outOfOrder.laterMedian)}). It may be too easy this early.`,
      flag: true,
    };
  }
  return { text: `Usually seen around ${pctText(row.median)} of the way through.`, flag: false };
}

export function PyramidView({ report }: { report: PyramidReport }) {
  if (report.rows.length === 0) {
    return <Empty title="No clues found">Paste at least one full sentence.</Empty>;
  }
  return (
    <>
      <Sheet title="Result">
        <p className={`tiny ${report.flagged > 0 ? 'research-flag' : 'research-ok'}`} style={{ margin: 0 }}>
          {report.flagged === 0
            ? 'No clue is out of order.'
            : `${report.flagged} clue${report.flagged === 1 ? '' : 's'} may be out of order.`}
          {report.unseen > 0 ? ` ${report.unseen} not found elsewhere.` : ''}
        </p>
        <p className="tiny muted" style={{ margin: 0 }}>
          Dot: where the clue usually sits in other tossups, early on the left.
        </p>
      </Sheet>
      <Sheet>
        <ol className="research-list">
          {report.rows.map((row) => {
            const note = rowNote(row);
            return (
              <li key={row.index} className="research-item">
                <div className="research-item__head">
                  <span className="research-item__title">Clue {row.index + 1}</span>
                  <span className={`research-item__aside${note.flag ? ' research-flag' : ''}`}>
                    {row.giveaway
                      ? 'giveaway'
                      : row.band
                        ? `${row.band} · ${row.positions.length} found`
                        : 'not found'}
                  </span>
                </div>
                <p className="research-example">{row.text}</p>
                {row.median !== null ? <PositionDot position={row.median} /> : null}
                {!row.giveaway && row.phrase ? (
                  <p className="tiny muted" style={{ margin: 0 }}>
                    searched “{row.phrase}”
                  </p>
                ) : null}
                <p className={`tiny${note.flag ? ' research-flag' : ' muted'}`} style={{ margin: 0 }}>
                  {note.text}
                </p>
              </li>
            );
          })}
        </ol>
      </Sheet>
    </>
  );
}
