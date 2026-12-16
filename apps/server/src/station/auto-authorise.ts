import type { Pump } from "@fdc-pos/contracts";
import type { StationContext } from "./context";

export async function authorise(ctx: StationContext, pump: Pump) {
	const { devices, repo, state, write } = ctx;
	const nozzle = pump.nozzles.find((n) => n.raised && !n.locked);
	const product = state.live.products.find((p) => p.id === nozzle?.productId);
	if (!nozzle || !product?.prices[pump.mode]) return "No available product";
	const attempt = await write(() =>
		repo.createIntent({
			pumpId: pump.id,
			pumpNo: pump.number,
			nozzle: nozzle.number,
			productId: product.id,
			product: product.name,
			mode: pump.mode,
			currency: state.live.currency,
		}),
	);
	ctx.waitForIdle.add(pump.id);
	const fresh = await devices.state(pump.id);
	if (
		!ctx.connected() ||
		!state.live.storageReady ||
		fresh.state !== "FDC_CALLING" ||
		fresh.reservation ||
		!fresh.nozzles.some(
			(n) => n.number === nozzle.number && n.raised && !n.locked,
		)
	) {
		await write(() => repo.abandon(attempt.id));
		return "Call withdrawn or unavailable";
	}
	ctx.issued.set(pump.id, attempt.token);
	await devices.authorise(pump.id, attempt.token);
	const active = await devices.current(pump.id);
	if (active?.token === attempt.token && active.nozzle === nozzle.number) {
		ctx.waitForIdle.delete(pump.id);
		pump.active = {
			operationId: attempt.id,
			nozzle: active.nozzle,
			amountMinor: active.amountMinor,
			volumeMl: active.volumeMl,
			priceMilli: active.priceMilli,
		};
		pump.state = (await devices.state(pump.id)).state;
		return null;
	}
	return "Authorisation unconfirmed";
}
