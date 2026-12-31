import { Cell, cellKey, foodScore, rulesConfig } from "./config";
import { GameMap, layoutOf } from "./map";
import { Rng } from "./rng";

export interface FoodPlacement extends Cell {
    index: number;
    type: string;
}

// Derived from foodScore rather than listed again: a type that appears in one
// list but not the other scores NaN when it is eaten.
const foodTypes = Object.keys(foodScore);

export const randomFoodType = (rng: Rng): string =>
    foodTypes[Math.floor(rng() * foodTypes.length)];

/**
 * How many random cells to try before giving up on guessing. Every miss is a
 * cell already taken, so on a board that is mostly empty the first guess
 * almost always lands; the budget only matters once the snakes have grown.
 */
const MAX_PROBES = 30;

/**
 * Picks a free cell for a single pellet, asking `isOccupied` about each
 * candidate and drawing from `rng`. Returns null when the board has no free
 * cell left at all. With a map it's on that map's board, off its walls and
 * wells and the cells beside a well.
 */
export const pickFreeCell = (
    isOccupied: (x: number, y: number) => boolean,
    rng: Rng,
    map?: GameMap
): Cell | null => {
    const { size, isFoodless } = layoutOf(map);
    const isTaken = (x: number, y: number) => isFoodless(x, y) || isOccupied(x, y);

    for (let probe = 0; probe < MAX_PROBES; probe++) {
        const x = Math.floor(rng() * size);
        const y = Math.floor(rng() * size);
        if (!isTaken(x, y)) return { x, y };
    }

    // Crowded board: guessing keeps hitting the snakes, so collect what is
    // actually left and pick from that. This is also what makes "there is
    // nowhere to put it" an answer rather than an endless loop.
    const free: Cell[] = [];
    for (let x = 0; x < size; x++) {
        for (let y = 0; y < size; y++) {
            if (!isTaken(x, y)) free.push({ x, y });
        }
    }

    if (free.length === 0) return null;

    return free[Math.floor(rng() * free.length)];
};

/**
 * The board's opening stock of pellets, one per cell: each placement is fed
 * back in as occupied, so no two pellets share a cell.
 */
export const generateFoodCoordinates = (rng: Rng, map?: GameMap): FoodPlacement[] => {
    const placements: FoodPlacement[] = [];
    const placed = new Set<string>();

    for (let index = 0; index < rulesConfig.foodStorage; index++) {
        const cell = pickFreeCell((x, y) => placed.has(cellKey(x, y)), rng, map);
        if (!cell) break;

        placed.add(cellKey(cell.x, cell.y));
        placements.push({ x: cell.x, y: cell.y, index, type: randomFoodType(rng) });
    }

    return placements;
};

/**
 * Lays out the board's opening food from `rng`, making each pellet with
 * `newFood`: a schema `Food` in the room, a plain placement in a headless game.
 */
export const layFood = <F extends FoodPlacement>(
    game: { foodCoordinates: { push(food: F): unknown }; map?: GameMap },
    rng: Rng,
    newFood: (placement: FoodPlacement) => F
) => {
    generateFoodCoordinates(rng, game.map).forEach((placement) => game.foodCoordinates.push(newFood(placement)));
};
