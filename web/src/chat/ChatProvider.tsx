/**
 * Chat context for a signed-in user: one ChatHub socket, ChatMe, unread
 * counts, the lobby / DM / friends / requests / blocks data, and the
 * actions every chat surface shares (send, block, report, befriend).
 *
 * Mounted once in App. Signed out it holds nothing and opens no socket, and
 * every consumer renders its signed-out state. SSR-safe: nothing touches
 * window or storage outside effects.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { AuthUser } from '../auth';
import type { DmPolicy, HubEvent, ReportReason } from '../../workers/room/chatTypes';
import { chatApi, ChatApiError, type PeerRef } from './api';
import { ChatHubClient } from './hub';
import { chatReducer, initialChatState, type ChatState } from './state';
import { dmPeer, rejectionText } from './format';

/** Where "Open full chat" / "Message" should land in the Chat tab. */
export type ChatFocus =
  | { kind: 'lobby' }
  | { kind: 'dm'; peerId: number; username: string }
  | { kind: 'newDm'; username: string }
  | { kind: 'messages' };

export interface DmSendResult {
  error: string | null;
  peerId?: number;
}

export interface ChatContextValue {
  signedIn: boolean;
  meId: number | null;
  state: ChatState;
  blockedIds: ReadonlySet<number>;
  connected: boolean;

  loadLobby(older?: boolean): Promise<void>;
  loadThreads(): Promise<void>;
  loadThread(peerId: number, older?: boolean): Promise<void>;
  loadFriends(): Promise<void>;
  loadRequests(): Promise<void>;
  loadBlocks(): Promise<void>;
  refreshMe(): Promise<void>;

  /** Resolve to null on success, or the text to show under the composer. */
  sendLobby(body: string): Promise<string | null>;
  sendDm(to: { peerId: number } | { username: string }, body: string): Promise<DmSendResult>;

  markLobbySeen(): void;
  setActivePeer(peerId: number | null): void;
  markRead(peerId: number): void;

  block(peer: PeerRef): Promise<void>;
  unblock(userId: number): Promise<void>;
  report(messageId: number, reason: ReportReason, note: string): Promise<void>;
  addFriend(username: string): Promise<string>;
  acceptFriend(peerId: number): Promise<void>;
  declineFriend(peerId: number): Promise<void>;
  removeFriend(peerId: number): Promise<void>;
  acceptRequest(peerId: number): Promise<void>;
  declineRequest(peerId: number): Promise<void>;
  setDmPolicy(p: DmPolicy): Promise<void>;

  /** Switch to the Chat tab, optionally landing on a conversation. */
  openChat(focus?: ChatFocus): void;
  focus: ChatFocus | null;
  clearFocus(): void;
  toast(text: string): void;
}

const ChatContext = createContext<ChatContextValue | null>(null);

/** The chat context, or null outside a provider (tests, admin shell). */
export function useChat(): ChatContextValue | null {
  return useContext(ChatContext);
}

const seenKey = (userId: number) => `qb.chat.lobbySeen.${userId}`;

