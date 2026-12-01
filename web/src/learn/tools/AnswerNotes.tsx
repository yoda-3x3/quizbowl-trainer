/**
 * Answer Notes: a personal note per answer, shown under the answer whenever
 * that answer comes up in a tossup. Private to you; synced to your account.
 */

import { useMemo, useState } from 'react';
import { Button, TextInput } from '../../ui';
import { removeItem, setItem, useUserData } from '../../userData';
import { NOTE_MAX, answerKey, asNote, cleanNote, type AnswerNote } from '../notes';
import { ToolShell, type ToolProps } from './shared';

export default function AnswerNotes({ onExit }: ToolProps) {
  const raw = useUserData<unknown>('notes');
  const notes = useMemo(
    () =>
      Object.entries(raw)
        .map(([key, v]) => ({ key, note: asNote(v) }))
        .filter((n): n is { key: string; note: AnswerNote } => n.note !== null)
        .sort((a, b) => (a.note.answer || a.key).localeCompare(b.note.answer || b.key)),
    [raw],
  );
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const q = query.trim().toLowerCase();
  const shown = q
    ? notes.filter((n) => n.key.includes(q) || n.note.text.toLowerCase().includes(q))
    : notes;

  return (
    <ToolShell title="Answer Notes" onExit={onExit}>
      {notes.length === 0 && !adding ? (
        <p className="lt-empty">
          <strong>No notes yet.</strong> After a tossup, tap <strong>Add note</strong> under the
          answer to jot down the clue, a mnemonic or a lookalike to watch for. The note shows up
          every time that answer comes up again. You can also add one here.
        </p>
      ) : null}

      <div className="lt-row">
        {notes.length > 0 ? (
          <TextInput
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search notes"
            aria-label="Search notes"
            style={{ flex: '1 1 160px' }}
          />
        ) : null}
        {!adding ? (
          <Button small onClick={() => setAdding(true)}>
            New note
          </Button>
        ) : null}
      </div>

      {adding ? <NoteEditor onDone={() => setAdding(false)} /> : null}

      {shown.map(({ key, note }) => (
        <NoteRow key={key} noteKey={key} note={note} />
      ))}
      {notes.length > 0 && shown.length === 0 ? <p className="lt-empty">No note matches that search.</p> : null}
    </ToolShell>
  );
}

function NoteEditor({ onDone }: { onDone(): void }) {
  const [answer, setAnswer] = useState('');
  const [text, setText] = useState('');
  const key = answerKey(answer);
  const save = () => {
    const clean = cleanNote(text);
    if (!key || !clean) return;
    setItem('notes', key, { answer: answer.trim(), text: clean });
    onDone();
  };
  return (
    <article className="lt-card">
      <TextInput value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Answer, e.g. Emily Dickinson" aria-label="Answer" />
      <textarea
        className="field__input lt-textarea"
        value={text}
        maxLength={NOTE_MAX}
        onChange={(e) => setText(e.target.value)}
        placeholder="Your note"
        aria-label="Note"
      />
      <div className="lt-row">
        <Button small variant="primary" disabled={!key || !text.trim()} onClick={save}>
          Save note
        </Button>
        <Button small variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </article>
  );
}

function NoteRow({ noteKey, note }: { noteKey: string; note: AnswerNote }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note.text);
  return (
    <article className="lt-card">
      <header className="lt-card__head">
        <span className="lt-chip">{note.answer || noteKey}</span>
      </header>
      {editing ? (
        <>
          <textarea
            className="field__input lt-textarea"
            value={text}
            maxLength={NOTE_MAX}
            onChange={(e) => setText(e.target.value)}
            aria-label={`Note for ${note.answer || noteKey}`}
          />
          <div className="lt-row">
            <Button
              small
              variant="primary"
              disabled={!text.trim()}
              onClick={() => {
                setItem('notes', noteKey, { ...note, text: cleanNote(text) });
                setEditing(false);
              }}
            >
              Save
            </Button>
            <Button small variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="lt-clue" style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>
            {note.text}
          </p>
          <div className="lt-row">
            <Button small variant="ghost" onClick={() => setEditing(true)}>
              Edit
            </Button>
            <Button small variant="ghost" onClick={() => removeItem('notes', noteKey)}>
              Delete
            </Button>
          </div>
        </>
      )}
    </article>
  );
}
