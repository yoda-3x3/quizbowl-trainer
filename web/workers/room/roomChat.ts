/**
 * Room chat decisions. OWNED FILE.
 *
 * Pure apart from the ChatStore it is handed: no websockets, no Date.now(),
 * randomness passed in, so room.ts stays a thin shell and every rule here is
 * unit-testable with an in-memory store.
 *
 *   Lock      sending is closed while a question is read or a buzz is open,
 *             when lockDuringQuestions is on. Match rooms always lock; in a
 *             casual room the host (first signed-in, connected joiner) may
 *             turn that off.
 *   Send      signed in -> canPost (Terms, mute, 24h) -> locked ->
 *             filterMessage -> checkRate -> insert. Identity is the socket's
 *             account, never the client-chosen PlayerView name. A player
 *             with a side may also use that side's channel
 *             room:<CODE>:<side> (same lock and pipeline), delivered only to
 *             sockets on that side. Bots never post there.
 *   Fan-out   a message never reaches a socket whose account is in a block
 *             relation with the sender, in either direction.
 *   Bots      a bot player sometimes says something at the start of a match,
 *             after a notable question, and at the end. At most one line per
 *             event, 5 per match, delivered after a human-like delay and
 *             never while chat is locked.
 *
 * Imports from engine.ts are type-only: engine.ts imports this module at
 * runtime (snapshot + host), so a runtime import back would be a cycle.
 */

import type { PlayerRecord, RoomState } from './engine';
import type { RoomSnapshot, ServerMessage, Side } from './protocol';
import type { ChatMessageView, ChatStore } from './chatTypes';
import { roomChannel, roomSideChannel } from './chatTypes';
import { canPost, checkRate } from './chatPolicy';
import { filterMessage } from './chatFilter';

// ---------------------------------------------------------------------------
// State kept on RoomState (persisted with the room)
// ---------------------------------------------------------------------------

export interface RoomChatSettings {
  /** Casual rooms only; match rooms ignore it and always lock. */
  lockDuringQuestions: boolean;
  /** Casual rooms only; null in match rooms. */
  hostPlayerId: string | null;
}

export type ChatEventKind = 'neg' | 'power' | 'correct';

export interface PendingBotLine {
  botUserId: number;
  body: string;
  dueAt: number;
}

export interface BotChatState {
  /** Bot lines delivered in this room (= this match, for a match room). */
  sent: number;
  matchStartDone: boolean;
  matchEndDone: boolean;
  /** What happened on the question being played, for its resolution. */
  question: { events: Array<{ playerId: string; kind: ChatEventKind }>; resolved: boolean } | null;
  /** At most one line waits at a time. */
  pending: PendingBotLine | null;
}

/** Mirrors botChat.BotMoment (kept local so this module has no runtime dep on it). */
export type RoomBotMoment =
  | 'match_start'
  | 'opp_neg'
  | 'self_neg'
  | 'opp_power'
  | 'self_power'
  | 'opp_correct'
  | 'win'
  | 'loss';

export const BOT_CHAT_PROBABILITY = 0.35;
export const BOT_CHAT_MAX_PER_MATCH = 5;
export const BOT_CHAT_DELAY_MIN_MS = 1500;
export const BOT_CHAT_DELAY_MAX_MS = 5000;
/** A line that could not go out within this long of its due time is dropped. */
export const BOT_CHAT_MAX_LATE_MS = 10_000;

export const CHAT_HISTORY_WINDOW_MS = 60 * 60 * 1000;
export const CHAT_HISTORY_LIMIT = 50;
export const CHAT_RATE_LOOKBACK_MS = 60_000;

function settings(s: RoomState): RoomChatSettings {
  if (!s.chat) s.chat = { lockDuringQuestions: true, hostPlayerId: null };
  return s.chat;
}

function botChat(s: RoomState): BotChatState {
  if (!s.botChat) {
    s.botChat = { sent: 0, matchStartDone: false, matchEndDone: false, question: null, pending: null };
  }
  return s.botChat;
}

// ---------------------------------------------------------------------------
// Lock and host
// ---------------------------------------------------------------------------

export function lockDuringQuestions(s: RoomState): boolean {
  if (s.match) return true;
  return s.chat?.lockDuringQuestions ?? true;
}

export function isChatLocked(s: RoomState): boolean {
  return lockDuringQuestions(s) && (s.phase === 'reading' || s.phase === 'buzzed');
}

export function chatSnapshot(s: RoomState): NonNullable<RoomSnapshot['chat']> {
  return {
    locked: isChatLocked(s),
    lockDuringQuestions: lockDuringQuestions(s),
    hostPlayerId: s.match ? null : (s.chat?.hostPlayerId ?? null),
  };
}

