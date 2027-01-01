import config from "@colyseus/tools";
import { monitor } from "@colyseus/monitor";
import { playground } from "@colyseus/playground";

/**
 * Import your Room files
 */
import { SnakeRoom } from "./rooms/SnakeRoom";
import { RankedRoom } from "./rooms/RankedRoom";
import { ExhibitionRoom } from "./rooms/ExhibitionRoom";
import { CampaignRoom } from "./rooms/CampaignRoom";
import { campaignGames, campaignMaps } from "./campaign";
import { modeOf } from "./engine";
import { rosterListing } from "./bots";
import { logBotResultsConfig } from "./botResults";
import { logRankedResultsConfig } from "./rankedResults";
import { logRoundsConfig } from "./rounds";

export default config({
    initializeGameServer: (gameServer) => {
        logBotResultsConfig();
        logRankedResultsConfig();
        logRoundsConfig();
        /**
         * Define your room handlers:
         */
        // Rooms are matched by speed and mode: a joinOrCreate never lands in a
        // room at another speed or of another mode.
        const snake = gameServer.define('snake', SnakeRoom).filterBy(['speed', 'mode']);
        // A missing option is left out of the filter, so a join that sends no
        // mode would match rooms of every mode. The mode is always filled in
        // instead, the way the room reads it, for the room's listing and for
        // every join alike: a modeless client only ever meets timed rooms.
        const filterOptions = snake.getFilterOptions.bind(snake);
        snake.getFilterOptions = (options) => ({ ...filterOptions(options), mode: modeOf(options?.mode) });
        // The Ranked queue: always timed at the default speed, so nothing to filter by.
        gameServer.define('ranked', RankedRoom);
        // An Exhibition is private to its creator, so nothing to filter by.
        gameServer.define('exhibition', ExhibitionRoom);
        // A campaign game is for its creator alone, so nothing to filter by.
        gameServer.define('campaign', CampaignRoom);
    },
    initializeExpress: (app) => {
        /**
         * Bind your custom express routes here:
         * Read more: https://expressjs.com/en/starter/basic-routing.html
         */
        app.get("/hello_world", (req, res) => {
            res.send("It's time to kick ass and chew bubblegum!");
        });

        // The bots a vs-bot room can play, for the client's picker: every
        // entry's metadata, without its weights.
        app.get("/roster", (req, res) => {
            res.json(rosterListing());
        });

        // The campaign's games in playing order, with what their stars ask for.
        app.get("/campaign", (req, res) => {
            res.json(campaignGames);
        });

        // The maps those games are on, in the story's order, and which of them a Guest may play.
        app.get("/campaign/maps", (req, res) => {
            res.json(campaignMaps);
        });

        /**
         * Use @colyseus/playground
         * (It is not recommended to expose this route in a production environment)
         */
        if (process.env.NODE_ENV !== "production") {
            app.use("/", playground());
        }

        /**
         * Use @colyseus/monitor
         * It is recommended to protect this route with a password
         * Read more: https://docs.colyseus.io/tools/monitor/#restrict-access-to-the-panel-using-a-password
         */
        app.use("/monitor", monitor());
    },


    beforeListen: () => {
        /**
         * Before before gameServer.listen() is called.
         */
    }
});
