import type { StationEvent } from "@fdc-pos/contracts";
import type { Response } from "express";
import type { ManagerApi } from "../station/api";

export function streamEvents(
	res: Response,
	api: ManagerApi,
	initialExpiry: number,
	check: () => Promise<number>,
	checkMs: number,
) {
	let expiresAt = initialExpiry;
	const snapshot = api.snapshot();
	res.set({
		"Content-Type": "text/event-stream",
		"Cache-Control": "private, no-store, no-transform",
		"X-Accel-Buffering": "no",
	});
	let closed = false;
	let unsubscribe: (() => void) | undefined;
	let timer: ReturnType<typeof setTimeout>;
	let expiry: ReturnType<typeof setTimeout>;
	function close(abort = false) {
		if (closed) return;
		closed = true;
		clearTimeout(timer);
		clearTimeout(expiry);
		unsubscribe?.();
		if (abort) res.destroy();
		else if (!res.destroyed) res.end();
	}
	function write(frame: string) {
		if (closed) return;
		if (Date.now() >= expiresAt) return close();
		try {
			if (!res.write(frame)) close(true);
		} catch {
			close(true);
		}
	}
	function send(event: StationEvent) {
		write(`data: ${JSON.stringify(event)}\n\n`);
	}
	function schedule() {
		// Retain a hard deadline even if the session store stops responding.
		expiry = setTimeout(
			() => close(),
			Math.min(expiresAt - Date.now(), 2147483647),
		);
		timer = setTimeout(async () => {
			try {
				// Fail closed if revalidation takes longer than one interval or five seconds.
				timer = setTimeout(() => close(), Math.min(checkMs, 5000));
				const until = await check();
				clearTimeout(timer);
				if (closed) return;
				if (until <= Date.now()) return close();
				clearTimeout(expiry);
				expiresAt = until;
				schedule();
				write(": keepalive\n\n");
			} catch {
				close();
			}
		}, checkMs);
	}
	res.once("close", () => close());
	send({ version: 1, type: "snapshot", snapshot });
	if (!closed) {
		unsubscribe = api.subscribe(send);
		schedule();
	}
}
