/**
 * Shared chat types. OWNED FILE (orchestrator contract).
 *
 * Imported by the Worker (chatStore, chatApi, chatHub, room.ts, botLobby)
 * and by the browser client, so it must stay free of Worker-only imports.
 * Full REST / websocket contract: see web/NOTES.md "Chat" and the field docs
 * below. Never add a `role` field to any view sent to a non-admin: bots
 * (users.role = 'bot') must be indistinguishable from people.
 */

/** 'lobby' | `room:${CODE}` | `dm:${minUserId}:${maxUserId}` */
export type ChatChannel = string;

export function dmChannel(a: number, b: number): ChatChannel {
  return a < b ? `dm:${a}:${b}` : `dm:${b}:${a}`;
}
export function groupChannel(groupId: number): ChatChannel {
  return `group:${groupId}`;
}
/** The built-in chat for an approved team (users.team_id). */
export function teamChannel(teamId: number): ChatChannel {
  return `team:${teamId}`;
}
/** Side-only chat inside a bracket/team match room. */
export function roomSideChannel(code: string, side: 'a' | 'b'): ChatChannel {
  return `room:${code}:${side}`;
}
export function roomChannel(code: string): ChatChannel {
  return `room:${code}`;
}

/** A message as any non-admin client sees it. */
export interface ChatMessageView {
  id: number;
  channel: ChatChannel;
  userId: number;
  /** Account username resolved server-side. Never client-supplied. */
  username: string;
  body: string;
  createdAt: number;
}

/** Admin-only view: adds moderation state. May include role. */
export interface AdminChatMessageView extends ChatMessageView {
  role: string;
  deletedAt: number | null;
  hiddenAt: number | null;
  /** Visible to the sender only (silent block). */
  shadow: boolean;
}

export type ChatRejectReason =
  | 'empty'
  | 'too_long'
  | 'blocked_language'
  | 'muted'
  | 'too_new'
  | 'rate_limited'
  | 'duplicate'
  | 'locked'
  | 'signed_out'
  /** Has not accepted the current Terms of Service (users.tos_version). */
  | 'terms';

/** Body of every 4xx a chat send returns, and of the room `chatRejected`. */
export interface ChatRejection {
  error: string;
  reason: ChatRejectReason;
  /** For muted / too_new. */
  until?: number;
  /** For rate_limited / duplicate. */
  retryAfterMs?: number;
}

export type GateResult = { ok: true } | { ok: false; reason: ChatRejectReason; until?: number };

export type DmPolicy = 'everyone' | 'nobody';

export interface DmThreadView {
  peerId: number;
  peerUsername: string;
  /** 'open' = conversation; 'request' = I sent a request not yet accepted. */
  status: 'open' | 'request';
  lastMessage: ChatMessageView | null;
  unread: number;
}

export interface FriendView {
  userId: number;
  username: string;
  online: boolean;
}

export interface ChatMe {
  userId: number;
  username: string;
  dmPolicy: DmPolicy;
  mutedUntil: number | null;
  canPost: { lobby: GateResult; room: GateResult; dm: GateResult };
  unread: { dms: number; requests: number; groups: number };
  /** Approved team the user belongs to (its team chat), if any. */
  team: TeamRef | null;
}

export interface TeamRef {
  id: number;
  name: string;
}

/** A user-made group chat or the built-in team chat, as a member sees it. */
export interface GroupView {
  /** `group:<id>` or `team:<id>`. */
  channel: ChatChannel;
  kind: 'group' | 'team';
  /** Group id or team id. */
  id: number;
  name: string;
  /** Only for kind 'group'; team chats have no owner. */
  ownerId: number | null;
  memberCount: number;
  lastMessage: ChatMessageView | null;
  unread: number;
}

export interface GroupMemberView {
  userId: number;
  username: string;
  role: 'owner' | 'member';
}

export const GROUP_MAX_MEMBERS = 12;

export type ReportReason = 'harassment' | 'spam' | 'inappropriate' | 'other';

/** ChatHub websocket, server -> client. Client -> server is only {t:'ping'}. */
export type HubEvent =
  | { t: 'message'; message: ChatMessageView }
  | { t: 'deleted'; channel: ChatChannel; messageId: number }
  | { t: 'requests' }
  | { t: 'friends' }
  /** Group/team membership or name changed: refetch the group list. */
  | { t: 'groups' }
  /** A friend challenge was sent to you or answered: refetch /api/challenges. */
  | { t: 'challenges' }
  | { t: 'presence'; userId: number; online: boolean }
  | { t: 'muted'; until: number | null }
  | { t: 'pong' };

/** What the Worker tells the ChatHub DO to fan out. */
export interface HubPublish {
  /** 'lobby' = every connected socket; otherwise these user ids only. */
  targets: 'lobby' | number[];
  /** Never delivered to these user ids (blocks, either direction). */
  exclude?: number[];
  event: HubEvent;
}

/** Bridge from Worker code to the ChatHub DO (index.ts builds the real one). */
export interface HubPublisher {
  publish(p: HubPublish): Promise<void>;
  /** Which of these user ids currently have a hub socket open. */
  online(ids: number[]): Promise<number[]>;
}

/** Sender as the policy sees it (mirrors chatPolicy.ChatActor + username). */
export interface ChatActorRow {
  id: number;
  username: string;
  role: string;
  createdAt: number;
  chatMutedUntil: number | null;
  /** users.tos_version; posting requires it to equal TOS_VERSION (terms.ts). */
  tosVersion: string | null;
}

/**
 * Storage used OUTSIDE chatApi (by room.ts and botLobby.ts). chatStore.ts
 * exports `d1ChatStore(db): ChatStore` implementing at least this; chatApi
 * may use a wider interface of its own.
 */
export interface ChatStore {
  getActor(userId: number): Promise<ChatActorRow | null>;
  /** The user's own messages across ALL channels with created_at >= since. */
  recentByUser(userId: number, since: number): Promise<Array<{ createdAt: number; body: string }>>;
  insertMessage(m: {
    channel: ChatChannel;
    userId: number;
    body: string;
    createdAt: number;
    shadow?: boolean;
  }): Promise<ChatMessageView>;
  /**
   * Oldest -> newest, excluding deleted/hidden, shadow messages not sent by
   * the viewer, and messages from users the viewer blocked or who blocked
   * the viewer. viewerId null = guest (no block filtering, no shadow).
   */
  listChannel(
    channel: ChatChannel,
    viewerId: number | null,
    opts: { beforeId?: number; limit: number; since?: number },
  ): Promise<ChatMessageView[]>;
  /** User ids in a block relation with this user, either direction. */
  blockedPeers(userId: number): Promise<number[]>;
  /** A uniformly random role='bot' account, or null if none. */
  randomBot(random: () => number): Promise<{ id: number; username: string } | null>;
}
