# Local station server

Run one POS server per simulator. The integration targets the sibling Python simulator on IPv4 loopback with algorithm 0 and version 1.0. Its test controls and automatic authorisation are for simulation only. Do not use it to operate real equipment.

## Setup

1. Install the workspace with `pnpm install`. The server runs on Bun. Python 3.11 or newer runs the simulator.
2. Set `apps/server/.env` using the existing schema. Choose a private, randomly generated `BETTER_AUTH_SECRET` of at least 32 characters. For local development, use `BETTER_AUTH_URL=http://localhost:3000`, `CORS_ORIGIN=http://localhost:5173` and `DATABASE_URL=file:../../local.db`. Set `VITE_SERVER_URL=http://localhost:3000` in `apps/web/.env`. Use the same hostname throughout so browser cookies stay on the same site.
3. Run `pnpm run db:migrate` from the root. Both the DB package and the server resolve the example path to the same SQLite file. The initial migration includes the starter auth tables and preserves those created earlier with the starter schema.
4. If the simulator is already running, keep it running. Otherwise run `python server.py` from the sibling `fdc-simulator` directory. Use `--manual` if you want to control every litre. Do not run the simulator's demo alongside the POS.
5. Run `pnpm run dev` for both apps or `pnpm run dev:server` for the station service alone. The API binds to IPv4 loopback on port 3000. The server reconnects automatically if the simulator starts later.

## Grant manager access

Use the web login screen to register an account or sign in. While signed in, open [the session endpoint](http://localhost:3000/api/auth/get-session) and copy only `user.id`. Keep the session token private. Add that ID to `FDC_MANAGER_IDS` in `apps/server/.env` and restart the server. Separate multiple IDs with commas. The default empty list denies station API access to every account. Recording runs independently of this list.

Open [the forecourt snapshot](http://localhost:3000/api/forecourt) with the same browser session. Expect `connection` to become `online` and `storageReady` to be true. A 401 means the session is missing or expired. A 403 means the ID is missing from the allowlist or the web origin failed a command check.

| Server setting | Default | Purpose |
| --- | --- | --- |
| `FDC_STATION_ID` | `simulator` | Stable history and authorisation namespace |
| `FDC_HTTP_PORT` | 3000 | Local API port. If busy, choose a free port and update `BETTER_AUTH_URL` and `VITE_SERVER_URL` to match. |
| `FDC_SENDER`, `FDC_WORKSTATION` | `StationPOS`, `POS01` | Controller identity. Reusing it disconnects the previous client. |
| `FDC_PORT`, `FDC_UDP_PORT` | 3487, 3486 | Simulator ports on 127.0.0.1 |
| `FDC_INTERVAL_MS` | 10000 | Heartbeat interval in milliseconds. Match the simulator interval. |
| `FDC_TIME_ZONE` | Local machine | IANA time zone for reporting days, for example `Africa/Dar_es_Salaam` |

## Exercise a sale

From the simulator directory run `python control.py lift 1 2`. This lifts the diesel nozzle on pump 1. Only a calling pump with an available raised nozzle gets authorisation. In automatic mode the supplied site delivers 10 L for EUR 17.99 and returns to idle. In manual mode, wait for `FDC_STARTED` in `python control.py status`, then run `python control.py flow 1 4.000` and `python control.py down 1`. Expect 4 L for EUR 7.20. The controller determines the price, amount and currency.

Only external tests use the simulator control port. The station locks a matching sale, saves it in SQLite, then requests clearance and checks the controller again. The station associates sales with stored authorisations, since the simulator reuses sequence numbers. A foreign sale or a conflicting lock holds that pump until the owner resolves it. A storage outage suspends new actions and keeps outstanding sales on the controller. Fix storage and leave the simulator running to allow recovery. Restarting the simulator destroys any data that exists only in its memory.

## Manager endpoints

All paths below start with `/api`. Send the session cookie. POST requests must include the configured web origin and a JSON body containing the current `operationId` from `pumps[].active`. The simulator targets a pump, so its state can change between verification and execution. Refresh the snapshot if a result is unconfirmed. Avoid replaying controls.

| Method | Path | Contents |
| --- | --- | --- |
| GET | `/forecourt`, `/settings` | Current snapshot and non-secret settings |
| GET | `/events` | SSE with an initial snapshot and versioned updates |
| GET | `/transactions` | Sales with optional `day`, `pumpId`, `productId`, `limit` and `offset` |
| GET | `/reports/daily?day=2026-12-16` | Totals by pump, product and currency for a station day |
| GET | `/activity` | Commands and incidents with `limit` and `offset` |
| POST | `/pumps/{id}/suspend`, `/pumps/{id}/resume`, `/pumps/{id}/terminate` | Control one active operation |

Schemas live in `packages/contracts/src/index.ts`. Volume is in millilitres, unit price in thousandths and amount in hundredths of the currency. Times are Unix milliseconds. A sale recovered without its original completion time carries `estimated: true`. Zero-volume records appear in history and are excluded from daily totals. Clearance describes controller acknowledgement only. No payment data is collected.

Read the SSE stream using credentials. Every event carries a snapshot. Replace browser state when the runtime ID changes, on reconnect, or after a revision gap. Refresh transaction history on sale events and after reconnect. A slow connection or expired session closes the stream.

## Verification

Run `pnpm test`, `pnpm run check-types` and `pnpm run build`. Simulator tests launch private instances on temporary ports with in-memory databases. They skip when the sibling simulator is missing. Set `FDC_SIMULATOR_DIR` to its absolute directory if it lives elsewhere and `PYTHON` to the Python executable when it is outside the search path. The Windows test runner can also locate an installed interpreter through `uv python find --offline`.
