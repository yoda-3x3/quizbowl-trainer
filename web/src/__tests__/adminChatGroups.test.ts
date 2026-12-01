/**
 * Admin chat browsing of group / team chats: URL shapes of the two new
 * calls (fetch stubbed per case) and the channel labels the Chat tab shows.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { adminChannelPath, listChannelMessages, listUserGroupChats } from '../admin';
import { GroupChatList, channelLabel } from '../screens/admin/Chat';

type FetchStub = (path: string, init?: RequestInit) => Promise<Response>;

const realFetch = globalThis.fetch;

function stubFetch(handler: FetchStub) {
  const g = globalThis as unknown as { fetch: typeof fetch };
  g.fetch = handler as unknown as typeof fetch;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  (globalThis as unknown as { fetch: typeof fetch }).fetch = realFetch;
});

describe('listUserGroupChats', () => {
  it('GETs /api/admin/chat/groups?userId= and returns the groups', async () => {
    const calls: string[] = [];
    const group = { channel: 'group:4', name: 'Study', kind: 'group', memberCount: 3, lastMessageAt: 9, count: 2 };
    stubFetch(async (path) => {
      calls.push(path);
      return jsonResponse({ groups: [group] });
    });
    const out = await listUserGroupChats(17);
    expect(calls).toEqual(['/api/admin/chat/groups?userId=17']);
    expect(out).toEqual([group]);
  });

  it('treats a missing list as empty and throws the server error on failure', async () => {
    stubFetch(async () => jsonResponse({}));
    expect(await listUserGroupChats(1)).toEqual([]);
    stubFetch(async () => jsonResponse({ error: 'forbidden' }, 403));
    await expect(listUserGroupChats(1)).rejects.toThrow();
  });
});

describe('listChannelMessages', () => {
  it('GETs the raw channel path, with ?before= when paging', async () => {
    const calls: string[] = [];
    stubFetch(async (path) => {
      calls.push(path);
      return jsonResponse({ messages: [] });
    });
    await listChannelMessages('group:4');
    await listChannelMessages('team:9', 120);
    await listChannelMessages('room:ABCD:a');
    expect(calls).toEqual([
      '/api/admin/chat/channel/group:4',
      '/api/admin/chat/channel/team:9?before=120',
      '/api/admin/chat/channel/room:ABCD:a',
    ]);
  });

  it('percent-encodes anything that is not a known channel shape', () => {
    expect(adminChannelPath('weird/../x')).toBe('/api/admin/chat/channel/weird%2F..%2Fx');
  });
});

describe('admin group chat UI pieces', () => {
  it('labels group, team and side channels', () => {
    expect(channelLabel('group:4')).toBe('Group chat #4');
    expect(channelLabel('team:9')).toBe('Team chat #9');
    expect(channelLabel('room:ABCD:b')).toBe('Room ABCD (side B team chat)');
    expect(channelLabel('room:ABCD')).toBe('Room ABCD');
  });

  it('lists a user\'s group and team chats with an Open button each', () => {
    const html = renderToString(
      createElement(GroupChatList, {
        groups: [
          { channel: 'team:9', name: 'Harlow Ridge', kind: 'team', memberCount: 6, lastMessageAt: null, count: 0 },
          { channel: 'group:4', name: 'Study', kind: 'group', memberCount: 3, lastMessageAt: null, count: 2 },
        ],
        selectedChannel: null,
        onOpen: () => {},
      }),
    );
    expect(html).toContain('Harlow Ridge');
    expect(html).toContain('Study');
    expect(html.match(/Open/g)?.length).toBe(2);
    const empty = renderToString(createElement(GroupChatList, { groups: [], selectedChannel: null, onOpen: () => {} }));
    expect(empty).toContain('no group or team chats');
  });
});
