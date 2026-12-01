/**
 * Chat client logic: link normalization, unread counts, the hub-event
 * reducer and the room-chat reducer. Pure functions plus one server render
 * of a message body (no jsdom), so this runs in vitest's node environment.
 */

import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { ChatMe, ChatMessageView, DmThreadView } from '../../../workers/room/chatTypes';
import { safeUrl, splitLinks } from '../links';
import {
  badgeCount,
  chatReducer,
  initialChatState,
  lobbyUnread,
  mergeMessages,
  requestCount,
  visibleMessages,
  type ChatState,
} from '../state';
import { initialRoomChat, roomChatReducer } from '../roomChat';
import { dmPeer, gateText, rejectionText, relativeTime, LOCKED_TEXT } from '../format';
import MessageText from '../MessageText';

const ME = 10;
const PEER = 20;
const OTHER = 30;

function msg(id: number, userId: number, channel = 'lobby', body = `m${id}`): ChatMessageView {
  return { id, channel, userId, username: `u${userId}`, body, createdAt: 1_000 + id };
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

function thread(peerId: number, over: Partial<DmThreadView> = {}): DmThreadView {
  return { peerId, peerUsername: `u${peerId}`, status: 'open', lastMessage: null, unread: 0, ...over };
}

const dm = (a: number, b: number) => (a < b ? `dm:${a}:${b}` : `dm:${b}:${a}`);

function signedIn(over: Partial<ChatState> = {}): ChatState {
  return { ...initialChatState, me: me(), lobby: [], threads: [], blocks: [], ...over };
}

// ---------------------------------------------------------------------------

describe('links', () => {
  it('normalizes bare www. hosts to https and keeps http(s) urls', () => {
    expect(safeUrl('www.example.com/a')).toBe('https://www.example.com/a');
    expect(safeUrl('http://example.com')).toBe('http://example.com/');
    expect(safeUrl('https://en.wikipedia.org/wiki/X_(y)')).toBe('https://en.wikipedia.org/wiki/X_(y)');
  });

  it('refuses non-http schemes, credentials and garbage', () => {
    expect(safeUrl('javascript:alert(1)')).toBeNull();
    expect(safeUrl('ftp://example.com')).toBeNull();
    expect(safeUrl('https://user:pw@example.com')).toBeNull();
    expect(safeUrl('')).toBeNull();
    expect(safeUrl('https://')).toBeNull();
  });

  it('splits text and links, trimming trailing punctuation like the server', () => {
    expect(splitLinks('see www.example.com/x, then https://a.org.')).toEqual([
      { kind: 'text', text: 'see ' },
      { kind: 'link', text: 'www.example.com/x', url: 'https://www.example.com/x' },
      { kind: 'text', text: ', then ' },
      { kind: 'link', text: 'https://a.org', url: 'https://a.org/' },
      { kind: 'text', text: '.' },
    ]);
  });

  it('keeps plain text whole when there is no link', () => {
    expect(splitLinks('no links here')).toEqual([{ kind: 'text', text: 'no links here' }]);
    expect(splitLinks('')).toEqual([]);
  });

  it('renders bodies as text only: no anchors, markup escaped', () => {
    const html = renderToString(
      createElement(MessageText, { body: '<b>hi</b> https://evil.example/x' }),
    );
    expect(html).not.toContain('<a');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;b&gt;hi&lt;/b&gt;');
    expect(html).toContain('https://evil.example/x');
  });
});

// ---------------------------------------------------------------------------

describe('unread counts', () => {
  it('counts lobby messages after the last seen id, not mine, not blocked', () => {
    const state = signedIn({
      lobby: [msg(1, PEER), msg(2, PEER), msg(3, ME), msg(4, OTHER), msg(5, PEER)],
      lobbySeen: 1,
      blocks: [{ userId: OTHER, username: 'u30' }],
    });
    expect(lobbyUnread(state)).toBe(2); // 2 and 5
  });

  it('is zero signed out or before the lobby loads', () => {
    expect(lobbyUnread(initialChatState)).toBe(0);
    expect(lobbyUnread(signedIn({ lobby: null }))).toBe(0);
  });

  it('badge = unread DMs + pending requests (fetched list wins over ChatMe)', () => {
    const base = signedIn({ me: me({ unread: { dms: 3, requests: 4, groups: 0 } }) });
    expect(requestCount(base)).toBe(4);
    expect(badgeCount(base)).toBe(7);
    const fetched = chatReducer(base, {
      type: 'requests',
      body: {
        friendRequests: [{ userId: PEER, username: 'u20', createdAt: 1 }],
        messageRequests: [],
      },
    });
    expect(badgeCount(fetched)).toBe(4);
  });

  it('marking a thread read lowers the DM count by its unread', () => {
    const state = signedIn({
      me: me({ unread: { dms: 5, requests: 0, groups: 0 } }),
      threads: [thread(PEER, { unread: 2 }), thread(OTHER, { unread: 3 })],
    });
    const next = chatReducer(state, { type: 'read', peerId: PEER });
    expect(next.me?.unread.dms).toBe(3);
    expect(next.threads?.find((t) => t.peerId === PEER)?.unread).toBe(0);
  });

  it('lobbySeen only moves forward', () => {
    const s1 = chatReducer(initialChatState, { type: 'lobbySeen', id: 9 });
    expect(chatReducer(s1, { type: 'lobbySeen', id: 4 }).lobbySeen).toBe(9);
  });
});

// ---------------------------------------------------------------------------

describe('hub event reducer', () => {
  const now = 50_000;

  it('appends lobby messages once, in id order', () => {
    let s = signedIn({ lobby: [msg(2, PEER)] });
    s = chatReducer(s, { type: 'hub', event: { t: 'message', message: msg(3, PEER) }, now });
    s = chatReducer(s, { type: 'hub', event: { t: 'message', message: msg(3, PEER) }, now });
    s = chatReducer(s, { type: 'hub', event: { t: 'message', message: msg(1, PEER) }, now });
    expect(s.lobby?.map((m) => m.id)).toEqual([1, 2, 3]);
  });

  it('ignores lobby messages from a blocked user', () => {
    const s = signedIn({ lobby: [], blocks: [{ userId: PEER, username: 'u20' }] });
    const next = chatReducer(s, { type: 'hub', event: { t: 'message', message: msg(1, PEER) }, now });
    expect(next.lobby).toEqual([]);
  });

  it('a DM from a known peer bumps that thread and the unread count', () => {
    const s = signedIn({ threads: [thread(OTHER), thread(PEER)], dms: { [PEER]: [] } });
    const m = msg(7, PEER, dm(ME, PEER));
    const next = chatReducer(s, { type: 'hub', event: { t: 'message', message: m }, now });
    expect(next.threads?.[0]?.peerId).toBe(PEER);
    expect(next.threads?.[0]?.lastMessage?.id).toBe(7);
    expect(next.threads?.[0]?.unread).toBe(1);
    expect(next.me?.unread.dms).toBe(1);
    expect(next.dms[PEER]?.map((x) => x.id)).toEqual([7]);
  });

  it('a DM in the thread on screen, or my own echo, is not unread', () => {
    const s = signedIn({ threads: [thread(PEER)], activePeer: PEER });
    const fromPeer = chatReducer(s, {
      type: 'hub',
      event: { t: 'message', message: msg(7, PEER, dm(ME, PEER)) },
      now,
    });
    expect(fromPeer.me?.unread.dms).toBe(0);
    const mine = chatReducer(signedIn({ threads: [thread(PEER)] }), {
      type: 'hub',
      event: { t: 'message', message: msg(8, ME, dm(ME, PEER)) },
      now,
    });
    expect(mine.me?.unread.dms).toBe(0);
  });

  it('deleted removes the message from the lobby and from a DM thread preview', () => {
    const lobbyState = signedIn({ lobby: [msg(1, PEER), msg(2, PEER)] });
    const l = chatReducer(lobbyState, {
      type: 'hub',
      event: { t: 'deleted', channel: 'lobby', messageId: 2 },
      now,
    });
    expect(l.lobby?.map((m) => m.id)).toEqual([1]);

    const a = msg(3, PEER, dm(ME, PEER));
    const b = msg(4, PEER, dm(ME, PEER));
    const dmState = signedIn({ threads: [thread(PEER, { lastMessage: b })], dms: { [PEER]: [a, b] } });
    const d = chatReducer(dmState, {
      type: 'hub',
      event: { t: 'deleted', channel: dm(ME, PEER), messageId: 4 },
      now,
    });
    expect(d.dms[PEER]?.map((m) => m.id)).toEqual([3]);
    expect(d.threads?.[0]?.lastMessage?.id).toBe(3);
  });

  it('presence updates a friend row', () => {
    const s = signedIn({
      friends: { friends: [{ userId: PEER, username: 'u20', online: false }], outgoing: [] },
    });
    const next = chatReducer(s, { type: 'hub', event: { t: 'presence', userId: PEER, online: true }, now });
    expect(next.friends?.friends[0]?.online).toBe(true);
  });

  it('muted closes every surface; unmuted reopens only the mute gates', () => {
    const tooNew = { ok: false as const, reason: 'too_new' as const, until: now + 1000 };
    const s = signedIn({ me: me({ canPost: { lobby: tooNew, room: tooNew, dm: { ok: true } } }) });
    const muted = chatReducer(s, { type: 'hub', event: { t: 'muted', until: now + 60_000 }, now });
    expect(muted.me?.mutedUntil).toBe(now + 60_000);
    expect(muted.me?.canPost.dm).toEqual({ ok: false, reason: 'muted', until: now + 60_000 });
    expect(gateText(muted.me?.canPost.dm, now)).toMatch(/muted/i);

    const unmuted = chatReducer(muted, { type: 'hub', event: { t: 'muted', until: null }, now });
    expect(unmuted.me?.mutedUntil).toBeNull();
    expect(unmuted.me?.canPost.dm).toEqual({ ok: true });
  });

  it('blocking hides the peer everywhere at once', () => {
    const s = signedIn({
      lobby: [msg(1, PEER), msg(2, OTHER)],
      threads: [thread(PEER), thread(OTHER)],
      dms: { [PEER]: [msg(3, PEER, dm(ME, PEER))] },
      friends: { friends: [{ userId: PEER, username: 'u20', online: true }], outgoing: [] },
      requests: {
        friendRequests: [],
        messageRequests: [{ userId: PEER, username: 'u20', preview: 'hi', createdAt: 1 }],
      },
    });
    const next = chatReducer(s, { type: 'blocked', peer: { userId: PEER, username: 'u20' } });
    expect(next.lobby?.map((m) => m.userId)).toEqual([OTHER]);
    expect(next.threads?.map((t) => t.peerId)).toEqual([OTHER]);
    expect(next.dms[PEER]).toBeUndefined();
    expect(next.friends?.friends).toEqual([]);
    expect(next.requests?.messageRequests).toEqual([]);
    expect(next.blocks?.map((b) => b.userId)).toEqual([PEER]);
  });

  it('reset drops everything (sign out)', () => {
    expect(chatReducer(signedIn({ lobby: [msg(1, PEER)] }), { type: 'reset' })).toBe(initialChatState);
  });
});

// ---------------------------------------------------------------------------

describe('room chat reducer', () => {
  it('dedupes by id when a live chat arrives before or with chatHistory', () => {
    let s = roomChatReducer(initialRoomChat, { t: 'chat', message: msg(5, PEER, 'room:ABCD') });
    s = roomChatReducer(s, {
      t: 'chatHistory',
      messages: [msg(4, PEER, 'room:ABCD'), msg(5, PEER, 'room:ABCD')],
    });
    s = roomChatReducer(s, { t: 'chat', message: msg(5, PEER, 'room:ABCD') });
    s = roomChatReducer(s, { t: 'chat', message: msg(6, ME, 'room:ABCD') });
    expect(s.messages.map((m) => m.id)).toEqual([4, 5, 6]);
  });

  it('keeps live messages newer than a late history window', () => {
    let s = roomChatReducer(initialRoomChat, { t: 'chat', message: msg(9, PEER, 'room:ABCD') });
    s = roomChatReducer(s, { t: 'chatHistory', messages: [msg(8, PEER, 'room:ABCD')] });
    expect(s.messages.map((m) => m.id)).toEqual([8, 9]);
  });

  it('a rejoin history replaces older local copies; resetChat empties for a new room', () => {
    let s = roomChatReducer(initialRoomChat, {
      t: 'chatHistory',
      messages: [msg(1, PEER, 'room:ABCD'), msg(2, PEER, 'room:ABCD')],
    });
    // Message 1 was deleted while we were disconnected.
    s = roomChatReducer(s, { t: 'chatHistory', messages: [msg(2, PEER, 'room:ABCD')] });
    expect(s.messages.map((m) => m.id)).toEqual([2]);
    s = roomChatReducer(s, { t: 'resetChat' });
    expect(s).toBe(initialRoomChat);
  });

  it('chatDeleted removes the message', () => {
    let s = roomChatReducer(initialRoomChat, {
      t: 'chatHistory',
      messages: [msg(1, PEER, 'room:ABCD'), msg(2, PEER, 'room:ABCD')],
    });
    s = roomChatReducer(s, { t: 'chatDeleted', messageId: 1 });
    expect(s.messages.map((m) => m.id)).toEqual([2]);
  });

  it('holds the last rejection until cleared', () => {
    let s = roomChatReducer(initialRoomChat, { t: 'chatRejected', reason: 'locked' });
    expect(s.rejection && rejectionText(s.rejection, 0)).toBe(LOCKED_TEXT);
    s = roomChatReducer(s, { t: 'clearRejection' });
    expect(s.rejection).toBeNull();
  });

  it('ignores unrelated server messages', () => {
    const s = roomChatReducer(initialRoomChat, { t: 'pong' } as never);
    expect(s).toBe(initialRoomChat);
  });

  it('client-side block filter hides a blocked sender', () => {
    const list = [msg(1, PEER, 'room:ABCD'), msg(2, OTHER, 'room:ABCD')];
    expect(visibleMessages(list, new Set([PEER])).map((m) => m.id)).toEqual([2]);
  });
});

// ---------------------------------------------------------------------------

describe('format helpers', () => {
  it('mergeMessages sorts and dedupes', () => {
    expect(mergeMessages([msg(3, 1), msg(1, 1)], [msg(2, 1), msg(3, 1)]).map((m) => m.id)).toEqual([1, 2, 3]);
  });

  it('dmPeer finds the other participant only for my DM channels', () => {
    expect(dmPeer(dm(ME, PEER), ME)).toBe(PEER);
    expect(dmPeer(dm(PEER, OTHER), ME)).toBeNull();
    expect(dmPeer('lobby', ME)).toBeNull();
  });

  it('a gate whose until has passed counts as open', () => {
    expect(gateText({ ok: false, reason: 'too_new', until: 100 }, 200)).toBeNull();
    expect(gateText({ ok: true }, 0)).toBeNull();
  });

  it('relativeTime buckets', () => {
    expect(relativeTime(0, 30_000)).toBe('now');
    expect(relativeTime(0, 5 * 60_000)).toBe('5m');
    expect(relativeTime(0, 3 * 3_600_000)).toBe('3h');
    expect(relativeTime(0, 2 * 86_400_000)).toBe('2d');
  });
});
