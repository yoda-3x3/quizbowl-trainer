import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_AGE_GATE_MS,
  PERMANENT_MUTE,
  RATE_LONG_MAX,
  RATE_SHORT_MAX,
  canPost,
  checkRate,
  muteUntil,
  reasonText,
  type ChatActor,
} from '../chatPolicy';
import { TOS_VERSION } from '../terms';

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const actor = (over: Partial<ChatActor> = {}): ChatActor => ({
  id: 1,
  role: 'user',
  createdAt: NOW - 10 * DAY,
  chatMutedUntil: null,
  tosVersion: TOS_VERSION,
  ...over,
});

describe('muteUntil', () => {
  it('adds the duration to now, or returns the permanent sentinel', () => {
    expect(muteUntil('1h', NOW)).toBe(NOW + HOUR);
    expect(muteUntil('24h', NOW)).toBe(NOW + DAY);
    expect(muteUntil('7d', NOW)).toBe(NOW + 7 * DAY);
    expect(muteUntil('perm', NOW)).toBe(PERMANENT_MUTE);
    expect(PERMANENT_MUTE).toBe(8640000000000000);
    expect(new Date(PERMANENT_MUTE).getTime()).toBe(PERMANENT_MUTE);
  });
});

describe('canPost', () => {
  it('lets an established, unmuted user post everywhere', () => {
    for (const s of ['lobby', 'room', 'dm'] as const) expect(canPost(actor(), s, NOW)).toEqual({ ok: true });
  });

  it('blocks a muted user on every surface until the mute ends', () => {
    const a = actor({ chatMutedUntil: NOW + HOUR });
    for (const s of ['lobby', 'room', 'dm'] as const) {
      expect(canPost(a, s, NOW)).toEqual({ ok: false, reason: 'muted', until: NOW + HOUR });
    }
    expect(canPost(actor({ chatMutedUntil: PERMANENT_MUTE }), 'dm', NOW)).toEqual({
      ok: false,
      reason: 'muted',
      until: PERMANENT_MUTE,
    });
  });

  it('ignores an expired mute', () => {
    expect(canPost(actor({ chatMutedUntil: NOW - 1 }), 'lobby', NOW)).toEqual({ ok: true });
    expect(canPost(actor({ chatMutedUntil: NOW }), 'lobby', NOW)).toEqual({ ok: true });
  });

  it('gates lobby and room chat for accounts younger than 24h, but not DMs', () => {
    expect(ACCOUNT_AGE_GATE_MS).toBe(DAY);
    const fresh = actor({ createdAt: NOW - HOUR });
    expect(canPost(fresh, 'lobby', NOW)).toEqual({ ok: false, reason: 'too_new', until: NOW - HOUR + DAY });
    expect(canPost(fresh, 'room', NOW)).toEqual({ ok: false, reason: 'too_new', until: NOW - HOUR + DAY });
    expect(canPost(fresh, 'dm', NOW)).toEqual({ ok: true });
    expect(canPost(actor({ createdAt: NOW - DAY }), 'lobby', NOW)).toEqual({ ok: true });
  });

  it('reports the mute before the age gate', () => {
    const a = actor({ createdAt: NOW - HOUR, chatMutedUntil: NOW + 2 * DAY });
    expect(canPost(a, 'lobby', NOW)).toEqual({ ok: false, reason: 'muted', until: NOW + 2 * DAY });
  });

  it('exempts admins and bots from both mute and age gate', () => {
    for (const role of ['admin', 'bot']) {
      const a = actor({ role, createdAt: NOW, chatMutedUntil: PERMANENT_MUTE });
      for (const s of ['lobby', 'room', 'dm'] as const) expect(canPost(a, s, NOW)).toEqual({ ok: true });
    }
  });
});

