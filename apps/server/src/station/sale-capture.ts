import type { ControllerSale } from "@fdc-pos/fdc/devices";
import { SaleConflict } from "../modules/transactions/transactions.repository";
import type { StationContext } from "./context";

export async function capture(
	ctx: StationContext,
	pumpId: string,
	sale: ControllerSale,
) {
	const { devices, repo, sender, write } = ctx;
	const observation = ctx.observe(sale.token);
	const source = sale.token
		? await write(() => repo.find(sale.token))
		: undefined;
	if (
		!source ||
		source.pumpId !== pumpId ||
		source.status === "abandoned" ||
		source.nozzle !== sale.nozzle ||
		source.mode !== sale.mode ||
		sale.author !== sender
	)
		return "Unrecognised sale";
	const observedAt = source.observedAt ?? observation.observedAt;
	const estimated = source.estimated ?? observation.estimated;
	if (source.status === "open" && source.observedAt === null)
		await write(() => repo.observe(source.token, observedAt, estimated));
	if (sale.state === "Payable") {
		await devices.saleCommand(pumpId, sale.sequence, "LockFuelSaleTrx");
	}
	const locked = await devices.details(pumpId, sale.sequence);
	if (locked?.state !== "Locked" || locked.owner !== sender)
		return "Sale lock unavailable";
	if (
		locked.token !== source.token ||
		locked.nozzle !== source.nozzle ||
		locked.mode !== source.mode ||
		locked.author !== sender ||
		locked.amountMinor !== sale.amountMinor ||
		locked.volumeMl !== sale.volumeMl ||
		locked.priceMilli !== sale.priceMilli
	)
		return "Sale changed under lock";
	const { sequence, priceMilli, volumeMl, amountMinor } = locked;
	try {
		const record = await write(() =>
			repo.record(source, {
				sequence,
				priceMilli,
				volumeMl,
				amountMinor,
				observedAt,
				estimated,
			}),
		);
		if (source.status === "open") ctx.state.publish("sale", record);
		if (!ctx.connected()) return "Clearance pending";
		await devices.saleCommand(pumpId, sequence, "ClearFuelSaleTrx");
		if ((await devices.details(pumpId, sequence))?.token === sale.token)
			return "Clearance pending";
		await write(() => repo.cleared(record.id));
	} catch (error) {
		if (error instanceof SaleConflict) return "Conflicting stored sale";
		throw error;
	}
	return null;
}
