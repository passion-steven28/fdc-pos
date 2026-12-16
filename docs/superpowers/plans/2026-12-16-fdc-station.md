# FDC station implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Capture fuel dispensed by the local simulator automatically and serve managers live and historical information.

**Architecture:** One Bun process owns a controller session and SQLite. Feature services share the application runtime with authenticated Express routes, with Zod defining browser payloads.

**Tech Stack:** Bun, pnpm, TypeScript, Express, Drizzle, Better Auth, Zod, Varlock, evlog, fast-xml-parser, fast-xml-builder.

**Spec:** [Manager-operated FDC station](../specs/2026-12-16-fdc-pos-design.md)

## Global Constraints

- Loopback simulation only, TCP 3487 and UDP 3486 by default. Simulator control port 3488 belongs to external tests only.
- Use protocol 1.0, algorithm 0, 10 second heartbeats, three missed intervals, 1 MiB maximum.
- Preserve release tokens internally. Commit before clearing. Never infer payment. No shifts, customer accounts or real hardware.
- Keep the manager browser independent of the FDC client. Verify isolated test instances with temporary databases.

## Review Focus

- Truncated headers, partial writes and several frames per read preserve boundaries.
- A stale connection cannot satisfy a request in a new session.
- Reused sequence numbers and repeated notifications never merge distinct sales.
- A stale manager command must never apply to the next known operation.
- Reconnecting browsers receive current state and an expired session loses access.

---

### Task 1: IFSF wire and connected client

**Files:** Create `packages/fdc/src/{client,protocol,transport,index}.ts`, `packages/fdc/tests/client.test.ts`. Coordinator provides manifest, tsconfig and dependencies. Keep this task independent of the station.

**Interfaces:** Export `FdcClient` constructed with `{port:number,udpPort:number,sender:string,workstation:string,intervalMs:number,onMessage:(message:XmlNode)=>void,onDisconnect:(error:Error)=>void}`. Export `type XmlNode = Record<string, unknown>`. Methods `connect(): Promise<void>` resolves after LogOn, `request(type:string, data?:XmlNode):Promise<XmlNode>` merges data into POSdata and returns unwrapped ServiceResponse including FDCdata, `close():Promise<void>`. onMessage receives unwrapped FDCMessage. Attribute names use `@_`. Preserve child strings including numeric values. Accept singular and repeated children. The coordinator implements typed device commands, device errors and reconnect policy separately.

- [x] Write framing and local TCP stub tests. Assert `expect(frames.length).toBe(2)` after a split first header and coalesced second frame. Reject invalid sizes, DTD, algorithm and malformed XML. Test disconnect rejects pending work, event before reply, missing heartbeats and stale request IDs.
- [x] Run `bun test packages/fdc/tests` and confirm the client import initially fails.
- [x] Implement the interfaces using Bun.connect and Bun.udpSocket on 127.0.0.1 with the simulator's header, configured ports, stable identity, unique request IDs, overall error checks, event handling, request timeout, partial write queue, TCP/UDP readiness, and clean teardown. Use ../fdc-simulator/demo.py and server.py as wire references. Use separate client instances per connection. Do not auto-replay commands.
- [x] Run the focused suite and package type check. Require passing assertions.
- [x] Commit only client source and tests as `feat: implement IFSF simulator session`.

### Task 2: Station services, persistence and shared contracts

**Files:** Create `packages/contracts/src/index.ts`, `packages/fdc/src/devices.ts`, `packages/db/src/schema/station.ts`, migrations, `apps/server/src/modules/{transactions,reports}/`, `apps/server/src/station/{runtime,state,auto-authorise,sale-capture,recovery}.ts`, and focused tests. Update workspace manifests and schema exports.

**Interfaces:** Consume Task 1. Expose a station snapshot, subscription, commands, and repository reads through the `ManagerApi` interface in `apps/server/src/station/api.ts`. Public contracts include snapshot, event, pagination, history, report and control schemas. Use operation IDs distinct from release tokens.

- [x] Test storage with a temporary database. Assert `expect(sales.length).toBe(2)` for two release tokens on sequence 1 despite a duplicate capture. Assert exact amount and daily totals across midnight.
- [x] Run `bun test apps/server/tests` to confirm missing modules fail.
- [x] Add durable intents, immutable sales, clearance state and redacted activity. Generate migrations. Implement discovery, fresh state, integer conversion, per-pump coordination, authorisation on calling only, lock/read/save/clear, retry on reconnect and incident holds per spec. Never send presets.
- [x] Run storage tests and type checks. Assert failure to persist prevents issuing a clear or new authorisation.
- [x] Commit the station implementation and workspace dependencies as `feat: capture and recover simulator sales`.

### Task 3: Manager API, event stream and verification

**Files:** Create `apps/server/src/app.ts`, `middleware/`, `realtime/`, `modules/` routes and `apps/server/tests/{api,simulator}.test.ts`. Update `index.ts`, `services.ts`, Varlock settings, scripts and README.

**Interfaces:** Consume `ManagerApi` and Zod schemas. `createApp` returns an Express app without listening. Production composition binds once and shuts down the station with the process.

- [x] Test unauthorised, forbidden and stale actions with `expect(response.status).toBe(409)` for an old operation. Check session expiry and the initial snapshot on each SSE connection.
- [x] Run the focused tests first to confirm missing routes fail.
- [x] Bind the spec routes under /api with a manager allowlist, origin checks, typed errors, a recoverable SSE stream and session rechecks. Wire login and independent background operation.
- [x] Exercise isolated manual and automatic Python simulator instances. Assert 4.000 L diesel gives 720 hundredths, 10,496 L left, clearance and one recorded sale. Assert 10.000 L gives 1799 hundredths. Check reconnect, parallel lifts, outages and authenticated commands.
- [x] Check package builds and types. Document local setup and recovery. Commit as `feat: serve manager station API and live updates`.
