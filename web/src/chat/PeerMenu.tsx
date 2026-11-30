/**
 * The ⋯ menu on another player's message (and on a friend row): Report,
 * Block, Add friend, Message, and optionally Remove friend. Every option
 * looks and behaves the same whoever the other player is.
 */

import { useState } from 'react';
import { Button, Chip, ChipRow, Field } from '../ui';
import type { ReportReason } from '../../workers/room/chatTypes';
import ChatDialog from './ChatDialog';
import { useChat } from './ChatProvider';
import type { PeerRef } from './api';

const REASONS: Array<{ id: ReportReason; label: string }> = [
  { id: 'harassment', label: 'Harassment' },
  { id: 'spam', label: 'Spam' },
  { id: 'inappropriate', label: 'Inappropriate' },
  { id: 'other', label: 'Other' },
];

type View = 'menu' | 'report' | 'block';

export default function PeerMenu({
  peer,
  messageId,
  onClose,
  showMessage = true,
  showAddFriend = true,
  onRemoveFriend,
  initialView = 'menu',
}: {
  peer: PeerRef;
  /** Set when opened from a message: enables Report. */
  messageId?: number;
  onClose(): void;
  showMessage?: boolean;
  showAddFriend?: boolean;
  onRemoveFriend?(): void;
  /** 'block' opens straight on the block confirm. */
  initialView?: 'menu' | 'block';
}) {
  const chat = useChat();
  const [view, setView] = useState<View>(initialView);
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  if (!chat) return null;

  if (view === 'report' && messageId !== undefined) {
    return (
      <ChatDialog key="report" title={`Report ${peer.username}'s message`} onClose={onClose}>
        <p className="tiny muted">What's wrong with it?</p>
        <ChipRow>
          {REASONS.map((r) => (
            <Chip key={r.id} label={r.label} pressed={reason === r.id} onToggle={() => setReason(r.id)} />
          ))}
        </ChipRow>
        <Field label="note (optional)">
          <textarea
            className="field__input chat-note"
            value={note}
            maxLength={500}
            rows={3}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
        <div className="row chat-dialog__actions">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={reason === null || busy}
            onClick={() => {
              if (!reason) return;
              setBusy(true);
              void chat.report(messageId, reason, note).finally(onClose);
            }}
          >
            {busy ? 'Sending…' : 'Report'}
          </Button>
        </div>
      </ChatDialog>
    );
  }

  if (view === 'block') {
    return (
      <ChatDialog key="block" title={`Block ${peer.username}?`} onClose={onClose}>
        <p className="tiny muted">
          You won't see their messages anywhere, and they can't message you or send you friend
          requests. You can unblock them in Settings.
        </p>
        <div className="row chat-dialog__actions">
          <Button variant="ghost" onClick={onClose} data-autofocus>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void chat.block(peer).finally(onClose);
            }}
          >
            Block
          </Button>
        </div>
      </ChatDialog>
    );
  }

  return (
    <ChatDialog key="menu" title={peer.username} onClose={onClose}>
      <div className="chat-menu">
        {showMessage ? (
          <Button
            block
            onClick={() => {
              onClose();
              chat.openChat({ kind: 'dm', peerId: peer.userId, username: peer.username });
            }}
          >
            Message
          </Button>
        ) : null}
        {showAddFriend ? (
          <Button
            block
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void chat.addFriend(peer.username).then((text) => {
                chat.toast(text);
                onClose();
              });
            }}
          >
            Add friend
          </Button>
        ) : null}
        {onRemoveFriend ? (
          <Button
            block
            onClick={() => {
              onRemoveFriend();
              onClose();
            }}
          >
            Remove friend
          </Button>
        ) : null}
        {messageId !== undefined ? (
          <Button block onClick={() => setView('report')}>
            Report
          </Button>
        ) : null}
        <Button block variant="danger" onClick={() => setView('block')}>
          Block
        </Button>
        <Button block variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </ChatDialog>
  );
}
