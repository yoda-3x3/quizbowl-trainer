/**
 * The Chat tab: Lobby | Messages | Friends | Requests. Messages lists DMs and
 * group chats together (team chat pinned on top) and opens either kind.
 *
 * Signed out it is a single card asking the player to sign in (the same
 * inline SignIn / SignUp that Settings uses). Signed in, every segment reads
 * from ChatProvider, so the hub keeps them live without polling.
 */

import { useEffect, useState, type FormEvent } from 'react';
import { Button, Field, Sheet, TextInput } from '../ui';
import { useAuth } from '../auth';
import { openProfile } from '../profile';
import SignIn from '../screens/SignIn';
import SignUp from '../screens/SignUp';
import { useChat, type ChatContextValue } from './ChatProvider';
import ChatDialog from './ChatDialog';
import Composer from './Composer';
import { ConversationList, GroupThreadView, NewGroupSheet } from './Group';
import MessageList from './MessageList';
import PeerMenu from './PeerMenu';
import { Avatar, ThreadView } from './Thread';
import { gateText } from './format';
import { conversationRows, groupUnread, lobbyUnread, requestCount } from './state';
import type { FriendView } from '../../workers/room/chatTypes';
import './Chat.css';

type Segment = 'lobby' | 'messages' | 'friends' | 'requests';

export default function ChatScreen() {
  return (
    <>
      <header className="topbar">
        <h1 className="topbar__title">Chat</h1>
      </header>
      <div className="app__body">
        <ChatBody />
      </div>
    </>
  );
}

function ChatBody() {
  const auth = useAuth();
  const chat = useChat();
  if (auth.loading && !auth.user) return <p className="tiny muted">Checking account.</p>;
  if (!auth.user || !chat?.signedIn) return <SignedOutCard />;
  return <SignedInChat chat={chat} />;
}

export function SignedOutCard() {
  const [view, setView] = useState<'none' | 'signin' | 'signup'>('none');
  if (view === 'signin') {
    return (
      <SignIn
        onDone={() => setView('none')}
        onCancel={() => setView('none')}
        onSwitchToSignUp={() => setView('signup')}
      />
    );
  }
  if (view === 'signup') {
    return (
      <SignUp
        onDone={() => setView('none')}
        onCancel={() => setView('none')}
        onSwitchToSignIn={() => setView('signin')}
      />
    );
  }
  return (
    <Sheet title="Chat">
      <p className="tiny muted">Sign in to chat with other players</p>
      <div className="row">
        <Button small onClick={() => setView('signin')}>
          Sign in
        </Button>
        <Button small variant="ghost" onClick={() => setView('signup')}>
          Sign up
        </Button>
      </div>
    </Sheet>
  );
}

