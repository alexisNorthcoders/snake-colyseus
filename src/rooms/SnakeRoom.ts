import { Room, Client } from "@colyseus/core";
import { GameState, Phase, Player, Snake, PlayerColors, newCoordinates, newFood } from "./schema/SnakeState";
import { BotView, confidences, RosterEntry, Snapshots, Thinker, thinkerFor, pickBot, viewFor } from "../bots";
import { gameConfig } from "../gameConfig";
import { botSkin, skinOf } from "./skins";
import { BotOutcome, reportBotResult } from "../botResults";
import { verifyAccount } from "../rankedResults";
import { CampaignResult, Round, RoundPlayerId, RoundSnake, reportRound, roundPlayers } from "../rounds";
import {
  DiedEvent,
  Direction,
  GameMap,
  HungerRules,
  Rng,
  beginPlay,
  dealRound,
  directionMap,
  layFood,
  layoutOf,
  modeOf,
  mulberry32,
  removeFromPlay,
  tailCells,
  roundTicks,
  tick,
  turn as turnSnake,
  type RoundEndReason,
  type TickReport,
  type TurnAnswer
} from "../engine";

// Which phase may follow which. Start moves lobby to countdown, and the
// countdown's last tick moves it on to playing. "ended" is terminal: rooms are
// single-use, and Play Again means a fresh room.
const transitions: Record<Phase, Phase[]> = {
  lobby: ["countdown"],
  countdown: ["playing", "lobby"],
  playing: ["ended"],
  ended: []
};

const defaultBotReactionTicks = 2;
const maxBotReactionTicks = 4;

/** Why a round ended: the engine's reasons, or a campaign game with nothing left to win. */
export type RoomEndReason = RoundEndReason | "goal";

/** Whether the round is over after a tick, and if so why and who won. */
export type RoundVerdict = Pick<TickReport, "roundOver" | "winnerId"> & { reason?: RoomEndReason };

export class SnakeRoom extends Room<GameState> {
  // Add type definition for your message types
  static messageTypes = {
    MOVE: "move",
    START_GAME: "startGame",
    GAME_STARTED: "gameStarted",
    NEW_PLAYER: "newPlayer",
    GAME_OVER: "gameOver",
    UPDATE_PLAYER: "updatePlayer",
    PING: "ping",
    PONG: "pong",
    RATING_UPDATE: "ratingUpdate",
    BOT_THOUGHT: "botThought",
    BOARD: "board"
  };

  maxClients = 4;

  // Server-only, not synced: where the next round starts reading the spawn
  // table. Clients never needed it.
  private spawnOffset = 0;

  // Server-only: the room's speed, fixed at creation. Synced as `tickMs`, but
  // kept whole here so a timed round's tick limit is worked out from it exactly.
  private ticksPerSecond = gameConfig.fps;

  // Server-only: players who left during the current round, kept so their
  // score still appears in the final rankings. Cleared at each round start.
  private roundLeavers: { id: string; name: string; score: number }[] = [];

  // Server-only: how each player died this round, by id, for the final
  // rankings. Cleared at each round start.
  private roundDeaths = new Map<string, Pick<DiedEvent, "cause" | "by">>();

  // Server-only: the snakes of players who left during the current round, for
  // the report to go-server. Cleared at each round start.
  private leftSnakes: RoundSnake[] = [];

  // Server-only: how many pieces of food each player ate this round, by id.
  // Cleared at each round start.
  private roundMeals = new Map<string, number>();

  // Server-only: when the current round reached play, in ms.
  private playStartedAt = 0;

  // Server-only, never synced: the Account behind each session, once go-server
  // has said so; undefined for a Guest. Nothing waits on it but the report.
  private accountIds = new Map<string, Promise<string | undefined>>();

  // What kind of round go-server is told this room plays.
  protected roundKind: Round["kind"] = "public";

  // Whether leaving during the countdown is already a loss.
  protected countdownLeaverLoses = false;

  // Server-only: the running countdown's timer, cleared when it reaches 0.
  private countdownTimer?: { clear(): void };

  // Server-only: each seated bot by player id: the roster id that plays there
  // (after any fallback to the rookie) and how it plays, from that entry.
  private botSeats = new Map<string, { botId: string; thinker: Thinker }>();

