import { Client, ServerError } from "@colyseus/core";
import { pickBot } from "../bots";
import { CampaignGame, campaignGame, canWinMore, progressOf, starsWon } from "../campaign";
import type { TickReport } from "../engine";
import type { CampaignResult } from "../rounds";
import { CampaignState } from "./schema/SnakeState";
import { RoundVerdict, SnakeRoom } from "./SnakeRoom";

/**
 * One game of the campaign (`create("campaign", { game: "doormat-1" })`): one
 * person, and the game's bot if it has one. It starts on the player's Start
 * message, and goes on until there is no star left to win, the player crashes
 * or the clock runs out. Stars once won stay, so crashing after the first is
 * still a pass. They're decided here: the client only picks the game.
 */
export class CampaignRoom extends SnakeRoom {
  protected roundKind = "campaign" as const;
  protected reportsBotRounds = false;
  protected seatsStandIn = false;

  private game!: CampaignGame;

  // Server-only: the one person's session, and the bot's player id if there's one.
  private playerId?: string;
  private botId?: string;

  // Server-only: how many of the game's `food` the player has eaten.
  private eaten = 0;

  onCreate(options: any) {
    const game = campaignGame(options?.game);
    if (!game) throw new ServerError(404, "No such campaign game");
    this.game = game;

    // Locked before anyone can be matched in; the creator already has a seat.
    this.lock();
    // The game sets the rules, and no seed is taken: a client could pick a lucky one.
    super.onCreate({ mode: "timed", speed: game.speed });

    if (game.bot !== undefined) {
      this.seatBot(pickBot(game.bot));
      this.botId = this.state.players[0].id;
    }
    this.state.campaign = new CampaignState();
    this.state.campaign.game = game.id;
    Object.assign(this.state.campaign, progressOf(game, 0, this.standing()));
  }

  onJoin(client: Client, options: any) {
    this.playerId = client.sessionId;
    super.onJoin(client, options);
  }

  /** 0 without a clock: `judge` never lets that one run out. */
  protected clockTicks(ticksPerSecond: number) {
    return Math.round((this.game.seconds ?? 0) * ticksPerSecond);
  }

  private snakeWithId(id?: string) {
    return this.state.players.find((player) => player.id === id)?.snake;
  }

  private standing() {
    const me = this.snakeWithId(this.playerId);
    const { beaten = false, ticks = 0 } = this.state.campaign ?? {};
    return { length: me?.size ?? 1, score: me?.score ?? 0, eaten: this.eaten, beaten, ticks };
  }

  protected judge({ events }: TickReport): RoundVerdict {
    const { game, state } = this;
    const { campaign } = state;
    const me = this.snakeWithId(this.playerId);
    const bot = this.snakeWithId(this.botId);
    // Someone sent Start and left before play: nothing to judge.
    if (!me) return { roundOver: true };

    if (game.seconds === undefined) state.ticksLeft = 0;
    const timeUp = game.seconds !== undefined && state.ticksLeft <= 0;

    campaign.ticks++;
    this.eaten += events.filter((event) => event.kind === "ate" && event.player === this.playerId && event.food.type === game.food).length;
    // Crashing wins nothing on that tick, not even against a bot that crashed on it too.
    if (!me.isDead) {
      if (bot && (bot.isDead || (timeUp && me.score > bot.score))) campaign.beaten = true;
      campaign.stars = starsWon(game, campaign.stars, this.standing());
    }
    Object.assign(campaign, progressOf(game, campaign.stars, this.standing()));

    const reason = me.isDead ? "last-standing" : timeUp ? "time-up" : canWinMore(game, campaign.stars, campaign.ticks) ? undefined : "goal";
    if (!reason) return { roundOver: false };
    return { roundOver: true, reason, winnerId: this.winnerId() };
  }

  private get passed() {
    return this.state.campaign.stars > 0;
  }

  /** The player once the game is passed; otherwise the bot, unless it did no better. */
  private winnerId(): string | undefined {
    if (this.passed) return this.playerId;
    const me = this.snakeWithId(this.playerId);
    const bot = this.snakeWithId(this.botId);
    if (!bot || bot.isDead) return undefined;
    return !me || me.isDead || bot.score > me.score ? this.botId : undefined;
  }

  /** A game not passed alone is a loss, with nobody to have won it. */
  protected countedWinner(): string | null | undefined {
    return this.winnerId() ?? (this.botId === undefined ? null : undefined);
  }

  /** What was won stays, so walking off with it is no loss. */
  protected leavingLoses() {
    return !this.passed;
  }

  protected campaignResult(): CampaignResult {
    return { game: this.game.id, stars: this.state.campaign.stars };
  }
}
