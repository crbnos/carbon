---
paths:
  - "apps/erp/app/modules/quality/ui/Inspections/**"
  - "apps/erp/app/modules/quality/quality.{server,service,models}.ts"
  - "apps/erp/app/routes/x+/inspection+/**"
  - "apps/erp/app/routes/x+/inspection-document+/**"
  - "apps/erp/app/routes/x+/quality+/inspection-plans*.tsx"
  - "apps/erp/app/modules/quality/ui/InspectionDocument/**"
  - "apps/mes/app/components/Inspection/**"
  - "apps/mes/app/routes/x+/inspection*.tsx"
  - "packages/database/src/quality.ts"
  - "packages/database/supabase/migrations/*inspection*.sql"
  - "apps/erp/app/modules/inventory/inventory.service.ts"
---

# Inspection System

Inspection lots (Receipt, Job Operation, Manual), the engine that records and decides them, the goods-in
hold on received stock, Put Away after a decision, and inspection plans with their versions.

This file holds only what the code and the tests cannot say. How the subsystem behaves is in its tests;
why a function does what it does is in its doc comment. If this file and the code disagree, the code is
right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# Database tests: run on every pull request
cd e2e && pnpm exec vitest list database/quality database/mes/inspection-outcome.test.ts
# The engine's pure rules: verdicts, rejection, sampling
cd packages/database && pnpm exec vitest list src/quality.test.ts src/inspection-verdict.test.ts
# Unit tests beside the code: sampling tables, plan autosave, MES outcome, grid entry
cd apps/erp && pnpm exec vitest list app/modules/quality
cd apps/mes && pnpm exec vitest list app/utils/inspectionOutcome.test.ts
cd packages/utils && pnpm exec vitest list src/inspection-entry.test.ts
```

- The hold guard in SQL: `e2e/database/sql/inspection-hold.test.sql` (its header says how to run it).
- PMI plans: `e2e/database/sql/pmi-inspection-plans.test.sql`, `packages/viewer/src/pmi.test.ts`,
  `packages/jobs/src/inngest/functions/tasks/pmi-inspection-plan.test.ts`.
- There are no browser tests for inspections.

Write a title as the rule ("a repeated Reject keeps the lot's one NCR"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its line here.

- A sample whose verdict a `productionQuantity` row links cannot change (`assertSampleNotLinked`).
- A lot's plan is swapped only while the lot is open and has no reading (`changeInspectionDocument`).
- Two first opens of an Inspection operation make one lot (`getOrCreateJobOperationInspection`).
- A storage unit a location names for goods-in, or that a lot holds stock in, is not made inactive or
  moved to another location (`check_goods_in_storage_unit`).
- A plan's work instruction changes only on a Draft version (`setInspectionDocumentWorkInstruction`).
- A lot of a voided receipt takes no sample, reading, gauge or plan swap (`assertReceiptNotVoided`).

## Where to start reading

- The engine, shared by the ERP and the MES: `@carbon/database/quality` (`packages/database/src/quality.ts`
  and the `quality-*.ts` files beside it). Decide: `dispositionInspection`.
- Lots opened at receipt: `postReceipt`. Receipt decisions: `rejectInspection`, `partialInspection`.
- The hold: `check_inspection_hold` and the other `check_*inspection*` handlers in
  `packages/database/src/event-system/handlers/`; `lotClaimableAtUnit`.
- The MES outcome of a Job Operation lot: `apps/mes/app/routes/x+/inspection-lot.$id.disposition.tsx`.
- What may be put away: `getReceiptPutAwayStock`, `getReceiptPutAwayLines`.

## Domain terms

- **Goods-in inspection hold** — a receipt lot holds its stock in the location's inspection storage unit
  until it is decided. A serial or batch unit is held by its On Hold status; untracked stock by quantity,
  checked once per `itemLedger` INSERT statement. Whether a lot holds stock is one SQL predicate,
  `inspection_lot_holds`.
- **Release flag** — `app.inspection_release` lets held stock go. `withInspectionRelease` turns it on for
  the one write that is the release: the lot's update in `dispositionInspection`, the NCR's close in
  `closeIssue`, a receipt void's cancelled lots. Everything after it runs with the guard on.
  `setInspectionRelease` (the whole transaction) is for a count, a return shipment and the delete of a
  failed NCR.
- **Decided once** — a receipt lot takes one decision. Only Reject repeats on a Failed lot, and it writes
  off nothing new.
- **Claimable at a unit** — untracked on-hand in the unit less what other lots hold there. Reject, Partial
  and an NCR's Scrap of a Partial remainder never take more (`lotClaimableAtUnit`).
- **Use As Is → Put Away** — once a lot's NCR closes, its Use As Is parts are put away like passed stock.
  Rework, Scrap and Return to Supplier parts are moved by hand. `inspection_use_as_is` is the one
  definition; an untracked restore row names its disposition row in `itemLedger.documentLineId`.
- **Job Operation → inspection flow** — the MES makes the lot on first open. Its verdict carries the
  production outcome: Accept completes, Reject scraps or reworks what the operator allocates, Partial does
  both. The engine changes no job unit's status; the disposition route sets the scrapped serials Rejected.
- **Complete (n passed)** — a button that completes the passed, unposted units of an open lot, or of a
  Passed or Partial serial lot once a unit's hold clears. Passing a sample never completes a unit, so a
  mistyped verdict needs no compensating transaction.
- **Close first** — the MES disposition closes the lot (`requireOpen`) before it posts, so a second POST
  posts nothing. A failure after the close leaves postings missing, by design;
  `productionQuantity.inspectionSampleId` (unique) shows which samples posted.
- **Manual lot** — chosen units of one item, held, then released or rejected. No completion, no bin move,
  no write-off, no timer. Only a manual lot is cancelled or deleted.

## Never

- Lock a receipt lot before its receipt. `dispositionInspection` takes the receipt (FOR NO KEY UPDATE,
  through `assertReceiptNotVoided`), then the lot (FOR UPDATE); a deadlock is not retried, only reported.
- Turn on `app.inspection_release` for more than the release write. Use `withInspectionRelease`.
- Pass `requireOpen` from an ERP receipt route. The engine decides a receipt lot once by itself, and a
  repeated Reject must stay allowed.
- Map a grid position to `samples[index]`. Each save reloads the page and the index moves; use
  `placeSamples`.
- Add a pass/fail control to a sample of a lot with characteristics. Its status is derived from readings.
- Change one sampling resolver alone. `resolveSamplingPlan` is in `packages/database/src/sampling.ts`
  and in `apps/erp/app/modules/quality/samplingStandards.ts` for previews; keep them equal.

## How it connects

- **inventory** — `postReceipt` opens lots; counts, adjustments, transfers and return shipments respect the
  hold; see `.claude/rules/inventory-system.md`.
- **issues** — Reject and Partial open an NCR (`openInspectionNcr`); closing it posts the dispositions.
  See `.claude/rules/issue-module.md` (Disposition).
- **mes** — the inspection view and its routes; see `.claude/rules/mes-job-operation-ui.md`.
- **items** — an item's Receipt assignment names the plan; PMI plans come from its model.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
pnpm exec turbo run typecheck --filter=@carbon/database
```

## Design records

- The quality module: `apps/erp/app/modules/quality/AGENTS.md`
- Goods-in hold: `.ai/specs/2026-11-03-goods-in-inspection-hold.md`
- PMI plans: `.ai/specs/2026-10-27-pmi-inspection-plans.md`
- Grid entry: `.ai/specs/2026-11-05-inspection-entry-ergonomics.md`
- Execution view: `.ai/specs/implemented/2026-07-21-inbound-inspection-execution.md`
