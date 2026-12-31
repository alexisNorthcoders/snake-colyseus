import { Cell, Direction, FoodShape, GameMap, GameMode, GameShape, PlayerShape, foodScore, layoutOf, modeOf, tailCells } from "../engine";

/** Everything a human player could see this tick, as plain data. */
export interface BotView {
  grid: { width: number; height: number };
  // Its walls and wells; absent on the open board. The trained bots don't look at it.
  map?: GameMap;
  mode: GameMode;
  // The timer: ticks left in a timed round and the ticks it started with,
  // both 0 in a round with no limit (every endless one).
  ticksLeft: number;
  tickLimit: number;
  // Its score, and its hunger clock: ticks since it last ate, only counted where snakes starve.
  self: { head: Cell; body: Cell[]; movedDirection: { x: number; y: number }; score: number; hunger: number };
  others: { head: Cell; body: Cell[]; isDead: boolean }[];
  food: { x: number; y: number; type: string; score: number }[];
}

/** How a bot plays: which way to go next, from what it sees. Pure. */
export type Decider = (view: BotView) => Direction;

/**
 * A decision with the scores behind it: `outputs` are a brain's raw outputs in
 * the order left, straight, right. A scripted bot has none.
 */
export interface Thought {
  direction: Direction;
  outputs?: number[];
}

/** How a bot plays, with its reasoning: a `Decider` that shows its scores. Pure. */
export type Thinker = (view: BotView) => Thought;

/** The part of a game a bot's view is built from: the schema state in the room, plain objects headless. */
export interface ViewedGame extends Pick<GameShape<Cell>, "mode" | "map" | "ticksLeft" | "tickLimit"> {
  players: Iterable<PlayerShape<Cell>>;
  foodCoordinates: Iterable<FoodShape>;
}

type SeenSnake = BotView["others"][number];

const seenSnake = ({ snake }: PlayerShape<Cell>): SeenSnake =>
  ({ head: { x: snake.x, y: snake.y }, body: tailCells(snake), isDead: snake.isDead });

/**
 * Where every snake was over the last `delay + 1` ticks, oldest first: what a
 * bot's reaction delay reads from. Record once a tick, before the bots steer;
 * clear at round start.
 */
export class Snapshots {
  private ticks: Map<string, SeenSnake>[] = [];

  constructor(readonly delay: number) {}

  /** Records where every snake is now, forgetting any tick older than `delay` before it. */
  record(game: Pick<ViewedGame, "players">) {
    const snapshot = new Map<string, SeenSnake>();
    for (const player of game.players) snapshot.set(player.id, seenSnake(player));
    this.ticks.push(snapshot);
    if (this.ticks.length > this.delay + 1) this.ticks.shift();
  }

  /** Forgets every tick recorded, as at round start. */
  clear() {
    this.ticks = [];
  }

  /** The player's snake as it was `delay` ticks ago; early in a round, before that many ticks exist, the oldest recorded. */
  past(id: string): SeenSnake | undefined {
    return this.ticks[0]?.get(id);
  }
}

/**
 * The board as player `me` sees it: its own snake and the food as they are
 * now, other snakes as `snapshots` last saw them `delay` ticks ago (or as they
 * are now, if they were never recorded).
 */
export function viewFor(game: ViewedGame, me: PlayerShape<Cell>, snapshots: Snapshots): BotView {
  const { head, body } = seenSnake(me);
  const mode = modeOf(game.mode);
  const clocked = mode === "timed" && game.tickLimit !== undefined;
  const { size } = layoutOf(game.map);
  return {
    grid: { width: size, height: size },
    ...(game.map && { map: game.map }),
    mode,
    ticksLeft: clocked ? game.ticksLeft ?? 0 : 0,
    tickLimit: clocked ? game.tickLimit : 0,
    self: { head, body, movedDirection: { ...me.snake.movedDirection }, score: me.snake.score, hunger: me.snake.hunger },
    others: [...game.players].filter((p) => p !== me).map((p) => snapshots.past(p.id) ?? seenSnake(p)),
    food: [...game.foodCoordinates].map((f) => ({ x: f.x, y: f.y, type: f.type, score: foodScore[f.type] }))
  };
}
