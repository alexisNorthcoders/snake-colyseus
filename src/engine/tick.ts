import { Cell, cellKey, foodScore, rulesConfig } from "./config";
import { Direction, DirectionVector, directionMap } from "./direction";
import { FoodPlacement, pickFreeCell, randomFoodType } from "./food";
import { GameMap, Layout, layoutOf, neighbour } from "./map";
import { GameMode } from "./mode";
import { Rng } from "./rng";
import { NewCell, TailRing, advanceTail, growTail } from "./tail";

/**
 * A snake as the rules see it: the schema `Snake` in the live room, a plain
 * object in a headless game. Changed in place, never copied.
 */
export interface SnakeShape<C extends Cell> extends TailRing<C>, Cell {
    // The way the snake moves next tick, changed field by field since the
    // schema syncs it.
    direction: Cell;
    // The direction the snake last actually moved in, which a turn is checked
    // against when none is queued.
    movedDirection: DirectionVector;
    // Turns not made yet, oldest first, at most `maxQueuedTurns`; one is made
    // each tick. Server-only. Optional so a snake built before the queue
    // existed still works: `turn` starts it.
    queuedTurns?: DirectionVector[];
    size: number;
    score: number;
    // Ticks since the snake last ate, from 0 when the round starts. Only
    // counted where snakes starve (see `starve`): in an endless round, or a
    // game with `hungerRules`.
    hunger: number;
    isDead: boolean;
}

export interface PlayerShape<C extends Cell> {
    id: string;
    snake: SnakeShape<C>;
}

/** A pellet on the board: the schema `Food` in the room, a placement in a headless game. */
export type FoodShape = FoodPlacement;

/** How snakes starve: see `rulesConfig`, which has an endless round's. */
export type HungerRules = Pick<typeof rulesConfig, "hungerTicks" | "starveDrain" | "starveDrainTicks">;

/** The part of the game state a tick reads and changes. */
export interface GameShape<C extends Cell> {
    players: Iterable<PlayerShape<C>>;
    foodCoordinates: Iterable<FoodShape>;
    aliveCount: number;
    // Fixed when the game is created; a game without one is timed.
    mode?: GameMode;
    // What stands on the board, fixed when the game is created; without one
    // it's the open board.
    map?: GameMap;
    // Fixed when the game is created: snakes starve by these, in a timed game
    // too. Without them only an endless game starves them, by `rulesConfig`.
    hungerRules?: HungerRules;
    // Ticks until a timed round runs out, set when play begins and counted
    // down each tick. A game that never set it, or an endless one, has no limit.
    ticksLeft?: number;
    // The ticks a timed round started with, so the time left can be read as a
    // fraction of it; set with `ticksLeft` and never counted down.
    tickLimit?: number;
}

/**
 * How a snake died. `body` is another snake's body; running into your own is
 * `self`. `starved` is a score drained below 0 where snakes starve. `wall` is
 * one of a map's walls.
 */
export type DeathCause = "self" | "body" | "head-on" | "starved" | "wall";

/** A survivor ate `food`, as it was before it respawned, gaining `score` points. */
export interface AteEvent {
    kind: "ate";
    player: string;
    food: Omit<FoodShape, "index">;
    score: number;
}

/** A snake died of `cause`, running into `by` unless it was its own doing, a wall, or it starved. */
export interface DiedEvent {
    kind: "died";
    player: string;
    cause: DeathCause;
    by?: string;
}

export type TickEvent = AteEvent | DiedEvent;

/**
 * Why a round ended: `last-standing` when one snake or none is left alive,
 * `time-up` when a timed round ran out of ticks with more than one alive.
 */
export type RoundEndReason = "last-standing" | "time-up";

/**
 * What a tick did, as events in the order it did them (every pellet eaten,
 * then every death), and whether the round is now over: at most one snake
 * left alive, or a timed round out of ticks. A round that is over says why
 * and names its winner (see `winnerOf`), left out when there's none.
 */
export interface TickReport {
    events: TickEvent[];
    roundOver: boolean;
    reason?: RoundEndReason;
    winnerId?: string;
}

/** Whether the round is over, and if it is why, with its winner if there's one. */
export const roundResult = (
    game: Pick<GameShape<Cell>, "players">,
    reason: RoundEndReason | undefined
): Omit<TickReport, "events"> => {
    if (!reason) return { roundOver: false };
    const winnerId = winnerOf(game);
    return { roundOver: true, reason, ...(winnerId !== undefined && { winnerId }) };
};

