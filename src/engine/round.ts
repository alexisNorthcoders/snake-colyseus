import { Cell, rulesConfig, spawnCells, startingPositions } from "./config";
import { directionMap } from "./direction";
import { Start } from "./map";
import { NewCell, setTail } from "./tail";
import { GameShape, SnakeShape, TickReport, isRoundOver, roundResult } from "./tick";

/**
 * Starts a round: hands every snake a spawn cell, read from the table at
 * `offset`, and resets it to a fresh one-cell snake heading right, or on a map
 * from its own starts, heading the way each says. Returns the
 * offset the next round starts from, rolled on so the same seat doesn't start
 * in the same corner every round.
 *
 * Nobody is counted in yet: players can still leave during the countdown, so
 * that waits for `beginPlay`.
 */
export const dealRound = <C extends Cell>(
    game: Pick<GameShape<C>, "players" | "map">,
    offset: number,
    newCell: NewCell<C>
): number => {
    const players = [...game.players];

    // Handed out together so no two snakes share a cell.
    const table: Start[] = game.map?.starts ?? startingPositions.map((cell) => ({ ...cell, direction: "r" }));
    const spawns = spawnCells(players.length, offset, table);

    players.forEach(({ snake }, i) => {
        snake.x = spawns[i].x;
        snake.y = spawns[i].y;

        // A turn during the countdown is queued and becomes the first move.
        const { x, y } = directionMap[spawns[i].direction];
        snake.direction.x = x;
        snake.direction.y = y;
        snake.movedDirection = { x, y };
        snake.queuedTurns = [];

        snake.isDead = false;
        snake.size = 1;
        snake.score = 0;
        snake.hunger = 0;
        setTail(snake, [], newCell);
    });

    return (offset + spawns.length) % table.length;
};

/**
 * A timed round's tick limit at `ticksPerSecond`: its length in seconds,
 * rounded to the nearest whole tick.
 */
export const roundTicks = (ticksPerSecond: number) => Math.round(rulesConfig.roundSeconds * ticksPerSecond);

/**
 * The snakes start moving: everyone still in the game is counted alive, and a
 * timed game's clock starts at `tickLimit` ticks, which is recorded as the
 * round's total. An endless game ignores it; its snakes' hunger clocks start
 * from the 0 `dealRound` left them at.
 */
export const beginPlay = (
    game: Pick<GameShape<Cell>, "players" | "aliveCount" | "mode" | "ticksLeft" | "tickLimit">,
    tickLimit?: number
) => {
    game.aliveCount = [...game.players].length;
    if (game.mode !== "endless" && tickLimit !== undefined) {
        game.ticksLeft = tickLimit;
        game.tickLimit = tickLimit;
    }
};

/**
 * Takes a leaving player's snake out of play mid-round, and says whether that
 * leaves the round over, and to whom. A snake that was already dead isn't
 * counted twice.
 */
export const removeFromPlay = (
    game: Pick<GameShape<Cell>, "aliveCount" | "players">,
    snake: Pick<SnakeShape<Cell>, "isDead">
): Omit<TickReport, "events"> => {
    if (!snake.isDead) {
        snake.isDead = true;
        game.aliveCount--;
    }
    return roundResult(game, isRoundOver(game) ? "last-standing" : undefined);
};
