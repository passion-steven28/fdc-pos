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
	completed: Map<string, number>;
	// Failed attempts require a new nozzle lift even if the controller re-emits CALLING.
	waitForIdle: Set<string>;
};
