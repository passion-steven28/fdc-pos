import type { Database } from "@fdc-pos/db";
import { intent, sale } from "@fdc-pos/db/schema/station";
import { and, eq, gt, sql } from "drizzle-orm";

export function daily(db: Database, station: string, day: string) {
	return db
		.select({
			pumpId: intent.pumpId,
			pumpNo: intent.pumpNo,
			productId: intent.productId,
			product: intent.product,
			currency: intent.currency,
			count: sql<number>`count(*)`.mapWith(Number),
			volumeMl: sql<number>`sum(${sale.volumeMl})`.mapWith(Number),
			amountMinor: sql<number>`sum(${sale.amountMinor})`.mapWith(Number),
		})
		.from(sale)
		.innerJoin(intent, eq(sale.id, intent.id))
		.where(
			and(eq(intent.station, station), eq(sale.day, day), gt(sale.volumeMl, 0)),
		)
		.groupBy(
			intent.pumpId,
			intent.pumpNo,
			intent.productId,
			intent.product,
			intent.currency,
		)
		.orderBy(intent.pumpId, intent.productId, intent.currency);
}