  // Server-only: how many ticks old the bot's view of other snakes is. Fixed at creation.
  private botReactionTicks = defaultBotReactionTicks;

  // Server-only: how many rounds have reached play.
  private roundCount = 0;

  // Whether a round reports to go-server's /bot-results. It does only with
  // this set and exactly one bot seated.
  protected reportsBotRounds = true;

  // Server-only: every random choice the game rules make (not cosmetics like the background)
  // draws from `rng`, derived from `state.seed` at room creation, so the same seed lays out the same food.
  private rng!: Rng;

  // Whether a Start message begins the round. A ranked room never starts on a player's request.
  protected startsOnRequest = true;

  /** Whether a lone player who starts gets the rookie as a Stand-in. A campaign game may be played alone. */
  protected seatsStandIn = true;

  /** Whether a player leaving mid-round ends it, however many snakes are left. A campaign game is nothing without its player. */
  protected leavingEnds = false;

  /** Whether the countdown locks the room. An exhibition stays open to Spectators instead. */
  protected locksOnStart = true;

  // Server-only: whether each live bot's Thought is sent to clients every tick.
  // Set only for a vs-bot room whose creator asked for it.
  protected sendsBotThoughts = false;

  // Server-only: the clients that asked for a Board every tick (join option `boards: true`).
  private boardClients = new Set<Client>();

  // Server-only: those of them that have had the room's map, which goes on one Board only.
  private mapClients = new Set<Client>();

  // Server-only: where every snake was over the last few ticks, for the bot's reaction delay.
  // Made once `botReactionTicks` is known; cleared at each round start.
  private snapshots!: Snapshots;

  /** The only place the phase changes. Returns false, doing nothing, if `to` can't follow the current phase. */
  private transition(to: Phase) {
    if (!transitions[this.state.phase].includes(to)) return false;
    this.state.phase = to;
    return true;
  }

  /** Ends the countdown: the snakes move from the next tick on, and a timed round's clock starts. */
  private beginRound() {
    this.countdownTimer?.clear();
    this.snapshots.clear();
    this.transition("playing");
    this.roundCount++;
    this.playStartedAt = Date.now();
    beginPlay(this.state, this.clockTicks(this.ticksPerSecond));
  }

  /** The ticks on a timed round's clock. A campaign game sets its own. */
  protected clockTicks(ticksPerSecond: number): number {
    return roundTicks(ticksPerSecond);
  }

  /** Lobby to countdown: locks the room, deals out spawns and starts the clock. Does nothing outside the lobby. */
  protected startCountdown() {
    if (!this.transition("countdown")) {
      // A countdown or round is already in progress or over (e.g. a
      // duplicate click before the gameStarted broadcast arrived, or a
      // stale request after the round ended) — ignore it instead of
      // resetting state.
      return;
    }

    // Matchmaking must never place anyone into a room that has started.
    // Never unlocked: the room is single-use.
    if (this.locksOnStart) this.lock();

    this.roundLeavers = [];
    this.leftSnakes = [];
    this.roundDeaths.clear();
    this.roundMeals.clear();

    this.spawnOffset = dealRound(this.state, this.spawnOffset, newCoordinates);
    this.roundDealt();

    console.log("[SnakeRoom] All snake positions initialized");

    // Broadcast start after positions are set
    this.broadcast(SnakeRoom.messageTypes.GAME_STARTED, {}, { afterNextPatch: true });

    this.state.countdown = gameConfig.countdownSeconds;
    if (this.state.countdown <= 0) return this.beginRound();

    this.countdownTimer = this.clock.setInterval(() => {
      this.state.countdown--;
      if (this.state.countdown <= 0) this.beginRound();
    }, gameConfig.countdownTickMs);
  }

  /** Points the snake in direction `key`, ignoring anything that isn't a direction. The engine ignores reversals. */
  private turn(snake: Snake, key: unknown) {
    // hasOwn, not a plain lookup: a key like "toString" would otherwise
    // find a prototype method and write undefined into the synced state.
    if (typeof key !== "string" || !Object.hasOwn(directionMap, key)) return;
    this.turnTo(snake, key as Direction);
  }

