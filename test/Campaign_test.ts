import assert from "assert";
import http from "http";
import { ColyseusTestServer, boot } from "@colyseus/testing";

import appConfig from "../src/app.config";
import { rosterListing } from "../src/bots";
import { CampaignGame, boardOf, botsOf, campaignGames, campaignMaps, canWinMore, lights, mapOf, progressOf, starsWon } from "../src/campaign";
import { foodScore, mulberry32 } from "../src/engine";
import { gameConfig } from "../src/gameConfig";
import { SnakeRoom } from "../src/rooms/SnakeRoom";
import { joinOptions, wait, waitForState } from "./helpers";

const until = async (condition: () => boolean) => {
  for (let i = 0; i < 300 && !condition(); i++) await wait(10);
  assert.ok(condition(), "condition never held");
};

describe("the campaign's games", () => {
  it("are six for each map, in the maps' order", () => {
    assert.deepStrictEqual(campaignMaps.map(({ id, order, guests }) => [id, order, guests]), [["doormat", 1, true], ["larder", 2, false], ["wigglewells", 3, false], ["dim", 4, false]]);
    assert.deepStrictEqual(campaignGames.map((game) => game.id), campaignMaps.flatMap(({ id }) => [1, 2, 3, 4, 5, 6].map((n) => `${id}-${n}`)));
  });

  for (const game of campaignGames) {
    it(`${game.id} makes sense`, () => {
      assert.match(game.id, /^[a-z0-9][a-z0-9-]{0,39}$/);
      assert.ok(game.speed >= gameConfig.minSpeed && game.speed <= gameConfig.maxSpeed && Number.isInteger(game.speed));
      assert.strictEqual(game.stars.length, 3);
      assert.strictEqual(mapOf(game).id, game.map);
      assert.strictEqual(game.id.replace(/-\d$/, ""), game.map);
      assert.strictEqual(boardOf(game)?.id, game.board);
      const bots = botsOf(game);
      assert.ok(!(game.bot && game.bots), "one way of naming its bots");
      bots.forEach(({ id }) => assert.ok(rosterListing().some((bot) => bot.id === id), `${id} is on the roster`));
      if (bots.length > 0) assert.ok(game.seconds > 0, "a game with a bot has a clock");
      if (game.botMisses !== undefined) assert.ok(bots.length > 0 && game.botMisses > 0 && game.botMisses < 0.5, "its bots miss some turns, and still play");
      // The trained bots were never shown a wall or a well.
      if (game.board) bots.forEach(({ id }) => assert.strictEqual(id, "rookie"));
      assert.ok(bots.length < (boardOf(game)?.starts.length ?? 4));
      assert.strictEqual(game.light !== undefined, game.map === "dim", "only the Dim is dark");
      if (game.light) assert.ok(lights.includes(game.light) && !game.board, "the dark is on the open board");
      if (game.noLeftTurns) assert.strictEqual(bots.length, 0, "the rule is the player's alone");
      const asks = game.stars.flatMap((star) => Object.keys(star));
      assert.strictEqual(asks.includes("beat"), bots.length > 0);
      assert.strictEqual(asks.includes("eat"), game.food !== undefined);
      const lasts = game.stars.flatMap((star) => star.last ?? []);
      if (lasts.length > 0) assert.ok(game.hunger && game.seconds === Math.max(...lasts), "lasting is against hunger, up to the clock");
      if (game.food !== undefined) assert.ok(game.food in foodScore);
      // Each star asks for at least what the one before did, so only the next one ever needs checking.
      game.stars.slice(1).forEach((star, i) => {
        const before = game.stars[i];
        for (const key of ["length", "score", "eat", "last"] as const) assert.ok((star[key] ?? 0) >= (before[key] ?? 0));
        assert.ok((star.within ?? Infinity) <= (before.within ?? Infinity));
        assert.ok(star.beat || !before.beat);
      });
    });
  }
});

