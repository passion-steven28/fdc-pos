# FDC POS for a manager-operated station

16 December 2026 · Design for review · Simulator integration and backend architecture

## Purpose and scope

An attendant lifts a nozzle, dispenses fuel and replaces the nozzle. The manager can watch the pumps and inspect the resulting sale from the office. The station server records sales even when the manager closes the browser. A routine sale requires no login at the dispenser, shift setup or action from the manager.

**Decisions from the discussion.** Use the existing TypeScript monorepo, one local station server, the supplied Python simulator, automatic authorisation on demand and automatic recording. Organise the backend by feature. Expose Express REST endpoints and Server-Sent Events (SSE) with shared Zod contracts. Keep the FDC client in a separate package. Leave shifts and payment handling out of this version.

**Proposed first version.** Support one station and one controller. Provide live pump and fuelling status, tank readings, products and prices, sale history, daily totals by pump and product, alarms, connection status and a log of manager actions. Allow the manager to pause, resume or terminate an individual simulated fuelling operation. The API and its observable behaviour define the scope here. The manager screen layout is a separate design decision.

Out of scope are taking or classifying payments, receipts, reconciliation, attendant accounts, shift assignment, price editing, multiple sites, cloud sync and live equipment. A sale records dispensed fuel. Clearing a transaction frees a controller slot and makes no assertion about payment. Reports label amounts as fuel sales. Never infer cash collected.

## Approaches

| Choice | Benefit | Cost |
| --- | --- | --- |
| **Single station server, selected** | One process owns the FDC session, database writes and API. Works locally without internet. | A server restart interrupts the session, so recovery is part of normal startup. |
| Separate FDC service | The controller session could survive an API restart. | Adds another process and a protocol for coordinating commands, state and writes. |

The developer selected REST and SSE over typed RPC. REST fits the existing Express app. Commands use HTTP and the browser receives updates on one stream. An RPC client could infer calls directly but would introduce another framework. Shared contracts keep the REST payloads explicit.

## Code ownership

```text
apps/server/src/
  index.ts              Start and stop the HTTP server and station runtime
  app.ts                Compose middleware, authentication, routes and errors
  services.ts           Construct dependencies including existing db and auth exports
  env.server.ts         Read validated app configuration
  middleware/           Manager access, request validation, error handling
  modules/
    forecourt/          Station snapshot and connection status
    pumps/              Pump state and manager commands
    tanks/              Tank readings and freshness
    products/           Products and prices by fuel mode
    transactions/       Record and query fuel sales
    reports/            Aggregate committed sales
    alarms/             Device alarm lists and incident history
    settings/           Read-only station configuration without secrets
  station/
    runtime.ts          Own one session and coordinate events with services
    state.ts            Current station snapshot and revision
    auto-authorise.ts   Respond to simulator nozzle calls
    sale-capture.ts     Coordinate locking, saving and clearing
    recovery.ts         Reconcile active and outstanding sales
  realtime/             Typed updates and authenticated SSE subscribers
  lib/                  Common errors and logging
packages/
  fdc/                  IFSF transport, protocol, session, commands and events
  contracts/            Public Zod schemas and inferred request, response and event types
  db/                   SQLite connection, Drizzle schema, relations and migrations
  auth/                 Existing Better Auth configuration
  ui/                   Existing shared web components
  config/               Existing TypeScript configuration
```

For example, `transactions.routes.ts` validates requests and serialises responses, `transactions.service.ts` applies sale rules and `transactions.repository.ts` owns queries. Keep tests alongside the feature and export its public functions through `index.ts`. Create only the files a feature needs. Both HTTP handlers and the station runtime call services with plain typed values. Pass dependencies into these services so tests can substitute a simulated clock, controller or database.

Only the station runtime owns the controller connection. Services use narrow operations supplied by the runtime. The protocol package knows about devices and messages. It has no dependencies on Express, the database, user sessions or the web app. The browser imports `@fdc-pos/contracts` and never sees raw XML, release tokens or database rows.

