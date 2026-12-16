import type { Settings } from "@fdc-pos/contracts";
import { z } from "zod";

const port = z.coerce.number().int().min(1).max(65535);
const identity = z.string().trim().min(1).max(64);
const config = z.object({
	FDC_STATION_ID: identity,
	FDC_SENDER: identity,
	FDC_WORKSTATION: identity,
	FDC_PORT: port,
	FDC_UDP_PORT: port,
	FDC_INTERVAL_MS: z.coerce.number().int().min(50).max(3600000),
	FDC_TIME_ZONE: z.string().optional(),
});
export function stationSettings(
	env: typeof import("../env.server").ENV,
): Settings {
	// Varlock resolves fields lazily. The proxy doesn't enumerate keys for Zod.
	const values = config.parse({
		FDC_STATION_ID: env.FDC_STATION_ID,
		FDC_SENDER: env.FDC_SENDER,
		FDC_WORKSTATION: env.FDC_WORKSTATION,
		FDC_PORT: env.FDC_PORT,
		FDC_UDP_PORT: env.FDC_UDP_PORT,
		FDC_INTERVAL_MS: env.FDC_INTERVAL_MS,
		FDC_TIME_ZONE: env.FDC_TIME_ZONE,
	});
	const timeZone = new Intl.DateTimeFormat("en", {
		timeZone: values.FDC_TIME_ZONE || undefined,
	}).resolvedOptions().timeZone;
	return {
		station: values.FDC_STATION_ID,
		timeZone,
		port: values.FDC_PORT,
		udpPort: values.FDC_UDP_PORT,
		intervalMs: values.FDC_INTERVAL_MS,
		sender: values.FDC_SENDER,
		workstation: values.FDC_WORKSTATION,
	};
}
