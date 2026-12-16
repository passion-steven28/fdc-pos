import type { FdcClient, XmlNode } from "./index";

export function scaled(raw: string, precision: number) {
	const [whole, fraction = ""] = raw.split(".");
	if (!/^\d+(\.\d+)?$/.test(raw) || fraction.length > precision)
		throw new Error("Invalid FDC decimal");
	const n = Number(whole + fraction.padEnd(precision, "0"));
	if (!Number.isSafeInteger(n)) throw new Error("FDC decimal out of range");
	return n;
}

function node(value: unknown): XmlNode {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error("Missing FDC element");
	return value as XmlNode;
}
function list(value: unknown) {
	if (value === undefined) return [];
	return (Array.isArray(value) ? value : [value]).map(node);
}
function text(value: unknown) {
	if (typeof value !== "string" || !value) throw new Error("Missing FDC value");
	return value;
}
function attr(n: XmlNode, name: string) {
	return text(n[`@_${name}`]);
}
function deviceId(n: XmlNode) {
	return attr(n, "DeviceID");
}
function checked(n: XmlNode) {
	if (n.ErrorCode !== undefined && n.ErrorCode !== "ERRCD_OK")
		throw new Error(`FDC device error: ${String(n.ErrorCode)}`);
	return n;
}
function device(kind: string, id: string, values: XmlNode = {}) {
	return { DeviceClass: { "@_Type": kind, "@_DeviceID": id, ...values } };
}
function readAmounts(n: XmlNode, current = false) {
	const prefix = current ? "Current" : "";
	return {
		priceMilli: scaled(text(n[`${prefix}UnitPrice`]), 3),
		volumeMl: scaled(text(n[`${prefix}Volume`]), 3),
		amountMinor: scaled(text(n[`${prefix}Amount`]), 2),
	};
}
export type ControllerSale = {
	sequence: string;
	token: string;
	nozzle: string;
	mode: string;
	owner: string;
	author: string;
	state: string;
	priceMilli: number;
	volumeMl: number;
	amountMinor: number;
};
function readSale(d: XmlNode): ControllerSale {
	return {
		...readAmounts(d),
		sequence: attr(d, "TransactionSeqNo"),
		token: String(d.ReleaseToken ?? ""),
		nozzle: attr(d, "NozzleNo"),
		mode: attr(node(d.FuelMode), "ModeNo"),
		owner: String(d.LockingApplicationSender ?? ""),
		author: String(d.AuthorisationApplicationSender ?? ""),
		state: text(d.State),
	};
}
export function notification(message: XmlNode) {
	const data = node(message.FDCdata);
	const timestamp = Date.parse(String(data.FDCTimeStamp));
	const devices = list(data.DeviceClass).map((d) => ({
		id: deviceId(d),
		kind: attr(d, "Type"),
		error: d.ErrorCode !== undefined && d.ErrorCode !== "ERRCD_OK",
		sequence: String(d["@_TransactionSeqNo"] ?? ""),
		token: String(d.ReleaseToken ?? ""),
		state: String(d.State ?? ""),
		alarms: list(d.AlarmMsg).map((a) => ({
			number: attr(a, "Number"),
			text: attr(a, "Text"),
		})),
	}));
	return {
		id: Number(message["@_MessageID"]),
		type: attr(message, "MessageType"),
		timestamp,
		devices,
		exception: String(data.ExceptionNo ?? ""),
	};
}

