import { Schema, ArraySchema, type } from "@colyseus/schema";
import { Cell, DirectionVector, FoodPlacement, GameMap, GameMode, HungerRules, advanceTail, growTail, rulesConfig, setTail } from "../../engine";
import { gameConfig } from "../../gameConfig";

// Re-exported so readers of the schema keep one import for the tail's body order.
export { tailCells } from "../../engine";

export class Coordinates extends Schema {
    @type("number") x: number = 0;
    @type("number") y: number = 0;

    constructor(x: number = 0, y: number = 0) {
        super();
        this.x = x;
        this.y = y;
    }
}

export const newCoordinates = (x: number, y: number) => new Coordinates(x, y);

/**
 * The tail is a ring buffer laid out by the engine's tail functions (see
 * `engine/tail`); the methods below only delegate to them. Clients read it
 * back with `tailCells`.
 */
export class Snake extends Schema {
    @type("number") x: number = 0;
    @type("number") y: number = 0;
    // Ring order, not body order: change it only through the methods below,
    // or the cursor stops pointing at the oldest segment.
    @type([Coordinates]) tail = new ArraySchema<Coordinates>();
    @type("number") tailCursor: number = 0;
    @type("boolean") isDead: boolean = false;
    @type("number") score: number = 0;
    @type("number") size: number = 0;
    // Ticks since the snake last ate. Counted only where snakes starve, in an
    // endless round or a campaign game that says so: the score starts draining once it reaches the game's `hungerTicks`.
    @type("number") hunger: number = 0;
    @type(Coordinates) direction: Coordinates = new Coordinates();
    @type("string") playerId: string = "";

    // Server-only, not synced: the direction the snake last actually moved in,
    // and the turns it hasn't made yet (see the engine's `turn`).
    movedDirection: DirectionVector = { x: 0, y: 0 };
    queuedTurns: DirectionVector[] = [];

    /** Replaces the whole tail with `cells`, given newest first. */
    setTail(cells: Cell[]) { setTail(this, cells, newCoordinates); }

    /** Moves the tail up behind the head, which has just left `vacated`. */
    advanceTail(vacated: Cell) { advanceTail(this, vacated); }

    /** Adds a segment on top of the tail's last one, or on the head. */
    growTail() { growTail(this, newCoordinates); }
}

export class PlayerColors extends Schema {
    @type("string") head: string;
    @type("string") body: string;
    @type("string") eyes: string;

    constructor(head?: string, body?: string, eyes?: string) {
        super();
        this.head = head || "#ffffff";
        this.body = body || "#ffffff";
        this.eyes = eyes || "#ffffff";
    }
}

export class Player extends Schema {
    @type("string") id: string;
    @type("string") name: string;
    @type(PlayerColors) colours: PlayerColors;
    @type(Snake) snake: Snake;
    // A virtual player run by the server: no socket, no client.
    @type("boolean") isBot: boolean = false;
    // The snake's skin id, drawn by clients that know it; empty when none.
    @type("string") skin: string = "";

    constructor(id: string, name: string, colours: PlayerColors) {
        super();
        this.id = id;
        this.name = name;
        this.colours = colours;
        this.snake = new Snake();
        this.snake.playerId = id;  // Set the snake's playerId too
    }
}

export class Food extends Schema {
    @type("number") x: number = 0;
    @type("number") y: number = 0;
    @type("number") index: number = 0;
    @type("string") type: string = "redApple";
}

/** A synced pellet from a placement the engine picked. */
export const newFood = ({ x, y, index, type }: FoodPlacement) => {
    const food = new Food();
    food.x = x;
    food.y = y;
    food.index = index;
    food.type = type;
    return food;
};

/** How a campaign game is going, for its one player. The game itself is `game`'s entry in `GET /campaign`. */
export class CampaignState extends Schema {
    @type("string") game: string = "";
    // Stars won so far. They only go up, and the first one passes the game.
    @type("number") stars: number = 0;
    // What the game counts (length, points, its food eaten, or whole seconds lasted) and how much
    // of it the next star asks for: 0 when it asks for none, or none is left.
    @type("number") progress: number = 0;
    @type("number") target: number = 0;
    // Whether all the game's bots are beaten; false in a game without one.
    @type("boolean") beaten: boolean = false;
    // Ticks of play so far. The clock's own are the state's `ticksLeft`, with
    // a `tickLimit` of 0 when the game has no clock.
    @type("number") ticks: number = 0;
    // Only in a game without left turns: that it is one, and how many the
    // server has dropped, so a client can say why nothing happened.
    @type("boolean") noLeftTurns?: boolean;
    @type("number") leftsDropped?: number;
    // Only in a game in the dark: how dark a client draws it, `dusk`, `dark` or `pitch`.
    @type("string") light?: string;
}

export type Phase = "lobby" | "countdown" | "playing" | "ended";

export class GameState extends Schema {
    @type("string") phase: Phase = "lobby";
    @type("number") countdown: number = 0;
    // The kind of round the room plays, fixed at room creation.
    @type("string") mode: GameMode = "timed";
    // Length of one simulation tick in ms, fixed at room creation, so clients can pace their animation.
    @type("number") tickMs: number = 1000 / gameConfig.fps;
    // Seed of the room's rule RNG, fixed at room creation, so the room's food can be replayed from it.
    @type("number") seed: number = 0;
    @type("number") aliveCount: number = 0;
    // Ticks left in a timed round, counted down each tick; this times `tickMs` is the ms left. Unused in an endless round.
    @type("number") ticksLeft: number = 0;
    // The ticks a timed round started with, so clients can show the time left as a fraction of it.
    @type("number") tickLimit: number = 0;
    // Ticks a snake can go without food before its score starts draining,
    // where snakes starve, so clients know when to show the hunger bar.
    @type("number") hungerTicks: number = rulesConfig.hungerTicks;
    @type("number") backgroundNumber: number = 0;
    @type([Player]) players = new ArraySchema<Player>();
    @type([Food]) foodCoordinates = new ArraySchema<Food>();
    // Only in a campaign room.
    @type(CampaignState) campaign?: CampaignState;

    // Server-only, not synced, fixed at room creation: what stands on the
    // board, and how snakes starve in a round that isn't endless. The Board
    // carries the map to clients that ask for Boards.
    map?: GameMap;
    hungerRules?: HungerRules;
}