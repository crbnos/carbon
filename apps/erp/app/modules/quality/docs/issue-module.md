# Issues (non-conformance)

Issues, the screens' name for NCRs: their items and dispositions, action and approval tasks, MRB reviewers,
associations to other records, and what closing an issue posts. The code is the quality module.

This file holds only what the code and the tests cannot say. How the subsystem behaves is in its tests;
why a function does what it does is in its doc comment. If this file and the code disagree, the code is
right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# Database tests: run on every pull request
cd e2e && pnpm exec vitest list database/quality
# Units an open issue holds, and what closing one releases
cd e2e && pnpm exec vitest list database/production/job-wip-disposition.test.ts \
  database/production/job-receipt-unit-hold.test.ts database/mes/work-unit.test.ts
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/quality
```

- The issue's write-off journal: `e2e/database/accounting/always-post-inventory-documents.test.ts`.
- An issue's tasks in a workflow: `e2e/database/workflows/operations.test.ts`.
- There are no browser tests for issues.

Write a title as the rule ("a closed issue is not reopened once its dispositions posted inventory"), never
as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its line here.

- An issue closes only when no disposition row is Pending (`completeIssue`).
- Typing the first note in a task of a Registered issue starts the issue (`IssueTask.tsx`).
- Requiring MRB adds an Engineering and a Quality reviewer; dropping MRB deletes the reviewers (the
  `nonConformanceTasks` case of `createDocument`).
- A system required action cannot be deleted, and its `systemType` does not change
  (`sync_protect_system_required_actions`).
- An issue type's name is unique in the company, ignoring case (`getIssueTypeByName` and a unique index).
- A supplier return ships back units an inspection reject wrote off by first putting them back, at the
  write-off's cost (`getReturnLineWriteOffs`).

## Where to start reading

- Open, start, close: `createIssue`, `setIssueStatus`, `completeIssue` (`quality.server.ts`).
- What closing posts: `closeIssue` and the `post-nonconformance` posting (`postNonconformance`).
- An issue's tasks from its required actions and approvals: the `nonConformanceTasks` case of
  `createDocument` (`apps/erp/app/modules/shared/shared.service.ts`).
- The rows' quantities and units: `updateIssueItemQuantity`, `splitIssueItem`, `linkEntitiesToIssueItemRow`.
- Routes: the list and settings under `apps/erp/app/routes/x+/quality+/`, one issue and its actions under
  `apps/erp/app/routes/x+/issue+/`.

## Domain terms

- **Status** — Registered → In Progress → Closed (`nonConformanceStatus`). `setIssueStatus` takes only
  Registered and In Progress; Closed comes only from `completeIssue`.
- **Disposition** — one per `nonConformanceItem` row. The database enum has eleven values; the picker
  offers the `disposition` array in `quality.models.ts`, a deliberate subset. An untracked row carries a
  quantity and no unit links; a tracked row's quantity is the sum of its links.
- **What a disposition posts** — tracked Scrap and Return to Supplier draw each unit from the bins it has
  stock in. Untracked Scrap of a row no inspection rejected writes its quantity off (the reject already
  wrote off a rejected lot). Use As Is and Rework of an inspection-rejected lot restore its write-off. An
  inspection-rejected Return to Supplier posts nothing at close. Non-Inventory moves no value.
- **Required action** — a `nonConformanceRequiredAction`; the issue holds their ids in
  `requiredActionIds`, one action task each. A system one has a `systemType` (Containment, Corrective,
  Preventive, Verification, Communication); a custom one has none.
- **Investigation** — a required action like any other. The `investigation` branches in `IssueTask.tsx`
  name a table that does not exist; do not build on them.
- **Containment status** — computed by the `issues` view: Contained when a Containment task is In
  Progress or Completed, Uncontained when one exists, else N/A.
- **Quality hold** — an open issue linked to a serial unit holds the unit in the MES when
  `holdUnitsWithOpenIssues` is on. See `apps/mes/app/components/JobOperation/AGENTS.md` (Quality hold).

## Never

- Write `nonConformanceItem` quantities or links outside the functions above. They take
  `lockIssueDispositions` and keep the row's quantity equal to its links.
- Insert `itemLedger` rows for a disposition. Value moves only through `post-nonconformance`.

## How it connects

- **inspections** — a rejected lot opens or joins an issue; see `apps/erp/app/modules/quality/docs/inspection-system.md`.
- **mes** — an operator files an issue on an operation (`createQualityIssue`, `linkIssueDispositionContext`).
- **production** — `linkJobOperationLot` and `attachJobOperationToIssue` link an operation's output units;
  `releaseAcceptedUnits` frees a unit once its last issue closes.
- **inventory** — `getReturnLineWriteOffs` in the supplier return shipment.
- **accounting** — the write-off's offset is the company's `scrapAccount`; see the comment above
  `postNonConformanceInput`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- The quality module: `apps/erp/app/modules/quality/AGENTS.md`
- Disposition posting: `.ai/plans/2026-07-25-inspection-disposition-gl-posting.md`

## Code outside this folder

Nothing loads this guide for these files.

- `apps/erp/app/routes/x+/issue+/**`
- `packages/database/supabase/migrations/*ncr*.sql`
