/**
 * D1 storage for chat (migration 0013_chat.sql; group chats and teams from
 * 0015_teams_groups.sql).
 *
 * `d1ChatStore(db)` implements chatTypes.ChatStore (what room.ts and
 * botLobby.ts use) plus the wider ChatApiStore that chatApi.ts and
 * chatAdmin.ts need. Tests run it against a node:sqlite-backed D1 shim with
 * every migration applied, so the SQL here is exercised for real.
 *
 * Visibility rules every non-admin read applies:
 *   - deleted (admin) and hidden (3+ reports) messages never show;
 *   - shadow messages (sent across a block) show to their sender only;
 *   - listChannel (lobby / room / room side / group / team) also drops
 *     messages from anyone in a block relation with the viewer. DM history (listDm) does not: a DM thread
 *     relies on shadow alone, so the blocked user's view of the history the
 *     blocker wrote before the block never changes (the block stays silent).
 */

import type {
  AdminChatMessageView,
  ChatActorRow,
  ChatChannel,
  ChatMessageView,
  ChatStore,
  DmPolicy,
  ReportReason,
  TeamRef,
} from './chatTypes';

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

/** A user as chat needs it. `role` is for server decisions only. */
export interface ChatUserRow {
  id: number;
  username: string;
  role: string;
  dmPolicy: DmPolicy;
  bannedAt: number | null;
}

export interface DmThreadRow {
  userA: number;
  userB: number;
  status: 'request' | 'open';
  requestedBy: number;
  suppressed: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface FriendshipRow {
  userA: number;
  userB: number;
  status: 'pending' | 'accepted';
  requestedBy: number;
  suppressed: boolean;
  createdAt: number;
  acceptedAt: number | null;
}

export interface ReporterRow {
  username: string;
  reason: string;
  note: string | null;
  createdAt: number;
}

export interface AdminThreadRow {
  peerId: number;
  peerUsername: string;
  status: 'request' | 'open';
  suppressed: boolean;
  lastMessageAt: number | null;
  count: number;
}

/** A user-made group chat (migration 0015). Channel `group:<id>`. */
export interface GroupRow {
  id: number;
  name: string;
  ownerId: number;
  createdAt: number;
  updatedAt: number;
}

/** Group members come back longest-standing first (joined_at, then insert order). */
export interface GroupMemberRow {
  userId: number;
  username: string;
  role: 'owner' | 'member';
  joinedAt: number;
}

export interface AdminGroupRow {
  channel: ChatChannel;
  name: string;
  kind: 'group' | 'team';
  memberCount: number;
  lastMessageAt: number | null;
  count: number;
}

export type ReportState = 'pending' | 'resolved';
export type ReportResolution = 'dismissed' | 'deleted' | 'muted';

/** Everything chatApi.ts / chatAdmin.ts need on top of ChatStore. */
export interface ChatApiStore extends ChatStore {
  findUserById(id: number): Promise<ChatUserRow | null>;
  /** Exact match first, then case-insensitive. */
  findUserByName(username: string): Promise<ChatUserRow | null>;
  setDmPolicy(userId: number, policy: DmPolicy): Promise<void>;
  setMute(userId: number, until: number | null): Promise<void>;
  listMutes(now: number): Promise<Array<{ userId: number; username: string; mutedUntil: number }>>;
  searchUsers(q: string, limit: number): Promise<Array<{ userId: number; username: string; role: string }>>;

  getThread(a: number, b: number): Promise<DmThreadRow | null>;
  putThread(row: DmThreadRow): Promise<void>;
  /** Every thread this user is in, newest activity first. */
  threadsFor(userId: number, limit: number): Promise<DmThreadRow[]>;
  countMessagesBy(channel: ChatChannel, userId: number): Promise<number>;

  getFriendship(a: number, b: number): Promise<FriendshipRow | null>;
  putFriendship(row: FriendshipRow): Promise<void>;
  deleteFriendship(a: number, b: number): Promise<void>;
  friendshipsFor(userId: number): Promise<FriendshipRow[]>;
  /** Accepted friends' ids (the hub uses this for presence). */
  friendIds(userId: number): Promise<number[]>;

  hasBlock(a: number, b: number): Promise<boolean>;
  /** Adds the block, deletes friendship rows, suppresses pending DM requests. */
  addBlock(blockerId: number, blockedId: number, now: number): Promise<void>;
  removeBlock(blockerId: number, blockedId: number): Promise<void>;
  listBlocks(blockerId: number): Promise<Array<{ userId: number; username: string }>>;

  usernames(ids: number[]): Promise<Map<number, string>>;

