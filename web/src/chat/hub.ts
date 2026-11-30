/**
 * ChatHub websocket client: one socket per signed-in tab to /api/chat/ws.
 *
 * Same URL rule as src/room/client.ts (same-origin proxy, http -> ws). Pings
 * every 25s so idle proxies keep the socket open, reconnects with capped
 * exponential backoff, and hands every parsed HubEvent to `onEvent`. It
 * never decides anything; ChatProvider folds events into state.
 */

import type { HubEvent } from '../../workers/room/chatTypes';

const PING_MS = 25_000;
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30_000;

export interface HubHandlers {
  onEvent(e: HubEvent): void;
  /** Fires on every (re)connect, so missed events can be refetched. */
  onOpen?(reconnected: boolean): void;
  onClose?(): void;
}

export function hubUrl(baseUrl: string, href: string): string {
  const url = new URL(`${baseUrl}/api/chat/ws`, href);
  url.protocol = url.protocol.replace('http', 'ws');
  return url.toString();
}

export class ChatHubClient {
  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private everOpened = false;
  private closedByUs = false;

  constructor(
    private readonly handlers: HubHandlers,
    private readonly baseUrl = '',
  ) {}

  connect(): void {
    this.closedByUs = false;
    let ws: WebSocket;
    try {
      ws = new WebSocket(hubUrl(this.baseUrl, window.location.href));
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.attempts = 0;
      const reconnected = this.everOpened;
      this.everOpened = true;
      this.startPinging();
      this.handlers.onOpen?.(reconnected);
    });

    ws.addEventListener('message', (ev) => {
      let event: HubEvent;
      try {
        event = JSON.parse(String(ev.data)) as HubEvent;
      } catch {
        return;
      }
      if (!event || typeof (event as { t?: unknown }).t !== 'string') return;
      this.handlers.onEvent(event);
    });

    let dropped = false;
    const onDrop = () => {
      if (dropped) return;
      dropped = true;
      this.stopPinging();
      if (this.ws === ws) this.ws = null;
      this.handlers.onClose?.();
      if (!this.closedByUs) this.scheduleReconnect();
    };
    ws.addEventListener('close', onDrop);
    ws.addEventListener('error', onDrop);
  }

  private startPinging(): void {
    this.stopPinging();
    this.pingTimer = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'ping' }));
    }, PING_MS);
  }

  private stopPinging(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null || this.closedByUs) return;
    this.attempts += 1;
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** (this.attempts - 1));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  close(): void {
    this.closedByUs = true;
    this.stopPinging();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }
}