describe("a game's stars", () => {
  const at = (over: object) => ({ length: 1, score: 0, eaten: 0, beaten: false, ticks: 1, ...over });
  const game = (stars: CampaignGame["stars"]): CampaignGame => ({ id: "g", map: "m", name: "G", speed: 6, stars });

  it("counts a star's last tick, and not the one after", () => {
    const quick = game([{ length: 15 }, { length: 15, within: 20 }, { length: 15, within: 12 }]);
    const won = (ticks: number) => starsWon(quick, 0, at({ length: 15, ticks }));
    assert.deepStrictEqual([72, 73, 120, 121].map(won), [3, 2, 2, 1]);
    assert.deepStrictEqual([canWinMore(quick, 2, 71), canWinMore(quick, 2, 72), canWinMore(quick, 0, 9999), canWinMore(quick, 3, 1)], [true, false, true, false]);
  });

  it("keeps a star, and needs everything a star names at once", () => {
    const beat = game([{ beat: true }, { beat: true, score: 400 }, { beat: true, score: 650 }]);
    assert.strictEqual(starsWon(beat, 0, at({ score: 900 })), 0);
    assert.strictEqual(starsWon(beat, 0, at({ score: 399, beaten: true })), 1);
    assert.strictEqual(starsWon(beat, 0, at({ score: 650, beaten: true })), 3);
    assert.strictEqual(starsWon(beat, 2, at({})), 2);
  });

  it("asks to last until a time", () => {
    const hungry = { ...game([{ last: 30 }, { last: 45 }, { last: 60 }]), seconds: 60 };
    assert.deepStrictEqual([179, 180, 269, 270, 360].map((ticks) => starsWon(hungry, 0, at({ ticks }))), [0, 1, 1, 2, 3]);
    assert.ok(canWinMore(hungry, 2, 300));
    assert.deepStrictEqual(progressOf(hungry, 1, at({ ticks: 185 })), { progress: 30, target: 45 });
  });

  it("says what it counts and how much the next star asks for", () => {
    const crowns = { ...game([{ eat: 5 }, { eat: 8 }, { eat: 11 }]), food: "chili" };
    assert.deepStrictEqual(progressOf(crowns, 1, at({ eaten: 6, score: 500 })), { progress: 6, target: 8 });
    assert.deepStrictEqual(progressOf(crowns, 3, at({ eaten: 11 })), { progress: 11, target: 0 });
    assert.deepStrictEqual(progressOf(game([{ beat: true }, { beat: true, score: 400 }]), 0, at({ score: 30 })), { progress: 30, target: 0 });
  });
});

