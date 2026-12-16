import { expect, test } from "bun:test";
import { FdcClient, type XmlNode } from "../src";
import { decode } from "../src/protocol";
import { Frames, frame } from "../src/transport";

test("split and coalesced frames", () => {
	const parser = new Frames();
	const first = frame("<a/>");
	expect([...parser.push(first.subarray(0, 3))]).toEqual([]);
	const frames = [
		...parser.push(Buffer.concat([first.subarray(3), frame("<b/>")])),
	];
	expect(frames.length).toBe(2);
	expect(frames).toEqual(["<a/>", "<b/>"]);
});
test("reject invalid headers and XML", () => {
	for (const hex of ["000000000000", "001000010000", "000000010001"])
		expect(() => [...new Frames().push(Buffer.from(hex, "hex"))]).toThrow();
	for (const xml of ["<!DOCTYPE a><a/>", "<a></b>", "<a>"])
		expect(() => decode(xml)).toThrow();
});

const hostname = "127.0.0.1";
async function fixture(
	run: (
		client: FdcClient,
		events: XmlNode[],
		disconnected: Promise<Error>,
	) => Promise<void>,
	logOnCode = "ERRCD_OK",
) {
	const parser = new Frames();
	const packets: Buffer[] = [];
	const requests: string[] = [];
	const udp = await Bun.udpSocket({
		hostname,
		port: 0,
		socket: {
			data(_, data) {
				packets.push(Buffer.from(data));
			},
		},
	});
	let peerPort = 0;
	const server = Bun.listen({
		hostname,
		port: 0,
		socket: {
			data(socket, data) {
				peerPort = socket.remotePort;
				for (const xml of parser.push(data)) {
					requests.push(xml);
					const req = decode(xml).ServiceRequest as XmlNode;
					if (!req) continue;
					const op = req["@_RequestType"];
					if (op === "Drop") {
						socket.end();
						continue;
					}
					if (op === "Ready")
						socket.write(frame('<FDCMessage MessageType="FDCReady"/>'));
					const reply = (id: unknown, result: string) =>
						frame(
							`<ServiceResponse RequestType="${op}" RequestID="${id}" OverallResult="${result}"><FDCdata>${op === "LogOn" ? `<ErrorCode>${logOnCode}</ErrorCode>` : ""}<N>001</N><N>2.00</N></FDCdata></ServiceResponse>`,
						);
					if (op === "Read") {
						socket.write(frame('<FDCMessage MessageType="Event"/>'));
						socket.write(reply("1", "Failure"));
					}
					socket.write(
						reply(req["@_RequestID"], op === "Fail" ? "Failure" : "Success"),
					);
				}
			},
		},
	});
	const events: XmlNode[] = [];
	const disconnected = Promise.withResolvers<Error>();
	const client = new FdcClient({
		port: server.port,
		udpPort: udp.port,
		sender: "Demo",
		workstation: "POS01",
		intervalMs: 80,
		onMessage: (m) => events.push(m),
		onDisconnect: disconnected.resolve,
	});
	try {
		if (logOnCode !== "ERRCD_OK") {
			const error = await client.connect().catch((e) => e);
			expect(error?.message).toContain(logOnCode);
			return;
		}
		await client.connect();
		await run(client, events, disconnected.promise);
		if (requests.some((xml) => xml.includes('RequestType="Read"'))) {
			await client.close();
			expect(requests.at(-1)).toContain('RequestType="LogOff"');
			expect(
				await Promise.race([disconnected.promise, Promise.resolve("closed")]),
			).toBe("closed");
		}
		await Bun.sleep(15);
		expect(requests[0]).toContain("<InterfaceVersion>1.0</InterfaceVersion>");
		expect(requests.join("")).toContain('MessageType="POSReady"');
		const beat = packets[0];
		if (!beat) throw new Error("Missing UDP heartbeat");
		expect(beat.readUInt16BE(4)).toBe(peerPort);
		expect(beat.subarray(6).toString("hex")).toBe("1c010301");
	} finally {
		await client.close();
		server.stop(true);
		udp.close();
	}
}
test("dispatches events, ignores stale replies and checks overall result", () =>
	fixture(async (client, events) => {
		const response = await client.request("Read");
		expect(events[0]?.["@_MessageType"]).toBe("Event");
		expect(response.FDCdata).toEqual({ N: ["001", "2.00"] });
		expect((await client.request("Fail").catch((e) => e)).message).toContain(
			"Failure",
		);
	}));
test("disconnect rejects pending work", () =>
	fixture(async (client) => {
		expect((await client.request("Drop").catch((e) => e)).message).toContain(
			"disconnected",
		);
	}));
test("three missed heartbeats disconnect", () =>
	fixture(async (client, events, lost) => {
		await Bun.sleep(125);
		const start = performance.now();
		await client.request("Ready");
		expect(events[0]?.["@_MessageType"]).toBe("FDCReady");
		await Bun.sleep(175);
		await client.request("Probe");
		expect((await lost).message).toMatch(/heartbeat/i);
		expect(performance.now() - start).toBeGreaterThanOrEqual(230);
	}));
test("rejects LogOn device errors even on overall success", () =>
	fixture(async () => {}, "ERRCD_DENIED"));
test("delivers valid frame before invalid header", () => {
	const received: string[] = [];
	const chunk = Buffer.concat([frame("<a/>"), Buffer.alloc(6)]);
	expect(() => {
		for (const xml of new Frames().push(chunk)) received.push(xml);
	}).toThrow();
	expect(received).toEqual(["<a/>"]);
});
