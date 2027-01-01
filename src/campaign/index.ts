import type { GameMap, HungerRules } from "../engine";
import { boards } from "./boards";
import games from "./games.json";
import maps from "./maps.json";

/** What one star asks for. Everything named has to hold at the same moment. */
export interface Star {
  /** Be this long. */
  length?: number;
  /** Have this many points. */
  score?: number;
  /** Have eaten this many of the game's `food`. */
  eat?: number;
  /** Have beaten the game's bots: each is out while you aren't, or has fewer points than you when the clock ends. */
  beat?: true;
  /** Be alive after this many seconds of play. */
  last?: number;
  /** No later than this many seconds into play. */
  within?: number;
}

/** A part of the campaign: `maps.json` has them in the story's order. */
export interface CampaignMap {
  id: string;
  name: string;
  /** 1 for the first. */
  order: number;
  /** Whether a Guest may play it; otherwise its games are for Accounts. */
  guests: boolean;
}

/** How dark a game on the Dim is: `dusk`, two torches left; `dark`, none, and only what glows; `pitch`, darker still. */
export const lights = ["dusk", "dark", "pitch"] as const;
export type Light = (typeof lights)[number];

/** A bot in a game, perhaps dressed up as someone else. */
export interface CampaignBot {
  /** The roster id of what plays, and what the round is reported as. */
  id: string;
  /** What it's called; the roster's name if not given. */
  name?: string;
  /** What it wears; its usual skin if not given. */
  skin?: string;
}

/** One game of the campaign, all of it data: `games.json` has them in playing order. */
export interface CampaignGame {
  id: string;
  /** The map it's on: a `CampaignMap`'s id. */
  map: string;
  /** The board it's played on, one of `boards/`; the open board when there's none. */
  board?: string;
  name: string;
  /** Ticks per second. */
  speed: number;
  /** The roster id of the one bot in it, playing as itself. */
  bot?: string;
  /** Instead of `bot`: several, or one dressed up. Without either the player is alone. */
  bots?: CampaignBot[];
  /**
   * How often its bots miss a chance to turn and keep going as they were, from 0
   * (never, if not given) to 1: what makes a game with bots easier.
   */
  botMisses?: number;
  /** The clock, in seconds of play; none when there's no limit. A game with a bot always has one. */
  seconds?: number;
  /** The kind of food `eat` counts. */
  food?: string;
  /** Snakes starve, by these rules. */
  hunger?: HungerRules;
  /** The server drops the player's turns to the left. */
  noLeftTurns?: true;
  /** How dark it's drawn; fully lit when not given. Only a look: the Board has everything and the bots play as ever. */
  light?: Light;
  /** What the first, second and third star ask for, each at least as much as the one before. The first passes the game. */
  stars: Star[];
}

export const campaignGames = games as CampaignGame[];

export const campaignGame = (id: unknown): CampaignGame | undefined => campaignGames.find((game) => game.id === id);

export const campaignMaps = maps as CampaignMap[];

/** The map `game` is on. */
export const mapOf = (game: CampaignGame): CampaignMap => campaignMaps.find((map) => map.id === game.map)!;

/** What stands on `game`'s board; nothing on the open one. */
export function boardOf(game: CampaignGame): GameMap | undefined {
  if (game.board === undefined) return undefined;
  const board = boards.get(game.board);
  if (!board) throw new Error(`${game.id} is on board ${game.board}, which doesn't exist`);
  return board;
}

/** `game`'s bots, in the order they sit down. */
export const botsOf = (game: CampaignGame): CampaignBot[] => game.bots ?? (game.bot === undefined ? [] : [{ id: game.bot }]);

/** How the player stands after a tick. */
export interface Standing {
  length: number;
  score: number;
  eaten: number;
  beaten: boolean;
  /** Ticks played so far. */
  ticks: number;
}

/** The ticks a star has to be won in; no limit without a `within`. */
const deadline = (game: CampaignGame, star: Star) => star.within === undefined ? Infinity : Math.round(star.within * game.speed);

/** Whether `star` is won as things stand. */
const isWon = (game: CampaignGame, star: Star, at: Standing) =>
  at.length >= (star.length ?? 0) &&
  at.score >= (star.score ?? 0) &&
  at.eaten >= (star.eat ?? 0) &&
  (at.beaten || !star.beat) &&
  at.ticks >= (star.last ?? 0) * game.speed &&
  at.ticks <= deadline(game, star);

/** The stars won so far, given those won before: a star once won stays. */
export function starsWon(game: CampaignGame, before: number, at: Standing): number {
  let stars = before;
  while (stars < game.stars.length && isWon(game, game.stars[stars], at)) stars++;
  return stars;
}

/** Whether a star is left that a snake still alive on a running clock can win on the next tick or later. */
export const canWinMore = (game: CampaignGame, stars: number, ticks: number) =>
  stars < game.stars.length && ticks < deadline(game, game.stars[stars]);

/** What the game counts towards its stars, whole seconds in one that asks to last: points in a game that only asks to beat a bot. */
export function progressOf(game: CampaignGame, stars: number, at: Standing): { progress: number; target: number } {
  const next = game.stars[stars];
  const counts = (key: "length" | "eat" | "last") => game.stars.some((star) => star[key] !== undefined);
  if (counts("length")) return { progress: at.length, target: next?.length ?? 0 };
  if (counts("eat")) return { progress: at.eaten, target: next?.eat ?? 0 };
  if (counts("last")) return { progress: Math.floor(at.ticks / game.speed), target: next?.last ?? 0 };
  return { progress: at.score, target: next?.score ?? 0 };
}
