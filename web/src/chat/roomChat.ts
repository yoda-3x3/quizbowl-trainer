/**
 * Room chat state folded from the Room DO's chat messages (protocol.ts
 * 'chatHistory' / 'chat' / 'chatDeleted' / 'chatRejected', plus the bracket
 * match side channel 'teamChatHistory' / 'teamChat'). Pure, so useRoom stays
 * a thin binding and tests can drive it directly.
 */

import type { RoomSnapshot, ServerMessage, Side } from '../../workers/room/protocol';
import type { ChatMessageView } from '../../workers/room/chatTypes';
import { mergeMessages } from './state';

export type RoomChatRejection = Extract<ServerMessage, { t: 'chatRejected' }>;

export type RoomChatInput = ServerMessage | { t: 'clearRejection' } | { t: 'resetChat' };

export interface RoomChatState {
  messages: ChatMessageView[];
  /** My side's channel (room:<CODE>:<side>) in a bracket match; empty elsewhere. */
  teamMessages: ChatMessageView[];
  /** Last refusal of a send; `side` set = it was a team-chat send. */
  rejection: RoomChatRejection | null;
}

export const initialRoomChat: RoomChatState = { messages: [], teamMessages: [], rejection: null };

/**
 * History replaces the local window: older local copies (possibly deleted
 * meanwhile) give way to it, while anything newer than the window's newest
 * id (a live line that landed first) is kept; ids dedupe the overlap.
 */
function withHistory(local: ChatMessageView[], history: ChatMessageView[]): ChatMessageView[] {
  const newest = history.reduce((max, m) => Math.max(max, m.id), -Infinity);
  const live = local.filter((m) => m.id > newest);
  return mergeMessages(live, history);
}

/**
 * My side in a bracket match room when that side has at least two players
 * (so a "Team" chat is worth showing), else null.
 */
export function teamChatSide(
  snapshot: Pick<RoomSnapshot, 'players' | 'match'> | null | undefined,
  playerId: string | undefined,
): Side | null {
  if (!snapshot?.match || snapshot.match.kind !== 'bracket' || !playerId) return null;
  const side = snapshot.players.find((p) => p.id === playerId)?.side;
  if (!side) return null;
  const mates = snapshot.players.filter((p) => p.side === side).length;
  return mates >= 2 ? side : null;
}

export function roomChatReducer(state: RoomChatState, msg: RoomChatInput): RoomChatState {
  switch (msg.t) {
    case 'resetChat':
      // A different room: start empty until its history arrives.
      return initialRoomChat;
    case 'chatHistory':
      // Sent on every (re)join: the authoritative recent window.
      return { ...state, messages: withHistory(state.messages, msg.messages) };
    case 'chat':
      return { ...state, messages: mergeMessages(state.messages, [msg.message]) };
    case 'teamChatHistory':
      return { ...state, teamMessages: withHistory(state.teamMessages, msg.messages) };
    case 'teamChat':
      return { ...state, teamMessages: mergeMessages(state.teamMessages, [msg.message]) };
    case 'chatDeleted': {
      // Ids are global, so the same delete covers either channel.
      const drop = (list: ChatMessageView[]) =>
        list.some((m) => m.id === msg.messageId) ? list.filter((m) => m.id !== msg.messageId) : list;
      return { ...state, messages: drop(state.messages), teamMessages: drop(state.teamMessages) };
    }
    case 'chatRejected':
      return { ...state, rejection: msg };
    case 'clearRejection':
      return state.rejection ? { ...state, rejection: null } : state;
    default:
      return state;
  }
}
