/**
 * Question Folders: named folders of saved tossups. Questions are saved from
 * the answer reveal in Practice (RevealExtras); here you browse, rename,
 * prune and play a folder as a set.
 */

import { useMemo, useState } from 'react';
import { Button, TextInput } from '../../ui';
import { removeItem, setItem, useUserData } from '../../userData';
import { teaser } from '../reviewQueue';
import {
  FOLDER_NAME_MAX,
  MAX_FOLDERS,
  folderList,
  folderTossups,
  newFolder,
  removeFromFolder,
  renameFolder,
  type Folder,
} from '../notes';
import { ToolShell, type ToolProps } from './shared';

export default function Folders({ onExit, onPlay }: ToolProps) {
  const raw = useUserData<unknown>('folders');
  const folders = useMemo(() => folderList(raw), [raw]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const open = folders.find((f) => f.id === openId) ?? null;

  if (open) {
    return (
      <ToolShell title={open.name} onExit={() => setOpenId(null)}>
        <FolderView folder={open} onPlay={onPlay} onDeleted={() => setOpenId(null)} />
      </ToolShell>
    );
  }

  const create = () => {
    const clean = name.trim();
    if (!clean || folders.length >= MAX_FOLDERS) return;
    const f = newFolder(clean, Date.now());
    setItem('folders', f.id, f);
    setName('');
  };

  return (
    <ToolShell title="Question Folders" onExit={onExit}>
      <form
        className="lt-row"
        onSubmit={(e) => {
          e.preventDefault();
          create();
        }}
      >
        <TextInput
          value={name}
          maxLength={FOLDER_NAME_MAX}
          onChange={(e) => setName(e.target.value)}
          placeholder="New folder, e.g. Opera"
          aria-label="New folder name"
          style={{ flex: '1 1 160px' }}
        />
        <Button type="submit" small disabled={!name.trim() || folders.length >= MAX_FOLDERS}>
          Create
        </Button>
      </form>

      {folders.length === 0 ? (
        <p className="lt-empty">
          <strong>No folders yet.</strong> After a tossup in Practice, tap <strong>Save to folder</strong>{' '}
          under the answer to keep it. Make folders by theme (Opera, Baroque art, Chemistry
          reactions) and play one as a set whenever you like.
        </p>
      ) : (
        folders.map((f) => (
          <button key={f.id} type="button" className="mode-card" onClick={() => setOpenId(f.id)}>
            <span className="mode-card__title">{f.name}</span>
            <span className="mode-card__body">
              {f.questions.length === 0
                ? 'Empty'
                : `${f.questions.length} question${f.questions.length === 1 ? '' : 's'}`}
            </span>
          </button>
        ))
      )}
    </ToolShell>
  );
}

function FolderView({
  folder,
  onPlay,
  onDeleted,
}: {
  folder: Folder;
  onPlay: ToolProps['onPlay'];
  onDeleted(): void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(folder.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const save = (f: Folder) => setItem('folders', f.id, f);

  return (
    <>
      <div className="lt-row">
        <Button
          variant="primary"
          disabled={folder.questions.length === 0}
          onClick={() => {
            const pinned = folderTossups(folder);
            onPlay({ title: folder.name, pinned, count: pinned.length });
          }}
        >
          Play folder
        </Button>
        <Button small variant="ghost" onClick={() => setRenaming((v) => !v)}>
          Rename
        </Button>
        {confirmDelete ? (
          <>
            <Button
              small
              variant="danger"
              onClick={() => {
                removeItem('folders', folder.id);
                onDeleted();
              }}
            >
              Delete folder
            </Button>
            <Button small variant="ghost" onClick={() => setConfirmDelete(false)}>
              Keep
            </Button>
          </>
        ) : (
          <Button small variant="ghost" onClick={() => setConfirmDelete(true)}>
            Delete
          </Button>
        )}
      </div>

      {renaming ? (
        <form
          className="lt-row"
          onSubmit={(e) => {
            e.preventDefault();
            save(renameFolder(folder, name));
            setRenaming(false);
          }}
        >
          <TextInput
            value={name}
            maxLength={FOLDER_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            aria-label="Folder name"
            style={{ flex: '1 1 160px' }}
          />
          <Button type="submit" small disabled={!name.trim()}>
            Save
          </Button>
        </form>
      ) : null}

      {folder.questions.length === 0 ? (
        <p className="lt-empty">
          This folder is empty. Save questions to it from the answer reveal in Practice.
        </p>
      ) : (
        folder.questions.map((q) => (
          <article key={q.id} className="lt-card">
            <header className="lt-card__head">
              <span className="lt-chip">{q.category}</span>
              <span>{q.setName}</span>
            </header>
            <p className="lt-clue" style={{ fontSize: 13 }}>
              {teaser(q.question, 140)}
            </p>
            <div className="lt-row lt-row--split">
              <span className="lt-meta">{q.answer}</span>
              <Button small variant="ghost" onClick={() => save(removeFromFolder(folder, q.id))}>
                Remove
              </Button>
            </div>
          </article>
        ))
      )}
    </>
  );
}
