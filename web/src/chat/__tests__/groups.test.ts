/**
 * Group chats and team chat on the client: the merged Messages list, the
 * group parts of the chat reducer, unread counts with groups, the composer's
 * Terms state, the room side-channel reducer, and small group helpers.
 * Pure functions plus server renders (node env, no jsdom).
 */

import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type {
  ChatMe,
  ChatMessageView,
  DmThreadView,
  GroupMemberView,
  GroupView,
} from '../../../workers/room/chatTypes';
import type { RoomSnapshot } from '../../../workers/room/protocol';
import {
  badgeCount,
  chatReducer,
  conversationRows,
  groupUnread,
  initialChatState,
  type ChatState,
} from '../state';
import { initialRoomChat, roomChatReducer, teamChatSide } from '../roomChat';
import { TERMS_TEXT, gateText, isGroupChannel, rejectionText } from '../format';
import Composer, { composerNotice } from '../Composer';
import { addableFriends, groupPreview, memberCountText, togglePick, NEW_GROUP_MAX_PICKS } from '../Group';
import { groupPath } from '../api';

const ME = 10;
const A = 20;
const B = 30;

function msg(id: number, userId: number, channel: string, createdAt = 1_000 + id): ChatMessageView {
  return { id, channel, userId, username: `u${userId}`, body: `m${id}`, createdAt };
}

function me(over: Partial<ChatMe> = {}): ChatMe {
  return {
    userId: ME,
    username: 'me',
    dmPolicy: 'everyone',
    mutedUntil: null,
    canPost: { lobby: { ok: true }, room: { ok: true }, dm: { ok: true } },
    unread: { dms: 0, requests: 0, groups: 0 },
    team: null,
    ...over,
  };
}

function group(id: number, over: Partial<GroupView> = {}): GroupView {
  return {
    channel: `group:${id}`,
    kind: 'group',
    id,
    name: `g${id}`,
    ownerId: ME,
    memberCount: 3,
    lastMessage: null,
    unread: 0,
    ...over,
  };
}

function team(id: number, over: Partial<GroupView> = {}): GroupView {
  return group(id, { channel: `team:${id}`, kind: 'team', name: `team${id}`, ownerId: null, memberCount: 6, ...over });
}

function thread(peerId: number, over: Partial<DmThreadView> = {}): DmThreadView {
  return { peerId, peerUsername: `u${peerId}`, status: 'open', lastMessage: null, unread: 0, ...over };
}

function signedIn(over: Partial<ChatState> = {}): ChatState {
  return { ...initialChatState, me: me(), lobby: [], threads: [], groups: [], blocks: [], ...over };
}

const hubMessage = (m: ChatMessageView) => ({ type: 'hub' as const, event: { t: 'message' as const, message: m }, now: 0 });

// ---------------------------------------------------------------------------

describe('messages list ordering', () => {
  it('pins my team chat, then merges groups and DMs newest first', () => {
    const rows = conversationRows(
      [thread(A, { lastMessage: msg(5, A, 'dm:10:20', 500) }), thread(B, { lastMessage: msg(7, B, 'dm:10:30', 700) })],
      [
        group(1, { lastMessage: msg(6, A, 'group:1', 600) }),
        team(3, { lastMessage: msg(2, A, 'team:3', 100) }),
        group(2, { lastMessage: msg(8, B, 'group:2', 800) }),
      ],
      me({ team: { id: 3, name: 'team3' } }),
    );
    expect(rows.map((r) => r.key)).toEqual(['team:3', 'group:2', 'dm:30', 'group:1', 'dm:20']);
    expect(rows[0]).toMatchObject({ kind: 'group', pinned: true });
    expect(rows.slice(1).every((r) => r.kind === 'dm' || !r.pinned)).toBe(true);
  });

  it('stands in for the team chat from ChatMe.team before the list has it', () => {
    const rows = conversationRows([thread(A)], null, me({ team: { id: 5, name: 'Harlow Ridge' } }));
    expect(rows[0]).toMatchObject({ kind: 'group', pinned: true, key: 'team:5' });
    expect(rows[0]!.kind === 'group' && rows[0]!.group.name).toBe('Harlow Ridge');
    expect(rows[0]!.kind === 'group' && rows[0]!.group.memberCount).toBe(0);
  });

  it('drops a stale team chat when ChatMe says no team (or another team)', () => {
    expect(conversationRows([], [team(3)], me({ team: null })).map((r) => r.key)).toEqual([]);
    expect(conversationRows([], [team(3)], me({ team: { id: 4, name: 'x' } })).map((r) => r.key)).toEqual([
      'team:4',
    ]);
  });

  it('sorts conversations with no messages last, in their incoming order', () => {
    const rows = conversationRows([thread(A)], [group(1), group(2, { lastMessage: msg(1, A, 'group:2') })], me());
    expect(rows.map((r) => r.key)).toEqual(['group:2', 'group:1', 'dm:20']);
  });
});

