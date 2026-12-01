# Company Backup / Restore / Onboarding Seed

A company's logical backup, the in-place restore with its snapshot and revert, the
import into a new company, and the drift check that keeps old backups restorable.
All are Inngest jobs in `packages/jobs`.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# Catalog, transforms, closure, renames, scope, the baseline, company purge
cd packages/jobs && pnpm exec vitest list src/backups src/scripts/backup-baseline \
  src/inngest/functions/tasks/company-backup src/inngest/functions/scheduled/purge-company
# Database: scope guard and purge, derived groups, company deletion
cd e2e && pnpm exec vitest list database/platform/backup-scope \
  database/platform/rebuild-derived-groups database/platform/purge-company
# The pre-restore screen's states
cd apps/erp && pnpm exec vitest list app/modules/settings/ui/Backups
```

Write a title as the rule ("an in-place restore neither wipes nor reloads the
company's grants"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A foreign backup onto a company that shares its group refuses: it would replace
  the group's chart of accounts (`resolveRestoreScope`, `companyRestoreFunction`).
- The wipe deletes only `WHERE <scopeColumn> = <value>`; a null scope value is
  skipped (`wipeScopedData`).
- No table the restore keeps has a NOT-NULL FK into a wiped table (`assertWipeSafe`).
- An unread or unwritten restore marker throws, so a retry cannot snapshot restored
  data over the pre-restore copy (`markRestoreFailed` and the marker reads).
- An asset is restored only under the target company's `{companyId}/` prefix
  (`restoreAssetsFromBackup`).
- After a load, the company's cached claims and API-key records are cleared
  (`clearCompanyAccessCaches`).
- The export, restore and import start functions require `requireBackupsEntitlement`;
  finalize and revert do not.
- A scope-violation failure is not retried (`NonRetriableError` in both jobs).

## Where to start reading

- The catalog and compatibility: `getCompanyTableCatalog`,
  `reportBackupCompatibility`, `assertBackupImportable`
  (`packages/jobs/src/backups/schema.ts`).
- Export: `buildCompanyBackup`, `writeBackupManifest` (`company-backup.ts`).
- Restore: **`wipeAndLoad`**, `resolveRestoreScope` (`company-restore.ts`). It has two
  more callers: `company-template.ts` and `purgeCompany`.
- Id remapping: `buildIdMaps`, `buildRowTransforms`
  (`company-backup.transforms.ts`).
- The tenant-leak guard: `findExportScopeViolations` (`src/backups/scope.ts`).
- ERP gate and list: `canManageBackups`, `getCompanyBackups` (`settings.service.ts`).

## Domain terms

- **Backup** — a folder `exports/<name>/` in the company's own bucket: one
  `tables/<table>.ndjson.gz` per non-empty table, `assets/`, and `manifest.json`,
  written last. No manifest means Incomplete.
- **Catalog** — every public table with a `companyId` or `companyGroupId`, read from
  `information_schema`. `companyId` wins when a table has both.
- **Kept tables** — access and identity (`IN_PLACE_SKIPPED_TABLES`): a restore keeps
  the company's live grants, people and keys. **Secret tables** (`SECRET_TABLES`)
  never travel.
- **Own, foreign, reseed** — an own restore keeps ids. A foreign restore or a reseed
  mints new ids and collapses every source user onto the importing one.
- **Scope violation** — a NOT-NULL FK from the company's rows to another tenant's
  row. The export refuses: it is the one place that can see a cross-tenant leak.
  "Skip corrupted rows" and "Remove corrupted data" are the only bypasses.
- **Verdict** — Ready, Restorable with changes, Not restorable, Incomplete. It is
  computed against the live schema on every page load and never stored.
- **Baseline** — `packages/jobs/manifests/schema.json` on `main`: the column names
  of every exportable table, no rows. The pre-commit hook regenerates and stages it.
- **What the drift check cannot see** — the baseline holds column names only, so
  `db:check:backups` passes `SET NOT NULL` on an existing column, a type change, a new
  CHECK, UNIQUE or FK, and a removed enum value. A green check is not proof that an
  old backup restores; whether old rows fit is a data question.
- **Onboarding seed** — a demo template is not a backup import. It runs a dataset
  from `packages/database/src/datasets/` (`datasetForIndustry`). See
  `packages/database/src/datasets/docs/onboarding-company-templates.md`.

## Never

- Push `requireBackupsEntitlement` down into `buildCompanyBackup` or `wipeAndLoad`:
  onboarding templates call them directly on every edition.
- Make "skip corrupted rows" or the purge the default, or exclude violating rows
  silently. Count rows per table, never per FK edge.
- Rename or drop a catalog table without a `TABLE_RENAMES` entry, or add a FK-less
  id column without listing it in `ID_REF_COLUMNS`: no check finds that one.
- Change a `sync_create_*_group` or `sync_add_*_to_group` interceptor without the
  same change in `rebuildDerivedGroups`.
- `setval` a ledger `entryNumber` for one company: the serials are shared by all
  tenants.
- Add a scheduled job that deletes, re-checks or takes backups. A backup exists
  because a person took one, and stays until a person deletes it.
- Add a `TABLE_RENAMES` entry for a table no migration creates. A drop finding for such a table means the baseline
  came from a database with unmerged migrations.

## How it connects

- **settings (erp)** — the Backups page and its routes; every route is gated by
  `canManageBackups` and scoped to the caller's company.
- **@carbon/ee** — `requireBackupsEntitlement`: the `BACKUPS` plan feature.
- **@carbon/database** — the datasets and their wipe; `canSetReplicationRole`.
- **onboarding** — `company-template.ts` applies a dataset and reverts through
  `wipeAndLoad`.
- **billing** — inactive-company cleanup deletes through `purgeCompany`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/jobs
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- `.ai/specs/2026-08-25-backup-durability.md`
- `.ai/specs/2026-09-01-skip-corrupted-rows-in-backups.md`
- Baseline contract: `packages/jobs/manifests/README.md`
- Module guides: `packages/jobs/AGENTS.md`, `apps/erp/app/modules/settings/AGENTS.md`
- A migration's backup steps: `.claude/rules/workflow-database-migration.md`

## Code outside this folder

Nothing loads this guide for these files.

- `packages/jobs/src/inngest/functions/tasks/company-backup.ts`
- `packages/jobs/src/inngest/functions/tasks/company-export.ts`
- `packages/jobs/src/inngest/functions/tasks/company-import.ts`
- `packages/jobs/src/inngest/functions/tasks/company-restore.ts`
- `apps/erp/app/modules/settings/backups.service.ts`
- `apps/erp/app/modules/settings/settings.service.ts`
- `apps/erp/app/modules/settings/ui/Backups/**`
- `apps/erp/app/routes/x+/settings+/backups.tsx`
- `apps/erp/app/routes/api+/settings.backup-summary.ts`
- `apps/erp/app/routes/api+/settings.backup-restore-status.$restoreRunId.ts`
- `apps/erp/app/services/onboarding.server.ts`
- `packages/jobs/src/scripts/check-backups.ts`
- `packages/jobs/manifests/**`
