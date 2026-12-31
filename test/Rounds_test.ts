import assert from "assert";
import http from "http";
import { ColyseusTestServer, boot } from "@colyseus/testing";

import appConfig from "../src/app.config";
import { retry } from "../src/deliver";
import { gameConfig } from "../src/gameConfig";
import { RoundSnake, logRoundsConfig, roundPlayers } from "../src/rounds";
import { SnakeRoom } from "../src/rooms/SnakeRoom";
import { joinOptions, wait } from "./helpers";

const until = async (condition: () => boolean) => {
  for (let i = 0; i < 300 && !condition(); i++) await wait(10);
  assert.ok(condition(), "condition never held");
};

describe("a round's players for go-server", () => {
  const snake = (id: string, score: number, extra: Partial<RoundSnake> = {}): RoundSnake => ({ id, score, length: 3, food: 2, ...extra });
  const account = (id: string) => ({ accountId: id });

  it("puts the winner first, even below a higher score", () => {
    const players = roundPlayers([snake("a", 50, { death: "self" }), snake("b", 10)], new Map([["a", account("u1")], ["b", { botId: "rookie" }]]), "b");
    assert.deepStrictEqual(players, [
      { botId: "rookie", score: 10, length: 3, food: 2, result: "win", place: 1 },
      { accountId: "u1", score: 50, length: 3, food: 2, death: "self", result: "loss", place: 2 }
    ]);
  });

  it("calls it a draw without a winner, and equals share a place", () => {
    const players = roundPlayers([snake("a", 5), snake("b", 9), snake("c", 9)], new Map());
    assert.deepStrictEqual(players.map((p) => [p.score, p.result, p.place]), [[9, "draw", 1], [9, "draw", 1], [5, "draw", 3]]);
  });

  it("makes leaving a loss even when nobody wins", () => {
    const players = roundPlayers([snake("a", 5), snake("b", 9, { left: true, death: "left" })], new Map());
    assert.deepStrictEqual(players.map((p) => p.result), ["loss", "draw"]);
    assert.ok(!("left" in players[0]) && !("id" in players[0]));
  });

  it("gives an Account in two seats only the worse one", () => {
    const players = roundPlayers([snake("a", 5), snake("b", 9)], new Map([["a", account("u1")], ["b", account("u1")]]), "b");
    assert.deepStrictEqual(players.map((p) => [p.accountId, p.result]), [[undefined, "win"], ["u1", "loss"]]);
  });
});

