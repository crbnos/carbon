# Production Module

Jobs (work orders) and their methods, operations and materials; operation batches; the schedule and people boards; production planning (MRP actions and planned orders); demand forecasts; procedures and assembly instructions.

## The rules are the test titles

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/production
cd tests && pnpm exec vitest list integration/planning integration/mes
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/production
```

- Browser flows: `tests/e2e/production/`. They run in CI only on demand (a `/e2e` comment), not on every pull request, so a rule proven only there can break unseen.
- What a test can make and do (a job, an operation): `tests/e2e/records/production/`. These are the module's verbs.
- Planned orders, planning's Apply and the MRP run: `tests/integration/planning/`.
- The shop floor's writes on jobs (the MES services): `tests/integration/mes/`. The shared timer: `packages/lib/src/production/timer.test.ts`.
- Job completion, backflush and the loaded operation in SQL: `tests/integration/sql/` (the files named job-completion, backflush and work-center-loaded-operation).
- Outside processing cost and guards: `tests/integration/inventory/post-receipt/`. Production GL postings: `tests/integration/accounting/always-post-production.test.ts`.

## Rules no test proves yet

- One member job with a problem refuses the whole batch release before anything changes (`releaseBatchMemberJobs`).
- A failed picking list never undoes a release: the job stays Ready, its notes get a paragraph and the result a warning (`createReleasePickingList`, `appendJobNoteParagraph`).
- A delete puts the deletable statuses in the DELETE itself (`deleteJobs`, `JOB_DELETABLE_STATUSES`).
- A charge number changes only on Draft and Planned jobs (`setJobChargeNumber`).
- A job that consumes to a project or receives into project stock cannot be linked to a sales order line (`setJobSalesOrderLine`).
- Activating an assembly instruction version repoints only open operations on unlocked jobs (`activateAssemblyInstructionVersion`).
- A step's motion save and its Reset are each one UPDATE, so neither loses `plannedMotion` (`updateAssemblyStepMotion`).

## Where to start reading

- Every path to Ready: `releaseJobs`, which ends in `releaseCheckedJobs` (`production.server.ts`).
- Receipt of finished units: `completeJob`, then SQL `complete_job_to_inventory` (`production.server.ts`).
- Copying an item's method onto a job (Get Method): `getMethod` (`production.service.ts`).
- A batch run from timers to GL: `completeBatch` (`production.service.ts`).
- Planning's Apply and Order: `applyPlanningActions` (`production.server.ts`), `settleNewSupplyPlanningActions` (`production.service.ts`).
- The shop-floor timer, shared with the MES: `startOperationTimer` in `packages/lib/src/production/timer.ts`.
- A job's Production Record: `getProductionRecord`, `reviewProductionRecord`, `confirmProductionRecord` (`production.server.ts`); the reads and the pure builder in `@carbon/database/production-record-reads` and `production-record`. Its PDF is `renderProductionRecordPdf` (`production.pdf.tsx`), a `productionRecord` template document. A job has one Edit document (keyed by the job's id, never locked); the live record and every version print with it.
- Scrap that a scrap approval rule puts an approver in front of: `approveErpScrap` (`production.service.ts`) on the ERP's job quantities, `postScrapWithApproval` (`apps/mes/app/services/scrap-approval.server.ts`) at the tablet; the rules and the record live in `packages/ee/src/approvals/scrap.server.ts`.

## Domain terms

- Job — Draft → Planned → Ready → In Progress → Paused → Completed → Closed, plus Cancelled (`jobStatus`). Ready is shown as "Released". Completed, Closed and Cancelled are locked (`isJobLocked`). Overdue and Due Today are deprecated values of the enum.
- Planned, not Draft, is supply. MRP counts a Planned job. The scheduler places only Ready, In Progress and Paused jobs (`activeJobStatuses`).
- Operation batch — several job operations in one run on a batchable process (`jobOperationBatchStatus`; Active is shown as "Released"). Each member stays its own job's operation, and time is split by `operationQuantity`. It is not a batch (lot) number.
- Floor rule — a batched operation is on the floor when its batch is released, whatever its job's status; an unbatched one follows its job (`floorRule`).
- Need-by and projection — `jobOperation.dueDate` is the date the operation is needed by. `startDate` and `projectedCompletionAt` are where the scheduler placed it. A person pins only the need-by (`setJobOperationDueDate`).
- Completed quantity is cumulative. `complete_job_to_inventory` takes the job's total completed so far, not this completion's part.
- WIP of a job — SQL `job_wip_balance`: the job's own WIP lines plus the receipts of its outside processing purchase order lines.
- Serial number timing — when a produced unit draws its number: `jobCreation`, `jobRelease` or `production` (`serialNumberTimings`). An item's serial sequence overrides the company's setting. A Batch item with none takes the company's `batchNumber` sequence at job creation.
- Strict backflush — with `requireBackflushStorageUnit` on, a stocked material is consumed only from its own Pull From bin.
- Loaded operation — the operation a work center runs now: its open `workCenterLoad` row. Machine time from a device goes to it.
- Pause reason — a `pauseReason` row. `requirePauseReason` applies only while one exists (`pauseReasonRequiredFor`).
- `completeOperation` refuses like the MES while a tracked material is not issued (`getRequiredScanShortfall`, lib `required-scans-read`).
- Production Record — a job's frozen, numbered history (`productionRecord`): Reviewed → Confirmed → Superseded. A Confirmed or Superseded version never changes (`check_production_record_lock`); "the Job changed" compares `factsHash`, which holds only what the job owns, by id.

## Never

- Set a job Ready with `updateJobStatus` alone. A new path to Ready runs `jobReleaseProblems`, then `releaseCheckedJobs`.
- Write an operation's `startDate` or `projectedCompletionAt`. Call `notifyScheduleInputsChanged` after a change the schedule depends on.
- Edit a job without the `isJobLocked` check.
- Sum a job's WIP by `documentId` alone. Read `job_wip_balance`.
- Add a maintenance write here. Maintenance writes are operations of the resources module; this module only reads dispatches.

## How it connects

- sales — `convertSalesOrderLinesToJobs` makes jobs from order lines.
- items — Get Method copies the item's make method; strict backflush checks a method's Pull From at activation.
- inventory — the `issue` posting consumes materials; a receipt of an outside processing line restates its operation and locks the job.
- purchasing — release raises a PO for outside operations (`purchaseOrderFromJob`); planning shares the worklist and planned orders.
- accounting — `closeJob` writes the remaining WIP off as variance; a job with a fixed asset target completes to an asset, not to stock.
- resources — work centers, shifts, abilities and maintenance.
- `@carbon/planning` — `runLocationSchedule` and `runMrp` run in process.
- MES — `apps/mes` records time and quantities on the same tables.
- `@carbon/ee` — machine time from OEE devices (`postEndedMachineEvents`).

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Scheduling: `packages/planning/docs/scheduling-data-structures.md`
- MRP and planned orders: `packages/planning/docs/mrp-system.md`, `.ai/specs/2026-08-22-mrp-v2-planned-order-generation.md`
- Material sourcing: `apps/erp/app/modules/items/docs/method-material-sourcing.md`
- Batches: `.ai/specs/implemented/2026-08-21-job-operation-batching.md`
- Strict backflush: `.ai/specs/implemented/2026-10-14-strict-backflush.md`
- Machine time: `packages/ee/src/oee/AGENTS.md`
- Make to Asset: `apps/erp/app/modules/accounting/docs/fixed-asset-lifecycle.md`
- Shop floor: `apps/mes/app/components/JobOperation/AGENTS.md`
