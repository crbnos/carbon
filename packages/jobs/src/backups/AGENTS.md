# Company Backup / Restore / Onboarding Seed

A company's logical backup, the in-place restore with its snapshot and revert, the import into a new company, and the drift check that keeps old backups restorable. The engine is this folder; the Inngest jobs in `src/inngest/functions/tasks/company-*.ts` are thin functions over it. App code imports `@carbon/jobs/backups` (`index.ts`) only.

## The rules are the test titles

```bash
# Catalog, policy, format, remap, renames, scope, runs, storage, the baseline
cd packages/jobs && pnpm exec vitest list src/backups src/scripts/backup-baseline
# Database: export, restore and its review, scope guard and purge, the load's
# scope check, derived groups, company deletion
cd tests && pnpm exec vitest list integration/platform/backup-scope \
  integration/platform/backup-load integration/platform/company-restore \
  integration/platform/rebuild-derived-groups integration/platform/purge-company
# The pre-restore screen's states, the summary areas
cd apps/erp && pnpm exec vitest list app/modules/settings
```

## Rules no test proves yet

- A foreign backup onto a company that shares its group refuses: it would replace the group's chart of accounts (`resolveRestoreScope`, `restoreCompanyFromBackup`).
- The wipe deletes only `WHERE <scopeColumn> = <value>`; a null scope value is skipped (`wipeScopedData`).
- No table the restore keeps has a NOT-NULL FK into a wiped table (`assertWipeSafe`).
- After a load, the company's cached claims and API-key records are cleared (`bulkLoad`, `clearCompanyAccessCaches`).
- The export, restore and import start functions require `requireBackupsEntitlement`; keep and revert do not.

## Where to start reading

| File | Holds |
| --- | --- |
| `catalog.ts` | `getCompanyTableCatalog` (every table with `companyId` or `companyGroupId`, from `pg_catalog`, topologically sorted), `selectExportableTables` |
| `policy.ts` | every per-table decision: secret, kept (`isLeftAlone`), identity, readable-id and intercompany lists, `selectWipeableTables`, `assertWipeSafe` |
| `format.ts` | the `Manifest`, folder paths and names, `CompanyBackup` (`rows(table)` streams batches), `exportColumn` |
| `storage.ts` | all bucket I/O: `readBackup`, `listBackups`, asset copies |
| `dump.ts` | `writeCompanyBackup`: the export and both snapshots |
| `load.ts` | `bulkLoad` (the one load transaction), `wipeAndLoad`, `insertTables`, `assertLoadedInScope`, `resolveRestoreScope` |
| `remap.ts` | `scanBackup`, the closure preflight, `buildIdMaps`, `buildRowTransforms` |
| `reseed.ts` | the import's additive load: dropped tables it still needs, rows that collide with the target's |
| `scope.ts` | the scope filter, the tenant-leak guard `findExportScopeViolations`, exclusions, purge |
| `runs.ts` | the run lifecycle: markers, progress, failure, `resumeRun`, snapshot, keep and revert |

- Jobs: `company-export.ts`, `company-restore.ts` (`restoreCompanyFromBackup`, `keepCompanyRestore`, `revertCompanyRestore`), `company-import.ts`, `company-template.ts`.
- ERP: the Backups section of `settings.service.ts` (`requireBackupAccess`, `getCompanyBackups`, `unpackBackupArchive`); the summary areas in `settings.utils.ts`.

## Domain terms

- Backup — a folder `exports/<name>/` in the company's own bucket: table files of gzip NDJSON, `assets/`, and `manifest.json`, written last. No manifest means Incomplete.
- Kept tables — access and identity (`isLeftAlone`): a restore and an import keep the company's live memberships, people, roles, grants (`permission`) and invites. Secret tables (`SECRET_TABLES`) never travel.
- Own, foreign, reseed — an own restore keeps ids. A foreign restore or a reseed mints new ids and collapses every source user onto the importing one. Text and JSON under the source company's folder move with it, as do ids inside them.
- Run marker — one `externalIntegrationMapping` row per run. Its reads and writes throw: a marker read as absent makes a retry snapshot restored data over the real copy.
- Snapshot — `_pre-<run>-<runId>`, taken before a restore or template load, the only way back. Keep or revert deletes it.
- Scope violation — a NOT-NULL FK from the company's rows to another tenant's row. The export refuses: it is the one place that can see a cross-tenant leak. "Skip corrupted rows" and "Remove corrupted data" are the only bypasses.
- Verdict — Ready, Restorable with changes, Not restorable, Incomplete. It is computed against the live schema on every page load and never stored.
- Baseline — `packages/jobs/manifests/schema.json` on `main`: the column names of every exportable table, no rows. The pre-commit hook regenerates and stages it.
- What the drift check cannot see — the baseline holds column names only, so `db:check:backups` passes `SET NOT NULL` on an existing column, a type change, a new CHECK, UNIQUE or FK, and a removed enum value. A green check is not proof that an old backup restores.
- Onboarding seed — a demo template is not a backup import. It runs a dataset from `packages/database/src/datasets/` (`datasetForIndustry`). See `packages/database/src/datasets/docs/onboarding-company-templates.md`.

## Never

- Push `requireBackupsEntitlement` down into `writeCompanyBackup` or `wipeAndLoad`: onboarding templates call them directly on every edition.
- Load company data outside `bulkLoad`: it turns triggers off, then does what they would have done.
- Make "skip corrupted rows" or the purge the default, or exclude violating rows silently. Count rows per table, never per FK edge.
- Rename or drop a catalog table without a `TABLE_RENAMES` entry, or add a FK-less id column without listing it in `ID_REF_COLUMNS` (or `EMBEDDED_ID_COLUMNS` for ids inside text or JSON): no check finds that one.
- Change a `sync_create_*_group` or `sync_add_*_to_group` interceptor without the same change in `rebuildDerivedGroups`.
- `setval` a ledger `entryNumber` for one company: the serials are shared by all tenants.
- Add a scheduled job that deletes, re-checks or takes backups. A backup exists because a person took one, and stays until a person deletes it.
- Add a `TABLE_RENAMES` entry for a table no migration creates. A drop finding for such a table means the baseline came from a database with unmerged migrations.

## How it connects

- settings (erp) — the Backups page and its routes; every route takes `requireBackupAccess` and is scoped to the caller's company.
- @carbon/ee — `requireBackupsEntitlement`: the `BACKUPS` plan feature.
- @carbon/database — the datasets and their wipe; `canSetReplicationRole`.
- onboarding — `company-template.ts` applies a dataset and reverts through its snapshot; a new company can start from an uploaded backup (`company-import.ts`).
- billing — inactive-company cleanup deletes through `purgeCompany`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/jobs
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- `.ai/specs/implemented/2026-08-25-backup-durability.md`
- `.ai/specs/implemented/2026-09-01-skip-corrupted-rows-in-backups.md`
- Baseline contract: `packages/jobs/manifests/README.md`
- Module guides: `packages/jobs/AGENTS.md`, `apps/erp/app/modules/settings/AGENTS.md`
- A migration's backup steps: `.claude/rules/workflow-database-migration.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/company-backup-restore.md`, which loads for those files and points here.
