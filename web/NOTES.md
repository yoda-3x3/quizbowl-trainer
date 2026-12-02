# NOTES

Assumptions and open questions recorded by delegated cards, per
`SAVVY_FLOW_PROMPT.md`. Append; do not rewrite someone else's section.

## Card C — packet importer (`src/import/`, `src/screens/Import.tsx`)

### No real packet was fetched, and why

The card said to cache one file of each grammar locally while working. I did
not do that, and the deviation was deliberate.

I read `robots.txt` on both hosts before writing any fetch code. The card's
claim is accurate, and it is broader than the card states: the **file host**
carries the same policy as the site host.

- `https://www.quizbowlpackets.com/robots.txt`
- `https://files.quizbowlpackets.com/robots.txt`

Both serve `Disallow: /` for roughly 32-40 named agents including `ClaudeBot`,
`anthropic-ai` and `Claude-Web`, and both assert
`Content-Signal: search=yes, ai-train=no, use=reference` as an express
reservation of rights under Article 4 of EU Directive 2019/790.

That leaves no compliant way for the *toolchain* to pull a packet: fetching
with an honest Claude-identifying agent is exactly what `Disallow: /` refuses,
and fetching with a disguised User-Agent was forbidden outright. The carve-out
the card describes is real but it applies to the **end user's own device**
making the request, which is what the shipped importer does. It does not
extend to the build agent.

So the committed tests run on synthetic fixtures. This is also the only option
that keeps the test suite reproducible, since a real packet can never be
committed.

### Fixtures

- `src/import/__fixtures__/make-fixtures.mjs` generates both fixtures.
  Re-run with `node src/import/__fixtures__/make-fixtures.mjs`.
- `oac-synthetic.txt` and `standard-synthetic.txt` are written from scratch to
  reproduce the **structure** of each grammar, including every trap the card
  documented: centred headers with leading whitespace, 32-column answers,
  interleaved `20\d\d OAC \d+ Page \d+ of \d+` footers, prompts wrapped by PDF
  column width, a self-declared 20-second calculation clock, `[or ...]`
  alternates, a `(TWO WORD ANSWER)` flag, alphabet answers on a separate page,
  right-aligned HSAPQ ids, the `pdftotext` `A ristotle` damage, and the
  **alphabet worksheet repeated seven times in total**.
- `.gitignore` now also excludes `src/import/__fixtures__/real-*`. A text
  extraction of a real packet is still the packet, and the previous rules only
  covered `.pdf` and `.docx`.

### To validate against a real file (a human action, not an automated one)

`src/import/__tests__/realFile.test.ts` is skipped unless the files are
present. Download one round yourself from the set page in your own browser:

```
src/import/__fixtures__/real-standard.docx   any round of /2316/ (2019 PACE NSC)
src/import/__fixtures__/real-oac.txt         pdftotext -layout oac-01.pdf
```

`-layout` is required: the OAC grammar reads column positions, and without it
the centred headers and 32-column answers collapse.

### Unverified assumptions

1. **No PDF text layer extractor.** The OAC set is PDF only and nothing in the
   project can read a PDF. The importer therefore accepts pasted text for PDF
   sources and reads `.docx` natively. Adding `pdf.js` would close this, but it
   is a new dependency and outside this card.
2. **Cross-origin reads are untested.** The card verified "no auth, no referer
   check" on the file host but says nothing about CORS. If
   `files.quizbowlpackets.com` sends no `Access-Control-Allow-Origin`, the
   browser fetch route cannot work from a web origin, and only the local-file
   route and the Capacitor native shell will. `fetchPacket.ts` treats a network
   failure as expected and the error message points the user at "Choose a
   file". This needs checking from a real browser.
3. **Archive difficulty mapping is a judgement call.** The archive's 1-4
   Novice/Regular/Regular-Plus/Nationals enum is relative to its own archive,
   so `toQbDifficulty` maps it per archive onto the 0-10 scale (HS 2-5,
   collegiate 6-9, MS 1, pop culture 0). Nothing upstream defines this.
4. **`guessGrammar` is name-based.** Set 1591 is the only OAC set in the
   archive, so routing on `oac` in the filename or "Ohio Academic" in the set
   name is sufficient today but is a heuristic.

### Interop

`parseOac.ts` emits the `OacPacket` from `src/types.ts` unchanged, so an
imported round feeds the OAC match engine in `src/oac/` directly;
`parseOac.test.ts` asserts that `createMatch()` accepts a parsed packet and
that `maxAvailableScore()` returns the documented 140. I deleted my own
`oacMaxScore` helper once I found `maxAvailableScore` in `src/oac/match.ts`
rather than keep two copies of that arithmetic.

`Import.tsx` hands results to an optional `onImported(result: ImportResult)`
prop. `App.tsx` currently renders `<PacketImport />` with no handler, so
imports are parsed and summarised but not yet added to a question bank. Wiring
that is the natural next step and belongs to whoever owns the bank.

## Card D, Ohio Academic Competition match mode (`src/oac/`, `src/screens/OacMatch.tsx`)

1. **140 is the packet's printed value, not one team's ceiling.** Ten
   categories of two directed questions at 2 plus a tossup at 2 is 60, the
   twenty alphabet items at 2 are 40, the twenty final tossups at 2 are 40:
   140, which is what `OAC_SCORING.maxScore` says. A single team cannot reach
   it, because the alternation rule reads each side only ten of the twenty
   directed questions. One side's ceiling is 130: ten own directed at 2, ten
   steals at 1, ten category tossups at 2, a perfect worksheet at 40 and every
   final tossup at 40. Both are exported and tested: `maxAvailableScore()` is
   140 and `maxReachableScore()` is 130.