function hostEligible(p: PlayerRecord | undefined): p is PlayerRecord {
  return Boolean(p && !p.bot && p.userId && p.connected);
}

/**
 * Keep the host valid: the current host while they are a connected,
 * signed-in human; otherwise the earliest-joined player who is. Called by
 * engine.join / leave / addBot before they build a snapshot.
 */
export function refreshHost(s: RoomState): void {
  const c = settings(s);
  if (s.match) {
    c.hostPlayerId = null;
    return;
  }
  if (c.hostPlayerId && hostEligible(s.players[c.hostPlayerId])) return;
  const next = Object.values(s.players).find(hostEligible);
  c.hostPlayerId = next ? next.id : null;
}

export type ChatLockResult = { ok: true } | { ok: false; error: string };

/**
 * {t:'chatLock'}: only the host of a casual room. `socketUserId` must be the
 * host's account too, since player ids are client-supplied on join.
 */
export function setChatLock(
  s: RoomState,
  playerId: string,
  socketUserId: number | undefined,
  value: unknown,
): ChatLockResult {
  if (s.match) return { ok: false, error: 'chat lock is fixed in match rooms' };
  const c = settings(s);
  const host = c.hostPlayerId ? s.players[c.hostPlayerId] : undefined;
  if (!host || host.id !== playerId || !socketUserId || host.userId !== socketUserId) {
    return { ok: false, error: 'only the host can change the chat lock' };
  }
  c.lockDuringQuestions = Boolean(value);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Send pipeline
// ---------------------------------------------------------------------------

export type ChatRejectedMessage = Extract<ServerMessage, { t: 'chatRejected' }>;

export type RoomChatSendResult =
  | { ok: true; message: ChatMessageView }
  | { ok: false; reply: ChatRejectedMessage };

/**
 * A human's {t:'chat'}, or with `side` set their {t:'teamChat'} (the side
 * channel room:<CODE>:<side>; the caller passes the player's current side).
 * `userId` is the socket's account (undefined = guest). Store errors are
 * thrown for the caller to log; a null store with a signed-in sender throws
 * too (chat unavailable).
 */
export async function sendRoomChat(d: {
  store: ChatStore | null;
  s: RoomState;
  userId: number | undefined;
  body: unknown;
  now: number;
  side?: Side;
}): Promise<RoomChatSendResult> {
  const reject = (r: Omit<ChatRejectedMessage, 't' | 'side'>): RoomChatSendResult => ({
    ok: false,
    reply: { t: 'chatRejected', ...r, ...(d.side ? { side: d.side } : {}) },
  });
  if (!d.userId) return reject({ reason: 'signed_out' });
  if (!d.store) throw new Error('chat store unavailable');

  const actor = await d.store.getActor(d.userId);
  if (!actor) return reject({ reason: 'signed_out' });

  // Terms -> mute -> 24h gate, all inside canPost.
  const gate = canPost(actor, 'room', d.now);
  if (!gate.ok) return reject({ reason: gate.reason, ...(gate.until != null ? { until: gate.until } : {}) });

  if (isChatLocked(d.s)) return reject({ reason: 'locked' });

  const filtered = filterMessage(typeof d.body === 'string' ? d.body : '');
  if (!filtered.ok) return reject({ reason: filtered.reason });

  const recent = await d.store.recentByUser(actor.id, d.now - CHAT_RATE_LOOKBACK_MS);
  const rate = checkRate(recent, filtered.body, d.now);
  if (!rate.ok) return reject({ reason: rate.reason, retryAfterMs: rate.retryAfterMs });

  const message = await d.store.insertMessage({
    channel: d.side ? roomSideChannel(d.s.code, d.side) : roomChannel(d.s.code),
    userId: actor.id,
    body: filtered.body,
    createdAt: d.now,
  });
  return { ok: true, message };
}

/**
 * Which sockets get a message from `senderId`. A viewer is skipped when its
 * cached block list (loaded on join, either direction) has the sender, or
 * the sender's current block list has the viewer. Guests see everything.
 */
export function chatRecipients<K>(
  viewers: Iterable<{ key: K; userId?: number; blocked?: ReadonlySet<number> }>,
  senderId: number,
  senderBlocked: ReadonlySet<number>,
): K[] {
  const out: K[] = [];
  for (const v of viewers) {
    if (v.userId && (v.blocked?.has(senderId) || senderBlocked.has(v.userId))) continue;
    out.push(v.key);
  }
  return out;
}

/**
 * Viewers of a side channel: only sockets whose player is on `side`, then
 * the usual block filtering.
 */
export function sideChatRecipients<K>(
  viewers: Iterable<{ key: K; userId?: number; blocked?: ReadonlySet<number>; side?: Side }>,
  side: Side,
  senderId: number,
  senderBlocked: ReadonlySet<number>,
): K[] {
  return chatRecipients(
    [...viewers].filter((v) => v.side === side),
    senderId,
    senderBlocked,
  );
}

/**
 * What a socket gets right after `welcome`: recent history, its block list,
 * and (for a player with a side) that side channel's recent history.
 */
export async function loadJoinChat(
  store: ChatStore,
  code: string,
  viewerId: number | undefined,
  now: number,
  side?: Side,
): Promise<{ history: ChatMessageView[]; blocked: Set<number>; sideHistory: ChatMessageView[] | null }> {
  const opts = { since: now - CHAT_HISTORY_WINDOW_MS, limit: CHAT_HISTORY_LIMIT };
  const history = await store.listChannel(roomChannel(code), viewerId ?? null, opts);
  const sideHistory = side ? await store.listChannel(roomSideChannel(code, side), viewerId ?? null, opts) : null;
  const blocked = new Set(viewerId ? await store.blockedPeers(viewerId) : []);
  return { history, blocked, sideHistory };
}

// ---------------------------------------------------------------------------
// Bot chatter
// ---------------------------------------------------------------------------

export interface BotLineRequest {
  botPlayerId: string;
  botUserId: number;
  moment: RoomBotMoment;
  /** Account id of the human the line is about / aimed at, if signed in. */
  opponentUserId?: number;
  category?: string;
}

function chatBots(s: RoomState): PlayerRecord[] {
  return Object.values(s.players).filter((p) => p.bot && p.userId);
}

function opponents(bot: PlayerRecord, p: PlayerRecord): boolean {
  if (p.id === bot.id) return false;
  return !bot.side || !p.side || bot.side !== p.side;
}

function firstHumanOpponent(s: RoomState, bot: PlayerRecord): PlayerRecord | undefined {
  return Object.values(s.players).find((p) => !p.bot && p.userId && opponents(bot, p));
}

function canQueue(bc: BotChatState): boolean {
  return bc.pending === null && bc.sent < BOT_CHAT_MAX_PER_MATCH;
}

function pickOne<T>(items: T[], random: () => number): T | undefined {
  return items[Math.min(items.length - 1, Math.floor(random() * items.length))];
}

/** One roll per event: under the cap, nothing waiting, and the 35% chance. */
function roll(bc: BotChatState, random: () => number): boolean {
  return canQueue(bc) && random() < BOT_CHAT_PROBABILITY;
}

/**
 * Call when a human joins (after engine.join). A match room's first human
 * arrival before any tossup is the bots' "match start" moment.
 */
export function botChatOnHumanJoin(
  s: RoomState,
  playerId: string,
  random: () => number,
): BotLineRequest | null {
  const joiner = s.players[playerId];
  if (!s.match || !joiner || joiner.bot) return null;
  const bc = botChat(s);
  if (bc.matchStartDone || s.match.tossupsPlayed > 0 || s.phase !== 'lobby') return null;
  const bots = chatBots(s);
  if (bots.length === 0) return null;
  bc.matchStartDone = true;
  if (!roll(bc, random)) return null;
  const bot = pickOne(bots, random);
  if (!bot?.userId) return null;
  const opp = joiner.userId && opponents(bot, joiner) ? joiner : firstHumanOpponent(s, bot);
  return {
    botPlayerId: bot.id,
    botUserId: bot.userId,
    moment: 'match_start',
    ...(opp?.userId ? { opponentUserId: opp.userId } : {}),
  };
}

const QUESTION_PRIORITY: RoomBotMoment[] = ['opp_power', 'self_power', 'opp_neg', 'self_neg', 'opp_correct'];

/**
 * Call after every commit with every message it broadcast. Tracks the
 * current question's negs/powers/gets, and when the question resolves (or
 * the match ends) decides whether one bot says something about it.
 */
export function botChatAfterCommit(
  s: RoomState,
  messages: readonly ServerMessage[],
  random: () => number,
): BotLineRequest | null {
  const bc = botChat(s);

  if (s.phase === 'lobby') bc.question = null;
  if ((s.phase === 'reading' || s.phase === 'buzzed') && (!bc.question || bc.question.resolved)) {
    bc.question = { events: [], resolved: false };
  }
  const q = bc.question;
  if (q && !q.resolved) {
    for (const m of messages) {
      if (m.t !== 'judged') continue;
      if (m.directive === 'accept') q.events.push({ playerId: m.playerId, kind: m.powered ? 'power' : 'correct' });
      else if (m.directive === 'reject' && m.points < 0) q.events.push({ playerId: m.playerId, kind: 'neg' });
    }
  }

  let resolvedNow = false;
  if (s.phase === 'resolved' && q && !q.resolved) {
    q.resolved = true;
    resolvedNow = true;
  }

  const bots = chatBots(s);
  if (bots.length === 0) return null;
  const category = s.question?.category;

  // Match end: one event, and it replaces the last question's.
  const match = s.match;
  if (match && !bc.matchEndDone && match.tossupsPlayed >= match.regulationTossups) {
    bc.matchEndDone = true;
    const cands: BotLineRequest[] = [];
    for (const bot of bots) {
      if (!bot.side || !bot.userId) continue;
      const own = match.sideScores[bot.side];
      const other = match.sideScores[bot.side === 'a' ? 'b' : 'a'];
      if (own === other) continue;
      const opp = firstHumanOpponent(s, bot);
      cands.push({
        botPlayerId: bot.id,
        botUserId: bot.userId,
        moment: own > other ? 'win' : 'loss',
        ...(opp?.userId ? { opponentUserId: opp.userId } : {}),
        ...(category ? { category } : {}),
      });
    }
    if (cands.length === 0 || !roll(bc, random)) return null;
    return pickOne(cands, random) ?? null;
  }

  if (!resolvedNow || !q) return null;
  const cands: BotLineRequest[] = [];
  for (const bot of bots) {
    if (!bot.userId) continue;
    for (const e of q.events) {
      const actor = s.players[e.playerId];
      if (!actor) continue;
      let moment: RoomBotMoment | null = null;
      let opp: PlayerRecord | undefined;
      if (actor.id === bot.id) {
        moment = e.kind === 'neg' ? 'self_neg' : e.kind === 'power' ? 'self_power' : null;
        opp = firstHumanOpponent(s, bot);
      } else if (!actor.bot && opponents(bot, actor)) {
        moment = e.kind === 'neg' ? 'opp_neg' : e.kind === 'power' ? 'opp_power' : 'opp_correct';
        opp = actor;
      }
      if (!moment) continue;
      cands.push({
        botPlayerId: bot.id,
        botUserId: bot.userId,
        moment,
        ...(opp?.userId ? { opponentUserId: opp.userId } : {}),
        ...(category ? { category } : {}),
      });
    }
  }
  if (cands.length === 0) return null;
  const best = QUESTION_PRIORITY.find((m) => cands.some((c) => c.moment === m));
  const top = cands.filter((c) => c.moment === best);
  if (!roll(bc, random)) return null;
  return pickOne(top, random) ?? null;
}

/**
 * Queue a picked line for delivery after a 1.5-5s delay. Re-checks the cap
 * because the caller awaited the store between request and line.
 */
export function queueBotLine(
  s: RoomState,
  req: BotLineRequest,
  body: string | null,
  now: number,
  random: () => number,
): PendingBotLine | null {
  const bc = botChat(s);
  if (!body || !canQueue(bc)) return null;
  const delay = BOT_CHAT_DELAY_MIN_MS + random() * (BOT_CHAT_DELAY_MAX_MS - BOT_CHAT_DELAY_MIN_MS);
  bc.pending = { botUserId: req.botUserId, body, dueAt: now + Math.round(delay) };
  return bc.pending;
}

/**
 * When the alarm must fire for a waiting line. Null while chat is locked:
 * the commit that unlocks it re-arms, and the line goes out then (or is
 * dropped as stale).
 */
export function botChatWake(s: RoomState): number | null {
  const p = s.botChat?.pending;
  if (!p || isChatLocked(s)) return null;
  return p.dueAt;
}

/** Called from the alarm: the line to post now, if one is due and chat is open. */
export function takeDueBotLine(s: RoomState, now: number): PendingBotLine | null {
  const bc = s.botChat;
  const p = bc?.pending;
  if (!bc || !p || now < p.dueAt) return null;
  if (now - p.dueAt > BOT_CHAT_MAX_LATE_MS) {
    bc.pending = null;
    return null;
  }
  if (isChatLocked(s)) return null;
  bc.pending = null;
  bc.sent += 1;
  return p;
}

/** Drop anything waiting (room emptied). */
export function clearBotLine(s: RoomState): void {
  if (s.botChat) s.botChat.pending = null;
}
