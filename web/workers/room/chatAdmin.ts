/**
 * Admin chat moderation, /api/admin/chat/* (role admin; 401 signed out,
 * 403 otherwise). Unlike every other chat surface these responses MAY carry
 * a user's role, so moderators can tell bots and admins apart.
 *
 * index.ts claims /api/admin/chat/* before the generic handleAdmin dispatch
 * (which answers every /api/admin/* path itself).
 */

import { requireUser } from './auth';
import {
  announceRemoval,
  dmParticipants,
  json,
  parseId,
  readBody,
  safePublish,
  type ChatDeps,
} from './chatApi';
import { muteUntil, type MuteDuration } from './chatPolicy';
import type { ReportResolution, ReportState } from './chatStore';
import { dmChannel, type AdminChatMessageView } from './chatTypes';

export const ADMIN_PAGE_LIMIT = 50;
export const REPORT_LIST_LIMIT = 50;
export const REPORT_CONTEXT = 3;
export const USER_SEARCH_LIMIT = 25;

const DURATIONS: readonly MuteDuration[] = ['1h', '24h', '7d', 'perm'];

function isDuration(v: unknown): v is MuteDuration {
  return typeof v === 'string' && (DURATIONS as readonly string[]).includes(v);
}

async function requireAdmin(request: Request, d: ChatDeps): Promise<{ id: number } | Response> {
  const me = await requireUser(request, d.auth, d.ctx.now);
  if (!me) return json({ error: 'not signed in' }, 401);
  if (me.role !== 'admin') return json({ error: 'admin only' }, 403);
  return me;
}

// ---------------------------------------------------------------------------
// Moderation actions
// ---------------------------------------------------------------------------

async function removeMessage(
  d: ChatDeps,
  msg: AdminChatMessageView,
  adminId: number,
  resolution: ReportResolution,
): Promise<void> {
  const now = d.ctx.now;
  await d.store.deleteMessage(msg.id, adminId, now);
  await d.store.resolveReports(msg.id, resolution, adminId, now);
  await announceRemoval(msg, d);
}

