import { initLogger } from "evlog";
import { createApp } from "./app";
import { ENV } from "./env.server";
import { auth, db, station } from "./services";

initLogger({ env: { service: "fdc-pos-server" } });

const app = createApp({
	api: station.api,
	auth,
	origin: ENV.CORS_ORIGIN,
	managerIds: (ENV.FDC_MANAGER_IDS ?? "")
		.split(",")
		.map((id) => id.trim())
		.filter(Boolean),
});

const server = app.listen(3000, "127.0.0.1", () => {
	station.start();
	console.log("Station API listening at http://127.0.0.1:3000");
});

async function shutdown() {
	server.close();
	server.closeAllConnections();
	await station.stop();
	db.$client.close();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
