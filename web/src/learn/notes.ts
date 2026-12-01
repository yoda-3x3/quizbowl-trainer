/**
 * Answer Notes and Question Folders: the pure halves. Storage is userData
 * (kinds `notes` and `folders`); these helpers shape what goes in.
 */

import type { Category, Tossup } from '../types';

// ---------------------------------------------------------------------------
// Answer Notes
// ---------------------------------------------------------------------------

export interface AnswerNote {
  /** The answer as it was shown when the note was written, for display. */
  answer: string;
  text: string;
}

export const NOTE_MAX = 1000;

/**
 * The key a note is filed under: the main answer, lower-cased and stripped of
 * accents, punctuation and every bracketed or parenthesised directive, so
 * "Emily <b>Dickinson</b> [accept Dickinson]" and "Emily Dickinson" meet.
 */
export function answerKey(answerSanitized: string): string {
  const main = answerSanitized
    .replace(/<[^>]*>/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .split(/\s+(?:or|OR)\s+|;/)[0]!;
  return main
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** The display form of an answer line: the part before any directive. */
export function answerDisplay(answerSanitized: string): string {
  const s = answerSanitized.replace(/<[^>]*>/g, '').replace(/\s*\[[^\]]*\]/g, '').trim();
  return s.length > 0 ? s.slice(0, 160) : answerSanitized.slice(0, 160);
}

export function cleanNote(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim().slice(0, NOTE_MAX);
}

export function asNote(v: unknown): AnswerNote | null {
  if (!v || typeof v !== 'object') return null;
  const n = v as Record<string, unknown>;
  if (typeof n.text !== 'string' || n.text.trim() === '') return null;
  return { text: n.text, answer: typeof n.answer === 'string' ? n.answer : '' };
}

// ---------------------------------------------------------------------------
// Question Folders
// ---------------------------------------------------------------------------

export interface FolderQuestion {
  id: string;
  question: string;
  answer: string;
  category: Category;
  subcategory: string;
  difficulty: number;
  setName: string;
  addedAt: number;
}

export interface Folder {
  id: string;
  name: string;
  createdAt: number;
  questions: FolderQuestion[];
}

export const FOLDER_NAME_MAX = 60;
export const FOLDER_MAX_QUESTIONS = 150;
export const MAX_FOLDERS = 50;
/** Kept under the server's per-folder cap (250 kB) with room to spare. */
export const FOLDER_MAX_BYTES = 240_000;

export function cleanFolderName(name: string): string {
  return name.replace(/\s+/g, ' ').trim().slice(0, FOLDER_NAME_MAX);
}

export function newFolder(name: string, now: number, rand: () => number = Math.random): Folder {
  const id = `f${now.toString(36)}${Math.floor(rand() * 1e6).toString(36)}`;
  return { id, name: cleanFolderName(name) || 'Untitled', createdAt: now, questions: [] };
}

export function slimTossup(t: Tossup, now: number): FolderQuestion {
  return {
    id: t.id,
    question: t.questionSanitized,
    answer: t.answerSanitized,
    category: t.category,
    subcategory: t.subcategory,
    difficulty: t.difficulty,
    setName: t.setName,
    addedAt: now,
  };
}

export type AddResult = { ok: true; folder: Folder } | { ok: false; reason: 'duplicate' | 'full' };

/** Adds a question (newest first). Refuses a duplicate or a full folder. */
export function addToFolder(folder: Folder, q: FolderQuestion): AddResult {
  if (folder.questions.some((x) => x.id === q.id)) return { ok: false, reason: 'duplicate' };
  if (folder.questions.length >= FOLDER_MAX_QUESTIONS) return { ok: false, reason: 'full' };
  const next = { ...folder, questions: [q, ...folder.questions] };
  if (JSON.stringify(next).length > FOLDER_MAX_BYTES) return { ok: false, reason: 'full' };
  return { ok: true, folder: next };
}

export function removeFromFolder(folder: Folder, questionId: string): Folder {
  return { ...folder, questions: folder.questions.filter((q) => q.id !== questionId) };
}

export function renameFolder(folder: Folder, name: string): Folder {
  const clean = cleanFolderName(name);
  return clean ? { ...folder, name: clean } : folder;
}

/** Rebuilds playable tossups from a folder, in folder order. */
export function folderTossups(folder: Folder): Tossup[] {
  return folder.questions.map((q) => ({
    id: q.id,
    question: q.question,
    questionSanitized: q.question,
    answer: q.answer,
    answerSanitized: q.answer,
    category: q.category,
    subcategory: q.subcategory,
    difficulty: q.difficulty,
    setName: q.setName,
    setYear: 0,
    packetNumber: 0,
    questionNumber: 0,
    source: 'bundled',
  }));
}

export function asFolder(v: unknown): Folder | null {
  if (!v || typeof v !== 'object') return null;
  const f = v as Record<string, unknown>;
  if (typeof f.id !== 'string' || typeof f.name !== 'string' || !Array.isArray(f.questions)) return null;
  const questions = f.questions.filter(
    (q): q is FolderQuestion =>
      !!q && typeof q === 'object' && typeof (q as FolderQuestion).id === 'string' &&
      typeof (q as FolderQuestion).question === 'string' && typeof (q as FolderQuestion).answer === 'string',
  );
  return { id: f.id, name: f.name, createdAt: typeof f.createdAt === 'number' ? f.createdAt : 0, questions };
}

/** Folders sorted newest first, ignoring malformed rows. */
export function folderList(values: Record<string, unknown>): Folder[] {
  return Object.values(values)
    .map(asFolder)
    .filter((f): f is Folder => f !== null)
    .sort((a, b) => b.createdAt - a.createdAt);
}