  /** Hook: hands a turn to the engine. A campaign game may allow no left turns. */
  protected turnTo(snake: Snake, direction: Direction): TurnAnswer {
    return turnSnake(snake, direction);
  }

  /**
   * Seats a bot, numbered from 1 in seating order. Only called for a room
   * locked against humans: `spawnCells` tops out at 4 snakes, so a bot must
   * never sit in a room that can still fill up. It can go by another name and
   * skin than the roster's. Returns its player id.
   */
  protected seatBot(entry: RosterEntry, colours = new PlayerColors("#8a8a8a", "#5c5c5c", "#ffffff"), { name = entry.name, skin = botSkin(entry.id) } = {}) {
    // The colon can't appear in a session id, so this never collides with one.
    const id = `bot:${this.roomId}:${this.botSeats.size + 1}`;
    this.botSeats.set(id, { botId: entry.id, thinker: thinkerFor(entry) });
    const bot = new Player(id, name, colours);
    bot.isBot = true;
    bot.skin = skin;
    this.state.players.push(bot);
    return id;
  }

  /** The board as `me` sees it, with the bot's reaction delay. */
  private botView(me: Player): BotView {
    return viewFor(this.state, me, this.snapshots);
  }

  /** Hook: whether a bot misses this tick's chance to turn. Asked per bot and tick; only in some campaign games it may. */
  protected botMisses(): boolean {
    return false;
  }

  /** Asks each live bot which way to go; a bot that throws, or misses its chance, keeps its current direction. */
  private steerBots() {
    this.snapshots.record(this.state);
    this.state.players.forEach((player) => {
      if (!player.isBot || player.snake.isDead) return;
      const seat = this.botSeats.get(player.id);
      if (!seat) {
        console.error(`[SnakeRoom] Bot ${player.id} has no seat`);
        return;
      }
      if (this.botMisses()) return;
      try {
        const thought = seat.thinker(this.botView(player));
        this.turn(player.snake, thought.direction);
        // At once, not afterNextPatch: the last one must precede gameOver.
        if (this.sendsBotThoughts) {
          this.broadcast(SnakeRoom.messageTypes.BOT_THOUGHT, {
            playerId: player.id,
            chose: thought.direction,
            ...(thought.outputs && { confidence: confidences(thought.outputs) })
          });
        }
      } catch (error) {
        console.error("[SnakeRoom] Bot decision failed:", error);
      }
    });
  }

  private get inRound() {
    return this.state.phase === "playing";
  }

  /** Hook: what stands on the board, and how snakes starve in a round that isn't endless. Only a campaign game has either. */
  protected gameRules(): { map?: GameMap; hungerRules?: HungerRules } {
    return {};
  }

