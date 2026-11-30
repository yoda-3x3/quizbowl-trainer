import { describe, expect, it } from 'vitest';
import { BOT_LINES, botPersona, pickBotLine } from '../botChat';
import { LOBBY_POST_CHANCE, maybePostLobbyBotLine } from '../botLobby';
import type { ChatMessageView, ChatStore, HubPublish, HubPublisher } from '../chatTypes';

function fakeStore(opts: { bot?: { id: number; username: string } | null; lobby?: string[] } = {}) {
  const messages: ChatMessageView[] = [];
  let nextId = 1;
  const bot = opts.bot === undefined ? { id: 7, username: 'satie_furniture' } : opts.bot;
  for (const body of opts.lobby ?? []) {
    messages.push({ id: nextId++, channel: 'lobby', userId: 999, username: 'human', body, createdAt: 0 });
  }
  const listCalls: Array<{ channel: string; limit: number }> = [];
  const store: ChatStore = {
    async getActor() {
      return null;
    },
    async recentByUser() {
      return [];
    },
    async insertMessage(m) {
      const view: ChatMessageView = {
        id: nextId++,
        channel: m.channel,
        userId: m.userId,
        username: m.userId === bot?.id ? bot.username : 'someone',
        body: m.body,
        createdAt: m.createdAt,
      };
      messages.push(view);
      return view;
    },
    async listChannel(channel, _viewer, o) {
      listCalls.push({ channel, limit: o.limit });
      return messages.filter((m) => m.channel === channel).slice(-o.limit);
    },
    async blockedPeers() {
      return [];
    },
    async randomBot() {
      return bot;
    },
  };
  return { store, messages, listCalls };
}

function fakeHub() {
  const published: HubPublish[] = [];
  const hub: HubPublisher = {
    async publish(p) {
      published.push(p);
    },
    async online() {
      return [];
    },
  };
  return { hub, published };
}

const constant = (v: number) => () => v;

describe('maybePostLobbyBotLine', () => {
  it('does nothing when no humans are online', async () => {
    const { store, messages } = fakeStore();
    const { hub, published } = fakeHub();
    const r = await maybePostLobbyBotLine({ store, hub, now: 1000, random: constant(0), humansOnline: 0 });
    expect(r).toBeNull();
    expect(messages).toHaveLength(0);
    expect(published).toHaveLength(0);
  });

  it('does nothing when the probability gate fails', async () => {
    const { store, messages } = fakeStore();
    const { hub, published } = fakeHub();
    const r = await maybePostLobbyBotLine({
      store,
      hub,
      now: 1000,
      random: constant(LOBBY_POST_CHANCE),
      humansOnline: 3,
    });
    expect(r).toBeNull();
    expect(messages).toHaveLength(0);
    expect(published).toHaveLength(0);
  });

  it('posts a lobby line from the bot and publishes it to the lobby', async () => {
    const { store, messages, listCalls } = fakeStore();
    const { hub, published } = fakeHub();
    const r = await maybePostLobbyBotLine({ store, hub, now: 5000, random: constant(0.1), humansOnline: 1 });
    expect(r).not.toBeNull();
    expect(r!.channel).toBe('lobby');
    expect(r!.userId).toBe(7);
    expect(r!.createdAt).toBe(5000);
    expect(r!.body).toBe(pickBotLine(7, 'lobby', constant(0.1)));
    const bank = BOT_LINES[botPersona(7)].lobby.map((l) => l.toLowerCase().replace(/'/g, '').replace(/[.!]+$/, ''));
    expect(bank).toContain(r!.body.toLowerCase().replace(/'/g, '').replace(/[.!]+$/, ''));
    expect(messages).toEqual([r]);
    expect(published).toEqual([{ targets: 'lobby', event: { t: 'message', message: r } }]);
    expect(listCalls).toEqual([{ channel: 'lobby', limit: 20 }]);
  });

  it('posts about 60% of the time', async () => {
    let posted = 0;
    let s = 12345;
    const rnd = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 2 ** 32;
    };
    for (let i = 0; i < 1000; i++) {
      const { store } = fakeStore();
      const { hub } = fakeHub();
      if (await maybePostLobbyBotLine({ store, hub, now: i, random: rnd, humansOnline: 2 })) posted++;
    }
    expect(posted).toBeGreaterThan(520);
    expect(posted).toBeLessThan(680);
  });

  it('returns null when there is no bot', async () => {
    const { store } = fakeStore({ bot: null });
    const { hub, published } = fakeHub();
    expect(await maybePostLobbyBotLine({ store, hub, now: 1, random: constant(0), humansOnline: 5 })).toBeNull();
    expect(published).toHaveLength(0);
  });

  it('never repeats any of the last 20 lobby messages', async () => {
    const would = pickBotLine(7, 'lobby', constant(0.1))!;
    // With a constant random every attempt picks the same line, which is recent.
    const { store, messages } = fakeStore({ lobby: [would] });
    const { hub, published } = fakeHub();
    const r = await maybePostLobbyBotLine({ store, hub, now: 1, random: constant(0.1), humansOnline: 1 });
    expect(r).toBeNull();
    expect(messages).toHaveLength(1);
    expect(published).toHaveLength(0);
  });

  it('picks a different line when the first choice is recent', async () => {
    const first = pickBotLine(7, 'lobby', constant(0.1))!;
    const seq = [0.1, 0.1, 0.1, 0.95];
    let i = 0;
    const rnd = () => seq[Math.min(i++, seq.length - 1)] ?? 0;
    const { store } = fakeStore({ lobby: [first] });
    const { hub } = fakeHub();
    const r = await maybePostLobbyBotLine({ store, hub, now: 1, random: rnd, humansOnline: 1 });
    expect(r).not.toBeNull();
    expect(r!.body).not.toBe(first);
  });

  it('may repeat a line older than the last 20 messages', async () => {
    const would = pickBotLine(7, 'lobby', constant(0.1))!;
    const lobby = [would, ...Array.from({ length: 20 }, (_, k) => `filler ${k}`)];
    const { store } = fakeStore({ lobby });
    const { hub } = fakeHub();
    const r = await maybePostLobbyBotLine({ store, hub, now: 1, random: constant(0.1), humansOnline: 1 });
    expect(r?.body).toBe(would);
  });
});
