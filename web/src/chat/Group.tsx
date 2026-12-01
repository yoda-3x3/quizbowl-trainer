/**
 * Group chats and the team chat: the merged Messages list (DMs + groups,
 * team pinned), a group thread (messages + composer), its members sheet and
 * the "New group" sheet. Groups follow the DM rules, so the composer uses
 * ChatMe.canPost.dm.
 */

import { useEffect, useState, type FormEvent } from 'react';
import {
  GROUP_MAX_MEMBERS,
  type DmThreadView,
  type GroupMemberView,
  type GroupView,
} from '../../workers/room/chatTypes';
import { openProfile } from '../profile';
import { Button, Field, TextInput } from '../ui';
import ChatDialog from './ChatDialog';
import { useChat } from './ChatProvider';
import Composer from './Composer';
import MessageList from './MessageList';
import { Avatar, DmThreadRow } from './Thread';
import { gateText, relativeTime } from './format';
import type { ConversationRow } from './state';

/** Longest group name the sheet accepts (the server has the final say). */
export const GROUP_NAME_MAX = 60;

/** Two overlapping circles, the front one with the chat's initial. */
export function GroupAvatar({ name }: { name: string }) {
  return (
    <span className="chat-avatar-stack" aria-hidden="true">
      <span className="chat-avatar chat-avatar--back" />
      <span className="chat-avatar chat-avatar--front">{(name.trim()[0] ?? '#').toUpperCase()}</span>
    </span>
  );
}

export function memberCountText(n: number): string {
  return n === 1 ? '1 member' : `${n} members`;
}

/** "You: hi" / "ana: hi" for a group row. */
export function groupPreview(g: GroupView, meId: number | null): string {
  const last = g.lastMessage;
  if (!last) return '';
  return `${last.userId === meId ? 'You' : last.username}: ${last.body}`;
}

export function GroupRow({
  group,
  pinned,
  meId,
  onOpen,
}: {
  group: GroupView;
  pinned: boolean;
  meId: number | null;
  onOpen(g: GroupView): void;
}) {
  const last = group.lastMessage;
  return (
    <button
      type="button"
      className="chat-thread"
      onClick={() => onOpen(group)}
      aria-label={`${group.kind === 'team' ? 'Team chat' : 'Group chat'} ${group.name}${
        group.unread > 0 ? `, ${group.unread} unread` : ''
      }`}
    >
      <GroupAvatar name={group.name} />
      <span className="chat-thread__main">
        <span className="chat-thread__top">
          <span className="chat-thread__name">{group.name}</span>
          {pinned ? <span className="chat-tag">Team</span> : null}
          {group.memberCount > 0 ? (
            <span className="chat-thread__label">{memberCountText(group.memberCount)}</span>
          ) : null}
          {last ? <span className="chat-thread__time">{relativeTime(last.createdAt, Date.now())}</span> : null}
        </span>
        <span className="chat-thread__preview">{groupPreview(group, meId)}</span>
      </span>
      {group.unread > 0 ? <span className="chat-dot" aria-hidden="true" /> : null}
    </button>
  );
}

