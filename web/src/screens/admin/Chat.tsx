/**
 * Admin Chat tab.
 *
 * Three sub-views, picked from a small filter row like the Protests tab:
 *  - Reports: pending (default) or resolved reports, each with the reported
 *    message, up to three messages of context and who reported it. Pending
 *    reports can be dismissed (which also restores an auto-hidden message),
 *    deleted, or the sender muted.
 *  - Mutes: every currently muted user, with Unmute.
 *  - DMs: find a user, list their DM threads and their group / team chats,
 *    read any of them (read-only) and delete individual messages or mute
 *    that user.
 *
 * Message bodies are rendered as plain React text, never as HTML. Admins may
 * see roles, so bot and admin senders carry a small badge here (and only here).
 */

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button, Field, Sheet, TextInput } from '../../ui';
import {
  deleteChatMessage,
  isPermanentMute,
  listChannelMessages,
  listDmThreadMessages,
  listUserDmThreads,
  listUserGroupChats,
  muteChatUser,
  resolveChatReport,
  searchChatUsers,
  unmuteChatUser,
  useAdminChatMutes,
  useAdminChatReports,
  type AdminChatMessage,
  type AdminChatMute,
  type AdminChatReport,
  type AdminChatUser,
  type AdminDmThread,
  type AdminGroupChat,
  type ChatMuteDuration,
  type ChatReportState,
} from '../../admin';

export type ChatView = 'reports' | 'mutes' | 'dms';

const VIEWS: Array<{ id: ChatView; label: string }> = [
  { id: 'reports', label: 'Reports' },
  { id: 'mutes', label: 'Mutes' },
  { id: 'dms', label: 'DMs' },
];

const REPORT_STATES: Array<{ id: ChatReportState; label: string }> = [
  { id: 'pending', label: 'Pending' },
  { id: 'resolved', label: 'Resolved' },
];

export const MUTE_OPTIONS: Array<{ id: ChatMuteDuration; label: string }> = [
  { id: '1h', label: '1 hour' },
  { id: '24h', label: '24 hours' },
  { id: '7d', label: '7 days' },
  { id: 'perm', label: 'Permanent' },
];

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function fmtTime(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '';
  return new Date(ms).toLocaleString();
}

function confirmed(text: string): boolean {
  return typeof window === 'undefined' || window.confirm(text);
}

function muteLabel(d: ChatMuteDuration): string {
  return MUTE_OPTIONS.find((o) => o.id === d)?.label ?? d;
}

/**
 * Human label for a channel id. DM channels only carry user ids, so names
 * come from `names` (built from whatever messages are on screen) with a
 * `user #id` fallback.
 */
export function channelLabel(
  channel: string,
  names: Map<number, string> = new Map(),
): string {
  if (channel === 'lobby') return 'Lobby';
  const side = /^room:([^:]+):([ab])$/.exec(channel);
  if (side) return `Room ${side[1]} (side ${side[2]!.toUpperCase()} team chat)`;
  if (channel.startsWith('room:')) return `Room ${channel.slice(5)}`;
  const group = /^(group|team):(\d+)$/.exec(channel);
  if (group) return `${group[1] === 'team' ? 'Team chat' : 'Group chat'} #${group[2]}`;
  const dm = /^dm:(\d+):(\d+)$/.exec(channel);
  if (dm) {
    const a = Number(dm[1]);
    const b = Number(dm[2]);
    const name = (id: number) => names.get(id) ?? `user #${id}`;
    return `DM between ${name(a)} and ${name(b)}`;
  }
  return channel;
}

export function muteUntilLabel(until: number): string {
  return isPermanentMute(until) ? 'Permanent' : fmtTime(until);
}

function filterButtonStyle(selected: boolean) {
  return {
    padding: '4px 10px',
    borderRadius: 4,
    border: '1px solid var(--line)',
    background: selected
      ? 'var(--accent, var(--surface-2, var(--panel-2)))'
      : 'var(--surface-2, var(--panel-2))',
    color: 'var(--ink)',
    fontWeight: selected ? 600 : 400,
    cursor: 'pointer',
  } as const;
}

const ROW_BOX = {
  padding: '10px 12px',
  border: '1px solid var(--line)',
  borderRadius: 6,
  background: 'var(--surface-2, var(--panel-2))',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
} as const;

const LIST = {
  listStyle: 'none',
  padding: 0,
  margin: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
} as const;

