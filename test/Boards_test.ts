import assert from "assert";
import { ColyseusTestServer, boot } from "@colyseus/testing";

import appConfig from "../src/app.config";
import { gameConfig } from "../src/gameConfig";
import { SnakeRoom } from "../src/rooms/SnakeRoom";
import { joinOptions, wait, TICK_MS } from "./helpers";

/** A Board arrives as UTF-8 JSON bytes, so a client without a Colyseus schema decoder can read it. */
const decode = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes));

describe("boards", () => {
  let colyseus: ColyseusTestServer;
  const saved = { ...gameConfig };

  before(async () => { colyseus = await boot(appConfig); });
  after(async () => { await colyseus.shutdown(); });
  beforeEach(async () => {
    await colyseus.cleanup();
    gameConfig.countdownSeconds = 0;
  });
  afterEach(() => Object.assign(gameConfig, saved));

  it("sends a client that asked for Boards the whole board every tick", async () => {
    const boards: any[] = [];
    const human = await colyseus.sdk.create("snake", { vsBot: true, boards: true, ...joinOptions("me", "#ff0000") });
    human.onMessage(SnakeRoom.messageTypes.BOARD, (bytes: Uint8Array) => boards.push(decode(bytes)));

    human.send(SnakeRoom.messageTypes.START_GAME);
    await wait(TICK_MS * 6);

    assert.ok(boards.length >= 3, `only ${boards.length} Boards in 6 ticks`);
    const board = boards[boards.length - 1];
    assert.equal(board.phase, "playing");
    assert.equal(board.boardSize, gameConfig.scaleFactor);
    assert.equal(typeof board.tickMs, "number");
    assert.equal(board.players.length, 2);

    const me = board.players.find((p: any) => p.id === human.sessionId);
    assert.equal(me.name, "me");
    assert.equal(me.isBot, false);
    assert.deepEqual(me.colours, { head: "#ff0000", body: "#ff0000", eyes: "#ffffff" });
    assert.ok(board.players.some((p: any) => p.isBot));
    for (const key of ["x", "y", "direction", "tail", "isDead", "score", "size", "hunger"]) {
      assert.ok(key in me.snake, `snake has no ${key}`);
    }
    assert.ok(Array.isArray(board.food) && board.food.length > 0);
    assert.deepEqual(Object.keys(board.food[0]).sort(), ["type", "x", "y"]);
  });

  it("lists the tail in body order, the segment next to the head first", async () => {
    const boards: any[] = [];
    const human = await colyseus.sdk.create("snake", { vsBot: true, boards: true, ...joinOptions("me", "#ff0000") });
    human.onMessage(SnakeRoom.messageTypes.BOARD, (bytes: Uint8Array) => boards.push(decode(bytes)));
    human.send(SnakeRoom.messageTypes.START_GAME);
    await wait(TICK_MS * 6);

    // Every segment touches the one before it, starting from the head. A snake that has just eaten
    // has its new segment on the same cell for one tick, so a distance of 0 is allowed too. The board
    // wraps at its edges, so distance is measured the short way round.
    const apart = (a: number, b: number, size: number) => Math.min(Math.abs(a - b), size - Math.abs(a - b));
    for (const board of boards.filter(b => b.phase === "playing")) {
      for (const { snake } of board.players) {
        if (snake.isDead || snake.tail.length === 0) continue;
        let prev = { x: snake.x, y: snake.y };
        for (const cell of snake.tail) {
          assert.ok(apart(cell.x, prev.x, board.boardSize) + apart(cell.y, prev.y, board.boardSize) <= 1, `tail out of body order: ${JSON.stringify(snake)}`);
          prev = cell;
        }
      }
    }
  });

  it("sends nothing to a client that didn't ask", async () => {
    let boards = 0;
    const human = await colyseus.sdk.create("snake", { vsBot: true, ...joinOptions("me", "#ff0000") });
    human.onMessage(SnakeRoom.messageTypes.BOARD, () => boards++);
    human.send(SnakeRoom.messageTypes.START_GAME);
    await wait(TICK_MS * 4);
    assert.equal(boards, 0);
  });
});