2. **A steal rides the remaining clock, so an expired clock means no steal.**
   The rules say the opponent may steal "if both are wrong or time expires",
   and also that a steal gets the remaining clock rather than a fresh one.
   Taken together the second clause consumes the first: once the clock has run
   out there is no window left, so nobody scores. That matches the stated
   acceptance criterion, and it means the "or time expires" branch is
   unreachable in practice rather than mis-implemented.
3. **A prompt costs neither an attempt nor points.** The ruleset says nothing
   about directed prompts, so they follow the reader engine: the team keeps the
   rest of the same clock and the attempt counter does not move.
4. **A steal is one attempt, not two.** Two attempts belong to the directed
   question, not to the clock.
5. **The post-buzz answer clock on a pyramidal tossup is 5 seconds.** OAC
   publishes no figure. It follows `useReader`'s default and is configurable as
   `tossupAnswerSeconds`.
6. **Which side a directed question is read to comes from the match position,
   not from `OacDirected.team`.** That field records which side of the
   moderator a printed packet addressed; the same packet has to alternate
   correctly whichever team sits on the left today. See `directedTeamFor()`.
7. **A declared clock is read from the whole question, not from the clause we
   keep.** "This is a 20-second calculation question" opens the question, so
   `toOacDirected` trims to the giveaway but still reads the clock off the full
   text, and keeps the declaring sentence in the prompt because the moderator
   reads it aloud. At match time `seconds` wins when it is sane and the prompt
   text is the backstop, so a packet that loses the field still gets 20.
8. **OAC categories are mapped onto the app taxonomy for the attempt log**
   (`OAC_CATEGORY_TO_QB`), so OAC play reaches the Learn tab like every other
   mode. Mathematics has no home category upstream and falls to Other Academic
   rather than being dropped.
9. **`OacAlphabetItem.index` is 1-based for display, while the `write` action
   takes the 0-based sheet position.** The screen passes the array index.
10. **`src/import/__tests__/parseOac.test.ts` line 61 calls `oacMaxScore(...)`,
    which no longer exists** (Card C's note above says that helper was deleted
    in favour of `maxAvailableScore`, which the same file already imports), so
    that one test throws. Checked locally against the real parser output:
    `maxAvailableScore(parsed.packet)` is 140 and `maxReachableScore` is 130,
    so renaming the call is all it needs. Not changed here, because
    `src/import/` belongs to another card.
11. **The screen is unverified in a browser.** It is not wired into `App.tsx`
    (Card A owns that) and there is no jsdom in the project, so it is covered
    by a server-render smoke test only: no typing, no clocks, no buzzes
    exercised through the DOM.

## Card F (Learn tab chapters)

12. **`fetchFrequencyList()` in the owned `src/data/qbreader.ts` returns nothing
    against the live API.** Measured from the running app on 2026-11-14:
    `GET https://www.qbreader.org/api/frequency-list?subcategory=American%20Literature&limit=5`
    returns HTTP 200 with `{"frequencyList":[{"answer_normalized":"emily
    dickinson","count":169,"answer":"Emily Dickinson"}, ...]}`. The helper does
    `if (!Array.isArray(data)) return []`, so the wrapper object always falls
    through to the empty list and the Lessons chapter renders its written
    "no frequency list came back" state instead of cards. A subcategory the
    bank has no data for (for example `Painting`) answers HTTP 404 with
    `{"frequencyList":[]}`, which `getJson` throws on, so both outcomes are
    handled in the chapter. Unwrapping `data.frequencyList` would fix it, but
    `src/data/qbreader.ts` is owned and was not touched. The Lessons chapter
    was verified against a browser-side fetch stub that unwraps that field.
13. **Chapter 2 (`src/learn/chapters/Misses.tsx`) is not on disk.** `Learn.tsx`
    carries a clearly marked `MissesPlaceholder` in its slot, with the exact
    import line to restore in a comment above it. The placeholder uses the
    owned `missedQuestions()` for its counts and its empty state only; it does
    not attempt the replay interaction.

## Tournaments tab (Task 2 of the auth/tournaments flow)

14. **The bottom bar grew from four tabs to five.** The earlier card said the
    bar stays at Practice / Learn / Rooms / Settings, but the tournaments brief
    asked for Tournaments as a top-level destination and explicitly overruled
    the four-tab constraint. The new order is Practice / Learn / Rooms /
    Tourneys / Settings (label truncated so the row still fits at 390px). The
    `?` help card and the number shortcuts (1-5 now) were updated in lockstep.
15. **CLOSED (2026-11-17).** The pinned sequence now drives the reader. A new
    `GET /api/tournaments/:id/questions/:seq` endpoint resolves each stored
    `question_id` through QB Reader with a per-isolate LRU cache; the client
    walks seq 0..N-1 through `fetchTournamentQuestion`. `TossupSource` and
    `BonusSource` props on `Tossup`/`Bonus` let the sequencer override the
    question stream while preserving solo behaviour: those props are
    undefined outside tournaments, so the solo tests are byte-identical.
    Touching the owned `Tossup.tsx` was called out in the task brief; the
    hook-shaped prop is additive and the owned `reader.ts` was not changed.
16. **CLOSED (2026-11-17).** `pickQuestionIds` now splits picks between a
    `TossupQueue` and `fetchBonuses`, so a `tossups_bonuses` tournament
    pins real bonus ids for its bonus slots. The pure logic lives in
    `src/screens/tournamentSequence.ts` with dependency-injected fetchers,
    and is covered by `tournamentSequence.test.ts`.

