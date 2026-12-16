import { z } from "zod";

const id = z.string().min(1);
const quantity = z.int().nonnegative();
export const actionSchema = z.enum(["suspend", "resume", "terminate"]);
export type Action = z.infer<typeof actionSchema>;
export const commandSchema = z.strictObject({ operationId: z.uuid() });
export const paginationSchema = z.strictObject({
	limit: z.coerce.number().int().min(1).max(200).default(50),
	offset: z.coerce.number().int().min(0).max(10000000).default(0),
});
export const historySchema = paginationSchema.extend({
	day: z.iso.date().optional(),
	pumpId: id.optional(),
	productId: id.optional(),
});
export const reportSchema = z.strictObject({ day: z.iso.date() });
export type HistoryQuery = z.infer<typeof historySchema>;
export type Page = z.infer<typeof paginationSchema>;

const measured = {
	volumeMl: quantity,
	amountMinor: quantity,
	priceMilli: quantity,
};
export const saleSchema = z.object({
	id: z.uuid(),
	sequence: id,
	pumpId: id,
	pumpNo: id,
	nozzle: id,
	productId: id,
	product: id,
	mode: id,
	currency: id,
	...measured,
	observedAt: quantity,
	day: z.iso.date(),
	estimated: z.boolean(),
	cleared: z.boolean(),
});
export type Sale = z.infer<typeof saleSchema>;
export const dailySchema = z.object({
	pumpId: id,
	pumpNo: id,
	productId: id,
	product: id,
	currency: id,
	count: quantity,
	volumeMl: quantity,
	amountMinor: quantity,
});
export const activitySchema = z.object({
	id: z.uuid(),
	time: quantity,
	action: id,
	target: id,
	actor: id,
	outcome: id,
});
export const productSchema = z.object({
	id,
	name: id,
	prices: z.record(id, quantity),
});
export const pumpSchema = z.object({
	id,
	number: id,
	state: id,
	mode: id,
	hold: z.string().nullable(),
	nozzles: z.array(
		z.object({
			number: id,
			productId: id,
			raised: z.boolean(),
			locked: z.boolean(),
		}),
	),
	active: z
		.object({ operationId: z.uuid().nullable(), nozzle: id, ...measured })
		.nullable(),
});
export const tankSchema = z.object({
	id,
	number: id,
	productId: id,
	state: id,
	capacityMl: quantity,
	volumeMl: quantity.nullable(),
	readAt: quantity.nullable(),
	stale: z.boolean(),
});
export const alarmSchema = z.object({
	device: id,
	number: id,
	text: z.string(),
	stale: z.boolean(),
});
export const settingsSchema = z.object({
	station: id,
	timeZone: id,
	sender: id,
	workstation: id,
	port: z.int(),
	udpPort: z.int(),
	intervalMs: quantity,
});
export const snapshotSchema = z.object({
	runtimeId: z.uuid(),
	revision: quantity,
	connection: z.enum(["offline", "syncing", "online"]),
	storageReady: z.boolean(),
	currency: z.string(),
	pumps: z.array(pumpSchema),
	tanks: z.array(tankSchema),
	products: z.array(productSchema),
	alarms: z.array(alarmSchema),
});
export type Snapshot = z.infer<typeof snapshotSchema>;
export type Settings = z.infer<typeof settingsSchema>;
export type Pump = z.infer<typeof pumpSchema>;
export type Tank = z.infer<typeof tankSchema>;
export const eventSchema = z.object({
	version: z.literal(1),
	type: z.enum([
		"snapshot",
		"connection",
		"pump",
		"tank",
		"product",
		"sale",
		"alarm",
	]),
	snapshot: snapshotSchema,
	sale: saleSchema.optional(),
});
export type StationEvent = z.infer<typeof eventSchema>;
export const errorSchema = z.object({ code: id, message: id, requestId: id });
export const commandResultSchema = z.object({
	outcome: z.literal("confirmed"),
});
export const transactionsSchema = z.array(saleSchema);
export const reportRowsSchema = z.array(dailySchema);
export const activitiesSchema = z.array(activitySchema);