describe("the campaign room", () => {
  let colyseus: ColyseusTestServer;
  let fake: http.Server;
  let rounds: any[];
  let botReports: number;
  const savedEnv = { API_URL: process.env.API_URL, BOT_RESULTS_SECRET: process.env.BOT_RESULTS_SECRET };

  before(async () => {
    colyseus = await boot(appConfig);
    fake = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        const guest = !String(req.headers.authorization).includes("account-token");
        if (req.url === "/verify-token") return res.writeHead(200).end(JSON.stringify({ kind: guest ? "guest" : "account", userId: "u1" }));
        if (req.url === "/rounds") rounds.push(JSON.parse(raw));
        if (req.url === "/bot-results") botReports++;
        res.writeHead(200).end("{}");
      });
    });
    await new Promise<void>((resolve) => fake.listen(0, resolve));
    process.env.API_URL = `http://localhost:${(fake.address() as any).port}`;
    process.env.BOT_RESULTS_SECRET = "s3cret";
  });
  after(async () => {
    await colyseus.shutdown();
    fake.closeAllConnections();
    fake.close();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  beforeEach(async () => {
    await colyseus.cleanup();
    await wait(50);
    rounds = [];
    botReports = 0;
  });

  const create = (game: unknown, extra: object = {}) =>
    colyseus.sdk.create("campaign", { game, token: "account-token", ...extra, ...joinOptions("Nub", "#ff0000") });

  /** A game that has just reached play, moved on by hand: `step` for a tick, eating `food` on it if named. */
  async function playing(game: string, extra: object = {}) {
    const client = await create(game, extra);
    const room: any = colyseus.getRoomById(client.roomId);
    const overs: any[] = [];
    client.onMessage(SnakeRoom.messageTypes.GAME_OVER, (message: any) => overs.push(message));
    room.setSimulationInterval(null);
    client.send(SnakeRoom.messageTypes.START_GAME);
    await until(() => room.state.phase === "playing");
    const { state } = room;
    const me = state.players.find((p: any) => !p.isBot).snake;
    const bots = state.players.filter((p: any) => p.isBot).map((p: any) => p.snake);
    const [bot] = bots;
    // Both on rows of their own with no tail, and the food out of the way, so nothing happens unasked.
    const step = (food?: string) => {
      if (!me.isDead && !me.caged) Object.assign(me, { y: 5 }).setTail([]);
      if (!room.state.map) bots.forEach((each: any, i: number) => { if (!each.isDead && !each.caged) Object.assign(each, { y: 12 + 3 * i }).setTail([]); });
      state.foodCoordinates.forEach((pellet: any, i: number) => Object.assign(pellet, { x: i, y: 19 }));
      if (food) Object.assign(state.foodCoordinates[0], { x: (me.x + 1) % 20, y: 5, type: food });
      room.update();
    };
    /** Leaves a snake nowhere to go: it crashes into itself on the next step. */
    const cage = (snake: any) => {
      Object.assign(snake, { x: 10 });
      const { x, y } = snake;
      snake.setTail([{ x: x + 1, y }, { x, y: y + 1 }, { x: x - 1, y }, { x, y: y - 1 }, { x: x - 1, y: y - 1 }]);
      snake.caged = true;
    };
    const steps = (n: number, food?: string) => { for (let i = 0; i < n; i++) step(food); };
    const ended = () => state.phase === "ended";
    const report = async () => {
      await until(() => rounds.length === 1);
      const [{ kind, game, stars, players }] = rounds;
      return { kind, game, stars, results: Object.fromEntries(players.map((p: any) => [p.accountId ?? p.botId, p.result])), players };
    };
    return { client, room, state, campaign: state.campaign, me, bot, bots, step, steps, cage, ended, report, overs };
  }

  it("lists its games", async () => {
    const { data } = await colyseus.http.get("/campaign");
    assert.deepStrictEqual(data, campaignGames);
    assert.deepStrictEqual((await colyseus.http.get("/campaign/maps")).data, campaignMaps);
  });

  for (const game of ["doormat-99", undefined, "toString", 7, { id: "doormat-1" }]) {
    it(`refuses ${JSON.stringify(game)}`, async () => {
      await assert.rejects(create(game), /No such campaign game/);
    });
  }

  it("waits for its player to start it, alone, at the game's speed", async () => {
    const client = await create("doormat-3", { speed: 15, mode: "endless", vsBot: true, botId: "rookie", seed: 1 });
    const room: any = colyseus.getRoomById(client.roomId);
    await wait(50);
    assert.strictEqual(room.state.phase, "lobby");
    assert.notStrictEqual(room.state.seed, 1);
    client.send(SnakeRoom.messageTypes.START_GAME);
    await until(() => room.state.phase === "playing");
    assert.deepStrictEqual([room.state.players.length, room.state.mode, room.state.tickMs, room.state.tickLimit], [1, "timed", 1000 / 6, 360]);
  });

  it("lets nobody else in", async () => {
    const first = await create("doormat-1");
    await assert.rejects(colyseus.sdk.joinById(first.roomId, joinOptions("b", "#00ff00")));
    await assert.rejects(colyseus.sdk.join("campaign", { game: "doormat-1", ...joinOptions("b", "#00ff00") }));
    const other = await colyseus.sdk.joinOrCreate("campaign", { game: "doormat-1", ...joinOptions("b", "#00ff00") });
    assert.notStrictEqual(other.roomId, first.roomId);
  });

  it("seats the game's own bot", async () => {
    for (const [game, bot] of [["doormat-2", "Dummy"], ["doormat-4", "Greedy Gus"], ["doormat-6", "Rookie"]]) {
      const client = await create(game);
      const { players } = (colyseus.getRoomById(client.roomId) as any).state;
      assert.deepStrictEqual(players.map((p: any) => [p.name, p.isBot]), [[bot, true], ["Nub", false]]);
    }
  });

  it("syncs how the game is going, and puts it on the Board", async () => {
    const boards: any[] = [];
    const { client, room, campaign, step } = await playing("doormat-5", { boards: true });
    client.onMessage("board", (bytes: any) => boards.push(JSON.parse(Buffer.from(bytes).toString())));
    for (const food of ["chili", "redApple", "chili"]) step(food);
    room.broadcastPatch();
    room.sendBoards();
    const now = { game: "doormat-5", stars: 0, progress: 2, target: 5, beaten: false, ticks: 3 };
    assert.deepStrictEqual(campaign.toJSON(), now);
    await waitForState(client, () => (client.state as any).campaign.progress === 2, "the progress");
    await until(() => boards.length > 0);
    assert.deepStrictEqual(boards.at(-1).campaign, now);
    assert.strictEqual(boards.at(-1).ticksLeft, 357);
  });

  it("leaves the other rooms' state and Boards without one", async () => {
    const client = await colyseus.sdk.create("snake", { boards: true, vsBot: true, ...joinOptions("a", "#ff0000") });
    const boards: any[] = [];
    client.onMessage("board", (bytes: any) => boards.push(JSON.parse(Buffer.from(bytes).toString())));
    await until(() => boards.length > 0);
    assert.ok(!("campaign" in boards[0]));
    assert.strictEqual((client.state as any).campaign, undefined);
  });

  describe("alone, without a clock", () => {
    it("ends with three stars at the length, in time", async () => {
      const { steps, ended, campaign, report, overs, state, client } = await playing("doormat-1");
      steps(13, "redApple");
      assert.deepStrictEqual([ended(), campaign.progress, campaign.target, state.ticksLeft], [false, 14, 15, 0]);
      steps(1, "redApple");
      assert.ok(ended());
      const { players, ...round } = await report();
      assert.deepStrictEqual(round, { kind: "campaign", game: "doormat-1", stars: 3, results: { u1: "win" } });
      assert.ok(!("death" in players[0]));
      await until(() => overs.length === 1);
      const { reason, winnerId, game, stars } = overs[0];
      assert.deepStrictEqual({ reason, winnerId, game, stars }, { reason: "goal", winnerId: client.sessionId, game: "doormat-1", stars: 3 });
      assert.strictEqual(botReports, 0);
    });

    it("gives one star however late, and ends there", async () => {
      const { steps, ended, campaign } = await playing("doormat-1");
      steps(2000);
      assert.ok(!ended());
      steps(14, "redApple");
      assert.deepStrictEqual([ended(), campaign.stars], [true, 1]);
    });

    it("is lost by crashing before the goal", async () => {
      const { step, cage, me, ended, report, overs } = await playing("doormat-1");
      cage(me);
      step();
      assert.ok(ended());
      const { players, ...round } = await report();
      assert.deepStrictEqual(round, { kind: "campaign", game: "doormat-1", stars: 0, results: { u1: "loss" } });
      assert.strictEqual(players[0].death, "self");
      await until(() => overs.length === 1);
      assert.ok(!("winnerId" in overs[0]));
    });
  });

  describe("alone, against the clock", () => {
    it("plays on after the first star, which a crash doesn't take back", async () => {
      const { step, steps, cage, me, ended, campaign, report } = await playing("doormat-3");
      steps(20, "chili");
      assert.deepStrictEqual([ended(), campaign.stars, campaign.progress, campaign.target], [false, 1, 1000, 1500]);
      cage(me);
      step();
      assert.ok(ended());
      const { players, ...round } = await report();
      assert.deepStrictEqual(round, { kind: "campaign", game: "doormat-3", stars: 1, results: { u1: "win" } });
      assert.strictEqual(players[0].death, "self");
    });

    it("counts what's eaten on the clock's last tick, and ends on it", async () => {
      const { step, steps, ended, campaign, overs } = await playing("doormat-5");
      steps(4, "chili");
      steps(355);
      assert.deepStrictEqual([ended(), campaign.stars], [false, 0]);
      step("chili");
      assert.deepStrictEqual([ended(), campaign.stars], [true, 1]);
      await until(() => overs.length === 1);
      assert.strictEqual(overs[0].reason, "time-up");
    });

    it("is lost when the clock runs out short of the goal", async () => {
      const { steps, ended, report } = await playing("doormat-3");
      steps(360, undefined);
      assert.ok(ended());
      assert.deepStrictEqual((await report()).results, { u1: "loss" });
    });

    it("is lost by leaving before the goal, and kept by leaving after it", async () => {
      const early = await playing("doormat-5");
      early.steps(4, "chili");
      await early.client.leave();
      const lost = await early.report();
      assert.deepStrictEqual([lost.stars, lost.results, lost.players[0].death], [0, { u1: "loss" }, "left"]);

      rounds = [];
      const late = await playing("doormat-5");
      late.steps(8, "chili");
      await late.client.leave();
      const kept = await late.report();
      assert.deepStrictEqual([kept.stars, kept.results, kept.players[0].death], [2, { u1: "win" }, undefined]);
    });
  });

  describe("against a bot", () => {
    it("plays on alone for the points once the bot is out", async () => {
      const { step, steps, cage, bot, ended, campaign, report } = await playing("doormat-2");
      steps(7, "chili");
      cage(bot);
      step();
      assert.deepStrictEqual([ended(), campaign.beaten, campaign.stars, campaign.target], [false, true, 1, 400]);
      step("chili");
      assert.deepStrictEqual([ended(), campaign.stars, campaign.target], [false, 2, 650]);
      steps(5, "chili");
      assert.deepStrictEqual([ended(), campaign.stars], [true, 3]);
      const { players, ...round } = await report();
      assert.deepStrictEqual(round, { kind: "campaign", game: "doormat-2", stars: 3, results: { u1: "win", dummy: "loss" } });
      await wait(50);
      assert.strictEqual(botReports, 0);
    });

    it("stays beaten when the player crashes after it", async () => {
      const { step, cage, me, bot, ended, report, overs, client } = await playing("doormat-6");
      cage(bot);
      step();
      assert.ok(!ended());
      cage(me);
      step();
      assert.ok(ended());
      const { stars, results } = await report();
      assert.deepStrictEqual([stars, results], [1, { u1: "win", rookie: "loss" }]);
      await until(() => overs.length === 1);
      assert.strictEqual(overs[0].winnerId, client.sessionId);
    });

    it("is lost by crashing first, whatever the score", async () => {
      const { step, steps, cage, me, ended, report } = await playing("doormat-6");
      steps(20, "chili");
      cage(me);
      step();
      assert.ok(ended());
      const { stars, results } = await report();
      assert.deepStrictEqual([stars, results], [0, { u1: "loss", rookie: "win" }]);
    });

    it("isn't beaten by crashing together", async () => {
      const { step, cage, me, bot, ended, report } = await playing("doormat-6");
      cage(me);
      cage(bot);
      step();
      assert.ok(ended());
      const { stars, results } = await report();
      assert.deepStrictEqual([stars, results], [0, { u1: "draw", rookie: "draw" }]);
    });

    for (const [what, mine, longer, stars, results] of [
      ["wins with more points", 510, false, 2, { u1: "win", rookie: "loss" }],
      ["has beaten nobody on a tie, even when longer", 500, true, 0, { u1: "draw", rookie: "draw" }],
      ["loses with fewer", 490, true, 0, { u1: "loss", rookie: "win" }]
    ] as const) {
      it(`${what} when the clock runs out`, async () => {
        const { step, steps, me, bot, ended, state, report } = await playing("doormat-6");
        steps(1079);
        assert.deepStrictEqual([ended(), state.ticksLeft], [false, 1]);
        Object.assign(me, { score: mine, ...(longer && { size: 40 }) });
        bot.score = 500;
        step();
        assert.ok(ended());
        const round = await report();
        assert.deepStrictEqual([round.stars, round.results], [stars, results]);
      });
    }

    it("is lost by leaving while the bot is in", async () => {
      const { client, step, report } = await playing("doormat-6");
      step();
      await client.leave();
      const { stars, results } = await report();
      assert.deepStrictEqual([stars, results], [0, { u1: "loss", rookie: "win" }]);
    });
  });

  describe("on the maps after the first", () => {
    // On a board, snakes are put where the test wants them; `step` only does that on the open one.
    const openRow = (room: any) => { room.state.map = undefined; };

    it("refuses a Guest, saying why, and lets an Account in", async () => {
      for (const token of ["guest-token", undefined, 7]) {
        await assert.rejects(create("larder-1", { token }), /The Larder needs an account/);
        await assert.rejects(create("wigglewells-6", { token }), /The Wigglewells needs an account/);
      }
      const client = await create("larder-1");
      assert.strictEqual((colyseus.getRoomById(client.roomId) as any).state.players.length, 1);
    });

    it("sends the map on a client's first Board only", async () => {
      const boards: any[] = [];
      const client = await create("wigglewells-5", { boards: true });
      client.onMessage("board", (bytes: any) => boards.push(JSON.parse(Buffer.from(bytes).toString())));
      await until(() => boards.length > 2);
      const { id, walls, wells } = boardOf(campaignGames.find((game) => game.id === "wigglewells-5"));
      assert.deepStrictEqual(boards[0].map, { id, walls, wells });
      assert.deepStrictEqual([boards[0].boardSize, walls.length, wells.length], [20, 40, 2]);
      assert.ok(boards.slice(1).every((board) => !("map" in board)));
    });

    it("leaves the first map's Boards without one, and hunger off all but the hungry game's", async () => {
      for (const [game, hungerTicks] of [["doormat-1", undefined], ["larder-5", 48], ["larder-1", undefined]] as const) {
        const boards: any[] = [];
        const client = await create(game, { boards: true });
        client.onMessage("board", (bytes: any) => boards.push(JSON.parse(Buffer.from(bytes).toString())));
        await until(() => boards.length > 0);
        assert.deepStrictEqual(["map" in boards[0], boards[0].hungerTicks], [game !== "doormat-1", hungerTicks]);
      }
    });

    it("starts everyone on the board's own starts, bots first", async () => {
      const client = await create("larder-6");
      const room: any = colyseus.getRoomById(client.roomId);
      const { starts } = room.state.map;
      room.setSimulationInterval(null);
      client.send(SnakeRoom.messageTypes.START_GAME);
      await until(() => room.state.phase === "playing");
      assert.deepStrictEqual(room.state.players.map((p: any) => [p.name, p.isBot, p.snake.x, p.snake.y]), [
        ["Rookie", true, starts[0].x, starts[0].y], ["Also Rookie", true, starts[1].x, starts[1].y], ["Nub", false, starts[2].x, starts[2].y]
      ]);
    });

    it("dresses a Rookie as Greedy Gus, and reports it as the Rookie it is", async () => {
      const { room, state, step, me, cage, report } = await playing("wigglewells-6");
      const gus = state.players.find((p: any) => p.isBot);
      assert.deepStrictEqual([gus.name, gus.skin], ["Greedy Gus", "coral"]);
      openRow(room);
      cage(me);
      step();
      assert.deepStrictEqual((await report()).results, { u1: "loss", rookie: "win" });
    });

    it("lets its bots miss a turn as often as the game says, and no others", async () => {
      const random = Math.random;
      try {
        for (const [game, luck, thinks] of [["larder-6", 0.34, 0], ["larder-6", 0.36, 2], ["wigglewells-2", 0, 1]] as const) {
          const { room, step } = await playing(game);
          openRow(room);
          let thought = 0;
          room.botSeats.forEach((seat: any) => { seat.thinker = () => { thought++; return { direction: "r" }; }; });
          Math.random = () => luck;
          step();
          Math.random = random;
          assert.strictEqual(thought, thinks, `${game} at ${luck}`);
        }
      } finally {
        Math.random = random;
      }
    });

    it("is lost to a wall, which the report names", async () => {
      const { room, me, state, report, overs } = await playing("larder-1");
      const [wall] = state.map.walls;
      Object.assign(me, { x: wall.x - 1, y: wall.y });
      room.update();
      assert.strictEqual((await report()).players[0].death, "wall");
      await until(() => overs.length === 1);
      assert.strictEqual(overs[0].rankings[0].cause, "wall");
    });

    it("asks for both bots to be out", async () => {
      const { room, step, bots, cage, campaign, ended, report } = await playing("larder-6");
      openRow(room);
      step();
      cage(bots[0]);
      step();
      assert.deepStrictEqual([ended(), campaign.beaten, campaign.stars], [false, false, 0]);
      cage(bots[1]);
      step();
      assert.deepStrictEqual([ended(), campaign.beaten, campaign.stars], [false, true, 1]);
      await room.disconnect();
      const { stars, players } = await report();
      assert.deepStrictEqual([stars, players.map((p: any) => [p.botId, p.result])], [1, [[undefined, "win"], ["rookie", "loss"], ["rookie", "loss"]]]);
    });

    for (const [what, mine, stars] of [["more points than both", 510, 2], ["fewer than one", 450, 0]] as const) {
      it(`counts ${what} as the clock runs out`, async () => {
        const { room, step, me, bots, state, campaign, ended } = await playing("larder-6");
        openRow(room);
        step();
        state.ticksLeft = 1;
        me.score = mine;
        bots[0].score = 400;
        bots[1].score = 500;
        step();
        assert.deepStrictEqual([ended(), campaign.stars], [true, stars]);
      });
    }

    it("ends, and is reported, when the player leaves two bots behind", async () => {
      const { client, room, step, report } = await playing("larder-6");
      openRow(room);
      step();
      await client.leave();
      const { stars, players } = await report();
      assert.strictEqual(stars, 0);
      assert.deepStrictEqual(players.find((p: any) => p.accountId).death, "left");
      assert.deepStrictEqual(players.map((p: any) => p.result).sort(), ["loss", "loss", "win"]);
    });

    it("starves a snake that stops eating, and gives stars for lasting", async () => {
      const { room, step, steps, me, campaign, ended, overs, report } = await playing("larder-5");
      openRow(room);
      step("redApple");
      steps(47);
      assert.deepStrictEqual([me.score, ended()], [10, false]);
      step();
      assert.deepStrictEqual([me.score, ended(), campaign.stars], [-10, true, 0]);
      assert.strictEqual((await report()).players[0].death, "starved");
      await until(() => overs.length === 1);

      const fed = await playing("larder-5");
      openRow(fed.room);
      for (let i = 0; i < 359; i++) fed.step(i % 40 === 0 ? "redApple" : undefined);
      assert.deepStrictEqual([fed.ended(), fed.campaign.stars, fed.campaign.progress, fed.campaign.target], [false, 2, 59, 60]);
      fed.step();
      assert.deepStrictEqual([fed.ended(), fed.campaign.stars], [true, 3]);
    });

    it("drops left turns, and says so", async () => {
      const { client, room, me, campaign, step } = await playing("wigglewells-4");
      openRow(room);
      assert.deepStrictEqual([campaign.noLeftTurns, campaign.leftsDropped], [true, 0]);
      const press = async (key: string, until_: () => boolean) => { client.send("move", { key }); await until(until_); };
      await press("u", () => campaign.leftsDropped === 1);
      step();
      assert.deepStrictEqual({ ...me.movedDirection }, { x: 1, y: 0 });
      await press("d", () => me.queuedTurns.length === 1);
      step();
      assert.deepStrictEqual({ ...me.movedDirection }, { x: 0, y: 1 });
      assert.deepStrictEqual(campaign.toJSON().leftsDropped, 1);
    });
  });

  describe("in the dark", () => {
    it("says how dark it is on every Board, and nowhere else says a word", async () => {
      for (const [game, light] of [["dim-1", "dusk"], ["dim-2", "dark"], ["dim-5", "pitch"], ["larder-1", undefined]] as const) {
        const boards: any[] = [];
        const client = await create(game, { boards: true });
        client.onMessage("board", (bytes: any) => boards.push(JSON.parse(Buffer.from(bytes).toString())));
        await until(() => boards.length > 1);
        assert.ok(boards.every(({ campaign }) => campaign.light === light && "light" in campaign === (light !== undefined)));
        // The dark hides nothing from a client.
        assert.ok(boards[0].food.length > 0 && boards[0].players.length === 1);
      }
    });

    for (const [game, botId] of [["dim-3", "rookie"], ["dim-6", "munch-max"]] as const) {
      it(`${botId} plays ${game} as in a Quick match, but for the turns it misses there`, async () => {
        const seats = [await create(game), await colyseus.sdk.create("snake", { vsBot: true, botId, speed: 6, ...joinOptions("Nub", "#ff0000") })];
        const rooms: any[] = seats.map((client) => colyseus.getRoomById(client.roomId));
        const states = rooms.map((room) => room.state);
        rooms[0].botMisses = () => false;
        rooms.forEach((room, i) => {
          room.setSimulationInterval(null);
          // The same luck for both, and the same treasure to start with.
          room.rng = mulberry32(7);
          states[i].foodCoordinates.forEach((pellet: any, n: number) => {
            const { x, y, type } = states[0].foodCoordinates[n];
            Object.assign(pellet, { x, y, type });
          });
          seats[i].send(SnakeRoom.messageTypes.START_GAME);
        });
        await until(() => states.every((state) => state.phase === "playing"));
        const bots = states.map((state) => state.players.find((p: any) => p.isBot));
        assert.deepStrictEqual([bots[0].name, bots[0].skin], [bots[1].name, bots[1].skin]);
        const at = ({ snake }: any) => [snake.x, snake.y, snake.score, snake.size, snake.isDead];
        let ticks = 0;
        for (; ticks < 200 && states.every((state) => state.phase === "playing"); ticks++) {
          assert.deepStrictEqual(at(bots[0]), at(bots[1]), `tick ${ticks}`);
          // The person stays half a board away, so nobody runs into anybody.
          states.forEach((state, i) => {
            const { snake } = state.players.find((p: any) => !p.isBot), { x, y } = bots[i].snake;
            Object.assign(snake, { x: (x + 10) % 20, y: (y + 10) % 20 }).setTail([]);
          });
          rooms.forEach((room) => room.update());
        }
        assert.ok(ticks > 20 && bots[0].snake.score > 0, `${ticks} ticks, ${bots[0].snake.score} points`);
      });
    }
  });

  it("reports nothing for a Guest", async () => {
    const { steps, ended } = await playing("doormat-1", { token: "guest-token" });
    steps(14, "redApple");
    assert.ok(ended());
    await wait(100);
    assert.deepStrictEqual([rounds.length, botReports], [0, 0]);
  });
});
