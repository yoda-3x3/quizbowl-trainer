/**
 * The Learn tab's tools section: one card per tool, each opening its own
 * screen. Counts on the cards are cheap derivations of what the tool shows.
 */

import { useMemo } from 'react';
import type { AttemptEvent } from '../../types';
import { useUserData } from '../../userData';
import { missedClueCards } from '../clues';
import { folderList } from '../notes';
import { asPrepPlan, asWeeklyPlan, daysUntil, weekProgress } from '../plans';
import AnswerNotes from './AnswerNotes';
import Flashcards from './Flashcards';
import Folders from './Folders';
import MissedClues from './MissedClues';
import TournamentPrep from './TournamentPrep';
import WeeklyPlan from './WeeklyPlan';
import type { ToolProps } from './shared';
import './tools.css';

export type ToolId = 'missed' | 'flashcards' | 'notes' | 'folders' | 'plan' | 'prep';

export const TOOLS: ReadonlyArray<{ id: ToolId; title: string; body: string }> = [
  { id: 'missed', title: 'Missed Clues', body: 'The exact clue you negged, buzzed late on or missed.' },
  { id: 'flashcards', title: 'Flashcards', body: 'Clue on the front, answer on the back, spaced out.' },
  { id: 'notes', title: 'Answer Notes', body: 'Your notes, shown when that answer comes up.' },
  { id: 'folders', title: 'Question Folders', body: 'Saved questions by theme. Play a folder as a set.' },
  { id: 'plan', title: 'Weekly Plan', body: 'Tossup goals per category, and what is left.' },
  { id: 'prep', title: 'Tournament Prep', body: 'A daily set until the big day, aimed at weak spots.' },
];

export function ToolCards({ events, onOpen }: { events: AttemptEvent[]; onOpen(id: ToolId): void }) {
  const notes = useUserData<unknown>('notes');
  const folders = useUserData<unknown>('folders');
  const plan = useUserData<unknown>('plan');
  const prep = useUserData<unknown>('prep');

  const counts = useMemo(() => {
    const now = Date.now();
    const rows = weekProgress(asWeeklyPlan(plan.current), events, now);
    const goal = rows.reduce((s, r) => s + r.goal, 0);
    const done = rows.reduce((s, r) => s + Math.min(r.done, r.goal), 0);
    const p = asPrepPlan(prep.current);
    const days = p ? daysUntil(p.date, now) : null;
    return {
      missed: String(missedClueCards(events).length),
      flashcards: '',
      notes: String(Object.keys(notes).length),
      folders: String(folderList(folders).length),
      plan: goal > 0 ? `${done}/${goal}` : '',
      prep: days === null || days < 0 ? '' : days === 0 ? 'today' : `${days}d`,
    } satisfies Record<ToolId, string>;
  }, [events, notes, folders, plan, prep]);

  return (
    <div className="lt-grid">
      {TOOLS.map((t) => (
        <button key={t.id} type="button" className="mode-card" onClick={() => onOpen(t.id)}>
          <span className="mode-card__title">
            <span>{t.title}</span>
            {counts[t.id] ? <span className="lt-count">{counts[t.id]}</span> : null}
          </span>
          <span className="mode-card__body">{t.body}</span>
        </button>
      ))}
    </div>
  );
}

export function ToolScreen({ tool, ...props }: ToolProps & { tool: ToolId }) {
  switch (tool) {
    case 'missed':
      return <MissedClues {...props} />;
    case 'flashcards':
      return <Flashcards {...props} />;
    case 'notes':
      return <AnswerNotes {...props} />;
    case 'folders':
      return <Folders {...props} />;
    case 'plan':
      return <WeeklyPlan {...props} />;
    case 'prep':
      return <TournamentPrep {...props} />;
  }
}
