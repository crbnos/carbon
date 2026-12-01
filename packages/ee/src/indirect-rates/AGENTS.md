# Indirect rates and burden

Fringe, overhead, material handling and G&A pools, their rates, the burden they put on projects, burden billing
on Cost Plus lines, and the ICE export.

This file holds only what the code and the tests cannot say. How the subsystem behaves is in its tests; why a
function does what it does is in its doc comment. If this file and the code disagree, the code is right: fix
this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# The pure engine: rates, the cascade, burden catch-up, billing, ICE schedules
cd packages/ee && pnpm exec vitest list src/indirect-rates
# Runs and authoring on a live database, and the burden posting
cd e2e && pnpm exec vitest list database/accounting/indirect-rates database/projects/post-project-burden.test.ts
# The close task "Compute burden for the period"
cd apps/erp && pnpm exec vitest list app/modules/accounting/accounting.periods.test.ts
```

- The live-database tests sit in `e2e/database/accounting/indirect-rates/` because the burden posts through the
  ERP's postings: `compute-project-burden.ee.test.ts` calls `registerPostings(postings)` first. The `.ee.` infix
  keeps their commercial license header.

Write a title as the rule ("a Closed period refuses the burden"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its line here.

- Locking a period sends `carbon/indirect-rates.compute` only when an active pool applies to projects, and a
  failed send never fails the lock (`lockPeriod` in `accounting.server.ts`).
- The `indirect-rates` job skips a company without the feature, and records a business error on the period's
  `indirectRateRun` row instead of retrying.
- A Burden ledger row creates no Cost Plus billable item (`generateCostPlusItems`); burden bills only through
  `computeBurdenBilling`.
- One GL cell is the Cost of at most one pool (`indirectPoolAccount_cost_key`); a cell may be the Base of several.
- The ICE CSV route answers 402 without the feature (`api+/indirect-rates.ice[.]csv.ts`).

## Where to start reading

- One period's run, in order (rates, burden, billing): `runIndirectRatePeriod`; the year's Final rerun:
  `runFinalTrueUp` (both in `projects.server.ts`).
- Rates and the cascade: `computePoolRates` (`packages/ee/src/indirect-rates/compute.ts`).
- Burden: `projectBurdenTargets`, `burdenCatchUp`, and what counts as already posted: `loadPostedBurden`.
- Billing by difference: `computeBurdenBilling` (`packages/ee/src/indirect-rates/service.server.ts`).
- The posting: `postProjectBurden` (`apps/erp/app/modules/projects/projects.service.ts`).
- The ICE schedules: `buildIceSchedule`.

## Domain terms

- **Feature** — `GOVERNMENT_CONTRACTING`. Every authoring function and run calls `requireEntitlement`; the readers
  do not; the monthly job degrades with `companyHasFeature`. A gated company sees `IndirectRatesUpgradeOverlay`.
- **Client-safe split** — `@carbon/ee/indirect-rates` holds the validators, the pure engine and the ICE builders;
  `@carbon/ee/indirect-rates.server` holds the authoring, the runs and the readers.
- **Community posting** — the ee run computes the Burden rows and calls `posting("post-project-burden", …)`; the
  posting body (`postProjectBurden`) is community code.
- **Base sources** — GL accounts mapped as Base, plus project ledger cost of Direct, Commercial, IR&D and B&P
  projects by bucket (`PROJECT_BASE_BUCKETS`, `BASE_TYPE_BUCKETS`). The GL alone cannot give direct labor: every
  project posts to one WIP or expense account.
- **Burden row** — a `projectLedger` row with `costType` Burden, a pool, a rate type and `burdenFiscalYear`. The
  Final true-up can post after the year ends, so the year never comes from `postingDate`.
- **Memo or applied burden** — memo rows by default (no journal). With `postAppliedBurden`, Contract projects
  also get a journal: Dr the project account, Cr the pool's applied account.
- **Rate entry** — Provisional, Target and Final rates are entered "from period N" and written to periods N to 12.
  Actual rates come only from the run. `burdenRateType` picks the rate the burden uses.
- **Burden billable item** — has no `projectLedgerId`; it carries its pool, year, rate, base and `postingDate`.
- **GL readers** — count Posted and Reversed journals; a Provisional journal counts nowhere.

## Never

- Import `service.server.ts` types into `@carbon/ee/indirect-rates`: `types.ts` derives from `@carbon/database`
  so the entry stays client-safe.
- Embed `indirectPool` in a read of `indirectExpenseStatement`: it has 2 foreign keys to the pool, so the embed is
  ambiguous. Read the pool names separately.
- Date a billable item by its ledger row alone. Burden items have none: use
  `COALESCE(pl."postingDate", b."postingDate")` as the billing readers do.
- Call an ee authoring function or run from an ERP route. Routes write through the `api.projects` and
  `api.accounting` operations; only the readers are imported from `@carbon/ee/indirect-rates.server`.

## How it connects

- **accounting** — the period lock triggers the run; the burden run needs a Locked period; the close task is
  `burdenComputedCheck`; Burden Settings live on Settings → Accounting (`BurdenSettingsForm`).
- **projects** — burden lands in the project ledger; `ProjectBurdenByPool.ee.tsx` shows it on the Costs page.
- **sales** — Cost Plus lines bill burden; their rate ceilings are `ContractRateCeilings.ee.tsx`.
- **datasets** — the defense and satellite datasets seed pools with Provisional and Target rates
  (`seedIndirectPools`), and no Burden rows or Actual rates.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- Spec: `.ai/specs/implemented/2026-10-09-government-contracting.md` (Phase 5b, decisions B1–B15)
- Cost objectives, unallowable cost, timekeeping: `apps/erp/app/modules/projects/docs/government-contracting.md`
- Project ledger and Cost Plus billing: `apps/erp/app/modules/projects/docs/projects-system.md`, `apps/erp/app/modules/projects/docs/project-billing.md`
- Module guides: `apps/erp/app/modules/projects/AGENTS.md`, `packages/ee/AGENTS.md`

## Code outside this folder

Nothing loads this guide for these files.

- `apps/erp/app/modules/projects/projects.service.ts`
- `packages/jobs/src/inngest/functions/tasks/indirect-rates.ts`
- `apps/erp/app/modules/accounting/ui/IndirectRates/**`
- `apps/erp/app/routes/x+/accounting+/indirect-*.tsx`
