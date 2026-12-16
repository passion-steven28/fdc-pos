import { randomUUID } from "node:crypto";
import { useLogger } from "evlog/express";
import type { ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { StationError } from "../station/api";

export const errors: ErrorRequestHandler = (error, _req, res, _next) => {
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
