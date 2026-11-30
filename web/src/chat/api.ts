/**
 * REST client for /api/chat/* (see the chat contract). Same-origin, cookie
 * session, JSON both ways, like src/auth.ts.
 *
 * Sends never throw on a policy refusal: they resolve to
 * `{ ok: false, rejection }` so the composer can show the reason inline.
 * Anything else that is not 2xx throws a ChatApiError carrying the server's
 * `error` string.
 */

import type {
  ChatMe,
  ChatMessageView,
  ChatRejection,
  DmPolicy,
  DmThreadView,
  FriendView,
  ReportReason,
} from '../../workers/room/chatTypes';

export class ChatApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface PeerRef {
  userId: number;
  username: string;
}

export interface RequestsBody {
  friendRequests: Array<PeerRef & { createdAt: number }>;
  messageRequests: Array<PeerRef & { preview: string; createdAt: number }>;
}

export interface FriendsBody {
  friends: FriendView[];
  outgoing: PeerRef[];
}

/** A send's outcome: the stored message, a policy refusal, or a plain error. */
export type SendResult<T> =
  | ({ ok: true } & T)
  | { ok: false; rejection: ChatRejection | null; error: string };

async function errorText(res: Response): Promise<{ text: string; body: unknown }> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (body && typeof body.error === 'string' && body.error) return { text: body.error, body };
    return { text: `Request failed (${res.status})`, body };
  } catch {
    return { text: `Request failed (${res.status})`, body: null };
  }
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { credentials: 'same-origin' });
  if (!res.ok) {
    const { text } = await errorText(res);
    throw new ChatApiError(text, res.status);
  }
  return (await res.json()) as T;
}

async function postJson<T>(path: string, body: unknown = {}): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const { text } = await errorText(res);
    throw new ChatApiError(text, res.status);
  }
  return (await res.json()) as T;
}

function isRejection(body: unknown): body is ChatRejection {
  return (
    typeof body === 'object' &&
    body !== null &&
    typeof (body as { reason?: unknown }).reason === 'string'
  );
}

async function postSend<T>(path: string, body: unknown): Promise<SendResult<T>> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, rejection: null, error: 'Network error. Try again.' };
  }
  if (res.ok) return { ok: true, ...((await res.json()) as T) };
  const { text, body: errBody } = await errorText(res);
  return { ok: false, rejection: isRejection(errBody) ? errBody : null, error: text };
}

const enc = encodeURIComponent;
const before = (id?: number) => (id ? `?before=${id}` : '');

export const chatApi = {
  me: () => getJson<ChatMe>('/api/chat/me'),

  lobby: (beforeId?: number) =>
    getJson<{ messages: ChatMessageView[] }>(`/api/chat/lobby${before(beforeId)}`),
  postLobby: (body: string) => postSend<{ message: ChatMessageView }>('/api/chat/lobby', { body }),

  threads: () => getJson<{ threads: DmThreadView[] }>('/api/chat/dms'),
  thread: (peerId: number, beforeId?: number) =>
    getJson<{ thread: DmThreadView; messages: ChatMessageView[] }>(
      `/api/chat/dms/${enc(String(peerId))}${before(beforeId)}`,
    ),
  sendDm: (to: { toUserId: number } | { to: string }, body: string) =>
    postSend<{ thread: DmThreadView; message: ChatMessageView }>('/api/chat/dms', { ...to, body }),
  markRead: (peerId: number, lastId: number) =>
    postJson<{ ok: true }>(`/api/chat/dms/${enc(String(peerId))}/read`, { lastId }),

  requests: () => getJson<RequestsBody>('/api/chat/requests'),
  acceptMessageRequest: (peerId: number) =>
    postJson<unknown>(`/api/chat/requests/${enc(String(peerId))}/accept`),
  declineMessageRequest: (peerId: number) =>
    postJson<unknown>(`/api/chat/requests/${enc(String(peerId))}/decline`),

  friends: () => getJson<FriendsBody>('/api/chat/friends'),
  addFriend: (username: string) =>
    postJson<{ status: 'sent' | 'accepted' }>('/api/chat/friends', { username }),
  acceptFriend: (peerId: number) => postJson<unknown>(`/api/chat/friends/${enc(String(peerId))}/accept`),
  declineFriend: (peerId: number) => postJson<unknown>(`/api/chat/friends/${enc(String(peerId))}/decline`),
  removeFriend: (peerId: number) => postJson<unknown>(`/api/chat/friends/${enc(String(peerId))}/remove`),

  blocks: () => getJson<{ blocks: PeerRef[] }>('/api/chat/blocks'),
  block: (userId: number) => postJson<unknown>('/api/chat/blocks', { userId }),
  unblock: (peerId: number) => postJson<unknown>(`/api/chat/blocks/${enc(String(peerId))}/remove`),

  setDmPolicy: (dmPolicy: DmPolicy) => postJson<unknown>('/api/chat/settings', { dmPolicy }),

  report: (messageId: number, reason: ReportReason, note?: string) =>
    postJson<{ ok: true }>(`/api/chat/messages/${enc(String(messageId))}/report`, {
      reason,
      ...(note ? { note } : {}),
    }),
};
