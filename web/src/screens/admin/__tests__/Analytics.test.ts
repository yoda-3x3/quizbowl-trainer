/**
 * Render tests for the admin Analytics tab (no jsdom: renderToString).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import AdminAnalytics, {
  AnalyticsView,
  BarChart,
  CF_WEB_ANALYTICS_URL,
  LineChart,
  __resetAnalyticsMemo,
  fetchAnalytics,
  type AnalyticsReport,
} from '../Analytics';

const realFetch = globalThis.fetch;
const DAY = 86_400_000;

function report(days = 7, bots = false, unit: 'day' | 'minute' = 'day'): AnalyticsReport {
  const z = () => new Array<number>(days).fill(0);
  const step = unit === 'day' ? DAY : 60_000;
  const dayStarts = Array.from({ length: days }, (_, i) => 1_900_000_000_000 - (days - 1 - i) * step);
  return {
    generatedAt: 1_900_000_000_000,
    range: {
      days: unit === 'day' ? days : 0,
      unit,
      bucketMs: step,
      trailing: unit === 'day' ? 7 : 15,
      bots,
      from: dayStarts[0]!,
      to: dayStarts[days - 1]! + step,
      dayStarts,
    },
    users: {
      total: 42,
      newInRange: 3,
      signupsPerDay: [1, 0, 2, 0, 0, 0, 0],
      dau: [1, 2, 3, 4, 5, 6, 7],
      wau: [5, 6, 7, 8, 9, 10, 11],
      activeInRange: 12,
      retention: { d1: { cohort: 4, retained: 1 }, d7: { cohort: 2, retained: 0 } },
      terms: { currentVersion: '2026-11-29', current: 30, outdated: 2, never: 10, acceptedInRange: 5 },
      teamRequests: { inRange: 2, approved: 1, rejected: 0, pending: 1, pendingNow: 3 },
    },
    play: {
      tossupsPerDay: [10, 0, 5, 0, 0, 0, 7],
      quickPlayPerDay: z(),
      roomsPerDay: z(),
      tournamentMatchesPerDay: z(),
      topCategories: [{ category: 'Literature', heard: 20, correct: 15 }],
      tossups: { heard: 22, correct: 11, powers: 2, negs: 3 },
      buzzDepth: { avgPermille: 640, n: 11 },
    },
    chat: {
      messagesPerDay: { lobby: z(), room: z(), dm: z(), group: z(), team: z() },
      reportsOpenedPerDay: z(),
      reportsResolvedPerDay: z(),
      resolutions: { dismissed: 0, deleted: 0, muted: 0 },
      openReportsNow: 1,
      mutedNow: 0,
    },
    omitted: ['Page views and visitors: see Cloudflare Web Analytics.'],
  };
}

afterEach(() => {
  (globalThis as unknown as { fetch: unknown }).fetch = realFetch;
  __resetAnalyticsMemo();
  vi.restoreAllMocks();
});

describe('AdminAnalytics', () => {
  it('renders immediately with range picker, bots toggle, skeleton tiles and the Cloudflare card', () => {
    (globalThis as unknown as { fetch: unknown }).fetch = vi.fn(async () => new Response('{}'));
    const html = renderToString(createElement(AdminAnalytics));
    expect(html).toContain('Analytics');
    expect(html).toMatch(/<button[^>]*aria-selected="true"[^>]*>7 days<\/button>/);
    expect(html).toContain('30 days');
    expect(html).toContain('90 days');
    expect(html).toContain('Include bots');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('Refresh');
    expect(html).toContain('Page views (Cloudflare)');
    expect(html).toContain(CF_WEB_ANALYTICS_URL.replace(/&/g, '&amp;'));
  });

  it('renders the last result for a range from memory, without a skeleton', async () => {
    const spy = vi.fn(async () => new Response(JSON.stringify(report())));
    (globalThis as unknown as { fetch: unknown }).fetch = spy;
    await fetchAnalytics(7, false);
    expect(spy).toHaveBeenCalledWith('/api/admin/analytics?days=7&bots=0', { credentials: 'same-origin' });
    const html = renderToString(createElement(AdminAnalytics));
    expect(html).not.toContain('aria-busy="true"');
    expect(html).toContain('Users &amp; growth');
  });

  it('asks for a fresh copy on refresh', async () => {
    const spy = vi.fn(async () => new Response(JSON.stringify(report(30, true))));
    (globalThis as unknown as { fetch: unknown }).fetch = spy;
    await fetchAnalytics(30, true, true);
    expect(spy).toHaveBeenCalledWith('/api/admin/analytics?days=30&bots=1&fresh=1', { credentials: 'same-origin' });
  });

  it('offers minute ranges and asks for them by minutes', async () => {
    (globalThis as unknown as { fetch: unknown }).fetch = vi.fn(async () => new Response('{}'));
    const html = renderToString(createElement(AdminAnalytics));
    expect(html).toContain('Last hour');
    expect(html).toContain('24 hours');
    const spy = vi.fn(async () => new Response(JSON.stringify(report(60, false, 'minute'))));
    (globalThis as unknown as { fetch: unknown }).fetch = spy;
    await fetchAnalytics('60m', false);
    expect(spy).toHaveBeenCalledWith('/api/admin/analytics?minutes=60&bots=0', { credentials: 'same-origin' });
    await fetchAnalytics('1440m', true, true);
    expect(spy).toHaveBeenCalledWith('/api/admin/analytics?minutes=1440&bots=1&fresh=1', { credentials: 'same-origin' });
  });
});

describe('AnalyticsView by minute', () => {
  it('labels charts per minute, shows the trailing 15-minute series and drops retention', () => {
    const html = renderToString(createElement(AnalyticsView, { report: report(60, false, 'minute') }));
    expect(html).toContain('Active users per minute');
    expect(html).toContain('Tossups answered per minute');
    expect(html).toContain('Active (last 15 min)');
    expect(html).toContain('trailing 15 min');
    expect(html).not.toContain('D1 retention');
    expect(html).not.toContain('per day');
    expect(html).toMatch(/over 60 minutes/);
    expect(html).toMatch(/\d\d:\d\d/); // clock-time ticks
  });
});

describe('AnalyticsView', () => {
  it('shows the three sections with derived tiles', () => {
    const html = renderToString(createElement(AnalyticsView, { report: report() }));
    for (const s of ['Users &amp; growth', 'Play activity', 'Chat &amp; safety']) expect(html).toContain(s);
    expect(html).toContain('Total human accounts');
    expect(html).toContain('25%'); // D1 retention 1 of 4
    expect(html).toContain('50%'); // accuracy 11 of 22
    expect(html).toContain('64%'); // buzz depth 640 permille
    expect(html).toContain('Literature');
    expect(html).toContain('Not measured here');
  });

  it('labels the bots-included view', () => {
    const html = renderToString(createElement(AnalyticsView, { report: report(7, true) }));
    expect(html).toContain('bots included');
  });
});

describe('charts', () => {
  const days = report().range.dayStarts;
  it('draws one bar per day and a polyline per series', () => {
    const bars = renderToString(createElement(BarChart, { days, values: [1, 2, 3, 4, 5, 6, 7] }));
    expect(bars.match(/<rect /g)).toHaveLength(7);
    const lines = renderToString(createElement(LineChart, { days, series: [[1, 2, 3, 4, 5, 6, 7], [0, 0, 0, 0, 0, 0, 0]] }));
    expect(lines.match(/<polyline /g)).toHaveLength(2);
  });

  it('copes with all-zero data', () => {
    const html = renderToString(createElement(BarChart, { days, values: new Array(7).fill(0) }));
    expect(html).not.toContain('NaN');
  });
});
