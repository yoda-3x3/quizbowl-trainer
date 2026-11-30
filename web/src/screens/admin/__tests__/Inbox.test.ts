/**
 * Render tests for the admin Inbox tab. No jsdom: server-render with
 * createElement + renderToString, and check API calls against a stubbed fetch.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import AdminInbox, { InboxCard } from '../Inbox';
import {
  listAdminContact,
  resolveAdminContact,
  type AdminContactMessage,
} from '../../../admin';

type FetchStub = (path: string, init?: RequestInit) => Promise<Response>;

const realFetch = globalThis.fetch;

function stubFetch(handler: FetchStub) {
  const spy = vi.fn(handler);
  (globalThis as unknown as { fetch: unknown }).fetch = spy;
  return spy;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function msg(over: Partial<AdminContactMessage> = {}): AdminContactMessage {
  return {
    id: 7,
    username: 'bob',
    kind: 'bug',
    body: 'The buzzer sticks',
    replyTo: null,
    createdAt: 1_800_000_000_000,
    resolvedAt: null,
    ...over,
  };
}

afterEach(() => {
  (globalThis as unknown as { fetch: unknown }).fetch = realFetch;
  vi.restoreAllMocks();
});

describe('AdminInbox', () => {
  it('server-renders the Open | Resolved toggle with Open selected', () => {
    stubFetch(async () => jsonResponse({ messages: [] }));
    const html = renderToString(createElement(AdminInbox));
    expect(html).toContain('Inbox');
    expect(html).toContain('Resolved');
    expect(html).toMatch(/<button[^>]*aria-selected="true"[^>]*>Open<\/button>/);
    expect(html).toContain('loading');
  });
});

describe('InboxCard', () => {
  const noop = () => {};

  it('shows the kind badge, username, body and a Resolve button for an open message', () => {
    const html = renderToString(
      createElement(InboxCard, { message: msg(), busy: false, onResolve: noop }),
    );
    expect(html).toContain('Bug');
    expect(html).toContain('bob');
    expect(html).toContain('The buzzer sticks');
    expect(html).toContain('Resolve');
  });

  it('labels a signed-out sender as Guest and the safety kind in words', () => {
    const html = renderToString(
      createElement(InboxCard, {
        message: msg({ username: null, kind: 'safety' }),
        busy: false,
        onResolve: noop,
      }),
    );
    expect(html).toContain('Guest');
    expect(html).toContain('Safety concern');
  });

  it('renders the body and reply-to as plain text, never markup or a link', () => {
    const html = renderToString(
      createElement(InboxCard, {
        message: msg({ body: '<img src=x onerror=alert(1)>', replyTo: 'kid@example.org' }),
        busy: false,
        onResolve: noop,
      }),
    );
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
    expect(html).toContain('kid@example.org');
    expect(html).not.toContain('mailto:');
    expect(html).not.toContain('<a ');
  });

  it('hides Resolve on a resolved message', () => {
    const html = renderToString(
      createElement(InboxCard, {
        message: msg({ resolvedAt: 1_800_000_100_000 }),
        busy: false,
        onResolve: noop,
      }),
    );
    expect(html).not.toContain('>Resolve<');
    expect(html).toContain('resolved');
  });
});

describe('inbox API', () => {
  it('resolveAdminContact POSTs to the resolve route', async () => {
    const spy = stubFetch(async () => jsonResponse({ ok: true }));
    await resolveAdminContact(7);
    expect(spy).toHaveBeenCalledTimes(1);
    const [path, init] = spy.mock.calls[0]!;
    expect(path).toBe('/api/admin/contact/7/resolve');
    expect(init?.method).toBe('POST');
  });

  it('listAdminContact passes the state and surfaces server errors', async () => {
    const spy = stubFetch(async () => jsonResponse({ messages: [msg()] }));
    const rows = await listAdminContact('resolved');
    expect(spy.mock.calls[0]![0]).toBe('/api/admin/contact?state=resolved');
    expect(rows).toHaveLength(1);

    stubFetch(async () => jsonResponse({ error: 'admin only' }, 403));
    await expect(listAdminContact()).rejects.toThrow('admin only');
  });
});