describe('group reducer', () => {
  it('appends a hub message to a loaded group, moves it to the top and counts unread', () => {
    let s = signedIn({ groups: [group(1), group(2)], groupMsgs: { 'group:2': [msg(1, A, 'group:2')] } });
    s = chatReducer(s, hubMessage(msg(2, A, 'group:2')));
    expect(s.groupMsgs['group:2']!.map((m) => m.id)).toEqual([1, 2]);
    expect(s.groups!.map((g) => g.channel)).toEqual(['group:2', 'group:1']);
    expect(s.groups![0]!.unread).toBe(1);
    expect(s.groups![0]!.lastMessage?.id).toBe(2);
    expect(s.me!.unread.groups).toBe(1);
  });

  it('does not count my own lines, the open chat, or unknown groups as unread', () => {
    let s = signedIn({ groups: [group(1)], activeGroup: 'group:1' });
    s = chatReducer(s, hubMessage(msg(1, A, 'group:1')));
    s = chatReducer({ ...s, activeGroup: null }, hubMessage(msg(2, ME, 'group:1')));
    s = chatReducer(s, hubMessage(msg(3, A, 'group:99')));
    expect(s.me!.unread.groups).toBe(0);
    expect(s.groups![0]!.unread).toBe(0);
    // Not loaded: the message list is left alone (the detail fetch brings it).
    expect(s.groupMsgs['group:1']).toBeUndefined();
  });

  it('handles team chat channels the same way', () => {
    let s = signedIn({ groups: [team(3)], groupMsgs: { 'team:3': [] } });
    s = chatReducer(s, hubMessage(msg(4, A, 'team:3')));
    expect(s.groupMsgs['team:3']!.map((m) => m.id)).toEqual([4]);
    expect(s.me!.unread.groups).toBe(1);
  });

  it('folds my sends in without unread', () => {
    let s = signedIn({ groups: [group(1), group(2)] });
    s = chatReducer(s, { type: 'sent', message: msg(9, ME, 'group:2') });
    expect(s.groupMsgs['group:2']!.map((m) => m.id)).toEqual([9]);
    expect(s.groups![0]!.channel).toBe('group:2');
    expect(s.groups![0]!.unread).toBe(0);
  });

  it('deletes a message and rolls the preview back', () => {
    let s = signedIn({
      groups: [group(1, { lastMessage: msg(2, A, 'group:1') })],
      groupMsgs: { 'group:1': [msg(1, A, 'group:1'), msg(2, A, 'group:1')] },
    });
    s = chatReducer(s, { type: 'hub', event: { t: 'deleted', channel: 'group:1', messageId: 2 }, now: 0 });
    expect(s.groupMsgs['group:1']!.map((m) => m.id)).toEqual([1]);
    expect(s.groups![0]!.lastMessage?.id).toBe(1);
  });

  it('stores detail and members, keeping the row unread count', () => {
    const members: GroupMemberView[] = [
      { userId: ME, username: 'me', role: 'owner' },
      { userId: A, username: 'u20', role: 'member' },
    ];
    let s = signedIn({ groups: [group(1, { unread: 2 })] });
    s = chatReducer(s, {
      type: 'group',
      channel: 'group:1',
      group: group(1, { name: 'Study', unread: 0 }),
      members,
      messages: [msg(1, A, 'group:1')],
      older: false,
    });
    expect(s.groups![0]).toMatchObject({ name: 'Study', unread: 2 });
    expect(s.groupMembers['group:1']).toEqual(members);
    expect(s.groupHasMore['group:1']).toBe(false);
  });

  it('a members change updates the list and the member count', () => {
    let s = signedIn({ groups: [group(1, { memberCount: 3 })] });
    const members: GroupMemberView[] = [
      { userId: ME, username: 'me', role: 'owner' },
      { userId: A, username: 'u20', role: 'member' },
      { userId: B, username: 'u30', role: 'member' },
      { userId: 40, username: 'u40', role: 'member' },
    ];
    s = chatReducer(s, { type: 'groupInfo', channel: 'group:1', members });
    expect(s.groupMembers['group:1']).toHaveLength(4);
    expect(s.groups![0]!.memberCount).toBe(4);
  });

  it('leaving (or being removed) drops the chat and its unread', () => {
    let s = signedIn({
      me: me({ unread: { dms: 0, requests: 0, groups: 3 } }),
      groups: [group(1, { unread: 2 }), group(2, { unread: 1 })],
      groupMsgs: { 'group:1': [msg(1, A, 'group:1')] },
    });
    s = chatReducer(s, { type: 'groupGone', channel: 'group:1' });
    expect(s.groups!.map((g) => g.channel)).toEqual(['group:2']);
    expect(s.groupMsgs['group:1']).toBeUndefined();
    expect(s.me!.unread.groups).toBe(1);
  });

  it('marking read clears the row and the total', () => {
    let s = signedIn({
      me: me({ unread: { dms: 0, requests: 0, groups: 3 } }),
      groups: [group(1, { unread: 3 })],
    });
    s = chatReducer(s, { type: 'groupRead', channel: 'group:1' });
    expect(s.groups![0]!.unread).toBe(0);
    expect(s.me!.unread.groups).toBe(0);
  });

  it('blocking someone hides their lines in group chats', () => {
    let s = signedIn({ groupMsgs: { 'group:1': [msg(1, A, 'group:1'), msg(2, B, 'group:1')] } });
    s = chatReducer(s, { type: 'blocked', peer: { userId: A, username: 'u20' } });
    expect(s.groupMsgs['group:1']!.map((m) => m.id)).toEqual([2]);
  });
});

