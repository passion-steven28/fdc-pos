import type { createAuth } from "@fdc-pos/auth";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import cors from "cors";
import { evlog } from "evlog/express";
import { createFsDrain } from "evlog/fs";
import express from "express";
import { errors } from "./middleware/errors";
import { requireManager } from "./middleware/manager";
import { registerForecourtRoutes } from "./modules/forecourt/routes";
import { streamEvents } from "./realtime/events";
import type { ManagerApi } from "./station/api";

type Options = {
	api: ManagerApi;
	auth: ReturnType<typeof createAuth>;
	origin: string;
	managerIds: string[];
	sessionCheckMs?: number;
};

export function createApp({
	api,
	auth,
	origin,
	managerIds,
	sessionCheckMs = 15000,
}: Options) {
	const app = express();
	app.use(
		evlog({
			drain:
				process.env.NODE_ENV === "development" ? createFsDrain() : undefined,
		}),
	);
	app.use(
		cors({
			origin,
			methods: ["GET", "POST", "OPTIONS"],
			allowedHeaders: ["Content-Type", "Authorization"],
			credentials: true,
		}),
	);
	app.all("/api/auth{/*path}", toNodeHandler(auth));
	app.get("/", (_req, res) => res.send("OK"));

	const station = express.Router();
	station.use(requireManager(auth, managerIds, origin));
	registerForecourtRoutes(station, api);
	station.head("/events", (_req, res) => res.sendStatus(200));
	station.get("/events", (req, res) => {
		const headers = fromNodeHeaders(req.headers);
		streamEvents(
			res,
			api,
			res.locals.expiresAt,
			async () => {
				const current = await auth.api.getSession({ headers });
				return current &&
					current.user.id === res.locals.actor &&
					managerIds.includes(current.user.id)
					? current.session.expiresAt.getTime()
					: 0;
			},
			sessionCheckMs,
		);
	});
	station.use(errors);
	app.use("/api", station);
	return app;
}
