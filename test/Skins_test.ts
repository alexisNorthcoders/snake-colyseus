import assert from "assert";
import { ColyseusTestServer, boot } from "@colyseus/testing";

import appConfig from "../src/app.config";
import { gameConfig } from "../src/gameConfig";
import { SnakeRoom } from "../src/rooms/SnakeRoom";
import { BOT_SKINS, botSkin, skinOf } from "../src/rooms/skins";
import { joinOptions, wait, waitForState, TICK_MS } from "./helpers";

describe("skins", () => {
  describe("skinOf", () => {
    it("keeps any skin id, known or not", () => {
      for (const id of ["hoard", "moss", "my-skin-2", "9lives", "a".repeat(32)]) assert.equal(skinOf(id), id);
    });

    it("turns anything that isn't a skin id into none", () => {
      for (const value of [undefined, null, 5, "", "Hoard", "hoard wyrm", "-hoard", "hoard_wyrm", "#8fd14f", "a".repeat(33), { id: "hoard" }]) {
        assert.equal(skinOf(value), "", String(value));
      }
    });
  });

  describe("botSkin", () => {
    it("gives the roster's named bots their own skins", () => {
      const named = ["rookie", "dummy", "greedy-gus", "gobble-goliath", "munch-max"].map(botSkin);
      assert.equal(new Set(named).size, named.length);
      for (const skin of named) assert.ok(BOT_SKINS.includes(skin as any), skin);
    });

    it("picks the same skin for an unknown bot every time", () => {
      assert.equal(botSkin("some-new-bot"), botSkin("some-new-bot"));
      assert.ok(BOT_SKINS.includes(botSkin("some-new-bot") as any));
    });
  });

  describe("in a room", () => {
    let colyseus: ColyseusTestServer;
    const saved = { ...gameConfig };

    before(async () => { colyseus = await boot(appConfig); });
    after(async () => { await colyseus.shutdown(); });
    beforeEach(async () => {
      await colyseus.cleanup();
      gameConfig.countdownSeconds = 0;
    });
    afterEach(() => Object.assign(gameConfig, saved));

    it("syncs the skin a player joins with", async () => {
      const client = await colyseus.sdk.create("snake", { ...joinOptions("me", "#ff0000"), skin: "hoard" });
      await waitForState(client, () => client.state.players[0]?.skin === "hoard", "the player's skin");
    });

    it("leaves the skin empty when none or a bad one is sent", async () => {
      const plain = await colyseus.sdk.create("snake", joinOptions("plain", "#ff0000"));
      await waitForState(plain, () => plain.state.players.length === 1, "the player");
      assert.equal(plain.state.players[0].skin, "");

      const bad = await colyseus.sdk.create("snake", { ...joinOptions("bad", "#ff0000"), skin: "Hoard Wyrm" });
      await waitForState(bad, () => bad.state.players.length === 1, "the player");
      assert.equal(bad.state.players[0].skin, "");
    });

    it("dresses a bot in its fixed skin and puts skins on the Board", async () => {
      const boards: any[] = [];
      const human = await colyseus.sdk.create("snake", { vsBot: true, botId: "rookie", boards: true, skin: "coral", ...joinOptions("me", "#ff0000") });
      human.onMessage(SnakeRoom.messageTypes.BOARD, (bytes: Uint8Array) => boards.push(JSON.parse(new TextDecoder().decode(bytes))));
      human.send(SnakeRoom.messageTypes.START_GAME);
      await wait(TICK_MS * 3);

      const board = boards[boards.length - 1];
      const skins = Object.fromEntries(board.players.map((p: any) => [p.isBot ? "bot" : "me", p.skin]));
      assert.deepEqual(skins, { me: "coral", bot: botSkin("rookie") });
    });
  });
});
