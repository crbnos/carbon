# OEE Providers (machine monitoring)

An OEE provider reports when each machine runs. Carbon records that run time as
Machine `productionEvent` rows on the operation loaded on the work center, or
queues it for review. Sense is the only provider.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# The attribution engine, the Sense adapter and its webhook
cd packages/ee && pnpm exec vitest list src/oee src/sense
# Database tests: run on every pull request
cd e2e && pnpm exec vitest list database/integrations/oee-sync-device database/production/machine-time
# The review queue's filters and suggestions
cd apps/erp && pnpm exec vitest list app/modules/production/ui/MachineTime
```

- The Sense webhook route: the Sense block of
  `e2e/database/integrations/webhooks.test.ts`.
- Load and unload, and the load retention:
  `e2e/database/sql/work-center-loaded-operation.test.sql`. It is run by hand
  with psql; its header has the command.

Write a title as the rule ("queues the time a machine runs on after a Pause"),
never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- Assign refuses a running row, a Done or Canceled operation and a locked job,
  checked under row locks in its transaction (`assignUnattributedMachineTime`).
- Dismiss deletes only a stopped row (`dismissUnattributedMachineTime`).
- Unmapping or remapping a device first ends the sensor's open time on the old
  work center, then posts it (`deleteWorkCenterDevice`, `upsertWorkCenterDevice`).
- Uninstalling Sense ends the sensor time of every Sense device and keeps the
  mappings, so a reconnect resumes from each cursor (`senseOnUninstall`).
- A repeated End never moves an end time or ends a newer event
  (`endMachineProductionEvent`, `endProductionEvent`).
- A provider outage stops the whole run. Any other device error goes on that
  device's `lastSyncError`, and its cursor does not move (`oee-sync`).
- A change still pending after a plan schedules one delayed recheck of that
  device (`recheckAt`).
- Two concurrent posts of one event: the second is refused with 409
  (`PRODUCTION_EVENT_POSTED_CONCURRENTLY_ERROR`).

## Where to start reading

- Who gets each moment of a run: `planMachineTime`.
- One device's sync, read then plan under the device lock: `syncOeeDevice`.
- An operator press: `recordManualMachinePress`, `startMachineProductionEvent`,
  `endMachineProductionEvent`.
- Can an operation take machine time: `machineTimeRefusal`.
- What to do to the company's Sense webhook: `reconcileSenseWebhook`, run by
  `ensureSenseWebhook`.
- A new provider: the `OeeProvider` contract and `OEE_PROVIDERS`.

## Domain terms

- **Attribution rules** — the sensor decides whether the machine ran; the owner
  of each moment decides who gets it. A moment while maintenance blocks the
  work center goes to the queue. A moment after an operator press in the same
  run goes to the queue. Else it goes to the operation loaded then, if
  `machineTimeRefusal` allows it. Else the queue. The queue is
  `unattributedMachineTime`, a review list with no status; assigning a row turns
  it into a Machine event. The order in which reports and presses arrive does
  not change the owner.
- **Loaded operation** — the open `workCenterLoad` row. Any event inserted with
  no `endTime` loads its operation; Done, Canceled, delete or a move unloads it;
  a Pause does not. `jobOperationId` has no foreign key: a second
  `jobOperation`↔`workCenter` relationship makes PostgREST refuse existing
  embeds (PGRST201).
- **Press** — an operator's Machine Start or Pause. A machine has one machine
  time, shared by operators, so a press ends every open Machine event on the
  work center.
- **Blocked** — a Down dispatch blocks from its creation until Completed or
  Cancelled. This is broader than the view `workCentersWithBlockingStatus`,
  which counts In Progress only.
- **`minimumStateSeconds`** — the debounce. A shorter state is dropped, and
  closed queue rows shorter than it are deleted on each sync.
- **One device per work center** — across every OEE provider
  (`workCenterDevice_workCenter_key`), though several OEE integrations may be
  active at once.
- **Sense status** — `Active` is Running, `Idle` is Idle, `Alert` is Down,
  `Offline` is Offline. Any other status is an error, never a guess.
- **Sense paging** — Sense ignores `offset` and answers 400 for `offset=0`, so
  `listStateChanges` pages by time and drops repeated event ids.
- **The Sense webhook** — a Sense company has at most one, and it may belong to
  another system; only a settings save takes over one that points elsewhere.
  Sense disables a failing webhook (`disabled_reason`). PATCH never re-enables
  it; `POST …/enable` does. Only create and rotate return the secret, and a
  rotate stops the old one at once. A delivery is a nudge to sync one station,
  never the data. The route answers 410 while Sense is not installed, so Sense
  disables it until the next install.

## Never

- Write `workCenterDevice`, `machineStateChange`, `unattributedMachineTime` or
  `workCenterLoad` through the API. They are SELECT-only; writes go through
  Kysely under the device lock, or through the two load interceptors.
- Infer a job from the schedule. Only a load attributes time.
- Trim or replan a closed Machine event: it may be posted. A stored change at
  or before `appliedThrough` is logged, not replanned.
- Register the Sense webhook on an origin Sense cannot reach (`webhookOrigin`).
  The sweep alone syncs those installs.

## How it connects

- **production** — a Machine event posts when it ends through
  `post-production-event`. Operation finish and `complete_job_to_inventory`
  post what a failed post left.
- **MES** — the press routes `event.tsx` and `start.$operationId.tsx`; a Down
  dispatch (`dispatch.new.tsx`) ends every event on the work center; the
  display hides a stale device state (`getDisplayDeviceState`).
- **@carbon/jobs** — `oee-sweep` every 10 minutes, `oee-sync` per integration,
  `oee-device-sync` per station, one company at a time.
- **settings** — the Devices tab (`OeeDevices.ee.tsx`).
- **backups** — `ID_REF_COLUMNS` remaps `workCenterLoad.jobOperationId`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
pnpm exec turbo run typecheck --filter=@carbon/jobs
```

## Design records

- Spec: `.ai/specs/2026-10-12-oee-provider-integration.md`
- Production: `apps/erp/app/modules/production/AGENTS.md`
- Locks and the press order: `packages/database/AGENTS.md`
- Gates: `packages/ee/AGENTS.md`

## Code outside this folder

Nothing loads this guide for these files.

- `packages/ee/src/sense/**`
- `packages/jobs/src/inngest/functions/integrations/oee-*.ts`
- `apps/erp/app/routes/api+/webhook.sense.$companyId.ts`
- `packages/database/src/machine-time.ts`
- `packages/lib/src/production/event-writes.ts`
