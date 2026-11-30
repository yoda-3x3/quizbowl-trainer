/**
 * Room chat state folded from the Room DO's chat messages (protocol.ts
 * 'chatHistory' / 'chat' / 'chatDeleted' / 'chatRejected'). Pure, so
 * useRoom stays a thin binding and tests can drive it directly.
 */

import type { ServerMessage } from '../../workers/room/protocol';
import type { ChatMessageView } from '../../workers/room/chatTypes';
import { mergeMessages } from './state';

export type RoomChatRejection = Extract<ServerMessage, { t: 'chatRejected' }>;

export interface RoomChatState {
  messages: ChatMessageView[];
  rejection: RoomChatRejection | null;
}

export const initialRoomChat: RoomChatState = { messages: [], rejection: null };

export function roomChatReducer(
  state: RoomChatState,
  msg: ServerMessage | { t: 'clearRejection' } | { t: 'resetChat' },
): RoomChatState {
  switch (msg.t) {
    case 'resetChat':
      // A different room: start empty until its history arrives.
      return initialRoomChat;
    case 'chatHistory': {
      // Sent on every (re)join: the authoritative recent window, so older
      // local copies (possibly deleted meanwhile) give way to it. A live
      // `chat` can land before or alongside the history, so anything newer
      // than the window's newest id is kept; ids dedupe the overlap.
      const newest = msg.messages.reduce((max, m) => Math.max(max, m.id), -Infinity);
      const live = state.messages.filter((m) => m.id > newest);
      return { ...state, messages: mergeMessages(live, msg.messages) };
    }
    case 'chat':
      return { ...state, messages: mergeMessages(state.messages, [msg.message]) };
    case 'chatDeleted':
      return { ...state, messages: state.messages.filter((m) => m.id !== msg.messageId) };
    case 'chatRejected':
      return { ...state, rejection: msg };
    case 'clearRejection':
      return state.rejection ? { ...state, rejection: null } : state;
    default:
      return state;
  }
}
