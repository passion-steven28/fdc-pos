import { expect, test } from "bun:test";
import { createDb } from "@fdc-pos/db";
import { scaled } from "@fdc-pos/fdc/devices";
import { createRepository } from "../src/modules/transactions/transactions.repository";
import { migrate } from "./database";

test("exact scale preserves controller hundredths and thousandths", () => {
	expect(scaled("1.799", 3)).toBe(1799);
	expect(scaled("7.20", 2)).toBe(720);
	expect(() => scaled("1.009", 2)).toThrow();
	expect(() => scaled("1e2", 3)).toThrow();
});

test("first sale observation and last alarm list survive a new repository", async () => {
	const db = createDb({ DATABASE_URL: "file::memory:" });
	await migrate(db);
	try {
		const repo = createRepository(db, "test", "UTC");
		const source = await repo.createIntent({
			pumpId: "1",
			pumpNo: "1",
			nozzle: "1",
			productId: "1000",
			product: "Petrol",
			mode: "1",
			currency: "EUR",
		});
		const date = Date.UTC(2026, 11, 15, 23, 59, 59);
		await repo.observe(source.token, date, true);
		await repo.alarms("TP-1", [{ number: "2", text: "High level" }]);
		const again = createRepository(db, "test", "UTC");
		await again.observe(source.token, date + 5000, false);
		expect(await again.find(source.token)).toMatchObject({
			observedAt: date,
			estimated: true,
		});
		expect(await again.lastAlarms()).toEqual([
			{ device: "TP-1", number: "2", text: "High level", stale: true },
		]);
		expect(await createRepository(db, "other", "UTC").lastAlarms()).toEqual([]);
		await again.alarms("TP-1", []);
		expect(await repo.lastAlarms()).toEqual([]);
	} finally {
		db.$client.close();
	}
});

test("replay, sequence reuse and station midnight", async () => {
	const db = createDb({ DATABASE_URL: "file::memory:" });
	await migrate(db);
	try {
		const repo = createRepository(db, "test", "Africa/Dar_es_Salaam");
		const final = {
			sequence: "1",
			volumeMl: 4000,
			amountMinor: 720,
			priceMilli: 1799,
			estimated: false,
		};
		for (const [i, time] of [
			Date.UTC(2026, 11, 15, 20, 59),
			Date.UTC(2026, 11, 15, 21),
		].entries()) {
			const intent = await repo.createIntent({
				pumpId: "1",
				pumpNo: "1",
				nozzle: "2",
				productId: "2000",
				product: "Diesel",
				mode: "1",
				currency: "EUR",
			});
			const input = { ...final, observedAt: time };
			const recorded = await repo.record(intent, input);
			expect(
				(await repo.record(intent, { ...input, observedAt: time + 1000 })).id,
			).toBe(recorded.id);
			expect(recorded.amountMinor).toBe(720);
			expect(recorded.day).toBe(i === 0 ? "2026-12-15" : "2026-12-16");
			await expect(
				repo.record(intent, { ...input, amountMinor: 1 }),
			).rejects.toThrow();
		}
		const sales = await repo.history({ limit: 20, offset: 0 });
		expect(sales).toHaveLength(2);
		expect(JSON.stringify(sales)).not.toContain("token");
		expect(await repo.daily("2026-12-16")).toMatchObject([
			{ count: 1, amountMinor: 720, volumeMl: 4000 },
		]);
	} finally {
		db.$client.close();
	}
});
