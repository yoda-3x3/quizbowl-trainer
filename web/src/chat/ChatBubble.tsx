/**
 * Floating chat bubble, bottom-right above the tab bar. Hidden signed out,
 * on the Chat tab itself, and while a live question is being read or
 * answered (see liveQuestion.ts). Tapping it opens a mini-drawer: Lobby or
 * the five most recent conversations (DMs and group chats, team chat pinned),
 * with "Open full chat" switching tabs.
 */

import { useState } from 'react';
import { Button } from '../ui';
import ChatDialog from './ChatDialog';
import { LobbyPane } from './ChatScreen';
import { useChat } from './ChatProvider';
import { useLiveQuestion } from './liveQuestion';
import { ConversationList, GroupThreadView } from './Group';
import { ThreadView } from './Thread';
import { badgeCount, conversationRows, groupUnread, lobbyUnread } from './state';
import './Chat.css';

type DrawerTab = 'lobby' | 'dms';

export default function ChatBubble({ hidden }: { hidden: boolean }) {
  const chat = useChat();
  const live = useLiveQuestion();
  const [open, setOpen] = useState(false);

  if (!chat?.signedIn || hidden) return null;
  const count = badgeCount(chat.state);

  return (
    <>
      {!live ? (
        <button
          type="button"
          className="chat-bubble"
          aria-label={count > 0 ? `Open chat, ${count} unread` : 'Open chat'}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <span aria-hidden="true">✉</span>
          {count > 0 ? (
            <span className="chat-badge" aria-hidden="true">
              {count > 99 ? '99+' : count}
            </span>
          ) : null}
        </button>
      ) : null}
      {open ? <ChatDrawer onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ChatDrawer({ onClose }: { onClose(): void }) {
  const chat = useChat();
  const [tab, setTab] = useState<DrawerTab>('lobby');
  const [thread, setThread] = useState<{ peerId: number; username: string } | null>(null);
  const [group, setGroup] = useState<{ channel: string; name: string } | null>(null);
  if (!chat) return null;
  const { state } = chat;
  const lobbyNew = lobbyUnread(state);
  const dms = (state.me?.unread.dms ?? 0) + groupUnread(state);
  const rows = conversationRows(state.threads, state.groups, state.me);

  return (
    <ChatDialog
      variant="drawer"
      title="Chat"
      onClose={onClose}
      className="chat-drawer"
      aside={
        <Button variant="ghost" small onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="chat-seg chat-seg--small" role="tablist" aria-label="Chat drawer">
        <button
          type="button"
          role="tab"
          className="chat-seg__btn"
          aria-selected={tab === 'lobby'}
          onClick={() => setTab('lobby')}
        >
          Lobby
          {lobbyNew > 0 && tab !== 'lobby' ? <span className="chat-dot" aria-label="new" /> : null}
        </button>
        <button
          type="button"
          role="tab"
          className="chat-seg__btn"
          aria-selected={tab === 'dms'}
          onClick={() => {
            setTab('dms');
            setThread(null);
            setGroup(null);
          }}
        >
          DMs
          {dms > 0 ? <span className="chat-dot" aria-label="unread" /> : null}
        </button>
      </div>

      <div className="chat-drawer__body">
        {tab === 'lobby' ? <LobbyPane chat={chat} compact /> : null}
        {tab === 'dms' ? (
          group ? (
            <GroupThreadView
              key={group.channel}
              channel={group.channel}
              name={group.name}
              compact
              onBack={() => setGroup(null)}
            />
          ) : thread ? (
            <ThreadView
              key={thread.peerId}
              peerId={thread.peerId}
              username={thread.username}
              compact
              onBack={() => setThread(null)}
            />
          ) : state.threads === null && rows.length === 0 ? (
            <p className="tiny muted">Loading…</p>
          ) : rows.length === 0 ? (
            <p className="tiny muted">No conversations yet.</p>
          ) : (
            <ConversationList
              rows={rows}
              meId={chat.meId}
              limit={5}
              onOpenDm={(t) => setThread({ peerId: t.peerId, username: t.peerUsername })}
              onOpenGroup={(g) => setGroup({ channel: g.channel, name: g.name })}
            />
          )
        ) : null}
      </div>

      <Button
        block
        variant="ghost"
        onClick={() => {
          onClose();
          chat.openChat(
            tab === 'lobby'
              ? { kind: 'lobby' }
              : group
                ? { kind: 'group', channel: group.channel, name: group.name }
                : thread
                  ? { kind: 'dm', peerId: thread.peerId, username: thread.username }
                  : { kind: 'messages' },
          );
        }}
      >
        Open full chat
      </Button>
    </ChatDialog>
  );
}
