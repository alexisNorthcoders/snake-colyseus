import { Cell, cellKey, rulesConfig } from "./config";
import { Direction, DirectionVector } from "./direction";

/** Where a snake may start, and which way it faces. */
export interface Start extends Cell {
    direction: Direction;
}

/**
 * What stands on a board, all of it plain data. A game without a map is
 * played on the open board, `rulesConfig.scaleFactor` cells on a side.
 */
export interface GameMap {
    id: string;
    /** Cells on a side. The edges join up, unless a wall stands there. */
    size: number;
    walls: Cell[];
    /** Each well with its twin: a head that steps onto either comes out on the other. */
    wells: [Cell, Cell][];
    /** Dealt out in order, so there are at least as many as there are snakes. */
    starts: Start[];
}

/** A map, ready to be asked about its cells. */
export interface Layout {
    size: number;
    isWall(x: number, y: number): boolean;
    /** Whether food stays off this cell: a wall, a well, or one of the four cells beside a well. */
    isFoodless(x: number, y: number): boolean;
    /** The well a head comes out on when it steps onto this cell; none when it's not a well. */
    twinOf(x: number, y: number): Cell | undefined;
}

const wrapped = (v: number, size: number) => (v >= size ? 0 : v < 0 ? size - 1 : v);

/** The cell next to `from` in direction `way`, across the edge if need be. Says nothing of what stands there. */
export const neighbour = ({ size }: Pick<Layout, "size">, from: Cell, way: DirectionVector): Cell =>
    ({ x: wrapped(from.x + way.x, size), y: wrapped(from.y + way.y, size) });

const fourWays: DirectionVector[] = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }];

const openBoard: Layout = {
    get size() { return rulesConfig.scaleFactor; },
    isWall: () => false,
    isFoodless: () => false,
    twinOf: () => undefined
};

const layouts = new WeakMap<GameMap, Layout>();

/** `map` as a layout, worked out once; the open board without one. */
export const layoutOf = (map?: GameMap): Layout => {
    if (!map) return openBoard;
    const known = layouts.get(map);
    if (known) return known;

    const walls = new Set(map.walls.map(({ x, y }) => cellKey(x, y)));
    const twins = new Map(map.wells.flatMap(([a, b]) => [[cellKey(a.x, a.y), b], [cellKey(b.x, b.y), a]] as const));
    // Treasure beside a well is a trap: overshoot it, or come out on top of
    // it, and the snake is somewhere it didn't mean to be.
    const foodless = new Set([...walls, ...twins.keys()]);
    map.wells.flat().forEach((well) => fourWays.forEach((way) => {
        const { x, y } = neighbour(map, well, way);
        foodless.add(cellKey(x, y));
    }));

    const layout: Layout = {
        size: map.size,
        isWall: (x, y) => walls.has(cellKey(x, y)),
        isFoodless: (x, y) => foodless.has(cellKey(x, y)),
        twinOf: (x, y) => twins.get(cellKey(x, y))
    };
    layouts.set(map, layout);
    return layout;
};
