import {
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const intent = sqliteTable(
	"authorisation_intent",
	{
		id: text().primaryKey(),
		station: text().notNull(),
		token: text().notNull(),
		pumpId: text().notNull(),
		pumpNo: text().notNull(),
		nozzle: text().notNull(),
		productId: text().notNull(),
		product: text().notNull(),
		mode: text().notNull(),
		currency: text().notNull(),
		requestedAt: integer().notNull(),
		observedAt: integer(),
		estimated: integer({ mode: "boolean" }),
		status: text({ enum: ["open", "recorded", "abandoned"] })
			.notNull()
			.default("open"),
	},
	(t) => [
		uniqueIndex("intent_token").on(t.station, t.token),
		index("open_intents").on(t.station, t.status, t.pumpId),
	],
);

// A sale has the same public id as its authorisation. The controller sequence can repeat.
export const sale = sqliteTable(
	"fuel_sale",
	{
		id: text()
			.primaryKey()
			.references(() => intent.id),
		sequence: text().notNull(),
		volumeMl: integer().notNull(),
		priceMilli: integer().notNull(),
		amountMinor: integer().notNull(),
		observedAt: integer().notNull(),
		estimated: integer({ mode: "boolean" }).notNull(),
		day: text().notNull(),
		cleared: integer({ mode: "boolean" }).notNull().default(false),
	},
	(t) => [
		index("sale_day").on(t.day, t.observedAt),
		index("sale_time").on(t.observedAt),
	],
);

export const activity = sqliteTable(
	"station_activity",
	{
		id: text().primaryKey(),
		station: text().notNull(),
		time: integer().notNull(),
		actor: text().notNull(),
		action: text().notNull(),
		target: text().notNull(),
		outcome: text().notNull(),
	},
	(t) => [index("activity_time").on(t.station, t.time)],
);

export const alarm = sqliteTable(
	"station_alarm",
	{
		station: text().notNull(),
		device: text().notNull(),
		number: text().notNull(),
		message: text().notNull(),
	},
	(t) => [primaryKey({ columns: [t.station, t.device, t.number] })],
);