### Dependencies

- Retain Bun, Express, Zod, Drizzle with `@libsql/client`, Better Auth, Varlock, evlog and cors. Use pnpm and the existing workspace conventions.
- Add [fast-xml-parser](https://github.com/NaturalIntelligence/fast-xml-parser) for incoming messages and [fast-xml-builder](https://github.com/NaturalIntelligence/fast-xml-builder) for outbound XML, both inside `@fdc-pos/fdc`. Preserve IDs and decimal strings, attributes, repeated elements and optional fields. Reject DTDs and malformed payloads.
- Use Bun's built-in [TCP](https://bun.com/docs/runtime/networking/tcp) and [UDP](https://bun.com/docs/runtime/networking/udp) APIs, binary buffers, in-process events and `bun:test`. Use the existing logger for diagnostics and SQLite for the durable activity log.

## Controller session

The development target is the sibling `fdc-simulator` project. Its `README.md`, `server.py`, `protocol.py`, `model.py`, `site.xml` and `test_fdc.py` define the test behaviour. The simulator is an approximation of IFSF Part 3-27. Hardware support requires separate verification. The operating defaults below are design proposals for a local simulator with this server as its only POS client.

1. Start the runtime once per server process, independently of browser sessions. Configure a stable sender and workstation, distinct logical node address, station time zone and simulator ports through the server environment. Use loopback TCP 3487 and UDP 3486 by default. The simulator control port 3488 belongs to external tests only. Limit automatic operation to the local simulator.
2. Under `packages/fdc/src`, `transport/` owns sockets and buffering. Assemble complete frames across reads and handle multiple frames per read and partial writes. Check a big-endian four-byte XML byte count and two-byte algorithm ID. Accept 1 byte to 1 MiB of UTF-8 XML. Target the supplied default algorithm 0. Reject other algorithms explicitly.
3. `session/` logs on with version 1.0 and maintains TCP `POSReady` and UDP heartbeats every 10 seconds by default. Monitor `FDCReady` and reconnect after three missed intervals or a broken socket. Cancel prior timers and pending requests, mark readings stale, and reconnect with bounded backoff. Log off on orderly shutdown.
4. `protocol/`, `commands/` and `events/` translate between XML and typed operations exposed by `client.ts`. Match replies by request ID and session. Process unsolicited events while commands are pending. Check overall and device errors. A successful reply may precede a failed operation. Require a matching state or sale notification, or confirm with a fresh read before reporting success.
5. On every connection read country, product, mode, dispenser and tank configuration, pump and tank states, live fuelling and outstanding sales. Resolve device IDs separately from printed pump and tank numbers. Process updates during discovery without allowing an older snapshot to overwrite a newer event. Resume automation only after reconciling each pump. On a message gap refresh affected state.

## From nozzle lift to recorded sale

**A call starts a sale.** The simulator can lift a nozzle by itself after authorisation. Authorising every idle pump would create endless sales. Instead, wait for `FDC_CALLING` with a raised nozzle. In tests, `control.py lift 1 2` simulates an attendant selecting diesel at pump 1. The server never synthesises this action.

Serialise decisions for each fuelling point while keeping different pumps independent. When the controller is synchronised, the nozzle is available and storage is writable, persist a new authorisation intent with a unique `ReleaseToken`. Recheck the same call and raised nozzle immediately before sending `AuthoriseFuelPoint`. Send it once for this call. Repeated state messages share the same attempt. After an uncertain result, read pump state, current fuelling and outstanding transactions before deciding what happened. Never blindly resend an authorisation.

Use the current fuel mode and omit both money and volume presets. This preserves the default simulator's 10 L customer target and lets the controller enforce its limits. Sending the dispenser maximum as a preset would override the customer's target. In manual mode, externally supplied flow and nozzle return determine the sale within the controller limits.

**During dispensing**, use controller status events to update the active nozzle, volume, unit price and amount. Keep these in memory. Refresh tank data on connection, after a sale and periodically while connected. Mark unavailable measurements stale and preserve the last known value and time. Apply product and mode changes to future sales. Replace the active alarm list for a device on each `DeviceAlarm`, including an empty list. Mark alarm history from a previous session as last known until refreshed.

**At completion**, use the same capture procedure for `FuelSaleTrx` notifications and recovered transactions.

1. Read full details by fuelling point and transaction sequence. Match the authorisation token and pump to the durable intent. For a payable transaction request `LockFuelSaleTrx` and confirm ownership. Respect another application's lock. Verify the details again under our lock.
2. Within one SQLite transaction, save the final controller values once and mark the sale pending clearance. Enforce uniqueness on the station and our release token. Replaying the same details reuses the committed row. Conflicting details, foreign transactions or missing tokens require a visible incident. Leave these transactions on the controller for investigation.
3. After commit publish the recorded sale and request `ClearFuelSaleTrx` for the verified lock. Confirm absence with a controller query and update the clearance status. A failed save leaves the controller copy intact. A failed clear leaves a recorded sale pending retry. Neither case requires manager login.

The simulator starts its sequence at 1 and wraps after 9,999. The sequence locates an outstanding transaction. The persisted release token identifies a sale across sessions. The simulator can emit `Cleared` then `Payable` on lost lock ownership. Treat unsolicited clearance as a reason to check outstanding transactions.

### Recovery and limits

On reconnect and on a periodic retry, compare local intents and pending clearances with `GetAvailableFuelSaleTrxs`, `GetFuelSalesTrxDetails` and current fuelling. An empty list can be reported as `ERRCD_NOTRANS`. Resume watching a matching active sale. Reacquire a released lock before clearing a matching committed sale. An absent committed sale needs no further controller action. Flag an unresolved intent with no matching controller evidence and never fabricate a sale. Never clear a new transaction using a stale sequence number.

The default simulator holds three outstanding sales per pump. The following proposed rules keep recovery automatic when the evidence is clear. Include the reason for any hold in the station snapshot.

| Condition | Response and release |
| --- | --- |
| A command failed or its outcome is unknown | Hold that pump while checking current state. If no sale or active operation exists after a successful refresh, record the abandoned attempt and require a return to idle before accepting a fresh lift. |
| Foreign, conflicting or unidentified sale, or clearance still pending | Hold new authorisations on that pump. Continue recovery and operate other pumps. Release the hold when a fresh query confirms the outstanding item was resolved or removed and the pump is ready. Foreign data remains for the owning client or simulator operator to resolve. |
| Simulator reset, old intent with no matching data | Once a complete refresh confirms an idle pump with no matching transaction, record an unresolved incident, retire the intent and allow the next fresh lift. Keep the incident in history. |
| SQLite write failure | Suspend new authorisations and simulator control commands. Preserve outstanding sales. Resume after writes succeed and the affected pumps have been reconciled. |

Keep the HTTP service available for status and readable history during controller outages. Restarting the simulator destroys its in-memory data. Recovery can only use what survives in SQLite or the controller.

## Storage and reporting

Use Drizzle migrations in `packages/db`. Extend the existing auth database with three kinds of operational records.

| Record | Required information |
| --- | --- |
| Authorisation intent | Station, unique token, pump, nozzle, product, mode, requested time and outcome |
| Fuel sale | Local ID, intent, controller and device IDs, sequence, pump and nozzle numbers, product and mode snapshot, currency, volume, unit price, amount, observed time, time source and clearance status |
| Station activity | Time, manager or system actor, action, target, outcome and redacted details for commands, alarms, exceptions, connection and recovery events |

Store litres as integer millilitres, price per litre in thousandths and sale amounts in hundredths as encoded by the simulator. Convert decimal strings exactly. Keep the final amount supplied by the controller. Discover the currency from the site, which currently reports EUR. Preserve historical prices and group totals separately by currency.

Use the first completion notification's controller timestamp when available. For recovered sales without a completion timestamp, record the first observation time and label it as estimated. Store UTC instants. Use the station time zone for local calendar days, defaulting to the simulator host zone. Count each committed sale once, even while awaiting clearance. Keep zero-volume events for traceability and exclude them from completed fuel sale counts.

## Manager API

Keep the existing Better Auth endpoints. Require a valid manager session for every station route, including the event stream. For the simulator, use a server-configured allowlist of Better Auth user IDs. The developer can create a local test account with the existing auth flow and grant that ID access. Ordinary registration grants no station privileges. Require the configured web origin for browser commands. Do not log credentials, XML bodies or release tokens.

| Route under `/api` | Behaviour |
| --- | --- |
| `GET /forecourt` | Current connection, pumps, tanks, products, prices, alarms, data freshness and revision |
| `GET /events` | SSE snapshot on connection, then pump, tank, product, sale, alarm and connection updates |
| `GET /transactions` | Paginated history filtered by date, pump or product |
| `GET /reports/daily` | Station-day count, litres and amounts grouped by pump, product and currency |
| `GET /activity` | Paginated incident, command and recovery history |
| `GET /settings` | Non-secret site and connection information |
| `POST /pumps/{id}/suspend`, `/resume`, `/terminate` | Apply the requested action to a specific active simulator operation and record its outcome |

A command includes the public operation ID linked to the durable intent. Reject stale targets, invalid transitions and offline commands. Persist the manager and requested action before dispatch. If that write fails, return 503 and send nothing. Verify live pump state and the linked token immediately before dispatch. Record the outcome or retain an unconfirmed attempt for recovery if the result cannot be saved. Termination uses the ordinary sale capture path. Automatic authorisation is internal.

**Simulator limitation.** The protocol addresses a pump and cannot atomically require a particular call or operation at execution time. A nozzle can change after the last check. Serialise commands per pump, discard obsolete queued actions, verify the resulting state and report mismatches as incidents. Never replay an uncertain control command. For deterministic tests, wait for each result before changing the nozzle. This design makes no guarantee against changes during transmission and does not implement a physical emergency stop.

Expose typed errors with a stable code, human-readable message and request ID. Use 400 for invalid input, 401 or 403 for access failures, 409 for stale state and 503 for an unavailable controller. Distinguish an unconfirmed command from a rejection.

Send versioned SSE payloads with a runtime ID and revision. On reconnect or a revision gap replace live state with a fresh snapshot and refresh history. A slow or expired browser session may lose its stream. It must never block controller reads or writes. A browser can always recover committed sales via REST.

## Evidence for acceptance

Use an isolated simulator instance with synthetic data and a temporary SQLite database. Keep the developer's running simulator untouched.

- Start with the supplied site. Both pumps and products appear. Idle pumps stay idle. Simultaneous nozzle lifts produce independent operations with the browser closed.
- In automatic mode a single lift at pump 1 nozzle 2 with the default site dispenses 10.000 L for EUR 17.99 and returns to idle. Ensure a withdrawn call or a stale manager action observed before dispatch sends no command.
- In manual mode, lift pump 1 nozzle 2, dispense 4.000 L and return the nozzle. Expect one diesel sale for EUR 7.20 at 1.799 per litre, 10,496 L remaining in tank 2, and no outstanding transaction after confirmed clearance.
- Repeat notifications and disconnect during capture. Restart the POS before saving and after saving but before clearing. Each recoverable sale appears once. Reused sequences with different tokens remain distinct.
- Test fragmented and combined frames, a failed device event after a successful reply, missed heartbeats, foreign locks, unavailable storage, unreadable tanks and simulator data loss. Show failures without inventing readings or clearing unverified sales.
- Verify session restrictions on REST and SSE, manager controls and audit records, browser reconnection, daily totals across midnight and that clearing creates no payment record.

## Decisions left to the builder

Choose internal function signatures, migration names, pagination mechanics, retry backoff, polling intervals, test fixtures and exact package versions compatible with the workspace. Keep controller integration tests separate from routine unit tests. Validate the existing browser cookie settings against local development origins. The visual design and real controller compatibility remain separate work.