  /** Admin view of one message (any state), or null. */
  getMessage(id: number): Promise<AdminChatMessageView | null>;
  /** DM history for a participant: hides deleted/hidden and others' shadow. */
  listDm(
    channel: ChatChannel,
    viewerId: number,
    opts: { beforeId?: number; limit: number },
  ): Promise<ChatMessageView[]>;
  lastVisibleDm(channel: ChatChannel, viewerId: number): Promise<ChatMessageView | null>;
  /** Messages from others after lastReadId that the viewer can see. */
  unreadCount(channel: ChatChannel, viewerId: number, lastReadId: number): Promise<number>;
  getRead(userId: number, channel: ChatChannel): Promise<number>;
  /** Moves the read marker forward only. */
  setRead(userId: number, channel: ChatChannel, lastId: number): Promise<void>;

  /** False when this reporter already reported this message. */
  addReport(r: {
    messageId: number;
    reporterId: number;
    reason: ReportReason;
    note: string | null;
    createdAt: number;
  }): Promise<boolean>;
  openReporterCount(messageId: number): Promise<number>;
  hideMessage(id: number, now: number): Promise<void>;
  unhideMessage(id: number): Promise<void>;
  deleteMessage(id: number, by: number, now: number): Promise<void>;
  resolveReports(messageId: number, resolution: ReportResolution, by: number, now: number): Promise<void>;
  reportedMessageIds(state: ReportState, limit: number): Promise<number[]>;
  reportersFor(messageId: number, state: ReportState): Promise<ReporterRow[]>;
  /** Admin view of up to `n` messages before `id` in its channel, oldest first. */
  contextBefore(channel: ChatChannel, id: number, n: number): Promise<AdminChatMessageView[]>;
  listChannelAdmin(
    channel: ChatChannel,
    opts: { beforeId?: number; limit: number },
  ): Promise<AdminChatMessageView[]>;
  adminThreadsFor(userId: number): Promise<AdminThreadRow[]>;

  // -- Group chats and team chats (0015) -----------------------------------

  /** Creates the group with `ownerId` as owner plus `memberIds`; returns its id. */
  createGroup(g: { name: string; ownerId: number; memberIds: number[]; now: number }): Promise<number>;
  getGroup(groupId: number): Promise<GroupRow | null>;
  /** Groups this user is a member of. */
  groupsFor(userId: number): Promise<GroupRow[]>;
  groupMembers(groupId: number): Promise<GroupMemberRow[]>;
  isGroupMember(groupId: number, userId: number): Promise<boolean>;
  addGroupMember(groupId: number, userId: number, addedBy: number, now: number): Promise<void>;
  removeGroupMember(groupId: number, userId: number): Promise<void>;
  /** Makes `userId` the owner (owner_id and member roles). */
  setGroupOwner(groupId: number, userId: number, now: number): Promise<void>;
  renameGroup(groupId: number, name: string, now: number): Promise<void>;
  /** Removes the group and its member rows (messages age out via retention). */
  deleteGroup(groupId: number): Promise<void>;
  /** The approved team this user is on, or null. */
  userTeam(userId: number): Promise<TeamRef | null>;
  /** An approved team, or null. */
  getTeam(teamId: number): Promise<TeamRef | null>;
  /** Everyone with users.team_id = teamId (bots included, like anyone), by username. */
  teamMembers(teamId: number): Promise<Array<{ userId: number; username: string }>>;
  /**
   * Unread for a group / team channel: messages from others after lastReadId
   * the viewer can see (not deleted / hidden / shadow, no block relation).
   */
  channelUnread(channel: ChatChannel, viewerId: number, lastReadId: number): Promise<number>;
  /** Admin: a user's groups plus their team chat. */
  adminGroupsFor(userId: number): Promise<AdminGroupRow[]>;

