# Company Backup / Restore / Onboarding Seed

## Rules no test proves yet

- A foreign backup onto a company that shares its group refuses: it would replace the group's chart of accounts (`resolveRestoreScope`, `companyRestoreFunction`).
- The wipe deletes only `WHERE <scopeColumn> = <value>`; a null scope value is skipped (`wipeScopedData`).
- An unread or unwritten restore marker throws, so a retry cannot snapshot restored data over the pre-restore copy (`markRestoreFailed` and the marker reads).
- An asset is restored only under the target company's `{companyId}/` prefix (`restoreAssetsFromBackup`).
- The export, restore and import start functions require `requireBackupsEntitlement`; finalize and revert do not.

## Domain terms

- Own, foreign, reseed — an own restore keeps ids. A foreign restore or a reseed mints new ids and collapses every source user onto the importing one.
- Scope violation — a NOT-NULL FK from the company's rows to another tenant's row. The export refuses: it is the one place that can see a cross-tenant leak. "Skip corrupted rows" and "Remove corrupted data" are the only bypasses.
- What the drift check cannot see — the baseline holds column names only, so `db:check:backups` passes `SET NOT NULL` on an existing column, a type change, a new CHECK, UNIQUE or FK, and a removed enum value. A green check is not proof that an old backup restores; whether old rows fit is a data question.
- Onboarding seed — a demo template is not a backup import. It runs a dataset from `packages/database/src/datasets/` (`datasetForIndustry`). See `packages/database/src/datasets/docs/onboarding-company-templates.md`.

## Never

- Push `requireBackupsEntitlement` down into `buildCompanyBackup` or `wipeAndLoad`: onboarding templates call them directly on every edition.
- Make "skip corrupted rows" or the purge the default, or exclude violating rows silently. Count rows per table, never per FK edge.
- Rename or drop a catalog table without a `TABLE_RENAMES` entry, or add a FK-less id column without listing it in `ID_REF_COLUMNS`: no check finds that one.
- Change a `sync_create_*_group` or `sync_add_*_to_group` interceptor without the same change in `rebuildDerivedGroups`.
- `setval` a ledger `entryNumber` for one company: the serials are shared by all tenants.
- Add a scheduled job that deletes, re-checks or takes backups. A backup exists because a person took one, and stays until a person deletes it.
- Add a `TABLE_RENAMES` entry for a table no migration creates. A drop finding for such a table means the baseline came from a database with unmerged migrations.

## How it connects

- settings (erp) — the Backups page and its routes; every route is gated by `canManageBackups` and scoped to the caller's company.
