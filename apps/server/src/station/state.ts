import type { Sale, Snapshot, StationEvent } from "@fdc-pos/contracts";
import type { Configuration } from "@fdc-pos/fdc/devices";
export class StationState {
	readonly live: Snapshot = {
		runtimeId: crypto.randomUUID(),
		revision: 0,
		connection: "offline",
		currency: "",
		storageReady: false,
		pumps: [],
		tanks: [],
		products: [],
		alarms: [],
	};
	private readonly listeners = new Set<(event: StationEvent) => void>();
	subscribe = (listener: (event: StationEvent) => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};
	snapshot = () => structuredClone(this.live);
	publish(type: StationEvent["type"], sale?: Sale) {
		if (sale) {
			const pump = this.live.pumps.find((p) => p.id === sale.pumpId);
			if (pump?.active?.operationId === sale.id) pump.active = null;
		}
		this.live.revision++;
		if (!this.listeners.size) return;
		const event: StationEvent = {
			type,
			version: 1,
			snapshot: this.snapshot(),
			sale,
		};
		for (const listener of this.listeners) {
			try {
				listener(event);
			} catch {
				this.listeners.delete(listener);
			}
		}
	}
	configure(config: Configuration) {
		const prev = this.live.tanks;
		this.live.currency = config.currency;
		this.live.products = config.products;
		this.live.pumps = config.pumps.map((p) => ({
			...p,
			state: "UNKNOWN",
			mode: "",
			active: null,
			hold: "Synchronising",
			nozzles: p.nozzles.map((n) => ({ ...n, raised: false, locked: true })),
		}));
		this.live.tanks = config.tanks.map((t) => {
			const old = prev.find(
				(v) => v.id === t.id && v.productId === t.productId,
			);
			return {
				...t,
				state: "UNKNOWN",
				readAt: old?.readAt ?? null,
				volumeMl: old?.volumeMl ?? null,
				stale: true,
			};
		});
	}
	offline() {
		this.live.connection = "offline";
		this.live.storageReady = false;
		for (const pump of this.live.pumps) {
			pump.hold = "Controller offline";
			pump.active = null;
			pump.state = "UNKNOWN";
		}
		for (const tank of this.live.tanks) tank.stale = true;
		for (const alarm of this.live.alarms) alarm.stale = true;
		this.publish("connection");
	}
}

// Keep one chain per pump. A rejected command cannot stall later recovery.
export class Lanes {
	private readonly tails = new Map<string, Promise<void>>();
	run<T>(key: string, work: () => Promise<T>): Promise<T> {
		const previous = this.tails.get(key) ?? Promise.resolve();
		const operation = previous.then(work);
		const done = operation.then(
			() => {},
			() => {},
		);
		this.tails.set(key, done);
		void done.then(() => {
			if (this.tails.get(key) === done) this.tails.delete(key);
		});
		return operation;
	}
	async drain() {
		await Promise.all(this.tails.values());
	}
}
