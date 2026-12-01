import type { ReactNode } from 'react';
import { Button } from '../ui';

/** The practice-mode topbar: title, optional readouts, Done. */
export default function PracticeTop({
  title,
  onExit,
  children,
}: {
  title: string;
  onExit(): void;
  children?: ReactNode;
}) {
  return (
    <header className="topbar">
      <h1 className="topbar__title">{title}</h1>
      <div className="topbar__right">
        {children}
        <Button variant="ghost" small onClick={onExit}>
          Done
        </Button>
      </div>
    </header>
  );
}

/** True when a key event belongs to a text field rather than to the screen. */
export function isTyping(ev: KeyboardEvent): boolean {
  const target = ev.target as HTMLElement | null;
  return (
    target?.tagName === 'INPUT' ||
    target?.tagName === 'TEXTAREA' ||
    target?.tagName === 'SELECT' ||
    target?.isContentEditable === true
  );
}