describe('unread including groups', () => {
  it('adds ChatMe.unread.groups to the Chat tab / bubble badge', () => {
    const s = signedIn({ me: me({ unread: { dms: 2, requests: 1, groups: 4 } }), requests: null });
    expect(groupUnread(s)).toBe(4);
    expect(badgeCount(s)).toBe(7);
  });

  it('a group arrival bumps the badge', () => {
    let s = signedIn({ groups: [group(1)], requests: null });
    expect(badgeCount(s)).toBe(0);
    s = chatReducer(s, hubMessage(msg(1, A, 'group:1')));
    expect(badgeCount(s)).toBe(1);
  });
});

describe('composer terms state', () => {
  it('maps reason terms to the Terms text everywhere', () => {
    expect(rejectionText({ reason: 'terms' }, 0)).toBe(TERMS_TEXT);
    expect(gateText({ ok: false, reason: 'terms' }, 0)).toBe(TERMS_TEXT);
    expect(TERMS_TEXT).toBe('Accept the updated Terms of Service to chat.');
  });

  it('flags a closed gate or a refused send as a Terms notice', () => {
    expect(composerNotice(TERMS_TEXT, null)).toEqual({ note: TERMS_TEXT, error: null, terms: true });
    expect(composerNotice(null, TERMS_TEXT)).toEqual({ note: null, error: TERMS_TEXT, terms: true });
    expect(composerNotice('Chat opens after this question', null).terms).toBe(false);
    expect(composerNotice(null, 'Slow down.')).toEqual({ note: null, error: 'Slow down.', terms: false });
    expect(composerNotice(null, null)).toEqual({ note: null, error: null, terms: false });
  });

  it('renders "Review & accept" only for the Terms refusal', () => {
    // Composer's grow-to-fit useLayoutEffect warns under renderToString.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const terms = renderToString(createElement(Composer, { onSend: () => null, disabledReason: TERMS_TEXT }));
    expect(terms).toContain('Accept the updated Terms of Service to chat.');
    expect(terms).toContain('Review &amp; accept');
    const sent = renderToString(createElement(Composer, { onSend: () => null, error: TERMS_TEXT }));
    expect(sent).toContain('Review &amp; accept');
    const other = renderToString(createElement(Composer, { onSend: () => null, disabledReason: "You're muted." }));
    expect(other).not.toContain('Review');
    quiet.mockRestore();
  });
});

