/**
 * Shared DM pieces: the thread list rows and a thread (messages + composer).
 * Group chats live in Group.tsx.
 * Used by the Chat tab's Messages segment and by the bubble's mini-drawer.
 */

import { useEffect, useState } from 'react';
import type { DmThreadView } from '../../workers/room/chatTypes';
import { Button } from '../ui';
import { useChat } from './ChatProvider';
import Composer from './Composer';
import MessageList from './MessageList';
import { gateText, relativeTime } from './format';

export function Avatar({ name }: { name: string }) {
  return (
    <span className="chat-avatar" aria-hidden="true">
      {(name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

export function ThreadList({
  threads,
  meId,
  onOpen,
  limit,
}: {
  threads: DmThreadView[];
  meId: number | null;
  onOpen(t: DmThreadView): void;
  limit?: number;
}) {
  const rows = limit ? threads.slice(0, limit) : threads;
  return (
    <ul className="chat-threads">
      {rows.map((t) => (
        <li key={t.peerId}>
          <DmThreadRow thread={t} meId={meId} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  );
}

/** One DM row (also used by the merged DMs + groups list). */
export function DmThreadRow({
  thread: t,
  meId,
  onOpen,
}: {
  thread: DmThreadView;
  meId: number | null;
  onOpen(t: DmThreadView): void;
}) {
  const last = t.lastMessage;
  const preview = last ? `${last.userId === meId ? 'You: ' : ''}${last.body}` : '';
  return (
    <button
      type="button"
      className="chat-thread"
      onClick={() => onOpen(t)}
      aria-label={`Conversation with ${t.peerUsername}${t.unread > 0 ? `, ${t.unread} unread` : ''}`}
    >
      <Avatar name={t.peerUsername} />
      <span className="chat-thread__main">
        <span className="chat-thread__top">
          <span className="chat-thread__name">{t.peerUsername}</span>
          {t.status === 'request' ? <span className="chat-thread__label">Request sent</span> : null}
          {last ? <span className="chat-thread__time">{relativeTime(last.createdAt, Date.now())}</span> : null}
        </span>
        <span className="chat-thread__preview">{preview}</span>
      </span>
      {t.unread > 0 ? <span className="chat-dot" aria-hidden="true" /> : null}
    </button>
  );
}

/**
 * One conversation. `peerId` null = a brand-new conversation addressed by
 * username: the first send creates the thread and `onResolved` hands back
 * the peer id.
 */
export function ThreadView({
  peerId,
  username,
  onBack,
  onResolved,
  compact = false,
}: {
  peerId: number | null;
  username: string;
  onBack(): void;
  onResolved?(peerId: number): void;
  compact?: boolean;
}) {
  const chat = useChat();
  const [loaded, setLoaded] = useState(peerId === null);

  useEffect(() => {
    if (!chat || peerId === null) return;
    chat.setActivePeer(peerId);
    let live = true;
    void chat.loadThread(peerId).then(() => {
      if (!live) return;
      setLoaded(true);
      chat.markRead(peerId);
    });
    return () => {
      live = false;
      chat.setActivePeer(null);
    };
    // Only the peer matters; the context functions are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peerId]);

  if (!chat) return null;
  const { state } = chat;
  const messages = peerId !== null ? state.dms[peerId] ?? [] : [];
  const thread = peerId !== null ? state.threads?.find((t) => t.peerId === peerId) : undefined;
  const gate = gateText(state.me?.canPost.dm, Date.now());

  return (
    <div className="chat-thread-view">
      <div className="chat-thread-view__head">
        <Button variant="ghost" small onClick={onBack} aria-label="Back to conversations">
          ← Back
        </Button>
        <Avatar name={username} />
        <span className="chat-thread-view__name">{username}</span>
      </div>
      {thread?.status === 'request' ? (
        <p className="tiny muted">Request sent. They'll see your messages if they accept.</p>
      ) : null}
      <MessageList
        messages={messages}
        meId={chat.meId}
        compact={compact}
        label={`Conversation with ${username}`}
        hasMore={peerId !== null && (state.dmHasMore[peerId] ?? false)}
        onLoadOlder={peerId !== null ? () => chat.loadThread(peerId, true) : undefined}
        emptyText={loaded ? 'No messages yet.' : 'Loading…'}
        showMessageAction={false}
      />
      <Composer
        label={`Message ${username}`}
        placeholder={`Message ${username}`}
        disabledReason={gate}
        onSend={async (body) => {
          const r = await chat.sendDm(peerId !== null ? { peerId } : { username }, body);
          if (r.error === null && peerId === null && r.peerId !== undefined) onResolved?.(r.peerId);
          return r.error;
        }}
      />
    </div>
  );
}
