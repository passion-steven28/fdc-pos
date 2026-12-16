import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Database } from "@fdc-pos/db";

export async function migrate(db: Database) {
	const dir = resolve(import.meta.dir, "../../../packages/db/src/migrations");
	for (const name of (await readdir(dir, { withFileTypes: true }))
		.filter((d) => d.isDirectory())
		.map((d) => d.name)
		.sort()) {
		const sql = await Bun.file(resolve(dir, name, "migration.sql")).text();
		await db.$client.executeMultiple(sql);
	}
}
