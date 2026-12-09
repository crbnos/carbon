# datasets

## Rules no test proves yet

- Journals survive the wipe, so the `journalEntry` counter is never reset (`PRESERVED_SEQUENCES`, `nextJournalEntryId`).
- Two companies seeded at once do not both insert the global `period` rows: tier 12 takes `PERIOD_LOCK_KEY` first.

## Domain terms

- Dataset — one industry's data: plain TypeScript literals in `data/<key>/`, one file per slice, no SQL, no ids, no dates.
- Tier — one step of the engine, in `tiers/`. A tier knows no industry. Tiers run in numeric order because each publishes the ids that later tiers read from `ctx.refs`. The order is the contract.
- Day offset — every date in a dataset is a signed number of days from the anchor, today in the company's time zone (`resolveDate`). The database session's date is UTC and differs for part of every day.
- Posted state — a posted document carries its downstream rows (ledger entries, settlements, tracked entities), written in the shape the posting writes them. `helpers/posting-journals.ts` builds the journals for tier 09 and for the validator, so both derive the same lines.
- Production record — tier 12 confirms version 1 for `productionRecordJobKey` from the live loader. Its Material Purchases come only from that job's consumed receipt lots, so every non-walkthrough dataset lists at least one.
- Bundled art — an item's thumbnail is an SVG in `assets/`, served from the app bundle, not from storage. Adding an item means adding its SVG. A missing one shows the type icon.
- Bootstrap lookup — a company's seeded lookup row found by name (`bootstrapIdByName`). Its cache lives on `ctx`, never in module scope, or it leaks across the scratch companies of the drift check.

## Never

- Put one industry's content in a tier. New content goes in `data/`; a tier changes only for a new shape of data.
- Use JavaScript `Date`, or `CURRENT_DATE` in a tier's SQL. No check scans this folder for it.
- Write a literal primary key, or a row of the global `exchangeRate` table. Company rates go to `exchangeRateOverride`.
- Query without a tenancy predicate. The client bypasses RLS. `account` is scoped by `companyGroupId`, not `companyId`.
- Import `assets.ts`, `bootstrap.ts` or `cli.ts` from a tier or from `index.ts`. `assets.ts` needs a bundler; `bootstrap.ts` holds the dev password.

## How it connects

- `@carbon/ee` — reads `SEED_WORKFLOW_BUILDERS` (`tiers/workflow-definitions.ts`); a new dataset adds its builder there.
- `@carbon/utils` — this folder cannot import it. `rule-fields.ts` is a copy of its rule field registry.

## Feature guides

- `packages/database/src/datasets/docs/onboarding-company-templates.md`: Onboarding Company Templates
