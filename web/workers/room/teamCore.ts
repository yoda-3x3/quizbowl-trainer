/**
 * Team rules and the few team writes shared by signup (auth.ts) and the
 * team endpoints (teams.ts). Kept apart from both so neither imports the
 * other.
 *
 * Team names, cities and regions are public (picker, profiles, leaderboard),
 * so they go through the chat filter: blocked language or anything the
 * filter would mask is refused outright rather than stored masked.
 */

import { filterMessage } from './chatFilter';
import type { TeamRef } from './chatTypes';

export const TEAM_NAME_MIN = 2;
export const TEAM_NAME_MAX = 60;
export const TEAM_PLACE_MAX = 60;

export const TEAM_NAME_REJECTED = 'Pick a different team name.';

export interface TeamRequestInput {
  name: string;
  city: string | null;
  region: string | null;
}

export interface TeamRequestView {
  id: number;
  name: string;
  city: string | null;
  region: string | null;
  status: 'pending' | 'approved' | 'rejected';
}

/** Trims, drops control characters and collapses runs of whitespace. */
export function normalizeTeamText(raw: string): string {
  return raw
    .replace(/[\u0000-\u001F\u007F​-‍⁠﻿]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when the chat filter would refuse or mask this text. */
function filterRejects(text: string): boolean {
  const r = filterMessage(text);
  return !r.ok || r.body !== text;
}

/** Validates a team name; returns { name } (normalized) or { error }. */
export function checkTeamName(raw: unknown): { name: string } | { error: string } {
  if (typeof raw !== 'string') return { error: 'Team name is required.' };
  const name = normalizeTeamText(raw);
  if (name.length < TEAM_NAME_MIN)
    return { error: `Team name must be at least ${TEAM_NAME_MIN} characters.` };
  if (name.length > TEAM_NAME_MAX)
    return { error: `Team name cannot exceed ${TEAM_NAME_MAX} characters.` };
  if (filterRejects(name)) return { error: TEAM_NAME_REJECTED };
  return { name };
}

function checkPlace(raw: unknown, label: string): { value: string | null } | { error: string } {
  if (raw === undefined || raw === null) return { value: null };
  if (typeof raw !== 'string') return { error: `${label} must be text.` };
  const value = normalizeTeamText(raw);
  if (value.length === 0) return { value: null };
  if (value.length > TEAM_PLACE_MAX)
    return { error: `${label} cannot exceed ${TEAM_PLACE_MAX} characters.` };
  if (filterRejects(value)) return { error: `Pick a different ${label.toLowerCase()}.` };
  return { value };
}

/** Parses a { name, city?, region? } team request body. */
export function parseTeamRequest(
  raw: unknown,
): { ok: true; value: TeamRequestInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Team name is required.' };
  const b = raw as Record<string, unknown>;
  const name = checkTeamName(b.name);
  if ('error' in name) return { ok: false, error: name.error };
  const city = checkPlace(b.city, 'City');
  if ('error' in city) return { ok: false, error: city.error };
  const region = checkPlace(b.region, 'Region');
  if ('error' in region) return { ok: false, error: region.error };
  return { ok: true, value: { name: name.name, city: city.value, region: region.value } };
}

/** A positive integer id, or null. */
export function teamIdOf(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null;
}

// ---------------------------------------------------------------------------
// D1 helpers
// ---------------------------------------------------------------------------

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export async function findApprovedTeam(db: D1Database, id: number): Promise<TeamRef | null> {
  const row = await db
    .prepare("SELECT id, name FROM teams WHERE id = ? AND status = 'approved'")
    .bind(id)
    .first<Record<string, unknown>>();
  return row ? { id: num(row.id), name: String(row.name) } : null;
}

export async function findApprovedTeamByName(db: D1Database, name: string): Promise<TeamRef | null> {
  const row = await db
    .prepare("SELECT id, name FROM teams WHERE name = ? COLLATE NOCASE AND status = 'approved'")
    .bind(name)
    .first<Record<string, unknown>>();
  return row ? { id: num(row.id), name: String(row.name) } : null;
}

/** Deletes the user's pending request (if any) and clears the pointer. */
export async function withdrawTeamRequest(db: D1Database, userId: number): Promise<void> {
  await db.batch([
    db
      .prepare(
        "DELETE FROM teams WHERE status = 'pending' AND id = (SELECT team_request_id FROM users WHERE id = ?)",
      )
      .bind(userId),
    db.prepare('UPDATE users SET team_request_id = NULL WHERE id = ?').bind(userId),
  ]);
}

/** Joins an approved team (or leaves, with null) and withdraws any pending request. */
export async function setUserTeam(db: D1Database, userId: number, teamId: number | null): Promise<void> {
  await withdrawTeamRequest(db, userId);
  await db.prepare('UPDATE users SET team_id = ? WHERE id = ?').bind(teamId, userId).run();
}

/** Files a pending team request, replacing the user's previous pending one. */
export async function createTeamRequest(
  db: D1Database,
  userId: number,
  req: TeamRequestInput,
  now: number,
): Promise<TeamRequestView> {
  await withdrawTeamRequest(db, userId);
  const res = await db
    .prepare(
      "INSERT INTO teams (name, city, region, status, requested_by, created_at) VALUES (?, ?, ?, 'pending', ?, ?)",
    )
    .bind(req.name, req.city, req.region, userId, now)
    .run();
  const id = num((res as { meta?: { last_row_id?: number } }).meta?.last_row_id);
  await db.prepare('UPDATE users SET team_request_id = ? WHERE id = ?').bind(id, userId).run();
  return { id, name: req.name, city: req.city, region: req.region, status: 'pending' };
}
