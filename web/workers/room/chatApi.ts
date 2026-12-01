/**
 * Chat REST endpoints, /api/chat/* (contract: chat-contract.md, chatTypes.ts).
 *
 * Every send (lobby, DM, group, team) runs the same pipeline, in this order:
 *   signed in? -> canPost(actor, surface, now) [Terms of Service, then mute,
 *   then the 24h gate for the lobby] -> filterMessage(body)
 *   -> checkRate(recentByUser(id, now - 60s), body, now) -> insert.
 * Sending a friend request also requires the current Terms.
 *
 * Group chats (`group:<id>`, user-made, friends only, max 12) and team chats
 * (`team:<id>`, members = users.team_id) live under /api/chat/groups*. They
 * follow DM rules (no 24h gate). Non-members get 404 for everything.
 *
 * Bot invisibility (hard rule): no response here contains a role, and none
 * differs depending on whether the other user is a bot. A bot is treated
 * exactly like a person with dm_policy 'nobody' who never answers: requests
 * to it are stored suppressed and the sender sees "Request sent" forever.
 * Blocks are silent the same way: requests across a block are suppressed and
 * DMs across one are stored as shadow (visible to the sender only).
 *
 * Message bodies are plain text; clients render them as text nodes only.
 */

import { requireUser, type AuthStore, type RequestContext } from './auth';
import { filterMessage } from './chatFilter';
import {
  canPost,
  checkRate,
  hasAcceptedTerms,
  reasonText,
  type ChatRefusalReason,
  type ChatSurface,
} from './chatPolicy';
import type { ChatApiStore, ChatUserRow, DmThreadRow } from './chatStore';
import {
  dmChannel,
  groupChannel,
  teamChannel,
  GROUP_MAX_MEMBERS,
  type ChatActorRow,
  type ChatChannel,
  type ChatMe,
  type ChatRejection,
  type DmPolicy,
  type DmThreadView,
  type FriendView,
  type GroupMemberView,
  type GroupView,
  type HubPublish,
  type HubPublisher,
  type ReportReason,
} from './chatTypes';

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

/** Reaches the Room DO's POST /__internal/chat-delete (index.ts builds it). */
export interface RoomChatDeleter {
  deleteMessage(code: string, messageId: number): Promise<void>;
}

export interface ChatDeps {
  auth: AuthStore;
  store: ChatApiStore;
  hub: HubPublisher;
  rooms: RoomChatDeleter;
  ctx: RequestContext;
}

export const PAGE_LIMIT = 50;
/** Messages a requester may send before the recipient accepts. */
export const REQUEST_MESSAGE_CAP = 3;
export const REQUEST_CAP_ERROR = 'Wait for them to accept your request.';
/** Distinct open reporters that hide a message automatically. */
export const AUTO_HIDE_REPORTS = 3;
export const REPORT_NOTE_MAX = 500;
export const PREVIEW_MAX = 140;
const THREAD_LIST_MAX = 200;
const RATE_LOOKBACK_MS = 60_000;

