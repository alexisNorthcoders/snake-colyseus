/*
 * The values the rules are played by: the board, the pellets, their scores,
 * the spawn table and a timed round's length. Changing any of them changes
 * the game, so bump `RULES_VERSION` with it.
 */

export const rulesConfig = {
    // The board is `scaleFactor` cells on a side.
    scaleFactor: 20,
    // Pellets on the board at once.
    foodStorage: 20,
    // Starvation, in endless rounds only: once a snake has gone
    // `hungerTicks` ticks without food its score drops by `starveDrain`,
    // and again every `starveDrainTicks` ticks until it eats. A score
    // below 0 starves it.
    hungerTicks: 80,
    starveDrain: 5,
    starveDrainTicks: 8,
    // Seconds of play in a timed round; `roundTicks` turns it into a tick
    // limit at a given speed.
    roundSeconds: 180,
}

/**
 * One cell per quadrant, each ten cells from its neighbours: on a board that
 * wraps round, that is as far apart as two snakes can start.
 */
export const startingPositions = [{ x: 5, y: 5 }, { x: 15, y: 5 }, { x: 5, y: 15 }, { x: 15, y: 15 }]

export const foodScore: { [key: string]: number } = {
    redApple: 10,
    greenApple: 20,
    yellowApple: 15,
    banana: 25,
    cherry: 30,
    chili: 50,
    strawberry: 40
};

export interface Cell {
    x: number;
    y: number;
}

/** Board cells are keyed as strings so they can live in a Set. */
export const cellKey = (x: number, y: number) => `${x},${y}`;

/**
 * The spawn cells for a round of `count` snakes, read from the table (a map's
 * own, if it has one) starting at `offset` and wrapping round. Consecutive entries of a table with no
 * duplicates are always distinct, so this only has to refuse a round with
 * more snakes than there are cells.
 */
export const spawnCells = <C extends Cell = Cell>(count: number, offset: number, table: readonly C[] = startingPositions as C[]): C[] => {
    if (count > table.length) {
        throw new Error(`${count} snakes but only ${table.length} spawn cells`);
    }

    return Array.from({ length: count }, (_, i) =>
        table[(offset + i) % table.length]);
};
