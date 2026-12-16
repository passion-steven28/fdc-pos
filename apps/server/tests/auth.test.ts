import { expect, test } from "bun:test";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createAuth } from "@fdc-pos/auth";
import { snapshotSchema } from "@fdc-pos/contracts";
import { createDb } from "@fdc-pos/db";
import { createApp } from "../src/app";
import { createRepository } from "../src/modules/transactions/transactions.repository";
import { createStation } from "../src/station/runtime";
import { migrate } from "./database";

test("a real Better Auth cookie needs a manager grant and stops working on sign-out", async () => {
	const origin = "http://localhost:5173";
	const db = createDb({ DATABASE_URL: "file::memory:" });
	await migrate(db);
	const auth = createAuth(
		{
			BETTER_AUTH_URL: "http://localhost:3000",
			CORS_ORIGIN: origin,
			BETTER_AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID(),
		},
		db,
	);
	const managerIds: string[] = [];
	const { api } = createStation(
		{
			station: "test",
			sender: "POS",
			workstation: "POS",
			timeZone: "UTC",
			port: 3487,
			udpPort: 3486,
			intervalMs: 10000,
		},
		createRepository(db, "test", "UTC"),
	);
	const server = createApp({ auth, api, managerIds, origin }).listen(
		0,
		"127.0.0.1",
	);
	try {
		await once(server, "listening");
		const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;
		const headers = { origin, "Content-Type": "application/json" };
		const signup = await fetch(`${url}auth/sign-up/email`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				email: "station@example.com",
				password: crypto.randomUUID(),
				name: "Station Manager",
			}),
		});
		expect(signup.status).toBe(200);
		const { user } = (await signup.json()) as { user: { id: string } };
		const cookie = signup.headers
			.getSetCookie()
			.map((row) => row.split(";")[0])
			.join("; ");
		expect(cookie).toContain("session_token");
		const snapshot = () =>
			fetch(`${url}forecourt`, { headers: { cookie, origin } });
		expect((await snapshot()).status).toBe(403);
		managerIds.push(user.id);
		const res = await snapshot();
		expect(res.status).toBe(200);
		expect(snapshotSchema.parse(await res.json()).connection).toBe("offline");
		const signout = await fetch(`${url}auth/sign-out`, {
			method: "POST",
			headers: { ...headers, cookie },
			body: "{}",
		});
		expect(signout.ok).toBe(true);
		expect((await snapshot()).status).toBe(401);
	} finally {
		server.closeAllConnections();
		server.close();
		db.$client.close();
	}
}, 15000);
