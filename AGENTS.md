## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues on alexisNorthcoders/snake-colyseus, using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five default labels: needs-triage, needs-info, ready-for-agent, ready-for-human and wontfix. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Adding a snake to the roster

A snake is two JSON files, and no code:

- its brain, `src/bots/brains/<file>.json`, in the brain format (`Brain` in `src/bots/brain.ts`)
- its entry, `src/bots/entries/<file>.json`, by convention named after its id: `{ "id", "name", "personality"?, "generation", "method", "rating"?, "brain": "<file>.json" }`, where `brain` names the file in `brains/`. `rating` (0 to 4000) is set by hand when a bot is promoted: only rated entries can be Stand-ins, and the rookie is rated 1200 in code

`loadRoster` (`src/bots/roster.ts`) reads them at start-up, after the rookie and in the order of the entries' file names, and skips any it can't use with a logged error (fields it doesn't know only get a warning). `tsconfig.json` includes both folders, so the build ships them. It's a change under `src/bots/`, so bump `engineVersion` (below): a patch, as it adds no export.

## Reporting vs-bot rounds

A private vs-bot room reports each round that reaches play to go-server: `POST <API_URL>/bot-results` with `Authorization: Bearer <BOT_RESULTS_SECRET>` and `{ resultId, botId, mode, delay, outcome }` (`outcome` from the bot's side: `win`, `loss` or `draw`; a human leaving mid-round is a bot win; leaving in the lobby or countdown reports nothing; public rooms never report). See `src/botResults.ts`.

- `API_URL` defaults to `http://localhost:8080`. `BOT_RESULTS_SECRET` has no default: without it nothing is sent, and start-up logs that once. `ecosystem.config.cjs` passes both to production.
- Fire and forget, 3 s timeout, no retries: a failure is logged with the result and dropped, and never affects the room.

## Reporting Accounts' rounds

Every round that reached play with an Account in it goes to go-server: `POST <API_URL>/rounds`, with the same `BOT_RESULTS_SECRET`, from `snake` rooms (public and vs-bot), `ranked` and `campaign` ones. It's what an Account's record, and later achievements and coins, are counted from. See `src/rounds.ts`; go-server's README has the format.

- `onJoin` checks the join option `token` once with `verifyAccount`, and nothing waits for the answer but the report. No token, a bad one or go-server being down makes the player a Guest for that room.
- The Account id is server-only (`SnakeRoom.accountIds`): never put it in the synced state, a Board or a message to other clients.
- The winner's result is `win` and everyone else's `loss`; with no winner it's a `draw`. Leaving mid-round is a `loss` (death `left`, unless the snake had died already), except from a campaign game already passed. In Ranked, so is leaving in the countdown.
- An Account in two seats of one room gets the worse one; the other goes in as a Guest.
- `roundId` makes a repeat safe, so it's retried with backoff (`src/deliver.ts`, shared with Ranked results). A 404 is an old go-server: logged once and dropped.
- Exhibitions seat no Account, so they send nothing.

## Tagging the engine and bots

Other repos install the package from GitHub at a tag (`github:alexisNorthcoders/snake-colyseus#engine-vX.Y.Z`) and import `snake-colyseus/engine` and `snake-colyseus/bots`. npm's `prepare` hook builds both on install; `build/` is never committed. Both share the one `engine-vX.Y.Z` tag series.

The next tag's version is `engineVersion` in `package.json`. Bump it in your PR whenever anything under `src/engine/` or `src/bots/` changes:

- **major**: a rules change (`RULES_VERSION` bumped) or a breaking API change
- **minor**: an added export
- **patch**: a fix that changes neither

Once the PR is merged, CI (`.github/workflows/tag-engine.yml`) tags that `master` commit `engine-v<engineVersion>`. If the tag already exists it does nothing, so a merge that doesn't bump it cuts no tag. On pull requests, `.github/workflows/engine-version.yml` fails if engine or bots files changed but `engineVersion` didn't, and says what to bump it to.

Never tag by hand, and never tag a branch: CI owns the tags. See them at https://github.com/alexisNorthcoders/snake-colyseus/tags, or with `git fetch --tags && git tag --list 'engine-v*' --sort=-v:refname`.

## Casual Stand-in

In a public casual `snake` room, a Start message from a lone human (exactly one non-bot Player, no bot seated, lobby phase) seats the rookie as a **Stand-in** with `seatBot` before the countdown, in Timed and Endless. The countdown then locks the room, so nobody joins after. With two or more humans no bot is seated. A vs-bot room already has its bot, and Ranked and Exhibition rooms never start on request, so they are unchanged. With one bot seated the round reports to `/bot-results` as usual. No change under `src/bots/`, so no `engineVersion` bump.

## Ranked matches

The `ranked` room (`src/rooms/RankedRoom.ts`) is the Ranked queue: Accounts only (`onAuth` checks `options.token` with go-server's `/verify-token`), timed at the default speed, 2 seats, never started by a Start message. After `gameConfig.standInWaitMs` (20 s) with one Account seated, the rated roster bot closest to the Account's Rating (read from go-server's `/rating`; 1500 if unreachable) sits down as the Stand-in. Its round also reports to `/bot-results`. At the end it reports to `POST <API_URL>/ranked-results` (same `BOT_RESULTS_SECRET`), retrying with backoff, then sends each client a `ratingUpdate` message with go-server's answer. See `src/rankedResults.ts`. Its Stand-in choice (`standInFor`, `ROOKIE_RATING`) is a new export from `src/bots/`, so `engineVersion` got a minor bump.

## Exhibitions

The `exhibition` room (`src/rooms/ExhibitionRoom.ts`) plays two roster snakes against each other while the creator watches as a Spectator: `create("exhibition", { botA, botB, mode?, speed?, botReactionTicks?, seed?, botThoughts? })`. It runs `SnakeRoom`'s set-up with the mode, speed, seed and reaction delay (never with `vsBot`), then seats `botA` and `botB` in that order, each falling back to the rookie when the id is missing or unknown. A mirror match is allowed. Each seat has fixed colours, and both bots keep their roster names.

Anyone holding the room id can `joinById` as a Spectator, in the lobby or mid-round, up to 16 clients; the last one leaving disposes the room. The room is private (`setPrivate`) rather than locked, so `join` and `joinOrCreate` never land in it while `joinById` still works: the countdown's lock is the protected `locksOnStart` flag, false here. Locking is what keeps a human out of a vs-bot room, and an exhibition never seats a human, so that invariant still holds.

A Spectator is a client with no Player: joining adds no snake and starts the countdown (a no-op once the lobby is over). Start (`startsOnRequest` is false), move, new-player and colour messages from a Spectator do nothing. The round ends on the engine's rules with a normal `gameOver`. `reportsBotRounds` is false, so nothing goes to `/bot-results` or `/ranked-results`. The app defines `exhibition` with no `filterBy`.

With `botThoughts: true` every Spectator, including one who joins mid-round, gets **Thoughts** for each live seat, as in a vs-bot room below. Only `true` counts. `ExhibitionRoom` sets `sendsBotThoughts` from this option itself, never through `vsBot`.

## The campaign

The `campaign` room (`src/rooms/CampaignRoom.ts`) plays one **campaign game**: `create("campaign", { game: "doormat-1", token?, boards? })`. One person and the game's bots if it has any; the room is locked at creation and starts on the player's Start message. An unknown game is refused with a 404. Every other option is ignored, the seed too: a client could pick a lucky one.

- The games are data, `src/campaign/games.json`, in playing order, and `GET /campaign` lists them as they are. A new one needs no code: `{ id, map, name, speed, board?, bot?, bots?, seconds?, food?, hunger?, noLeftTurns?, light?, stars }`. `src/campaign/index.ts` says what each field means.
- The maps are `src/campaign/maps.json`, listed by `GET /campaign/maps`: `{ id, name, order, guests }`. Where `guests` is false the room asks go-server about the token in `onAuth`, as Ranked does, and refuses anyone but an Account with a 401 (`The Larder needs an account`). Which map a player has opened is the client's to work out.
- `board` names a file in `src/campaign/boards/`: text, one character a cell, explained in `src/campaign/boards.ts`; without one it's the open board. `test/CampaignBoards_test.ts` holds each to being fair: every cell in reach, no dead ends, clear floor ahead of each start. `npm run build` copies the folder, as `tsc` doesn't.
- `bot` is one roster bot as itself. `bots` is a list of `{ id, name?, skin? }`, for several or one dressed up: Gus on the Wigglewells is a Rookie in Gus's name and skin, and is reported as the `rookie` it is. Only the rookie plays on a board; the trained bots were never shown one.
- `hunger` (`{ hungerTicks, starveDrain, starveDrainTicks }`) starves snakes by those rules, on a clock too. `noLeftTurns` makes the server drop the player's turns to the left.
- `light` (`dusk`, `dark` or `pitch`) is how dark a client draws a game of the Dim. It's only a look: the Board still has everything, and the bots see and play as always. The Dim is on the open board, so its bots are the roster's own, Munch Max included.
- `stars` is what the first, second and third ask for: `length`, `score`, `eat` (of the game's `food`), `beat` (all its bots), `last` (alive after so many seconds) and `within` (seconds), all of which must hold on the same tick. Each asks for at least as much as the one before. `test/Campaign_test.ts` checks every game in the file.
- The first star passes the game. Play goes on until no star is left that can be won, the player crashes or the clock runs out, and a star once won stays. The bots are beaten when each is out while the player isn't, or has fewer points as the clock ends; a tie on points is not enough, whatever the lengths. Crashing together beats nobody.
- `state.campaign`, also on the Board (both absent in every other room): `{ game, stars, progress, target, beaten, ticks }`, and in a game without left turns `noLeftTurns: true` and `leftsDropped`, how many were dropped so far, and in a game in the dark `light`. `progress` is what the game counts (length, food eaten, whole seconds lasted, else points), `target` how much of it the next star asks for (0 when it asks for none), and `ticks` the ticks played. The clock is `ticksLeft`; without one it stays 0, as does the state's `tickLimit`.
- `gameOver` carries `game` and `stars` too. Its reason is `goal` when no star was left to win, `last-standing` when the player crashed (alone too), and `time-up`.
- The round goes to `/rounds` with kind `campaign`, `game` and `stars`, also from a player alone. A game that was passed is a `win`, also when the player crashed or left after that. Otherwise it's a loss, but a draw when a bot game ended level. Nothing goes to `/bot-results`.
- The goals live in the room, which ignores the engine's end of the round (the `judge` hook). What stands on the board and starving are the engine's (see "Maps in the engine").

## Maps in the engine

A game may have a `map` (`GameMap` in `src/engine/map.ts`): an id, a size, walls, pairs of wells and starts. Only campaign games have one. Without it everything plays as it did before maps: `test/EngineMap_test.ts` compares hashes of whole rounds, so `RULES_VERSION` stays 3, and the trained bots and recorded rounds still fit.

- Moving into a wall is a crash, cause `wall`, judged before anything else in that cell.
- A head that steps onto a well is out on its twin the same tick, going the same way, and crashes are judged there. It is never seen on the well it went down: body segments jump from the cell beside one well to its twin. Two heads that step onto one well meet on the twin; two that go down both ends of a pair at once pass each other.
- Treasure keeps off walls, wells and the four cells beside a well.
- The edges join up unless a wall stands there.
- `BotView.map` is there only on a map. The rookie then goes round walls and through wells, and keeps out of a gap with fewer than `lookAhead` (10) free cells while there's a better way. Without a map it plays exactly as before, as it's the gauntlet's yardstick.

## Bot Thoughts

A private vs-bot room sends **Thoughts** when asked: `create("snake", { vsBot: true, botId, botThoughts: true })`. Only `true` counts. `SnakeRoom` sets its protected `sendsBotThoughts` flag in the `vsBot` branch of `onCreate`; `ExhibitionRoom` sets it from its own option. Nothing else does.

- Each tick of play, for the live bot, every client gets `botThought`: `{ playerId, chose, confidence? }`. `chose` is `l`, `r`, `u` or `d`, as in a `move` message. `confidence` is `{ left, straight, right }` from `confidences`, relative to the bot's heading, and is left out for a scripted bot.
- It is broadcast at once, after the bot's turn and before the rules run, never with `afterNextPatch`, so the order is Thought, then `gameOver` if the round ended, then the patch. A bot that dies on a tick still sends that tick's Thought, and none after. A thinker that throws sends none.
- `RankedRoom` ignores every client option, so a Stand-in never sends Thoughts. `ExhibitionRoom` seats its bots outside the `vsBot` branch and sends Thoughts only when its own `botThoughts` option is `true`.
- `botThoughts` is not in `filterBy`, and Thoughts never change how a bot plays or what is reported to `/bot-results`.

## Boards

A client that joins with `boards: true` gets a **Board** after every simulation interval, in the
lobby too, until it leaves. Only `true` counts, and it's per client, so other clients in the room
are unaffected. It's for clients with no Colyseus schema decoder (the Unreal client, in
`~/Projects/snake-3d`).

- Sent with `client.sendBytes("board", …)`, so on the wire it's a `ROOM_DATA_BYTES` message
  (code 17), then the type `board`, then UTF-8 JSON.
- `{ phase, countdown, mode, tickMs, ticksLeft, boardSize, players: [{ id, name, isBot, skin, colours:
  { head, body, eyes }, snake: { x, y, direction: { x, y }, tail: [{ x, y }], isDead, score, size,
  hunger } }], food: [{ x, y, type }], campaign?, hungerTicks?, map? }`.
- `boardSize` is cells on a side, and the board wraps round at its edges. `tail` is in body order,
  the segment next to the head first. A segment can share the cell before it for one tick after
  eating.
- `map` is `{ id, walls: [{ x, y }], wells: [[{ x, y }, { x, y }]] }`, on a client's first Board only, and
  absent on the open board. On a map with wells two segments in a row can be far apart.
- `hungerTicks` is how long a snake can go without food, only where snakes starve.
- `skin` is the player's **Skin** id, as in the state (see "Skins"), empty when none.
- Built in `SnakeRoom.sendBoards`, from the state alone. No change under `src/engine/` or
  `src/bots/`, so no `engineVersion` bump.

## Skins

A player's **Skin** is a short id that clients draw the snake with. The clients own the list (the
Unreal client's six: `moss`, `coral`, `hoard`, `goblin`, `crystal`, `torch`); go-server stores a
player's choice in `/appearance`. See `src/rooms/skins.ts`.

- A client sends `skin` in its join options (or in the `newPlayer` message's `player`). `skinOf`
  keeps any id of go-server's shape (lowercase letters, digits and `-`, 1 to 32 characters,
  starting with a letter or digit), known or not, and turns anything else into `""`.
- `Player.skin` is synced (empty when none), and the Board carries it.
- A seated bot gets `botSkin(entry.id)`: the roster's named bots from a table, any other id from a
  hash of it over the six, so a bot always looks the same.
- It lives under `src/rooms/`, not the engine or bots, so no `engineVersion` bump. Phaser decodes
  the state by reflection, so a new field doesn't break it.
