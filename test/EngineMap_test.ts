import assert from "assert";
import { createHash } from "crypto";

import {
  Cell, Direction, FoodPlacement, GameMap, GameShape, PlayerShape, beginPlay, cellKey, dealRound, directionMap, layFood, layoutOf,
  mulberry32, newPlainCell, setTail, tailCells, tick, turn
} from "../src/engine";
import { Snapshots, decide, rookie, rookieMapProfile, viewFor } from "../src/bots";

type Game = GameShape<Cell> & { players: PlayerShape<Cell>[]; foodCoordinates: FoodPlacement[] };

const snakeAt = (id: string, x: number, y: number, way: Direction, tail: Cell[] = []): PlayerShape<Cell> => {
  const snake = {
    x, y, direction: { ...directionMap[way] }, movedDirection: { ...directionMap[way] },
    tail: [] as Cell[], tailCursor: 0, size: tail.length + 1, score: 0, hunger: 0, isDead: false
  };
  setTail(snake, tail, newPlainCell);
  return { id, snake };
};

/** A map with a wall at 5,5, and wells at 10,10 and 3,15. */
const map: GameMap = { id: "test", size: 20, walls: [{ x: 5, y: 5 }], wells: [[{ x: 10, y: 10 }, { x: 3, y: 15 }]], starts: [] };

const game = (players: PlayerShape<Cell>[], over: Partial<Game> = {}): Game => ({ players, foodCoordinates: [], aliveCount: players.length, map, ...over });
const run = (g: Game) => tick(g, mulberry32(1), newPlainCell);
const deaths = (g: Game) => run(g).events.map((event) => event.kind === "died" ? [event.player, event.cause, event.by] : []);
const head = ({ snake }: PlayerShape<Cell>) => [snake.x, snake.y];

describe("walls", () => {
  it("kill a snake that moves into one, and nobody else", () => {
    assert.deepStrictEqual(deaths(game([snakeAt("a", 4, 5, "r"), snakeAt("b", 4, 6, "r")])), [["a", "wall", undefined]]);
  });

  it("kill both of two heads in one, whatever their lengths", () => {
    const long = snakeAt("long", 5, 4, "d", [{ x: 5, y: 3 }]);
    assert.deepStrictEqual(deaths(game([snakeAt("a", 4, 5, "r"), long])), [["a", "wall", undefined], ["long", "wall", undefined]]);
  });

  it("stand at the edge too, which otherwise joins up", () => {
    const edge = { ...map, walls: [{ x: 0, y: 3 }] };
    const [into, across] = [snakeAt("into", 19, 3, "r"), snakeAt("across", 19, 8, "r")];
    assert.deepStrictEqual(deaths(game([into, across], { map: edge })), [["into", "wall", undefined]]);
    assert.deepStrictEqual(head(across), [0, 8]);
  });
});

describe("wells", () => {
  for (const [way, x, y] of [["r", 9, 10], ["l", 11, 10], ["d", 10, 9], ["u", 10, 11]] as const) {
    it(`bring a head going ${way} out on the twin the same tick, still going ${way}`, () => {
      const a = snakeAt("a", x, y, way);
      const g = game([a]);
      run(g);
      assert.deepStrictEqual([head(a), { ...a.snake.movedDirection }], [[3, 15], directionMap[way]]);
      run(g);
      assert.deepStrictEqual(head(a), [3 + directionMap[way].x, 15 + directionMap[way].y]);
    });
  }

  it("take a long body through behind the head", () => {
    const a = snakeAt("a", 9, 10, "r", [{ x: 8, y: 10 }, { x: 7, y: 10 }, { x: 6, y: 10 }]);
    const g = game([a]);
    run(g);
    run(g);
    assert.deepStrictEqual([head(a), tailCells(a.snake)], [[4, 15], [{ x: 3, y: 15 }, { x: 9, y: 10 }, { x: 8, y: 10 }]]);
    run(g);
    run(g);
    assert.deepStrictEqual(tailCells(a.snake), [{ x: 5, y: 15 }, { x: 4, y: 15 }, { x: 3, y: 15 }]);
  });

  it("make two snakes that step onto one from two sides meet on the twin", () => {
    const [a, b] = [snakeAt("a", 9, 10, "r"), snakeAt("b", 10, 9, "d")];
    assert.deepStrictEqual(deaths(game([a, b])), [["a", "head-on", "b"], ["b", "head-on", "a"]]);
    assert.deepStrictEqual([head(a), head(b)], [[3, 15], [3, 15]]);
  });

  it("let the longer of two that meet at one carry on", () => {
    const g = game([snakeAt("a", 9, 10, "r"), snakeAt("b", 10, 9, "d", [{ x: 10, y: 8 }])]);
    assert.deepStrictEqual(deaths(g), [["a", "head-on", "b"]]);
  });

  it("kill a snake that comes out onto a body, another's or its own", () => {
    const lying = snakeAt("lying", 4, 14, "r", [{ x: 3, y: 14 }, { x: 3, y: 15 }, { x: 3, y: 16 }]);
    assert.deepStrictEqual(deaths(game([snakeAt("a", 9, 10, "r"), lying])), [["a", "body", "lying"]]);
    const own = snakeAt("own", 9, 10, "r", [{ x: 9, y: 11 }, { x: 3, y: 15 }, { x: 3, y: 16 }]);
    assert.deepStrictEqual(deaths(game([own])), [["own", "self", undefined]]);
  });

  it("let two snakes going down both ends at once pass each other", () => {
    const [a, b] = [snakeAt("a", 9, 10, "r"), snakeAt("b", 3, 14, "d")];
    assert.deepStrictEqual(deaths(game([a, b])), []);
    assert.deepStrictEqual([head(a), head(b)], [[3, 15], [10, 10]]);
  });

  it("don't let a snake stepping on slip past one stepping off", () => {
    const [off, on] = [snakeAt("off", 3, 15, "r"), snakeAt("on", 4, 15, "l")];
    assert.deepStrictEqual(deaths(game([off, on])), [["off", "head-on", "on"], ["on", "head-on", "off"]]);
  });
});