const TAG = {
  marginLeft: 6,
  padding: '1px 6px',
  borderRadius: 999,
  border: '1px solid var(--line)',
} as const;

function FilterRow<T extends string>({
  label,
  items,
  value,
  onChange,
}: {
  label: string;
  items: Array<{ id: T; label: string }>;
  value: T;
  onChange(v: T): void;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}
    >
      {items.map((f) => (
        <button
          key={f.id}
          type="button"
          role="tab"
          aria-selected={value === f.id}
          onClick={() => onChange(f.id)}
          style={filterButtonStyle(value === f.id)}
        >
          {f.label}
        </button>
      ))}
    </div>
  );
}

/** "Mute ▾" picker: choosing a duration fires onMute, then resets. */
export function MuteSelect({
  label,
  disabled,
  onMute,
}: {
  label: string;
  disabled: boolean;
  onMute(d: ChatMuteDuration): void;
}) {
  return (
    <select
      className="field__input"
      aria-label={label}
      value=""
      disabled={disabled}
      onChange={(e) => {
        const v = e.target.value as ChatMuteDuration | '';
        if (v) onMute(v);
      }}
      style={{ padding: '2px 4px', width: 'auto' }}
    >
      <option value="">{label} ▾</option>
      {MUTE_OPTIONS.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** One chat line: sender, role badge, time, flags, body as text. */
export function MessageLine({
  message,
  muted = false,
  showFlags = true,
}: {
  message: AdminChatMessage;
  muted?: boolean;
  showFlags?: boolean;
}) {
  const role = message.role === 'bot' || message.role === 'admin' ? message.role : null;
  return (
    <div className={muted ? 'tiny muted' : 'tiny'}>
      <div>
        <strong>{message.username}</strong>
        {role ? (
          <span className="tiny" style={TAG}>
            {role}
          </span>
        ) : null}
        <span className="muted"> {fmtTime(message.createdAt)}</span>
        {showFlags && message.deletedAt !== null ? (
          <span className="tiny" style={TAG}>
            deleted
          </span>
        ) : null}
        {showFlags && message.hiddenAt !== null ? (
          <span className="tiny" style={TAG}>
            Hidden (auto)
          </span>
        ) : null}
        {showFlags && message.shadow ? (
          <span className="tiny" style={TAG}>
            sent while blocked, not delivered
          </span>
        ) : null}
      </div>
      <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
        {message.body}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

export default function AdminChat({ initialView = 'reports' }: { initialView?: ChatView }) {
  const [view, setView] = useState<ChatView>(initialView);
  return (
    <>
      <FilterRow<ChatView> label="Chat section" items={VIEWS} value={view} onChange={setView} />
      {view === 'reports' ? <ChatReports /> : null}
      {view === 'mutes' ? <ChatMutes /> : null}
      {view === 'dms' ? <ChatDms /> : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export type ReportAction =
  | { kind: 'dismiss' }
  | { kind: 'delete' }
  | { kind: 'mute'; duration: ChatMuteDuration };

/** The server call behind each report action. Exported for tests. */
export async function runReportAction(
  report: AdminChatReport,
  action: ReportAction,
): Promise<void> {
  if (action.kind === 'dismiss') return resolveChatReport(report.message.id, 'dismiss');
  if (action.kind === 'delete') return resolveChatReport(report.message.id, 'delete');
  // Mutes the sender, deletes the message and closes the report in one call.
  return resolveChatReport(report.message.id, 'mute', action.duration);
}

function confirmReportAction(report: AdminChatReport, action: ReportAction): boolean {
  if (action.kind === 'delete') {
    return confirmed(`Delete this message from ${report.message.username}? Everyone stops seeing it.`);
  }
  if (action.kind === 'mute') {
    return confirmed(`Mute ${report.message.username} from chat (${muteLabel(action.duration)})?`);
  }
  return true;
}

function ChatReports() {
  const list = useAdminChatReports();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const act = async (report: AdminChatReport, action: ReportAction) => {
    if (!confirmReportAction(report, action)) return;
    setBusyId(report.message.id);
    setNotice(null);
    try {
      await runReportAction(report, action);
      if (action.kind === 'mute') {
        setNotice(`muted ${report.message.username} (${muteLabel(action.duration)})`);
      }
      await list.refresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'action failed');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Sheet
      title="Chat reports"
      aside={
        <Button variant="ghost" small onClick={() => void list.refresh()}>
          Refresh
        </Button>
      }
    >
      <FilterRow
        label="Report filter"
        items={REPORT_STATES}
        value={list.state}
        onChange={list.setState}
      />
      {notice ? <p className="banner banner--warn">{notice}</p> : null}
      <ReportList
        reports={list.data}
        loading={list.loading}
        error={list.error}
        state={list.state}
        busyId={busyId}
        onAction={(r, a) => void act(r, a)}
      />
    </Sheet>
  );
}

export function ReportList({
  reports,
  loading,
  error,
  state,
  busyId,
  onAction,
}: {
  reports: AdminChatReport[] | null;
  loading: boolean;
  error: string | null;
  state: ChatReportState;
  busyId: number | null;
  onAction(report: AdminChatReport, action: ReportAction): void;
}) {
  if (loading && !reports) return <p className="tiny muted">loading</p>;
  if (error) return <p className="banner banner--warn">{error}</p>;
  if (!reports || reports.length === 0) {
    return (
      <p className="tiny muted">
        {state === 'pending' ? 'no pending reports' : 'no resolved reports'}
      </p>
    );
  }
  return (
    <ul style={LIST}>
      {reports.map((r) => (
        <li key={r.message.id}>
          <ReportCard
            report={r}
            resolved={state === 'resolved'}
            busy={busyId === r.message.id}
            onAction={(a) => onAction(r, a)}
          />
        </li>
      ))}
    </ul>
  );
}

export function ReportCard({
  report,
  resolved,
  busy,
  onAction,
}: {
  report: AdminChatReport;
  resolved: boolean;
  busy: boolean;
  onAction(action: ReportAction): void;
}) {
  const names = new Map<number, string>();
  for (const m of [...report.context, report.message]) names.set(m.userId, m.username);
  // The server names both DM participants, even one with no message on screen.
  for (const u of report.channelUsers ?? []) names.set(u.userId, u.username);
  const context = report.context.slice(-3);
  return (
    <div style={ROW_BOX}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
        <strong>{channelLabel(report.message.channel, names)}</strong>
        <span className="tiny muted">#{report.message.id}</span>
      </div>
      {context.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {context.map((m) => (
            <MessageLine key={m.id} message={m} muted showFlags={false} />
          ))}
        </div>
      ) : null}
      <div style={{ borderLeft: '3px solid var(--line)', paddingLeft: 8 }}>
        <MessageLine message={report.message} />
      </div>
      <div className="tiny">
        <span className="muted">
          {report.count} {report.count === 1 ? 'report' : 'reports'}:
        </span>
        <ul style={{ margin: '2px 0 0', paddingLeft: 18 }}>
          {report.reporters.map((p, i) => (
            <li key={`${p.username}-${i}`}>
              {p.username} / {p.reason}
              {p.note ? <span> / {p.note}</span> : null}
              <span className="muted"> / {fmtTime(p.createdAt)}</span>
            </li>
          ))}
        </ul>
      </div>
      {!resolved ? (
        <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <Button small disabled={busy} onClick={() => onAction({ kind: 'dismiss' })}>
            Dismiss
          </Button>
          <Button
            small
            variant="danger"
            disabled={busy}
            onClick={() => onAction({ kind: 'delete' })}
          >
            Delete message
          </Button>
          <MuteSelect
            label="Mute sender"
            disabled={busy}
            onMute={(duration) => onAction({ kind: 'mute', duration })}
          />
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Mutes
// ---------------------------------------------------------------------------

function ChatMutes() {
  const list = useAdminChatMutes();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const unmute = async (userId: number) => {
    setBusyId(userId);
    setNotice(null);
    try {
      await unmuteChatUser(userId);
      await list.refresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'unmute failed');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Sheet
      title="Chat mutes"
      aside={
        <Button variant="ghost" small onClick={() => void list.refresh()}>
          Refresh
        </Button>
      }
    >
      {notice ? <p className="banner banner--warn">{notice}</p> : null}
      {list.loading && !list.data ? (
        <p className="tiny muted">loading</p>
      ) : list.error ? (
        <p className="banner banner--warn">{list.error}</p>
      ) : (
        <MuteList
          mutes={list.data ?? []}
          busyId={busyId}
          onUnmute={(id) => void unmute(id)}
        />
      )}
    </Sheet>
  );
}

export function MuteList({
  mutes,
  busyId,
  onUnmute,
}: {
  mutes: AdminChatMute[];
  busyId: number | null;
  onUnmute(userId: number): void;
}) {
  if (mutes.length === 0) return <p className="tiny muted">nobody is muted</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>user</th>
          <th>until</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {mutes.map((m) => (
          <tr key={m.userId}>
            <td>{m.username}</td>
            <td>{muteUntilLabel(m.mutedUntil)}</td>
            <td>
              <Button
                small
                variant="ghost"
                disabled={busyId === m.userId}
                onClick={() => onUnmute(m.userId)}
              >
                Unmute
              </Button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------------------
// DMs
// ---------------------------------------------------------------------------

function ChatDms() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<AdminChatUser[] | null>(null);
  const [user, setUser] = useState<AdminChatUser | null>(null);
  const [threads, setThreads] = useState<AdminDmThread[] | null>(null);
  const [peer, setPeer] = useState<AdminDmThread | null>(null);
  const [groups, setGroups] = useState<AdminGroupChat[] | null>(null);
  const [group, setGroup] = useState<AdminGroupChat | null>(null);
  const [messages, setMessages] = useState<AdminChatMessage[] | null>(null);
  const [hasOlder, setHasOlder] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const guard = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'request failed');
    } finally {
      setBusy(false);
    }
  }, []);

  const search = (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    void guard(async () => setResults(await searchChatUsers(q)));
  };

  const loadThreads = useCallback(
    (u: AdminChatUser) =>
      guard(async () => {
        const [t, g] = await Promise.all([listUserDmThreads(u.userId), listUserGroupChats(u.userId)]);
        setThreads(t);
        setGroups(g);
      }),
    [guard],
  );

  /** The open conversation's page fetcher: a DM thread or a group / team channel. */
  const fetchPage = (before?: number): Promise<AdminChatMessage[]> | null => {
    if (group) return listChannelMessages(group.channel, before);
    if (user && peer) return listDmThreadMessages(user.userId, peer.peerId, before);
    return null;
  };

  useEffect(() => {
    if (user) void loadThreads(user);
  }, [user, loadThreads]);

  const openThread = (t: AdminDmThread) => {
    if (!user) return;
    setPeer(t);
    setGroup(null);
    setMessages(null);
    setHasOlder(true);
    void guard(async () => {
      const page = await listDmThreadMessages(user.userId, t.peerId);
      setMessages(page);
      setHasOlder(page.length > 0);
    });
  };

  const openGroup = (g: AdminGroupChat) => {
    setGroup(g);
    setPeer(null);
    setMessages(null);
    setHasOlder(true);
    void guard(async () => {
      const page = await listChannelMessages(g.channel);
      setMessages(page);
      setHasOlder(page.length > 0);
    });
  };

  const reloadThread = async () => {
    const p = fetchPage();
    if (p) setMessages(await p);
  };

  const loadOlder = () => {
    if (!messages || messages.length === 0) return;
    const oldest = messages[0]!.id;
    const p = fetchPage(oldest);
    if (!p) return;
    void guard(async () => {
      const page = await p;
      if (page.length === 0) setHasOlder(false);
      else setMessages((prev) => [...page, ...(prev ?? [])]);
    });
  };

  const del = (m: AdminChatMessage) => {
    if (!confirmed(`Delete this message from ${m.username}?`)) return;
    void guard(async () => {
      await deleteChatMessage(m.id);
      await reloadThread();
    });
  };

  const mute = (d: ChatMuteDuration) => {
    if (!user) return;
    if (!confirmed(`Mute ${user.username} from chat (${muteLabel(d)})?`)) return;
    void guard(async () => {
      await muteChatUser(user.userId, d);
      setNotice(`muted ${user.username} (${muteLabel(d)})`);
    });
  };

  return (
    <Sheet title="Direct messages">
      <form onSubmit={search} style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
        <div style={{ flex: 1 }}>
          <Field label="find user">
            <TextInput
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="username"
            />
          </Field>
        </div>
        <Button small type="submit" disabled={busy}>
          Search
        </Button>
      </form>

      {notice ? <p className="banner banner--warn">{notice}</p> : null}

      {results ? (
        <DmUserResults
          users={results}
          selectedId={user?.userId ?? null}
          onPick={(u) => {
            setUser(u);
            setThreads(null);
            setPeer(null);
            setGroups(null);
            setGroup(null);
            setMessages(null);
          }}
        />
      ) : null}

      {user ? (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <strong>{user.username}</strong>
          <span className="tiny muted">id {user.userId}</span>
          <MuteSelect label={`Mute ${user.username}`} disabled={busy} onMute={mute} />
        </div>
      ) : null}

      {user && threads ? (
        <DmThreadList
          threads={threads}
          selectedPeerId={peer?.peerId ?? null}
          onOpen={openThread}
        />
      ) : null}

      {user && groups ? (
        <GroupChatList groups={groups} selectedChannel={group?.channel ?? null} onOpen={openGroup} />
      ) : null}

      {user && (peer || group) ? (
        messages === null ? (
          <p className="tiny muted">loading</p>
        ) : (
          <DmThreadMessages
            ownerName={user.username}
            peerName={peer?.peerUsername ?? ''}
            title={group ? `${group.kind === 'team' ? 'Team chat' : 'Group chat'}: ${group.name}` : undefined}
            messages={messages}
            hasOlder={hasOlder}
            busy={busy}
            onLoadOlder={loadOlder}
            onDelete={del}
          />
        )
      ) : null}
    </Sheet>
  );
}

export function DmUserResults({
  users,
  selectedId,
  onPick,
}: {
  users: AdminChatUser[];
  selectedId: number | null;
  onPick(u: AdminChatUser): void;
}) {
  if (users.length === 0) return <p className="tiny muted">no users match</p>;
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {users.map((u) => (
        <button
          key={u.userId}
          type="button"
          aria-pressed={selectedId === u.userId}
          onClick={() => onPick(u)}
          style={filterButtonStyle(selectedId === u.userId)}
        >
          {u.username}
          {u.role === 'bot' || u.role === 'admin' ? ` (${u.role})` : ''}
        </button>
      ))}
    </div>
  );
}

export function DmThreadList({
  threads,
  selectedPeerId,
  onOpen,
}: {
  threads: AdminDmThread[];
  selectedPeerId: number | null;
  onOpen(t: AdminDmThread): void;
}) {
  if (threads.length === 0) return <p className="tiny muted">no DM threads</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>peer</th>
          <th>status</th>
          <th>last message</th>
          <th>messages</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {threads.map((t) => (
          <tr key={t.peerId}>
            <td>{t.peerUsername}</td>
            <td>
              {t.status}
              {t.suppressed ? <span className="muted"> / request not delivered</span> : null}
            </td>
            <td>{fmtTime(t.lastMessageAt)}</td>
            <td>{t.count}</td>
            <td>
              <Button
                small
                variant="ghost"
                disabled={selectedPeerId === t.peerId}
                onClick={() => onOpen(t)}
              >
                Open
              </Button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function GroupChatList({
  groups,
  selectedChannel,
  onOpen,
}: {
  groups: AdminGroupChat[];
  selectedChannel: string | null;
  onOpen(g: AdminGroupChat): void;
}) {
  if (groups.length === 0) return <p className="tiny muted">no group or team chats</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>group / team chat</th>
          <th>kind</th>
          <th>members</th>
          <th>last message</th>
          <th>messages</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {groups.map((g) => (
          <tr key={g.channel}>
            <td>{g.name}</td>
            <td>{g.kind}</td>
            <td>{g.memberCount}</td>
            <td>{fmtTime(g.lastMessageAt)}</td>
            <td>{g.count}</td>
            <td>
              <Button
                small
                variant="ghost"
                disabled={selectedChannel === g.channel}
                onClick={() => onOpen(g)}
              >
                Open
              </Button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function DmThreadMessages({
  ownerName,
  peerName,
  title,
  messages,
  hasOlder,
  busy,
  onLoadOlder,
  onDelete,
}: {
  ownerName: string;
  peerName: string;
  /** Heading override (group / team chats); defaults to "DM between …". */
  title?: string;
  messages: AdminChatMessage[];
  hasOlder: boolean;
  busy: boolean;
  onLoadOlder(): void;
  onDelete(m: AdminChatMessage): void;
}) {
  return (
    <div style={ROW_BOX}>
      <strong>{title ?? `DM between ${ownerName} and ${peerName}`}</strong>
      {messages.length > 0 && hasOlder ? (
        <div>
          <Button small variant="ghost" disabled={busy} onClick={onLoadOlder}>
            Load older
          </Button>
        </div>
      ) : null}
      {messages.length === 0 ? (
        <p className="tiny muted">no messages</p>
      ) : (
        <ul style={{ ...LIST, gap: 6 }}>
          {messages.map((m) => (
            <li
              key={m.id}
              style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <MessageLine message={m} />
              </div>
              {m.deletedAt === null ? (
                <Button small variant="danger" disabled={busy} onClick={() => onDelete(m)}>
                  Delete
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
