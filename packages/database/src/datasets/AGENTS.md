# datasets

Industry demo data and the engine that inserts it. One dataset fills a company with a working ERP and MES. `pnpm db:seed:dev` and onboarding's `company-template` job both go through `applyDataset`.

## The rules are the test titles

```bash
# Unit tests beside the code
cd packages/database && pnpm exec vitest list src/datasets
```

- The wipe before a re-apply is tested against a real database in `tests/integration/platform/dataset-wipe.test.ts`.
- The seeded workflows are pinned to the workflow catalog in `packages/ee/src/workflows/seed-workflows.test.ts`; `RULE_FIELDS` is pinned to the rule field registry in `packages/utils/src/field-registry.test.ts`.
- Most rules of a dataset are not vitest tests. `pnpm db:check:datasets` runs `validateDataset` with no database, then applies each dataset to a scratch company, checks the row-count floors and rolls back. The pre-commit hook runs it.

## Rules no test proves yet

- An apply commits whole or not at all: one transaction around every tier (`applyDataset`).
- A ref that an earlier tier did not publish throws; it never writes a null foreign key (`need`).
- Journals survive the wipe, so the `journalEntry` counter is never reset (`PRESERVED_SEQUENCES`, `nextJournalEntryId`).
- A table whose CHECK needs one of several nullable foreign keys is cleared before the wipe nulls them (`PARENT_CHECK_TABLES`). Only `pnpm db:check:datasets` catches a missing entry.
- Two companies seeded at once do not both insert the global `period` rows: tier 12 takes `PERIOD_LOCK_KEY` first.
- A walkthrough dataset has no row-count floors (`coverageFloorsFor`).

## Where to start reading

- The one entry point: `applyDataset` (`index.ts`). `applyDatasetTiers` is the same run without the transaction, for `verify.ts`.
- The contract of a dataset and of the engine: `types.ts` (`Dataset`, `Ctx`, `SeedRefs`).
- Every SQL helper a tier uses: `sql.ts` (`need`, `insertId`).
- The pure cross-checks: `validateDataset` (`validate.ts`). A new check goes in its slice's rule.
- The row-count floors: `coverage.ts`.
- What a re-apply clears and keeps: `wipe.ts` (`assertWipeable`).

## Domain terms

- Dataset — one industry's data: plain TypeScript literals in `data/<key>/`, one file per slice, no SQL, no ids, no dates.
- Tier — one step of the engine, in `tiers/`. A tier knows no industry. Tiers run in numeric order because each publishes the ids that later tiers read from `ctx.refs`. The order is the contract.
- Ref — the name a spec gives a row so a later tier can find its id. The key prefixes in `ctx.refs` are a convention between tiers.
- Day offset — every date in a dataset is a signed number of days from the anchor, today in the company's time zone (`resolveDate`). The database session's date is UTC and differs for part of every day.
- Posted state — a posted document carries its downstream rows (ledger entries, settlements, tracked entities), written in the shape the posting writes them. `helpers/posting-journals.ts` builds the journals for tier 09 and for the validator, so both derive the same lines.
- Receipt units — a Posted receipt line mints one lot (`lotNumber`) or several (`units`: serials, or lots of a Batch item); tier 05 publishes each as `te:<readableId>` with its shelf.
- Consumed lot — a genealogy input with a `receipt`, and every `productionRecordInputs` lot, is drawn from the entity its receipt minted, with a Job Consumption ledger row and a Consume activity (`consumeReceivedLot` in `tiers/production-record.ts`, run by tier 06). A full draw consumes the lot itself. A partial draw splits it as the app does (`buildBatchSplitRecords` in `@carbon/database/batch-split`, the builder the postings use): a new child carries the draw, Consumed, with the lot's attributes (its Receipt too) and a `Split From Entity ID`; the Consume input and the Consumption row book on the child; the lot keeps its id, is decremented, and is the input of a Split activity with two Batch Split ledger rows. The validator keeps the draws on one lot within what its receipt minted.
- Method steps and corrections — a `BopOperationSpec` carries its `steps`; a BOM line or tool names the steps it serves by name (`steps`), and a kit line sends each kit part to one step (`uses`, methodMaterialUse). A method's `corrections` are rework routings: their operations are `methodOperation` rows with `methodCorrectionId` set, which `helpers/method-copy.ts` never copies onto a job or quote. A trigger names an operation's step and a list value or a measurement limit; `backTo` sends the unit to an earlier operation, `backToStep` to one of its steps. Satellite's FS-1000 spinner (`data/satellite/fidget-spinner.ts`) shows all of them.
- Released method — a method spec with `released: true` is seeded Active (v1.0.0) and read-only; every other one stays a Draft. Satellite's yo-yo kit (`data/satellite/yo-yo.ts`) is one. That file holds no YO-1000: a demo builds that part live.
- Production record — tier 12 confirms version 1 for `productionRecordJobKey` from the live loader. Its Material Purchases come only from that job's consumed receipt lots, so every non-walkthrough dataset lists at least one.
- Walkthrough — a dataset with `walkthrough: true`. It is dev-only and has no `industryId`.
- Bundled art — an item's thumbnail is an SVG in `assets/`, served from the app bundle, not from storage. Adding an item means adding its SVG. A missing one shows the type icon.
- Engine output — planned orders and the schedule. Nothing here writes them: both callers run MRP and the scheduler after the commit (`planDemoCompany`).
- Bootstrap lookup — a company's seeded lookup row found by name (`bootstrapIdByName`). Its cache lives on `ctx`, never in module scope, or it leaks across the scratch companies of the drift check.

## Never

- Put one industry's content in a tier. New content goes in `data/`; a tier changes only for a new shape of data.
- Use JavaScript `Date`, or `CURRENT_DATE` in a tier's SQL. No check scans this folder for it.
- Write a literal primary key, or a row of the global `exchangeRate` table. Company rates go to `exchangeRateOverride`.
- Query without a tenancy predicate. The client bypasses RLS. `account` is scoped by `companyGroupId`, not `companyId`.
- Import `assets.ts`, `bootstrap.ts` or `cli.ts` from a tier or from `index.ts`. `assets.ts` needs a bundler; `bootstrap.ts` holds the dev password.

## How it connects

- onboarding — the `company-template` job in `@carbon/jobs` calls `applyDataset` with `wipeFirst`, then plans the company.
- dev seed — `src/seed-dev.ts` does the same from the command line.
- apps — resolve a `_templates/` thumbnail path with `getDatasetAssetUrl` (`@carbon/database/dataset-assets`) before they ask storage.
- `@carbon/ee` — reads `SEED_WORKFLOW_BUILDERS` (`tiers/workflow-definitions.ts`); a new dataset adds its builder there.
- `@carbon/utils` — this folder cannot import it. `rule-fields.ts` is a copy of its rule field registry.
- postings — tier 09 and `helpers/` reuse the package's own journal builders (`@carbon/database/posting`) so seeded journals match posted ones.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/database
```

## Design records

- Onboarding, the two wipes, posted-document conventions, adding an industry, walkthrough datasets: `packages/database/src/datasets/docs/onboarding-company-templates.md`
- Art credits: `assets/ATTRIBUTION.md`

## Feature guides

- `packages/database/src/datasets/docs/onboarding-company-templates.md`: Onboarding Company Templates