## Admin dashboard (Task 3 of the auth/tournaments flow)

17. **CLOSED (2026-11-17).** Live room listing and admin close are now
    backed by a D1 index. Migration `0004_live_rooms.sql` adds a
    `live_rooms(id, created_at, last_seen, player_count, closed_at)` table;
    the Room DO upserts on each websocket accept, touches `last_seen` on
    every message/commit, and deletes its row on the last disconnect or the
    idle-teardown alarm. `GET /api/admin/rooms` lists live rows after
    sweeping rows older than two minutes, so an ungracefully evicted DO
    never produces a ghost. `POST /api/admin/rooms/:code/close` writes
    `closed_at` on the row and best-effort calls the DO's new
    `/__internal/close` route, which checks a shared secret header against
    `env.INTERNAL_SECRET` (constant-time compare), broadcasts
    `{t:'closed',reason:'closed by admin'}` to every client, and drains the
    socket set inside `blockConcurrencyWhile`. A DO that missed the direct
    call still drains on its next heartbeat because it reads `closed_at`
    back from the `RETURNING` clause of its touch upsert.

    **D1 over KV / an index DO.** D1 fits the existing pattern (the admin
    dashboard already lists tournaments / protests from D1), writes are
    cheap, and we need a sweep for stale rows anyway. KV's eventual
    consistency would surface rooms that no longer exist; an index DO
    would add an extra DO.fetch on every connect.

    **Owned-file edits.** `room.ts`, `index.ts` and `protocol.ts` are owned
    files, touched here following the precedent set by Card B's auth work
    and Card F's attempts endpoints: the file was marked owned before an
    admin console existed, and there is no other way to add live-room
    registration. The engine state machine in `engine.ts` is untouched.

    **Degradation.** Every D1 call in the DO is wrapped in try/catch and
    logs on failure, so a D1 outage degrades to "the admin dashboard
    can't see this room" rather than breaking solo practice or play.

    **Deployment.** Set the shared secret once per environment with
    `wrangler secret put INTERNAL_SECRET` (prompts for a value). A missing
    secret causes the DO to refuse every `/__internal/close` call with
    403; the `closed_at` fallback still works, so the admin close takes
    effect on the DO's next heartbeat even then.

18. **Packets are not persisted server-side.** The importer in `src/import/`
    parses in the browser and hands results to the host's local queue (see the
    Card C notes above). Nothing crosses the wire today, so
    `GET /api/admin/packets` returns the empty list with a `note` explaining
    the state and `POST /api/admin/packets/:id/remove` returns 404 for the same
    reason. If packet sharing is ever moved server-side, these two endpoints
    are the hook the admin dashboard will consume.

19. **CLOSED (2026-11-17).** A new `tournament_attempts` table (migration
    `0003_tournament_attempts.sql`) stores one row per resolved tossup or
    bonus part per player, which the client now POSTs through
    `/api/tournaments/:id/attempts`. The scoreboard at
    `/api/tournaments/:id/scoreboard` sums `points + restitution_delta`
    per player. When the admin accepts a protest, the resolve endpoint
    finds the matching attempt, computes the correct-point target using
    the owned `scoreTossup`/`scoreBonusPart` from `src/engine/scoring.ts`
    (the Worker imports them across the src/workers boundary intentionally
    so there is only one copy of the scoring rules), and writes
    `restitution_delta` onto the row. The admin Protests tab surfaces the
    delta. Live scoreboard renders in `TournamentDetail` whenever the
    tournament is running or finished.

20. **Admin dashboard is a hidden route, not a tab.** Per the task brief the
    five-tab bar is unchanged. Admins open the dashboard from a link in the
    Settings "Account" block or with keyboard shortcut `A`; non-admins never
    see the link, the shortcut no-ops for them, and the admin keyboard binding
    is omitted from the `?` help card so it does not advertise a dead key.

## Theme picker (visual skins keyed to public-domain paintings)

21. **Byte source is Wikipedia's Special:FilePath, not Commons' thumbnail
    server.** Commons' upload cluster persistently 429'd this IP for the
    smaller plates we needed, even after multi-minute cooldowns, so the
    Fragonard and Byrne fetches stayed broken on the original pipeline.
    The licence check still goes through the Commons imageinfo API (every
    file verified "Public domain"); the actual bytes come from
    `en.wikipedia.org/wiki/Special:FilePath/<filename>?width=N`, which
    rides a separate cache layer and returned every image we asked for.
    The file is the same file either way.

22. **Two paintings were swapped from what the task brief named**, both
    because the brief-named source files were specifically being
    throttled by Wikimedia's cache for this IP:
    - `literature`: brief asked for Fragonard's *The Reader* (c. 1770)
      via `File:Fragonard, The Reader.jpg`. That thumbnail returned 429
      for every retry; swapped to `File:Jean-Honoré Fragonard 011.jpg`,
      the Yorck Project's catalog of Fragonard which is the same
      "young woman absorbed in a book" mood and is likewise Public
      domain on Commons.
    - `math`: brief asked for a plate from Byrne's 1847 *Elements*.
      `File:Byrne-Euclid-page-1.jpg` did not exist and the full-text
      scans only exist as PDFs; swapped to
      `File:Byrne Euclid title page image.svg`, the Commons vector of
      the 1847 title page. Rasterised to a 3840x4624 PNG at fetch time.
      The underlying text is 1847 and PD; the vector is user-released
      as PD on Commons.