async function applyMute(d: ChatDeps, userId: number, duration: MuteDuration | null): Promise<number | null> {
  const until = duration == null ? null : muteUntil(duration, d.ctx.now);
  await d.store.setMute(userId, until);
  await safePublish(d.hub, { targets: [userId], event: { t: 'muted', until } });
  return until;
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function handleReports(d: ChatDeps, url: URL): Promise<Response> {
  const state: ReportState = url.searchParams.get('state') === 'resolved' ? 'resolved' : 'pending';
  const ids = await d.store.reportedMessageIds(state, REPORT_LIST_LIMIT);
  const reports = [];
  for (const id of ids) {
    const message = await d.store.getMessage(id);
    if (!message) continue;
    const context = await d.store.contextBefore(message.channel, message.id, REPORT_CONTEXT);
    const reporters = await d.store.reportersFor(id, state);
    const parts = dmParticipants(message.channel);
    let channelUsers: Array<{ userId: number; username: string }> = [];
    if (parts) {
      const names = await d.store.usernames(parts);
      channelUsers = parts.map((userId) => ({ userId, username: names.get(userId) ?? '' }));
    }
    reports.push({ message, context, reporters, count: reporters.length, channelUsers });
  }
  return json({ reports });
}

async function handleResolve(d: ChatDeps, adminId: number, messageId: number, request: Request): Promise<Response> {
  const msg = await d.store.getMessage(messageId);
  if (!msg) return json({ error: 'No such message' }, 404);
  const b = await readBody(request);
  const action = b?.action;
  if (action === 'dismiss') {
    await d.store.resolveReports(messageId, 'dismissed', adminId, d.ctx.now);
    await d.store.unhideMessage(messageId);
    return json({ ok: true });
  }
  if (action === 'delete') {
    await removeMessage(d, msg, adminId, 'deleted');
    return json({ ok: true });
  }
  if (action === 'mute') {
    const duration = b?.duration;
    if (!isDuration(duration)) return json({ error: 'duration must be one of 1h, 24h, 7d, perm' }, 400);
    const mutedUntil = await applyMute(d, msg.userId, duration);
    await removeMessage(d, msg, adminId, 'muted');
    return json({ ok: true, mutedUntil });
  }
  return json({ error: 'action must be dismiss, delete or mute' }, 400);
}

async function handleDeleteMessage(d: ChatDeps, adminId: number, messageId: number): Promise<Response> {
  const msg = await d.store.getMessage(messageId);
  if (!msg) return json({ error: 'No such message' }, 404);
  await removeMessage(d, msg, adminId, 'deleted');
  return json({ ok: true });
}

async function handleMute(d: ChatDeps, userId: number, request: Request): Promise<Response> {
  const user = await d.store.findUserById(userId);
  if (!user) return json({ error: 'No such user' }, 404);
  const b = await readBody(request);
  const duration = b?.duration;
  if (!isDuration(duration)) return json({ error: 'duration must be one of 1h, 24h, 7d, perm' }, 400);
  const mutedUntil = await applyMute(d, userId, duration);
  return json({ ok: true, mutedUntil });
}

async function handleUnmute(d: ChatDeps, userId: number): Promise<Response> {
  const user = await d.store.findUserById(userId);
  if (!user) return json({ error: 'No such user' }, 404);
  await applyMute(d, userId, null);
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

/** Handles /api/admin/chat/*. Returns null for any other path. */
export async function handleChatAdmin(request: Request, d: ChatDeps): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith('/api/admin/chat/')) return null;

  const admin = await requireAdmin(request, d);
  if (admin instanceof Response) return admin;

  const segs = path.slice('/api/admin/chat/'.length).split('/');
  const [a, b, c] = segs;
  const n = segs.length;
  const method = request.method;
  const want = (m: string, fn: () => Promise<Response>) =>
    method === m ? fn() : Promise.resolve(json({ error: 'method not allowed' }, 405));

  if (a === 'reports') {
    if (n === 1) return want('GET', () => handleReports(d, url));
    const id = parseId(b);
    if (n === 3 && c === 'resolve' && id != null) return want('POST', () => handleResolve(d, admin.id, id, request));
  }

  if (a === 'messages' && n === 3 && c === 'delete') {
    const id = parseId(b);
    if (id != null) return want('POST', () => handleDeleteMessage(d, admin.id, id));
  }

  if (a === 'users') {
    if (n === 1) {
      return want('GET', async () => {
        const q = (url.searchParams.get('q') ?? '').trim().slice(0, 64);
        return json({ users: await d.store.searchUsers(q, USER_SEARCH_LIMIT) });
      });
    }
    const id = parseId(b);
    if (n === 3 && id != null && c === 'mute') return want('POST', () => handleMute(d, id, request));
    if (n === 3 && id != null && c === 'unmute') return want('POST', () => handleUnmute(d, id));
  }

  if (a === 'mutes' && n === 1) {
    return want('GET', async () => json({ users: await d.store.listMutes(d.ctx.now) }));
  }

  if (a === 'dms') {
    if (n === 1) {
      return want('GET', async () => {
        const userId = parseId(url.searchParams.get('userId'));
        if (userId == null) return json({ error: 'userId is required' }, 400);
        return json({ threads: await d.store.adminThreadsFor(userId) });
      });
    }
    const x = parseId(b);
    const y = parseId(c);
    if (n === 3 && x != null && y != null) {
      return want('GET', async () => {
        const before = parseId(url.searchParams.get('before'));
        const messages = await d.store.listChannelAdmin(dmChannel(x, y), {
          limit: ADMIN_PAGE_LIMIT,
          ...(before != null ? { beforeId: before } : {}),
        });
        return json({ messages });
      });
    }
  }

  if (a === 'groups' && n === 1) {
    return want('GET', async () => {
      const userId = parseId(url.searchParams.get('userId'));
      if (userId == null) return json({ error: 'userId is required' }, 400);
      return json({ groups: await d.store.adminGroupsFor(userId) });
    });
  }

  // Any channel by name, e.g. group:<id>, team:<id>, room:<CODE>:<side>.
  if (a === 'channel' && n === 2) {
    const channel = parseAdminChannel(b);
    if (channel == null) return json({ error: 'No such channel' }, 404);
    return want('GET', async () => {
      const before = parseId(url.searchParams.get('before'));
      const messages = await d.store.listChannelAdmin(channel, {
        limit: ADMIN_PAGE_LIMIT,
        ...(before != null ? { beforeId: before } : {}),
      });
      return json({ messages });
    });
  }

  return json({ error: 'not found' }, 404);
}

const ADMIN_CHANNEL_RE = /^(lobby|room:[A-Za-z0-9]{1,16}(:[ab])?|dm:\d{1,15}:\d{1,15}|group:\d{1,15}|team:\d{1,15})$/;

/** A channel name from a (possibly percent-encoded) path segment, or null. */
function parseAdminChannel(raw: string | undefined): string | null {
  if (raw == null) return null;
  let s: string;
  try {
    s = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (!ADMIN_CHANNEL_RE.test(s)) return null;
  // Room codes are stored upper-case.
  return s.startsWith('room:') ? s.replace(/^room:([A-Za-z0-9]+)/, (_m, code: string) => `room:${code.toUpperCase()}`) : s;
}
