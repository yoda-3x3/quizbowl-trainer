/**
 * Shown under the answer once a tossup resolves: your Answer Note for this
 * answer (if any) with Add/Edit, and Save to folder. Both write through
 * userData, so they sync with the account. Kept small on purpose: the
 * Tossup screen only mounts this one component.
 */

import { useMemo, useState } from 'react';
import { Button, TextInput } from '../../ui';
import { setItem, useUserData } from '../../userData';
import {
  FOLDER_NAME_MAX,
  MAX_FOLDERS,
  NOTE_MAX,
  addToFolder,
  answerDisplay,
  answerKey,
  asNote,
  cleanNote,
  folderList,
  newFolder,
  slimTossup,
} from '../notes';
import type { Tossup } from '../../types';
import '../tools/tools.css';

const NEW_FOLDER = '__new__';

export default function RevealExtras({ question }: { question: Tossup }) {
  const notes = useUserData<unknown>('notes');
  const rawFolders = useUserData<unknown>('folders');
  const folders = useMemo(() => folderList(rawFolders), [rawFolders]);
  const key = answerKey(question.answerSanitized);
  const note = key ? asNote(notes[key]) : null;

  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [target, setTarget] = useState<string>('');
  const [newName, setNewName] = useState('');
  const [status, setStatus] = useState<string | null>(null);

  const inFolders = folders.filter((f) => f.questions.some((q) => q.id === question.id));

  const saveNote = () => {
    const clean = cleanNote(text);
    if (!key || !clean) return;
    setItem('notes', key, { answer: answerDisplay(question.answerSanitized), text: clean });
    setEditing(false);
  };

  const saveToFolder = () => {
    const now = Date.now();
    let folder = folders.find((f) => f.id === target) ?? null;
    if (target === NEW_FOLDER || !folder) {
      if (!newName.trim() || folders.length >= MAX_FOLDERS) return;
      folder = newFolder(newName, now);
    }
    const r = addToFolder(folder, slimTossup(question, now));
    if (!r.ok) {
      setStatus(r.reason === 'duplicate' ? `Already in ${folder.name}.` : `${folder.name} is full.`);
      return;
    }
    setItem('folders', r.folder.id, r.folder, now);
    setStatus(`Saved to ${r.folder.name}.`);
    setSaving(false);
    setNewName('');
  };

  const chosen = target || (folders[0]?.id ?? NEW_FOLDER);

  return (
    <div className="reveal-extras">
      {note && !editing ? (
        <p className="reveal-extras__note">
          <span className="reveal-extras__label">Your note</span>
          {note.text}
        </p>
      ) : null}

      {editing ? (
        <>
          <textarea
            className="field__input lt-textarea"
            value={text}
            maxLength={NOTE_MAX}
            onChange={(e) => setText(e.target.value)}
            placeholder={`A note on ${answerDisplay(question.answerSanitized)}`}
            aria-label="Answer note"
            autoFocus
            // Enter belongs to "Next question" on this screen; keep it in the box.
            onKeyDown={(e) => e.stopPropagation()}
          />
          <div className="lt-row">
            <Button small variant="primary" disabled={!text.trim()} onClick={saveNote}>
              Save note
            </Button>
            <Button small variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </>
      ) : null}

      {saving ? (
        <form
          className="lt-row"
          onSubmit={(e) => {
            e.preventDefault();
            saveToFolder();
          }}
        >
          <select
            className="field__input"
            value={chosen}
            onChange={(e) => {
              setTarget(e.target.value);
              setStatus(null);
            }}
            aria-label="Folder"
          >
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name} ({f.questions.length})
              </option>
            ))}
            {folders.length < MAX_FOLDERS ? <option value={NEW_FOLDER}>New folder…</option> : null}
          </select>
          {chosen === NEW_FOLDER ? (
            <TextInput
              value={newName}
              maxLength={FOLDER_NAME_MAX}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="Folder name"
              aria-label="New folder name"
              style={{ flex: '1 1 140px' }}
            />
          ) : null}
          <Button type="submit" small variant="primary" disabled={chosen === NEW_FOLDER && !newName.trim()}>
            Save
          </Button>
          <Button small variant="ghost" onClick={() => setSaving(false)}>
            Cancel
          </Button>
        </form>
      ) : null}

      {!editing && !saving ? (
        <div className="lt-row">
          {key ? (
            <Button
              small
              variant="ghost"
              onClick={() => {
                setText(note?.text ?? '');
                setEditing(true);
              }}
            >
              {note ? 'Edit note' : 'Add note'}
            </Button>
          ) : null}
          <Button
            small
            variant="ghost"
            onClick={() => {
              setTarget(folders[0]?.id ?? NEW_FOLDER);
              setStatus(null);
              setSaving(true);
            }}
          >
            Save to folder
          </Button>
          {status ? (
            <span className="tiny muted" role="status">
              {status}
            </span>
          ) : inFolders.length > 0 ? (
            <span className="tiny muted">In {inFolders.map((f) => f.name).join(', ')}</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
