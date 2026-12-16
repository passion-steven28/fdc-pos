import type { Action, Settings } from "@fdc-pos/contracts";
import { FdcClient } from "@fdc-pos/fdc";
import { Devices, notification } from "@fdc-pos/fdc/devices";
import { control } from "../modules/pumps/control";
import {
	type Repository,
	SaleConflict,
} from "../modules/transactions/transactions.repository";
import { type ManagerApi, StationError } from "./api";
import type { StationContext } from "./context";
import { reconcile } from "./recovery";
import { Lanes, StationState } from "./state";

export function createStation(settings: Settings, repo: Repository) {
	const state = new StationState();
	const { live } = state;
	const pumps = new Lanes();
	const storage = new Lanes();
	const completed = new Map<string, number>();
	const waitForIdle = new Set<string>();
	let stopped = true;
	let failures = 0;
	let reconnect: ReturnType<typeof setTimeout> | undefined;
	let client: FdcClient | undefined;
	let context: StationContext | undefined;
	let scheduled: ReturnType<typeof setTimeout> | undefined;
	let scanning: Promise<void> | undefined;
	let dirty = false;
	let configDirty = false;
	let recheckTanks = true;
	let lastTanks = 0;
	let lastMessage = 0;

	function write<T>(work: () => Promise<T>): Promise<T> {
		return storage.run("writer", async () => {
			try {
				return await work();
			} catch (error) {
				if (error instanceof SaleConflict) throw error;
				if (live.storageReady) {
					live.storageReady = false;
					state.publish("connection");
				}
				throw new StationError(503, "storage", "Station storage unavailable");
			}
		});
	}
	function log(action: string, target: string, outcome: string) {
		void write(() => repo.log(action, target, outcome)).catch(() => {
			/* storage state already updated */
		});
	}

	function schedule(delay = 15) {
		if (stopped || !context) return;
		dirty = true;
		if (scanning) return;
		clearTimeout(scheduled);
		scheduled = setTimeout(() => {
			const ctx = context;
			if (!ctx || stopped) return;
			dirty = false;
			scanning = refresh(ctx)
				.catch((error) => {
					// A failed database probe should retry without cycling the session.
					if (ctx.connected() && !(error instanceof StationError)) disconnect();
				})
				.finally(() => {
					scanning = undefined;
					if (context && !stopped) schedule(dirty ? 15 : 2000);
				});
		}, delay);
	}

	function onMessage(event: ReturnType<typeof notification>) {
		const gap = lastMessage > 0 && event.id !== lastMessage + 1;
		lastMessage = event.id;
		if (gap || event.type === "FuelPriceChange") {
			configDirty = true;
			recheckTanks = true;
		}
		if (gap) {
			for (const alarm of live.alarms) alarm.stale = true;
			log("message-gap", "controller", "Refreshing station");
		}
		if (event.type === "FDCReady" && !gap) return;
		if (event.type === "FDCException")
			log("exception", "controller", event.exception || "Unknown");
		for (const item of event.devices) {
			if (item.error) log("device-error", item.id, event.type);
			if (event.type === "FuelSaleTrx") {
				recheckTanks = true;
				if (
					item.token &&
					item.state === "Payable" &&
					Number.isFinite(event.timestamp) &&
					!completed.has(item.token)
				) {
					if (completed.size >= 1024) completed.clear();
					completed.set(item.token, event.timestamp);
				}
			}
			if (event.type === "DeviceAlarm") {
				const device = `${item.kind}-${item.id}`;
				live.alarms = live.alarms.filter((a) => a.device !== device);
				live.alarms.push(
					...item.alarms.map((a) => ({ ...a, device, stale: false })),
				);
				log(
					"alarm",
					device,
					item.alarms.map((a) => `${a.number} ${a.text}`).join(", ") ||
						"cleared",
				);
				state.publish("alarm");
			}
			if (item.kind === "TP") recheckTanks = true;
		}
		schedule();
	}

	async function refresh(ctx: StationContext) {
		if (configDirty) {
			configDirty = false;
			const config = await ctx.devices.configuration();
			if (!ctx.connected()) return;
			if (live.connection === "syncing") state.configure(config);
			else live.products = config.products;
			state.publish("product");
		}
		if (!live.storageReady) {
			await write(() => repo.probe());
			live.storageReady = true;
			state.publish("connection");
		}
		await Promise.all(
			live.pumps.map((pump) =>
				pumps.run(pump.id, async () => {
					if (!ctx.connected()) return;
					const before = JSON.stringify(pump);
					try {
						await reconcile(ctx, pump);
					} catch (error) {
						if (!ctx.connected()) return;
						pump.hold =
							error instanceof StationError
								? error.message
								: "Recovery pending";
						if (before !== JSON.stringify(pump))
							log("recovery", pump.id, pump.hold);
					}
					if (ctx.connected() && before !== JSON.stringify(pump))
						state.publish("pump");
				}),
			),
		);
		if (!ctx.connected()) return;
		if (recheckTanks || Date.now() - lastTanks >= 10000) {
			recheckTanks = false;
			await Promise.all(
				live.tanks.map(async (t) => {
					try {
						const reading = await ctx.devices.tank(t.id);
						if (!ctx.connected()) return;
						t.state = reading.state;
						t.stale = reading.volumeMl === null;
						if (reading.volumeMl !== null) {
							t.volumeMl = reading.volumeMl;
							t.readAt = Date.now();
						}
					} catch {
						t.stale = true;
					}
				}),
			);
			lastTanks = Date.now();
			state.publish("tank");
		}
		if (ctx.connected() && live.connection === "syncing") {
			live.connection = "online";
			failures = 0;
			log("connected", "controller", "online");
			state.publish("connection");
		}
	}

	function disconnect() {
		if (stopped) return;
		const old = client;
		context = undefined;
		client = undefined;
		clearTimeout(scheduled);
		if (old) void old.close();
		state.offline();
		if (failures === 0) log("disconnected", "controller", "offline");
		clearTimeout(reconnect);
		reconnect = setTimeout(
			connect,
			Math.min(15000, 250 * 2 ** Math.min(failures++, 6)),
		);
	}

	async function connect() {
		if (stopped) return;
		lastMessage = 0;
		const connection = new FdcClient({
			...settings,
			onMessage: (message) => {
				if (connection === client && !stopped) onMessage(notification(message));
			},
			onDisconnect: () => {
				if (connection === client) disconnect();
			},
		});
		client = connection;
		try {
			await connection.connect();
			if (client !== connection || stopped) return;
			live.connection = "syncing";
			state.publish("connection");
			context = {
				devices: new Devices(connection),
				state,
				repo,
				completed,
				waitForIdle,
				sender: settings.sender,
				write,
				connected: () => client === connection && !stopped,
			};
			configDirty = true;
			recheckTanks = true;
			schedule(0);
		} catch {
			if (client === connection) disconnect();
		}
	}
	async function command(
		id: string,
		action: Action,
		operationId: string,
		actor: string,
	) {
		const ctx = context;
		if (!ctx || live.connection !== "online" || !live.storageReady)
			throw new StationError(503, "offline", "Station unavailable");
		try {
			await pumps.run(id, async () => {
				if (!ctx.connected() || !live.storageReady)
					throw new StationError(503, "offline", "Station unavailable");
				await control(ctx, id, action, operationId, actor);
			});
		} finally {
			schedule();
		}
	}
	const api: ManagerApi = {
		settings,
		snapshot: state.snapshot,
		subscribe: state.subscribe,
		command,
		history: repo.history,
		daily: repo.daily,
		activity: repo.activity,
	};
	return {
		api,
		start() {
			if (!stopped) return;
			stopped = false;
			void connect();
		},
		async stop() {
			stopped = true;
			clearTimeout(scheduled);
			clearTimeout(reconnect);
			const old = client;
			client = undefined;
			context = undefined;
			await old?.close();
			await scanning;
			await pumps.drain();
			await storage.drain();
			state.offline();
		},
	};
}
