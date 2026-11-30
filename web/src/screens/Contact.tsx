/**
 * Contact & feedback page (#/contact).
 *
 * Works signed in or out. Messages go to the admin Inbox; the optional email
 * is shown there as plain text and used only to reply.
 */

import { useId, useState, type FormEvent } from 'react';
import { Button, Field, Sheet, TextInput } from '../ui';
import {
  CONTACT_BODY_MAX,
  CONTACT_KIND_OPTIONS,
  CONTACT_REPLY_TO_MAX,
  sendContact,
  type ContactKind,
} from '../contact';

export interface ContactProps {
  onExit?(): void;
}

export default function Contact({ onExit }: ContactProps) {
  const kindId = useId();
  const bodyId = useId();
  const replyId = useId();
  const [kind, setKind] = useState<ContactKind>('bug');
  const [body, setBody] = useState('');
  const [replyTo, setReplyTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const trimmed = body.trim();
  const tooLong = body.length > CONTACT_BODY_MAX;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (trimmed.length === 0) {
      setError('Write a message first.');
      return;
    }
    if (tooLong) {
      setError(`Keep it under ${CONTACT_BODY_MAX} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const reply = replyTo.trim();
      await sendContact({ kind, body: trimmed, ...(reply ? { replyTo: reply } : {}) });
      setSent(true);
      setBody('');
      setReplyTo('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <header className="topbar">
        <h1 className="topbar__title">Contact &amp; feedback</h1>
        {onExit ? (
          <div className="topbar__right">
            <Button variant="ghost" small onClick={onExit}>
              Back
            </Button>
          </div>
        ) : null}
      </header>
      <div className="app__body">
        <Sheet>
          <p className="tiny muted">
            Questions, bugs, ideas, or a safety concern? Send it here — it goes
            straight to the site's moderators.
          </p>

          {sent ? (
            <p className="banner banner--good" role="status">
              Thanks — we got it.
            </p>
          ) : (
            <form onSubmit={(e) => void submit(e)} noValidate>
              <Field label="What's this about?" htmlFor={kindId}>
                <select
                  id={kindId}
                  className="field__input"
                  value={kind}
                  disabled={busy}
                  onChange={(e) => setKind(e.target.value as ContactKind)}
                >
                  {CONTACT_KIND_OPTIONS.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>

              <Field
                label="Message"
                htmlFor={bodyId}
                value={`${body.length}/${CONTACT_BODY_MAX}`}
                hint={tooLong ? `Keep it under ${CONTACT_BODY_MAX} characters.` : undefined}
                error={tooLong}
              >
                <textarea
                  id={bodyId}
                  className="field__input"
                  rows={6}
                  value={body}
                  disabled={busy}
                  onChange={(e) => setBody(e.target.value)}
                />
              </Field>

              <Field
                label="Email for a reply (optional)"
                htmlFor={replyId}
                hint="Only used to reply to this message."
              >
                <TextInput
                  id={replyId}
                  type="email"
                  autoComplete="email"
                  maxLength={CONTACT_REPLY_TO_MAX}
                  value={replyTo}
                  disabled={busy}
                  onChange={(e) => setReplyTo(e.target.value)}
                />
              </Field>

              {error ? (
                <p className="banner banner--warn" role="alert">
                  {error}
                </p>
              ) : null}

              <div className="row">
                <Button type="submit" variant="primary" disabled={busy}>
                  {busy ? 'Sending' : 'Send'}
                </Button>
              </div>
            </form>
          )}
        </Sheet>
      </div>
    </>
  );
}
