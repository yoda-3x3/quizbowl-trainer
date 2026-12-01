/** Shared frame and types for the Learn tool screens. */

import type { ReactNode } from 'react';
import { Button } from '../../ui';
import type { AttemptEvent, Tossup } from '../../types';
import type { PracticeSetSpec } from '../components/PracticeSet';

export interface ToolProps {
  events: AttemptEvent[];
  onExit(): void;
  onPlay(spec: PracticeSetSpec): void;
}

export function ToolShell({
  title,
  onExit,
  children,
}: {
  title: string;
  onExit(): void;
  children: ReactNode;
}) {
  return (
    <>
      <header className="topbar">
        <h1 className="topbar__title">{title}</h1>
        <div className="topbar__right">
          <Button variant="ghost" small onClick={onExit}>
            Done
          </Button>
        </div>
      </header>
      <div className="app__body">
        <div className="lt-stack">{children}</div>
      </div>
    </>
  );
}

/** A playable tossup rebuilt from an event's snapshot. */
export function tossupFromSnapshot(e: {
  questionId: string;
  category: Tossup['category'];
  subcategory: string;
  difficulty: number;
  questionSanitized: string;
  answerSanitized: string;
  setName: string;
}): Tossup {
  return {
    id: e.questionId,
    question: e.questionSanitized,
    questionSanitized: e.questionSanitized,
    answer: e.answerSanitized,
    answerSanitized: e.answerSanitized,
    category: e.category,
    subcategory: e.subcategory,
    difficulty: e.difficulty,
    setName: e.setName,
    setYear: 0,
    packetNumber: 0,
    questionNumber: 0,
    source: 'bundled',
  };
}

export function Bar({
  name,
  value,
  share,
  tone,
}: {
  name: ReactNode;
  value: ReactNode;
  share: number;
  tone?: 'good' | 'bad';
}) {
  const width = `${Math.round(Math.max(0, Math.min(1, share)) * 100)}%`;
  return (
    <li className="lt-bar">
      <span className="lt-bar__name">{name}</span>
      <span className="lt-bar__value">{value}</span>
      <span className="lt-bar__track" aria-hidden="true">
        <span
          className={`lt-bar__fill${tone ? ` lt-bar__fill--${tone}` : ''}`}
          style={{ width, display: 'block' }}
        />
      </span>
    </li>
  );
}