  onCreate(options: any) {
    this.setState(new GameState());
    const { map, hungerRules } = this.gameRules();
    this.state.map = map;
    this.state.hungerRules = hungerRules;
    if (hungerRules) this.state.hungerTicks = hungerRules.hungerTicks;
    this.state.mode = modeOf(options?.mode);
    const speed = options?.speed;
    this.ticksPerSecond = typeof speed === "number" && Number.isFinite(speed)
      ? Math.min(gameConfig.maxSpeed, Math.max(gameConfig.minSpeed, Math.round(speed)))
      : gameConfig.fps;
    this.state.tickMs = 1000 / this.ticksPerSecond;
    this.state.backgroundNumber = Math.floor(Math.random() * 91) + 1;
    const seed = options?.seed;
    this.state.seed = Number.isInteger(seed) && seed >= 0 && seed < 2 ** 32
      ? seed
      : Math.floor(Math.random() * 2 ** 32);
    this.rng = mulberry32(this.state.seed);

    const ticks = options?.botReactionTicks;
    if (typeof ticks === "number" && Number.isFinite(ticks)) {
      this.botReactionTicks = Math.min(maxBotReactionTicks, Math.max(0, Math.round(ticks)));
    }

    // A private match against a bot: locked before anyone can be matched in.
    if (options?.vsBot === true) {
      this.lock();
      this.roundKind = "bot";
      this.sendsBotThoughts = options.botThoughts === true;
      // The roster snake asked for, or the rookie if it isn't there.
      this.seatBot(pickBot(options.botId));
    }
    this.snapshots = new Snapshots(this.botReactionTicks);

    layFood(this.state, this.rng, newFood);

    // Patches are flushed by hand at the end of each simulation tick (below),
    // so turn off Colyseus's independent 20 Hz patch timer. Left on, a move
    // computed at tick time waits 0–50 ms for the next beat of that unrelated
    // clock before it ships, which reads as stutter against a 125 ms tick.
    this.patchRate = null;

    // Run a single simulation loop for the room's lifetime; update() itself
    // is a no-op while no round is playing. Previously this was (re)started
    // on every "startGame" message, and since Colyseus's setSimulationInterval
    // doesn't clear the previous interval, each "Play Again" click left the
    // old loop running alongside the new one — stacking update() calls per
    // tick and causing snakes to desync/speed up after repeated rounds.
    this.setSimulationInterval((deltaTime) => {
      this.update();

      // Outside update()'s "no round in progress" early return on purpose:
      // this is now the room's only flush, so the lobby needs it too — without
      // it a joining player and mid-lobby colour changes would never reach the
      // other clients. It also drains the afterNextPatch broadcast queue.
      this.broadcastPatch();
      this.sendBoards();
    }, this.state.tickMs);

    // Use the static message types
    this.onMessage(SnakeRoom.messageTypes.MOVE, (client, data) => {
      const player = this.state.players.find(p => p.id === client.sessionId);

      if (player && player.snake && !player.snake.isDead) {
        this.turn(player.snake, data.key);
      }
    });

    this.onMessage(SnakeRoom.messageTypes.START_GAME, (client) => {
      console.log("[SnakeRoom] Received startGame message from", client.sessionId);
      if (!this.startsOnRequest) return;
      // A lone human in a casual room gets the rookie as a Stand-in. A vs-bot
      // room already has its bot; the room locks in startCountdown, right after.
      if (this.seatsStandIn && this.state.phase === "lobby" && this.botSeats.size === 0 && this.state.players.filter(p => !p.isBot).length === 1) {
        this.seatBot(pickBot("rookie"));
      }
      this.startCountdown();
    });

    this.onMessage(SnakeRoom.messageTypes.NEW_PLAYER, (client, message) => {
      // Same guards as a normal join: a repeated message must not add the
      // same player twice, and the room can't exceed its capacity.
      if (this.state.phase !== "lobby") return;
      if (this.state.players.some(p => p.id === client.sessionId)) return;
      if (this.state.players.length >= this.maxClients) return;

      const { name, colours, skin } = message.player;
      // Convert the raw colors object to the expected format
      const formattedOptions = {
        name,
        colours: {
          head: colours.head,
          body: colours.body
        },
        skin
      };
      this.onJoin(client, formattedOptions);
    });

    this.onMessage(SnakeRoom.messageTypes.UPDATE_PLAYER, (client, message) => {
      const player = this.state.players.find(p => p.id === client.sessionId);
      if (!player || this.state.phase !== "lobby") return;

      if (message.colours?.head) player.colours.head = message.colours.head;
      if (message.colours?.body) player.colours.body = message.colours.body;
      if (message.colours?.eyes) player.colours.eyes = message.colours.eyes;
    });

    // Add ping handler
    this.onMessage(SnakeRoom.messageTypes.PING, (client) => {
      client.send(SnakeRoom.messageTypes.PONG, { timestamp: Date.now() });
    });
  }

  /** Whose session this is: an Account's id, or undefined for a Guest. Never rejects. */
  protected identify(client: Client, options: any): Promise<string | undefined> {
    return verifyAccount(options?.token);
  }