export class Devices {
	constructor(private readonly client: Pick<FdcClient, "request">) {}
	private async read(type: string, body: XmlNode = {}) {
		return checked(node((await this.client.request(type, body)).FDCdata));
	}
	private async fp(
		type: string,
		id: string,
		values: XmlNode = {},
		optional = false,
	) {
		const data = await this.read(type, device("FP", id, values));
		const rows = list(data.DeviceClass);
		if (!rows.length) throw new Error("Missing pump reply");
		return rows.filter((d) => {
			if (deviceId(d) !== id || attr(d, "Type") !== "FP")
				throw new Error("Mismatched pump reply");
			if (optional && d.ErrorCode === "ERRCD_NOTRANS") return false;
			if (!d.ErrorCode) throw new Error("Missing pump result");
			checked(d);
			return true;
		});
	}
	async configuration() {
		const country = await this.read("GetCountrySettings");
		const currency = text(country.CurrencyCode);
		const names = list(
			node((await this.read("GetProductTable")).FuelProducts).Product,
		);
		const modes = list((await this.read("GetModeTable")).FuelMode).map((m) =>
			attr(m, "ModeNo"),
		);
		const dsps = list((await this.read("GetDSPConfiguration")).DeviceClass).map(
			checked,
		);
		const products = names.map((p) => {
			const id = attr(p, "ProductNo");
			const product = dsps
				.flatMap((d) => list(d.Product))
				.find((d) => attr(d, "ProductNo") === id);
			const prices: Record<string, number> = {};
			for (const price of list(product?.FuelPrice))
				prices[attr(price, "ModeNo")] = scaled(text(price["#text"]), 3);
			return { id, name: attr(p, "ProductName"), prices };
		});
		const pumps = dsps
			.flatMap((d) => list(d.DeviceClass))
			.map(checked)
			.map((p) => ({
				id: deviceId(p),
				number: attr(p, "PumpNo"),
				nozzles: list(p.Nozzle).map((n) => ({
					number: attr(n, "NozzleNo"),
					productId: attr(node(n.ProductID), "ProductNo"),
				})),
			}));
		const tanks = list((await this.read("GetTLGConfiguration")).DeviceClass)
			.map(checked)
			.flatMap((group) => list(group.DeviceClass))
			.map(checked)
			.map((t) => ({
				id: deviceId(t),
				number: attr(t, "TankNo"),
				productId: attr(t, "ProductNo"),
				capacityMl: scaled(text(t.ShellCapacity), 3),
			}));
		return { currency, products, modes, pumps, tanks };
	}

	async tank(id: string) {
		const state = text(
			checked(
				node((await this.read("GetTPState", device("TP", id))).DeviceClass),
			).DeviceState,
		);
		const row = node(
			(await this.read("GetTankData", device("TP", id))).DeviceClass,
		);
		if (row.ErrorCode === "ERRCD_READERR") return { state, volumeMl: null };
		return {
			state,
			volumeMl: scaled(
				text(node(checked(row).MeasurementData).TotalObservedVolume),
				3,
			),
		};
	}
	async mode(id: string) {
		return attr(
			node((await this.fp("GetFPFuelMode", id))[0]?.FuelMode),
			"ModeNo",
		);
	}
	async state(id: string) {
		const d = node((await this.fp("GetFPState", id))[0]);
		const nozzles = list(d.Nozzle)
			.map(checked)
			.map((n) => ({
				number: attr(n, "NozzleNo"),
				raised: n.LogicalNozzle === "NozzleUp",
				locked:
					n.LogicalState !== "Unlocked" || n.TankLogicalState !== "Unlocked",
			}));
		return {
			state: text(d.DeviceState),
			nozzles,
			reservation: String(d.LockingApplicationSender ?? ""),
		};
	}
	async current(id: string) {
		const [d] = await this.fp("GetCurrentFuellingStatus", id, {}, true);
		return d
			? {
					...readAmounts(d, true),
					token: String(d.ReleaseToken ?? ""),
					nozzle: text(d.CurrentNozzle),
				}
			: null;
	}
	async outstanding(id: string) {
		const sales = await this.fp("GetAvailableFuelSaleTrxs", id, {}, true);
		return Promise.all(
			sales.map(async (row) => this.details(id, attr(row, "TransactionSeqNo"))),
		).then((rows) => rows.filter((r) => r !== null));
	}
	async details(id: string, sequence: string) {
		const [d] = await this.fp(
			"GetFuelSalesTrxDetails",
			id,
			{ "@_TransactionSeqNo": sequence },
			true,
		);
		if (!d) return null;
		const result = readSale(d);
		if (result.sequence !== sequence) throw new Error("Wrong sale sequence");
		return result;
	}
	async authorise(id: string, token: string) {
		await this.fp("AuthoriseFuelPoint", id, { ReleaseToken: token });
	}
	async saleCommand(
		id: string,
		sequence: string,
		action: "LockFuelSaleTrx" | "ClearFuelSaleTrx",
	) {
		await this.fp(action, id, { "@_TransactionSeqNo": sequence });
	}
	async control(id: string, action: "suspend" | "resume" | "terminate") {
		const operations = {
			suspend: "SuspendFuelling",
			resume: "ResumeFuelling",
			terminate: "TerminateFuelling",
		};
		await this.fp(operations[action], id);
	}
}
export type Configuration = Awaited<ReturnType<Devices["configuration"]>>;