  /** Retention cron. Returns how many messages were deleted. */
  pruneRetention(now: number): Promise<number>;
}

// ---------------------------------------------------------------------------
// Retention
// ---------------------------------------------------------------------------

// room:<CODE> and room:<CODE>:<side> keep 7 days; lobby, dm:, group:, team: 90.
const DAY_MS = 24 * 60 * 60 * 1000;
export const ROOM_RETENTION_MS = 7 * DAY_MS;
export const LONG_RETENTION_MS = 90 * DAY_MS;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function numOrNull(v: unknown): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Order a pair so user_a < user_b. */
export function pair(a: number, b: number): [number, number] {
  return a < b ? [a, b] : [b, a];
}

const MSG_COLS =
  'm.id, m.channel, m.user_id, u.username, u.role, m.body, m.created_at, m.deleted_at, m.hidden_at, m.shadow';
const MSG_FROM = 'chat_messages m JOIN users u ON u.id = m.user_id';

function rowToView(r: Record<string, unknown>): ChatMessageView {
  return {
    id: num(r.id),
    channel: String(r.channel),
    userId: num(r.user_id),
    username: String(r.username ?? ''),
    body: String(r.body ?? ''),
    createdAt: num(r.created_at),
  };
}

function rowToAdmin(r: Record<string, unknown>): AdminChatMessageView {
  return {
    ...rowToView(r),
    role: String(r.role ?? 'user'),
    deletedAt: numOrNull(r.deleted_at),
    hiddenAt: numOrNull(r.hidden_at),
    shadow: num(r.shadow) === 1,
  };
}

function rowToUser(r: Record<string, unknown>): ChatUserRow {
  return {
    id: num(r.id),
    username: String(r.username ?? ''),
    role: String(r.role ?? 'user'),
    dmPolicy: r.dm_policy === 'nobody' ? 'nobody' : 'everyone',
    bannedAt: numOrNull(r.banned_at),
  };
}

function rowToThread(r: Record<string, unknown>): DmThreadRow {
  return {
    userA: num(r.user_a),
    userB: num(r.user_b),
    status: r.status === 'open' ? 'open' : 'request',
    requestedBy: num(r.requested_by),
    suppressed: num(r.suppressed) === 1,
    createdAt: num(r.created_at),
    updatedAt: num(r.updated_at),
  };
}

function rowToFriendship(r: Record<string, unknown>): FriendshipRow {
  return {
    userA: num(r.user_a),
    userB: num(r.user_b),
    status: r.status === 'accepted' ? 'accepted' : 'pending',
    requestedBy: num(r.requested_by),
    suppressed: num(r.suppressed) === 1,
    createdAt: num(r.created_at),
    acceptedAt: numOrNull(r.accepted_at),
  };
}

function rowToGroup(r: Record<string, unknown>): GroupRow {
  return {
    id: num(r.id),
    name: String(r.name ?? ''),
    ownerId: num(r.owner_id),
    createdAt: num(r.created_at),
    updatedAt: num(r.updated_at),
  };
}

const USER_COLS = 'id, username, role, dm_policy, banned_at';

/** Escapes LIKE wildcards; pair with ESCAPE '\'. */
function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

// ---------------------------------------------------------------------------
// D1 store
// ---------------------------------------------------------------------------

export function d1ChatStore(db: D1Database): ChatApiStore {
  async function all(sql: string, ...args: unknown[]): Promise<Array<Record<string, unknown>>> {
    const res = await db
      .prepare(sql)
      .bind(...args)
      .all<Record<string, unknown>>();
    return res.results ?? [];
  }
  async function first(sql: string, ...args: unknown[]): Promise<Record<string, unknown> | null> {
    return (
      (await db
        .prepare(sql)
        .bind(...args)
        .first<Record<string, unknown>>()) ?? null
    );
  }
  async function run(sql: string, ...args: unknown[]): Promise<D1Result> {
    return db
      .prepare(sql)
      .bind(...args)
      .run();
  }

  /** Visible-to-a-participant predicate for DM history. */
  const dmVisible = 'm.deleted_at IS NULL AND m.hidden_at IS NULL AND (m.shadow = 0 OR m.user_id = ?)';
  /** Sender is in no block relation with the viewer (binds viewerId twice). */
  const notBlocked = `m.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE blocker_id = ?
                                        UNION SELECT blocker_id FROM user_blocks WHERE blocked_id = ?)`;

  const store: ChatApiStore = {
    // -- ChatStore ---------------------------------------------------------

    async getActor(userId): Promise<ChatActorRow | null> {
      const r = await first(
        'SELECT id, username, role, created_at, chat_muted_until, tos_version FROM users WHERE id = ?',
        userId,
      );
      if (!r) return null;
      return {
        id: num(r.id),
        username: String(r.username ?? ''),
        role: String(r.role ?? 'user'),
        createdAt: num(r.created_at),
        chatMutedUntil: numOrNull(r.chat_muted_until),
        tosVersion: r.tos_version == null ? null : String(r.tos_version),
      };
    },

    async recentByUser(userId, since) {
      const rows = await all(
        'SELECT created_at, body FROM chat_messages WHERE user_id = ? AND created_at >= ? ORDER BY created_at',
        userId,
        since,
      );
      return rows.map((r) => ({ createdAt: num(r.created_at), body: String(r.body ?? '') }));
    },

    async insertMessage(m) {
      const res = await run(
        'INSERT INTO chat_messages (channel, user_id, body, created_at, shadow) VALUES (?, ?, ?, ?, ?)',
        m.channel,
        m.userId,
        m.body,
        m.createdAt,
        m.shadow ? 1 : 0,
      );
      const id = num((res as { meta?: { last_row_id?: number } }).meta?.last_row_id);
      const u = await first('SELECT username FROM users WHERE id = ?', m.userId);
      return {
        id,
        channel: m.channel,
        userId: m.userId,
        username: String(u?.username ?? ''),
        body: m.body,
        createdAt: m.createdAt,
      };
    },

    async listChannel(channel, viewerId, opts) {
      const where = ['m.channel = ?', 'm.deleted_at IS NULL', 'm.hidden_at IS NULL'];
      const args: unknown[] = [channel];
      if (viewerId == null) {
        where.push('m.shadow = 0');
      } else {
        where.push('(m.shadow = 0 OR m.user_id = ?)');
        args.push(viewerId);
        where.push(
          `m.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE blocker_id = ?
                             UNION SELECT blocker_id FROM user_blocks WHERE blocked_id = ?)`,
        );
        args.push(viewerId, viewerId);
      }
      if (opts.beforeId != null) {
        where.push('m.id < ?');
        args.push(opts.beforeId);
      }
      if (opts.since != null) {
        where.push('m.created_at >= ?');
        args.push(opts.since);
      }
      args.push(Math.max(0, Math.floor(opts.limit)));
      const rows = await all(
        `SELECT ${MSG_COLS} FROM ${MSG_FROM} WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT ?`,
        ...args,
      );
      return rows.map(rowToView).reverse();
    },

    async blockedPeers(userId) {
      const rows = await all(
        `SELECT blocked_id AS id FROM user_blocks WHERE blocker_id = ?
         UNION SELECT blocker_id AS id FROM user_blocks WHERE blocked_id = ?`,
        userId,
        userId,
      );
      return rows.map((r) => num(r.id));
    },

    async randomBot(random) {
      const c = await first("SELECT COUNT(*) AS c FROM users WHERE role = 'bot' AND banned_at IS NULL");
      const count = num(c?.c);
      if (count === 0) return null;
      const offset = Math.min(count - 1, Math.max(0, Math.floor(random() * count)));
      const r = await first(
        "SELECT id, username FROM users WHERE role = 'bot' AND banned_at IS NULL ORDER BY id LIMIT 1 OFFSET ?",
        offset,
      );
      return r ? { id: num(r.id), username: String(r.username ?? '') } : null;
    },

    // -- Users -------------------------------------------------------------

    async findUserById(id) {
      const r = await first(`SELECT ${USER_COLS} FROM users WHERE id = ?`, id);
      return r ? rowToUser(r) : null;
    },

    async findUserByName(username) {
      const exact = await first(`SELECT ${USER_COLS} FROM users WHERE username = ?`, username);
      if (exact) return rowToUser(exact);
      const loose = await first(
        `SELECT ${USER_COLS} FROM users WHERE username = ? COLLATE NOCASE ORDER BY id LIMIT 1`,
        username,
      );
      return loose ? rowToUser(loose) : null;
    },

    async setDmPolicy(userId, policy) {
      await run('UPDATE users SET dm_policy = ? WHERE id = ?', policy, userId);
    },

    async setMute(userId, until) {
      await run('UPDATE users SET chat_muted_until = ? WHERE id = ?', until, userId);
    },

    async listMutes(now) {
      const rows = await all(
        `SELECT id, username, chat_muted_until FROM users
          WHERE chat_muted_until IS NOT NULL AND chat_muted_until > ?
          ORDER BY chat_muted_until DESC`,
        now,
      );
      return rows.map((r) => ({
        userId: num(r.id),
        username: String(r.username ?? ''),
        mutedUntil: num(r.chat_muted_until),
      }));
    },

    async searchUsers(q, limit) {
      const rows = await all(
        `SELECT id, username, role FROM users WHERE username LIKE ? ESCAPE '\\' ORDER BY username LIMIT ?`,
        `%${likeEscape(q)}%`,
        limit,
      );
      return rows.map((r) => ({ userId: num(r.id), username: String(r.username ?? ''), role: String(r.role ?? 'user') }));
    },

    async usernames(ids) {
      const out = new Map<number, string>();
      const uniq = [...new Set(ids)].filter((id) => Number.isSafeInteger(id));
      if (uniq.length === 0) return out;
      const rows = await all(
        `SELECT id, username FROM users WHERE id IN (${uniq.map(() => '?').join(',')})`,
        ...uniq,
      );
      for (const r of rows) out.set(num(r.id), String(r.username ?? ''));
      return out;
    },

    // -- DM threads --------------------------------------------------------

    async getThread(a, b) {
      const [x, y] = pair(a, b);
      const r = await first('SELECT * FROM dm_threads WHERE user_a = ? AND user_b = ?', x, y);
      return r ? rowToThread(r) : null;
    },

    async putThread(t) {
      const [x, y] = pair(t.userA, t.userB);
      await run(
        `INSERT INTO dm_threads (user_a, user_b, status, requested_by, suppressed, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_a, user_b) DO UPDATE SET
           status = excluded.status, requested_by = excluded.requested_by,
           suppressed = excluded.suppressed, updated_at = excluded.updated_at`,
        x,
        y,
        t.status,
        t.requestedBy,
        t.suppressed ? 1 : 0,
        t.createdAt,
        t.updatedAt,
      );
    },

    async threadsFor(userId, limit) {
      const rows = await all(
        'SELECT * FROM dm_threads WHERE user_a = ? OR user_b = ? ORDER BY updated_at DESC LIMIT ?',
        userId,
        userId,
        limit,
      );
      return rows.map(rowToThread);
    },

    async countMessagesBy(channel, userId) {
      const r = await first(
        'SELECT COUNT(*) AS c FROM chat_messages WHERE channel = ? AND user_id = ?',
        channel,
        userId,
      );
      return num(r?.c);
    },

    // -- Friendships -------------------------------------------------------

    async getFriendship(a, b) {
      const [x, y] = pair(a, b);
      const r = await first('SELECT * FROM friendships WHERE user_a = ? AND user_b = ?', x, y);
      return r ? rowToFriendship(r) : null;
    },

    async putFriendship(f) {
      const [x, y] = pair(f.userA, f.userB);
      await run(
        `INSERT INTO friendships (user_a, user_b, status, requested_by, suppressed, created_at, accepted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_a, user_b) DO UPDATE SET
           status = excluded.status, requested_by = excluded.requested_by,
           suppressed = excluded.suppressed, accepted_at = excluded.accepted_at`,
        x,
        y,
        f.status,
        f.requestedBy,
        f.suppressed ? 1 : 0,
        f.createdAt,
        f.acceptedAt,
      );
    },

    async deleteFriendship(a, b) {
      const [x, y] = pair(a, b);
      await run('DELETE FROM friendships WHERE user_a = ? AND user_b = ?', x, y);
    },

    async friendshipsFor(userId) {
      const rows = await all(
        'SELECT * FROM friendships WHERE user_a = ? OR user_b = ? ORDER BY created_at DESC',
        userId,
        userId,
      );
      return rows.map(rowToFriendship);
    },

    async friendIds(userId) {
      const rows = await all(
        `SELECT CASE WHEN user_a = ? THEN user_b ELSE user_a END AS id FROM friendships
          WHERE (user_a = ? OR user_b = ?) AND status = 'accepted'`,
        userId,
        userId,
        userId,
      );
      return rows.map((r) => num(r.id));
    },

    // -- Blocks ------------------------------------------------------------

    async hasBlock(a, b) {
      const r = await first(
        `SELECT 1 AS x FROM user_blocks
          WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1`,
        a,
        b,
        b,
        a,
      );
      return r != null;
    },

    async addBlock(blockerId, blockedId, now) {
      const [x, y] = pair(blockerId, blockedId);
      await db.batch([
        db
          .prepare('INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)')
          .bind(blockerId, blockedId, now),
        db.prepare('DELETE FROM friendships WHERE user_a = ? AND user_b = ?').bind(x, y),
        db
          .prepare("UPDATE dm_threads SET suppressed = 1 WHERE user_a = ? AND user_b = ? AND status = 'request'")
          .bind(x, y),
      ]);
    },

    async removeBlock(blockerId, blockedId) {
      await run('DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?', blockerId, blockedId);
    },

    async listBlocks(blockerId) {
      const rows = await all(
        `SELECT b.blocked_id AS id, u.username FROM user_blocks b JOIN users u ON u.id = b.blocked_id
          WHERE b.blocker_id = ? ORDER BY b.created_at DESC`,
        blockerId,
      );
      return rows.map((r) => ({ userId: num(r.id), username: String(r.username ?? '') }));
    },

    // -- Messages ----------------------------------------------------------

    async getMessage(id) {
      const r = await first(`SELECT ${MSG_COLS} FROM ${MSG_FROM} WHERE m.id = ?`, id);
      return r ? rowToAdmin(r) : null;
    },

    async listDm(channel, viewerId, opts) {
      const args: unknown[] = [channel, viewerId];
      let before = '';
      if (opts.beforeId != null) {
        before = ' AND m.id < ?';
        args.push(opts.beforeId);
      }
      args.push(Math.max(0, Math.floor(opts.limit)));
      const rows = await all(
        `SELECT ${MSG_COLS} FROM ${MSG_FROM} WHERE m.channel = ? AND ${dmVisible}${before}
          ORDER BY m.id DESC LIMIT ?`,
        ...args,
      );
      return rows.map(rowToView).reverse();
    },

    async lastVisibleDm(channel, viewerId) {
      const r = await first(
        `SELECT ${MSG_COLS} FROM ${MSG_FROM} WHERE m.channel = ? AND ${dmVisible} ORDER BY m.id DESC LIMIT 1`,
        channel,
        viewerId,
      );
      return r ? rowToView(r) : null;
    },

    async unreadCount(channel, viewerId, lastReadId) {
      const r = await first(
        `SELECT COUNT(*) AS c FROM chat_messages m
          WHERE m.channel = ? AND ${dmVisible} AND m.user_id != ? AND m.id > ?`,
        channel,
        viewerId,
        viewerId,
        lastReadId,
      );
      return num(r?.c);
    },

    async getRead(userId, channel) {
      const r = await first('SELECT last_read_id FROM chat_reads WHERE user_id = ? AND channel = ?', userId, channel);
      return num(r?.last_read_id);
    },

    async setRead(userId, channel, lastId) {
      await run(
        `INSERT INTO chat_reads (user_id, channel, last_read_id) VALUES (?, ?, ?)
         ON CONFLICT (user_id, channel) DO UPDATE SET
           last_read_id = MAX(chat_reads.last_read_id, excluded.last_read_id)`,
        userId,
        channel,
        lastId,
      );
    },

    // -- Reports & moderation ---------------------------------------------

    async addReport(r) {
      const res = await run(
        `INSERT OR IGNORE INTO chat_reports (message_id, reporter_id, reason, note, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        r.messageId,
        r.reporterId,
        r.reason,
        r.note,
        r.createdAt,
      );
      return num((res as { meta?: { changes?: number } }).meta?.changes) > 0;
    },

    async openReporterCount(messageId) {
      const r = await first(
        'SELECT COUNT(DISTINCT reporter_id) AS c FROM chat_reports WHERE message_id = ? AND resolved_at IS NULL',
        messageId,
      );
      return num(r?.c);
    },

    async hideMessage(id, now) {
      await run('UPDATE chat_messages SET hidden_at = ? WHERE id = ? AND hidden_at IS NULL', now, id);
    },

    async unhideMessage(id) {
      await run('UPDATE chat_messages SET hidden_at = NULL WHERE id = ?', id);
    },

    async deleteMessage(id, by, now) {
      await run(
        'UPDATE chat_messages SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL',
        now,
        by,
        id,
      );
    },

    async resolveReports(messageId, resolution, by, now) {
      await run(
        `UPDATE chat_reports SET resolved_at = ?, resolution = ?, resolved_by = ?
          WHERE message_id = ? AND resolved_at IS NULL`,
        now,
        resolution,
        by,
        messageId,
      );
    },

    async reportedMessageIds(state, limit) {
      const rows =
        state === 'pending'
          ? await all(
              `SELECT message_id, MAX(created_at) AS last FROM chat_reports WHERE resolved_at IS NULL
                GROUP BY message_id ORDER BY last DESC LIMIT ?`,
              limit,
            )
          : await all(
              `SELECT message_id, MAX(resolved_at) AS last FROM chat_reports
                WHERE resolved_at IS NOT NULL
                  AND message_id NOT IN (SELECT message_id FROM chat_reports WHERE resolved_at IS NULL)
                GROUP BY message_id ORDER BY last DESC LIMIT ?`,
              limit,
            );
      return rows.map((r) => num(r.message_id));
    },

    async reportersFor(messageId, state) {
      const rows = await all(
        `SELECT u.username, r.reason, r.note, r.created_at FROM chat_reports r JOIN users u ON u.id = r.reporter_id
          WHERE r.message_id = ? AND r.resolved_at IS ${state === 'pending' ? '' : 'NOT '}NULL
          ORDER BY r.created_at`,
        messageId,
      );
      return rows.map((r) => ({
        username: String(r.username ?? ''),
        reason: String(r.reason ?? 'other'),
        note: r.note == null ? null : String(r.note),
        createdAt: num(r.created_at),
      }));
    },

    async contextBefore(channel, id, n) {
      const rows = await all(
        `SELECT ${MSG_COLS} FROM ${MSG_FROM} WHERE m.channel = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?`,
        channel,
        id,
        n,
      );
      return rows.map(rowToAdmin).reverse();
    },

    async listChannelAdmin(channel, opts) {
      const args: unknown[] = [channel];
      let before = '';
      if (opts.beforeId != null) {
        before = ' AND m.id < ?';
        args.push(opts.beforeId);
      }
      args.push(Math.max(0, Math.floor(opts.limit)));
      const rows = await all(
        `SELECT ${MSG_COLS} FROM ${MSG_FROM} WHERE m.channel = ?${before} ORDER BY m.id DESC LIMIT ?`,
        ...args,
      );
      return rows.map(rowToAdmin).reverse();
    },

    async adminThreadsFor(userId) {
      const rows = await all(
        `SELECT t.user_a, t.user_b, t.status, t.suppressed, u.username AS peer_username,
                (SELECT COUNT(*) FROM chat_messages m
                  WHERE m.channel = 'dm:' || t.user_a || ':' || t.user_b) AS cnt,
                (SELECT MAX(m.created_at) FROM chat_messages m
                  WHERE m.channel = 'dm:' || t.user_a || ':' || t.user_b) AS last_at
           FROM dm_threads t
           JOIN users u ON u.id = CASE WHEN t.user_a = ? THEN t.user_b ELSE t.user_a END
          WHERE t.user_a = ? OR t.user_b = ?
          ORDER BY t.updated_at DESC`,
        userId,
        userId,
        userId,
      );
      return rows.map((r) => ({
        peerId: num(r.user_a) === userId ? num(r.user_b) : num(r.user_a),
        peerUsername: String(r.peer_username ?? ''),
        status: r.status === 'open' ? ('open' as const) : ('request' as const),
        suppressed: num(r.suppressed) === 1,
        lastMessageAt: numOrNull(r.last_at),
        count: num(r.cnt),
      }));
    },

    // -- Groups and teams --------------------------------------------------

    async createGroup(g) {
      const res = await run(
        'INSERT INTO chat_groups (name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?)',
        g.name,
        g.ownerId,
        g.now,
        g.now,
      );
      const id = num((res as { meta?: { last_row_id?: number } }).meta?.last_row_id);
      const add = (userId: number, role: string) =>
        db
          .prepare(
            `INSERT OR IGNORE INTO chat_group_members (group_id, user_id, role, added_by, joined_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .bind(id, userId, role, g.ownerId, g.now);
      await db.batch([
        add(g.ownerId, 'owner'),
        ...g.memberIds.filter((m) => m !== g.ownerId).map((m) => add(m, 'member')),
      ]);
      return id;
    },

    async getGroup(groupId) {
      const r = await first('SELECT * FROM chat_groups WHERE id = ?', groupId);
      return r ? rowToGroup(r) : null;
    },

    async groupsFor(userId) {
      const rows = await all(
        `SELECT g.* FROM chat_groups g JOIN chat_group_members gm ON gm.group_id = g.id
          WHERE gm.user_id = ? ORDER BY g.updated_at DESC, g.id DESC`,
        userId,
      );
      return rows.map(rowToGroup);
    },

    async groupMembers(groupId) {
      const rows = await all(
        `SELECT gm.user_id, gm.role, gm.joined_at, u.username
           FROM chat_group_members gm JOIN users u ON u.id = gm.user_id
          WHERE gm.group_id = ? ORDER BY gm.joined_at, gm.rowid`,
        groupId,
      );
      return rows.map((r) => ({
        userId: num(r.user_id),
        username: String(r.username ?? ''),
        role: r.role === 'owner' ? ('owner' as const) : ('member' as const),
        joinedAt: num(r.joined_at),
      }));
    },

    async isGroupMember(groupId, userId) {
      const r = await first(
        'SELECT 1 AS x FROM chat_group_members WHERE group_id = ? AND user_id = ?',
        groupId,
        userId,
      );
      return r != null;
    },

    async addGroupMember(groupId, userId, addedBy, now) {
      await db.batch([
        db
          .prepare(
            `INSERT OR IGNORE INTO chat_group_members (group_id, user_id, role, added_by, joined_at)
             VALUES (?, ?, 'member', ?, ?)`,
          )
          .bind(groupId, userId, addedBy, now),
        db.prepare('UPDATE chat_groups SET updated_at = ? WHERE id = ?').bind(now, groupId),
      ]);
    },

    async removeGroupMember(groupId, userId) {
      await run('DELETE FROM chat_group_members WHERE group_id = ? AND user_id = ?', groupId, userId);
    },

    async setGroupOwner(groupId, userId, now) {
      await db.batch([
        db.prepare('UPDATE chat_groups SET owner_id = ?, updated_at = ? WHERE id = ?').bind(userId, now, groupId),
        db
          .prepare(
            `UPDATE chat_group_members SET role = CASE WHEN user_id = ? THEN 'owner' ELSE 'member' END
              WHERE group_id = ?`,
          )
          .bind(userId, groupId),
      ]);
    },

    async renameGroup(groupId, name, now) {
      await run('UPDATE chat_groups SET name = ?, updated_at = ? WHERE id = ?', name, now, groupId);
    },

    async deleteGroup(groupId) {
      await db.batch([
        db.prepare('DELETE FROM chat_group_members WHERE group_id = ?').bind(groupId),
        db.prepare('DELETE FROM chat_groups WHERE id = ?').bind(groupId),
      ]);
    },

    async userTeam(userId) {
      const r = await first(
        `SELECT t.id, t.name FROM users u JOIN teams t ON t.id = u.team_id
          WHERE u.id = ? AND t.status = 'approved'`,
        userId,
      );
      return r ? { id: num(r.id), name: String(r.name ?? '') } : null;
    },

    async getTeam(teamId) {
      const r = await first("SELECT id, name FROM teams WHERE id = ? AND status = 'approved'", teamId);
      return r ? { id: num(r.id), name: String(r.name ?? '') } : null;
    },

    async teamMembers(teamId) {
      const rows = await all(
        'SELECT id, username FROM users WHERE team_id = ? ORDER BY username COLLATE NOCASE, id',
        teamId,
      );
      return rows.map((r) => ({ userId: num(r.id), username: String(r.username ?? '') }));
    },

    async channelUnread(channel, viewerId, lastReadId) {
      const r = await first(
        `SELECT COUNT(*) AS c FROM chat_messages m
          WHERE m.channel = ? AND ${dmVisible} AND m.user_id != ? AND m.id > ? AND ${notBlocked}`,
        channel,
        viewerId,
        viewerId,
        lastReadId,
        viewerId,
        viewerId,
      );
      return num(r?.c);
    },

    async adminGroupsFor(userId) {
      const stats = (channelExpr: string) =>
        `(SELECT COUNT(*) FROM chat_messages m WHERE m.channel = ${channelExpr}) AS cnt,
         (SELECT MAX(m.created_at) FROM chat_messages m WHERE m.channel = ${channelExpr}) AS last_at`;
      const groups = await all(
        `SELECT g.id, g.name,
                (SELECT COUNT(*) FROM chat_group_members x WHERE x.group_id = g.id) AS members,
                ${stats("'group:' || g.id")}
           FROM chat_groups g JOIN chat_group_members gm ON gm.group_id = g.id
          WHERE gm.user_id = ? ORDER BY g.updated_at DESC, g.id DESC`,
        userId,
      );
      const team = await all(
        `SELECT t.id, t.name,
                (SELECT COUNT(*) FROM users x WHERE x.team_id = t.id) AS members,
                ${stats("'team:' || t.id")}
           FROM users u JOIN teams t ON t.id = u.team_id
          WHERE u.id = ? AND t.status = 'approved'`,
        userId,
      );
      const out = (kind: 'group' | 'team') => (r: Record<string, unknown>): AdminGroupRow => ({
        channel: `${kind}:${num(r.id)}`,
        name: String(r.name ?? ''),
        kind,
        memberCount: num(r.members),
        lastMessageAt: numOrNull(r.last_at),
        count: num(r.cnt),
      });
      return [...team.map(out('team')), ...groups.map(out('group'))];
    },

    async pruneRetention(now) {
      const roomCut = now - ROOM_RETENTION_MS;
      const longCut = now - LONG_RETENTION_MS;
      const res = await run(
        `DELETE FROM chat_messages
          WHERE ((channel LIKE 'room:%' AND created_at < ?) OR (channel NOT LIKE 'room:%' AND created_at < ?))
            AND id NOT IN (SELECT message_id FROM chat_reports WHERE resolved_at IS NULL OR resolved_at >= ?)`,
        roomCut,
        longCut,
        longCut,
      );
      await run(
        `DELETE FROM chat_reports WHERE resolved_at IS NOT NULL AND resolved_at < ?
            AND message_id NOT IN (SELECT id FROM chat_messages)`,
        longCut,
      );
      return num((res as { meta?: { changes?: number } }).meta?.changes);
    },
  };
  return store;
}
