/**
 * Reorder and hide the cards of one surface. Three ways to move a card:
 * drag its handle, focus the handle and press Up / Down, or use the arrow
 * buttons. The eye button hides or shows it.
 */

import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Button } from '../ui';
import {
  moveCard,
  moveIndex,
  resetLayout,
  resolveOrder,
  setLayout,
  toggleHidden,
  useLayout,
  type CardDef,
  type Surface,
} from './layout';
import '../play.css';

export default function LayoutEditor({ surface, cards }: { surface: Surface; cards: readonly CardDef[] }) {
  const saved = useLayout(surface);
  const defaults = cards.map((c) => c.id);
  const order = resolveOrder(defaults, saved);
  const hidden = saved?.hidden ?? [];
  const label = (id: string) => cards.find((c) => c.id === id)?.label ?? id;
  const listRef = useRef<HTMLOListElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');

  const save = (nextOrder: string[], nextHidden = hidden) =>
    setLayout(surface, { order: nextOrder, hidden: nextHidden.filter((h) => nextOrder.includes(h)) });

  const move = (id: string, delta: number) => {
    const next = moveCard(order, id, delta);
    save(next);
    setAnnounce(`${label(id)} moved to position ${next.indexOf(id) + 1} of ${next.length}`);
  };

  const onHandleKey = (id: string) => (ev: KeyboardEvent<HTMLButtonElement>) => {
    if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
      ev.preventDefault();
      move(id, ev.key === 'ArrowUp' ? -1 : 1);
      // Keep focus on the handle as the row moves.
      const target = ev.currentTarget;
      requestAnimationFrame(() => target.focus());
    }
  };

  const onPointerDown = (id: string) => (ev: PointerEvent<HTMLButtonElement>) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    ev.currentTarget.setPointerCapture(ev.pointerId);
    setDragging(id);
  };

  const onPointerMove = (id: string) => (ev: PointerEvent<HTMLButtonElement>) => {
    if (dragging !== id || !listRef.current) return;
    const rows = [...listRef.current.querySelectorAll<HTMLElement>('[data-card-row]')];
    const from = order.indexOf(id);
    let to = from;
    rows.forEach((row, i) => {
      const r = row.getBoundingClientRect();
      const mid = r.top + r.height / 2;
      if (i < from && ev.clientY < mid) to = Math.min(to, i);
      if (i > from && ev.clientY > mid) to = Math.max(to, i);
    });
    if (to !== from) save(moveIndex(order, from, to));
  };

  const endDrag = () => {
    if (dragging) setAnnounce(`${label(dragging)} dropped at position ${order.indexOf(dragging) + 1}`);
    setDragging(null);
  };

  return (
    <div className="layout-editor">
      <ol className="layout-editor__list" ref={listRef}>
        {order.map((id, i) => {
          const isHidden = hidden.includes(id);
          return (
            <li
              key={id}
              data-card-row=""
              className={[
                'layout-editor__row',
                isHidden ? 'layout-editor__row--hidden' : '',
                dragging === id ? 'layout-editor__row--drag' : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              <button
                type="button"
                className="layout-editor__handle"
                aria-label={`Move ${label(id)}. Drag, or use the up and down arrow keys.`}
                onKeyDown={onHandleKey(id)}
                onPointerDown={onPointerDown(id)}
                onPointerMove={onPointerMove(id)}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              >
                ⠿
              </button>
              <span className="layout-editor__label">{label(id)}</span>
              <button
                type="button"
                className="layout-editor__icon"
                aria-label={`Move ${label(id)} up`}
                disabled={i === 0}
                onClick={() => move(id, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                className="layout-editor__icon"
                aria-label={`Move ${label(id)} down`}
                disabled={i === order.length - 1}
                onClick={() => move(id, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                className="layout-editor__icon layout-editor__eye"
                aria-pressed={!isHidden}
                aria-label={isHidden ? `Show ${label(id)}` : `Hide ${label(id)}`}
                title={isHidden ? 'Hidden. Tap to show' : 'Shown. Tap to hide'}
                onClick={() => save(order, toggleHidden(hidden, id))}
              >
                {isHidden ? '○' : '◉'}
              </button>
            </li>
          );
        })}
      </ol>
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
      <Button small variant="ghost" onClick={() => resetLayout(surface, defaults)}>
        Reset to default
      </Button>
    </div>
  );
}
