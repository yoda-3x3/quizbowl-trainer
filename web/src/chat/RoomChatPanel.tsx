/**
 * Collapsible room chat card for a live room (Rooms, H2H / Quick Play
 * match). Messages travel over the room's own socket (useRoom), not the
 * hub. Sending closes while the room reports `chat.locked`; a casual room's
 * host can turn that lock off. Guests read along but cannot send.
 */

import { useEffect, useId, useRef, useState } from 'react';
import { useAuth } from '../auth';
import type { RoomView } from '../room/useRoom';
import { Sheet } from '../ui';
import { useChat } from './ChatProvider';
import Composer from './Composer';
import MessageList from './MessageList';
import { LOCKED_TEXT, SIGNED_OUT_TEXT, gateText, rejectionText } from './format';
import { visibleMessages } from './state';
import './Chat.css';

export default function RoomChatPanel({ room }: { room: RoomView }) {
  const auth = useAuth();
  const chat = useChat();
  const [open, setOpen] = useState(true);
  const bodyId = useId();
  const snap = room.snapshot;
  const chatState = snap?.chat;
  const meId = auth.user?.id ?? null;
  const blocked = chat?.blockedIds;
  const messages = blocked ? visibleMessages(room.chatMessages, blocked) : room.chatMessages;

  // Unread while collapsed: anything newer than what was showing at collapse.
  const seenId = useRef(0);
  const newestId = messages[messages.length - 1]?.id ?? 0;
  useEffect(() => {
    if (open) seenId.current = newestId;
  }, [open, newestId]);
  const unread = open
    ? 0
    : messages.filter((m) => m.id > seenId.current && m.userId !== meId).length;

  const isHost =
    !!chatState && !snap?.match && chatState.hostPlayerId !== null && chatState.hostPlayerId === room.playerId;

  const now = Date.now();
  const disabledReason = !auth.user
    ? SIGNED_OUT_TEXT
    : chatState?.locked
      ? LOCKED_TEXT
      : gateText(chat?.state.me?.canPost.room, now);

  const rejection = room.chatRejection ? rejectionText(room.chatRejection, now) : null;

  return (
    <Sheet
      className="room-chat"
      title={
        <button
          type="button"
          className="room-chat__toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((v) => !v)}
        >
          Chat
          {unread > 0 ? (
            <span className="chat-count" aria-label={`${unread} unread`}>
              {unread}
            </span>
          ) : null}
          <span className="room-chat__chev" aria-hidden="true">
            {open ? '▾' : '▸'}
          </span>
        </button>
      }
    >
      {open ? (
        <div id={bodyId} className="room-chat__body">
          {isHost ? (
            <label className="room-chat__lock tiny">
              <input
                type="checkbox"
                checked={chatState?.lockDuringQuestions ?? true}
                onChange={(e) => room.setChatLock(e.target.checked)}
              />
              Lock chat during questions
            </label>
          ) : null}
          <MessageList
            messages={messages}
            meId={meId}
            compact
            label="Room chat"
            emptyText="No messages in this room yet."
          />
          <Composer
            label="Message the room"
            placeholder="Message the room"
            disabledReason={disabledReason}
            error={rejection}
            onDraftChange={() => {
              if (room.chatRejection) room.clearChatRejection();
            }}
            onSend={(body) => (room.sendChat(body) ? null : 'Not connected. Try again in a moment.')}
          />
        </div>
      ) : null}
    </Sheet>
  );
}
