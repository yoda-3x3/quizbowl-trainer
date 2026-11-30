/**
 * Lobby bot chatter. The cron (index.ts `scheduled`, every 10 minutes)
 * calls maybePostLobbyBotLine; with probability LOBBY_POST_CHANCE a random
 * bot posts one general 'lobby' line, so the lobby gets roughly one bot
 * line every 10-20 minutes while people are around.
 *
 * Bots never reply to anyone: nothing here reads mentions or other users'
 * messages beyond the no-repeat check. The line goes straight to
 * store.insertMessage (bots have no sessions) and out through the hub like
 * any human lobby message, so it is indistinguishable from one.
 */

import { pickBotLine } from './botChat';
import type { ChatMessageView, ChatStore, HubPublisher } from './chatTypes';

export const LOBBY_POST_CHANCE = 0.6;
/** A bot line never repeats any of the last this-many lobby messages. */
export const LOBBY_NO_REPEAT_WINDOW = 20;
/** How many lines to try before giving up on a repeat-free one. */
const PICK_ATTEMPTS = 6;

export async function maybePostLobbyBotLine(d: {
  store: ChatStore;
  hub: HubPublisher;
  now: number;
  random: () => number;
  humansOnline: number;
}): Promise<ChatMessageView | null> {
  if (d.humansOnline < 1) return null;
  if (d.random() >= LOBBY_POST_CHANCE) return null;

  const bot = await d.store.randomBot(d.random);
  if (!bot) return null;

  const recent = await d.store.listChannel('lobby', null, { limit: LOBBY_NO_REPEAT_WINDOW });
  const recentBodies = new Set(recent.map((m) => m.body.trim().toLowerCase()));

  let body: string | null = null;
  for (let i = 0; i < PICK_ATTEMPTS && body === null; i++) {
    const line = pickBotLine(bot.id, 'lobby', d.random);
    if (line === null) return null;
    if (!recentBodies.has(line.trim().toLowerCase())) body = line;
  }
  if (body === null) return null;

  const message = await d.store.insertMessage({
    channel: 'lobby',
    userId: bot.id,
    body,
    createdAt: d.now,
  });
  await d.hub.publish({ targets: 'lobby', event: { t: 'message', message } });
  return message;
}
