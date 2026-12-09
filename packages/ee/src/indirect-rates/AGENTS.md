# Indirect rates and burden

## The rules are the test titles

- The live-database tests sit in `tests/integration/accounting/indirect-rates/` because the burden posts through the ERP's postings: `compute-project-burden.ee.test.ts` calls `registerPostings(postings)` first. The `.ee.` infix keeps their commercial license header.

## Rules no test proves yet

- Locking a period sends `carbon/indirect-rates.compute` only when an active pool applies to projects, and a failed send never fails the lock (`lockPeriod` in `accounting.server.ts`).
- The `indirect-rates` job skips a company without the feature, and records a business error on the period's `indirectRateRun` row instead of retrying.
- A Burden ledger row creates no Cost Plus billable item (`generateCostPlusItems`); burden bills only through `computeBurdenBilling`.
- The ICE CSV route answers 402 without the feature (`api+/indirect-rates.ice[.]csv.ts`).

## Domain terms

- Feature — `GOVERNMENT_CONTRACTING`. Every authoring function and run calls `requireEntitlement`; the readers do not; the monthly job degrades with `companyHasFeature`. A gated company sees `IndirectRatesUpgradeOverlay`.
- Community posting — the ee run computes the Burden rows and calls `posting("post-project-burden", …)`; the posting body (`postProjectBurden`) is community code.
- Base sources — GL accounts mapped as Base, plus project ledger cost of Direct, Commercial, IR&D and B&P projects by bucket (`PROJECT_BASE_BUCKETS`, `BASE_TYPE_BUCKETS`). The GL alone cannot give direct labor: every project posts to one WIP or expense account.
- Burden row — a `projectLedger` row with `costType` Burden, a pool, a rate type and `burdenFiscalYear`. The Final true-up can post after the year ends, so the year never comes from `postingDate`.
- Memo or applied burden — memo rows by default (no journal). With `postAppliedBurden`, Contract projects also get a journal: Dr the project account, Cr the pool's applied account.
- Rate entry — Provisional, Target and Final rates are entered "from period N" and written to periods N to 12. Actual rates come only from the run. `burdenRateType` picks the rate the burden uses.
- GL readers — count Posted and Reversed journals; a Provisional journal counts nowhere.

## Never

- Import `service.server.ts` types into `@carbon/ee/indirect-rates`: `types.ts` derives from `@carbon/database` so the entry stays client-safe.
- Embed `indirectPool` in a read of `indirectExpenseStatement`: it has 2 foreign keys to the pool, so the embed is ambiguous. Read the pool names separately.
- Date a billable item by its ledger row alone. Burden items have none: use `COALESCE(pl."postingDate", b."postingDate")` as the billing readers do.
- Call an ee authoring function or run from an ERP route. Routes write through the `api.projects` and `api.accounting` operations; only the readers are imported from `@carbon/ee/indirect-rates.server`.

## How it connects

- datasets — the defense and satellite datasets seed pools with Provisional and Target rates (`seedIndirectPools`), and no Burden rows or Actual rates.