describe("treasure and starts on a map", () => {
  it("keep off walls, wells and the four cells beside a well", () => {
    const { isFoodless } = layoutOf(map);
    const foodless = Array.from({ length: 400 }, (_, i) => [i % 20, Math.floor(i / 20)]).filter(([x, y]) => isFoodless(x, y)).map(([x, y]) => cellKey(x, y));
    assert.deepStrictEqual(foodless.sort(), ["5,5", "10,10", "9,10", "11,10", "10,9", "10,11", "3,15", "2,15", "4,15", "3,14", "3,16"].sort());
    for (let seed = 0; seed < 300; seed++) {
      const g = game([]);
      layFood(g, mulberry32(seed), (placement) => placement);
      assert.strictEqual(g.foodCoordinates.length, 20);
      g.foodCoordinates.forEach(({ x, y }) => assert.ok(!isFoodless(x, y), `${x},${y}`));
    }
  });

  it("keep eaten treasure off them too, with hardly a cell left", () => {
    // Everything but the top three rows is wall, bar the one the well is in.
    const walls = Array.from({ length: 340 }, (_, i) => ({ x: i % 20, y: 3 + Math.floor(i / 20) }));
    const tight: GameMap = { id: "tight", size: 20, walls, wells: [], starts: [] };
    for (let seed = 0; seed < 50; seed++) {
      const g = game([snakeAt("a", 1, 1, "r")], { map: tight, foodCoordinates: [{ x: 2, y: 1, index: 0, type: "chili" }] });
      tick(g, mulberry32(seed), newPlainCell);
      assert.ok(g.foodCoordinates[0].y < 3);
      assert.strictEqual(g.players[0].snake.score, 50);
    }
  });

  it("deal the map's starts in order, facing their way, and refuse more snakes than there are", () => {
    const started: GameMap = { ...map, starts: [{ x: 1, y: 2, direction: "d" }, { x: 8, y: 9, direction: "l" }] };
    const g = game(["a", "b"].map((id) => snakeAt(id, 0, 0, "r")), { map: started });
    assert.strictEqual(dealRound(g, 0, newPlainCell), 0);
    assert.deepStrictEqual(g.players.map((p) => [...head(p), { ...p.snake.direction }]), [[1, 2, { x: 0, y: 1 }], [8, 9, { x: -1, y: 0 }]]);
    assert.throws(() => dealRound(game(["a", "b", "c"].map((id) => snakeAt(id, 0, 0, "r")), { map: started }), 0, newPlainCell), /3 snakes but only 2/);
  });

  it("follow the map's size", () => {
    const a = snakeAt("a", 23, 3, "r");
    const g = game([a], { map: { id: "big", size: 24, walls: [], wells: [], starts: [] } });
    run(g);
    assert.deepStrictEqual(head(a), [0, 3]);
  });
});

describe("no left turns", () => {
  it("drops a turn to the snake's own left, whichever way it's going", () => {
    for (const [way, left, right] of [["r", "u", "d"], ["d", "r", "l"], ["l", "d", "u"], ["u", "l", "r"]] as const) {
      const { snake } = snakeAt("a", 5, 5, way);
      assert.strictEqual(turn(snake, left, { noLeftTurns: true }), "left");
      assert.strictEqual(turn(snake, right, { noLeftTurns: true }), "queued");
      assert.strictEqual(snake.queuedTurns!.length, 1);
      // Judged against the turn already waiting.
      assert.strictEqual(turn(snake, way, { noLeftTurns: true }), "left");
      assert.strictEqual(turn(snake, way), "queued");
      assert.strictEqual(turn(snake, left), "dropped");
    }
  });
});

