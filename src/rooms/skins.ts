/**
 * Snake skins. The clients own the list of skins and how they look; the
 * server only carries each player's skin id to everyone else.
 */

/** A skin id's shape, as go-server's `/appearance` stores it. Unknown ids are kept. */
const SKIN_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** The skins every client knows (the Unreal client's six), which bots pick from. */
export const BOT_SKINS = ["moss", "coral", "hoard", "goblin", "crystal", "torch"] as const;

/** The roster's named bots, each in a skin that suits it. */
const botSkinById: Record<string, string> = {
  rookie: "goblin",
  dummy: "moss",
  "greedy-gus": "coral",
  "gobble-goliath": "hoard",
  "munch-max": "torch"
};

/** The skin a client asked for, or "" if it asked for none or sent something that isn't a skin id. */
export function skinOf(value: unknown): string {
  return typeof value === "string" && SKIN_ID.test(value) ? value : "";
}

/** A bot's skin: fixed per roster id, so a bot always looks the same. */
export function botSkin(botId: string): string {
  const named = botSkinById[botId];
  if (named) return named;
  let hash = 0;
  for (const char of botId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return BOT_SKINS[hash % BOT_SKINS.length];
}