describe('room side-channel reducer', () => {
  it('keeps team history and live lines apart from room chat', () => {
    let s = roomChatReducer(initialRoomChat, { t: 'chatHistory', messages: [msg(1, A, 'room:ABCD')] });
    s = roomChatReducer(s, { t: 'teamChatHistory', side: 'a', messages: [msg(2, A, 'room:ABCD:a')] });
    s = roomChatReducer(s, { t: 'teamChat', side: 'a', message: msg(3, ME, 'room:ABCD:a') });
    expect(s.messages.map((m) => m.id)).toEqual([1]);
    expect(s.teamMessages.map((m) => m.id)).toEqual([2, 3]);
  });

  it('history keeps a live team line that landed first and dedupes', () => {
    let s = roomChatReducer(initialRoomChat, { t: 'teamChat', side: 'b', message: msg(9, A, 'room:ABCD:b') });
    s = roomChatReducer(s, {
      t: 'teamChatHistory',
      side: 'b',
      messages: [msg(7, A, 'room:ABCD:b'), msg(8, A, 'room:ABCD:b')],
    });
    expect(s.teamMessages.map((m) => m.id)).toEqual([7, 8, 9]);
  });

  it('a delete removes the line from whichever channel has it; reset clears both', () => {
    let s = roomChatReducer(initialRoomChat, { t: 'chat', message: msg(1, A, 'room:ABCD') });
    s = roomChatReducer(s, { t: 'teamChat', side: 'a', message: msg(2, A, 'room:ABCD:a') });
    s = roomChatReducer(s, { t: 'chatDeleted', messageId: 2 });
    expect(s.messages.map((m) => m.id)).toEqual([1]);
    expect(s.teamMessages).toEqual([]);
    s = roomChatReducer(s, { t: 'resetChat' });
    expect(s).toEqual(initialRoomChat);
  });

  it('stores a team-chat refusal with its side', () => {
    const s = roomChatReducer(initialRoomChat, { t: 'chatRejected', reason: 'terms', side: 'a' });
    expect(s.rejection).toMatchObject({ reason: 'terms', side: 'a' });
  });

  it('shows the Team toggle only in a bracket match with 2+ on my side', () => {
    const snap = (sides: Array<'a' | 'b' | undefined>, kind: 'bracket' | 'quickplay' | null = 'bracket') =>
      ({
        players: sides.map((side, i) => ({
          id: `p${i}`,
          name: `p${i}`,
          score: 0,
          connected: true,
          lockedOut: false,
          side,
        })),
        match: kind
          ? {
              tournamentId: 1,
              matchId: 1,
              regulationTossups: 20,
              tossupsPlayed: 0,
              sideScores: { a: 0, b: 0 },
              over: false,
              kind,
            }
          : null,
      }) as Pick<RoomSnapshot, 'players' | 'match'>;
    expect(teamChatSide(snap(['a', 'a', 'b']), 'p0')).toBe('a');
    expect(teamChatSide(snap(['a', 'a', 'b']), 'p2')).toBeNull();
    expect(teamChatSide(snap(['a', 'a'], 'quickplay'), 'p0')).toBeNull();
    expect(teamChatSide(snap([undefined, undefined], null), 'p0')).toBeNull();
    expect(teamChatSide(snap(['a', 'a']), undefined)).toBeNull();
    expect(teamChatSide(null, 'p0')).toBeNull();
  });
});

describe('group helpers', () => {
  it('only offers friends not already in the group, and none when full', () => {
    const friends = [
      { userId: A, username: 'u20' },
      { userId: B, username: 'u30' },
    ];
    const members: GroupMemberView[] = [
      { userId: ME, username: 'me', role: 'owner' },
      { userId: A, username: 'u20', role: 'member' },
    ];
    expect(addableFriends(friends, members, 2).map((f) => f.userId)).toEqual([B]);
    expect(addableFriends(friends, members, 12)).toEqual([]);
  });

  it('caps a new group at 11 picked friends', () => {
    let picked = new Set<number>();
    for (let i = 1; i <= 13; i++) picked = togglePick(picked, i);
    expect(picked.size).toBe(NEW_GROUP_MAX_PICKS);
    expect(NEW_GROUP_MAX_PICKS).toBe(11);
    picked = togglePick(picked, 1);
    expect(picked.has(1)).toBe(false);
  });

  it('formats rows', () => {
    expect(memberCountText(1)).toBe('1 member');
    expect(memberCountText(5)).toBe('5 members');
    expect(groupPreview(group(1, { lastMessage: msg(1, ME, 'group:1') }), ME)).toBe('You: m1');
    expect(groupPreview(group(1, { lastMessage: msg(1, A, 'group:1') }), ME)).toBe('u20: m1');
    expect(groupPreview(group(1), ME)).toBe('');
  });

  it('recognizes group / team channels and builds their REST paths', () => {
    expect(isGroupChannel('group:1')).toBe(true);
    expect(isGroupChannel('team:12')).toBe(true);
    expect(isGroupChannel('dm:1:2')).toBe(false);
    expect(isGroupChannel('room:ABCD:a')).toBe(false);
    expect(groupPath('group:4')).toBe('/api/chat/groups/group:4');
    expect(groupPath('team:9')).toBe('/api/chat/groups/team:9');
    expect(groupPath('x/y')).toBe('/api/chat/groups/x%2Fy');
  });
});
