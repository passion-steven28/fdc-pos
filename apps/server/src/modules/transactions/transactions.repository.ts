import type { HistoryQuery, Page, Sale } from "@fdc-pos/contracts";
import type { Database } from "@fdc-pos/db";
import { activity, intent, sale } from "@fdc-pos/db/schema/station";
import { and, desc, eq } from "drizzle-orm";
import { daily } from "../reports/daily";
import { observations } from "./observations";

export type Intent = typeof intent.$inferSelect;
type Authorisation = Pick<
	Intent,
	"pumpId" | "pumpNo" | "nozzle" | "productId" | "product" | "mode" | "currency"
>;
type Completion = Pick<
	Sale,
	| "sequence"
	| "priceMilli"
	| "amountMinor"
	| "volumeMl"
	| "observedAt"
	| "estimated"
>;
function publicSale(row: typeof sale.$inferSelect, source: Intent): Sale {
	const { pumpId, pumpNo, nozzle, productId, product, mode, currency } = source;
	return { ...row, pumpId, pumpNo, nozzle, productId, product, mode, currency };
}
export class SaleConflict extends Error {}
export type Repository = ReturnType<typeof createRepository>;

export function createRepository(
	db: Database,
	station: string,
	timeZone: string,
) {
	const calendar = new Intl.DateTimeFormat("en-CA", {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		timeZone,
	});
	const site = eq(intent.station, station);

	return {
		...observations(db, station),
		async createIntent(data: Authorisation): Promise<Intent> {
			const row = {
				...data,
				station,
				id: crypto.randomUUID(),
				token: crypto.randomUUID(),
				requestedAt: Date.now(),
				observedAt: null,
				estimated: null,
				status: "open" as const,
			};
			await db.insert(intent).values(row);
			return row;
		},
		async find(token: string) {
			return (
				await db
					.select()
					.from(intent)
					.where(and(site, eq(intent.token, token)))
					.limit(1)
			)[0];
		},
		open(pumpId: string) {
			return db
				.select()
				.from(intent)
				.where(and(site, eq(intent.pumpId, pumpId), eq(intent.status, "open")));
		},
		pending(pumpId: string) {
			return db
				.select({ id: intent.id, token: intent.token })
				.from(intent)
				.innerJoin(sale, eq(intent.id, sale.id))
				.where(and(site, eq(intent.pumpId, pumpId), eq(sale.cleared, false)));
		},
		async abandon(id: string) {
			await db
				.update(intent)
				.set({ status: "abandoned" })
				.where(and(site, eq(intent.id, id), eq(intent.status, "open")));
		},
		async record(source: Intent, data: Completion): Promise<Sale> {
			if (source.station !== station || source.status === "abandoned")
				throw new SaleConflict();
			return db.transaction(async (tx) => {
				await tx
					.insert(sale)
					.values({
						...data,
						id: source.id,
						day: calendar.format(data.observedAt),
					})
					.onConflictDoNothing();
				const [saved] = await tx
					.select()
					.from(sale)
					.where(eq(sale.id, source.id));
				if (
					!saved ||
					saved.sequence !== data.sequence ||
					saved.amountMinor !== data.amountMinor ||
					saved.priceMilli !== data.priceMilli ||
					saved.volumeMl !== data.volumeMl
				)
					throw new SaleConflict("Conflicting sale details");
				await tx
					.update(intent)
					.set({ status: "recorded" })
					.where(eq(intent.id, source.id));
				return publicSale(saved, source);
			});
		},
		async cleared(id: string) {
			await db.update(sale).set({ cleared: true }).where(eq(sale.id, id));
		},
		async history({ limit, offset, pumpId, productId, day }: HistoryQuery) {
			const rows = await db
				.select({ sale, intent })
				.from(sale)
				.innerJoin(intent, eq(sale.id, intent.id))
				.where(
					and(
						site,
						pumpId ? eq(intent.pumpId, pumpId) : undefined,
						productId ? eq(intent.productId, productId) : undefined,
						day ? eq(sale.day, day) : undefined,
					),
				)
				.orderBy(desc(sale.observedAt), sale.id)
				.limit(limit)
				.offset(offset);
			return rows.map((row) => publicSale(row.sale, row.intent));
		},
		daily: (day: string) => daily(db, station, day),
		async log(
			action: string,
			target: string,
			outcome: string,
			actor = "system",
		) {
			const id = crypto.randomUUID();
			await db.insert(activity).values({
				id,
				time: Date.now(),
				action,
				target,
				outcome,
				actor,
				station,
			});
			return id;
		},
		async outcome(id: string, outcome: string) {
			await db
				.update(activity)
				.set({ outcome })
				.where(and(eq(activity.id, id), eq(activity.station, station)));
		},
		activity({ limit, offset }: Page) {
			return db
				.select({
					id: activity.id,
					time: activity.time,
					actor: activity.actor,
					action: activity.action,
					target: activity.target,
					outcome: activity.outcome,
				})
				.from(activity)
				.where(eq(activity.station, station))
				.orderBy(desc(activity.time), activity.id)
				.limit(limit)
				.offset(offset);
		},
	};
}