/**
 * The one place that decides the snakes have ended a round: one snake or none
 * left alive. A timed round can also run out of ticks, which `tick` checks.
 */
export const isRoundOver = (game: Pick<GameShape<Cell>, "aliveCount">) => game.aliveCount <= 1;

/**
 * The id of the live snake with the highest score, the longer one breaking a
 * tie; none when every snake is dead, or when the best two tie on both. With
 * one snake left alive that is simply the survivor. Dead snakes can't win,
 * however much they scored.
 */
export const winnerOf = (game: Pick<GameShape<Cell>, "players">): string | undefined => {
    const [best, next] = [...game.players]
        .filter(({ snake }) => !snake.isDead)
        .sort((a, b) => b.snake.score - a.snake.score || b.snake.size - a.snake.size);

    if (!best) return;
    if (next && next.snake.score === best.snake.score && next.snake.size === best.snake.size) return;
    return best.id;
};

/** How many turns a snake holds before it makes them, one a tick. */
const maxQueuedTurns = 2;

/** What became of a turn: `left` was dropped because left turns aren't allowed, `dropped` for any other reason. */
export type TurnAnswer = "queued" | "dropped" | "left";

/**
 * Queues a turn in direction `key`, made on the first tick with no earlier
 * turn waiting. It is checked against the last queued turn, or with none the
 * way the snake last moved: a repeat is dropped, and so is a reversal, which
 * would step the head straight back onto the body. A turn arriving with the
 * queue full is dropped too, never replacing one already accepted. With
 * `noLeftTurns` so is a turn to the snake's own left. Says what became of it.
 */
export const turn = (
    snake: Pick<SnakeShape<Cell>, "direction" | "movedDirection" | "queuedTurns">,
    key: Direction,
    { noLeftTurns = false }: { noLeftTurns?: boolean } = {}
): TurnAnswer => {
    const to = directionMap[key];
    const queue = (snake.queuedTurns ??= []);
    if (queue.length >= maxQueuedTurns) return "dropped";

    const last = queue[queue.length - 1] ?? snake.movedDirection;
    if (to.x === last.x && to.y === last.y) return "dropped";
    if (to.x === -last.x && to.y === -last.y) return "dropped";
    // y grows downwards, so left of right is up.
    if (noLeftTurns && to.x === last.y && to.y === -last.x) return "left";

    queue.push({ x: to.x, y: to.y });
    if (queue.length === 1) pointAt(snake, to);
    return "queued";
};

const pointAt = (snake: Pick<SnakeShape<Cell>, "direction">, to: DirectionVector) => {
    snake.direction.x = to.x;
    snake.direction.y = to.y;
};

/**
 * One tick, resolved simultaneously: every live snake moves, then collisions
 * are judged against where everyone ended up, then the survivors eat, then
 * where snakes starve those that didn't eat go hungry and may. Starving
 * after eating means a snake that eats on the tick it would have starved is
 * saved. Everyone who crashed or starved dies together at the end. Judging
 * each snake as it moved made the outcome depend on join order and let two
 * heads meeting on one cell slip past each other.
 *
 * `newCell` makes the segment a snake grows by: a schema `Coordinates` in the
 * room, a plain cell in a headless game.
 */
export const tick = <C extends Cell>(game: GameShape<C>, rng: Rng, newCell: NewCell<C>): TickReport => {
    const live = [...game.players].filter((player) => !player.snake.isDead);

    const layout = layoutOf(game.map);

    const moves = new Map(live.map((player) => {
        const from = cellKey(player.snake.x, player.snake.y);
        const onto = moveSnake(player.snake, layout);
        return [player, { from, onto: cellKey(onto.x, onto.y), to: cellKey(player.snake.x, player.snake.y) }];
    }));

    const dying = findCrashed(moves, layout);

    // A snake that died this tick doesn't eat on its way out: the points
    // would still count towards the final ranking, and the pellet it landed
    // on stays on the board.
    const meals: AteEvent[] = [];
    live.forEach((player) => {
        if (dying.has(player)) return;
        const ate = eat(game, player, rng, newCell);
        if (ate) meals.push(ate);
    });

    // Starved snakes join the crashed ones in `dying`, so they die together
    // and are reported after them.
    const hungerRules = game.hungerRules ?? (game.mode === "endless" ? rulesConfig : undefined);
    if (hungerRules) {
        const fed = new Set(meals.map((meal) => meal.player));
        live.forEach((player) => {
            if (dying.has(player)) return;
            if (fed.has(player.id)) player.snake.hunger = 0;
            else if (starve(player.snake, hungerRules)) dying.set(player, { cause: "starved" });
        });
    }

    const deaths = killAll(game, dying);

    // A timed game runs against the clock once play began with a limit, and
    // the tick that uses up the last of it ends the round, whoever is left.
    let timeUp = false;
    if (game.mode !== "endless" && game.ticksLeft !== undefined) {
        game.ticksLeft--;
        timeUp = game.ticksLeft <= 0;
    }

    // A last tick that also leaves one snake or none alive ended the round the
    // way the snakes saw it: on the deaths, not the clock.
    const reason = deaths.roundOver ? "last-standing" : timeUp ? "time-up" : undefined;
    return { events: [...meals, ...deaths.events], ...roundResult(game, reason) };
};