/** The Messages list: DM threads and group chats together (see conversationRows). */
export function ConversationList({
  rows,
  meId,
  onOpenDm,
  onOpenGroup,
  limit,
}: {
  rows: ConversationRow[];
  meId: number | null;
  onOpenDm(t: DmThreadView): void;
  onOpenGroup(g: GroupView): void;
  limit?: number;
}) {
  const shown = limit ? rows.slice(0, limit) : rows;
  return (
    <ul className="chat-threads">
      {shown.map((r) => (
        <li key={r.key}>
          {r.kind === 'dm' ? (
            <DmThreadRow thread={r.thread} meId={meId} onOpen={onOpenDm} />
          ) : (
            <GroupRow group={r.group} pinned={r.pinned} meId={meId} onOpen={onOpenGroup} />
          )}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Thread
// ---------------------------------------------------------------------------

export function GroupThreadView({
  channel,
  name,
  onBack,
  compact = false,
}: {
  channel: string;
  name: string;
  onBack(): void;
  compact?: boolean;
}) {
  const chat = useChat();
  const [loaded, setLoaded] = useState(false);
  const [members, setMembers] = useState(false);

  useEffect(() => {
    if (!chat) return;
    chat.setActiveGroup(channel);
    let live = true;
    void chat.loadGroup(channel).then(() => {
      if (!live) return;
      setLoaded(true);
      chat.markGroupRead(channel);
    });
    return () => {
      live = false;
      chat.setActiveGroup(null);
    };
    // Only the channel matters; the context functions are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel]);

  if (!chat) return null;
  const { state } = chat;
  const group = state.groups?.find((g) => g.channel === channel);
  const title = group?.name ?? name;
  const back = (
    <Button variant="ghost" small onClick={onBack} aria-label="Back to conversations">
      ← Back
    </Button>
  );

  if (loaded && !group) {
    return (
      <div className="chat-thread-view">
        <div className="chat-thread-view__head">
          {back}
          <GroupAvatar name={title} />
          <span className="chat-thread-view__name">{title}</span>
        </div>
        <p className="tiny muted">You're not in this chat anymore.</p>
      </div>
    );
  }

  return (
    <div className="chat-thread-view">
      <div className="chat-thread-view__head">
        {back}
        <GroupAvatar name={title} />
        <span className="chat-thread-view__name">{title}</span>
        {group ? (
          <button
            type="button"
            className="chat-textbtn"
            aria-haspopup="dialog"
            onClick={() => setMembers(true)}
          >
            {memberCountText(group.memberCount)}
          </button>
        ) : null}
      </div>
      <MessageList
        messages={state.groupMsgs[channel] ?? []}
        meId={chat.meId}
        compact={compact}
        label={`${group?.kind === 'team' ? 'Team chat' : 'Group chat'} ${title}`}
        hasMore={state.groupHasMore[channel] ?? false}
        onLoadOlder={() => chat.loadGroup(channel, true)}
        emptyText={loaded ? 'No messages yet. Say hello.' : 'Loading…'}
      />
      <Composer
        label={`Message ${title}`}
        placeholder={`Message ${title}`}
        disabledReason={gateText(state.me?.canPost.dm, Date.now())}
        onSend={(body) => chat.sendGroup(channel, body)}
      />
      {members && group ? (
        <GroupMembersSheet group={group} onClose={() => setMembers(false)} onLeft={onBack} />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

/** Friends who could still be added: not already members, and only while there is room. */
export function addableFriends(
  friends: Array<{ userId: number; username: string }>,
  members: GroupMemberView[],
  memberCount: number,
): Array<{ userId: number; username: string }> {
  if (Math.max(memberCount, members.length) >= GROUP_MAX_MEMBERS) return [];
  const inGroup = new Set(members.map((m) => m.userId));
  return friends.filter((f) => !inGroup.has(f.userId));
}

type MembersView = 'list' | 'rename' | 'add' | 'leave';

export function GroupMembersSheet({
  group,
  onClose,
  onLeft,
}: {
  group: GroupView;
  onClose(): void;
  onLeft(): void;
}) {
  const chat = useChat();
  const [view, setView] = useState<MembersView>('list');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState(group.name);

  useEffect(() => {
    if (view === 'add' && chat && chat.state.friends === null) void chat.loadFriends();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  if (!chat) return null;
  const { state, meId } = chat;
  const channel = group.channel;
  const members = state.groupMembers[channel] ?? [];
  const isTeam = group.kind === 'team';
  const isOwner = !isTeam && group.ownerId !== null && group.ownerId === meId;
  const full = Math.max(group.memberCount, members.length) >= GROUP_MAX_MEMBERS;

  const run = async (p: Promise<string | null>, after?: () => void) => {
    setBusy(true);
    setError(null);
    const err = await p;
    setBusy(false);
    if (err) setError(err);
    else after?.();
  };

  const errorLine = error ? (
    <p className="chat-composer__error" role="alert">
      {error}
    </p>
  ) : null;

  if (view === 'rename') {
    const submit = (e: FormEvent) => {
      e.preventDefault();
      const name = newName.trim();
      if (!name || busy) return;
      void run(chat.renameGroup(channel, name), () => setView('list'));
    };
    return (
      <ChatDialog key="rename" title="Rename group" onClose={onClose}>
        <form className="stack" onSubmit={submit}>
          <Field label="name">
            <TextInput
              value={newName}
              maxLength={GROUP_NAME_MAX}
              onChange={(e) => setNewName(e.target.value)}
              data-autofocus
            />
          </Field>
          {errorLine}
          <div className="row chat-dialog__actions">
            <Button variant="ghost" onClick={() => setView('list')}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={busy || newName.trim() === ''}>
              Save
            </Button>
          </div>
        </form>
      </ChatDialog>
    );
  }

  if (view === 'add') {
    const candidates = addableFriends(state.friends?.friends ?? [], members, group.memberCount);
    return (
      <ChatDialog key="add" title="Add friend" onClose={onClose}>
        {full ? (
          <p className="tiny muted">This group is full ({GROUP_MAX_MEMBERS} max).</p>
        ) : state.friends === null ? (
          <p className="tiny muted">Loading…</p>
        ) : candidates.length === 0 ? (
          <p className="tiny muted">All your friends are already here.</p>
        ) : (
          <ul className="chat-people">
            {candidates.map((f) => (
              <li key={f.userId} className="chat-person">
                <span className="chat-person__who">
                  <Avatar name={f.username} />
                  <span className="chat-person__name chat-person__name--plain">{f.username}</span>
                </span>
                <Button
                  small
                  disabled={busy}
                  onClick={() => void run(chat.addGroupMember(channel, f.userId), () => setView('list'))}
                >
                  Add
                </Button>
              </li>
            ))}
          </ul>
        )}
        {errorLine}
        <div className="row chat-dialog__actions">
          <Button variant="ghost" onClick={() => setView('list')}>
            Back
          </Button>
        </div>
      </ChatDialog>
    );
  }

  if (view === 'leave') {
    return (
      <ChatDialog key="leave" title={`Leave ${group.name}?`} onClose={onClose}>
        <p className="tiny muted">
          You'll stop getting its messages. Someone in the group can add you back.
          {isOwner ? ' Ownership passes to the member who has been here longest.' : ''}
        </p>
        {errorLine}
        <div className="row chat-dialog__actions">
          <Button variant="ghost" onClick={() => setView('list')} data-autofocus>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() =>
              void run(chat.leaveGroup(channel), () => {
                onClose();
                onLeft();
              })
            }
          >
            Leave
          </Button>
        </div>
      </ChatDialog>
    );
  }

  return (
    <ChatDialog key="list" title={group.name} onClose={onClose}>
      <p className="tiny muted">{memberCountText(Math.max(group.memberCount, members.length))}</p>
      {members.length === 0 ? (
        <p className="tiny muted">Loading…</p>
      ) : (
        <ul className="chat-people">
          {members.map((m) => (
            <li key={m.userId} className="chat-person">
              <span className="chat-person__who">
                <Avatar name={m.username} />
                <button type="button" className="chat-person__name" onClick={() => openProfile(m.userId)}>
                  {m.username}
                </button>
                {m.role === 'owner' ? <span className="chat-thread__label">Owner</span> : null}
              </span>
              {isOwner && m.userId !== meId ? (
                <Button
                  small
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void run(chat.removeGroupMember(channel, m.userId))}
                  aria-label={`Remove ${m.username}`}
                >
                  Remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {isTeam ? <p className="tiny muted">Change your team in Settings.</p> : null}
      {errorLine}
      <div className="chat-menu">
        {isOwner ? (
          <>
            <Button block disabled={busy} onClick={() => setView('rename')}>
              Rename
            </Button>
            <Button block disabled={busy || full} onClick={() => setView('add')}>
              {full ? `Add friend (full, ${GROUP_MAX_MEMBERS} max)` : 'Add friend'}
            </Button>
          </>
        ) : null}
        {!isTeam ? (
          <Button block variant="danger" disabled={busy} onClick={() => setView('leave')}>
            Leave group
          </Button>
        ) : null}
        <Button block variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </ChatDialog>
  );
}

// ---------------------------------------------------------------------------
// New group
// ---------------------------------------------------------------------------

/** How many friends a new group can start with (the creator is the 12th). */
export const NEW_GROUP_MAX_PICKS = GROUP_MAX_MEMBERS - 1;

/** Toggles a pick, refusing to go past NEW_GROUP_MAX_PICKS. */
export function togglePick(picked: ReadonlySet<number>, userId: number): Set<number> {
  const next = new Set(picked);
  if (next.has(userId)) next.delete(userId);
  else if (next.size < NEW_GROUP_MAX_PICKS) next.add(userId);
  return next;
}

export function NewGroupSheet({
  onClose,
  onCreated,
}: {
  onClose(): void;
  onCreated(g: GroupView): void;
}) {
  const chat = useChat();
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<Set<number>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void chat?.loadFriends();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!chat) return null;
  const friends = chat.state.friends?.friends ?? [];
  const atCap = picked.size >= NEW_GROUP_MAX_PICKS;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || name.trim() === '' || picked.size === 0) return;
    setBusy(true);
    setError(null);
    const r = await chat.createGroup(name, [...picked]);
    setBusy(false);
    if (r.error || !r.group) setError(r.error ?? 'Could not create the group. Try again.');
    else onCreated(r.group);
  };

  return (
    <ChatDialog title="New group" onClose={onClose}>
      <form className="stack" onSubmit={(e) => void submit(e)}>
        <Field label="name">
          <TextInput
            value={name}
            maxLength={GROUP_NAME_MAX}
            placeholder="Group name"
            onChange={(e) => setName(e.target.value)}
            data-autofocus
          />
        </Field>
        <p className="tiny muted">
          Add friends ({picked.size}/{NEW_GROUP_MAX_PICKS})
        </p>
        {chat.state.friends === null ? (
          <p className="tiny muted">Loading…</p>
        ) : friends.length === 0 ? (
          <p className="tiny muted">Add friends first to start a group.</p>
        ) : (
          <ul className="chat-people chat-picklist">
            {friends.map((f) => {
              const on = picked.has(f.userId);
              return (
                <li key={f.userId}>
                  <label className="chat-person">
                    <span className="chat-person__who">
                      <Avatar name={f.username} />
                      <span className="chat-person__name chat-person__name--plain">{f.username}</span>
                    </span>
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={!on && atCap}
                      onChange={() => setPicked((p) => togglePick(p, f.userId))}
                    />
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        {error ? (
          <p className="chat-composer__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="row chat-dialog__actions">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || name.trim() === '' || picked.size === 0}
          >
            {busy ? 'Creating…' : 'Create'}
          </Button>
        </div>
      </form>
    </ChatDialog>
  );
}
