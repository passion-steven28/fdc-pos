import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { resolve } from "node:path";
import { snapshotSchema } from "@fdc-pos/contracts";
import { createDb } from "@fdc-pos/db";
import { FdcClient } from "@fdc-pos/fdc";
import { Devices } from "@fdc-pos/fdc/devices";
import { createRepository } from "../src/modules/transactions/transactions.repository";
import { createStation } from "../src/station/runtime";
import { migrate } from "./database";

const directory =
	process.env.FDC_SIMULATOR_DIR ??
	resolve(import.meta.dir, "../../../../fdc-simulator");
const simulator = test.skipIf(!existsSync(resolve(directory, "server.py")));
const host = "127.0.0.1";

function pythonExecutable() {
	if (process.env.PYTHON) return process.env.PYTHON;
	const executable = Bun.which("python3") ?? Bun.which("python");
	// A Windows Store alias can appear on PATH without being executable by Bun.
	if (executable && !executable.includes("\\Microsoft\\WindowsApps\\"))
		return executable;
	if (Bun.which("uv"))
		return execFileSync("uv", ["python", "find", "--offline"], {
			encoding: "utf8",
		}).trim();
	return executable ?? "python";
}

async function tcpPort() {
	const server = createServer();
	await new Promise<void>((ok, fail) =>
		server.once("error", fail).listen(0, host, ok),
	);
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("No local port");
	await new Promise<void>((ok) => server.close(() => ok()));
	return address.port;
}
async function until(
	assertion: () => boolean | Promise<boolean>,
	label: string,
) {
	const start = Date.now();
	while (Date.now() - start < 12000) {
		if (await assertion()) return;
		await Bun.sleep(30);
	}
	throw new Error(`Timeout waiting for ${label}`);
}

async function fixture(manual = true) {
	const port = await tcpPort();
	const control = await tcpPort();
	const udp = await Bun.udpSocket({ hostname: host, port: 0 });
	const udpPort = udp.port;
	udp.close();
	const db = createDb({ DATABASE_URL: "file::memory:" });
	await migrate(db);
	const repo = createRepository(db, "test", "Africa/Dar_es_Salaam");
	const settings = {
		station: "test",
		timeZone: "Africa/Dar_es_Salaam",
		sender: "TestPOS",
		workstation: "T01",
		port,
		udpPort,
		intervalMs: 500,
	};
	const runtime = createStation(settings, repo);
	const proc = Bun.spawn(
		[
			pythonExecutable(),
			"-B",
			"server.py",
			"--port",
			String(port),
			"--control",
			String(control),
			"--udp-port",
			String(udpPort),
			"--interval",
			"0.5",
			...(manual ? ["--manual"] : []),
		],
		{
			cwd: directory,
			stdout: "ignore",
			stderr: "pipe",
			env: { ...process.env, FDC_PASSPHRASE: "" },
		},
	);
	const api = runtime.api;
	const pump = (id = "1") => api.snapshot().pumps.find((x) => x.id === id);
	const command = (cmd: string) =>
		new Promise<string>((ok, fail) => {
			const socket = createConnection({ host, port: control }, () =>
				socket.write(`${cmd}\n`),
			);
			let response = "";
			socket
				.on("data", (chunk) => {
					response += chunk;
				})
				.on("error", fail)
				.on("end", () => {
					if (response.startsWith("Error:")) fail(new Error(response));
					else ok(response);
				});
			socket.setTimeout(2000, () =>
				socket.destroy(new Error("Control timeout")),
			);
		});
	const rows = () => api.history({ limit: 50, offset: 0 });
	const close = async () => {
		await runtime.stop();
		if (proc.exitCode === null) proc.kill();
		await proc.exited;
		db.$client.close();
	};
	try {
		runtime.start();
		await until(async () => {
			if (proc.exitCode !== null)
				throw new Error(await new Response(proc.stderr).text());
			return api.snapshot().connection === "online";
		}, `station to start ${port}`);
	} catch (error) {
		console.error(
			runtime.api.snapshot(),
			await repo.activity({ limit: 5, offset: 0 }),
		);
		await close();
		throw error;
	}
	return { api, pump, command, rows, runtime, close, repo, settings };
}

