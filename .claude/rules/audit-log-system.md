---
paths:
  - packages/ee/src/audit/audit.ts
  - packages/database/src/audit.config.ts
  - packages/database/src/audit.types.ts
  - packages/jobs/src/inngest/functions/events/audit.ts
  - packages/jobs/src/inngest/functions/scheduled/audit-archive.ts
  - apps/erp/app/components/AuditLog/**
---

# Audit Log System

A per-company, append-only change log of key business records. Each company's
rows are in its own `auditLog_{companyId}` table, written by the AUDIT event
handler, read only through RPCs, and archived after 30 days. A change to any
table of a record is filed under that record (the entity).

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# The handler: diffs and foreign-key snapshots
cd packages/jobs && pnpm exec vitest list src/inngest/functions/events/diff src/inngest/functions/events/fk-snapshots
# The history drawer's download rows
cd apps/erp && pnpm exec vitest list app/components/AuditLog
# First writes, append-only tables, retries. Every pull request
cd e2e && pnpm exec vitest list database/platform/audit-log-writes
```

- A company's first write runs no policy or trigger DDL:
  `e2e/database/sql/audit-log-no-ddl-on-write.test.sql`.

Write a title as the rule ("two first writes of a company at once both land"),
never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- Every read RPC asks `assert_audit_log_access` for View on Audit Logs in that
  company; the check applies to the `anon` and `authenticated` roles only.
- Under `CONTROLLED_ENVIRONMENT` audit is on from company creation, the settings
  loader turns it on for a company that lacks it, and `disableCompanyAuditLog`
  refuses.
- The nightly `audit-log-archive` job (`auditArchiveFunction`) uploads rows older
  than `retentionDays` to the company's own bucket, records an `auditLogArchive`
  row, then deletes them.
- A child row whose `entityIdColumn` is a list is logged once per distinct
  parent it names.
- A full history download stops at 10,000 entries and says it was truncated
  (`apps/erp/app/routes/api+/audit-log.ts`).

## Where to start reading

- What is audited: `auditConfig` (`packages/database/src/audit.config.ts`).
- The writer: `auditFunction` (`packages/jobs/src/inngest/functions/events/audit.ts`),
  then `writeCompanyAudit`.
- The commercial API: `packages/ee/src/audit/audit.ts` (`enableAuditLog`,
  `getEntityAuditLog`, `insertAuditLogEntries`, `syncAuditSubscriptions`).
- The SQL, one file each in `packages/database/src/event-system/functions/`:
  `create_audit_log_table.sql`, `insert_audit_log_batch.sql`,
  `prevent_audit_log_mutation.sql`.
- The UI: `AuditLogFeed` and `ChangeRow` (`apps/erp/app/components/AuditLog/AuditLogDrawer.tsx`).

## Domain terms

- **Entity** — the business record a change rolls up to, keyed in
  `auditConfig.entities`. Keys are not always table names (`salesQuote`,
  `productionJob`).
- **Table role** — `root` (its id is the entity id), `extension` (1:1, INSERT not
  logged), a child with `entityIdColumn`, or `resolve` through a junction.
- **`tableName` and `recordId`** — the raw table and row a change came from;
  they differ from `entityType` and `entityId` for a child.
- **Actor** — `auth.uid()` at write time. On a direct Kysely connection it is
  null, so the handler falls back to the row's `updatedBy`, then `createdBy`. A
  write that stamps neither logs as "System".
- **Snapshot** — the display value of a foreign key frozen into the diff, so a
  later rename does not rewrite history. Targets come from `fkDisplayRegistry`,
  one-hop targets from `fkDisplayHops`, and a column with no foreign key in the
  schema needs a per-table `snapshotFields` override.
- **Append-only** — UPDATE is always refused; DELETE only inside the archive
  path, which sets `app.audit_archiving` for its transaction.
- **Opt-in** — `company.auditLogEnabled`, a commercial entitlement, except under
  `CONTROLLED_ENVIRONMENT` (ITAR/CUI), where it is mandatory.
- **Archive path** — the job writes
  `{companyId}/audit-logs/{year}/{month}/{YYYY-MM-DD}.jsonl.gz`; it does not use
  `auditConfig.archivePath`.

## Never

- Write an audit row directly. Use the event pipeline, or `insertAuditLogEntries`
  for entries a service function writes itself.
- Run CREATE POLICY, DROP POLICY or DROP TRIGGER, even `IF EXISTS`, in the path
  of a company's first write. Supabase's hook locks its own tables for each one,
  and concurrent traffic deadlocked.
- Replace the `assert_audit_log_access` guard with `REVOKE EXECUTE`. Calling a
  function without EXECUTE as an API role crashes the backend.
- Take `ipAddress` or `userAgent` from an operation's input; they come from
  `ctx.origin`.
- Render `change.old` or `change.new` raw. Use `ChangeRow`, or foreign keys show
  as bare ids.

## How it connects

- **event system** — an audited table needs `events: true` in
  `packages/database/src/event-system/attachments.ts` and an AUDIT subscription
  (`syncAuditSubscriptions` adds one for entities added after enable). The
  skipped columns must equal `auditConfig.skipFields` (`event-ignored-columns`).
- **settings** — `apps/erp/app/routes/x+/settings+/audit-logs.tsx` (switch,
  archives) and `audit-logs.details.tsx` (the global table).
- **documents** — the Activity tab of `DocumentSidebar` renders `AuditLogFeed`;
  it is hidden without View on Audit Logs.
- **workflow matcher** — reuses the same differ (`computeDiff`).

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/jobs
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Module guide: `apps/erp/app/modules/settings/AGENTS.md`
- The audit SQL functions are managed files: `.claude/rules/authz-manifest.md`
