/**
 * Client store for the admin endpoints.
 *
 * Parallels `tournaments.ts`: a flat set of fetch helpers, one hook per
 * resource that owns the "currently loading / failed / here is the data"
 * state, and mutation functions a screen calls after approving an action.
 *
 * The shapes here mirror `workers/room/admin.ts`. Every endpoint is admin-only
 * on the server; this module keeps no secret of its own and simply reports
 * what the server said.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AuthRole } from './auth';
import type {
  AdminChatMessageView,
  ReportReason,
} from '../workers/room/chatTypes';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ProtestState = 'pending' | 'accepted' | 'rejected';
export type ProtestFilter = ProtestState | 'all';
export type ProtestDecision = 'accepted' | 'rejected';

export interface AdminUser {
  id: number;
  username: string;
  role: AuthRole;
  created_at: number;
  banned_at: number | null;
  /** AI player account. Only the admin dashboard ever learns this. */
  is_bot?: boolean;
}

export interface AdminUserList {
  users: AdminUser[];
  page: number;
  pageCount: number;
  total: number;
}

export interface AdminRoom {
  id: string;
  created_at: number;
  last_seen: number;
  player_count: number;
}

export interface AdminRoomList {
  rooms: AdminRoom[];
  /** Legacy field, carried only for an older server that still sends it. */
  note?: string;
}

export interface AdminPacket {
  id: string;
  name: string;
  tossup_count: number;
  bonus_count: number;
  uploader_id: number | null;
  uploader_name: string;
  created_at: number;
  /** Legacy alias for `created_at`, kept until older server builds roll out. */
  imported_at?: number;
}

export interface AdminPacketList {
  packets: AdminPacket[];
  note?: string;
}

export interface AdminProtest {
  id: number;
  tournament_id: number;
  tournament_name: string;
  question_id: string;
  raised_by: number;
  raised_by_username: string;
  reason: string;
  given_answer: string;
  state: ProtestState;
  created_at: number;
  resolved_by: number | null;
  resolved_at: number | null;
  resolved_note: string | null;
  /**
   * Points added to the player's scoreboard when the protest was accepted.
   * Null for pending or rejected protests, and also null when an accepted
   * protest has no matching attempt row (e.g. the client crashed before
   * recording the question).
   */
  restitution_delta: number | null;
}

// ---------------------------------------------------------------------------
// Fetch helpers
// ---------------------------------------------------------------------------

async function parseError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body && typeof body.error === 'string' && body.error.length > 0) {
      return body.error;
    }
  } catch {
    // Non-JSON body; fall through.
  }
  return `request failed (${res.status})`;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as T;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// Direct actions
// ---------------------------------------------------------------------------

export interface ListUsersOpts {
  q?: string;
  page?: number;
  limit?: number;
}

export async function listAdminUsers(opts: ListUsersOpts = {}): Promise<AdminUserList> {
  const params = new URLSearchParams();
  if (opts.q && opts.q.length > 0) params.set('q', opts.q);
  if (opts.page !== undefined) params.set('page', String(opts.page));
  if (opts.limit !== undefined) params.set('limit', String(opts.limit));
  const qs = params.toString();
  const path = `/api/admin/users${qs ? `?${qs}` : ''}`;
  return getJson<AdminUserList>(path);
}

export async function setUserRole(
  userId: number,
  role: AuthRole,
): Promise<AdminUser> {
  const body = await postJson<{ user: AdminUser }>(
    `/api/admin/users/${userId}/role`,
    { role },
  );
  return body.user;
}

export async function banUser(userId: number): Promise<AdminUser> {
  const body = await postJson<{ user: AdminUser }>(
    `/api/admin/users/${userId}/ban`,
    {},
  );
  return body.user;
}

export async function unbanUser(userId: number): Promise<AdminUser> {
  const body = await postJson<{ user: AdminUser }>(
    `/api/admin/users/${userId}/unban`,
    {},
  );
  return body.user;
}

export async function listAdminRooms(): Promise<AdminRoomList> {
  return getJson<AdminRoomList>('/api/admin/rooms');
}

export async function closeAdminRoom(code: string): Promise<void> {
  await postJson<unknown>(`/api/admin/rooms/${encodeURIComponent(code)}/close`, {});
}

export async function listAdminPackets(): Promise<AdminPacketList> {
  return getJson<AdminPacketList>('/api/admin/packets');
}

export async function removeAdminPacket(id: string): Promise<void> {
  await postJson<unknown>(
    `/api/admin/packets/${encodeURIComponent(id)}/remove`,
    {},
  );
}

export async function listAdminProtests(
  state: ProtestFilter = 'pending',
): Promise<AdminProtest[]> {
  const body = await getJson<{ protests: AdminProtest[] }>(
    `/api/admin/protests?state=${state}`,
  );
  return body.protests ?? [];
}

