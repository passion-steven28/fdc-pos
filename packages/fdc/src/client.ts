import { decode, encode, type XmlNode } from "./protocol";
import { Frames, frame } from "./transport";

interface Options {
	port: number;
	udpPort: number;
	sender: string;
	workstation: string;
	intervalMs: number;
	onMessage: (message: XmlNode) => void;
	onDisconnect: (error: Error) => void;
}
interface Pending {
	type: string;
	timer: ReturnType<typeof setTimeout>;
	resolve: (response: XmlNode) => void;
	reject: (error: Error) => void;
}

const hostname = "127.0.0.1";

export class FdcClient {
	private tcp?: Bun.Socket<unknown>;
	private udp?: { close(): void };
	private started = false;
	private stopped = false;
	private online = false;
	private closing = false;
	private sequence = 0;
	private heartbeat?: ReturnType<typeof setInterval>;
	private watchdog?: ReturnType<typeof setTimeout>;
	private readonly pending = new Map<string, Pending>();
	private readonly queue: Buffer[] = [];
	private readonly frames = new Frames();
	private readonly identity: XmlNode;
	constructor(private readonly options: Options) {
		this.identity = {
			"@_ApplicationSender": options.sender,
			"@_WorkstationID": options.workstation,
		};
	}
	async connect() {
		if (this.started || this.stopped) throw new Error("Session already used");
		this.started = true;
		try {
			const udp = await Bun.udpSocket({
				hostname,
				port: 0,
				socket: { error: (_, error) => this.stop(error) },
			});
			if (this.stopped) {
				udp.close();
				throw new Error("Session closed");
			}
			this.udp = udp;
			const tcp = await Bun.connect({
				hostname,
				port: this.options.port,
				socket: {
					data: (_, data) =>
						this.guard(() => {
							for (const xml of this.frames.push(data)) {
								if (!this.stopped) this.receive(decode(xml));
							}
						}),
					drain: () => this.guard(() => this.flush()),
					error: (_, error) => this.stop(error),
					close: () => this.stop(new Error("FDC disconnected")),
					end: () => this.stop(new Error("FDC disconnected")),
				},
			});
			if (this.stopped) {
				tcp.terminate();
				throw new Error("Session closed");
			}
			this.tcp = tcp;
			const logOn = await this.request("LogOn", { InterfaceVersion: "1.0" });
			const code = (logOn.FDCdata as XmlNode | undefined)?.ErrorCode;
			if (code !== "ERRCD_OK")
				throw new Error(`LogOn: ${code ?? "missing ErrorCode"}`);
			if (this.stopped) throw new Error("Session closed");
			const beat = Buffer.from("7f00000100001c010301", "hex");
			beat.writeUInt16BE(tcp.localPort, 4);
			const pulse = () => {
				udp.send(beat, this.options.udpPort, hostname);
				this.send({
					FDCMessage: {
						...this.identity,
						"@_MessageType": "POSReady",
						"@_MessageID": String(++this.sequence),
						POSdata: { POSTimeStamp: new Date().toISOString() },
					},
				});
			};
			this.resetWatchdog();
			pulse();
			this.heartbeat = setInterval(
				() => this.guard(pulse),
				this.options.intervalMs,
			);
			this.online = true;
		} catch (error) {
			this.stop(new Error("FDC connection failed"));
			throw error;
		}
	}
	private resetWatchdog() {
		clearTimeout(this.watchdog);
		this.watchdog = setTimeout(
			() => this.stop(new Error("FDC heartbeat timeout")),
			3 * this.options.intervalMs,
		);
	}
	private guard(action: () => void) {
		if (this.stopped) return;
		try {
			action();
		} catch (error) {
			this.stop(error instanceof Error ? error : new Error(String(error)));
		}
	}
	private send(node: XmlNode) {
		this.queue.push(frame(encode(node)));
		if (this.queue.length === 1) this.flush();
	}
	private flush() {
		while (this.tcp && this.queue.length) {
			const next = this.queue[0];
			if (!next) return;
			const n = this.tcp.write(next);
			if (n < 0) throw new Error("FDC write failed");
			if (n < next.length) {
				this.queue[0] = next.subarray(n);
				return;
			}
			this.queue.shift();
		}
	}
	async request(type: string, data: XmlNode = {}): Promise<XmlNode> {
		if (!this.tcp || this.stopped || (!this.online && type !== "LogOn"))
			throw new Error("FDC offline");
		const id = String(++this.sequence);
		return new Promise((resolve, reject) => {
			const timer = setTimeout(
				() => this.stop(new Error(`FDC ${type} request timeout`)),
				type === "LogOff" ? 500 : 10000,
			);
			this.pending.set(id, { type, timer, resolve, reject });
			this.guard(() =>
				this.send({
					ServiceRequest: {
						...this.identity,
						"@_RequestType": type,
						"@_RequestID": id,
						POSdata: { POSTimeStamp: new Date().toISOString(), ...data },
					},
				}),
			);
		});
	}
	private receive(root: XmlNode) {
		const message = root.FDCMessage as XmlNode;
		if (message) {
			if (message["@_MessageType"] === "FDCReady") this.resetWatchdog();
			this.options.onMessage(message);
			return;
		}
		const response = root.ServiceResponse as XmlNode;
		if (!response) throw new Error("Unexpected FDC packet");
		const id = String(response["@_RequestID"]);
		const pending = this.pending.get(id);
		if (!pending) return;
		if (response["@_RequestType"] !== pending.type)
			throw new Error("FDC response type mismatch");
		clearTimeout(pending.timer);
		this.pending.delete(id);
		const result = response["@_OverallResult"];
		if (result === "Success") pending.resolve(response);
		else pending.reject(new Error(`${pending.type}: ${result}`));
	}
	private stop(error: Error) {
		if (this.stopped) return;
		this.stopped = true;
		clearInterval(this.heartbeat);
		clearTimeout(this.watchdog);
		for (const work of this.pending.values()) {
			clearTimeout(work.timer);
			work.reject(error);
		}
		this.pending.clear();
		this.queue.length = 0;
		this.udp?.close();
		this.tcp?.terminate();
		if (this.online && !this.closing) this.options.onDisconnect(error);
	}
	async close() {
		if (this.online && !this.stopped && !this.closing) {
			this.closing = true;
			clearInterval(this.heartbeat);
			const logOff = this.request("LogOff");
			this.online = false;
			await logOff.catch(() => undefined);
		}
		this.online = false;
		this.stop(new Error("FDC session closed"));
	}
}
