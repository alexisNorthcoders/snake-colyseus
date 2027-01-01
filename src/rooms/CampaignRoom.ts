import { Client, ServerError } from "@colyseus/core";
import { pickBot } from "../bots";
import { CampaignGame, boardOf, botsOf, campaignGame, canWinMore, mapOf, progressOf, starsWon } from "../campaign";
import { turn, type Direction, type TickReport, type TurnAnswer } from "../engine";
import { verifyAccount } from "../rankedResults";
import type { CampaignResult } from "../rounds";
import { CampaignState, Snake } from "./schema/SnakeState";
import { RoundVerdict, SnakeRoom } from "./SnakeRoom";

/**
 * One game of the campaign (`create("campaign", { game: "doormat-1" })`): one
 * person, and the game's bots if it has any. It starts on the player's Start
 * message, and goes on until there is no star left to win, the player crashes
 * or the clock runs out. Stars once won stay, so crashing after the first is
 * still a pass. They're decided here: the client only picks the game. A game on
 * a map that isn't for Guests is refused to anyone but an Account.
 */
export class CampaignRoom extends SnakeRoom {
  protected roundKind = "campaign" as const;
  protected reportsBotRounds = false;
  protected seatsStandIn = false;
  protected leavingEnds = true;

  private game!: CampaignGame;

  // Server-only: the one person's session, and the bots' player ids.
  private playerId?: string;
  private botIds: string[] = [];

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

    this.botIds = botsOf(game).map(({ id, name, skin }) => this.seatBot(pickBot(id), undefined, { name, skin }));
    this.state.campaign = new CampaignState();
    this.state.campaign.game = game.id;
    if (game.noLeftTurns) Object.assign(this.state.campaign, { noLeftTurns: true, leftsDropped: 0 });
    if (game.light) this.state.campaign.light = game.light;
    Object.assign(this.state.campaign, progressOf(game, 0, this.standing()));
  }

  protected gameRules() {
    return { map: boardOf(this.game), hungerRules: this.game.hunger };
  }

  /** Only a map that isn't for Guests waits for go-server to say who this is. */
  async onAuth(client: Client, options: any) {
    const map = mapOf(this.game);
    if (map.guests) return true;
    const accountId = await verifyAccount(options?.token);
    if (!accountId) throw new ServerError(401, `${map.name} needs an account`);
    return { accountId };
  }

  /** `onAuth` may have asked go-server already. */
  protected async identify(client: Client, options: any): Promise<string | undefined> {
    return client.auth?.accountId ?? super.identify(client, options);
  }

  protected turnTo(snake: Snake, direction: Direction): TurnAnswer {
    const { noLeftTurns } = this.game;
    const answer = turn(snake, direction, { noLeftTurns });
    if (answer === "left") this.state.campaign.leftsDropped++;
    return answer;
  }

  /** Not drawn from the room's seeded generator, which is the rules' alone. */
  protected botMisses() {
    return Math.random() < (this.game.botMisses ?? 0);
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

  private get bots() {
    return this.botIds.map((id) => ({ id, snake: this.snakeWithId(id)! }));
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
    const { bots } = this;
    // Someone sent Start and left before play: nothing to judge.
    if (!me) return { roundOver: true };

    if (game.seconds === undefined) state.ticksLeft = 0;
    const timeUp = game.seconds !== undefined && state.ticksLeft <= 0;

    campaign.ticks++;
    this.eaten += events.filter((event) => event.kind === "ate" && event.player === this.playerId && event.food.type === game.food).length;
    // Crashing wins nothing on that tick, not even against the last bot when it crashed on it too.
    if (!me.isDead) {
      if (bots.length > 0 && bots.every(({ snake }) => snake.isDead || (timeUp && me.score > snake.score))) campaign.beaten = true;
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

  /** The player once the game is passed; otherwise the best bot still in, unless it did no better. */
  private winnerId(): string | undefined {
    if (this.passed) return this.playerId;
    const me = this.snakeWithId(this.playerId);
    const [best] = this.bots.filter(({ snake }) => !snake.isDead).sort((a, b) => b.snake.score - a.snake.score || b.snake.size - a.snake.size);
    if (!best) return undefined;
    return !me || me.isDead || best.snake.score > me.score ? best.id : undefined;
  }

  /** A game not passed alone is a loss, with nobody to have won it. */
  protected countedWinner(): string | null | undefined {
    return this.winnerId() ?? (this.botIds.length === 0 ? null : undefined);
  }

  /** What was won stays, so walking off with it is no loss. */
  protected leavingLoses() {
    return !this.passed;
  }

  protected campaignResult(): CampaignResult {
    return { game: this.game.id, stars: this.state.campaign.stars };
  }
}
