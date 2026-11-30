/**
 * chatStore SQL that the endpoint suites do not reach directly: retention.
 */

import { describe, expect, it } from 'vitest';
import { d1ChatStore } from '../chatStore';
import { addUser, DAY, makeTestDb, T0 } from './chatTestDb';

describe('pruneRetention', () => {
  it('deletes room:* after 7d and lobby/dm after 90d, keeping reported messages', async () => {
    const t = makeTestDb();
    const store = d1ChatStore(t.db);
    const a = addUser(t, 'alice');
    const b = addUser(t, 'bob');
    const now = T0;
    const put = async (channel: string, ageDays: number, body: string) =>
      (await store.insertMessage({ channel, userId: a.id, body, createdAt: now - ageDays * DAY })).id;

    const room8 = await put('room:ABCD', 8, 'room old');
    await put('room:ABCD', 6, 'room fresh');
    const lobby91 = await put('lobby', 91, 'lobby old');
    await put('lobby', 89, 'lobby fresh');
    const dm91 = await put('dm:1:2', 91, 'dm old');
    await put('dm:1:2', 30, 'dm fresh');
    const openReport = await put('lobby', 120, 'reported, open');
    const recentResolved = await put('room:ABCD', 30, 'reported, resolved 10d ago');
    const oldResolved = await put('lobby', 200, 'reported, resolved 100d ago');

    await store.addReport({ messageId: openReport, reporterId: b.id, reason: 'spam', note: null, createdAt: now - 100 * DAY });
    await store.addReport({ messageId: recentResolved, reporterId: b.id, reason: 'spam', note: null, createdAt: now - 20 * DAY });
    await store.resolveReports(recentResolved, 'dismissed', b.id, now - 10 * DAY);
    await store.addReport({ messageId: oldResolved, reporterId: b.id, reason: 'spam', note: null, createdAt: now - 150 * DAY });
    await store.resolveReports(oldResolved, 'dismissed', b.id, now - 100 * DAY);

    expect(await store.pruneRetention(now)).toBe(4);
    const left = (t.raw.prepare('SELECT id, body FROM chat_messages ORDER BY id').all() as Array<{ id: number; body: string }>).map(
      (r) => r.body,
    );
    expect(left).toEqual(['room fresh', 'lobby fresh', 'dm fresh', 'reported, open', 'reported, resolved 10d ago']);
    for (const gone of [room8, lobby91, dm91, oldResolved]) expect(await store.getMessage(gone)).toBeNull();
    // The stale resolved report goes with its message; the others stay.
    const reports = t.raw.prepare('SELECT message_id FROM chat_reports ORDER BY message_id').all() as Array<{
      message_id: number;
    }>;
    expect(reports.map((r) => r.message_id)).toEqual([openReport, recentResolved]);
  });
});
