import { randomUUID } from "node:crypto";
import type { createAuth } from "@fdc-pos/auth";
import {
	actionSchema,
	commandSchema,
	historySchema,
	paginationSchema,
	reportSchema,
	settingsSchema,
} from "@fdc-pos/contracts";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import cors from "cors";
import { evlog, useLogger } from "evlog/express";
import { createFsDrain } from "evlog/fs";
import express, { type ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { streamEvents } from "./realtime/events";
import { type ManagerApi, StationError } from "./station/api";

type Options = {
	api: ManagerApi;
	auth: ReturnType<typeof createAuth>;
	origin: string;
	managerIds: string[];
	sessionCheckMs?: number;
};

const errors: ErrorRequestHandler = (error, _req, res, _next) => {
	if (res.headersSent) return void res.destroy();
	const requestId = randomUUID();
	useLogger().set({ requestId });
	const invalid =
		error instanceof ZodError ||
		error instanceof URIError ||
		(error?.status >= 400 && error?.status < 500);
	const failure =
		error instanceof StationError
			? error
			: invalid
				? new StationError(400, "INVALID_INPUT", "Invalid request")
				: new StationError(503, "UNAVAILABLE", "Station unavailable");
	res.status(failure.status).json({
		code: failure.code,
		message: failure.message,
		requestId,
	});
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
	station.use(async (req, res, next) => {
		res.set("Cache-Control", "private, no-store");
		const headers = fromNodeHeaders(req.headers);
		const session = await auth.api.getSession({ headers });
		if (!session || session.session.expiresAt.getTime() <= Date.now())
			throw new StationError(401, "UNAUTHORIZED", "Sign in required");
		const actor = session.user.id;
		useLogger().set({ user: { id: actor } });
		if (!managerIds.includes(actor))
			throw new StationError(403, "FORBIDDEN", "Manager access required");
		if (req.method === "POST" && req.get("Origin") !== origin)
			throw new StationError(403, "ORIGIN", "Invalid request origin");
		res.locals.actor = actor;
		res.locals.expiresAt = session.session.expiresAt.getTime();
		next();
	});

	station.get("/forecourt", (_req, res) => res.json(api.snapshot()));
	station.get("/settings", (_req, res) =>
		res.json(settingsSchema.parse(api.settings)),
	);
	station.get("/transactions", async (req, res) =>
		res.json(await api.history(historySchema.parse(req.query))),
	);
	station.get("/activity", async (req, res) =>
		res.json(await api.activity(paginationSchema.parse(req.query))),
	);
	station.get("/reports/daily", async (req, res) =>
		res.json(await api.daily(reportSchema.parse(req.query).day)),
	);
	station.post(
		"/pumps/:id/:action",
		express.json({ limit: "4kb" }),
		async (req, res) => {
			const { operationId } = commandSchema.parse(req.body);
			await api.command(
				req.params.id,
				actionSchema.parse(req.params.action),
				operationId,
				res.locals.actor,
			);
			res.json({ outcome: "confirmed" });
		},
	);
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
