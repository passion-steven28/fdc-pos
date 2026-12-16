import type {
	Action,
	activitiesSchema,
	HistoryQuery,
	Page,
	reportRowsSchema,
	Sale,
	Settings,
	Snapshot,
	StationEvent,
} from "@fdc-pos/contracts";
import type { z } from "zod";
export interface ManagerApi {
	settings: Settings;
	snapshot(): Snapshot;
	subscribe(listener: (event: StationEvent) => void): () => void;
	history(query: HistoryQuery): Promise<Sale[]>;
	daily(day: string): Promise<z.infer<typeof reportRowsSchema>>;
	activity(page: Page): Promise<z.infer<typeof activitiesSchema>>;
	command(
		pumpId: string,
		action: Action,
		operationId: string,
		actor: string,
	): Promise<void>;
}
export class StationError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}