23. **Byrne theme ships as `math.png`, not `math.jpg`.** The Byrne source
    is a vector, so a PNG raster is the lossless form. The fetch script
    records the extension per theme in its `SOURCES` map and
    `ThemeBackdrop.THEME_VISUALS` references `/themes/math.png`
    accordingly.

## Category tags + public profiles

Per-category stats are server-side for signed-in users (migration
`0010_category_stats.sql`, module `workers/room/profile.ts`). The client
uploads its existing AttemptEvent log to `POST /api/stats/attempts`
(`src/profile.ts` → `useStatsSync`, on sign-in, every minute and when the tab
is hidden); only id, time, mode, category, buzz/power word indexes, directive
and points are sent, never answer or question text. The server dedupes on the
event id and recomputes `user_category_stats` for the categories a batch
touched.

Tag rules (computed on the server, constants at the top of `profile.ts`):

- A player **qualifies** in a category with **20+ questions heard** there and
  either **60%+ accuracy** or (over 20+ tossups) a **20%+ power rate**
  (powers / tossups heard).
- **Philosopher** = qualifies in both Fine Arts *and* Philosophy. One tag each
  for the other categories: Bard (Literature), Chronicler (History),
  Alchemist (Science), Oracle (Mythology), Theologian (Religion),
  Cartographer (Geography), Analyst (Social Science), Herald (Current
  Events), Savant (Other Academic), Trendsetter (Pop Culture).
  **Polymath** = qualifies in 5+ categories.
- **`#1 in <category>`** = the single non-banned player with 20+ heard and
  the highest accuracy + power rate there (ties: more heard, then lower id).

Tags show on the leaderboard, in rooms and H2H matches (the Worker resolves
the session on the websocket upgrade and passes the account id to the Room DO
as `x-qb-user-id`, so `PlayerView.userId` is set for signed-in players), and on
the profile.

Profiles are public at `GET /api/profile/:userId` (nickname, join date,
ELO/rank, tags, per-category accuracy / power rate / buzz point, recent
attempts and Quick Play results; no role, ban state or answer text) and in
the app at the hash route **`/#/u/<id>`**, which opens over whatever tab is
showing. "Your profile" is in Settings → Account; any linked player name opens
theirs.

Not counted yet: multiplayer room buzzes (the Room DO resolves them but does
not write `stat_attempts`), and events logged on a device before signing in
are attributed to whichever account signs in there first.

### Forum (planned, not built)

A forum is planned for later. It should link post authors to `/#/u/<id>`
(the `url` field of `/api/profile/:userId`) and can reuse `GET /api/tags` to
show tags next to author names. Nothing forum-specific exists yet.

## Bots (AI opponents + leaderboard population)

