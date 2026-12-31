import { deliver } from "./deliver";
import type { DeathCause, GameMode } from "./engine";

/** Who played: an Account, a roster bot, or a Guest when neither. */
export type RoundPlayerId = { accountId?: string; botId?: string };

/** How a snake's round went. */
export interface RoundSnake {
  /** The player's id in the room. Never sent. */
  id: string;
  score: number;
  length: number;
  /** Pieces of food eaten. */
  food: number;
  /** How it died, or "left"; absent when it was alive at the end. */
  death?: DeathCause | "left";
  /** Whether its player left before the end, which is a loss whatever else happened. */
  left?: boolean;
}

/** What a campaign game came to. */
export interface CampaignResult {
  /** The game's id. */
  game: string;
  /** Stars won, 0 to 3; 0 when it wasn't passed. */
  stars: number;
}

/** `game` and `stars` are there in a campaign round only. */
export interface Round extends Partial<CampaignResult> {
  roundId: string;
  startedAt: string;
  mode: GameMode;
  /** Ticks per second. */
  speed: number;
  /** `bot` is a private vs-bot room; a public round's Stand-in doesn't make it one. */
  kind: "public" | "bot" | "ranked" | "campaign";
  durationMs: number;
  players: (RoundPlayerId & Omit<RoundSnake, "id" | "left"> & { result: "win" | "loss" | "draw"; place: number })[];
}

/**
 * The players as go-server stores them, best first: the winner, then by score,
 * then by length; equals share a place. Without a winner it's a draw for all
 * who stayed, and with a null one a loss for everyone. An Account in two seats (two tabs) only gets the worse of them,
 * and is a Guest in the other: nobody gains by beating themselves.
 */
export function roundPlayers(snakes: RoundSnake[], who: Map<string, RoundPlayerId>, winnerId?: string | null): Round["players"] {
  const won = (snake: RoundSnake) => snake.id === winnerId && !snake.left;
  const compare = (a: RoundSnake, b: RoundSnake) =>
    Number(won(b)) - Number(won(a)) || b.score - a.score || b.length - a.length;
  const ranked = [...snakes].sort(compare);

  const seated = new Set<string>();
  const identities = new Map<string, RoundPlayerId>();
  for (const { id } of [...ranked].reverse()) {
    const { accountId, botId } = who.get(id) ?? {};
    if (botId !== undefined) identities.set(id, { botId });
    else if (accountId !== undefined && !seated.has(accountId)) {
      seated.add(accountId);
      identities.set(id, { accountId });
    }
  }

  return ranked.map((snake) => {
    const { id, left, ...rest } = snake;
    return {
      ...identities.get(id),
      ...rest,
      result: won(snake) ? "win" : left || winnerId !== undefined ? "loss" : "draw",
      place: 1 + ranked.filter((other) => compare(other, snake) < 0).length
    };
  });
}

/** Logs once, at start-up, if rounds won't be reported. */
export function logRoundsConfig() {
  if (!process.env.BOT_RESULTS_SECRET) console.log("[rounds] BOT_RESULTS_SECRET is not set: Accounts' rounds won't be reported");
}

// Whether we've said that go-server has no /rounds yet.
let saidMissing = false;

/**
 * Tells go-server about a round an Account played, for its record, retrying as
 * a Ranked result does. A round with no Account in it isn't sent. Never
 * throws, so a caller need not wait on it.
 */
export async function reportRound(round: Round): Promise<void> {
  if (!round.players.some((player) => player.accountId !== undefined)) return;
  await deliver({
    path: "/rounds",
    label: "rounds",
    body: round,
    read: async () => { saidMissing = false; },
    drop: (status) => {
      if (status !== 404) return false;
      if (!saidMissing) console.error("[rounds] go-server has no /rounds yet: Accounts' rounds aren't kept until it's updated");
      saidMissing = true;
      return true;
    }
  });
}
