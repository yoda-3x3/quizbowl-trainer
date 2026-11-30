/**
 * Admin Inbox tab: Contact & feedback messages.
 *
 * Open | Resolved toggle, one card per message. The body and reply-to address
 * render as plain text (React escapes them); the address is never a link.
 */

import { useState } from 'react';
import { Button, Sheet } from '../../ui';
import {
  resolveAdminContact,
  useAdminContact,
  type AdminContactMessage,
  type ContactInboxState,
} from '../../admin';

const STATES: Array<{ id: ContactInboxState; label: string }> = [
  { id: 'open', label: 'Open' },
  { id: 'resolved', label: 'Resolved' },
];

const KIND_LABEL: Record<AdminContactMessage['kind'], string> = {
  bug: 'Bug',
  idea: 'Idea',
  safety: 'Safety concern',
  other: 'Other',
};

export default function AdminInbox() {
  const list = useAdminContact();
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const resolve = async (id: number) => {
    setPendingId(id);
    setNotice(null);
    try {
      await resolveAdminContact(id);
      await list.refresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'resolve failed');
    } finally {
      setPendingId(null);
    }
  };

  return (
    <Sheet
      title="Inbox"
      aside={
        <Button variant="ghost" small onClick={() => void list.refresh()}>
          Refresh
        </Button>
      }
    >
      <div
        className="admin-inbox__filters"
        role="tablist"
        aria-label="Inbox filter"
        style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}
      >
        {STATES.map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={list.state === f.id}
            onClick={() => list.setState(f.id)}
            style={{
              padding: '4px 10px',
              borderRadius: 4,
              border: '1px solid var(--line)',
              background:
                list.state === f.id
                  ? 'var(--accent, var(--surface-2, var(--panel-2)))'
                  : 'var(--surface-2, var(--panel-2))',
              color: 'var(--ink)',
              fontWeight: list.state === f.id ? 600 : 400,
              cursor: 'pointer',
            }}
          >
            {f.label}
          </button>
        ))}
      </div>

      {notice ? <p className="banner banner--warn">{notice}</p> : null}

      {list.loading ? (
        <p className="tiny muted">loading</p>
      ) : list.error ? (
        <p className="banner banner--warn">{list.error}</p>
      ) : !list.data || list.data.length === 0 ? (
        <p className="tiny muted">
          {list.state === 'open' ? 'no open messages' : 'no resolved messages'}
        </p>
      ) : (
        <ul
          className="admin-inbox__list"
          style={{
            listStyle: 'none',
            padding: 0,
            margin: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {list.data.map((m) => (
            <li key={m.id}>
              <InboxCard
                message={m}
                busy={pendingId === m.id}
                onResolve={() => void resolve(m.id)}
              />
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

export function InboxCard({
  message,
  busy,
  onResolve,
}: {
  message: AdminContactMessage;
  busy: boolean;
  onResolve(): void;
}) {
  return (
    <div
      style={{
        padding: '10px 12px',
        border: '1px solid var(--line)',
        borderRadius: 6,
        background: 'var(--surface-2, var(--panel-2))',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
          <span
            className="tiny admin-inbox__kind"
            style={{
              padding: '1px 6px',
              border: '1px solid var(--line)',
              borderRadius: 4,
              fontWeight: 600,
            }}
          >
            {KIND_LABEL[message.kind] ?? message.kind}
          </span>
          <strong>{message.username ?? 'Guest'}</strong>
        </span>
        <span className="tiny muted">{new Date(message.createdAt).toLocaleString()}</span>
      </div>
      <div className="tiny" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {message.body}
      </div>
      {message.replyTo ? (
        <div className="tiny" style={{ overflowWrap: 'anywhere' }}>
          <span className="muted">reply to:</span> {message.replyTo}
        </div>
      ) : null}
      {message.resolvedAt === null ? (
        <div className="row">
          <Button small variant="primary" disabled={busy} onClick={onResolve}>
            Resolve
          </Button>
        </div>
      ) : (
        <div className="tiny muted">
          resolved {new Date(message.resolvedAt).toLocaleString()}
        </div>
      )}
    </div>
  );
}
