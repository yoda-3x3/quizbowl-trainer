/**
 * Settings -> Chat: who may message me, and the blocked list with Unblock.
 * Rendered by Settings for signed-in players only.
 */

import { useEffect } from 'react';
import { Button, Chip, ChipRow, Sheet } from '../ui';
import { useChat } from './ChatProvider';
import './Chat.css';

export default function ChatSettings() {
  const chat = useChat();

  useEffect(() => {
    if (!chat?.signedIn) return;
    void chat.loadBlocks();
    if (!chat.state.me) void chat.refreshMe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat?.signedIn]);

  if (!chat?.signedIn) return null;
  const policy = chat.state.me?.dmPolicy ?? null;
  const blocks = chat.state.blocks;

  return (
    <Sheet title="Chat">
      <div className="field">
        <span className="field__label">Who can message me</span>
        <ChipRow>
          <Chip label="Everyone" pressed={policy === 'everyone'} onToggle={() => void chat.setDmPolicy('everyone')} />
          <Chip label="Nobody" pressed={policy === 'nobody'} onToggle={() => void chat.setDmPolicy('nobody')} />
        </ChipRow>
        <span className="field__hint">Friends can always message you.</span>
      </div>

      <div className="field">
        <span className="field__label">Blocked users</span>
        {blocks === null ? (
          <p className="tiny muted">Loading…</p>
        ) : blocks.length === 0 ? (
          <p className="tiny muted">You haven't blocked anyone.</p>
        ) : (
          <ul className="chat-people">
            {blocks.map((b) => (
              <li key={b.userId} className="chat-person">
                <span className="chat-person__name chat-person__name--plain">{b.username}</span>
                <Button small variant="ghost" onClick={() => void chat.unblock(b.userId)}>
                  Unblock
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Sheet>
  );
}
