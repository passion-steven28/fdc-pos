import type { Action } from "@fdc-pos/contracts";
import { StationError } from "../../station/api";
import type { StationContext } from "../../station/context";

const running = ["FDC_STARTED", "FDC_FUELLING"];
const suspended = ["FDC_SUSPENDED_STARTED", "FDC_SUSPENDED_FUELLING"];

export async function control(
	ctx: StationContext,
	id: string,
	action: Action,
	op: string,
	actor: string,
) {
	const { devices, state, repo, write } = ctx;
	const pump = state.live.pumps.find((p) => p.id === id);
	if (!pump?.active || pump.active.operationId !== op)
		throw new StationError(409, "stale", "The pump operation has changed");
	const intent = (await repo.open(id)).find((i) => i.id === op);
	if (!intent) throw new StationError(409, "stale", "The operation has ended");
	const audit = await write(() => repo.log(action, id, "unconfirmed", actor));
	let sent = false;
	try {
		const { state: before } = await devices.state(id);
		const active = await devices.current(id);
		const permitted =
			action === "terminate"
				? [...running, ...suspended]
				: action === "resume"
					? suspended
					: running;
		if (
			!permitted.includes(before) ||
			active?.token !== intent.token ||
			!ctx.connected() ||
			!state.live.storageReady
		) {
			await write(() => repo.outcome(audit, "rejected"));
			throw new StationError(
				409,
				"stale",
				"The requested transition is no longer possible",
			);
		}
		sent = true;
		await devices.control(id, action);
		const { state: after } = await devices.state(id);
		const now = await devices.current(id);
		const confirmed =
			action === "terminate"
				? after === "FDC_READY" && !now
				: now?.token === intent.token &&
					(action === "suspend" ? suspended : running).includes(after);
		if (!confirmed) throw new Error("Unexpected pump state");
		await write(() => repo.outcome(audit, "confirmed"));
	} catch (error) {
		if (error instanceof StationError) throw error;
		throw new StationError(
			503,
			sent ? "unconfirmed" : "offline",
			sent ? "Command outcome is unknown" : "Controller unavailable",
		);
	}
}
