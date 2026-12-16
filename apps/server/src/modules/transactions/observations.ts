import type { Database } from "@fdc-pos/db";
import { activity, alarm, intent } from "@fdc-pos/db/schema/station";
import { and, eq, isNull } from "drizzle-orm";

export function observations(db: Database, station: string) {
	return {
		async observe(token: string, observedAt: number, estimated: boolean) {
			await db
				.update(intent)
				.set({ observedAt, estimated })
				.where(
					and(
						eq(intent.station, station),
						eq(intent.token, token),
						eq(intent.status, "open"),
						isNull(intent.observedAt),
					),
				);
		},
		async alarms(
			device: string,
			alarms: Array<{ number: string; text: string }>,
		) {
			await db.transaction(async (tx) => {
				await tx
					.delete(alarm)
					.where(and(eq(alarm.station, station), eq(alarm.device, device)));
				if (alarms.length)
					await tx
						.insert(alarm)
						.values(
							alarms.map(({ number, text }) => ({
								station,
								device,
								number,
								message: text,
							})),
						);
				await tx
					.insert(activity)
					.values({
						id: crypto.randomUUID(),
						station,
						time: Date.now(),
						actor: "system",
						action: "alarm",
						target: device,
						outcome:
							alarms.map((a) => `${a.number} ${a.text}`).join(", ") ||
							"cleared",
					});
			});
		},
		async lastAlarms() {
			const rows = await db
				.select({
					device: alarm.device,
					number: alarm.number,
					text: alarm.message,
				})
				.from(alarm)
				.where(eq(alarm.station, station));
			return rows.map((row) => ({ ...row, stale: true }));
		},
	};
}
