/**
 * Admin Teams tab.
 *
 * Pending | Approved toggle. A pending card is a player's "My team isn't
 * listed" request: Approve adds it to the picker (and puts the requester on
 * it), Reject drops it, and "Merge into…" points the requester at an existing
 * approved team instead. The approved list shows member counts and a Rename.
 */

import { useEffect, useState } from 'react';
import { Button, Field, Sheet, TextInput } from '../../ui';
import {
  TEAM_NAME_MAX,
  approveTeam,
  listAdminTeams,
  memberCountLabel,
  mergeTeam,
  rejectTeam,
  renameTeam,
  teamErrorText,
  teamNameHint,
  teamPlace,
  useAdminTeams,
  type AdminTeam,
  type AdminTeamFilter,
} from '../../teams';

const FILTERS: Array<{ id: AdminTeamFilter; label: string }> = [
  { id: 'pending', label: 'Pending' },
  { id: 'approved', label: 'Approved' },
];

const cardStyle = {
  padding: '10px 12px',
  border: '1px solid var(--line)',
  borderRadius: 6,
  background: 'var(--surface-2, var(--panel-2))',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
} as const;

export default function AdminTeams() {
  const list = useAdminTeams();
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Merge targets: the approved list, loaded once the Pending view needs it.
  const [approved, setApproved] = useState<AdminTeam[] | null>(null);

  useEffect(() => {
    if (list.filter !== 'pending' || approved !== null) return;
    let live = true;
    listAdminTeams('approved')
      .then((t) => {
        if (live) setApproved(t);
      })
      .catch(() => {
        // Merge picker just stays empty; Approve / Reject still work.
      });
    return () => {
      live = false;
    };
  }, [list.filter, approved]);

  /** Runs an action; true when it succeeded. */
  const act = async (id: number, run: () => Promise<void>): Promise<boolean> => {
    setPendingId(id);
    setNotice(null);
    try {
      await run();
      await list.refresh();
      // Approvals, merges and renames all change the approved list.
      setApproved(null);
      return true;
    } catch (err) {
      setNotice(teamErrorText(err instanceof Error ? err.message : 'action failed'));
      return false;
    } finally {
      setPendingId(null);
    }
  };

  return (
    <Sheet
      title="Teams"
      aside={
        <Button variant="ghost" small onClick={() => void list.refresh()}>
          Refresh
        </Button>
      }
    >
      <div
        className="admin-teams__filters"
        role="tablist"
        aria-label="Teams filter"
        style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}
      >
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={list.filter === f.id}
            onClick={() => list.setFilter(f.id)}
            style={{
              padding: '4px 10px',
              borderRadius: 4,
              border: '1px solid var(--line)',
              background:
                list.filter === f.id
                  ? 'var(--accent, var(--surface-2, var(--panel-2)))'
                  : 'var(--surface-2, var(--panel-2))',
              color: 'var(--ink)',
              fontWeight: list.filter === f.id ? 600 : 400,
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
          {list.filter === 'pending' ? 'no pending team requests' : 'no approved teams'}
        </p>
      ) : (
        <ul
          className="admin-teams__list"
          style={{
            listStyle: 'none',
            padding: 0,
            margin: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {list.data.map((t) => (
            <li key={t.id}>
              {list.filter === 'pending' ? (
                <PendingTeamCard
                  team={t}
                  mergeTargets={approved ?? []}
                  busy={pendingId === t.id}
                  onApprove={() => void act(t.id, () => approveTeam(t.id))}
                  onReject={() => void act(t.id, () => rejectTeam(t.id))}
                  onMerge={(intoId) => void act(t.id, () => mergeTeam(t.id, intoId))}
                />
              ) : (
                <ApprovedTeamRow
                  team={t}
                  busy={pendingId === t.id}
                  onRename={(name) => act(t.id, () => renameTeam(t.id, name))}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

export function PendingTeamCard({
  team,
  mergeTargets,
  busy,
  onApprove,
  onReject,
  onMerge,
}: {
  team: AdminTeam;
  mergeTargets: AdminTeam[];
  busy: boolean;
  onApprove(): void;
  onReject(): void;
  onMerge(intoId: number): void;
}) {
  const [merging, setMerging] = useState(false);
  const [intoId, setIntoId] = useState<number | null>(null);
  const place = teamPlace(team);

  return (
    <div style={cardStyle}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <strong style={{ overflowWrap: 'anywhere' }}>{team.name}</strong>
        <span className="tiny muted">{new Date(team.createdAt).toLocaleString()}</span>
      </div>
      <div className="tiny muted">{place || 'no city or region given'}</div>
      <div className="tiny">
        <span className="muted">requested by</span>{' '}
        {team.requestedBy ? team.requestedBy.username : 'unknown'}
      </div>
      {merging ? (
        <>
          <Field label="merge into">
            <select
              className="field__input"
              aria-label="Merge into"
              value={intoId ?? ''}
              disabled={busy}
              onChange={(e) => setIntoId(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">Pick an approved team</option>
              {mergeTargets.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {teamPlace(m) ? ` — ${teamPlace(m)}` : ''}
                </option>
              ))}
            </select>
          </Field>
          <div className="row">
            <Button
              small
              variant="primary"
              disabled={busy || intoId === null}
              onClick={() => {
                if (intoId !== null) onMerge(intoId);
              }}
            >
              Merge
            </Button>
            <Button small variant="ghost" disabled={busy} onClick={() => setMerging(false)}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <div className="row">
          <Button small variant="primary" disabled={busy} onClick={onApprove}>
            Approve
          </Button>
          <Button small variant="danger" disabled={busy} onClick={onReject}>
            Reject
          </Button>
          <Button small variant="ghost" disabled={busy} onClick={() => setMerging(true)}>
            Merge into…
          </Button>
        </div>
      )}
    </div>
  );
}

export function ApprovedTeamRow({
  team,
  busy,
  onRename,
}: {
  team: AdminTeam;
  busy: boolean;
  onRename(name: string): Promise<boolean> | boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(team.name);
  const hint = teamNameHint(name);
  const place = teamPlace(team);
  const canSave = name.trim().length > 0 && hint === null && name.trim() !== team.name;

  return (
    <div style={cardStyle}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <strong>{team.name}</strong>
          {place ? <span className="tiny muted"> — {place}</span> : null}
        </span>
        <span className="tiny muted">{memberCountLabel(team.memberCount)}</span>
      </div>
      {editing ? (
        <>
          <Field label="new name" error={Boolean(hint)} hint={hint ?? undefined}>
            <TextInput
              value={name}
              maxLength={TEAM_NAME_MAX}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <div className="row">
            <Button
              small
              variant="primary"
              disabled={busy || !canSave}
              onClick={() => {
                void Promise.resolve(onRename(name.trim())).then((ok) => {
                  if (ok) setEditing(false);
                });
              }}
            >
              Save
            </Button>
            <Button
              small
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setName(team.name);
              }}
            >
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <div className="row">
          <Button small variant="ghost" disabled={busy} onClick={() => setEditing(true)}>
            Rename
          </Button>
        </div>
      )}
    </div>
  );
}