  onJoin(client: Client, options: any) {
    if (options?.boards === true) this.boardClients.add(client);
    // Not awaited: neither the join nor the start waits for go-server.
    if (!this.accountIds.has(client.sessionId)) this.accountIds.set(client.sessionId, this.identify(client, options));

    const colors = new PlayerColors(
      options.colours.head,
      options.colours.body,
      options.colours.eyes
    );

    const player = new Player(
      client.sessionId,
      options.name,
      colors
    );

    // Set the id explicitly
    player.id = client.sessionId;
    player.skin = skinOf(options?.skin);

    // If player has a snake, set its playerId too
    if (player.snake) {
      player.snake.playerId = client.sessionId;
    }

    console.log("[SnakeRoom] Player joined:", {
      id: player.id,
      sessionId: client.sessionId,
      name: player.name
    });

    this.state.players.push(player);

    // A full room has no one left to wait for; same path as pressing Start,
    // and a no-op unless the room is still in the lobby.
    // The bot isn't a client, so it doesn't count towards a full room.
    if (this.state.players.filter(p => !p.isBot).length >= this.maxClients) this.startCountdown();
  }

  onLeave(client: Client) {
    this.boardClients.delete(client);
    this.mapClients.delete(client);
    const index = this.state.players.findIndex(p => p.id === client.sessionId);
    if (index !== -1) {
      const [player] = this.state.players.splice(index, 1);
      if (this.inRound || (this.countdownLeaverLoses && this.state.phase === "countdown")) {
        this.leftSnakes.push(this.leavingLoses()
          ? { ...this.snakeOf(player), death: this.roundDeaths.get(player.id)?.cause ?? "left", left: true }
          : this.snakeOf(player));
      }
      // Leaving isn't a death cause, so a leaver keeps none from earlier in the round.
      this.roundDeaths.delete(player.id);
      if (!this.inRound) return;

      this.roundLeavers.push({ id: player.id, name: player.name, score: player.snake.score });

      // A leaver can be the one that leaves a single snake standing. Taken
      // out of the synced list first, so marking the snake dead never syncs.
      const result = removeFromPlay(this.state, player.snake);
      // Whoever leaves mid-round loses to the bot, however the engine scores it.
      if (result.roundOver || this.leavingEnds) this.endRound({ reason: "last-standing", ...result }, "win");
    }
  }

  /**
   * Sends a Board to every client that asked for one: the whole board as it stands, as UTF-8 JSON
   * bytes, so a client with no schema decoder (the Unreal client) can draw it. Tails are in body
   * order, the segment next to the head first. A client's first Board has the room's map, if it
   * has one: it never changes, so the others leave it out.
   */
  private sendBoards() {
    if (this.boardClients.size === 0) return;
    const { phase, countdown, mode, tickMs, ticksLeft, players, foodCoordinates, campaign, map, hungerRules, hungerTicks } = this.state;
    const board = {
      phase, countdown, mode, tickMs, ticksLeft,
      // Cells on a side. The board wraps round at its edges.
      boardSize: layoutOf(map).size,
      // Only where snakes starve.
      ...((hungerRules || mode === "endless") && { hungerTicks }),
      players: players.map(({ id, name, isBot, skin, colours, snake }) => ({
        id, name, isBot, skin,
        colours: { head: colours.head, body: colours.body, eyes: colours.eyes },
        snake: {
          x: snake.x, y: snake.y,
          direction: { x: snake.direction.x, y: snake.direction.y },
          tail: tailCells(snake),
          isDead: snake.isDead, score: snake.score, size: snake.size, hunger: snake.hunger
        }
      })),
      food: foodCoordinates.map(({ x, y, type }) => ({ x, y, type })),
      ...(campaign && { campaign: campaign.toJSON() })
    };
    const bytes = Buffer.from(JSON.stringify(board));
    this.boardClients.forEach((client) => {
      const first = map !== undefined && !this.mapClients.has(client);
      if (first) this.mapClients.add(client);
      client.sendBytes(SnakeRoom.messageTypes.BOARD, first
        ? Buffer.from(JSON.stringify({ ...board, map: { id: map.id, walls: map.walls, wells: map.wells } }))
        : bytes);
    });
  }

  /** How `player`'s round has gone so far, for the report to go-server. */
  private snakeOf({ id, snake }: Player): RoundSnake {
    const death = this.roundDeaths.get(id)?.cause;
    return { id, score: snake.score, length: snake.size, food: this.roundMeals.get(id) ?? 0, ...(death && { death }) };
  }