const REPORT_REASONS: readonly ReportReason[] = ['harassment', 'spam', 'inappropriate', 'other'];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Positive integer from a path segment / query value, else null. */
export function parseId(raw: string | null | undefined): number | null {
  if (raw == null || !/^\d{1,15}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const REJECT_STATUS: Record<ChatRefusalReason, number> = {
  terms: 403,
  muted: 403,
  too_new: 403,
  empty: 400,
  too_long: 400,
  blocked_language: 400,
  rate_limited: 429,
  duplicate: 429,
};

function rejection(
  reason: ChatRefusalReason,
  now: number,
  extra: { until?: number; retryAfterMs?: number } = {},
): Response {
  const body: ChatRejection = { error: reasonText(reason, extra.until, now), reason };
  if (extra.until != null) body.until = extra.until;
  if (extra.retryAfterMs != null) body.retryAfterMs = extra.retryAfterMs;
  return json(body, REJECT_STATUS[reason]);
}

/** Publishing is best-effort: a hub hiccup must never fail a send. */
export async function safePublish(hub: HubPublisher, p: HubPublish): Promise<void> {
  try {
    await hub.publish(p);
  } catch (err) {
    console.error('chat hub publish failed', err);
  }
}

async function safeOnline(hub: HubPublisher, ids: number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  try {
    return await hub.online(ids);
  } catch (err) {
    console.error('chat hub online failed', err);
    return [];
  }
}

/**
 * Tells everyone who could be showing a message that it is gone: the hub for
 * lobby / DM / group / team channels, the Room DO for room:<CODE> and its
 * side channels room:<CODE>:<side>.
 */
export async function announceRemoval(
  m: { channel: ChatChannel; id: number },
  d: Pick<ChatDeps, 'hub' | 'rooms' | 'store'>,
): Promise<void> {
  const { hub, rooms } = d;
  const event = { t: 'deleted' as const, channel: m.channel, messageId: m.id };
  if (m.channel === 'lobby') {
    await safePublish(hub, { targets: 'lobby', event });
    return;
  }
  const dm = /^dm:(\d+):(\d+)$/.exec(m.channel);
  if (dm) {
    await safePublish(hub, { targets: [Number(dm[1]), Number(dm[2])], event });
    return;
  }
  const ref = parseGroupChannel(m.channel);
  if (ref) {
    try {
      const ids = await channelMemberIds(d.store, ref);
      if (ids.length > 0) await safePublish(hub, { targets: ids, event });
    } catch (err) {
      console.error('group chat delete fan-out failed', err);
    }
    return;
  }
  const room = /^room:([A-Za-z0-9]+)(?::[ab])?$/.exec(m.channel);
  if (room && room[1]) {
    try {
      await rooms.deleteMessage(room[1].toUpperCase(), m.id);
    } catch (err) {
      console.error('room chat delete failed', err);
    }
  }
}

/** Participants of a dm:<a>:<b> channel, or null for any other channel. */
export function dmParticipants(channel: ChatChannel): [number, number] | null {
  const m = /^dm:(\d+):(\d+)$/.exec(channel);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

type Gate = { ok: true; body: string } | { ok: false; response: Response };

/** canPost -> filterMessage -> checkRate. `extraCheck` runs between filter and rate. */
async function sendGate(
  store: ChatApiStore,
  actor: ChatActorRow,
  surface: ChatSurface,
  raw: unknown,
  now: number,
  extraCheck?: () => Promise<Response | null>,
): Promise<Gate> {
  const decision = canPost(actor, surface, now);
  if (!decision.ok) {
    return {
      ok: false,
      response: rejection(decision.reason, now, decision.until != null ? { until: decision.until } : {}),
    };
  }
  const filtered = filterMessage(typeof raw === 'string' ? raw : '');
  if (!filtered.ok) return { ok: false, response: rejection(filtered.reason, now) };
  if (extraCheck) {
    const blocked = await extraCheck();
    if (blocked) return { ok: false, response: blocked };
  }
  const rate = checkRate(await store.recentByUser(actor.id, now - RATE_LOOKBACK_MS), filtered.body, now);
  if (!rate.ok) return { ok: false, response: rejection(rate.reason, now, { retryAfterMs: rate.retryAfterMs }) };
  return { ok: true, body: filtered.body };
}

function peerOf(t: { userA: number; userB: number }, me: number): number {
  return t.userA === me ? t.userB : t.userA;
}

type ThreadAccess = 'open' | 'outgoing' | 'incoming' | 'none';

/** What this viewer may see of a thread. */
function accessOf(t: DmThreadRow | null, me: number): ThreadAccess {
  if (!t) return 'none';
  if (t.status === 'open') return 'open';
  if (t.requestedBy === me) return 'outgoing';
  return t.suppressed ? 'none' : 'incoming';
}

async function threadView(
  store: ChatApiStore,
  me: number,
  t: DmThreadRow,
  peerUsername: string,
): Promise<DmThreadView> {
  const channel = dmChannel(t.userA, t.userB);
  const lastMessage = await store.lastVisibleDm(channel, me);
  const unread =
    t.status === 'open' ? await store.unreadCount(channel, me, await store.getRead(me, channel)) : 0;
  return { peerId: peerOf(t, me), peerUsername, status: t.status, lastMessage, unread };
}

async function incomingRequests(store: ChatApiStore, me: number) {
  const friendships = await store.friendshipsFor(me);
  const friendIn = friendships.filter((f) => f.status === 'pending' && f.requestedBy !== me && !f.suppressed);
  const threads = await store.threadsFor(me, THREAD_LIST_MAX);
  const threadIn = threads.filter((t) => accessOf(t, me) === 'incoming');
  return { friendIn, threadIn };
}

async function resolvePeer(store: ChatApiStore, b: Record<string, unknown>): Promise<ChatUserRow | null> {
  if (typeof b.toUserId === 'number' && Number.isSafeInteger(b.toUserId)) return store.findUserById(b.toUserId);
  if (typeof b.userId === 'number' && Number.isSafeInteger(b.userId)) return store.findUserById(b.userId);
  const name = typeof b.to === 'string' ? b.to : typeof b.username === 'string' ? b.username : null;
  if (name == null || name.trim() === '') return null;
  return store.findUserByName(name.trim());
}

const NO_SUCH_USER = { error: 'No such user' };
const NOT_SELF = { error: "You can't do that with your own account." };

// ---------------------------------------------------------------------------
// Me / settings
// ---------------------------------------------------------------------------

async function handleMe(d: ChatDeps, me: ChatActorRow): Promise<Response> {
  const now = d.ctx.now;
  const user = await d.store.findUserById(me.id);
  const { friendIn, threadIn } = await incomingRequests(d.store, me.id);
  const threads = await d.store.threadsFor(me.id, THREAD_LIST_MAX);
  let dms = 0;
  for (const t of threads) {
    if (t.status !== 'open') continue;
    const channel = dmChannel(t.userA, t.userB);
    dms += await d.store.unreadCount(channel, me.id, await d.store.getRead(me.id, channel));
  }
  const team = await d.store.userTeam(me.id);
  const groupChannels = (await d.store.groupsFor(me.id)).map((g) => groupChannel(g.id));
  if (team) groupChannels.push(teamChannel(team.id));
  let groups = 0;
  for (const channel of groupChannels) {
    groups += await d.store.channelUnread(channel, me.id, await d.store.getRead(me.id, channel));
  }
  const body: ChatMe = {
    userId: me.id,
    username: me.username,
    dmPolicy: user?.dmPolicy ?? 'everyone',
    mutedUntil: me.chatMutedUntil != null && me.chatMutedUntil > now ? me.chatMutedUntil : null,
    canPost: {
      lobby: canPost(me, 'lobby', now),
      room: canPost(me, 'room', now),
      dm: canPost(me, 'dm', now),
    },
    unread: { dms, requests: friendIn.length + threadIn.length, groups },
    team,
  };
  return json(body);
}

async function handleSettings(d: ChatDeps, me: ChatActorRow, request: Request): Promise<Response> {
  const b = await readBody(request);
  const policy = b?.dmPolicy;
  if (policy !== 'everyone' && policy !== 'nobody') return json({ error: 'dmPolicy must be everyone or nobody' }, 400);
  await d.store.setDmPolicy(me.id, policy as DmPolicy);
  return json({ ok: true, dmPolicy: policy });
}

// ---------------------------------------------------------------------------
// Lobby
// ---------------------------------------------------------------------------

async function handleLobbyList(d: ChatDeps, me: ChatActorRow, url: URL): Promise<Response> {
  const before = parseId(url.searchParams.get('before'));
  const messages = await d.store.listChannel('lobby', me.id, {
    limit: PAGE_LIMIT,
    ...(before != null ? { beforeId: before } : {}),
  });
  return json({ messages });
}

async function handleLobbyPost(d: ChatDeps, me: ChatActorRow, request: Request): Promise<Response> {
  const now = d.ctx.now;
  const b = await readBody(request);
  const gate = await sendGate(d.store, me, 'lobby', b?.body, now);
  if (!gate.ok) return gate.response;
  const message = await d.store.insertMessage({ channel: 'lobby', userId: me.id, body: gate.body, createdAt: now });
  const exclude = await d.store.blockedPeers(me.id);
  await safePublish(d.hub, {
    targets: 'lobby',
    ...(exclude.length > 0 ? { exclude } : {}),
    event: { t: 'message', message },
  });
  return json({ message });
}

// ---------------------------------------------------------------------------
// DMs
// ---------------------------------------------------------------------------

async function handleDmList(d: ChatDeps, me: ChatActorRow): Promise<Response> {
  const rows = (await d.store.threadsFor(me.id, THREAD_LIST_MAX)).filter((t) => {
    const a = accessOf(t, me.id);
    return a === 'open' || a === 'outgoing';
  });
  const names = await d.store.usernames(rows.map((t) => peerOf(t, me.id)));
  const threads: DmThreadView[] = [];
  for (const t of rows) threads.push(await threadView(d.store, me.id, t, names.get(peerOf(t, me.id)) ?? ''));
  // Newest first by what this viewer can see (shadow traffic never reorders).
  const key = (v: DmThreadView, t: DmThreadRow) => v.lastMessage?.createdAt ?? t.createdAt;
  const order = threads.map((v, i) => ({ v, k: key(v, rows[i] as DmThreadRow), i }));
  order.sort((x, y) => y.k - x.k || x.i - y.i);
  return json({ threads: order.map((o) => o.v) });
}

async function handleDmThread(d: ChatDeps, me: ChatActorRow, peerId: number, url: URL): Promise<Response> {
  const thread = await d.store.getThread(me.id, peerId);
  if (peerId === me.id || accessOf(thread, me.id) === 'none' || !thread) {
    return json({ error: 'No such conversation' }, 404);
  }
  const peer = await d.store.findUserById(peerId);
  const before = parseId(url.searchParams.get('before'));
  const channel = dmChannel(me.id, peerId);
  const messages = await d.store.listDm(channel, me.id, {
    limit: PAGE_LIMIT,
    ...(before != null ? { beforeId: before } : {}),
  });
  return json({ thread: await threadView(d.store, me.id, thread, peer?.username ?? ''), messages });
}

async function handleDmSend(d: ChatDeps, me: ChatActorRow, request: Request): Promise<Response> {
  const now = d.ctx.now;
  const b = await readBody(request);
  if (!b) return json({ error: 'invalid body' }, 400);
  const peer = await resolvePeer(d.store, b);
  if (!peer) return json(NO_SUCH_USER, 404);
  if (peer.id === me.id) return json(NOT_SELF, 400);

  const channel = dmChannel(me.id, peer.id);
  const existing = await d.store.getThread(me.id, peer.id);

  const gate = await sendGate(d.store, me, 'dm', b.body, now, async () => {
    if (existing && existing.status === 'request' && existing.requestedBy === me.id) {
      const sent = await d.store.countMessagesBy(channel, me.id);
      if (sent >= REQUEST_MESSAGE_CAP) return json({ error: REQUEST_CAP_ERROR }, 409);
    }
    return null;
  });
  if (!gate.ok) return gate.response;

  const blocked = await d.store.hasBlock(me.id, peer.id);
  const friendship = await d.store.getFriendship(me.id, peer.id);
  const friends = friendship?.status === 'accepted';

  let thread: DmThreadRow;
  let openedByReply = false;
  if (friends) {
    thread = {
      userA: me.id,
      userB: peer.id,
      status: 'open',
      requestedBy: existing?.requestedBy ?? me.id,
      suppressed: false,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
  } else if (!existing) {
    thread = {
      userA: me.id,
      userB: peer.id,
      status: 'request',
      requestedBy: me.id,
      suppressed: peer.role === 'bot' || peer.dmPolicy === 'nobody' || blocked,
      createdAt: now,
      updatedAt: now,
    };
  } else if (existing.status === 'request' && existing.requestedBy !== me.id && !blocked) {
    // Answering someone's request accepts it.
    thread = { ...existing, status: 'open', suppressed: false, updatedAt: now };
    openedByReply = true;
  } else {
    thread = { ...existing, updatedAt: now };
  }

  const message = await d.store.insertMessage({
    channel,
    userId: me.id,
    body: gate.body,
    createdAt: now,
    shadow: blocked,
  });
  await d.store.putThread(thread);

  if (blocked) {
    await safePublish(d.hub, { targets: [me.id], event: { t: 'message', message } });
  } else if (thread.status === 'open') {
    await safePublish(d.hub, { targets: [me.id, peer.id], event: { t: 'message', message } });
    if (openedByReply) await safePublish(d.hub, { targets: [me.id, peer.id], event: { t: 'requests' } });
  } else {
    await safePublish(d.hub, { targets: [me.id], event: { t: 'message', message } });
    if (!thread.suppressed) await safePublish(d.hub, { targets: [peer.id], event: { t: 'requests' } });
  }

  return json({ thread: await threadView(d.store, me.id, thread, peer.username), message });
}

async function handleDmRead(d: ChatDeps, me: ChatActorRow, peerId: number, request: Request): Promise<Response> {
  const b = await readBody(request);
  const lastId = b?.lastId;
  if (typeof lastId !== 'number' || !Number.isSafeInteger(lastId) || lastId < 0) {
    return json({ error: 'lastId must be a message id' }, 400);
  }
  if (peerId !== me.id) await d.store.setRead(me.id, dmChannel(me.id, peerId), lastId);
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

async function handleRequestsList(d: ChatDeps, me: ChatActorRow): Promise<Response> {
  const { friendIn, threadIn } = await incomingRequests(d.store, me.id);
  const names = await d.store.usernames([
    ...friendIn.map((f) => peerOf(f, me.id)),
    ...threadIn.map((t) => peerOf(t, me.id)),
  ]);
  const friendRequests = friendIn.map((f) => {
    const id = peerOf(f, me.id);
    return { userId: id, username: names.get(id) ?? '', createdAt: f.createdAt };
  });
  const messageRequests = [];
  for (const t of threadIn) {
    const id = peerOf(t, me.id);
    const last = await d.store.lastVisibleDm(dmChannel(t.userA, t.userB), me.id);
    messageRequests.push({
      userId: id,
      username: names.get(id) ?? '',
      preview: (last?.body ?? '').slice(0, PREVIEW_MAX),
      createdAt: t.createdAt,
    });
  }
  return json({ friendRequests, messageRequests });
}

async function handleRequestAction(
  d: ChatDeps,
  me: ChatActorRow,
  peerId: number,
  action: 'accept' | 'decline',
): Promise<Response> {
  const t = await d.store.getThread(me.id, peerId);
  if (!t || accessOf(t, me.id) !== 'incoming') return json({ error: 'No such request' }, 404);
  if (action === 'accept') {
    await d.store.putThread({ ...t, status: 'open', suppressed: false, updatedAt: d.ctx.now });
    await safePublish(d.hub, { targets: [me.id, peerId], event: { t: 'requests' } });
  } else {
    // The requester keeps seeing "Request sent"; only the recipient's view changes.
    await d.store.putThread({ ...t, suppressed: true });
    await safePublish(d.hub, { targets: [me.id], event: { t: 'requests' } });
  }
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Friends
// ---------------------------------------------------------------------------

async function openThreadIfAny(store: ChatApiStore, a: number, b: number, now: number): Promise<void> {
  const t = await store.getThread(a, b);
  if (t && (t.status !== 'open' || t.suppressed)) {
    await store.putThread({ ...t, status: 'open', suppressed: false, updatedAt: now });
  }
}

async function acceptFriendship(d: ChatDeps, me: number, peer: number, row: { createdAt: number; requestedBy: number }) {
  const now = d.ctx.now;
  await d.store.putFriendship({
    userA: me,
    userB: peer,
    status: 'accepted',
    requestedBy: row.requestedBy,
    suppressed: false,
    createdAt: row.createdAt,
    acceptedAt: now,
  });
  await openThreadIfAny(d.store, me, peer, now);
  await safePublish(d.hub, { targets: [me, peer], event: { t: 'friends' } });
}

async function handleFriendsList(d: ChatDeps, me: ChatActorRow): Promise<Response> {
  const rows = await d.store.friendshipsFor(me.id);
  const accepted = rows.filter((f) => f.status === 'accepted').map((f) => peerOf(f, me.id));
  const outgoingIds = rows
    .filter((f) => f.status === 'pending' && f.requestedBy === me.id)
    .map((f) => peerOf(f, me.id));
  const names = await d.store.usernames([...accepted, ...outgoingIds]);
  const online = new Set(await safeOnline(d.hub, accepted));
  const friends: FriendView[] = accepted
    .map((id) => ({ userId: id, username: names.get(id) ?? '', online: online.has(id) }))
    .sort((a, b) => a.username.localeCompare(b.username));
  const outgoing = outgoingIds.map((id) => ({ userId: id, username: names.get(id) ?? '' }));
  return json({ friends, outgoing });
}

async function handleFriendRequest(d: ChatDeps, me: ChatActorRow, request: Request): Promise<Response> {
  const now = d.ctx.now;
  if (!hasAcceptedTerms(me)) return rejection('terms', now);
  const b = await readBody(request);
  if (!b) return json({ error: 'invalid body' }, 400);
  const peer = await resolvePeer(d.store, b);
  if (!peer) return json(NO_SUCH_USER, 404);
  if (peer.id === me.id) return json(NOT_SELF, 400);

  const blocked = await d.store.hasBlock(me.id, peer.id);
  const f = await d.store.getFriendship(me.id, peer.id);
  if (f?.status === 'accepted') return json({ status: 'accepted' });
  if (f && f.requestedBy === peer.id) {
    // They already asked me: asking back accepts (unless a block sits between us).
    if (blocked) return json({ status: 'sent' });
    await acceptFriendship(d, me.id, peer.id, f);
    return json({ status: 'accepted' });
  }
  if (f) return json({ status: 'sent' });

  const suppressed = peer.role === 'bot' || blocked;
  await d.store.putFriendship({
    userA: me.id,
    userB: peer.id,
    status: 'pending',
    requestedBy: me.id,
    suppressed,
    createdAt: now,
    acceptedAt: null,
  });
  if (!suppressed) await safePublish(d.hub, { targets: [peer.id], event: { t: 'requests' } });
  return json({ status: 'sent' });
}

async function handleFriendAction(
  d: ChatDeps,
  me: ChatActorRow,
  peerId: number,
  action: 'accept' | 'decline' | 'remove',
): Promise<Response> {
  const f = await d.store.getFriendship(me.id, peerId);
  if (action === 'remove') {
    if (f && (f.status === 'accepted' || f.requestedBy === me.id)) {
      await d.store.deleteFriendship(me.id, peerId);
      const targets = f.status === 'accepted' ? [me.id, peerId] : [me.id];
      await safePublish(d.hub, { targets, event: { t: 'friends' } });
    }
    return json({ ok: true });
  }
  if (!f || f.status !== 'pending' || f.requestedBy === me.id || f.suppressed) {
    return json({ error: 'No such request' }, 404);
  }
  if (action === 'accept') {
    if (await d.store.hasBlock(me.id, peerId)) return json({ error: 'No such request' }, 404);
    await acceptFriendship(d, me.id, peerId, f);
  } else {
    await d.store.putFriendship({ ...f, suppressed: true });
    await safePublish(d.hub, { targets: [me.id], event: { t: 'requests' } });
  }
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

async function handleBlock(d: ChatDeps, me: ChatActorRow, request: Request): Promise<Response> {
  const b = await readBody(request);
  if (!b) return json({ error: 'invalid body' }, 400);
  const peer = await resolvePeer(d.store, b);
  if (!peer) return json(NO_SUCH_USER, 404);
  if (peer.id === me.id) return json(NOT_SELF, 400);
  await d.store.addBlock(me.id, peer.id, d.ctx.now);
  // Silent: only the blocker's own clients hear about it.
  await safePublish(d.hub, { targets: [me.id], event: { t: 'friends' } });
  await safePublish(d.hub, { targets: [me.id], event: { t: 'requests' } });
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

async function handleReport(d: ChatDeps, me: ChatActorRow, messageId: number, request: Request): Promise<Response> {
  const now = d.ctx.now;
  const msg = await d.store.getMessage(messageId);
  const parts = msg ? dmParticipants(msg.channel) : null;
  const groupRef = msg ? parseGroupChannel(msg.channel) : null;
  const visible =
    msg != null &&
    msg.deletedAt == null &&
    msg.hiddenAt == null &&
    (!msg.shadow || msg.userId === me.id) &&
    (parts == null || parts.includes(me.id)) &&
    (groupRef == null || (await loadGroup(d.store, me.id, groupRef)) != null);
  if (!msg || !visible) return json({ error: 'No such message' }, 404);
  if (msg.userId === me.id) return json({ error: "You can't report your own message." }, 400);

  const b = await readBody(request);
  const reason = b?.reason;
  if (typeof reason !== 'string' || !REPORT_REASONS.includes(reason as ReportReason)) {
    return json({ error: 'reason must be one of harassment, spam, inappropriate, other' }, 400);
  }
  const rawNote = typeof b?.note === 'string' ? b.note.trim().slice(0, REPORT_NOTE_MAX) : '';
  await d.store.addReport({
    messageId,
    reporterId: me.id,
    reason: reason as ReportReason,
    note: rawNote === '' ? null : rawNote,
    createdAt: now,
  });
  if ((await d.store.openReporterCount(messageId)) >= AUTO_HIDE_REPORTS) {
    await d.store.hideMessage(messageId, now);
    await announceRemoval(msg, d);
  }
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Group chats and team chats
// ---------------------------------------------------------------------------

export const GROUP_NAME_MAX = 40;
const GROUP_LIST_MAX = 100;
const NO_SUCH_GROUP = { error: 'No such group' };
export const GROUP_FRIENDS_ONLY_ERROR = 'You can only add friends to a group.';
export const GROUP_FULL_ERROR = `Groups can have at most ${GROUP_MAX_MEMBERS} members.`;
export const GROUP_OWNER_ONLY_ERROR = 'Only the group owner can do that.';
export const TEAM_CHAT_FIXED_ERROR = 'Team chat membership follows your team.';

export type GroupRef = { kind: 'group' | 'team'; id: number; channel: ChatChannel };

/** `group:<id>` / `team:<id>` (path segments may arrive percent-encoded), else null. */
export function parseGroupChannel(raw: string | null | undefined): GroupRef | null {
  if (raw == null) return null;
  let s = raw;
  try {
    s = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const m = /^(group|team):(\d{1,15})$/.exec(s);
  if (!m) return null;
  const id = parseId(m[2]);
  if (id == null) return null;
  const kind = m[1] === 'team' ? 'team' : 'group';
  return { kind, id, channel: kind === 'team' ? teamChannel(id) : groupChannel(id) };
}

/** Everyone a group / team channel's messages go to. */
async function channelMemberIds(store: ChatApiStore, ref: GroupRef): Promise<number[]> {
  if (ref.kind === 'team') return (await store.teamMembers(ref.id)).map((m) => m.userId);
  return (await store.groupMembers(ref.id)).map((m) => m.userId);
}

interface LoadedGroup {
  ref: GroupRef;
  name: string;
  ownerId: number | null;
  /** Longest-standing first for groups; by username for teams. */
  members: GroupMemberView[];
  /** For ordering the list when there are no messages yet. */
  activityAt: number;
}

/** The group / team chat as `me` may see it, or null when `me` is not a member. */
async function loadGroup(store: ChatApiStore, me: number, ref: GroupRef): Promise<LoadedGroup | null> {
  if (ref.kind === 'team') {
    const team = await store.userTeam(me);
    if (!team || team.id !== ref.id) return null;
    const members = (await store.teamMembers(ref.id)).map((m) => ({ ...m, role: 'member' as const }));
    return { ref, name: team.name, ownerId: null, members, activityAt: 0 };
  }
  const g = await store.getGroup(ref.id);
  if (!g) return null;
  const rows = await store.groupMembers(ref.id);
  if (!rows.some((m) => m.userId === me)) return null;
  const members = rows.map((m) => ({ userId: m.userId, username: m.username, role: m.role }));
  return { ref, name: g.name, ownerId: g.ownerId, members, activityAt: g.updatedAt };
}

async function groupView(store: ChatApiStore, me: number, g: LoadedGroup): Promise<GroupView> {
  const channel = g.ref.channel;
  const lastMessage = (await store.listChannel(channel, me, { limit: 1 }))[0] ?? null;
  const unread = await store.channelUnread(channel, me, await store.getRead(me, channel));
  return {
    channel,
    kind: g.ref.kind,
    id: g.ref.id,
    name: g.name,
    ownerId: g.ownerId,
    memberCount: g.members.length,
    lastMessage,
    unread,
  };
}

/** Trimmed, filtered group name, or a 400. Masked words are refused, not stored masked. */
function checkGroupName(raw: unknown): { ok: true; name: string } | { ok: false; response: Response } {
  const name = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (name.length === 0 || name.length > GROUP_NAME_MAX) {
    return { ok: false, response: json({ error: `Group names are 1-${GROUP_NAME_MAX} characters.` }, 400) };
  }
  const filtered = filterMessage(name);
  if (!filtered.ok) {
    return { ok: false, response: json({ error: "That name has language that isn't allowed." }, 400) };
  }
  const stars = (s: string) => s.split('*').length - 1;
  if (stars(filtered.body) !== stars(name)) {
    return { ok: false, response: json({ error: 'Pick a different name.' }, 400) };
  }
  return { ok: true, name };
}

async function isFriend(store: ChatApiStore, a: number, b: number): Promise<boolean> {
  return (await store.getFriendship(a, b))?.status === 'accepted';
}

async function publishGroups(d: ChatDeps, ids: number[]): Promise<void> {
  const targets = [...new Set(ids)];
  if (targets.length > 0) await safePublish(d.hub, { targets, event: { t: 'groups' } });
}

async function handleGroupsList(d: ChatDeps, me: ChatActorRow): Promise<Response> {
  const loaded: LoadedGroup[] = [];
  const team = await d.store.userTeam(me.id);
  if (team) {
    const g = await loadGroup(d.store, me.id, { kind: 'team', id: team.id, channel: teamChannel(team.id) });
    if (g) loaded.push(g);
  }
  for (const row of (await d.store.groupsFor(me.id)).slice(0, GROUP_LIST_MAX)) {
    const g = await loadGroup(d.store, me.id, { kind: 'group', id: row.id, channel: groupChannel(row.id) });
    if (g) loaded.push(g);
  }
  const views: GroupView[] = [];
  for (const g of loaded) views.push(await groupView(d.store, me.id, g));
  const order = views.map((v, i) => ({ v, k: v.lastMessage?.createdAt ?? (loaded[i] as LoadedGroup).activityAt, i }));
  order.sort((x, y) => y.k - x.k || x.i - y.i);
  return json({ groups: order.map((o) => o.v) });
}

async function handleGroupCreate(d: ChatDeps, me: ChatActorRow, request: Request): Promise<Response> {
  const now = d.ctx.now;
  const b = await readBody(request);
  if (!b) return json({ error: 'invalid body' }, 400);
  const name = checkGroupName(b.name);
  if (!name.ok) return name.response;
  const rawIds = b.memberIds ?? [];
  if (!Array.isArray(rawIds) || !rawIds.every((x) => typeof x === 'number' && Number.isSafeInteger(x))) {
    return json({ error: 'memberIds must be a list of user ids' }, 400);
  }
  const memberIds = [...new Set(rawIds as number[])].filter((id) => id !== me.id);
  if (memberIds.length > GROUP_MAX_MEMBERS - 1) return json({ error: GROUP_FULL_ERROR }, 400);
  for (const id of memberIds) {
    if (!(await isFriend(d.store, me.id, id))) return json({ error: GROUP_FRIENDS_ONLY_ERROR }, 400);
  }
  const id = await d.store.createGroup({ name: name.name, ownerId: me.id, memberIds, now });
  const g = await loadGroup(d.store, me.id, { kind: 'group', id, channel: groupChannel(id) });
  if (!g) return json({ error: 'could not create group' }, 500);
  await publishGroups(d, [me.id, ...memberIds]);
  return json({ group: await groupView(d.store, me.id, g) });
}

async function handleGroupGet(d: ChatDeps, me: ChatActorRow, g: LoadedGroup, url: URL): Promise<Response> {
  const before = parseId(url.searchParams.get('before'));
  const messages = await d.store.listChannel(g.ref.channel, me.id, {
    limit: PAGE_LIMIT,
    ...(before != null ? { beforeId: before } : {}),
  });
  return json({ group: await groupView(d.store, me.id, g), members: g.members, messages });
}

async function handleGroupPost(d: ChatDeps, me: ChatActorRow, g: LoadedGroup, request: Request): Promise<Response> {
  const now = d.ctx.now;
  const b = await readBody(request);
  const gate = await sendGate(d.store, me, 'group', b?.body, now);
  if (!gate.ok) return gate.response;
  const message = await d.store.insertMessage({ channel: g.ref.channel, userId: me.id, body: gate.body, createdAt: now });
  const exclude = await d.store.blockedPeers(me.id);
  await safePublish(d.hub, {
    targets: g.members.map((m) => m.userId),
    ...(exclude.length > 0 ? { exclude } : {}),
    event: { t: 'message', message },
  });
  return json({ message });
}

async function handleGroupRead(d: ChatDeps, me: ChatActorRow, g: LoadedGroup, request: Request): Promise<Response> {
  const b = await readBody(request);
  const lastId = b?.lastId;
  if (typeof lastId !== 'number' || !Number.isSafeInteger(lastId) || lastId < 0) {
    return json({ error: 'lastId must be a message id' }, 400);
  }
  await d.store.setRead(me.id, g.ref.channel, lastId);
  return json({ ok: true });
}

async function handleGroupRename(d: ChatDeps, me: ChatActorRow, g: LoadedGroup, request: Request): Promise<Response> {
  if (g.ownerId !== me.id) return json({ error: GROUP_OWNER_ONLY_ERROR }, 403);
  const b = await readBody(request);
  const name = checkGroupName(b?.name);
  if (!name.ok) return name.response;
  await d.store.renameGroup(g.ref.id, name.name, d.ctx.now);
  await publishGroups(d, g.members.map((m) => m.userId));
  return json({ group: await groupView(d.store, me.id, { ...g, name: name.name, activityAt: d.ctx.now }) });
}

async function handleGroupAdd(d: ChatDeps, me: ChatActorRow, g: LoadedGroup, request: Request): Promise<Response> {
  if (g.ownerId !== me.id) return json({ error: GROUP_OWNER_ONLY_ERROR }, 403);
  const b = await readBody(request);
  const userId = b?.userId;
  if (typeof userId !== 'number' || !Number.isSafeInteger(userId)) return json({ error: 'userId is required' }, 400);
  if (!g.members.some((m) => m.userId === userId)) {
    if (!(await isFriend(d.store, me.id, userId))) return json({ error: GROUP_FRIENDS_ONLY_ERROR }, 400);
    if (g.members.length >= GROUP_MAX_MEMBERS) return json({ error: GROUP_FULL_ERROR }, 400);
    await d.store.addGroupMember(g.ref.id, userId, me.id, d.ctx.now);
    await publishGroups(d, [...g.members.map((m) => m.userId), userId]);
  }
  const fresh = await loadGroup(d.store, me.id, g.ref);
  return json({ group: await groupView(d.store, me.id, fresh ?? g) });
}

async function handleGroupRemove(d: ChatDeps, me: ChatActorRow, g: LoadedGroup, userId: number): Promise<Response> {
  if (g.ownerId !== me.id) return json({ error: GROUP_OWNER_ONLY_ERROR }, 403);
  if (userId === me.id) return json({ error: 'Leave the group instead.' }, 400);
  if (!g.members.some((m) => m.userId === userId)) return json({ error: 'No such member' }, 404);
  await d.store.removeGroupMember(g.ref.id, userId);
  await publishGroups(d, g.members.map((m) => m.userId));
  const fresh = await loadGroup(d.store, me.id, g.ref);
  return json({ group: await groupView(d.store, me.id, fresh ?? g) });
}

/** Owner leaving hands the group to the longest-standing member; the last one out deletes it. */
async function handleGroupLeave(d: ChatDeps, me: ChatActorRow, g: LoadedGroup): Promise<Response> {
  const now = d.ctx.now;
  const rest = g.members.filter((m) => m.userId !== me.id);
  if (rest.length === 0) {
    await d.store.deleteGroup(g.ref.id);
  } else {
    await d.store.removeGroupMember(g.ref.id, me.id);
    const heir = rest[0];
    if (g.ownerId === me.id && heir) await d.store.setGroupOwner(g.ref.id, heir.userId, now);
  }
  await publishGroups(d, g.members.map((m) => m.userId));
  return json({ ok: true });
}

async function dispatchGroups(
  d: ChatDeps,
  me: ChatActorRow,
  request: Request,
  url: URL,
  segs: string[],
): Promise<Response> {
  const method = request.method;
  const want = (m: string, fn: () => Promise<Response>) => (method === m ? fn() : Promise.resolve(methodNotAllowed()));
  const n = segs.length;
  if (n === 1) {
    if (method === 'GET') return handleGroupsList(d, me);
    if (method === 'POST') return handleGroupCreate(d, me, request);
    return methodNotAllowed();
  }
  const ref = parseGroupChannel(segs[1]);
  if (!ref) return json(NO_SUCH_GROUP, 404);
  const g = await loadGroup(d.store, me.id, ref);
  if (!g) return json(NO_SUCH_GROUP, 404);
  const [, , c, e, f] = segs;

  if (n === 2) return want('GET', () => handleGroupGet(d, me, g, url));
  if (n === 3 && c === 'messages') return want('POST', () => handleGroupPost(d, me, g, request));
  if (n === 3 && c === 'read') return want('POST', () => handleGroupRead(d, me, g, request));

  const manage =
    (n === 3 && (c === 'rename' || c === 'members' || c === 'leave')) ||
    (n === 5 && c === 'members' && f === 'remove' && parseId(e) != null);
  if (!manage) return json({ error: 'not found' }, 404);
  if (method !== 'POST') return methodNotAllowed();
  if (ref.kind === 'team') return json({ error: TEAM_CHAT_FIXED_ERROR }, 400);
  if (c === 'rename') return handleGroupRename(d, me, g, request);
  if (c === 'leave') return handleGroupLeave(d, me, g);
  if (n === 3) return handleGroupAdd(d, me, g, request);
  return handleGroupRemove(d, me, g, parseId(e) as number);
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

function methodNotAllowed(): Response {
  return json({ error: 'method not allowed' }, 405);
}

/**
 * Handles /api/chat/* (except /api/chat/ws, which index.ts forwards to the
 * ChatHub DO). Returns null for paths outside /api/chat/.
 */
export async function handleChat(request: Request, d: ChatDeps): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith('/api/chat/')) return null;
  const segs = path.slice('/api/chat/'.length).split('/');
  const method = request.method;

  const user = await requireUser(request, d.auth, d.ctx.now);
  if (!user) return json({ error: 'not signed in' }, 401);
  const me = await d.store.getActor(user.id);
  if (!me) return json({ error: 'not signed in' }, 401);

  const [a, b, c] = segs;
  const n = segs.length;
  const want = (m: string, fn: () => Promise<Response>) => (method === m ? fn() : Promise.resolve(methodNotAllowed()));

  if (n === 1 && a === 'me') return want('GET', () => handleMe(d, me));
  if (n === 1 && a === 'settings') return want('POST', () => handleSettings(d, me, request));

  if (n === 1 && a === 'lobby') {
    if (method === 'GET') return handleLobbyList(d, me, url);
    if (method === 'POST') return handleLobbyPost(d, me, request);
    return methodNotAllowed();
  }

  if (a === 'dms') {
    if (n === 1) {
      if (method === 'GET') return handleDmList(d, me);
      if (method === 'POST') return handleDmSend(d, me, request);
      return methodNotAllowed();
    }
    const peerId = parseId(b);
    if (peerId == null) return json({ error: 'No such conversation' }, 404);
    if (n === 2) return want('GET', () => handleDmThread(d, me, peerId, url));
    if (n === 3 && c === 'read') return want('POST', () => handleDmRead(d, me, peerId, request));
  }

  if (a === 'requests') {
    if (n === 1) return want('GET', () => handleRequestsList(d, me));
    const peerId = parseId(b);
    if (n === 3 && peerId != null && (c === 'accept' || c === 'decline')) {
      return want('POST', () => handleRequestAction(d, me, peerId, c));
    }
  }

  if (a === 'friends') {
    if (n === 1) {
      if (method === 'GET') return handleFriendsList(d, me);
      if (method === 'POST') return handleFriendRequest(d, me, request);
      return methodNotAllowed();
    }
    const peerId = parseId(b);
    if (n === 3 && peerId != null && (c === 'accept' || c === 'decline' || c === 'remove')) {
      return want('POST', () => handleFriendAction(d, me, peerId, c));
    }
  }

  if (a === 'blocks') {
    if (n === 1) {
      if (method === 'GET') return json({ blocks: await d.store.listBlocks(me.id) });
      if (method === 'POST') return handleBlock(d, me, request);
      return methodNotAllowed();
    }
    const peerId = parseId(b);
    if (n === 3 && peerId != null && c === 'remove') {
      return want('POST', async () => {
        await d.store.removeBlock(me.id, peerId);
        await safePublish(d.hub, { targets: [me.id], event: { t: 'friends' } });
        return json({ ok: true });
      });
    }
  }

  if (a === 'groups') return dispatchGroups(d, me, request, url, segs);

  if (a === 'messages' && n === 3 && c === 'report') {
    const id = parseId(b);
    if (id == null) return json({ error: 'No such message' }, 404);
    return want('POST', () => handleReport(d, me, id, request));
  }

  return json({ error: 'not found' }, 404);
}