function readSeen(userId: number): number | null {
  try {
    const raw = localStorage.getItem(seenKey(userId));
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function writeSeen(userId: number, id: number): void {
  try {
    localStorage.setItem(seenKey(userId), String(id));
  } catch {
    /* private mode: unread falls back to this session only */
  }
}

const errText = (err: unknown) =>
  err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.';

export function ChatProvider({
  user,
  onOpenChat,
  children,
}: {
  user: AuthUser | null;
  onOpenChat(): void;
  children: ReactNode;
}) {
  const [state, dispatch] = useReducer(chatReducer, initialChatState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [connected, setConnected] = useState(false);
  const [focus, setFocus] = useState<ChatFocus | null>(null);
  const [toastText, setToastText] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const userId = user?.id ?? null;
  const userRef = useRef(userId);
  userRef.current = userId;
  const hadStoredSeen = useRef(false);
  const onOpenChatRef = useRef(onOpenChat);
  onOpenChatRef.current = onOpenChat;

  // Every loader drops its answer if the user changed while it was in flight.
  const guard = useCallback(<T,>(p: Promise<T>, apply: (v: T) => void) => {
    const asked = userRef.current;
    return p.then(
      (v) => {
        if (userRef.current === asked && asked !== null) apply(v);
      },
      () => {
        /* transient; the next event or reconnect refetches */
      },
    );
  }, []);

  const refreshMe = useCallback(
    () => guard(chatApi.me(), (me) => dispatch({ type: 'me', me })),
    [guard],
  );
  const loadThreads = useCallback(
    () => guard(chatApi.threads(), (b) => dispatch({ type: 'threads', threads: b.threads })),
    [guard],
  );
  const loadFriends = useCallback(
    () => guard(chatApi.friends(), (body) => dispatch({ type: 'friends', body })),
    [guard],
  );
  const loadRequests = useCallback(
    () => guard(chatApi.requests(), (body) => dispatch({ type: 'requests', body })),
    [guard],
  );
  const loadBlocks = useCallback(
    () => guard(chatApi.blocks(), (b) => dispatch({ type: 'blocks', blocks: b.blocks })),
    [guard],
  );
  const loadLobby = useCallback(
    (older = false) => {
      const first = stateRef.current.lobby?.[0]?.id;
      const beforeId = older ? first : undefined;
      if (older && !beforeId) return Promise.resolve();
      return guard(chatApi.lobby(beforeId), (b) => {
        dispatch({ type: 'lobby', messages: b.messages, older });
        // First visit ever: count only what arrives from now on.
        if (!older && !hadStoredSeen.current) {
          const newest = b.messages[b.messages.length - 1]?.id ?? 0;
          hadStoredSeen.current = true;
          if (userRef.current !== null) writeSeen(userRef.current, newest);
          dispatch({ type: 'lobbySeen', id: newest });
        }
      });
    },
    [guard],
  );
  const loadThread = useCallback(
    (peerId: number, older = false) => {
      const first = stateRef.current.dms[peerId]?.[0]?.id;
      const beforeId = older ? first : undefined;
      if (older && !beforeId) return Promise.resolve();
      return guard(chatApi.thread(peerId, beforeId), (b) =>
        dispatch({ type: 'thread', peerId, thread: b.thread, messages: b.messages, older }),
      );
    },
    [guard],
  );

  const markRead = useCallback((peerId: number) => {
    const s = stateRef.current;
    const lastId = s.dms[peerId]?.[s.dms[peerId]!.length - 1]?.id ?? s.threads?.find((t) => t.peerId === peerId)?.lastMessage?.id;
    dispatch({ type: 'read', peerId });
    if (lastId) void chatApi.markRead(peerId, lastId).catch(() => {});
  }, []);

  // --- hub -----------------------------------------------------------------
  const onHubEvent = useCallback(
    (event: HubEvent) => {
      const s = stateRef.current;
      if (event.t === 'message') {
        const meId = s.me?.userId ?? userRef.current;
        const peer = meId !== null ? dmPeer(event.message.channel, meId) : null;
        if (peer !== null) {
          const known = s.threads?.some((t) => t.peerId === peer) ?? false;
          if (!known) {
            void loadThreads();
            void refreshMe();
          }
        }
        dispatch({ type: 'hub', event, now: Date.now() });
        if (peer !== null && s.activePeer === peer && event.message.userId === peer) {
          // On screen: read on sight.
          setTimeout(() => markRead(peer), 0);
        }
        return;
      }
      dispatch({ type: 'hub', event, now: Date.now() });
      if (event.t === 'requests') {
        void loadRequests();
        void refreshMe();
      } else if (event.t === 'friends') {
        void loadFriends();
        void loadThreads();
      } else if (event.t === 'muted' && (event.until === null || event.until <= Date.now())) {
        void refreshMe();
      }
    },
    [loadFriends, loadRequests, loadThreads, markRead, refreshMe],
  );

  useEffect(() => {
    dispatch({ type: 'reset' });
    setConnected(false);
    if (userId === null) return;

    const stored = readSeen(userId);
    hadStoredSeen.current = stored !== null;
    if (stored !== null) dispatch({ type: 'lobbySeen', id: stored });

    void refreshMe();
    void loadBlocks();
    void loadThreads();
    void loadRequests();
    void loadLobby();

    const hub = new ChatHubClient({
      onEvent: (e) => onHubEvent(e),
      onOpen: (reconnected) => {
        setConnected(true);
        if (!reconnected) return;
        // Catch up on whatever happened while the socket was down.
        const s = stateRef.current;
        void refreshMe();
        void loadThreads();
        void loadRequests();
        if (s.lobby) void loadLobby();
        if (s.friends) void loadFriends();
        if (s.activePeer !== null) void loadThread(s.activePeer);
      },
      onClose: () => setConnected(false),
    });
    hub.connect();
    return () => hub.close();
    // The loaders are stable; only the account matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  // --- actions -------------------------------------------------------------
  const toast = useCallback((text: string) => {
    setToastText(text);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastText(null), 3200);
  }, []);

  const sendLobby = useCallback(async (body: string) => {
    const r = await chatApi.postLobby(body);
    if (r.ok) {
      dispatch({ type: 'sent', message: r.message });
      return null;
    }
    return r.rejection ? rejectionText(r.rejection, Date.now()) : r.error;
  }, []);

  const sendDm = useCallback(
    async (to: { peerId: number } | { username: string }, body: string): Promise<DmSendResult> => {
      const r = await chatApi.sendDm(
        'peerId' in to ? { toUserId: to.peerId } : { to: to.username },
        body,
      );
      if (r.ok) {
        dispatch({ type: 'sent', message: r.message, thread: r.thread });
        return { error: null, peerId: r.thread.peerId };
      }
      return { error: r.rejection ? rejectionText(r.rejection, Date.now()) : r.error };
    },
    [],
  );

  const markLobbySeen = useCallback(() => {
    const s = stateRef.current;
    const newest = s.lobby?.[s.lobby.length - 1]?.id ?? 0;
    if (newest <= s.lobbySeen) return;
    dispatch({ type: 'lobbySeen', id: newest });
    if (userRef.current !== null) writeSeen(userRef.current, newest);
  }, []);

  const setActivePeer = useCallback((peerId: number | null) => {
    dispatch({ type: 'active', peerId });
  }, []);

  const block = useCallback(
    async (peer: PeerRef) => {
      try {
        await chatApi.block(peer.userId);
        dispatch({ type: 'blocked', peer });
        toast(`Blocked ${peer.username}.`);
        void refreshMe();
      } catch (err) {
        toast(errText(err));
      }
    },
    [refreshMe, toast],
  );

  const unblock = useCallback(
    async (userId: number) => {
      try {
        await chatApi.unblock(userId);
        dispatch({ type: 'unblocked', userId });
      } catch (err) {
        toast(errText(err));
      }
    },
    [toast],
  );

  const report = useCallback(
    async (messageId: number, reason: ReportReason, note: string) => {
      try {
        await chatApi.report(messageId, reason, note.trim() || undefined);
        toast('Reported. Thanks.');
      } catch (err) {
        toast(errText(err));
      }
    },
    [toast],
  );

  const addFriend = useCallback(
    async (username: string) => {
      try {
        const r = await chatApi.addFriend(username.trim());
        void loadFriends();
        if (r.status === 'accepted') {
          void loadThreads();
          return `You and ${username.trim()} are friends now.`;
        }
        return 'Request sent';
      } catch (err) {
        if (err instanceof ChatApiError && err.status === 404) return 'No such user';
        return errText(err);
      }
    },
    [loadFriends, loadThreads],
  );

  const after = useCallback(
    (p: Promise<unknown>, then: () => void) =>
      p.then(then, (err: unknown) => {
        toast(errText(err));
      }),
    [toast],
  );

  const acceptFriend = useCallback(
    (peerId: number) =>
      after(chatApi.acceptFriend(peerId), () => {
        void loadRequests();
        void loadFriends();
        void loadThreads();
        void refreshMe();
      }),
    [after, loadFriends, loadRequests, loadThreads, refreshMe],
  );
  const declineFriend = useCallback(
    (peerId: number) =>
      after(chatApi.declineFriend(peerId), () => {
        void loadRequests();
        void refreshMe();
      }),
    [after, loadRequests, refreshMe],
  );
  const removeFriend = useCallback(
    (peerId: number) => after(chatApi.removeFriend(peerId), () => void loadFriends()),
    [after, loadFriends],
  );
  const acceptRequest = useCallback(
    (peerId: number) =>
      after(chatApi.acceptMessageRequest(peerId), () => {
        void loadRequests();
        void loadThreads();
        void refreshMe();
      }),
    [after, loadRequests, loadThreads, refreshMe],
  );
  const declineRequest = useCallback(
    (peerId: number) =>
      after(chatApi.declineMessageRequest(peerId), () => {
        void loadRequests();
        void refreshMe();
      }),
    [after, loadRequests, refreshMe],
  );
  const setDmPolicy = useCallback(
    (p: DmPolicy) =>
      after(chatApi.setDmPolicy(p), () => {
        dispatch({ type: 'dmPolicy', dmPolicy: p });
      }),
    [after],
  );

  const openChat = useCallback((f?: ChatFocus) => {
    setFocus(f ?? null);
    onOpenChatRef.current();
  }, []);
  const clearFocus = useCallback(() => setFocus(null), []);

  const blockedIds = useMemo(
    () => new Set((state.blocks ?? []).map((b) => b.userId)),
    [state.blocks],
  );

  const value = useMemo<ChatContextValue>(
    () => ({
      signedIn: userId !== null,
      meId: userId,
      state,
      blockedIds,
      connected,
      loadLobby,
      loadThreads,
      loadThread,
      loadFriends,
      loadRequests,
      loadBlocks,
      refreshMe,
      sendLobby,
      sendDm,
      markLobbySeen,
      setActivePeer,
      markRead,
      block,
      unblock,
      report,
      addFriend,
      acceptFriend,
      declineFriend,
      removeFriend,
      acceptRequest,
      declineRequest,
      setDmPolicy,
      openChat,
      focus,
      clearFocus,
      toast,
    }),
    [
      userId,
      state,
      blockedIds,
      connected,
      loadLobby,
      loadThreads,
      loadThread,
      loadFriends,
      loadRequests,
      loadBlocks,
      refreshMe,
      sendLobby,
      sendDm,
      markLobbySeen,
      setActivePeer,
      markRead,
      block,
      unblock,
      report,
      addFriend,
      acceptFriend,
      declineFriend,
      removeFriend,
      acceptRequest,
      declineRequest,
      setDmPolicy,
      openChat,
      focus,
      clearFocus,
      toast,
    ],
  );

  return (
    <ChatContext.Provider value={value}>
      {children}
      <div className="chat-toast-slot" role="status" aria-live="polite">
        {toastText ? <div className="chat-toast">{toastText}</div> : null}
      </div>
    </ChatContext.Provider>
  );
}
