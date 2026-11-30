/**
 * Modal surface for chat: the leaving-site confirm, the ⋯ menu, report and
 * block confirms (variant 'center'), and the bubble's mini-drawer (variant
 * 'drawer'). Same scrim + Sheet composition as App's shortcuts card, plus
 * what a modal needs: role=dialog, focus moves in on open and back to the
 * opener on close, Escape and a scrim tap dismiss, Tab stays inside.
 */

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Sheet } from '../ui';

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function ChatDialog({
  title,
  aside,
  onClose,
  variant = 'center',
  children,
  className,
}: {
  title: ReactNode;
  aside?: ReactNode;
  onClose(): void;
  variant?: 'center' | 'drawer';
  children: ReactNode;
  className?: string;
}) {
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const box = boxRef.current;
    const first = box?.querySelector<HTMLElement>('[data-autofocus]') ?? box?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? box)?.focus();
    return () => {
      if (opener && document.contains(opener)) opener.focus();
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      // Keep App's global Escape (close profile, leave practice) out of it.
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = [...(boxRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const dialog = (
    <div
      className={`chat-dialog chat-dialog--${variant}`}
      role="presentation"
      onClick={onClose}
      onKeyDown={onKeyDown}
    >
      <div
        ref={boxRef}
        className={['chat-dialog__box', className ?? ''].filter(Boolean).join(' ')}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <Sheet title={title} aside={aside}>
          {children}
        </Sheet>
      </div>
    </div>
  );
  // Portaled to the app root: a fixed scrim inside an animating page (or
  // inside the drawer) would be positioned against that ancestor instead of
  // the viewport. `.app` keeps the theme tokens in scope.
  const host = typeof document !== 'undefined' ? (document.querySelector('.app') ?? document.body) : null;
  return host ? createPortal(dialog, host) : dialog;
}