simulator(
	"a competing session drops the socket, then a foreign sale holds only its pump",
	async () => {
		const { settings, api, pump, command, rows, runtime, close } =
			await fixture();
		const replace = new FdcClient({
			...settings,
			onMessage: () => {},
			onDisconnect: () => {},
		});
		const other = new FdcClient({
			...settings,
			sender: "OtherPOS",
			onMessage: () => {},
			onDisconnect: () => {},
		});
		try {
			await replace.connect();
			await until(() => api.snapshot().connection === "offline", "socket loss");
			await replace.close();
			await until(
				() => api.snapshot().connection === "online",
				"automatic reconnect",
			);
			await runtime.stop();
			await other.connect();
			const foreign = new Devices(other);
			await command("lift 1 1");
			await foreign.authorise("1", "foreign");
			await command("flow 1 2.000");
			await command("down 1");
			await foreign.saleCommand("1", "1", "LockFuelSaleTrx");
			runtime.start();
			await until(
				() => pump()?.hold === "Unrecognised sale",
				"foreign sale hold",
			);
			expect((await foreign.details("1", "1"))?.owner).toBe("OtherPOS");
			expect(await rows()).toHaveLength(0);
			await command("lift 2 1");
			await until(
				() => !!pump("2")?.active?.operationId,
				"second pump remains available",
			);
			const op = pump("2")?.active?.operationId;
			if (!op) throw new Error("Missing operation");
			await api.command("2", "terminate", op, "manager");
			await until(
				async () => !!(await rows())[0]?.cleared,
				"record zero-volume termination",
			);
			const day = (await rows())[0]?.day;
			if (!day) throw new Error("Missing day");
			expect(await api.daily(day)).toHaveLength(0);
			expect(await api.activity({ limit: 50, offset: 0 })).toContainEqual(
				expect.objectContaining({
					actor: "manager",
					action: "terminate",
					outcome: "confirmed",
				}),
			);
			await foreign.saleCommand("1", "1", "ClearFuelSaleTrx");
			await until(() => pump()?.hold === null, "release foreign hold");
		} finally {
			await replace.close();
			await other.close();
			await close();
		}
	},
	30000,
);

simulator(
	"manual diesel, manager controls, alarms and tank refresh",
	async () => {
		const { api, pump, command, rows, close } = await fixture();
		try {
			expect(snapshotSchema.parse(api.snapshot()).pumps).toHaveLength(2);
			expect(api.snapshot().products).toHaveLength(2);
			expect(pump()?.state).toBe("FDC_READY");
			await command("lift 1 2");
			await until(
				() => Boolean(pump()?.active?.operationId),
				"automatic authorisation",
			);
			const operation = pump()?.active?.operationId;
			if (!operation) throw new Error("missing operation");
			await command("flow 1 4.000");
			await api.command("1", "suspend", operation, "manager");
			await until(() => pump()?.state === "FDC_SUSPENDED_FUELLING", "pause");
			await api.command("1", "resume", operation, "manager");
			await command("down 1");
			await until(
				async () => Boolean((await rows())[0]?.cleared),
				"confirmed clearance",
			);
			expect(await rows()).toMatchObject([
				{
					volumeMl: 4000,
					priceMilli: 1799,
					amountMinor: 720,
					currency: "EUR",
					product: "Diesel",
				},
			]);
			await until(
				() => api.snapshot().tanks[1]?.volumeMl === 10496000,
				"tank refresh",
			);
			expect(await command("status")).toContain("sales=[]");
			await command("alarm TP 2 3 High level");
			await until(
				() => api.snapshot().alarms[0]?.text === "High level",
				"alarm",
			);
			await command("alarm TP 2 3");
			await until(() => api.snapshot().alarms.length === 0, "alarm clearance");
			await command("state TP 2 OFFLINE");
			await until(() => api.snapshot().tanks[1]?.stale === true, "stale tank");
			expect(api.snapshot().tanks[1]?.volumeMl).toBe(10496000);
		} finally {
			await close();
		}
	},
	30000,
);