/**
 * One more tick without food: once the snake has gone `hungerTicks` ticks
 * hungry its score drops by `starveDrain`, on that tick and every
 * `starveDrainTicks` after. Snakes never shrink. Says whether the score is
 * now below 0, which starves the snake.
 */
const starve = (snake: SnakeShape<Cell>, { hungerTicks, starveDrain, starveDrainTicks }: HungerRules) => {
    snake.hunger++;

    const overdue = snake.hunger - hungerTicks;
    if (overdue >= 0 && overdue % starveDrainTicks === 0) snake.score -= starveDrain;
    return snake.score < 0;
};

/**
 * Moves a snake one cell, and says which cell it stepped onto. That's where
 * its head is now, unless it's a well: then the head is out on the twin
 * already, still going the same way. The tail only ever goes where the head
 * was, so it follows through by itself.
 */
const moveSnake = <C extends Cell>(snake: SnakeShape<C>, layout: Layout): Cell => {
    const prevX = snake.x;
    const prevY = snake.y;

    const turned = snake.queuedTurns?.shift();
    if (turned) pointAt(snake, turned);

    const onto = neighbour(layout, snake, snake.direction);
    const { x, y } = layout.twinOf(onto.x, onto.y) ?? onto;
    snake.x = x;
    snake.y = y;
    snake.movedDirection = { x: snake.direction.x, y: snake.direction.y };

    // So `direction` keeps saying where the snake goes next.
    const next = snake.queuedTurns?.[0];
    if (next) pointAt(snake, next);

    advanceTail(snake, { x: prevX, y: prevY });
    return onto;
};

const eat = <C extends Cell>(
    game: GameShape<C>,
    { id, snake }: PlayerShape<C>,
    rng: Rng,
    newCell: NewCell<C>
): AteEvent | undefined => {
    const food = [...game.foodCoordinates].find(food =>
        food.x === snake.x && food.y === snake.y
    );

    if (!food) return;

    // Copied before the pellet respawns in place.
    const eaten = { type: food.type, x: food.x, y: food.y };
    const score = foodScore[food.type];

    snake.size++;
    snake.score += score;
    growTail(snake, newCell);

    respawnFood(game, food, rng);

    return { kind: "ate", player: id, food: eaten, score };
};

/**
 * Moves an eaten pellet to a free cell, in place. Splicing it out and pushing
 * a replacement would shift every later index, making the patch carry the
 * whole food array instead of the three fields that actually changed.
 *
 * A pellet that lands on a snake or on another pellet is a ghost the player
 * can never eat, since food collision only ever finds the first entry for a
 * cell. When there is nowhere free left at all — the snakes and the other
 * pellets between them covering every cell on the board — the pellet stays
 * where it is, under the head that just ate it, and becomes eatable again as
 * soon as the snake's tail moves off it.
 */
const respawnFood = (game: GameShape<Cell>, food: FoodShape, rng: Rng) => {
    const occupied = occupiedCells(game, food);
    const cell = pickFreeCell((x, y) => occupied.has(cellKey(x, y)), rng, game.map);

    if (!cell) return;

    food.x = cell.x;
    food.y = cell.y;
    food.type = randomFoodType(rng);
};

/**
 * Every cell a new pellet has to stay off: snake heads, snake bodies and the
 * pellets already on the board. `ignore` leaves out the pellet being moved,
 * whose own cell is up for grabs again.
 *
 * Dead snakes count: their bodies stay on the board until the next round, so
 * a pellet underneath one would look just as unreachable as a real ghost.
 */
const occupiedCells = (game: GameShape<Cell>, ignore?: FoodShape) => {
    const occupied = new Set<string>();

    for (const { snake } of game.players) {
        occupied.add(cellKey(snake.x, snake.y));
        for (let i = 0; i < snake.tail.length; i++) {
            occupied.add(cellKey(snake.tail[i].x, snake.tail[i].y));
        }
    }

    for (const food of game.foodCoordinates) {
        if (food !== ignore) occupied.add(cellKey(food.x, food.y));
    }

    return occupied;
};

