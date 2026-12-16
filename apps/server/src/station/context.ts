import type { Devices } from "@fdc-pos/fdc/devices";
import type { Repository } from "../modules/transactions/transactions.repository";
import type { StationState } from "./state";
export type StationContext = {
	devices: Devices;
	repo: Repository;
	state: StationState;
	sender: string;
	connected: () => boolean;
	write: <T>(run: () => Promise<T>) => Promise<T>;
	issued: Map<string, string>;
	version: (id: string) => number;
	observe: (
		token: string,
		timestamp?: number,
	) => { observedAt: number; estimated: boolean };
	// Failed attempts require a new nozzle lift even if the controller re-emits CALLING.
	waitForIdle: Set<string>;
};
