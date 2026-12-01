/**
 * Small pure helpers the chat UI shares: user-facing refusal text, gate
 * checks and relative timestamps. Refusal wording comes from the server's
 * chatPolicy.reasonText so the client never invents its own copy for a
 * reason the server also explains.
 */

import { reasonText, type ChatRefusalReason } from '../../workers/room/chatPolicy';
import type { ChatRejectReason, GateResult } from '../../workers/room/chatTypes';

export const LOCKED_TEXT = 'Chat opens after this question';
export const SIGNED_OUT_TEXT = 'Sign in to chat';
/** Shown for reason 'terms'; the composer pairs it with a "Review & accept" button. */
export const TERMS_TEXT = 'Accept the updated Terms of Service to chat.';

/** True when a composer note / error is the Terms refusal. */
export function isTermsText(text: string | null | undefined): boolean {
  return text === TERMS_TEXT;
}

/** Text for a refusal reason (REST ChatRejection, room chatRejected, or a gate). */
export function rejectionText(
  r: { reason: ChatRejectReason; until?: number | null },
  now: number,
): string {
  if (r.reason === 'locked') return LOCKED_TEXT;
  if (r.reason === 'signed_out') return SIGNED_OUT_TEXT;
  if (r.reason === 'terms') return TERMS_TEXT;
  return reasonText(r.reason as ChatRefusalReason, r.until ?? undefined, now);
}

/**
 * Why the composer is closed, or null when it is open. A gate whose `until`
 * has already passed counts as open: the ChatMe snapshot may be older than
 * the mute or the 24h lock it reports.
 */
export function gateText(gate: GateResult | null | undefined, now: number): string | null {
  if (!gate || gate.ok) return null;
  if (gate.until != null && gate.until <= now) return null;
  return rejectionText({ reason: gate.reason, until: gate.until }, now);
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** "now", "5m", "3h", "2d", then a short date. */
export function relativeTime(at: number, now: number): string {
  const d = Math.max(0, now - at);
  if (d < MIN) return 'now';
  if (d < HOUR) return `${Math.floor(d / MIN)}m`;
  if (d < DAY) return `${Math.floor(d / HOUR)}h`;
  if (d < 7 * DAY) return `${Math.floor(d / DAY)}d`;
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** The other participant of a `dm:a:b` channel, or null for any other channel. */
export function dmPeer(channel: string, meId: number): number | null {
  const m = /^dm:(\d+):(\d+)$/.exec(channel);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === meId) return b;
  if (b === meId) return a;
  return null;
}

/** `group:<id>` or `team:<id>`: a group chat or a team chat. */
export function isGroupChannel(channel: string): boolean {
  return /^(group|team):\d+$/.test(channel);
}
