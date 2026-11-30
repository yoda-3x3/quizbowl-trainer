/**
 * Chat message list, oldest -> newest.
 *
 * Sticks to the bottom as messages arrive unless the reader has scrolled up,
 * in which case a "New messages ↓" pill appears instead of yanking them
 * down. "Load older" at the top keeps the reader's place when a page of
 * history is prepended. Bodies render as text only (see MessageText).
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChatMessageView } from '../../workers/room/chatTypes';
import { openProfile } from '../profile';
import { useChat } from './ChatProvider';
import MessageText from './MessageText';
import PeerMenu from './PeerMenu';
import { relativeTime } from './format';
import { visibleMessages } from './state';

const NEAR_BOTTOM_PX = 48;

export default function MessageList({
  messages,
  meId,
  hasMore = false,
  onLoadOlder,
  emptyText = 'No messages yet. Say hello.',
  label,
  compact = false,
  showMessageAction = true,
}: {
  messages: ChatMessageView[];
  meId: number | null;
  hasMore?: boolean;
  onLoadOlder?(): Promise<void> | void;
  emptyText?: string;
  /** Accessible name for the log, e.g. "Lobby chat". */
  label: string;
  /** Shorter list (room panel, drawer). */
  compact?: boolean;
  /** Hide "Message" in the ⋯ menu when already in that DM. */
  showMessageAction?: boolean;
}) {
  const chat = useChat();
  const blocked = chat?.blockedIds;
  const shown = blocked ? visibleMessages(messages, blocked) : messages;
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [pill, setPill] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [menu, setMenu] = useState<ChatMessageView | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const prevFirst = useRef<number | null>(null);
  const prevLast = useRef<number | null>(null);
  const prevHeight = useRef(0);

  // Relative times tick over once a minute.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const firstId = shown[0]?.id ?? null;
  const last = shown[shown.length - 1];
  const lastId = last?.id ?? null;

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const prependedOlder =
      prevFirst.current !== null && firstId !== null && firstId < prevFirst.current && lastId === prevLast.current;
    if (prependedOlder) {
      // Keep the same message under the reader's eye.
      el.scrollTop += el.scrollHeight - prevHeight.current;
    } else if (lastId !== prevLast.current) {
      const mine = last !== undefined && meId !== null && last.userId === meId;
      if (atBottom.current || mine || prevLast.current === null) {
        el.scrollTop = el.scrollHeight;
        setPill(false);
      } else {
        setPill(true);
      }
    }
    prevFirst.current = firstId;
    prevLast.current = lastId;
    prevHeight.current = el.scrollHeight;
  }, [firstId, lastId, last, meId]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    if (atBottom.current) setPill(false);
  };

  const toBottom = () => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setPill(false);
  };

  const loadOlder = async () => {
    if (!onLoadOlder || loadingOlder) return;
    setLoadingOlder(true);
    try {
      await onLoadOlder();
    } finally {
      setLoadingOlder(false);
    }
  };

  return (
    <div className={['chat-list', compact ? 'chat-list--compact' : ''].filter(Boolean).join(' ')}>
      <div className="chat-list__scroll" ref={scrollRef} onScroll={onScroll}>
        {hasMore && onLoadOlder ? (
          <div className="chat-list__older">
            <button type="button" className="chat-textbtn" onClick={() => void loadOlder()} disabled={loadingOlder}>
              {loadingOlder ? 'Loading…' : 'Load older'}
            </button>
          </div>
        ) : null}
        {shown.length === 0 ? <p className="tiny muted chat-list__empty">{emptyText}</p> : null}
        <ol className="chat-list__items" role="log" aria-live="polite" aria-label={label}>
          {shown.map((m) => {
            const mine = meId !== null && m.userId === meId;
            return (
              <li key={m.id} className={['chat-msg', mine ? 'chat-msg--mine' : ''].filter(Boolean).join(' ')}>
                <div className="chat-msg__head">
                  <button
                    type="button"
                    className="chat-msg__name"
                    onClick={() => openProfile(m.userId)}
                    aria-label={`${m.username}'s profile`}
                  >
                    {mine ? 'You' : m.username}
                  </button>
                  <time className="chat-msg__time" dateTime={new Date(m.createdAt).toISOString()}>
                    {relativeTime(m.createdAt, now)}
                  </time>
                  {!mine && chat?.signedIn ? (
                    <button
                      type="button"
                      className="chat-msg__more"
                      aria-label={`More options for ${m.username}'s message`}
                      onClick={() => setMenu(m)}
                    >
                      ⋯
                    </button>
                  ) : null}
                </div>
                <p className="chat-msg__body">
                  <MessageText body={m.body} />
                </p>
              </li>
            );
          })}
        </ol>
      </div>
      {pill ? (
        <button type="button" className="chat-list__pill" onClick={toBottom}>
          New messages ↓
        </button>
      ) : null}
      {menu ? (
        <PeerMenu
          peer={{ userId: menu.userId, username: menu.username }}
          messageId={menu.id}
          showMessage={showMessageAction}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}
