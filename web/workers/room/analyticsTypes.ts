/**
 * Response shape of GET /api/admin/analytics (analytics.ts). Dependency-free
 * so the client (src/screens/admin/Analytics.tsx) can import it.
 */

export const CHAT_SURFACES = ['lobby', 'room', 'dm', 'group', 'team'] as const;
export type ChatSurface = (typeof CHAT_SURFACES)[number];

export interface Retention {
  /** Users who signed up in range at least N days ago. */
  cohort: number;
  /** Of those, how many were active exactly N UTC days after signup day. */
  retained: number;
}

export interface AnalyticsReport {
  /** Server clock (ms) when this report was computed; cached copies keep it. */
  generatedAt: number;
  range: {
    /** Days in range; 0 for a minute view. */
    days: number;
    /** Bucket unit. Every `*PerDay` series and `dayStarts` has one entry per bucket. */
    unit: 'day' | 'minute';
    bucketMs: number;
    /** Buckets the `wau` series spans (7 days, or 15 minutes). */
    trailing: number;
    bots: boolean;
    from: number;
    to: number;
    /** Start (ms) of each bucket. */
    dayStarts: number[];
  };
  users: {
    total: number;
    newInRange: number;
    signupsPerDay: number[];
    dau: number[];
    /** Distinct users active in the `range.trailing` buckets ending on each one. */
    wau: number[];
    activeInRange: number;
    retention: { d1: Retention; d7: Retention };
    terms: { currentVersion: string; current: number; outdated: number; never: number; acceptedInRange: number };
    teamRequests: { inRange: number; approved: number; rejected: number; pending: number; pendingNow: number };
  };
  play: {
    tossupsPerDay: number[];
    quickPlayPerDay: number[];
    roomsPerDay: number[];
    tournamentMatchesPerDay: number[];
    topCategories: Array<{ category: string; heard: number; correct: number }>;
    tossups: { heard: number; correct: number; powers: number; negs: number };
    /** Mean buzz position (per mille of the question) on correct tossup buzzes. */
    buzzDepth: { avgPermille: number | null; n: number };
  };
  chat: {
    messagesPerDay: Record<ChatSurface, number[]>;
    reportsOpenedPerDay: number[];
    reportsResolvedPerDay: number[];
    resolutions: { dismissed: number; deleted: number; muted: number };
    openReportsNow: number;
    mutedNow: number;
  };
  omitted: string[];
}
