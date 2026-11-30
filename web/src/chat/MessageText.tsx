/**
 * A message body as plain text, with detected links as buttons that open
 * the leaving-site confirm. Nothing here ever renders HTML from a message.
 */

import { useState } from 'react';
import { Button } from '../ui';
import ChatDialog from './ChatDialog';
import { splitLinks } from './links';

export default function MessageText({ body }: { body: string }) {
  const [pending, setPending] = useState<string | null>(null);
  const segments = splitLinks(body);
  return (
    <>
      {segments.map((seg, i) =>
        seg.kind === 'text' ? (
          <span key={i}>{seg.text}</span>
        ) : (
          <button
            key={i}
            type="button"
            className="chat-link"
            onClick={() => setPending(seg.url)}
          >
            {seg.text}
          </button>
        ),
      )}
      {pending ? <LeaveSiteDialog url={pending} onClose={() => setPending(null)} /> : null}
    </>
  );
}

export function LeaveSiteDialog({ url, onClose }: { url: string; onClose(): void }) {
  return (
    <ChatDialog title="You're leaving Quizbowl Trainer" onClose={onClose}>
      <p className="tiny muted">This link goes to another site:</p>
      <p className="chat-leave__url">{url}</p>
      <div className="row chat-dialog__actions">
        <Button variant="ghost" onClick={onClose} data-autofocus>
          Cancel
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            window.open(url, '_blank', 'noopener,noreferrer');
            onClose();
          }}
        >
          Open link
        </Button>
      </div>
    </ChatDialog>
  );
}