  /**
   * Reports the round that just ended to go-server if an Account played it.
   * Everything about the round is read at once; only the Accounts may still be
   * on their way.
   */
  private async reportRound(winnerId?: string | null) {
    const snakes = [...this.state.players.map((p) => this.snakeOf(p)), ...this.leftSnakes];
    const round: Omit<Round, "players"> = {
      roundId: `${this.roomId}:${this.roundCount}`,
      startedAt: new Date(this.playStartedAt).toISOString(),
      mode: this.state.mode,
      speed: this.ticksPerSecond,
      kind: this.roundKind,
      durationMs: Math.max(0, Date.now() - this.playStartedAt),
      ...this.campaignResult()
    };
    const who = new Map<string, RoundPlayerId>();
    for (const { id } of snakes) {
      const botId = this.botSeats.get(id)?.botId;
      who.set(id, botId !== undefined ? { botId } : { accountId: await this.accountIds.get(id) });
    }
    await reportRound({ ...round, players: roundPlayers(snakes, who, winnerId) });
  }

  /**
   * Who the round counts as won by, given the winner it ended with; null when everyone lost it. A ranked
   * room gives it to whoever didn't forfeit.
   */
  protected countedWinner(winnerId?: string): string | null | undefined {
    return winnerId;
  }

  /** Whether leaving mid-round is a loss. Not once a campaign game is passed. */
  protected leavingLoses() {
    return true;
  }

  /** Hook: whether the round is over after a tick. The engine says, except in a campaign game. */
  protected judge(report: TickReport): RoundVerdict {
    return report;
  }

  /** Hook: a campaign game's id and the stars won in it, for the report and `gameOver`. */
  protected campaignResult(): CampaignResult | undefined {
    return undefined;
  }

  /** Hook: the round's snakes are dealt and the room is locked. A ranked room notes who plays. */
  protected roundDealt() {}

  /** Hook: the round just ended, with the engine's winner if it named one. A ranked room reports it. */
  protected roundOver(winnerId?: string) {}

  /** One tick: the bots steer, then the engine runs the rules and says whether the round is over. */
  update() {
    if (!this.inRound) return;

    this.steerBots();

    const report = tick(this.state, this.rng, newCoordinates);
    const { events } = report;
    events.forEach((event) => {
      if (event.kind === "ate") this.roundMeals.set(event.player, (this.roundMeals.get(event.player) ?? 0) + 1);
      if (event.kind !== "died") return;
      const { kind, player, ...death } = event;
      this.roundDeaths.set(player, death);
    });
    const verdict = this.judge(report);
    if (verdict.roundOver) this.endRound(verdict);
  }

  /**
   * Announces why the round ended and the winner the engine named in its
   * report (if there is one: see `winnerOf`; a campaign game names its own), with the full ranking, and ends
   * the round. The reason goes in the message because it reaches the client
   * before the patch with the final ticks left and deaths. Each snake that
   * died says how, and into whom; the snakes alive at the end and anyone who
   * left mid-round have no cause.
   */
  private endRound({ reason, winnerId }: { reason?: RoomEndReason; winnerId?: string }, botOutcome?: BotOutcome) {
    const rankings = [
      ...this.state.players.map(p => ({ id: p.id, name: p.name, score: p.snake.score, ...this.roundDeaths.get(p.id) })),
      ...this.roundLeavers
    ].sort((a, b) => b.score - a.score);
    this.roundLeavers = [];

    // Left out, not sent as undefined, when nobody won.
    this.broadcast(SnakeRoom.messageTypes.GAME_OVER, {
      reason,
      ...(winnerId !== undefined && { winnerId }),
      ...this.campaignResult(),
      rankings
    });

    this.transition("ended");

    if (this.reportsBotRounds && this.botSeats.size === 1) {
      const [[botPlayerId, { botId }]] = this.botSeats;
      reportBotResult({
        resultId: `${this.roomId}:${this.roundCount}`,
        botId,
        mode: this.state.mode,
        delay: this.botReactionTicks,
        outcome: botOutcome ?? (winnerId === undefined ? "draw" : winnerId === botPlayerId ? "win" : "loss")
      });
    }
    this.reportRound(this.countedWinner(winnerId)).catch((error) => console.error("[SnakeRoom] Round report failed:", error));
    this.roundOver(winnerId);
  }
}