export async function resolveAdminProtest(
  id: number,
  decision: ProtestDecision,
  note?: string,
): Promise<AdminProtest> {
  const body = await postJson<{ protest: AdminProtest }>(
    `/api/admin/protests/${id}/resolve`,
    { decision, note },
  );
  return body.protest;
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

interface LoadableHandle<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  refresh(): Promise<void>;
}

export interface AdminUsersHandle extends LoadableHandle<AdminUserList> {
  query: string;
  page: number;
  limit: number;
  setQuery(q: string): void;
  setPage(p: number): void;
}

/**
 * Fetch the admin user list. Query and page can be driven from the screen;
 * each change triggers a refetch.
 */
export function useAdminUsers(initialLimit: number = 25): AdminUsersHandle {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AdminUserList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const limit = initialLimit;

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const body = await listAdminUsers({ q: query, page, limit });
      setData(body);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'failed to load');
    } finally {
      setLoading(false);
    }
  }, [query, page, limit]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return useMemo(
    () => ({
      data,
      loading,
      error,
      refresh,
      query,
      page,
      limit,
      setQuery: (q: string) => {
        setQuery(q);
        setPage(1);
      },
      setPage,
    }),
    [data, loading, error, refresh, query, page, limit],
  );
}

export function useAdminRooms(): LoadableHandle<AdminRoomList> {
  const [data, setData] = useState<AdminRoomList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setData(await listAdminRooms());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'failed to load');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { data, loading, error, refresh };
}

export function useAdminPackets(): LoadableHandle<AdminPacketList> {
  const [data, setData] = useState<AdminPacketList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setData(await listAdminPackets());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'failed to load');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { data, loading, error, refresh };
}

export interface AdminProtestsHandle extends LoadableHandle<AdminProtest[]> {
  filter: ProtestFilter;
  setFilter(f: ProtestFilter): void;
}

export function useAdminProtests(
  initialFilter: ProtestFilter = 'pending',
): AdminProtestsHandle {
  const [filter, setFilter] = useState<ProtestFilter>(initialFilter);
  const [data, setData] = useState<AdminProtest[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setData(await listAdminProtests(filter));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'failed to load');
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { data, loading, error, refresh, filter, setFilter };
}

// ---------------------------------------------------------------------------
// Chat moderation (contract: chat-contract.md "Admin REST")
// ---------------------------------------------------------------------------

export type AdminChatMessage = AdminChatMessageView;
export type ChatReportState = 'pending' | 'resolved';
export type ChatMuteDuration = '1h' | '24h' | '7d' | 'perm';

export interface AdminChatReporter {
  username: string;
  reason: ReportReason;
  note: string | null;
  createdAt: number;
}

export interface AdminChatReport {
  message: AdminChatMessageView;
  /** Up to 3 messages just before the reported one, same channel, oldest first. */
  context: AdminChatMessageView[];
  reporters: AdminChatReporter[];
  count: number;
  /** Both participants for a dm:* channel (ascending id), else []. */
  channelUsers: Array<{ userId: number; username: string }>;
}

export interface AdminChatMute {
  userId: number;
  username: string;
  mutedUntil: number;
}

export interface AdminChatUser {
  userId: number;
  username: string;
  role: string;
}

export interface AdminDmThread {
  peerId: number;
  peerUsername: string;
  status: 'open' | 'request';
  suppressed: boolean;
  lastMessageAt: number | null;
  count: number;
}

export async function listChatReports(
  state: ChatReportState = 'pending',
): Promise<AdminChatReport[]> {
  const body = await getJson<{ reports: AdminChatReport[] }>(
    `/api/admin/chat/reports?state=${state}`,
  );
  return body.reports ?? [];
}

/**
 * Closes a report. 'mute' also mutes the sender for `duration` and deletes
 * the message, so the report leaves the pending list like the other two.
 */
export async function resolveChatReport(
  messageId: number,
  action: 'dismiss' | 'delete',
): Promise<void>;
export async function resolveChatReport(
  messageId: number,
  action: 'mute',
  duration: ChatMuteDuration,
): Promise<void>;
export async function resolveChatReport(
  messageId: number,
  action: 'dismiss' | 'delete' | 'mute',
  duration?: ChatMuteDuration,
): Promise<void> {
  const body = action === 'mute' ? { action, duration } : { action };
  await postJson<unknown>(`/api/admin/chat/reports/${messageId}/resolve`, body);
}

export async function deleteChatMessage(messageId: number): Promise<void> {
  await postJson<unknown>(`/api/admin/chat/messages/${messageId}/delete`, {});
}

export async function muteChatUser(
  userId: number,
  duration: ChatMuteDuration,
): Promise<void> {
  await postJson<unknown>(`/api/admin/chat/users/${userId}/mute`, { duration });
}

export async function unmuteChatUser(userId: number): Promise<void> {
  await postJson<unknown>(`/api/admin/chat/users/${userId}/unmute`, {});
}

export async function listChatMutes(): Promise<AdminChatMute[]> {
  const body = await getJson<{ users: AdminChatMute[] }>('/api/admin/chat/mutes');
  return body.users ?? [];
}

