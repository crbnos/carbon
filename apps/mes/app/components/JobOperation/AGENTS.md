# MES Job Operation

The operator's screens for one job operation (operation, assembly and inspection views), its timers, unit selection, barcode scans, batch mode, required scans, and the line feed board.

## The rules are the test titles

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/mes
# Unit tests beside the MES code
cd apps/mes && pnpm exec vitest list
# The timer and the floor rule, shared with the ERP's API
cd packages/lib && pnpm exec vitest list src/production
# The scan reader
cd packages/react && pnpm exec vitest list src/__tests__/useKeyboardWedge.test.ts
```

- The ERP side of a unit hold and of a receipt: `tests/integration/production/job-receipt-unit-hold.test.ts`, `tests/integration/production/job-wip-disposition.test.ts`.
- There are no browser tests for the MES.

## Rules no test proves yet

- Under an ability Block every production write refuses, and pausing a running timer still works (`abilityBlockRefusal`, called by each write route).
- A batch timer's End posts no cost; the batch completion posts it (`postEndedProductionEvents`).
- A planned merge takes the lots from the batch's membership, never from the form (`getPlannedMergeLots`).
- A line feed move re-reads the station's need and the source bin, and moves no more than the bin holds (`transferToStation`).
- A traveler scan issues only an Available unit at the job's location, out of quarantine (`resolveTravelerMaterial`).
- Who may close or cancel a material request: `apps/mes/app/components/JobOperation/docs/material-requests.md`.

## Where to start reading

- The operation screen's shell, header, context row, dock and the Instructions tab are `@carbon/shop-floor/ui` parts (`packages/shop-floor/AGENTS.md`), shared with the ERP's shop floor preview. `JobOperation.tsx` passes them the job's data and its handlers; change the look there, not here.
- The assembly screen (`apps/mes/app/components/AssemblyView.tsx`) is drawn by the `@carbon/shop-floor/ui` assembly parts too. The view keeps its data, unit axis, shortcuts, fetchers, dialogs, the 3D viewer and the timer and record forms, and passes them in; change the look in `packages/shop-floor/src/ui/assembly/`.
- The inspection screens (`apps/mes/app/components/Inspection/InspectionView.tsx` and `ManualInspectionView.tsx`) are drawn by the `@carbon/shop-floor/ui` inspection parts: the lot header, its actions, meta bar, body, measurement matrix and lot state. Each view keeps its data, fetchers, timers, dialogs, the app bar and the drawing (`InspectionDrawing`), and wraps itself in `MesInspectionScreen`, which posts the matrix's saves to the lot routes. Change the look in `packages/shop-floor/src/ui/inspection/`.
- Which view an operation opens: `resolveOperationView`. The view's data: `apps/mes/app/routes/x+/operation.$operationId.tsx`. Writes are separate routes under `x+/`.
- Timer Start and End, for the MES and the ERP's API alike: `startOperationTimer`, `endOperationTimer` (`apps/erp/app/modules/production/production.server.ts`). Start gates: `apps/mes/app/components/JobOperation/docs/start-gates.md`.
- What delivering a material request does: `materialRequestDelivery`; see `apps/mes/app/components/JobOperation/docs/material-requests.md`.
- Which unit a write names: `resolveWorkUnit` (`packages/lib/src/production/work-unit-resolve.ts`) on the server, `useWorkUnit` (`hooks/useWorkUnit.ts`) on the screen.
- One serial unit's records from every operation: `getUnitStepRecords` (`operations.service.ts`), shown by `UnitStepRecordsModal`.
- Scans: `useKeyboardWedge` (`packages/react/src/hooks/useKeyboardWedge.ts`), then `scanTraveler` (`apps/mes/app/services/traveler.server.ts`), `issueScannedItem` (`apps/mes/app/services/issue.server.ts`), `kanbanCompleteTarget` (`apps/mes/app/utils/kanban.ts`).
- Unit holds: `readUnitHolds` (`packages/lib/src/production/unit-hold-read.ts`).
- The line feed: `getLineFeed` (`apps/mes/app/services/inventory.service.ts`), `buildStationBoard`, `buildLaneBoard` (`apps/mes/app/services/line-feed.ts`).

## Domain terms

- Floor gate — an operation is on the floor while its batch is Active or Completing, or, with no batch, while its job is in `activeJobStatuses`. The loaders and every Start check it (`floorCheck`) before a timer opens; End is never gated. Outside Processing is never on the floor.
- Held unit — the unit on the operator's screen. On a later operation of a serial part every write names a unit the operator picked or scanned; a unit in the URL alone is not held.
- Resolver modes — `require` (a write), `advance` (a kanban scan), `optional` (a timer), `member` (a write about a finished unit: quality issue, unconsume, part scrap), `claim` (a traveler claim).
- Quality hold — with `holdUnitsWithOpenIssues` on, a serial unit an open issue links is "on hold", never "held". A write that names it is refused; "the next unit" skips it. After the issue closes, `unitQualityHold` keeps only units on Scrap and Return to Supplier rows blocked.
- Batch mode — there is no batch page: the operation view is the batch's, with `?scope=` between the batch and one member job. Members share one timer. A member left at 0 quantity and 0 scrap is not in this run. The operator never types a lot number; it is planned when the batch is made.
- Planned merge — a batch with `mergeOutput` gives every member's lot the batch's `outputLotNumber`, then merges them.
- Traveler — a unit label's QR holds `/x/traveler/<id>`. Scans compare the path only, because a label keeps the origin it was printed from.
- Required scans — `requireTrackedMaterialsIssued`: a unit is not completed while its serial or batch materials are short.
- Ability gate — the process's `abilityPolicy`. Warn shows a banner; Block disables production work.
- Line feed need — a station's colour: short (no stock at this location), bring, waiting (made upstream), ready, idle. Stock at another location is never counted.

## Never

- Write a serial unit from an MES route or service without `resolveWorkUnit`, unless the function is in `UNIT_WRITE_ALLOW_LIST` with its reason. The `mes-unit-write-resolves-unit` check fails it.
- Gate a timer End on the floor rule. Closing a timer is never blocked.
- Render `Controls` twice. It owns the start/stop form; the layout moves it with CSS.
- Use `lg:` or `md:` in a class passed to a shared operator screen part: use `op-lg:` and `op-md:`, so the ERP preview's frame lays it out the same.
- Change the step upload path without `parseJobFilePath`, which gates the customer portal's file route.
- Redirect from `batch.$batchId.complete.tsx`. Its own writes revalidate the page mid-action and React Router drops the redirect; it returns `completed`, and `JobOperation` navigates when the fetcher settles.

## How it connects

- production (ERP) — the API runs the same timer (`@carbon/lib/production/timer`). Completion, scrap and rework post through the ERP's postings.
- quality — the inspection view decides Job Operation lots; see `apps/erp/app/modules/quality/docs/inspection-system.md`. Issues hold units; see `apps/erp/app/modules/quality/docs/issue-module.md`.
- inventory — material issue, picking lists, stock transfers for the line feed.
- traceability — `getTravelerTarget`; see `apps/erp/app/modules/inventory/docs/traceability-model.md`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=mes
```

## Design records

- Unit quality hold: `.ai/specs/implemented/2026-11-23-unit-quality-hold.md`
- Scrap: `.ai/specs/implemented/2026-08-06-scrap-unscrap-flow.md`
- Picked material return: `.ai/specs/implemented/2026-08-04-picked-material-return-timing.md`
- Line feed lanes: `.ai/specs/implemented/2026-11-16-line-feed-lanes.md`
- Production module: `apps/erp/app/modules/production/AGENTS.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/mes-job-operation-ui.md`, which loads for them and points here.
