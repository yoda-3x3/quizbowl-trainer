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
import type { DmPolicy, GroupView, HubEvent, ReportReason } from '../../workers/room/chatTypes';
import { chatApi, ChatApiError, type PeerRef } from './api';
import { ChatHubClient } from './hub';
import { chatReducer, initialChatState, type ChatState } from './state';
import { dmPeer, isGroupChannel, rejectionText } from './format';
import { notifyChallengesChanged } from '../challenge/api';

/** Where "Open full chat" / "Message" should land in the Chat tab. */
export type ChatFocus =
  | { kind: 'lobby' }
  | { kind: 'dm'; peerId: number; username: string }
  | { kind: 'newDm'; username: string }
  | { kind: 'group'; channel: string; name: string }
  | { kind: 'messages' };

export interface DmSendResult {
  error: string | null;
  peerId?: number;
}

export interface GroupCreateResult {
  error: string | null;
  group?: GroupView;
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
  loadGroups(): Promise<void>;
  /** Group / team detail + messages. A 404 drops the chat from the list. */
  loadGroup(channel: string, older?: boolean): Promise<void>;

  /** Resolve to null on success, or the text to show under the composer. */
  sendLobby(body: string): Promise<string | null>;
  sendDm(to: { peerId: number } | { username: string }, body: string): Promise<DmSendResult>;
  sendGroup(channel: string, body: string): Promise<string | null>;
  createGroup(name: string, memberIds: number[]): Promise<GroupCreateResult>;
  /** Owner actions and leave: resolve to null on success, else the error text. */
  renameGroup(channel: string, name: string): Promise<string | null>;
  addGroupMember(channel: string, userId: number): Promise<string | null>;
  removeGroupMember(channel: string, userId: number): Promise<string | null>;
  leaveGroup(channel: string): Promise<string | null>;
  setActiveGroup(channel: string | null): void;
  markGroupRead(channel: string): void;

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

  const loadGroups = useCallback(
    () => guard(chatApi.groups(), (b) => dispatch({ type: 'groups', groups: b.groups })),
    [guard],
  );
  const loadGroup = useCallback((channel: string, older = false) => {
    const first = stateRef.current.groupMsgs[channel]?.[0]?.id;
    const beforeId = older ? first : undefined;
    if (older && !beforeId) return Promise.resolve();
    const asked = userRef.current;
    return chatApi.group(channel, beforeId).then(
      (b) => {
        if (userRef.current !== asked || asked === null) return;
        dispatch({ type: 'group', channel, group: b.group, members: b.members, messages: b.messages, older });
      },
      (err: unknown) => {
        if (userRef.current !== asked || asked === null) return;
        // Not (or no longer) a member: drop it so the view can say so.
        if (err instanceof ChatApiError && (err.status === 404 || err.status === 403)) {
          dispatch({ type: 'groupGone', channel });
        }
      },
    );
  }, []);

  const markGroupRead = useCallback((channel: string) => {
    const s = stateRef.current;
    const list = s.groupMsgs[channel];
    const lastId = list?.[list.length - 1]?.id ?? s.groups?.find((g) => g.channel === channel)?.lastMessage?.id;
    dispatch({ type: 'groupRead', channel });
    if (lastId) void chatApi.markGroupRead(channel, lastId).catch(() => {});
  }, []);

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
      if (event.t === 'message' && isGroupChannel(event.message.channel)) {
        const ch = event.message.channel;
        const known = s.groups?.some((g) => g.channel === ch) ?? false;
        if (!known) {
          void loadGroups();
          void refreshMe();
        }
        dispatch({ type: 'hub', event, now: Date.now() });
        const meId = s.me?.userId ?? userRef.current;
        if (s.activeGroup === ch && event.message.userId !== meId) {
          setTimeout(() => markGroupRead(ch), 0);
        }
        return;
      }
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
      } else if (event.t === 'groups') {
        void loadGroups();
        void refreshMe();
        if (s.activeGroup !== null) void loadGroup(s.activeGroup);
      } else if (event.t === 'challenges') {
        notifyChallengesChanged();
      } else if (event.t === 'muted' && (event.until === null || event.until <= Date.now())) {
        void refreshMe();
      }
    },
    [loadFriends, loadGroup, loadGroups, loadRequests, loadThreads, markGroupRead, markRead, refreshMe],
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
    void loadGroups();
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
        void loadGroups();
        if (s.activeGroup !== null) void loadGroup(s.activeGroup);
      },
      onClose: () => setConnected(false),
    });
    hub.connect();
    return () => hub.close();
    // The loaders are stable; only the account matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  // Accepting the Terms (gate or composer) changes what ChatMe.canPost says.
  const tosVersion = user?.tosVersion ?? null;
  const lastTos = useRef(tosVersion);
  useEffect(() => {
    if (lastTos.current === tosVersion) return;
    lastTos.current = tosVersion;
    if (userRef.current !== null) void refreshMe();
  }, [tosVersion, refreshMe]);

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

  const sendGroup = useCallback(async (channel: string, body: string) => {
    const r = await chatApi.sendGroup(channel, body);
    if (r.ok) {
      dispatch({ type: 'sent', message: r.message });
      return null;
    }
    return r.rejection ? rejectionText(r.rejection, Date.now()) : r.error;
  }, []);

  const createGroup = useCallback(
    async (name: string, memberIds: number[]): Promise<GroupCreateResult> => {
      try {
        const r = await chatApi.createGroup(name.trim(), memberIds);
        void loadGroups();
        return { error: null, group: r.group };
      } catch (err) {
        return { error: errText(err) };
      }
    },
    [loadGroups],
  );

  /** Runs a group mutation, then refetches that group and the list. */
  const groupAction = useCallback(
    async (channel: string, p: () => Promise<unknown>, gone = false): Promise<string | null> => {
      try {
        await p();
      } catch (err) {
        return errText(err);
      }
      if (gone) dispatch({ type: 'groupGone', channel });
      else void loadGroup(channel);
      void loadGroups();
      void refreshMe();
      return null;
    },
    [loadGroup, loadGroups, refreshMe],
  );
  const renameGroup = useCallback(
    (channel: string, name: string) => groupAction(channel, () => chatApi.renameGroup(channel, name.trim())),
    [groupAction],
  );
  const addGroupMember = useCallback(
    (channel: string, userId: number) => groupAction(channel, () => chatApi.addGroupMember(channel, userId)),
    [groupAction],
  );
  const removeGroupMember = useCallback(
    (channel: string, userId: number) =>
      groupAction(channel, () => chatApi.removeGroupMember(channel, userId)),
    [groupAction],
  );
  const leaveGroup = useCallback(
    (channel: string) => groupAction(channel, () => chatApi.leaveGroup(channel), true),
    [groupAction],
  );
  const setActiveGroup = useCallback((channel: string | null) => {
    dispatch({ type: 'groupActive', channel });
  }, []);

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
      loadGroups,
      loadGroup,
      sendLobby,
      sendDm,
      sendGroup,
      createGroup,
      renameGroup,
      addGroupMember,
      removeGroupMember,
      leaveGroup,
      setActiveGroup,
      markGroupRead,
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
      loadGroups,
      loadGroup,
      sendGroup,
      createGroup,
      renameGroup,
      addGroupMember,
      removeGroupMember,
      leaveGroup,
      setActiveGroup,
      markGroupRead,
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
