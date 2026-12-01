/**
 * Collapsible room chat card for a live room (Rooms, H2H / Quick Play
 * match). Messages travel over the room's own socket (useRoom), not the
 * hub. Sending closes while the room reports `chat.locked`; a casual room's
 * host can turn that lock off. Guests read along but cannot send.
 *
 * In a bracket match room where my side has two or more players, a
 * "Room | Team" toggle switches to my side's own channel (same lock).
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
import { teamChatSide } from './roomChat';
import './Chat.css';

export default function RoomChatPanel({ room }: { room: RoomView }) {
  const auth = useAuth();
  const chat = useChat();
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState<'room' | 'team'>('room');
  const bodyId = useId();
  const snap = room.snapshot;
  const chatState = snap?.chat;
  const meId = auth.user?.id ?? null;
  const blocked = chat?.blockedIds;
  const teamSide = teamChatSide(snap, room.playerId);
  const onTeam = teamSide !== null && tab === 'team';
  const source = onTeam ? room.teamChatMessages : room.chatMessages;
  const messages = blocked ? visibleMessages(source, blocked) : source;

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

  // A refusal shows on the tab it came from (`side` set = a team-chat send).
  const rej = room.chatRejection;
  const rejection = rej && (rej.side !== undefined) === onTeam ? rejectionText(rej, now) : null;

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
          {teamSide !== null ? (
            <div className="chat-seg chat-seg--small" role="tablist" aria-label="Chat channel">
              <button
                type="button"
                role="tab"
                className="chat-seg__btn"
                aria-selected={!onTeam}
                onClick={() => setTab('room')}
              >
                Room
              </button>
              <button
                type="button"
                role="tab"
                className="chat-seg__btn"
                aria-selected={onTeam}
                onClick={() => setTab('team')}
              >
                Team
              </button>
            </div>
          ) : null}
          <MessageList
            key={onTeam ? 'team' : 'room'}
            messages={messages}
            meId={meId}
            compact
            label={onTeam ? 'Team chat' : 'Room chat'}
            emptyText={onTeam ? 'No messages from your team yet.' : 'No messages in this room yet.'}
          />
          <Composer
            label={onTeam ? 'Message your team' : 'Message the room'}
            placeholder={onTeam ? 'Message your team' : 'Message the room'}
            disabledReason={disabledReason}
            error={rejection}
            onDraftChange={() => {
              if (room.chatRejection) room.clearChatRejection();
            }}
            onSend={(body) =>
              (onTeam ? room.sendTeamChat(body) : room.sendChat(body))
                ? null
                : 'Not connected. Try again in a moment.'
            }
          />
        </div>
      ) : null}
    </Sheet>
  );
}
