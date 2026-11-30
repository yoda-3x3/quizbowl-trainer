/**
 * Chat client state as a pure reducer, so hub events, REST responses and
 * local actions (block, read) all land in one place that tests can drive
 * without a socket or React.
 *
 * Side effects a hub event implies (refetching requests on {t:'requests'},
 * refetching threads when a DM arrives for a thread we do not know yet)
 * live in ChatProvider; the reducer only folds data in.
 */

import type {
  ChatMe,
  ChatMessageView,
  DmPolicy,
  DmThreadView,
  HubEvent,
} from '../../workers/room/chatTypes';
import type { FriendsBody, PeerRef, RequestsBody } from './api';
import { dmPeer } from './format';

/** Page size of every chat history endpoint. */
export const PAGE_SIZE = 50;
/** Keep at most this many messages per conversation in memory. */
const MAX_KEPT = 400;

export interface ChatState {
  me: ChatMe | null;
  /** null = not loaded yet. Oldest -> newest. */
  lobby: ChatMessageView[] | null;
  lobbyHasMore: boolean;
  /** Highest lobby message id the user has seen (client-side only). */
  lobbySeen: number;
  threads: DmThreadView[] | null;
  /** peerId -> loaded messages, oldest -> newest. */
  dms: Record<number, ChatMessageView[]>;
  dmHasMore: Record<number, boolean>;
  /** The DM thread currently on screen (its arrivals are read on sight). */
  activePeer: number | null;
  friends: FriendsBody | null;
  requests: RequestsBody | null;
  blocks: PeerRef[] | null;
}

export const initialChatState: ChatState = {
  me: null,
  lobby: null,
  lobbyHasMore: false,
  lobbySeen: 0,
  threads: null,
  dms: {},
  dmHasMore: {},
  activePeer: null,
  friends: null,
  requests: null,
  blocks: null,
};

export type ChatAction =
  | { type: 'reset' }
  | { type: 'me'; me: ChatMe }
  | { type: 'hub'; event: HubEvent; now: number }
  | { type: 'lobby'; messages: ChatMessageView[]; older: boolean }
  | { type: 'thread'; peerId: number; thread: DmThreadView; messages: ChatMessageView[]; older: boolean }
  | { type: 'threads'; threads: DmThreadView[] }
  | { type: 'friends'; body: FriendsBody }
  | { type: 'requests'; body: RequestsBody }
  | { type: 'blocks'; blocks: PeerRef[] }
  /** One of my own sends, from the POST response. */
  | { type: 'sent'; message: ChatMessageView; thread?: DmThreadView }
  | { type: 'blocked'; peer: PeerRef }
  | { type: 'unblocked'; userId: number }
  | { type: 'active'; peerId: number | null }
  | { type: 'read'; peerId: number }
  | { type: 'lobbySeen'; id: number }
  | { type: 'dmPolicy'; dmPolicy: DmPolicy };

/** Appends without duplicating ids, keeps id order, trims the oldest. */
export function mergeMessages(
  existing: ChatMessageView[],
  incoming: ChatMessageView[],
): ChatMessageView[] {
  const byId = new Map<number, ChatMessageView>();
  for (const m of existing) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  const out = [...byId.values()].sort((a, b) => a.id - b.id);
  return out.length > MAX_KEPT ? out.slice(out.length - MAX_KEPT) : out;
}

function withoutId(list: ChatMessageView[], id: number): ChatMessageView[] {
  return list.some((m) => m.id === id) ? list.filter((m) => m.id !== id) : list;
}

function blockedSet(state: ChatState): Set<number> {
  return new Set((state.blocks ?? []).map((b) => b.userId));
}

function upsertThreadMessage(
  threads: DmThreadView[],
  peerId: number,
  message: ChatMessageView,
  addUnread: number,
): DmThreadView[] {
  const idx = threads.findIndex((t) => t.peerId === peerId);
  if (idx < 0) return threads;
  const t = threads[idx]!;
  const newer = !t.lastMessage || message.id >= t.lastMessage.id;
  const next: DmThreadView = {
    ...t,
    lastMessage: newer ? message : t.lastMessage,
    unread: t.unread + addUnread,
  };
  return [next, ...threads.slice(0, idx), ...threads.slice(idx + 1)];
}

