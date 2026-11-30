/**
 * Admin Chat tab.
 *
 * No jsdom in this project: the presentational pieces are server-rendered
 * with fixture data, and the action / browse plumbing is exercised by calling
 * the same functions the handlers call against a stubbed `fetch`, asserting
 * the endpoints and bodies.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import AdminChat, {
  DmThreadList,
  DmThreadMessages,
  DmUserResults,
  MuteList,
  ReportCard,
  ReportList,
  channelLabel,
  muteUntilLabel,
  runReportAction,
} from '../Chat';
import {
  deleteChatMessage,
  listChatMutes,
  listChatReports,
  listDmThreadMessages,
  listUserDmThreads,
  searchChatUsers,
  unmuteChatUser,
  type AdminChatMessage,
  type AdminChatReport,
} from '../../../admin';

type Call = { path: string; method: string; body: unknown };

function stubFetch(respond: (path: string) => unknown): Call[] {
  const calls: Call[] = [];
  const g = globalThis as unknown as { fetch: typeof fetch };
  g.fetch = (async (path: string, init?: RequestInit) => {
    calls.push({
      path,
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(JSON.stringify(respond(path)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return calls;
}

afterEach(() => {
  vi.restoreAllMocks();
});

function msg(over: Partial<AdminChatMessage> = {}): AdminChatMessage {
  return {
    id: 10,
    channel: 'lobby',
    userId: 7,
    username: 'rude_guy',
    body: 'you are bad',
    createdAt: 1_700_000_000_000,
    role: 'user',
    deletedAt: null,
    hiddenAt: null,
    shadow: false,
    ...over,
  };
}

function report(over: Partial<AdminChatReport> = {}): AdminChatReport {
  return {
    message: msg(),
    context: [
      msg({ id: 6, username: 'c1', body: 'ctx one' }),
      msg({ id: 7, username: 'c2', body: 'ctx two' }),
      msg({ id: 8, username: 'c3', body: 'ctx three' }),
      msg({ id: 9, username: 'c4', body: 'ctx four' }),
    ],
    reporters: [
      { username: 'alice', reason: 'harassment', note: 'mean', createdAt: 1 },
      { username: 'bob', reason: 'spam', note: null, createdAt: 2 },
    ],
    count: 2,
    channelUsers: [],
    ...over,
  };
}

const noop = () => {};

describe('AdminChat shell', () => {
  it('renders the three sub-views with Reports selected, then Pending', () => {
    stubFetch(() => ({ reports: [] }));
    const html = renderToString(createElement(AdminChat));
    for (const label of ['Reports', 'Mutes', 'DMs', 'Pending', 'Resolved']) {
      expect(html, label).toContain(label);
    }
    expect(html).toMatch(/<button[^>]*aria-selected="true"[^>]*>Reports<\/button>/);
    expect(html).toMatch(/<button[^>]*aria-selected="true"[^>]*>Pending<\/button>/);
  });
});

describe('channelLabel', () => {
  it('names lobby, rooms and DMs', () => {
    expect(channelLabel('lobby')).toBe('Lobby');
    expect(channelLabel('room:ABCD')).toBe('Room ABCD');
    expect(channelLabel('dm:3:7', new Map([[3, 'ann'], [7, 'zed']]))).toBe(
      'DM between ann and zed',
    );
    expect(channelLabel('dm:3:7', new Map([[7, 'zed']]))).toBe('DM between user #3 and zed');
  });
});

describe('ReportCard', () => {
  it('renders message, at most 3 context lines, reporters and actions', () => {
    const html = renderToString(
      createElement(ReportCard, { report: report(), resolved: false, busy: false, onAction: noop }),
    );
    expect(html).toContain('Lobby');
    expect(html).toContain('rude_guy');
    expect(html).toContain('you are bad');
    expect(html).not.toContain('ctx one');
    expect(html).toContain('ctx two');
    expect(html).toContain('ctx four');
    expect(html).toContain('alice');
    expect(html).toContain('harassment');
    expect(html).toContain('mean');
    expect(html).toContain('bob');
    expect(html).toMatch(/2.*reports/s);
    expect(html).toContain('Dismiss');
    expect(html).toContain('Delete message');
    expect(html).toContain('Mute sender');
    for (const d of ['1 hour', '24 hours', '7 days', 'Permanent']) expect(html).toContain(d);
  });

  it('labels a DM report with both participants from channelUsers', () => {
    const html = renderToString(
      createElement(ReportCard, {
        report: report({
          message: msg({ channel: 'dm:3:7' }),
          context: [],
          channelUsers: [
            { userId: 3, username: 'quiet_ann' },
            { userId: 7, username: 'rude_guy' },
          ],
        }),
        resolved: false,
        busy: false,
        onAction: noop,
      }),
    );
    expect(html).toContain('DM between quiet_ann and rude_guy');
    expect(html).not.toContain('user #3');
  });

  it('escapes message bodies instead of rendering HTML', () => {
    const html = renderToString(
      createElement(ReportCard, {
        report: report({ message: msg({ body: '<img src=x onerror=alert(1)>' }) }),
        resolved: false,
        busy: false,
        onAction: noop,
      }),
    );
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });

  it('shows role badge for bots and the auto-hidden tag', () => {
    const html = renderToString(
      createElement(ReportCard, {
        report: report({ message: msg({ role: 'bot', hiddenAt: 5, channel: 'room:QZ12' }) }),
        resolved: false,
        busy: false,
        onAction: noop,
      }),
    );
    expect(html).toContain('>bot<');
    expect(html).toContain('Hidden (auto)');
    expect(html).toContain('Room QZ12');
  });

  it('hides actions once resolved and shows no user role badge', () => {
    const html = renderToString(
      createElement(ReportCard, { report: report(), resolved: true, busy: false, onAction: noop }),
    );
    expect(html).not.toContain('Dismiss');
    expect(html).not.toContain('>user<');
  });

  it('ReportList renders pending reports and an empty state', () => {
    const list = renderToString(
      createElement(ReportList, {
        reports: [report(), report({ message: msg({ id: 11, body: 'second one' }) })],
        loading: false,
        error: null,
        state: 'pending',
        busyId: null,
        onAction: noop,
      }),
    );
    expect(list).toContain('second one');
    const empty = renderToString(
      createElement(ReportList, {
        reports: [],
        loading: false,
        error: null,
        state: 'pending',
        busyId: null,
        onAction: noop,
      }),
    );
    expect(empty).toContain('no pending reports');
  });
});

describe('report actions hit the contract endpoints', () => {
  it('loads pending reports', async () => {
    const calls = stubFetch(() => ({ reports: [report()] }));
    const reports = await listChatReports('pending');
    expect(calls[0]!.path).toBe('/api/admin/chat/reports?state=pending');
    expect(reports).toHaveLength(1);
  });

  it('dismiss / delete / mute all resolve the report (mute also mutes the sender)', async () => {
    const calls = stubFetch(() => ({ ok: true }));
    const r = report();
    await runReportAction(r, { kind: 'dismiss' });
    await runReportAction(r, { kind: 'delete' });
    await runReportAction(r, { kind: 'mute', duration: '24h' });
    expect(calls).toEqual([
      { path: '/api/admin/chat/reports/10/resolve', method: 'POST', body: { action: 'dismiss' } },
      { path: '/api/admin/chat/reports/10/resolve', method: 'POST', body: { action: 'delete' } },
      {
        path: '/api/admin/chat/reports/10/resolve',
        method: 'POST',
        body: { action: 'mute', duration: '24h' },
      },
    ]);
  });
});

describe('Mutes', () => {
  it('lists muted users with Permanent for far-future and Unmute', async () => {
    const calls = stubFetch((p) =>
      p.endsWith('/mutes')
        ? {
            users: [
              { userId: 1, username: 'forever', mutedUntil: 8_640_000_000_000_000 },
              { userId: 2, username: 'brief', mutedUntil: 1_700_000_000_000 },
            ],
          }
        : { ok: true },
    );
    const mutes = await listChatMutes();
    const html = renderToString(createElement(MuteList, { mutes, busyId: null, onUnmute: noop }));
    expect(html).toContain('forever');
    expect(html).toContain('Permanent');
    expect(html).toContain('brief');
    expect(html).toContain('Unmute');
    await unmuteChatUser(2);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /api/admin/chat/mutes',
      'POST /api/admin/chat/users/2/unmute',
    ]);
  });

  it('muteUntilLabel treats anything past year 9999 as permanent', () => {
    expect(muteUntilLabel(Date.UTC(10000, 0, 1))).toBe('Permanent');
    expect(muteUntilLabel(1_700_000_000_000)).not.toBe('Permanent');
  });

  it('shows an empty state', () => {
    const html = renderToString(createElement(MuteList, { mutes: [], busyId: null, onUnmute: noop }));
    expect(html).toContain('nobody is muted');
  });
});

describe('DM browse flow', () => {
  it('search -> threads -> messages -> older -> delete', async () => {
    const calls = stubFetch((p) => {
      if (p.startsWith('/api/admin/chat/users?')) {
        return { users: [{ userId: 3, username: 'ann', role: 'user' }] };
      }
      if (p.startsWith('/api/admin/chat/dms?')) {
        return {
          threads: [
            { peerId: 9, peerUsername: 'botty', status: 'request', suppressed: true, lastMessageAt: 5, count: 2 },
          ],
        };
      }
      if (p.startsWith('/api/admin/chat/dms/')) {
        return { messages: [msg({ id: 40, channel: 'dm:3:9', username: 'ann', shadow: true })] };
      }
      return { ok: true };
    });

    const users = await searchChatUsers('an n');
    const picker = renderToString(
      createElement(DmUserResults, { users, selectedId: null, onPick: noop }),
    );
    expect(picker).toContain('ann');

    const threads = await listUserDmThreads(users[0]!.userId);
    const table = renderToString(
      createElement(DmThreadList, { threads, selectedPeerId: null, onOpen: noop }),
    );
    expect(table).toContain('botty');
    expect(table).toContain('request not delivered');
    expect(table).toContain('Open');

    const messages = await listDmThreadMessages(3, 9);
    await listDmThreadMessages(3, 9, 40);
    const thread = renderToString(
      createElement(DmThreadMessages, {
        ownerName: 'ann',
        peerName: 'botty',
        messages: [...messages, msg({ id: 41, deletedAt: 1, username: 'botty', body: 'gone' })],
        hasOlder: true,
        busy: false,
        onLoadOlder: noop,
        onDelete: noop,
      }),
    );
    expect(thread).toContain('DM between');
    expect(thread).toContain('sent while blocked, not delivered');
    expect(thread).toContain('deleted');
    expect(thread).toContain('Load older');
    // One Delete for the live message, none for the already-deleted one.
    expect(thread.match(/>Delete</g)).toHaveLength(1);

    await deleteChatMessage(40);

    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /api/admin/chat/users?q=an%20n',
      'GET /api/admin/chat/dms?userId=3',
      'GET /api/admin/chat/dms/3/9',
      'GET /api/admin/chat/dms/3/9?before=40',
      'POST /api/admin/chat/messages/40/delete',
    ]);
  });

  it('shows empty states', () => {
    expect(
      renderToString(createElement(DmUserResults, { users: [], selectedId: null, onPick: noop })),
    ).toContain('no users match');
    expect(
      renderToString(createElement(DmThreadList, { threads: [], selectedPeerId: null, onOpen: noop })),
    ).toContain('no DM threads');
  });
});