function SignedInChat({ chat }: { chat: ChatContextValue }) {
  const [segment, setSegment] = useState<Segment>('lobby');
  const [openDm, setOpenDm] = useState<{ peerId: number | null; username: string } | null>(null);
  const [openGroup, setOpenGroup] = useState<{ channel: string; name: string } | null>(null);
  const { state, focus, clearFocus } = chat;

  // Land where a "Message" / "Open full chat" asked to.
  useEffect(() => {
    if (!focus) return;
    if (focus.kind === 'lobby') {
      setSegment('lobby');
    } else if (focus.kind === 'messages') {
      setSegment('messages');
      setOpenDm(null);
      setOpenGroup(null);
    } else if (focus.kind === 'dm') {
      setSegment('messages');
      setOpenGroup(null);
      setOpenDm({ peerId: focus.peerId, username: focus.username });
    } else if (focus.kind === 'group') {
      setSegment('messages');
      setOpenDm(null);
      setOpenGroup({ channel: focus.channel, name: focus.name });
    } else {
      setSegment('messages');
      setOpenGroup(null);
      setOpenDm({ peerId: null, username: focus.username });
    }
    clearFocus();
  }, [focus, clearFocus]);

  const requests = requestCount(state);
  const lobbyNew = lobbyUnread(state);
  const dms = (state.me?.unread.dms ?? 0) + groupUnread(state);
  const segments: Array<{ id: Segment; label: string; count?: number; dot?: boolean }> = [
    { id: 'lobby', label: 'Lobby', dot: lobbyNew > 0 && segment !== 'lobby' },
    { id: 'messages', label: 'Messages', dot: dms > 0 },
    { id: 'friends', label: 'Friends' },
    { id: 'requests', label: 'Requests', count: requests },
  ];

  return (
    <div className="chat-screen">
      <div className="chat-seg" role="tablist" aria-label="Chat sections">
        {segments.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            className="chat-seg__btn"
            aria-selected={segment === s.id}
            onClick={() => {
              setSegment(s.id);
              if (s.id === 'messages') {
                setOpenDm(null);
                setOpenGroup(null);
              }
            }}
          >
            {s.label}
            {s.count ? (
              <span className="chat-count" aria-label={`${s.count} pending`}>
                {s.count}
              </span>
            ) : null}
            {s.dot ? <span className="chat-dot" aria-label="new" /> : null}
          </button>
        ))}
      </div>

      {segment === 'lobby' ? <LobbyPane chat={chat} /> : null}
      {segment === 'messages' ? (
        openGroup ? (
          <Sheet>
            <GroupThreadView
              key={openGroup.channel}
              channel={openGroup.channel}
              name={openGroup.name}
              onBack={() => setOpenGroup(null)}
            />
          </Sheet>
        ) : openDm ? (
          <Sheet>
            <ThreadView
              key={openDm.peerId ?? `new:${openDm.username}`}
              peerId={openDm.peerId}
              username={openDm.username}
              onBack={() => setOpenDm(null)}
              onResolved={(peerId) => setOpenDm({ peerId, username: openDm.username })}
            />
          </Sheet>
        ) : (
          <MessagesPane
            chat={chat}
            onOpen={(peerId, username) => setOpenDm({ peerId, username })}
            onOpenGroup={(channel, name) => setOpenGroup({ channel, name })}
          />
        )
      ) : null}
      {segment === 'friends' ? (
        <FriendsPane
          chat={chat}
          onMessage={(f) => {
            setSegment('messages');
            setOpenGroup(null);
            setOpenDm({ peerId: f.userId, username: f.username });
          }}
        />
      ) : null}
      {segment === 'requests' ? <RequestsPane chat={chat} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Lobby
// ---------------------------------------------------------------------------

export function LobbyPane({ chat, compact = false }: { chat: ChatContextValue; compact?: boolean }) {
  const { state } = chat;
  const lobby = state.lobby;
  const newest = lobby?.[lobby.length - 1]?.id;

  useEffect(() => {
    if (lobby === null) void chat.loadLobby();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lobby === null]);

  // Everything on screen counts as seen.
  useEffect(() => {
    if (newest !== undefined) chat.markLobbySeen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newest]);

  const body = (
    <>
      <MessageList
        messages={lobby ?? []}
        meId={chat.meId}
        compact={compact}
        label="Lobby chat"
        hasMore={state.lobbyHasMore}
        onLoadOlder={() => chat.loadLobby(true)}
        emptyText={lobby === null ? 'Loading…' : 'No messages yet. Say hello.'}
      />
      <Composer
        label="Message the lobby"
        placeholder="Message the lobby"
        disabledReason={gateText(state.me?.canPost.lobby, Date.now())}
        onSend={(text) => chat.sendLobby(text)}
      />
    </>
  );
  return compact ? body : <Sheet title="Lobby">{body}</Sheet>;
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

function MessagesPane({
  chat,
  onOpen,
  onOpenGroup,
}: {
  chat: ChatContextValue;
  onOpen(peerId: number | null, username: string): void;
  onOpenGroup(channel: string, name: string): void;
}) {
  const { state } = chat;
  const [composing, setComposing] = useState(false);
  const [menu, setMenu] = useState<'none' | 'pick' | 'group'>('none');
  const [to, setTo] = useState('');

  useEffect(() => {
    void chat.loadThreads();
    void chat.loadGroups();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rows = conversationRows(state.threads, state.groups, state.me);

  const start = (e: FormEvent) => {
    e.preventDefault();
    const name = to.trim();
    if (!name) return;
    // Already talking to them? Open that thread instead of a blank one.
    const existing = state.threads?.find((t) => t.peerUsername.toLowerCase() === name.toLowerCase());
    if (existing) onOpen(existing.peerId, existing.peerUsername);
    else onOpen(null, name);
  };

  return (
    <Sheet
      title="Messages"
      aside={
        <Button
          small
          variant={composing ? 'ghost' : 'default'}
          aria-haspopup={composing ? undefined : 'dialog'}
          onClick={() => (composing ? setComposing(false) : setMenu('pick'))}
        >
          {composing ? 'Cancel' : 'New message'}
        </Button>
      }
    >
      {composing ? (
        <form className="chat-inline-form" onSubmit={start}>
          <Field label="to (username)">
            <TextInput
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="username"
              autoFocus
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
          </Field>
          <Button type="submit" variant="primary" disabled={to.trim() === ''}>
            Open
          </Button>
        </form>
      ) : null}
      {state.threads === null && rows.length === 0 ? (
        <p className="tiny muted">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="tiny muted">No conversations yet.</p>
      ) : (
        <ConversationList
          rows={rows}
          meId={chat.meId}
          onOpenDm={(t) => onOpen(t.peerId, t.peerUsername)}
          onOpenGroup={(g) => onOpenGroup(g.channel, g.name)}
        />
      )}
      {menu === 'pick' ? (
        <ChatDialog title="New message" onClose={() => setMenu('none')}>
          <div className="chat-menu">
            <Button
              block
              onClick={() => {
                setMenu('none');
                setComposing(true);
              }}
            >
              Direct message
            </Button>
            <Button block onClick={() => setMenu('group')}>
              New group
            </Button>
            <Button block variant="ghost" onClick={() => setMenu('none')}>
              Cancel
            </Button>
          </div>
        </ChatDialog>
      ) : null}
      {menu === 'group' ? (
        <NewGroupSheet
          onClose={() => setMenu('none')}
          onCreated={(g) => {
            setMenu('none');
            onOpenGroup(g.channel, g.name);
          }}
        />
      ) : null}
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// Friends
// ---------------------------------------------------------------------------

function FriendsPane({ chat, onMessage }: { chat: ChatContextValue; onMessage(f: FriendView): void }) {
  const { state } = chat;
  const [name, setName] = useState('');
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<FriendView | null>(null);

  useEffect(() => {
    void chat.loadFriends();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    const text = await chat.addFriend(name);
    setResult(text);
    if (text === 'Request sent' || text.endsWith('friends now.')) setName('');
    setBusy(false);
  };

  const friends = state.friends?.friends ?? [];
  const outgoing = state.friends?.outgoing ?? [];

  return (
    <>
      <Sheet title="Add friend">
        <form className="chat-inline-form" onSubmit={(e) => void add(e)}>
          <Field label="username" hint={result ?? undefined}>
            <TextInput
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setResult(null);
              }}
              placeholder="username"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
          </Field>
          <Button type="submit" variant="primary" disabled={busy || name.trim() === ''}>
            Add
          </Button>
        </form>
      </Sheet>

      <Sheet title="Friends">
        {state.friends === null ? (
          <p className="tiny muted">Loading…</p>
        ) : friends.length === 0 && outgoing.length === 0 ? (
          <p className="tiny muted">No friends yet. Add someone by username.</p>
        ) : (
          <ul className="chat-people">
            {friends.map((f) => (
              <li key={f.userId} className="chat-person">
                <span className="chat-person__who">
                  <span
                    className={['chat-online', f.online ? 'chat-online--on' : ''].filter(Boolean).join(' ')}
                    aria-label={f.online ? 'online' : 'offline'}
                  />
                  <button type="button" className="chat-person__name" onClick={() => openProfile(f.userId)}>
                    {f.username}
                  </button>
                </span>
                <span className="chat-person__actions">
                  <Button small onClick={() => onMessage(f)}>
                    Message
                  </Button>
                  <button
                    type="button"
                    className="chat-msg__more"
                    aria-label={`More options for ${f.username}`}
                    onClick={() => setMenu(f)}
                  >
                    ⋯
                  </button>
                </span>
              </li>
            ))}
            {outgoing.map((o) => (
              <li key={`out-${o.userId}`} className="chat-person">
                <span className="chat-person__who">
                  <Avatar name={o.username} />
                  <button type="button" className="chat-person__name" onClick={() => openProfile(o.userId)}>
                    {o.username}
                  </button>
                </span>
                <span className="chat-thread__label">Request sent</span>
              </li>
            ))}
          </ul>
        )}
      </Sheet>
      {menu ? (
        <PeerMenu
          peer={{ userId: menu.userId, username: menu.username }}
          showMessage={false}
          showAddFriend={false}
          onRemoveFriend={() => void chat.removeFriend(menu.userId)}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

function RequestsPane({ chat }: { chat: ChatContextValue }) {
  const { state } = chat;
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmBlock, setConfirmBlock] = useState<{ userId: number; username: string } | null>(null);

  useEffect(() => {
    void chat.loadRequests();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = (key: string, p: Promise<void>) => {
    setBusy(key);
    void p.finally(() => setBusy(null));
  };

  const friendRequests = state.requests?.friendRequests ?? [];
  const messageRequests = state.requests?.messageRequests ?? [];

  return (
    <>
      <Sheet title="Friend requests">
        {state.requests === null ? (
          <p className="tiny muted">Loading…</p>
        ) : friendRequests.length === 0 ? (
          <p className="tiny muted">No friend requests.</p>
        ) : (
          <ul className="chat-people">
            {friendRequests.map((r) => (
              <li key={r.userId} className="chat-person">
                <span className="chat-person__who">
                  <Avatar name={r.username} />
                  <button type="button" className="chat-person__name" onClick={() => openProfile(r.userId)}>
                    {r.username}
                  </button>
                </span>
                <span className="chat-person__actions">
                  <Button
                    small
                    variant="primary"
                    disabled={busy !== null}
                    onClick={() => run(`fa${r.userId}`, chat.acceptFriend(r.userId))}
                  >
                    Accept
                  </Button>
                  <Button
                    small
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => run(`fd${r.userId}`, chat.declineFriend(r.userId))}
                  >
                    Decline
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Sheet>

      <Sheet title="Message requests">
        {state.requests === null ? (
          <p className="tiny muted">Loading…</p>
        ) : messageRequests.length === 0 ? (
          <p className="tiny muted">No message requests.</p>
        ) : (
          <ul className="chat-people">
            {messageRequests.map((r) => (
              <li key={r.userId} className="chat-person chat-person--stack">
                <span className="chat-person__who">
                  <Avatar name={r.username} />
                  <button type="button" className="chat-person__name" onClick={() => openProfile(r.userId)}>
                    {r.username}
                  </button>
                </span>
                <p className="chat-person__preview">{r.preview}</p>
                <span className="chat-person__actions">
                  <Button
                    small
                    variant="primary"
                    disabled={busy !== null}
                    onClick={() => run(`ma${r.userId}`, chat.acceptRequest(r.userId))}
                  >
                    Accept
                  </Button>
                  <Button
                    small
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => run(`md${r.userId}`, chat.declineRequest(r.userId))}
                  >
                    Decline
                  </Button>
                  <Button
                    small
                    variant="danger"
                    disabled={busy !== null}
                    onClick={() => setConfirmBlock({ userId: r.userId, username: r.username })}
                  >
                    Block
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Sheet>
      {confirmBlock ? (
        <PeerMenu peer={confirmBlock} initialView="block" onClose={() => setConfirmBlock(null)} />
      ) : null}
    </>
  );
}
