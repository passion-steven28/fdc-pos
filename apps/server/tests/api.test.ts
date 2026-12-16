import { expect, test } from "bun:test";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { createAuth } from "@fdc-pos/auth";
import {
	errorSchema,
	eventSchema,
	type StationEvent,
} from "@fdc-pos/contracts";
import { createApp } from "../src/app";
import { type ManagerApi, StationError } from "../src/station/api";

const origin = "http://localhost:3001";
const operationId = crypto.randomUUID();
const listeners = new Set<(event: StationEvent) => void>();
const api: ManagerApi = {
	settings: {
		station: "test",
		sender: "pos",
		workstation: "1",
		timeZone: "UTC",
		port: 1,
		udpPort: 2,
		intervalMs: 100,
	},
	snapshot: () => ({
		runtimeId: operationId,
		revision: 1,
		connection: "online",
		storageReady: true,
		currency: "USD",
		pumps: [],
		products: [],
		tanks: [],
		alarms: [],
	}),
	subscribe(listener) {
		listeners.add(listener);
		return () => listeners.delete(listener);
	},
	history: async () => [],
	daily: async () => [],
	activity: async () => [],
	async command(pump, action, id, actor) {
		expect([pump, action, actor]).toEqual(["1", "resume", "manager"]);
		if (id !== operationId)
			throw new StationError(409, "STALE", "Operation changed");
	},
};

test("manager access, origin, validated input and stale commands", async () => {
	let reads = 0;
	let active = true;
	const auth = {
		handler: () => new Response("login"),
		api: {
			async getSession({ headers }: { headers: Headers }) {
				reads++;
				const id = headers.get("authorization");
				return active && id
					? {
							user: { id },
							session: { expiresAt: new Date(Date.now() + 60000) },
						}
					: null;
			},
		},
	} as unknown as ReturnType<typeof createAuth>;
	const server = createApp({
		api,
		auth,
		origin,
		managerIds: ["manager"],
		sessionCheckMs: 250,
	}).listen(0, "127.0.0.1");
	try {
		await once(server, "listening");
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;
		const headers = {
			authorization: "manager",
			origin,
			"content-type": "application/json",
		};
		expect((await fetch(`${base}forecourt`)).status).toBe(401);
		expect(reads).toBe(1);
		expect(
			(await fetch(`${base}events`, { headers: { authorization: "cashier" } }))
				.status,
		).toBe(403);
		expect(
			(await fetch(`${base}transactions?limit=201`, { headers })).status,
		).toBe(400);
		for (const route of [
			"forecourt",
			"settings",
			"transactions",
			"activity",
			"reports/daily?day=2026-12-16",
		]) {
			expect((await fetch(base + route, { headers })).status).toBe(200);
		}
		const post = (body: string, source = origin) =>
			fetch(`${base}pumps/1/resume`, {
				method: "POST",
				headers: { ...headers, origin: source },
				body,
			});
		const body = JSON.stringify({ operationId });
		expect((await post(body, "https://other.example")).status).toBe(403);
		expect((await post("{")).status).toBe(400);
		expect((await post("{}")).status).toBe(400);
		const response = await post(
			JSON.stringify({ operationId: crypto.randomUUID() }),
		);
		expect(response.status).toBe(409);
		expect(errorSchema.parse(await response.json()).code).toBe("STALE");
		expect(await (await post(body)).json()).toEqual({ outcome: "confirmed" });

		for (let i = 0; i < 2; i++) {
			active = true;
			const stream = await fetch(`${base}events`, { headers });
			if (!stream.body) throw new Error("Missing SSE stream");
			const reader = stream.body.getReader();
			const readEvent = async () => {
				const frame = new TextDecoder().decode((await reader.read()).value);
				return eventSchema.parse(JSON.parse(frame.slice(5)));
			};
			expect((await readEvent()).type).toBe("snapshot");
			for (const send of listeners)
				send({ type: "pump", version: 1, snapshot: api.snapshot() });
			expect((await readEvent()).type).toBe("pump");
			active = false;
			expect((await reader.read()).done).toBe(true);
			expect(listeners.size).toBe(0);
		}
	} finally {
		server.closeAllConnections();
		server.close();
	}
});