- **Accounts.** 126 bot users (`role = 'bot'`, `pw_hash = '!'` so nobody can sign in as one) are seeded by `migrations/0011_bots.sql` from `workers/room/botRoster.ts`. `bots.test.ts` checks the two stay in sync. Their names are niche history, art, science and music references, and their ELOs span Serf to Baron, so the leaderboard and ELO chart are populated. The upper tiers are left open for humans. Bots are not flagged in the UI or in the room wire format.
- **First admin.** `countUsers` ignores bots, so on a fresh database the first human still becomes admin.
- **Skill model** (`bots.ts`): no LLM. A bot's level (1-5) comes from its ELO. When each question starts, the room decides whether the bot knows it and how far into the question it buzzes (a stronger bot buzzes earlier and knows more), or whether it negs on a guess. The Room DO alarm carries out the plan: a buzz, then an answer about 1-2.5 s later.
- **Quick Play:** after `BOT_BACKFILL_MS` (12 s) alone in the public queue, the status poll pairs the player with a free bot near their ELO. The match is rated like any public match, and the bot's ELO moves too.
- **Tournaments.** A TD can add bots to an open tournament before seeding (`POST /api/tournaments/:id/bracket/bots`). Bot-vs-bot bracket matches are decided on the spot by true strength (`botBrackets.ts`). A human-vs-bot match is played in a match room, and a participant can't self-report a win over a bot.
- **Gauntlet.** `POST /api/tournaments/gauntlet` builds a solo 8-player bracket: the player plus 7 bots, weakest first.
- **Activity.** A cron (`[triggers]` in `wrangler.toml`, prod only, since qa/prev/dev share the database) runs every 10 minutes. Each tick plays 4 simulated bot-vs-bot rated matches. Outcomes use each bot's seeded "true" ELO, so ratings drift around it rather than random-walking away. Test locally with `wrangler dev --test-scheduled`, then `curl "localhost:<port>/__scheduled?cron=*/10+*+*+*+*"`.
- **Always under the top human; God is human-only.** `ensureBotCeiling` (botStore.ts) runs before leaderboard, rating and profile reads, after a match room reports a result, and in the cron. If any bot has reached the top human's ELO, it rescales the whole bot field (order and spread kept) so the best bot sits 5 below the top human.
- **Practice** (`botPractice.ts`, migration `0020_bot_practice_backfill.sql`). Bots log solo practice the way people do, so a bot's public profile has per-category stats, category tags and recent activity like a human's. The generator is pure and seeded: each bot has a stable persona from its **username** (ids differ between databases): a US time zone, a daily practice chance `pDay` = 0.25 + 0.3 x clamp((wins + losses) / 40, 0.35, 1.6), capped 0.3-0.75, and per-category skill on top of its bots.ts level (pKnow, buzz depth, neg rate): 1-3 strong categories (+0.12..0.26 pKnow, earlier buzz; the roster theme's category 75% of the time) and 1-3 weak ones (-0.12..0.28, more negs), weighted by the standard packet share. On a practice day: 1-3 sessions (weekdays 15:30-22:30 local, weekends 10:00-22:00), each 5-15 tossups or 2-4 bonuses (20%), 35% of them a single-category drill. Events are ordinary AttemptEvents (QB Reader-style 24-hex question ids, `${id}-${ms}` / `${id}-${part}-${ms}` event ids, scored by `scoreTossup` / `scoreBonusPart`) and go through `toStatAttempt` + `ProfileStore.recordAttempts`, the upload path, so every stat and tag derives the same way.
  - **Cron:** each tick records every session that *ended* in the 10-minute slot that just closed (clock-aligned, so a re-fired tick inserts nothing new), capped at `BOT_PRACTICE_MAX_PER_TICK` = 8 bots (2 D1 statements each; the rest of the cron uses ~30 of the free plan's 50 queries per invocation, and the schedule peaks at 7 bots per slot). Measured over a week of ticks: ~0.65 bots per tick on average (max 7, none for ~2/3 of ticks, mostly US evenings), **~925 stat_attempts rows/day** in total, ~7 tossups per bot per day. Each bot with a session costs 2 D1 statements (insert + aggregate recompute over its rows in the touched categories). Chosen instead of a flat ~20 bots per tick, which would be ~14k rows/day and ~115 tossups per bot per day, around the clock.
  - **Backfill:** `0020` holds the same schedule from each bot's join date (0011's `created_at`) or 60 days back, whichever is later, up to 2026-12-01. It shifts the history forward by whole days to the time it runs (local hours stay put), so it ends near deploy time. 18,142 rows for 117 of the 126 bots (bots who joined in the last day or two have none yet); about 450 KB. Regenerate with `npx vite-node scripts/gen-bot-practice.ts`; `botPractice.test.ts` checks the file matches. The test harness applies every migration, so each test D1 now starts with that history (~0.35 s per database).
  - Bots now compete for **`#1 in <category>`** on equal terms (no role check), and a strong bot's numbers in its best categories are high.
- **Secrecy.** Only the admin dashboard knows a bot is a bot: `is_bot` on the admin user list, shown as an "AI player" badge with no role picker. Public endpoints, profiles and the room wire format never say so, and in-room bot player ids are random UUIDs like any browser's.

## Chat (lobby, DMs, friends, room chat, moderation)

Signed-in members can chat in one global **lobby**, in **DMs**, and inside **rooms / Quick Play / bracket matches**. They can also add **friends**.

**Where things live**
- Shared contract: `workers/room/chatTypes.ts` (views, hub events, `ChatStore`). Room-chat wire types: `protocol.ts`.
- Rules: `chatFilter.ts` (masking/blocking), `chatPolicy.ts` (mute, 24h gate, rate limits, reason text; also imported by the client).
- Storage + REST: `chatStore.ts`, `chatApi.ts` (`/api/chat/*`), `chatAdmin.ts` (`/api/admin/chat/*`). Migration `0013_chat.sql`.
- Live delivery: the `ChatHub` Durable Object (`chatHub.ts`, binding `CHAT_HUB`, DO migration tag `v2`) handles the lobby, DMs, friend presence, deletes and mutes over hibernatable websockets at `/api/chat/ws`. Room chat rides the existing Room DO socket (`roomChat.ts`).
- Bots: `botChat.ts` (line bank, ~50/50 burn vs friendly persona per bot) and `botLobby.ts` (rare lobby posts from the cron).
- Client: `src/chat/**` (Chat tab, bubble, room panel, settings). Admin moderation: `src/screens/admin/Chat.tsx`.

**Rules**
- Every send runs, in order: signed in → mute / 24h account-age gate (lobby and room only; DMs and friend requests work right away; admins exempt) → room question lock → `filterMessage` → rate limit (5 per 10s, 30 per min, no repeats within 30s, counted across all surfaces) → insert.
- Filter: swears keep only their first letter (`f***`); slurs and explicit terms reject the whole message. Quizbowl answerlines are allowlisted by leaving ambiguous words off the lists (Moby-Dick, Hooker, Gay-Lussac, retarded potential). Links are allowed; the client shows a "You're leaving Quizbowl Trainer" confirm.
- 500 characters max. Bodies are always rendered as text, never HTML.
- Room chat is locked while a question is read or a buzz is open. That's always the case in matches; the host of a casual room (first signed-in joiner) can toggle it.
- DMs: friends DM directly. Anyone else starts a **message request** (the requester can send at most 3 messages until it's accepted). "Who can message me: Everyone / Nobody" is in Settings.
- Blocks are silent. They hide the other person's lobby/room messages both ways, end any friendship, and turn later DMs into *shadow* messages that only the sender sees.
- Reports: one per user per message. A message with 3 distinct reporters is auto-hidden until an admin acts. Admins can dismiss, delete, mute (1h / 24h / 7d / permanent, across all surfaces) and browse any DM thread.
- Retention (cron): room chat 7 days, lobby and DMs 90 days. Messages with an open report, or resolved less than 90 days ago, are kept.

**Bots must stay undetectable.** No non-admin response carries a role. A friend request or DM to a bot is stored as suppressed and never delivered, and the sender sees exactly what they'd see from a human who never answers (same as `dm_policy = 'nobody'`). `chatApi.test.ts` asserts byte-identical sender-visible responses for a bot, a silent human, a "nobody" user and a blocker. Bots chat only in matches they play (35% per event, max 5 per match, 1.5–5s delay, never while locked) and rarely in the lobby (60% per 10-min cron tick, only while a human is connected). They never reply to anyone.

**Local check**
```
npx wrangler d1 migrations apply qb-trainer-auth --local --persist-to .wrangler/state-e2e
npx wrangler dev --local --port <free port> --persist-to .wrangler/state-e2e   # needs INTERNAL_SECRET in .dev.vars
QB_API_TARGET=http://127.0.0.1:<that port> npm run dev
```
The first account on a fresh DB becomes admin. New accounts can't post in the lobby or rooms for 24h. To test that locally, backdate them with `wrangler d1 execute ... --command "UPDATE users SET created_at = created_at - 3*86400000 WHERE id = ..."`.

## Teams, group chats and the Terms gate

**Teams.** Players can pick a team (school or club) at signup or later in Settings. One team per person, and it's optional. "My team isn't listed" creates a `teams` row with `status = 'pending'` plus `users.team_request_id`. The admin dashboard's **Teams** tab can approve it, reject it, merge it into an existing team, or rename an approved team. The picker only lists approved teams. Team names, cities and regions go through `chatFilter`. Teams are public: they show on profiles and the leaderboard.
- Code: `workers/room/teams.ts` + `teamCore.ts` (API), `src/teams.ts` + `src/TeamPicker.tsx` (client), `src/screens/admin/Teams.tsx`. Migration `0015_teams_groups.sql`.
- **Bots:** 101 of the 126 bots are on 25 clearly fictional high schools (2–7 each). The rest have no team, like plenty of humans. Generated from `workers/room/botTeams.ts` into `0016_bot_teams.sql` with `npx vite-node scripts/gen-bot-teams.ts`. These teams are ordinary approved teams: they appear in the picker, and every team code path is the same for bots and humans.

**Group chats** (`/api/chat/groups*`, channel `group:<id>`): the creator is the owner, groups hold up to 12 people, and you can only add **friends**. Bots never accept friend requests, so they can never be added. The owner can rename, add and remove members; anyone can leave. When the owner leaves, ownership passes to the longest-standing member, and the last person out deletes the group. Groups follow DM rules (no 24h gate) plus the filter, rate limits, blocks, reports and admin browsing. Retention is 90 days.

**Team chat** (channel `team:<id>`): built in for every approved team. Its members are whoever has `users.team_id = id`, bots included, though bots never post. It's pinned at the top of Messages.

**In-match team channel** (`room:<CODE>:<side>`): in bracket matches, a Room | Team toggle (shown when your side has 2+ players) sends `{t:'teamChat'}` only to your side's sockets. It's closed while a question is read, same as room chat.

**Terms gate:** every post on every surface, and every friend request, needs `users.tos_version === TOS_VERSION`. Otherwise it's refused with reason `terms` ("Accept the updated Terms of Service to chat."), and the composer offers "Review & accept". Bots are exempt.

## SEO

- **One config:** `seo.config.ts` holds `SITE_ORIGIN`, the OG image details and the static page list (slug, title, description, footer label). The `qb-seo-pages` plugin in `vite.config.ts` fills `%SITE_ORIGIN%` and the `<noscript>` page links in `index.html`, renders `seo/layout.html` + `seo/pages/<slug>.html` (styled by `seo/site.css`) into `dist/<slug>.html`, and writes `dist/sitemap.xml` (lastmod = build date) and `dist/robots.txt`. Cloudflare Pages serves `dist/<slug>.html` at the clean URL `/<slug>`. `npm run dev` serves the same pages at `/<slug>`.
- **Build checks:** a page whose description is over 160 characters, that has more or fewer than one `<h1>`, or whose layout uses an unknown `{{placeholder}}` fails the build.
- **Service worker:** the page slugs are injected into `sw.js` at build, so navigations to those paths (and to files such as `/robots.txt`) go network-first to the real document, then the cache, then the app shell. Adding a page to `SEO_PAGES` keeps the worker in step.
- **Adding a page:** add an entry to `SEO_PAGES`, write `seo/pages/<slug>.html` (one `<h1>`, plain HTML, no scripts), rebuild. Copy rules: describe only what the app really does; no mention of computer opponents, no player counts or popularity claims, no testimonials, no email addresses.
- **Changing the domain:** edit `SITE_ORIGIN` (no trailing slash) and rebuild/redeploy. Canonicals, `og:url`, JSON-LD, the sitemap and `robots.txt` all follow. Nothing else hard-codes the origin, and the OG image carries no domain.
- **OG image:** `python scripts/make-og-image.py` (from `web/`, needs Pillow) rewrites `public/og-image.png` (1200x630) from the palette and `public/icons/icon-512.png`. It tries Century Gothic / Futura / Questrial and Lora / Georgia, then common Linux fonts, then Pillow's built-in font. Commit the regenerated PNG.
- **Search Console (owner steps):**
  1. In Google Search Console, add a **URL-prefix** property for the live origin (`https://qb-trainer.pages.dev/`). A `*.pages.dev` host cannot take a DNS (Domain) property, so verify with the **HTML tag** method: add the `<meta name="google-site-verification" ...>` tag to the `<head>` of `index.html`, deploy, then click Verify. (On a custom domain, a Domain property with a DNS TXT record is better.)
  2. Sitemaps → submit `sitemap.xml`.
  3. URL Inspection → request indexing for `/` and the five pages.
  4. Optionally do the same in Bing Webmaster Tools (it can import the property from Search Console).
  5. After moving to a new domain, add a property for it, resubmit the sitemap, and keep the old origin redirecting to the new one.

## Analytics

**Admin → Analytics tab** (`src/screens/admin/Analytics.tsx`, `GET /api/admin/analytics?days=7|30|90&bots=0|1[&fresh=1]` in `workers/room/analytics.ts`, admin-only). It's computed from D1 tables that already exist. No new event log. Day buckets are UTC days. Humans only by default (`users.role != 'bot'`). "Include bots" sends `bots=1`.

**By minute.** The range picker also offers **Last hour** and **24 hours** (`?minutes=60|1440` instead of `days`). Same queries and the same report shape, bucketed by minute instead of by UTC day: every `*PerDay` series and `range.dayStarts` hold one entry per bucket, and `range.unit` / `range.bucketMs` say which. Differences in a minute view:
- The second "active" series is users active in the trailing 15 minutes (`range.trailing`), not WAU.
- Retention is not computed (cohorts of 0) and its tiles are hidden; it is a days-after-signup measure.
- Axis ticks show local clock time (HH:MM). Day views keep UTC M/D.
- Cached for 30 seconds instead of 5 minutes, under its own key, and the open view reloads itself every minute.
- `days` and `minutes` together, or any other minute count, is a 400.

- **Users & growth:** total accounts; sign-ups per day; DAU and WAU (trailing 7 days); D1/D7 retention; Terms acceptance; team requests.
  - "Active" means any of these that day: a practice attempt (`stat_attempts.at`), a chat message, a Quick Play match, or a tournament attempt.
  - D1/D7 retention: of accounts that signed up in the range at least N days ago, the share active exactly N UTC days after their sign-up day.
  - Terms acceptance: current vs outdated vs never, plus accepted in range.
  - Team requests: `teams.requested_by` set, created in range, by status, plus pending now.
- **Play activity:** tossups answered per day; accuracy, power and neg rates; average buzz depth on correct buzzes (`buzz_permille`); top 10 categories; Quick Play matches per day; rooms opened per day; tournament (bracket) matches finished per day.
  - A match counts as human when at least one entrant is human.
- **Chat & safety:** messages per day by surface (lobby, room, dm, group, team); reports opened and resolved per day; resolution mix; open reports now; muted now.
- **Not measured** (listed in the tab too):
  - Page views and visitors: these come from Cloudflare Web Analytics, below.
  - Guest activity: guests upload nothing.
  - Mutes over time: only the current `chat_muted_until` is stored, so muted-by-report resolutions are counted instead.
  - Rooms by human/bot: `live_rooms` has no owner, so that series ignores the toggle and includes match rooms.
  - Session length.

**Speed:**
- All ~17 queries go in one `db.batch([...])` round trip. Each one filters an indexed timestamp range and groups by day in SQL. Migration `0019_analytics_indexes.sql` adds those indexes. 0017/0018 belong to other branches.
- The finished JSON is cached in `caches.default` under a synthetic key per (days, bots) for 5 minutes (per (minutes, bots) for 30 seconds). The response header `X-Analytics-Cache: hit|miss` says which. The admin check runs before the cache lookup.
- Refresh sends `fresh=1`, which recomputes and overwrites the cache.
- The client paints skeleton tiles at once and keeps the last result per (range, bots) in memory, so switching 7/30/90 back and forth needs no new request.

**Cloudflare Web Analytics (page views):**
- `vite.config.ts` (`cfBeacon`) adds Cloudflare's beacon `<script>` to `index.html` only when the build-time env var `VITE_CF_BEACON_TOKEN` is set. With no token there's no script, so local dev loads no tracker. This beacon is the only third-party analytics allowed.
- To get the token:
  1. In the Cloudflare dashboard, go to **Analytics & Logs → Web Analytics → Add a site**.
  2. Enter the Pages hostname. Choose the manual JS snippet, not automatic setup, so the beacon isn't injected twice.
  3. Copy the `token` value from the snippet's `data-cf-beacon='{"token": "..."}'`.
  4. In the Pages project, go to **Settings → Environment variables (Production)** and add `VITE_CF_BEACON_TOKEN=<token>`.
  5. Redeploy. The token is public by design (it ships in the page), so it isn't a secret.
- The tab's "Page views (Cloudflare)" card links to `https://dash.cloudflare.com/?to=/:account/web-analytics`.

## Learn tools, account sync and achievements (PR 1, feat/pr1-learn)

**Account sync.** Migration `0017_user_data.sql` adds `user_data(user_id, kind, key, value JSON, updated_at)` and `achievements(user_id, achievement_id, unlocked_at)`. `workers/room/userData.ts` serves `GET/POST /api/me/data/:kind` (list / batch upsert) and `PUT/DELETE /api/me/data/:kind/:key`, signed-in only. Kinds are an allowlist with caps (`KIND_LIMITS`: notes, folders, flashcards, plan, prep; items per kind, bytes per item, bytes per kind). Writes are last-write-wins on the client's `updatedAt` (clamped to the server clock). The client store `src/userData.ts` keeps everything in guarded localStorage; signed-in writes are mirrored to the server; on sign-in guest data is uploaded and both sides are merged LWW (deletes are kept as tombstones until the server has them); on sign-out the device copy is cleared. Rows are private to the owner and never shown to anyone else, so `chatFilter` does not apply.

**Learn tab → Study tools** (`src/learn/tools/`, pure logic in `src/learn/{clues,flashcards,notes,plans}.ts`): Missed Clues (neg = the clue being read at the buzz; late correct buzz = the clue before the one that got it; miss = the last clue before the giveaway), Flashcards (Leitner boxes; sources: missed clues, starred, folders; starred/folder cards move to harder clues as they climb), Answer Notes (keyed by the main answer; shown under the answer in the tossup reveal), Question Folders (save from the tossup reveal, play a folder), Weekly Plan (Monday-UTC weeks), Tournament Prep (date + level → daily set weighted by standard packet share × miss rate). Sets play through `PracticeSet`, which drives `Tossup` via `TossupSource`. The only change to `Tossup.tsx` is mounting `RevealExtras` once a tossup resolves.

**Own profile trackers** (`src/learn/trackers.ts`, `ProfileTrackers.tsx`): Neg Check, Buzz Tracker and Gap Finder read this device's attempt log only and render only when you view your own profile. Gap Finder uses packets imported through Practice → Import (the shared `/api/packets` store).

**Achievements** (`workers/room/achievements.ts`): one pure rule over server-side stats (heard, correct, powers, best day streak from `stat_attempts`, categories played/strong, rated wins, Quick Play wins). It runs identically for every account, bots included, with no role check. First-unlock times are written to the `achievements` table on read. **Visibility:** `GET /api/profile/:id` (and the Profile screen for anyone else's profile) returns only the public achievements, `PUBLIC_ACHIEVEMENTS` = those built on match results (`ratedWins`, `quickPlayWins`), whose inputs every account has on equal terms. Practice-stat achievements (heard, correct, powers, streak, categories) come from synced `stat_attempts`; bots write those too now (see Bots → Practice), but at a schedule-driven volume rather than a person's, so they stay owner-only; they appear only on your own profile, via `GET /api/me/achievements` (signed-in owner). Same filter (`publicAchievements`) for every account, no role check. When adding an achievement, put it in `PUBLIC_ACHIEVEMENT_STATS` only if every account, bots included, can earn it the same way. Settings → Theme has the "Achievement style" choice: icons or kanji-style glyphs (百 千 萬 …).

## Play & cosmetics (AI Rival, Challenge, Moderator, Cosmetics, Layout)

- **AI Rival** (`src/rival/`, Practice home): a practice AI (personas Pilot / Spark / Sage, always labelled AI) that hears the same tossup. It reuses the bot skill model through `planBuzzWith` in `workers/room/bots.ts`, with a profile built from *your* form: chance of knowing = your recent accuracy plus a small edge, buzz point = your typical correct-buzz depth minus a small lead (`model.ts`; recent rounds weigh most, your overall practice log seeds it). Round rules (first buzz, -5 for a neg mid-question, the other side hears the rest, 10/0 at the end) are a pure reducer in `match.ts`. Not an account: no ratings, leaderboard, Quick Play or bot roster names. Scores stay in localStorage (`qbt.rival.v1`); rival rounds are not written to the attempt log.
- **Challenge** (`src/challenge/`, `workers/room/challenges.ts` + `challengeCore.ts`, migration `0018_challenges_layout.sql`): play 3/5/10 tossups through the normal Tossup screen, send the same snapshot to an accepted friend, they play it, and both see a per-tossup comparison (more points wins a tossup; equal points go to the earlier buzz). Signed in, friends only, current Terms required to send (same `terms` refusal as chat), max 20 sends per 24 h. Set text goes through `chatFilter` in chunks (swears masked, blocked terms refuse the set). Results are numbers only, and the other side's results stay hidden until you have played. Nothing reads `users.role`; `challenges.test.ts` checks that a bot friend and a silent human friend produce identical sender responses. The hub sends `{t:'challenges'}`; ChatProvider re-broadcasts it as the window event `qbt:challenges`, which refreshes the "your turn" badge on the Practice card.
- **Moderator** (`src/moderator/`): reads QB Reader tossups (and optional bonuses) to a room in large text, word by word or as a paragraph, with a scoreboard for 1-12 teams or players (+15/+10/-5, bonus +10 up to 30 per tossup) and exact undo (totals are derived from an action log). Keys are listed on the screen. Local only (`qbt.moderator.v1`).
- **Cosmetics** (`src/cosmetics/`, Settings → Cosmetics, all off by default, `qbt.cosmetics.v1`): backdrops Stars / Bokeh / Waves (one canvas, ~24 fps, DPR capped at 1.5, paused while the tab is hidden) and Aurora / Grid (CSS); buzz effects (confetti on a power, glow on a ten, shake on a neg); reading style (question font from faces already loaded, follow-cursor band, drop cap), applied as data attributes on `<html>`. Under prefers-reduced-motion nothing animates.
- **Layout** (`src/layout/`, Settings → Layout, plus "Customize this page" on Practice home): reorder (drag handle, Up/Down on the focused handle, arrow buttons) and hide cards on Practice home and your own profile. Saved to the account via `GET/PUT /api/me/layout` (`workers/room/layout.ts`, table `user_layout`) and in localStorage for guests; a guest layout is uploaded on first sign-in if the account has none. Card ids live in `src/layout/cards.ts`; a new card shows up in its default slot in saved layouts. Practice home cards: every mode (including Lightning, First Lines, Coach Mode, Fast Calculations), Research, Your numbers, Drilling. Profile cards: head, Achievements, By category, Trackers (owner only), Recent activity.
- **Practice-home shortcuts** (must stay unique): T B R E V O I, L Lightning, F First Lines, C Coach Mode, M Fast Calculations, H Challenge, D Moderator; global 1-7, A (admin), ?. Listed in the `?` card in `App.tsx`.
