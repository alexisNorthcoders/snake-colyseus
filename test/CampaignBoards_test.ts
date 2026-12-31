import assert from "assert";

import { boards, readBoard } from "../src/campaign/boards";
import { campaignGames } from "../src/campaign";
import { Cell, GameMap, cellKey, directionMap, layoutOf, neighbour, rulesConfig } from "../src/engine";

const ways = Object.values(directionMap);

/** Cells straight ahead that must be clear at a start, and past a well whichever way one comes out. */
const CLEAR_AT_START = 6;
const CLEAR_AFTER_WELL = 3;

/** How a snake gets about on `map`: its open cells, and from each where a step can take it. */
function graphOf(map: GameMap) {
  const layout = layoutOf(map);
  const open: Cell[] = [];
  for (let y = 0; y < map.size; y++) for (let x = 0; x < map.size; x++) if (!layout.isWall(x, y)) open.push({ x, y });
  const next = new Map(open.map((cell) => [cellKey(cell.x, cell.y), ways
    .map((way) => neighbour(map, cell, way))
    .map((onto) => layout.twinOf(onto.x, onto.y) ?? onto)
    .filter(({ x, y }) => !layout.isWall(x, y))
    .map(({ x, y }) => cellKey(x, y))]));
  const back = new Map([...next.keys()].map((key) => [key, [] as string[]]));
  next.forEach((tos, from) => tos.forEach((to) => back.get(to)!.push(from)));
  return { open, next, back };
}

/** How many cells can be reached from the first along `edges`, never through `without`. */
function reached(edges: Map<string, string[]>, without?: string) {
  const first = [...edges.keys()].find((key) => key !== without)!;
  const seen = new Set([first]);
  const queue = [first];
  while (queue.length > 0) edges.get(queue.pop()!)!.forEach((key) => {
    if (key === without || seen.has(key)) return;
    seen.add(key);
    queue.push(key);
  });
  return seen.size;
}

describe("the campaign's boards", () => {
  it("are all used by a game", () => {
    const used = new Set(campaignGames.flatMap((game) => game.board ?? []));
    assert.deepStrictEqual([...used].sort(), [...boards.keys()].sort());
  });

  for (const [id, map] of boards) {
    describe(id, () => {
      const layout = layoutOf(map);
      const { open, next, back } = graphOf(map);

      it("has room for a long snake and all the treasure", () => {
        assert.strictEqual(map.size, 20);
        assert.ok(open.length >= 300, `${open.length} open cells`);
        assert.ok(open.filter(({ x, y }) => !layout.isFoodless(x, y)).length > rulesConfig.foodStorage * 5);
      });

      it("has every open cell in reach of every other", () => {
        assert.deepStrictEqual([reached(next), reached(back)], [open.length, open.length]);
      });

      it("has no dead ends: no one cell cuts part of it off", () => {
        next.forEach((tos, key) => {
          assert.ok(new Set(tos).size >= 2, `${key} has one way out`);
          assert.deepStrictEqual([reached(next, key), reached(back, key)], [open.length - 1, open.length - 1], `without ${key}`);
        });
      });

      it("has walls that read as shapes, of four cells or more", () => {
        const left = new Set(map.walls.map(({ x, y }) => cellKey(x, y)));
        while (left.size > 0) {
          const [first] = left;
          const queue = [first];
          let size = 0;
          left.delete(first);
          while (queue.length > 0) {
            const [x, y] = queue.pop()!.split(",").map(Number);
            size++;
            ways.forEach((way) => {
              const { x: nx, y: ny } = neighbour(map, { x, y }, way);
              if (left.delete(cellKey(nx, ny))) queue.push(cellKey(nx, ny));
            });
          }
          assert.ok(size >= 4, `a wall of ${size} at ${first}`);
        }
      });

      it("has four starts, apart, facing clear floor with no other snake's way across it", () => {
        assert.ok(map.starts.length >= 4);
        const paths = map.starts.map((start) => {
          let at: Cell = start;
          const path = [cellKey(at.x, at.y)];
          for (let i = 0; i < CLEAR_AT_START; i++) {
            at = neighbour(map, at, directionMap[start.direction]);
            assert.ok(!layout.isWall(at.x, at.y) && !layout.twinOf(at.x, at.y), `${start.x},${start.y} soon hits something`);
            path.push(cellKey(at.x, at.y));
          }
          return path;
        });
        const all = paths.flat();
        assert.strictEqual(new Set(all).size, all.length, "two starts lead across each other");
        const gap = (a: number, b: number) => Math.min(Math.abs(a - b), map.size - Math.abs(a - b));
        map.starts.forEach((a, i) => map.starts.slice(i + 1).forEach((b) => assert.ok(gap(a.x, b.x) + gap(a.y, b.y) >= 8)));
      });

      it("has clear floor all round each well", () => {
        map.wells.flat().forEach((well) => ways.forEach((way) => {
          let at: Cell = well;
          for (let i = 0; i < CLEAR_AFTER_WELL; i++) {
            at = neighbour(map, at, way);
            assert.ok(!layout.isWall(at.x, at.y) && !layout.twinOf(at.x, at.y), `${well.x},${well.y}`);
          }
        }));
      });
    });
  }

  it("needs its wells to cross the Great Divide", () => {
    const divide = boards.get("wells-divide")!;
    const { open } = graphOf(divide);
    const without = graphOf({ ...divide, wells: [] });
    assert.ok(reached(without.next) < open.length);
  });
});

describe("reading a board", () => {
  it("knows floor, walls, wells and starts", () => {
    assert.deepStrictEqual(readBoard("b", "#.1.\n>..<\n.^v.\n1..#\n"), {
      id: "b", size: 4, walls: [{ x: 0, y: 0 }, { x: 3, y: 3 }], wells: [[{ x: 2, y: 0 }, { x: 0, y: 3 }]],
      starts: [{ x: 0, y: 1, direction: "r" }, { x: 3, y: 1, direction: "l" }, { x: 1, y: 2, direction: "u" }, { x: 2, y: 2, direction: "d" }]
    });
  });

  for (const [what, text, error] of [
    ["a short row", "..\n.\n", /row 1 has 1 cells/], ["a character it doesn't know", "..\n.x\n", /"x" at 1,1/], ["a well without a twin", "1.\n..\n", /well 1 has 1 ends/]
  ] as const) it(`refuses ${what}`, () => assert.throws(() => readBoard("b", text), error));
});