export async function searchChatUsers(q: string): Promise<AdminChatUser[]> {
  const body = await getJson<{ users: AdminChatUser[] }>(
    `/api/admin/chat/users?q=${encodeURIComponent(q)}`,
  );
  return body.users ?? [];
}

export async function listUserDmThreads(userId: number): Promise<AdminDmThread[]> {
  const body = await getJson<{ threads: AdminDmThread[] }>(
    `/api/admin/chat/dms?userId=${userId}`,
  );
  return body.threads ?? [];
}

/** Oldest -> newest. `before` pages further back (a message id). */
export async function listDmThreadMessages(
  a: number,
  b: number,
  before?: number,
): Promise<AdminChatMessageView[]> {
  const qs = before !== undefined ? `?before=${before}` : '';
  const body = await getJson<{ messages: AdminChatMessageView[] }>(
    `/api/admin/chat/dms/${a}/${b}${qs}`,
  );
  return body.messages ?? [];
}

/** A group chat or team chat the user belongs to (admin view). */
export interface AdminGroupChat {
  /** `group:<id>` or `team:<id>`. */
  channel: string;
  name: string;
  kind: 'group' | 'team';
  memberCount: number;
  lastMessageAt: number | null;
  count: number;
}

export async function listUserGroupChats(userId: number): Promise<AdminGroupChat[]> {
  const body = await getJson<{ groups: AdminGroupChat[] }>(
    `/api/admin/chat/groups?userId=${userId}`,
  );
  return body.groups ?? [];
}

/**
 * Path for a channel id. `group:<n>`, `team:<n>` and `room:<CODE>[:a|b]` are
 * sent as-is (the routes are spelled with the raw channel); anything else is
 * percent-encoded so it stays one path segment.
 */
export function adminChannelPath(channel: string): string {
  const safe = /^(group:\d+|team:\d+|room:[A-Za-z0-9]+(:[ab])?)$/.test(channel)
    ? channel
    : encodeURIComponent(channel);
  return `/api/admin/chat/channel/${safe}`;
}

/** Any channel's messages, oldest -> newest. `before` pages further back. */
export async function listChannelMessages(
  channel: string,
  before?: number,
): Promise<AdminChatMessageView[]> {
  const qs = before !== undefined ? `?before=${before}` : '';
  const body = await getJson<{ messages: AdminChatMessageView[] }>(
    `${adminChannelPath(channel)}${qs}`,
  );
  return body.messages ?? [];
}

/** chatPolicy.PERMANENT_MUTE is Date's max; anything past year 9999 reads as permanent. */
export function isPermanentMute(until: number): boolean {
  return until >= 8_640_000_000_000_000 || until > Date.UTC(9999, 11, 31, 23, 59, 59);
}

export interface AdminChatReportsHandle extends LoadableHandle<AdminChatReport[]> {
  state: ChatReportState;
  setState(s: ChatReportState): void;
}

export function useAdminChatReports(
  initial: ChatReportState = 'pending',
): AdminChatReportsHandle {
  const [state, setState] = useState<ChatReportState>(initial);
  const [data, setData] = useState<AdminChatReport[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setData(await listChatReports(state));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'failed to load');
    } finally {
      setLoading(false);
    }
  }, [state]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { data, loading, error, refresh, state, setState };
}

export function useAdminChatMutes(): LoadableHandle<AdminChatMute[]> {
  const [data, setData] = useState<AdminChatMute[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setData(await listChatMutes());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'failed to load');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { data, loading, error, refresh };
}

// ---------------------------------------------------------------------------
// Contact inbox
// ---------------------------------------------------------------------------

export type ContactInboxState = 'open' | 'resolved';

export interface AdminContactMessage {
  id: number;
  /** Null for a signed-out (guest) sender. */
  username: string | null;
  kind: 'bug' | 'idea' | 'safety' | 'other';
  body: string;
  replyTo: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

export async function listAdminContact(
  state: ContactInboxState = 'open',
): Promise<AdminContactMessage[]> {
  const body = await getJson<{ messages: AdminContactMessage[] }>(
    `/api/admin/contact?state=${state}`,
  );
  return body.messages ?? [];
}

export async function resolveAdminContact(id: number): Promise<void> {
  await postJson<unknown>(`/api/admin/contact/${id}/resolve`, {});
}

export interface AdminContactHandle extends LoadableHandle<AdminContactMessage[]> {
  state: ContactInboxState;
  setState(s: ContactInboxState): void;
}

export function useAdminContact(
  initialState: ContactInboxState = 'open',
): AdminContactHandle {
  const [state, setState] = useState<ContactInboxState>(initialState);
  const [data, setData] = useState<AdminContactMessage[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setData(await listAdminContact(state));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'failed to load');
    } finally {
      setLoading(false);
    }
  }, [state]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { data, loading, error, refresh, state, setState };
}
