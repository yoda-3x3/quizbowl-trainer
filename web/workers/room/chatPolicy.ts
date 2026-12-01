/**
 * Chat gate decisions. Pure: no storage, no Date.now() (pass `now` in), no
 * Worker-only imports, so the client can reuse reasonText() and the same
 * rules it will be held to.
 *
 *   canPost()   who may post where: the current Terms of Service must be
 *               accepted (bots exempt); mutes block every surface; brand-new
 *               accounts wait 24h before lobby/room chat (DMs and group /
 *               team chats are fine immediately). Admins and bots are exempt
 *               from the mute and the 24h gate.
 *   checkRate() flood control over the actor's own recent messages (all
 *               surfaces): 5 per 10s, 30 per 60s, no repeats within 30s.
 *   reasonText() short user-facing strings for every refusal reason.
 */

import { TOS_VERSION } from './terms';

/**
 * 'group' covers user-made group chats and team chats: DM rules (no 24h
 * gate). A room's side-only team channel is the 'room' surface.
 */
export type ChatSurface = 'lobby' | 'room' | 'dm' | 'group';

export interface ChatActor {
  id: number;
  /** 'user' | 'admin' | 'bot' ... */
  role: string;
  createdAt: number;
  chatMutedUntil: number | null;
  /** users.tos_version; anything but TOS_VERSION (missing included) is refused. */
  tosVersion?: string | null;
}

export const ACCOUNT_AGE_GATE_MS = 24 * 60 * 60 * 1000;

/** Largest valid Date in ms: stored as chatMutedUntil for a permanent mute. */
export const PERMANENT_MUTE = 8640000000000000;

export type MuteDuration = '1h' | '24h' | '7d' | 'perm';

const MUTE_MS: Record<Exclude<MuteDuration, 'perm'>, number> = {
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
};

export function muteUntil(duration: MuteDuration, now: number): number {
  return duration === 'perm' ? PERMANENT_MUTE : now + MUTE_MS[duration];
}

/** `until` is set for muted / too_new, never for terms. */
export type PostDecision = { ok: true } | { ok: false; reason: 'terms' | 'muted' | 'too_new'; until?: number };

/** Bots post only server-generated lines, so they never need to accept Terms. */
export function hasAcceptedTerms(actor: Pick<ChatActor, 'role' | 'tosVersion'>): boolean {
  return actor.role === 'bot' || actor.tosVersion === TOS_VERSION;
}

/**
 * Order: Terms of Service (everyone but bots, admins included) -> mute ->
 * 24h account-age gate (lobby / room only). Admins and bots skip the last two.
 */
export function canPost(actor: ChatActor, surface: ChatSurface, now: number): PostDecision {
  if (!hasAcceptedTerms(actor)) return { ok: false, reason: 'terms' };
  if (actor.role === 'admin' || actor.role === 'bot') return { ok: true };
  if (actor.chatMutedUntil != null && actor.chatMutedUntil > now) {
    return { ok: false, reason: 'muted', until: actor.chatMutedUntil };
  }
  if ((surface === 'lobby' || surface === 'room') && now - actor.createdAt < ACCOUNT_AGE_GATE_MS) {
    return { ok: false, reason: 'too_new', until: actor.createdAt + ACCOUNT_AGE_GATE_MS };
  }
  return { ok: true };
}

export const RATE_SHORT_MAX = 5;
export const RATE_SHORT_WINDOW_MS = 10_000;
export const RATE_LONG_MAX = 30;
export const RATE_LONG_WINDOW_MS = 60_000;
export const DUPLICATE_WINDOW_MS = 30_000;

export type RateDecision =
  | { ok: true }
  | { ok: false; reason: 'rate_limited' | 'duplicate'; retryAfterMs: number };

/** Ms until enough of `times` (ascending) leave the window to allow one more. */
function windowWait(times: number[], max: number, windowMs: number, now: number): number {
  const inWindow = times.filter((t) => t > now - windowMs && t <= now);
  if (inWindow.length < max) return 0;
  const oldestToExpire = inWindow[inWindow.length - max] ?? now;
  return Math.max(1, oldestToExpire + windowMs - now);
}

const normBody = (s: string) => s.trim().toLowerCase();

/**
 * `recent` is the actor's own messages across all surfaces (the caller
 * supplies roughly the last 60s; older entries are ignored anyway).
 */
export function checkRate(
  recent: Array<{ createdAt: number; body: string }>,
  body: string,
  now: number,
): RateDecision {
  const times = recent.map((m) => m.createdAt).sort((a, b) => a - b);
  const wait = Math.max(
    windowWait(times, RATE_SHORT_MAX, RATE_SHORT_WINDOW_MS, now),
    windowWait(times, RATE_LONG_MAX, RATE_LONG_WINDOW_MS, now),
  );
  if (wait > 0) return { ok: false, reason: 'rate_limited', retryAfterMs: wait };

  const target = normBody(body);
  const dupes = recent.filter(
    (m) => m.createdAt > now - DUPLICATE_WINDOW_MS && m.createdAt <= now && normBody(m.body) === target,
  );
  if (dupes.length > 0) {
    const latest = Math.max(...dupes.map((m) => m.createdAt));
    return { ok: false, reason: 'duplicate', retryAfterMs: Math.max(1, latest + DUPLICATE_WINDOW_MS - now) };
  }
  return { ok: true };
}

export type ChatRefusalReason =
  | 'muted'
  | 'too_new'
  | 'rate_limited'
  | 'duplicate'
  | 'blocked_language'
  | 'too_long'
  | 'empty'
  | 'terms';

const HOUR_MS = 60 * 60 * 1000;

export function reasonText(reason: ChatRefusalReason, until?: number, now?: number): string {
  switch (reason) {
    case 'muted':
      if (until == null || until >= PERMANENT_MUTE) return "You're muted.";
      return `You're muted until ${new Date(until).toLocaleString()}`;
    case 'too_new': {
      const base = 'Lobby and room chat unlock 24 hours after you sign up';
      if (until == null || now == null) return `${base}.`;
      const hours = Math.max(1, Math.ceil((until - now) / HOUR_MS));
      return `${base} (about ${hours} h left).`;
    }
    case 'rate_limited':
      return 'Slow down — try again in a few seconds.';
    case 'duplicate':
      return 'You just sent that.';
    case 'blocked_language':
      return "That message has language that isn't allowed.";
    case 'too_long':
      return 'Messages are limited to 500 characters.';
    case 'empty':
      return 'Type a message first.';
    case 'terms':
      return 'Accept the updated Terms of Service to chat.';
  }
}