describe("starving in a timed game", () => {
  it("goes by the game's own rules, and only when it has some", () => {
    const hungerRules = { hungerTicks: 3, starveDrain: 7, starveDrainTicks: 2 };
    const scores = (over: Partial<Game>) => {
      const a = snakeAt("a", 0, 0, "r");
      a.snake.score = 10;
      const g = game([a], { mode: "timed", ...over });
      return Array.from({ length: 5 }, () => { if (!a.snake.isDead) run(g); return a.snake.score; });
    };
    assert.deepStrictEqual(scores({ hungerRules }), [10, 10, 3, 3, -4]);
    assert.deepStrictEqual(scores({}), [10, 10, 10, 10, 10]);
  });
});

describe("the rookie on a map", () => {
  const see = (me: PlayerShape<Cell>, food: Cell[], over: Partial<GameMap> = {}, others: PlayerShape<Cell>[] = []) =>
    viewFor(game([me, ...others], { map: { ...map, ...over }, foodCoordinates: food.map((cell, index) => ({ ...cell, index, type: "redApple" })) }), me, new Snapshots(0));

  it("sees the map only when there is one", () => {
    const me = snakeAt("a", 4, 5, "r");
    assert.strictEqual(see(me, []).map!.id, "test");
    assert.ok(!("map" in viewFor(game([me], { map: undefined }), me, new Snapshots(0))));
  });

  it("turns before a wall, and goes round one to a treasure", () => {
    assert.notStrictEqual(rookie(see(snakeAt("a", 4, 5, "r"), [])), "r");
    assert.notStrictEqual(rookie(see(snakeAt("a", 4, 5, "r"), [{ x: 6, y: 5 }])), "r");
  });

  it("goes through a well when that's the short way", () => {
    assert.strictEqual(rookie(see(snakeAt("a", 10, 12, "r"), [{ x: 3, y: 12 }])), "u");
  });

  it("measures the way round walls, not across them", () => {
    // One cell away through the wall, and far round it.
    const walls = Array.from({ length: 19 }, (_, y) => ({ x: 5, y })).concat(Array.from({ length: 19 }, (_, y) => ({ x: 15, y })));
    assert.strictEqual(rookie(see(snakeAt("a", 4, 5, "u"), [{ x: 6, y: 5 }], { walls, wells: [] })), "u");
  });

  it("keeps out of a gap smaller than itself, which it would walk into without looking", () => {
    // A pocket two cells deep to the right, with a treasure in it.
    const walls = [{ x: 9, y: 4 }, { x: 10, y: 4 }, { x: 11, y: 5 }, { x: 9, y: 6 }, { x: 10, y: 6 }];
    const me = () => snakeAt("a", 8, 5, "r", [1, 2, 3, 4, 5].map((n) => ({ x: 8 - n, y: 5 })));
    const view = see(me(), [{ x: 10, y: 5 }], { walls, wells: [] });
    assert.strictEqual(decide(view, { ...rookieMapProfile, lookAhead: 0 }), "r");
    assert.notStrictEqual(rookie(view), "r");
  });
});

describe("a game without a map", () => {
  // Hashes of every tick, as rules v3 played them before there were maps (engine 5.2.0). Ranked, the trained bots
  // and the gauntlet rest on this: if it fails, a rule or the rookie changed for everyone.
  for (const [mode, count, hash] of [["timed", 1, "f18d2791810c2f69"], ["timed", 4, "ddfc97f0f33ecaf3"], ["endless", 2, "f58ecaed1e01de47"]] as const) {
    it(`plays as it always did: ${mode}, ${count} rookies`, () => {
      const hashed = createHash("sha256");
      for (let seed = 0; seed < 10; seed++) {
        const rng = mulberry32(seed);
        const g: any = { mode, players: Array.from({ length: count }, (_, i) => snakeAt(`r${i}`, 0, 0, "r")), foodCoordinates: [], aliveCount: 0 };
        layFood(g as Game, rng, (placement) => ({ ...placement }));
        dealRound(g, seed % 4, newPlainCell);
        beginPlay(g, 600);
        const snapshots = new Snapshots(2);
        for (let n = 0; n < 600 && g.players.some((p: any) => !p.snake.isDead); n++) {
          snapshots.record(g);
          g.players.filter((p: any) => !p.snake.isDead).forEach((p: any) => turn(p.snake, rookie(viewFor(g, p, snapshots))));
          hashed.update(JSON.stringify([tick(g as Game, rng, newPlainCell), g.players.map(({ snake }: any) => [snake.x, snake.y, snake.score, snake.hunger, tailCells(snake)]), g.foodCoordinates]));
        }
      }
      assert.strictEqual(hashed.digest("hex").slice(0, 16), hash);
    });
  }
});
