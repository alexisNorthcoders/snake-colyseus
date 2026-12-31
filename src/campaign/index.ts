import games from "./games.json";

/** What one star asks for. Everything named has to hold at the same moment. */
export interface Star {
  /** Be this long. */
  length?: number;
  /** Have this many points. */
  score?: number;
  /** Have eaten this many of the game's `food`. */
  eat?: number;
  /** Have beaten the game's bot: it's out while you aren't, or you have more points when the clock ends. */
  beat?: true;
  /** No later than this many seconds into play. */
  within?: number;
}

/** One game of the campaign, all of it data: `games.json` has them in playing order. */
export interface CampaignGame {
  id: string;
  /** The map it's on. */
  map: string;
  name: string;
  /** Ticks per second. */
  speed: number;
  /** The roster id of the bot in it; none when the player is alone. */
  bot?: string;
  /** The clock, in seconds of play; none when there's no limit. A game with a bot always has one. */
  seconds?: number;
  /** The kind of food `eat` counts. */
  food?: string;
  /** What the first, second and third star ask for, each at least as much as the one before. The first passes the game. */
  stars: Star[];
}

export const campaignGames = games as CampaignGame[];

export const campaignGame = (id: unknown): CampaignGame | undefined => campaignGames.find((game) => game.id === id);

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

/** What the game counts towards its stars: points in a game that only asks to beat a bot. */
export function progressOf(game: CampaignGame, stars: number, at: Standing): { progress: number; target: number } {
  const next = game.stars[stars];
  const counts = (key: "length" | "eat") => game.stars.some((star) => star[key] !== undefined);
  if (counts("length")) return { progress: at.length, target: next?.length ?? 0 };
  if (counts("eat")) return { progress: at.eaten, target: next?.eat ?? 0 };
  return { progress: at.score, target: next?.score ?? 0 };
}