simulator(
	"automatic site stays idle until a lift, then uses the simulator target",
	async () => {
		const { command, rows, close } = await fixture(false);
		try {
			await Bun.sleep(1300);
			expect(await rows()).toHaveLength(0);
			await command("lift 1 2");
			await until(
				async () => Boolean((await rows())[0]?.cleared),
				"10L diesel",
			);
			expect(await rows()).toMatchObject([
				{ volumeMl: 10000, amountMinor: 1799 },
			]);
		} finally {
			await close();
		}
	},
	30000,
);

simulator(
	"a sale that finishes after a mid-flow reconnect keeps its completion timestamp",
	async () => {
		const { command, runtime, pump, rows, close } = await fixture();
		try {
			await command("lift 1 2");
			await until(() => !!pump()?.active?.operationId, "initial authorisation");
			const operation = pump()?.active?.operationId;
			await command("flow 1 2.000");
			await runtime.stop();
			runtime.start();
			await until(
				() =>
					pump()?.active?.operationId === operation &&
					pump()?.active?.volumeMl === 2000,
				"matching active operation after reconnect",
			);
			await command("down 1");
			await until(
				async () => !!(await rows())[0]?.cleared,
				"live completion after reconnect",
			);
			expect(await rows()).toMatchObject([
				{ id: operation, estimated: false, volumeMl: 2000 },
			]);
		} finally {
			await close();
		}
	},
	30000,
);

simulator(
	"parallel lifts, rejected stale control and recovery across a dropped session",
	async () => {
		const { api, command, pump, rows, runtime, close } = await fixture();
		try {
			await Promise.all([command("lift 1 2"), command("lift 2 1")]);
			await until(
				() => !!pump()?.active && !!pump("2")?.active,
				"both pumps active",
			);
			await expect(
				api.command("1", "terminate", crypto.randomUUID(), "manager"),
			).rejects.toMatchObject({ status: 409 });
			await command("flow 1 2.000");
			await command("flow 2 1.000");
			await runtime.stop();
			await command("down 1");
			await command("down 2");
			expect(await rows()).toHaveLength(0);
			runtime.start();
			await until(async () => {
				const sales = await rows();
				return sales.length === 2 && sales.every((s) => s.cleared);
			}, "both recovered");
			expect((await rows()).every((s) => s.estimated)).toBe(true);
		} finally {
			await close();
		}
	},
	30000,
);

for (const fault of ["before", "after"] as const) {
	simulator(
		`storage loss ${fault} commit retains the controller copy`,
		async () => {
			const { repo, api, command, rows, pump, runtime, close, settings } =
				await fixture();
			try {
				await command("lift 1 2");
				await until(() => !!pump()?.active, "authorisation");
				await command("flow 1 1.000");
				await command("alarm TP 2 3 High level");
				await until(() => api.snapshot().alarms.length === 1, "active alarm");
				const record = repo.record;
				let first: number | undefined;
				repo.record = async (source, data) => {
					first ??= data.observedAt;
					if (fault === "after") await record(source, data);
					throw new Error("Simulated disk failure");
				};
				await command("down 1");
				await until(() => !api.snapshot().storageReady, "storage outage");
				expect((await rows()).length).toBe(fault === "after" ? 1 : 0);
				expect(await command("status")).toContain("sales=['1']");
				await command("lift 2 1");
				await until(
					() => pump("2")?.state === "FDC_CALLING",
					"live call during outage",
				);
				await Bun.sleep(2200);
				expect(api.snapshot().storageReady).toBe(false);
				expect(await command("status")).toContain("FP 2: FDC_CALLING");
				await command("down 2");
				await runtime.stop();
				repo.record = record;
				const restarted = createStation(settings, repo);
				restarted.start();
				try {
					await until(
						() => restarted.api.snapshot().alarms[0]?.stale === true,
						"restored stale alarm",
					);
					await until(
						async () => !!(await rows())[0]?.cleared,
						"persisted and cleared on restart",
					);
					expect(await rows()).toMatchObject([
						{ estimated: false, observedAt: first },
					]);
				} finally {
					await restarted.stop();
				}
				expect(await command("status")).not.toContain("sales=['1']");
			} finally {
				await close();
			}
		},
		30000,
	);
}