describe('checkRate', () => {
  const msgs = (times: number[], text = (i: number) => `msg ${i}`) =>
    times.map((t, i) => ({ createdAt: t, body: text(i) }));

  it('allows posting with no or little history', () => {
    expect(checkRate([], 'hi', NOW)).toEqual({ ok: true });
    expect(checkRate(msgs([NOW - 9000, NOW - 5000, NOW - 1000]), 'hi', NOW)).toEqual({ ok: true });
  });

  it('allows the 5th message in 10s but not the 6th', () => {
    expect(RATE_SHORT_MAX).toBe(5);
    expect(checkRate(msgs([NOW - 4000, NOW - 3000, NOW - 2000, NOW - 1000]), 'hi', NOW)).toEqual({ ok: true });
    const five = msgs([NOW - 8000, NOW - 4000, NOW - 3000, NOW - 2000, NOW - 1000]);
    expect(checkRate(five, 'hi', NOW)).toEqual({ ok: false, reason: 'rate_limited', retryAfterMs: 2000 });
  });

  it('ignores messages older than the window', () => {
    const old = msgs([NOW - 10_000, NOW - 4000, NOW - 3000, NOW - 2000, NOW - 1000]);
    expect(checkRate(old, 'hi', NOW)).toEqual({ ok: true });
  });

  it('works regardless of input order and with more than the max in window', () => {
    const six = msgs([NOW - 1000, NOW - 9000, NOW - 2000, NOW - 7000, NOW - 3000, NOW - 4000]);
    // Two must age out: 9000 then 7000 -> wait until the 7000-old one leaves.
    expect(checkRate(six, 'hi', NOW)).toEqual({ ok: false, reason: 'rate_limited', retryAfterMs: 3000 });
  });

  it('caps at 30 messages per 60s', () => {
    expect(RATE_LONG_MAX).toBe(30);
    // 30 messages 55s..26s ago (none in the last 10s): only the 60s cap applies.
    const times = Array.from({ length: 30 }, (_, i) => NOW - 55_000 + i * 1000);
    const burst = msgs(times);
    expect(checkRate(burst, 'hi', NOW)).toEqual({ ok: false, reason: 'rate_limited', retryAfterMs: 5000 });
    expect(checkRate(burst.slice(1), 'hi', NOW)).toEqual({ ok: true });
  });

  it('refuses a duplicate of a message sent in the last 30s', () => {
    const recent = [{ createdAt: NOW - 20_000, body: 'Hello there' }];
    expect(checkRate(recent, '  hello THERE ', NOW)).toEqual({
      ok: false,
      reason: 'duplicate',
      retryAfterMs: 10_000,
    });
    expect(checkRate([{ createdAt: NOW - 30_000, body: 'Hello there' }], 'hello there', NOW)).toEqual({
      ok: true,
    });
    expect(checkRate(recent, 'something else', NOW)).toEqual({ ok: true });
  });
});

describe('reasonText', () => {
  it('describes a timed and a permanent mute', () => {
    const until = NOW + HOUR;
    expect(reasonText('muted', until, NOW)).toBe(`You're muted until ${new Date(until).toLocaleString()}`);
    expect(reasonText('muted', PERMANENT_MUTE, NOW)).toBe("You're muted.");
    expect(reasonText('muted')).toBe("You're muted.");
  });

  it('says roughly how long the age gate has left', () => {
    expect(reasonText('too_new', NOW + 5.5 * HOUR, NOW)).toBe(
      'Lobby and room chat unlock 24 hours after you sign up (about 6 h left).',
    );
    expect(reasonText('too_new', NOW + 60_000, NOW)).toBe(
      'Lobby and room chat unlock 24 hours after you sign up (about 1 h left).',
    );
    expect(reasonText('too_new')).toBe('Lobby and room chat unlock 24 hours after you sign up.');
  });

  it('has fixed strings for the rest', () => {
    expect(reasonText('rate_limited')).toBe('Slow down — try again in a few seconds.');
    expect(reasonText('duplicate')).toBe('You just sent that.');
    expect(reasonText('blocked_language')).toBe("That message has language that isn't allowed.");
    expect(reasonText('too_long')).toBe('Messages are limited to 500 characters.');
    expect(reasonText('empty')).toBe('Type a message first.');
  });
});
