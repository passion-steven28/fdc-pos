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
	let stalled = false;
	let expiresAt = new Date(Date.now() + 60000);
	const auth = {
		handler: () => new Response("login"),
		api: {
			async getSession({ headers }: { headers: Headers }) {
				reads++;
				if (stalled) return new Promise<never>(() => {});
				const id = headers.get("authorization");
				return active && id
					? {
							user: { id },
							session: { expiresAt },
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

		for (const reason of ["revoked", "expired", "stalled"]) {
			active = true;
			expiresAt = new Date(Date.now() + (reason === "expired" ? 150 : 60000));
			const initialReads = reads;
			const stream = await fetch(`${base}events`, {
				headers,
				signal: AbortSignal.timeout(2500),
			});
			if (!stream.body) throw new Error("Missing SSE stream");
			const reader = stream.body.getReader();
			const decoder = new TextDecoder();
			let buffer = "";
			const readEvent = async () => {
				while (true) {
					const boundary = buffer.indexOf("\n\n");
					if (boundary >= 0) {
						const frame = buffer.slice(0, boundary);
						buffer = buffer.slice(boundary + 2);
						if (frame.startsWith(":")) continue;
						return eventSchema.parse(JSON.parse(frame.slice(5)));
					}
					const { value, done } = await reader.read();
					if (done) {
						expect(buffer).toBe("");
						return null;
					}
					buffer += decoder.decode(value, { stream: true });
				}
			};
			expect((await readEvent())?.type).toBe("snapshot");
			if (reason !== "expired") {
				for (const send of listeners)
					send({ type: "pump", version: 1, snapshot: api.snapshot() });
				expect((await readEvent())?.type).toBe("pump");
			}
			active = reason !== "revoked";
			stalled = reason === "stalled";
			expect(await readEvent()).toBeNull();
			expect(listeners.size).toBe(0);
			if (reason === "expired") expect(reads).toBe(initialReads + 1);
			else expect(reads).toBeGreaterThan(initialReads + 1);
		}
	} finally {
		server.closeAllConnections();
		server.close();
	}
});
