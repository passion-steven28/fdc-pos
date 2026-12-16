import type { createAuth } from "@fdc-pos/auth";
import { fromNodeHeaders } from "better-auth/node";
import { useLogger } from "evlog/express";
import type { RequestHandler } from "express";
import { StationError } from "../station/api";

export function requireManager(
	auth: ReturnType<typeof createAuth>,
	managerIds: string[],
	origin: string,
): RequestHandler {
	return async (req, res, next) => {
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
	};
}
