/**
 * Room code / name entry. Originally a regression test for a real bug found
 * in live multiplayer QA: the join input stripped every digit, but
 * makeRoomCode()'s alphabet (CODE_ALPHABET in workers/room/protocol.ts)
 * includes digits 2-9, making most generated codes unjoinable. Codes can now
 * also be any name up to ROOM_NAME_MAX characters.
 */

import { describe, expect, it } from 'vitest';
import { sanitizeCodeInput } from '../Rooms';
import {
  CODE_ALPHABET,
  ROOM_NAME_MAX,
  finalRoomCode,
  makeRoomCode,
} from '../../../workers/room/protocol';

describe('sanitizeCodeInput', () => {
  it('keeps digits from the room-code alphabet', () => {
    expect(sanitizeCodeInput('8N57')).toBe('8N57');
    expect(sanitizeCodeInput('P2HE')).toBe('P2HE');
  });

  it('upper-cases letters', () => {
    expect(sanitizeCodeInput('p2he')).toBe('P2HE');
  });

  it('accepts every character in the generator alphabet', () => {
    for (const ch of CODE_ALPHABET) {
      expect(sanitizeCodeInput(ch)).toBe(ch);
    }
  });

  it('takes names longer than four characters', () => {
    expect(sanitizeCodeInput('friday night quizbowl')).toBe('FRIDAY-NIGHT-QUIZBOWL');
    expect(sanitizeCodeInput('team_alpha-2')).toBe('TEAM_ALPHA-2');
  });

  it('drops anything outside letters, digits, - and _', () => {
    expect(sanitizeCodeInput('A!B@C#D$')).toBe('ABCD');
    expect(sanitizeCodeInput('rock & roll')).toBe('ROCK-ROLL');
  });

  it('caps at ROOM_NAME_MAX', () => {
    expect(sanitizeCodeInput('x'.repeat(50))).toHaveLength(ROOM_NAME_MAX);
  });
});

describe('finalRoomCode', () => {
  it('trims stray dashes and rejects empty input', () => {
    expect(finalRoomCode(' -my room- ')).toBe('MY-ROOM');
    expect(finalRoomCode('---')).toBeNull();
    expect(finalRoomCode('')).toBeNull();
  });

  it('a single character is a valid room', () => {
    expect(finalRoomCode('q')).toBe('Q');
  });

  it('generated codes are still valid as-is', () => {
    for (let i = 0; i < 50; i++) {
      const code = makeRoomCode();
      expect(finalRoomCode(code)).toBe(code);
    }
  });
});
