import {
	actionSchema,
	commandSchema,
	historySchema,
	paginationSchema,
	reportSchema,
	settingsSchema,
} from "@fdc-pos/contracts";
import type { Router } from "express";
import express from "express";
import type { ManagerApi } from "../../station/api";

export function registerForecourtRoutes(station: Router, api: ManagerApi) {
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
}
