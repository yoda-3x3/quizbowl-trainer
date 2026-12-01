/**
 * Missed Clues: one review card per question that went badly last time, on
 * the exact clue near the buzz (see clues.ts for the rule per kind).
 */

import { useMemo, useState } from 'react';
import { Button, Chip, ChipRow } from '../../ui';
import { MISS_KIND_LABEL, missedClueCards, type ClueCard, type MissKind } from '../clues';
import { ToolShell, tossupFromSnapshot, type ToolProps } from './shared';

type Filter = 'all' | MissKind;

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'neg', label: 'Negs' },
  { id: 'late', label: 'Late buzzes' },
  { id: 'miss', label: 'Missed' },
];

export const DRILL_SIZE = 10;

export default function MissedClues({ events, onExit, onPlay }: ToolProps) {
  const cards = useMemo(() => missedClueCards(events), [events]);
  const [filter, setFilter] = useState<Filter>('all');
  const shown = filter === 'all' ? cards : cards.filter((c) => c.kind === filter);

  const drill = () => {
    const byId = new Map(events.filter((e) => e.questionSnapshot).map((e) => [e.questionId, e]));
    const pinned = shown.slice(0, DRILL_SIZE).flatMap((c) => {
      const e = byId.get(c.questionId);
      const snap = e?.questionSnapshot;
      if (!e || !snap) return [];
      return [
        tossupFromSnapshot({
          questionId: c.questionId,
          category: c.category,
          subcategory: c.subcategory,
          difficulty: e.difficulty,
          questionSanitized: snap.questionSanitized,
          answerSanitized: snap.answerSanitized,
          setName: snap.setName,
        }),
      ];
    });
    onPlay({ title: 'Missed clues', pinned, count: pinned.length });
  };

  return (
    <ToolShell title="Missed Clues" onExit={onExit}>
      {cards.length === 0 ? (
        <p className="lt-empty">
          <strong>No missed clues yet.</strong> Play tossups in Practice. When you neg, buzz late or
          miss a question, the clue you needed shows up here as a card, so you review the exact
          line instead of the whole question.
        </p>
      ) : (
        <>
          <ChipRow>
            {FILTERS.map((f) => (
              <Chip
                key={f.id}
                label={`${f.label} · ${f.id === 'all' ? cards.length : cards.filter((c) => c.kind === f.id).length}`}
                pressed={filter === f.id}
                onToggle={() => setFilter(f.id)}
              />
            ))}
          </ChipRow>
          {shown.length > 0 ? (
            <Button variant="primary" block onClick={drill}>
              Replay {Math.min(DRILL_SIZE, shown.length)} of these
            </Button>
          ) : (
            <p className="lt-empty">Nothing in this filter.</p>
          )}
          {shown.map((c) => (
            <ClueCardView key={c.id} card={c} />
          ))}
        </>
      )}
    </ToolShell>
  );
}

function ClueCardView({ card }: { card: ClueCard }) {
  const [open, setOpen] = useState(false);
  return (
    <article className="lt-card">
      <header className="lt-card__head">
        <span className="lt-row">
          <span className={`lt-chip lt-chip--${card.kind}`}>{MISS_KIND_LABEL[card.kind]}</span>
          <span className="lt-chip">{card.category}</span>
        </span>
        <span>
          clue {card.clueIndex + 1} of {card.clueCount}
        </span>
      </header>
      <p className="lt-clue">{card.clue}</p>
      {open ? (
        <p className="lt-answer" aria-live="polite">
          {card.answer}
          {card.kind === 'neg' && card.givenAnswer ? (
            <span className="lt-meta"> · you said “{card.givenAnswer}”</span>
          ) : null}
        </p>
      ) : null}
      <div className="lt-row lt-row--split">
        <span className="lt-meta">{card.setName}</span>
        <Button variant="ghost" small aria-pressed={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide answer' : 'Show answer'}
        </Button>
      </div>
    </article>
  );
}
