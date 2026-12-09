# Onboarding Company Templates

Applies when you write demo data, change a tier, add an industry, or change how onboarding, Settings → Demo Data or `pnpm db:seed:dev` apply a dataset.

## Do

### Onboarding

- Fire `carbon/company-template` last in `provisionOnboardingCompany`: the tiers need the Headquarters location it creates first.
- Send `snapshot: true` from every app entry point. The snapshot also drives `wipeFirst`, so a wipe never runs without a copy to revert to.
- Run planning after the commit, never inside the seed: `planDemoCompany` (the job's `plan-template` step, or `pnpm --filter @carbon/jobs plan:company` from the CLI). A planning failure is logged; it never fails the apply.

### The two wipes are not interchangeable

- A re-apply uses the dataset wipe (`applyDataset` with `wipeFirst`). It keeps the company's config (chart of accounts, units, sequences, payment terms, locations, journals and periods), because the tiers run against it.
- A revert uses the restore wipe (`wipeAndLoad`). It deletes the config too, because the snapshot brings it back.
- When a new table has a CHECK that needs one of several nullable FKs, add it to `PARENT_CHECK_TABLES` in `wipe.ts`. A first apply still works without it; every re-apply fails.
- Keep `externalIntegrationMapping` in the dataset wipe's `PRESERVED_TABLES`: the template job's own marker, with its snapshot path, lives there.

### Dataset content

- Timecards count working days back (`workdaysBack`) and use wall-clock times in the company's zone. Month boundaries come from `previousMonthEnd` and `monthBack`.
- Put every job and work center at the plant. The applying user is the only person: create no other `user` row.
- Seed a posted document together with every row its posting writes: ledger rows with the posting's own `entryType` and `documentType`, settlements, tracked entities, and its journal built with the posting's builders (`helpers/post-documents.ts`).
- Seed payments in USD at rate 1. Put exchange rates in `exchangeRateOverride`.
- Insert a Reversed journal as Posted, then set `reversedById`.
- Leave every make method Draft. Only a Version change notice promotes its base to Active before it cuts the Draft v2.
- Make an open change notice's affected item a leaf make part, so it locks no sub-assembly.
- Give every seeded rental agreement `invoiceAutomation = 'Draft Only'`.

### Adding an industry

1. Add `data/<key>/` with all twelve slices, covering every `COVERAGE` set.
2. Register it in `DATASETS` (`index.ts`) and add the key to `DatasetKey` (`types.ts`).
3. Set `industryId` to the `industry` row's id; add the row in a migration if it is missing, and a new `iconName` to `INDUSTRY_ICONS` (`onboarding+/industry.tsx`).
4. Add its builder to `SEED_WORKFLOW_BUILDERS` (`tiers/workflow-definitions.ts`).
5. Bundle one SVG per item and the CAD model under `assets/<industryId>/`.
6. Run `pnpm db:check:datasets -- --dataset <key>`.

### Checking a change

- Measure and add a `coverage.ts` floor for a new table.
- After a tier refactor, diff the `Seeded row counts` block of a seed against a known-good run, and compare the structural sums in `.ai/runs/2026-09-23-seed-baseline-satellite-structural.txt`.
- When you add a status to a text-typed `COVERAGE` set, add it by hand.
- Delete an authored journal's rows by hand before a re-apply when you changed it in the data: journals survive the wipe, and tier 09 adopts the old one.
- Running `plan-company.ts` yourself under portless, set `NODE_EXTRA_CA_CERTS` to `~/.portless/ca.pem`; only the dev seed's spawn sets it for you.

## Never

- Use JavaScript `Date`, or `CURRENT_DATE` in a tier's SQL.
- Write a literal id, a row of the global `exchangeRate` table, or a `webhook` row.
- Run a posting function inside the seed: it would break the one transaction and the drift check's rollback.
- Issue a part to a seeded service job: the tiers do not model the issue's ledger, cost layer and journal.
- Delete a template marker from app code: a failed revert keeps the only copy of the user's data on it.
- Connect bundled thumbnails or models to `TEMPLATE_ASSET_PREFIX` or the `company-templates` bucket. That design is unused.
- Let a tier change the company's base currency.

## Enforced by a check

No dataset-specific conformance check exists. The pre-commit hook runs `pnpm db:check:datasets` (`validateDataset`, then the `coverage.ts` floors; skip with `CARBON_SKIP_DATASET_CHECK=1`).

## Copy from

- A dataset: `packages/database/src/datasets/data/satellite/`.
- A posted document's journal: `helpers/post-documents.ts`, `helpers/posting-journals.ts`.
- A rental agreement: `seedRentalAgreements` (`tiers/rentals.ts`).
- Service jobs: `seedServiceJobs`, `postServiceJobTime`.
- A CAD assembly: `seedAssembly` (`tiers/02-items.ts`), `data/<key>/assembly.ts`.
- A walkthrough: `data/motor-line/index.ts`.

## Terms

- Template run — a marker row in `externalIntegrationMapping` (`integration = "company-template"`): running, ready (waiting on Keep or Revert), reverting, or failed. No marker and data present means applied and resolved.
- Accounting cutover — tier 01 sets it to the first seeded period on every apply, so no seeded journal is Provisional. `app.dataset_apply` lets it change.

## See also

- `packages/database/src/datasets/AGENTS.md`
- `packages/jobs/src/backups/AGENTS.md` (the restore wipe, `wipeAndLoad`)
- `apps/erp/app/modules/service/docs/service-jobs.md`, `.claude/rules/database-migration-patterns.md`
- Posted-document decisions: `.ai/specs/2026-09-22-demo-data-completeness.md`
