import { initLogger } from "evlog";
import { z } from "zod";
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

const port = z.coerce.number().int().min(1).max(65535).parse(ENV.FDC_HTTP_PORT);
const server = app.listen(port, "127.0.0.1", () => {
	station.start();
	console.log(`Station API listening at http://127.0.0.1:${port}`);
});

async function shutdown() {
	server.close();
	server.closeAllConnections();
	await station.stop();
	db.$client.close();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
