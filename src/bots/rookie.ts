import { Cell, Direction, cellKey, directionMap, layoutOf } from "../engine";
import { BotView, Decider } from "./view";

/** How a bot plays. */
export interface BotProfile {
  name: string;
  /** Pellets further than this are ignored: in cells across the wrapped board, or on a map in steps round its walls and through its wells. */
  visionRadius: number;
  /**
   * How far it looks into a gap before turning into it: it keeps out of one with fewer free cells than this,
   * or than its own length if that's less, while there's a better way. 0 walks into dead ends.
   */
  lookAhead: number;
}

/** How the rookie plays on the open board. The gauntlet's yardstick, so it never changes. */
export const rookieBotProfile: BotProfile = { name: "Rookie", visionRadius: 8, lookAhead: 0 };

/** How it plays on a map, where walls make many more traps. */
export const rookieMapProfile: BotProfile = { ...rookieBotProfile, lookAhead: 10 };

const directions = Object.keys(directionMap) as Direction[];

/**
 * Hunts the best `score / distance` pellet in view, never steps onto a live
 * body, into a wall or next to a live enemy head, and with nothing in view keeps straight.
 * Pure and deterministic: no RNG.
 *
 * It shies from every head, even a shorter one it would beat head-on: it's
 * the fixed opponent snake-lab's gauntlet bar is measured against, so it
 * keeps the play it had before a head-on went to the longer snake.
 */
export function decide(view: BotView, profile: BotProfile): Direction {
  const { head, movedDirection: moved } = view.self;
  const { width, height } = view.grid;
  const layout = layoutOf(view.map);
  const wrap = (x: number, y: number): Cell => ({ x: (x + width) % width, y: (y + height) % height });
  // Where a step ends up, which is on the twin if it's onto a well.
  const step = (from: Cell, d: Direction) => {
    const onto = wrap(from.x + directionMap[d].x, from.y + directionMap[d].y);
    return layout.twinOf(onto.x, onto.y) ?? onto;
  };

  // Dead snakes are pass-through, matching the room's collision rules.
  const blocked = new Set<string>([...view.self.body, ...(view.map?.walls ?? [])].map(({ x, y }) => cellKey(x, y)));
  const danger = new Set<string>();
  view.others.filter((other) => !other.isDead).forEach((other) => {
    blocked.add(cellKey(other.head.x, other.head.y));
    other.body.forEach(({ x, y }) => blocked.add(cellKey(x, y)));
    directions.forEach((d) => {
      const next = step(other.head, d);
      danger.add(cellKey(next.x, next.y));
    });
  });

  const straight = directions.find((d) => directionMap[d].x === moved.x && directionMap[d].y === moved.y) ?? "r";
  const forward = directions.filter((d) => directionMap[d].x !== -moved.x || directionMap[d].y !== -moved.y);
  const options = profile.lookAhead > 0 ? roomiest(forward) : forward;
  const isSafe = (d: Direction) => {
    const { x, y } = step(head, d);
    return !blocked.has(cellKey(x, y)) && !danger.has(cellKey(x, y));
  };
  /** The ways with room enough beyond them, or if none has the ones with the most. */
  function roomiest(ways: Direction[]): Direction[] {
    const enough = Math.min(profile.lookAhead, view.self.body.length + 1);
    const rooms = ways.map((d) => {
      const seen = new Set<string>([cellKey(head.x, head.y)]);
      const queue = [step(head, d)];
      let room = 0;
      while (queue.length > 0 && room < enough) {
        const cell = queue.shift()!;
        const key = cellKey(cell.x, cell.y);
        if (blocked.has(key) || seen.has(key)) continue;
        seen.add(key);
        room++;
        directions.forEach((n) => queue.push(step(cell, n)));
      }
      return room;
    });
    return ways.filter((_, i) => rooms[i] === Math.max(...rooms));
  }
  const freeBeyond = (d: Direction) => {
    const cell = step(head, d);
    return directions.filter((n) => {
      const { x, y } = step(cell, n);
      return !blocked.has(cellKey(x, y));
    }).length;
  };

  // The safe step to fall back on: straight if it's safe, else the roomiest turn.
  const safest = (ways: Direction[]): Direction | undefined => {
    if (ways.includes(straight) && isSafe(straight)) return straight;
    let best: Direction | undefined;
    let bestRoom = -1;
    ways.filter(isSafe).forEach((d) => {
      const room = freeBeyond(d);
      if (room > bestRoom) { best = d; bestRoom = room; }
    });
    return best;
  };
  const fallback = (): Direction => safest(options) ?? safest(forward) ?? straight;

  const pellets = new Map<string, number>();
  view.food.forEach((f) => {
    const dx = Math.abs(f.x - head.x);
    const dy = Math.abs(f.y - head.y);
    const distance = Math.min(dx, width - dx) + Math.min(dy, height - dy);
    // On a map the straight line says little: the search below measures the way there.
    if (distance > 0 && (view.map || distance <= profile.visionRadius)) pellets.set(cellKey(f.x, f.y), Math.max(pellets.get(cellKey(f.x, f.y)) ?? 0, f.score));
  });
  if (pellets.size === 0) return fallback();

  // BFS over free cells, remembering which first step reached each cell.
  const firstStep = new Map<string, Direction>();
  const dist = new Map<string, number>();
  let frontier: Cell[] = [];
  options.forEach((d) => {
    const cell = step(head, d);
    const key = cellKey(cell.x, cell.y);
    if (blocked.has(key) || dist.has(key)) return;
    dist.set(key, 1);
    firstStep.set(key, d);
    frontier.push(cell);
  });
  while (frontier.length > 0) {
    const next: Cell[] = [];
    frontier.forEach((cell) => {
      const key = cellKey(cell.x, cell.y);
      directions.forEach((d) => {
        const n = step(cell, d);
        const nKey = cellKey(n.x, n.y);
        if (blocked.has(nKey) || dist.has(nKey) || (n.x === head.x && n.y === head.y)) return;
        dist.set(nKey, dist.get(key)! + 1);
        firstStep.set(nKey, firstStep.get(key)!);
        next.push(n);
      });
    });
    frontier = next;
  }

  let target: Direction | undefined;
  let bestValue = -1;
  pellets.forEach((score, key) => {
    const d = dist.get(key);
    if (d === undefined || (view.map && d > profile.visionRadius) || score / d <= bestValue) return;
    bestValue = score / d;
    target = firstStep.get(key);
  });

  return target !== undefined && isSafe(target) ? target : fallback();
}

/** The rookie bot, as a `Decider`. */
export const rookie: Decider = (view) => decide(view, view.map ? rookieMapProfile : rookieBotProfile);