function applyHub(state: ChatState, event: HubEvent, now: number): ChatState {
  switch (event.t) {
    case 'message': {
      const m = event.message;
      if (blockedSet(state).has(m.userId)) return state;
      if (m.channel === 'lobby') {
        if (state.lobby === null) return state;
        return { ...state, lobby: mergeMessages(state.lobby, [m]) };
      }
      const me = state.me;
      if (!me) return state;
      const peer = dmPeer(m.channel, me.userId);
      if (peer === null) return state;
      const fromPeer = m.userId === peer;
      const known = state.threads?.some((t) => t.peerId === peer) ?? false;
      const seenNow = state.activePeer === peer;
      const addUnread = fromPeer && known && !seenNow ? 1 : 0;
      const dms = state.dms[peer]
        ? { ...state.dms, [peer]: mergeMessages(state.dms[peer]!, [m]) }
        : state.dms;
      return {
        ...state,
        dms,
        threads: state.threads ? upsertThreadMessage(state.threads, peer, m, addUnread) : null,
        me: addUnread ? { ...me, unread: { ...me.unread, dms: me.unread.dms + addUnread } } : me,
      };
    }
    case 'deleted': {
      if (event.channel === 'lobby') {
        return state.lobby ? { ...state, lobby: withoutId(state.lobby, event.messageId) } : state;
      }
      const me = state.me;
      const peer = me ? dmPeer(event.channel, me.userId) : null;
      if (peer === null) return state;
      const remaining = state.dms[peer] ? withoutId(state.dms[peer]!, event.messageId) : undefined;
      const threads = state.threads
        ? state.threads.map((t) =>
            t.peerId === peer && t.lastMessage?.id === event.messageId
              ? { ...t, lastMessage: remaining?.[remaining.length - 1] ?? null }
              : t,
          )
        : null;
      return {
        ...state,
        dms: remaining ? { ...state.dms, [peer]: remaining } : state.dms,
        threads,
      };
    }
    case 'presence': {
      if (!state.friends) return state;
      return {
        ...state,
        friends: {
          ...state.friends,
          friends: state.friends.friends.map((f) =>
            f.userId === event.userId ? { ...f, online: event.online } : f,
          ),
        },
      };
    }
    case 'muted': {
      const me = state.me;
      if (!me) return state;
      const until = event.until;
      if (until != null && until > now) {
        const gate = { ok: false as const, reason: 'muted' as const, until };
        return { ...state, me: { ...me, mutedUntil: until, canPost: { lobby: gate, room: gate, dm: gate } } };
      }
      // Unmuted: drop the mute gates; ChatProvider refetches /me for the rest.
      const open = (g: ChatMe['canPost']['lobby']) =>
        !g.ok && g.reason === 'muted' ? ({ ok: true } as const) : g;
      return {
        ...state,
        me: {
          ...me,
          mutedUntil: null,
          canPost: { lobby: open(me.canPost.lobby), room: open(me.canPost.room), dm: open(me.canPost.dm) },
        },
      };
    }
    default:
      return state;
  }
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'reset':
      return initialChatState;
    case 'me':
      return { ...state, me: action.me };
    case 'hub':
      return applyHub(state, action.event, action.now);
    case 'lobby': {
      const merged = mergeMessages(state.lobby ?? [], action.messages);
      return {
        ...state,
        lobby: merged,
        // Only an "older" page tells us whether more history exists; a
        // fresh load keeps whatever a full first page implied.
        lobbyHasMore: action.older
          ? action.messages.length >= PAGE_SIZE
          : state.lobby === null
            ? action.messages.length >= PAGE_SIZE
            : state.lobbyHasMore,
      };
    }
    case 'thread': {
      const existing = state.dms[action.peerId] ?? [];
      const threads = state.threads
        ? state.threads.some((t) => t.peerId === action.peerId)
          ? state.threads.map((t) => (t.peerId === action.peerId ? { ...action.thread, unread: t.unread } : t))
          : [action.thread, ...state.threads]
        : state.threads;
      return {
        ...state,
        threads,
        dms: { ...state.dms, [action.peerId]: mergeMessages(existing, action.messages) },
        dmHasMore: {
          ...state.dmHasMore,
          [action.peerId]:
            action.older || !state.dms[action.peerId]
              ? action.messages.length >= PAGE_SIZE
              : state.dmHasMore[action.peerId] ?? false,
        },
      };
    }
    case 'threads':
      return { ...state, threads: action.threads };
    case 'friends':
      return { ...state, friends: action.body };
    case 'requests':
      return { ...state, requests: action.body };
    case 'blocks':
      return { ...state, blocks: action.blocks };
    case 'sent': {
      const m = action.message;
      if (m.channel === 'lobby') {
        return state.lobby ? { ...state, lobby: mergeMessages(state.lobby, [m]) } : state;
      }
      const me = state.me;
      const peer = action.thread?.peerId ?? (me ? dmPeer(m.channel, me.userId) : null);
      if (peer === null) return state;
      let threads = state.threads;
      if (action.thread) {
        const t: DmThreadView = { ...action.thread, lastMessage: m, unread: 0 };
        threads = [t, ...(threads ?? []).filter((x) => x.peerId !== peer)];
      } else if (threads) {
        threads = upsertThreadMessage(threads, peer, m, 0);
      }
      return {
        ...state,
        threads,
        dms: { ...state.dms, [peer]: mergeMessages(state.dms[peer] ?? [], [m]) },
      };
    }
    case 'blocked': {
      const id = action.peer.userId;
      const dms = { ...state.dms };
      delete dms[id];
      return {
        ...state,
        blocks: [...(state.blocks ?? []).filter((b) => b.userId !== id), action.peer],
        lobby: state.lobby ? state.lobby.filter((m) => m.userId !== id) : null,
        dms,
        threads: state.threads ? state.threads.filter((t) => t.peerId !== id) : null,
        friends: state.friends
          ? {
              friends: state.friends.friends.filter((f) => f.userId !== id),
              outgoing: state.friends.outgoing.filter((f) => f.userId !== id),
            }
          : null,
        requests: state.requests
          ? {
              friendRequests: state.requests.friendRequests.filter((r) => r.userId !== id),
              messageRequests: state.requests.messageRequests.filter((r) => r.userId !== id),
            }
          : null,
      };
    }
    case 'unblocked':
      return { ...state, blocks: (state.blocks ?? []).filter((b) => b.userId !== action.userId) };
    case 'active':
      return { ...state, activePeer: action.peerId };
    case 'read': {
      const t = state.threads?.find((x) => x.peerId === action.peerId);
      const was = t?.unread ?? 0;
      const me = state.me;
      return {
        ...state,
        threads: state.threads
          ? state.threads.map((x) => (x.peerId === action.peerId ? { ...x, unread: 0 } : x))
          : null,
        me:
          me && was > 0
            ? { ...me, unread: { ...me.unread, dms: Math.max(0, me.unread.dms - was) } }
            : me,
      };
    }
    case 'lobbySeen':
      return action.id > state.lobbySeen ? { ...state, lobbySeen: action.id } : state;
    case 'dmPolicy':
      return state.me ? { ...state, me: { ...state.me, dmPolicy: action.dmPolicy } } : state;
  }
}

// ---------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------

/** Lobby messages newer than the last one seen, not mine, not from a blocked user. */
export function lobbyUnread(state: ChatState): number {
  if (!state.lobby || !state.me) return 0;
  const blocked = blockedSet(state);
  const meId = state.me.userId;
  return state.lobby.filter((m) => m.id > state.lobbySeen && m.userId !== meId && !blocked.has(m.userId))
    .length;
}

/** Pending incoming requests: the fetched list when we have it, else ChatMe's count. */
export function requestCount(state: ChatState): number {
  if (state.requests) {
    return state.requests.friendRequests.length + state.requests.messageRequests.length;
  }
  return state.me?.unread.requests ?? 0;
}

export function dmUnread(state: ChatState): number {
  return state.me?.unread.dms ?? 0;
}

/** The number on the Chat tab and the floating bubble: unread DMs + requests. */
export function badgeCount(state: ChatState): number {
  return dmUnread(state) + requestCount(state);
}

/** Drops messages from users in a block relation (belt and braces over the server). */
export function visibleMessages(
  messages: ChatMessageView[],
  blockedIds: ReadonlySet<number>,
): ChatMessageView[] {
  if (blockedIds.size === 0) return messages;
  return messages.filter((m) => !blockedIds.has(m.userId));
}