describe("round reports", () => {
  let colyseus: ColyseusTestServer;
  let fake: http.Server;
  let rounds: { headers: http.IncomingHttpHeaders; body: any }[];
  let checks: string[];
  let botReports: number;
  let respond: (res: http.ServerResponse) => void;
  /** Answers a token check; tests hold it back or break it. */
  let vouch: (res: http.ServerResponse, token: string) => void;
  const saved = { ...gameConfig };
  const savedRetry = { ...retry };
  const savedEnv = { API_URL: process.env.API_URL, BOT_RESULTS_SECRET: process.env.BOT_RESULTS_SECRET };

  const verdicts: Record<string, object> = {
    "account-token": { kind: "account", userId: "u1" },
    "other-token": { kind: "account", userId: "u2" },
    "guest-token": { kind: "guest", userId: "g1" }
  };
  const verdict = (res: http.ServerResponse, token: string) =>
    void (verdicts[token] ? res.writeHead(200).end(JSON.stringify(verdicts[token])) : res.writeHead(401).end());

  before(async () => {
    colyseus = await boot(appConfig);
    fake = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        if (req.url === "/verify-token") {
          const token = String(req.headers.authorization).replace("Bearer ", "");
          checks.push(token);
          return vouch(res, token);
        }
        if (req.url === "/rounds") {
          rounds.push({ headers: req.headers, body: JSON.parse(raw) });
          return respond(res);
        }
        if (req.url === "/bot-results") botReports++;
        res.writeHead(200).end("{}");
      });
    });
    await new Promise<void>((resolve) => fake.listen(0, resolve));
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
    // Closing the last test's rooms ends their rounds, which report too.
    await wait(100);
    rounds = [];
    checks = [];
    botReports = 0;
    respond = (res) => res.writeHead(200).end("{}");
    vouch = verdict;
    process.env.API_URL = `http://localhost:${(fake.address() as any).port}`;
    process.env.BOT_RESULTS_SECRET = "s3cret";
    retry.baseDelayMs = 20;
    gameConfig.countdownTickMs = 20;
  });
  afterEach(() => {
    Object.assign(gameConfig, saved);
    Object.assign(retry, savedRetry);
  });

  const trap = (p: any) => p.snake.setTail([{ x: p.snake.x + 1, y: p.snake.y }, { x: p.snake.x + 1, y: p.snake.y + 1 }, { x: p.snake.x, y: p.snake.y + 1 }]);

  async function started(client: any) {
    const room: any = colyseus.getRoomById(client.roomId);
    client.send(SnakeRoom.messageTypes.START_GAME);
    await until(() => room.state.phase === "playing");
    return room;
  }
  const vsBot = async (token?: string, extra: object = {}) => {
    const client = await colyseus.sdk.create("snake", { vsBot: true, token, ...extra, ...joinOptions("me", "#ff0000") });
    const room: any = colyseus.getRoomById(client.roomId);
    return { client, room, me: () => room.state.players.find((p: any) => !p.isBot), bot: () => room.state.players.find((p: any) => p.isBot) };
  };

  it("reports an Account's round against a bot, with the secret", async () => {
    const { client, room, me, bot } = await vsBot("account-token", { speed: 10, mode: "endless", botId: "rookie" });
    await started(client);
    room.roundMeals.set(me().id, 3);
    me().snake.score = 12;
    trap(me());
    await until(() => rounds.length === 1);
    const [{ headers, body }] = rounds;
    assert.strictEqual(headers.authorization, "Bearer s3cret");
    assert.strictEqual(body.roundId, `${room.roomId}:1`);
    assert.strictEqual(body.mode, "endless");
    assert.strictEqual(body.speed, 10);
    assert.strictEqual(body.kind, "bot");
    assert.ok(Math.abs(Date.now() - Date.parse(body.startedAt)) < 5000);
    assert.ok(body.durationMs >= 0 && body.durationMs < 5000);
    assert.strictEqual(body.players.length, 2);
    const mine = body.players.find((p: any) => p.accountId === "u1");
    assert.deepStrictEqual(mine, { accountId: "u1", score: 12, length: me().snake.size, food: 3, death: "self", result: "loss", place: 2 });
    const theirs = body.players.find((p: any) => p.botId === "rookie");
    assert.strictEqual(theirs.result, "win");
    assert.strictEqual(theirs.score, bot().snake.score);
    assert.ok(!("death" in theirs));
    await until(() => botReports === 1);
    assert.deepStrictEqual(checks, ["account-token"]);
  });

  it("counts the food each snake eats", async () => {
    const { client, room, me } = await vsBot("account-token");
    await started(client);
    const { snake } = me();
    const food = room.state.foodCoordinates[0];
    food.x = (snake.x + snake.direction.x + gameConfig.scaleFactor) % gameConfig.scaleFactor;
    food.y = (snake.y + snake.direction.y + gameConfig.scaleFactor) % gameConfig.scaleFactor;
    room.update();
    assert.strictEqual(snake.size, 2);
    room.endRound({ reason: "time-up" });
    await until(() => rounds.length === 1);
    const mine = rounds[0].body.players.find((p: any) => p.accountId);
    assert.deepStrictEqual([mine.food, mine.length, mine.result], [1, 2, "draw"]);
  });

  it("keeps the Account out of the synced state and the Boards", async () => {
    const { client, room } = await vsBot("account-token", { boards: true });
    const boards: string[] = [];
    client.onMessage("board", (bytes: any) => boards.push(Buffer.from(bytes).toString()));
    await started(client);
    await until(() => boards.length > 0);
    for (const text of [JSON.stringify(room.state.toJSON()), ...boards]) assert.ok(!text.includes("u1") && !text.includes("account-token"));
  });

  it("makes leaving mid-round a loss", async () => {
    const { client } = await vsBot("account-token");
    await started(client);
    await client.leave();
    await until(() => rounds.length === 1);
    const mine = rounds[0].body.players.find((p: any) => p.accountId === "u1");
    assert.strictEqual(mine.result, "loss");
    assert.strictEqual(mine.death, "left");
    assert.strictEqual(rounds[0].body.players.find((p: any) => p.botId).result, "win");
  });

  it("reports nothing when the Account leaves before play", async () => {
    const { client } = await vsBot("account-token");
    await client.leave();
    await wait(150);
    assert.strictEqual(rounds.length, 0);
  });

  for (const [what, token] of [["a Guest", "guest-token"], ["a made-up token", "made-up"], ["no token", undefined], ["a token that's no string", 7]] as [string, any][]) {
    it(`plays on and sends nothing for ${what}`, async () => {
      const { client, room, me } = await vsBot(token);
      await started(client);
      trap(me());
      await until(() => room.state.phase === "ended");
      await until(() => botReports === 1);
      await wait(100);
      assert.strictEqual(rounds.length, 0);
    });
  }

  it("reports a public round once, with its Accounts and its Guests", async () => {
    const first = await colyseus.sdk.joinOrCreate("snake", { token: "account-token", ...joinOptions("a", "#ff0000") });
    const second = await colyseus.sdk.joinById(first.roomId, { token: "other-token", ...joinOptions("b", "#00ff00") });
    const third = await colyseus.sdk.joinById(first.roomId, { token: "guest-token", ...joinOptions("c", "#0000ff") });
    const room = await started(first);
    // Leaving with others still playing: the round goes on, and it's a loss at its end.
    await second.leave();
    await until(() => room.state.players.length === 2);
    assert.strictEqual(rounds.length, 0);
    room.endRound({ reason: "time-up", winnerId: first.sessionId });
    await until(() => rounds.length === 1);
    await wait(50);
    assert.strictEqual(rounds.length, 1);
    const { kind, players } = rounds[0].body;
    assert.strictEqual(kind, "public");
    assert.strictEqual(players.length, 3);
    assert.strictEqual(players.find((p: any) => p.accountId === "u1").result, "win");
    assert.strictEqual(players.find((p: any) => p.accountId === "u2").result, "loss");
    const guest = players.find((p: any) => p.accountId === undefined);
    assert.ok(!("botId" in guest));
    assert.strictEqual(guest.result, "loss");
    assert.ok(third.sessionId);
  });

  it("calls a lone player's round with a Stand-in public", async () => {
    const client = await colyseus.sdk.create("snake", { token: "account-token", ...joinOptions("a", "#ff0000") });
    const room = await started(client);
    room.endRound({ reason: "time-up" });
    await until(() => rounds.length === 1);
    assert.strictEqual(rounds[0].body.kind, "public");
    assert.ok(rounds[0].body.players.some((p: any) => p.botId === "rookie"));
  });

  it("doesn't hold up the join, the start or the end for the token", async () => {
    let answer = () => {};
    vouch = (res, token) => void (answer = () => verdict(res, token));
    const { client, room, me } = await vsBot("account-token");
    await started(client);
    trap(me());
    await until(() => room.state.phase === "ended");
    assert.strictEqual(rounds.length, 0);
    answer();
    await until(() => rounds.length === 1);
    assert.ok(rounds[0].body.players.some((p: any) => p.accountId === "u1"));
  });

  it("plays on when go-server is down", async () => {
    process.env.API_URL = "http://localhost:1";
    const { client, room, me } = await vsBot("account-token");
    await started(client);
    trap(me());
    await until(() => room.state.phase === "ended");
  });

  it("retries until the round is delivered, under one id", async () => {
    let failures = 2;
    respond = (res) => void (failures-- > 0 ? res.writeHead(500).end() : res.writeHead(200).end("{}"));
    const { client, me } = await vsBot("account-token");
    await started(client);
    trap(me());
    await until(() => rounds.length === 3);
    await wait(150);
    assert.strictEqual(rounds.length, 3);
    assert.strictEqual(new Set(rounds.map((r) => r.body.roundId)).size, 1);
  });

  it("says once that an old go-server has no /rounds, and doesn't retry", async () => {
    respond = (res) => res.writeHead(404).end();
    const lines: string[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => void lines.push(String(args[0]));
    try {
      for (let i = 1; i <= 2; i++) {
        const { client, me } = await vsBot("account-token");
        await started(client);
        trap(me());
        await until(() => rounds.length === i);
        await wait(100);
      }
    } finally {
      console.error = error;
    }
    assert.strictEqual(rounds.length, 2);
    assert.strictEqual(lines.filter((line) => line.startsWith("[rounds]")).length, 1);
  });

  it("sends nothing without a secret", async () => {
    delete process.env.BOT_RESULTS_SECRET;
    const { client, room, me } = await vsBot("account-token");
    await started(client);
    trap(me());
    await until(() => room.state.phase === "ended");
    await wait(100);
    assert.strictEqual(rounds.length, 0);
  });

  it("sends nothing from an Exhibition, whatever its Spectator's token", async () => {
    const client = await colyseus.sdk.create("exhibition", { botA: "rookie", botB: "rookie", token: "account-token" });
    const room: any = colyseus.getRoomById(client.roomId);
    await until(() => room.state.phase === "playing");
    room.endRound({ reason: "time-up" });
    await wait(150);
    assert.strictEqual(rounds.length + checks.length + botReports, 0);
  });

  describe("Ranked", () => {
    const pair = async () => {
      gameConfig.standInWaitMs = 100000;
      const first = await colyseus.sdk.joinOrCreate("ranked", { token: "account-token", ...joinOptions("a", "#ff0000") });
      const second = await colyseus.sdk.joinOrCreate("ranked", { token: "other-token", ...joinOptions("b", "#00ff00") });
      return { first, second, room: colyseus.getRoomById(first.roomId) as any };
    };
    const results = () => Object.fromEntries(rounds[0].body.players.map((p: any) => [p.accountId, p.result]));

    it("reports the round too, checking each token once", async () => {
      const { first, room } = await pair();
      await until(() => room.state.phase === "playing");
      room.endRound({ reason: "time-up", winnerId: first.sessionId });
      await until(() => rounds.length === 1);
      assert.strictEqual(rounds[0].body.kind, "ranked");
      assert.deepStrictEqual(results(), { u1: "win", u2: "loss" });
      assert.deepStrictEqual(checks.sort(), ["account-token", "other-token"]);
    });

    it("makes leaving in the countdown a loss, as the Forfeit is", async () => {
      gameConfig.countdownSeconds = 5;
      gameConfig.countdownTickMs = 50;
      const { second, room } = await pair();
      await until(() => room.state.phase === "countdown");
      await second.leave();
      // The one who stayed plays on alone, and dying then doesn't cost them the win.
      await until(() => room.state.phase === "playing");
      trap(room.state.players[0]);
      await until(() => rounds.length === 1);
      assert.deepStrictEqual(results(), { u1: "win", u2: "loss" });
    });
  });

  it("logs at start-up only when the secret is missing", () => {
    const lines: unknown[] = [];
    const log = console.log;
    console.log = (line: unknown) => void lines.push(line);
    try {
      logRoundsConfig();
      delete process.env.BOT_RESULTS_SECRET;
      logRoundsConfig();
    } finally {
      console.log = log;
    }
    assert.strictEqual(lines.length, 1);
    assert.match(String(lines[0]), /BOT_RESULTS_SECRET/);
  });
});