/** How a snake died, and into whom unless it was its own body, a wall or it starved. */
interface Death<P> {
    cause: DeathCause;
    by?: P;
}

/**
 * The live snakes, given in player order with the cell each head moved from,
 * stepped onto and ended up on this tick, that crashed, and how: `wall` when
 * the head is in one, else `head-on` when it landed on
 * another head or swapped cells with one — two tailless snakes side by side
 * would otherwise cross without ever sharing a cell — else `body` when it
 * landed on another snake's body, else `self` on its own.
 *
 * The last two cells only differ at a well, where everything is judged on the
 * twin the head came out on. Two snakes that go down both ends of a pair on
 * the same tick pass each other. A swap is of the cells stepped onto: one
 * leaving a well meets one stepping onto it.
 *
 * A head-on is won by the longest snake in it, by `size` before this tick's
 * meals: it carries on, and can't then die on the bodies of those it beat.
 * Everyone else in it dies, and with a tie for longest nobody survives.
 *
 * A head-on's `by` is the longest of the others, the first in player order
 * breaking a tie; a body's is the first in player order. Every occupied
 * cell is counted once up front, so the cost follows the total number of
 * segments rather than players squared.
 *
 * Dead snakes aren't counted: their bodies stay on the board but can be
 * passed through, and so never show up as `by`.
 */
const findCrashed = <P extends PlayerShape<Cell>>(moves: Map<P, { from: string; onto: string; to: string }>, layout: Layout) => {
    // Each cell's snakes, in player order since `moves` is walked in it. A
    // head-on merges two of these lists, so they are re-sorted.
    const bodies = new Map<string, P[]>();
    const heads = new Map<string, P[]>();
    const steps = new Map<string, P[]>();
    const add = (cells: Map<string, P[]>, key: string, player: P) => {
        const here = cells.get(key);
        if (!here) cells.set(key, [player]);
        else if (here[here.length - 1] !== player) here.push(player);
    };

    moves.forEach(({ from, onto, to }, player) => {
        add(heads, to, player);
        add(steps, `${from}>${onto}`, player);
        const { tail } = player.snake;
        for (let i = 0; i < tail.length; i++) add(bodies, cellKey(tail[i].x, tail[i].y), player);
    });

    const order = new Map([...moves.keys()].map((player, i) => [player, i]));
    const byOrder = (a: P, b: P) => order.get(a)! - order.get(b)!;
    const others = (player: P, ...groups: (P[] | undefined)[]) => groups
        .flatMap((group) => group ?? [])
        .filter((other) => other !== player);

    const crashed = new Map<P, Death<P>>();
    moves.forEach(({ from, onto, to }, player) => {
        // Two heads in one wall both hit the wall, not each other.
        if (layout.isWall(player.snake.x, player.snake.y)) {
            crashed.set(player, { cause: "wall" });
            return;
        }

        const rivals = others(player, heads.get(to), steps.get(`${onto}>${from}`))
            .sort((a, b) => b.snake.size - a.snake.size || byOrder(a, b));
        if (rivals.length > 0 && rivals[0].snake.size >= player.snake.size) {
            crashed.set(player, { cause: "head-on", by: rivals[0] });
            return;
        }

        const body = others(player, bodies.get(to))
            .filter((other) => !rivals.includes(other))
            .sort(byOrder)[0];
        if (body) crashed.set(player, { cause: "body", by: body });
        else if (bodies.get(to)?.includes(player)) crashed.set(player, { cause: "self" });
    });
    return crashed;
};

/**
 * Kills everyone in `dying`, crashed or starved, before deciding whether the
 * round is over, so snakes that die together all miss out on the win — ending
 * the round on the first of them would crown one that is about to die too. A
 * tick where nobody dies never ends the round.
 */
const killAll = <P extends PlayerShape<Cell>>(
    game: GameShape<Cell>,
    dying: Map<P, Death<P>>
): { events: DiedEvent[]; roundOver: boolean } => {
    if (dying.size === 0) return { events: [], roundOver: false };

    const events: DiedEvent[] = [];
    dying.forEach(({ cause, by }, player) => {
        player.snake.isDead = true;
        events.push({ kind: "died", player: player.id, cause, ...(by && { by: by.id }) });
    });
    game.aliveCount -= dying.size;

    return { events, roundOver: isRoundOver(game) };
};
