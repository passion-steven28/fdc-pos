import type { Pump } from "@fdc-pos/contracts";
import { authorise } from "./auto-authorise";
import type { StationContext } from "./context";
import { capture } from "./sale-capture";

// Query pump state first. A completion between this query and the sales read
// can be captured here, or in the next pass without abandoning an active intent.
export async function reconcile(ctx: StationContext, pump: Pump) {
	const { devices, repo, write } = ctx;
	const id = pump.id;
	const version = ctx.version(id);
	const valid = () => ctx.connected() && version === ctx.version(id);
	const mode = await devices.mode(id);
	const status = await devices.state(id);
	const live = await devices.current(id);
	const pending = await devices.outstanding(id);
	// Remember the first scan even if storage fails before we can identify the intent.
	for (const sale of pending) if (sale.token) ctx.observe(sale.token);
	const previous = pump.hold;
	let hold: string | null = null;
	const next: Pump = {
		...pump,
		mode,
		state: status.state,
		hold,
		nozzles: pump.nozzles.map((n) => {
			const pos = status.nozzles.find((row) => row.number === n.number);
			return {
				...n,
				raised: pos?.raised ?? false,
				locked: pos?.locked ?? true,
			};
		}),
		active: live
			? {
					operationId: null,
					nozzle: live.nozzle,
					amountMinor: live.amountMinor,
					volumeMl: live.volumeMl,
					priceMilli: live.priceMilli,
				}
			: null,
	};

	if (!valid()) return false;
	try {
		const open = await write(() => repo.open(id));

		if (status.state === "FDC_READY") ctx.waitForIdle.delete(id);
		const current = open.find(
			(row) => row.token === live?.token && row.nozzle === live.nozzle,
		);
		if (next.active && current && valid()) {
			next.active.operationId = current.id;
			// A verified in-progress sale can still deliver its original completion event.
			ctx.issued.set(id, current.token);
		}
		if (live && !current) hold = "Unrecognised active operation";

		for (const sale of pending) {
			const reason = await capture(ctx, id, sale);
			if (reason) hold = reason;
		}
		for (const saved of await write(() => repo.pending(id))) {
			if (!pending.some((s) => s.token === saved.token))
				await write(() => repo.cleared(saved.id));
		}
		for (const attempt of open) {
			if (!valid()) return false;
			if (
				attempt.token === live?.token ||
				pending.some((s) => s.token === attempt.token)
			)
				continue;
			if (status.state === "FDC_READY" || status.state === "FDC_CALLING") {
				await write(() =>
					repo.log("unresolved", id, "No matching controller transaction"),
				);
				await write(() => repo.abandon(attempt.id));
				if (status.state === "FDC_CALLING") ctx.waitForIdle.add(id);
			}
		}
		if (!valid()) return false;
		next.hold = hold;
		if (status.state === "FDC_CALLING" && !hold && !live) {
			if (status.reservation) next.hold = "Reserved";
			else if (ctx.waitForIdle.has(id))
				next.hold = "Return nozzle before retry";
			else if (!ctx.state.live.storageReady) next.hold = "Storage unavailable";
			else next.hold = await authorise(ctx, next);
		}
		if (!valid()) return false;
		if (next.hold && previous !== next.hold)
			await write(() => repo.log("pump-hold", id, next.hold ?? ""));
		return valid();
	} finally {
		if (valid()) Object.assign(pump, next);
	}
}
