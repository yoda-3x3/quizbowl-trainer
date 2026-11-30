/**
 * Chat composer: a textarea that grows from one to four lines, Enter sends
 * and Shift+Enter breaks the line, a counter past 400 characters (hard cap
 * 500), and the reason text whenever sending is closed. Server refusals
 * show inline underneath.
 */

import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { MAX_CHAT_LEN } from '../../workers/room/chatFilter';
import { Button } from '../ui';

const COUNTER_FROM = 400;
const MAX_LINES = 4;

export default function Composer({
  onSend,
  disabledReason = null,
  error = null,
  onDraftChange,
  placeholder = 'Message',
  label = 'Message',
}: {
  /**
   * Resolve to null when sent (the draft clears), or to the text to show.
   * Returning false keeps the draft without showing anything new.
   */
  onSend(body: string): Promise<string | null | false> | string | null | false;
  /** When set, the composer is closed and this says why. */
  disabledReason?: string | null;
  /** An outside refusal (e.g. the room socket's chatRejected). */
  error?: string | null;
  onDraftChange?(): void;
  placeholder?: string;
  label?: string;
}) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  // Grow with the content, up to four lines, then scroll inside.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    const cs = window.getComputedStyle(el);
    const line = parseFloat(cs.lineHeight) || 20;
    const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const border = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
    const max = line * MAX_LINES + pad + border;
    el.style.height = `${Math.min(el.scrollHeight + border, max)}px`;
    el.style.overflowY = el.scrollHeight + border > max ? 'auto' : 'hidden';
  }, [draft]);

  const closed = disabledReason !== null;
  const canSend = !closed && !sending && draft.trim() !== '';

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    setLocalError(null);
    try {
      const result = await onSend(draft);
      if (result === null) setDraft('');
      else if (typeof result === 'string') setLocalError(result);
    } finally {
      setSending(false);
      ref.current?.focus();
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  const shownError = localError ?? error;

  return (
    <div className="chat-composer">
      <div className="chat-composer__row">
        <textarea
          ref={ref}
          className="field__input chat-composer__input"
          rows={1}
          value={draft}
          maxLength={MAX_CHAT_LEN}
          placeholder={closed ? '' : placeholder}
          aria-label={label}
          disabled={closed}
          onChange={(e) => {
            setDraft(e.target.value);
            if (localError) setLocalError(null);
            onDraftChange?.();
          }}
          onKeyDown={onKeyDown}
        />
        <Button variant="primary" disabled={!canSend} onClick={() => void send()} aria-label="Send message">
          Send
        </Button>
      </div>
      {draft.length > COUNTER_FROM ? (
        <span className="chat-composer__count nums" aria-live="polite">
          {draft.length}/{MAX_CHAT_LEN}
        </span>
      ) : null}
      {closed ? <p className="chat-composer__note">{disabledReason}</p> : null}
      {!closed && shownError ? (
        <p className="chat-composer__error" role="alert">
          {shownError}
        </p>
      ) : null}
    </div>
  );
}
