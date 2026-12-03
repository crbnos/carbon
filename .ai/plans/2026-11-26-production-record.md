# Production Record — implementation plan

**Spec / source:** `.ai/specs/2026-11-26-production-record.md` (Approved). Research: `.ai/research/2026-11-26-production-record.md`.
**Closest sibling:** `projectBaseline` (a frozen JSONB snapshot with `formatVersion` and a per-parent version number). The UI copies the Job sub-pages (`$jobId.quantities.tsx`, `JobEstimatesVsActuals.tsx`).
**Branch:** feat/production-record

> **Changed after review (2026-11-26).** The code differs from the task steps below in 4 places. The spec and the code are the source of truth.
>
> 1. Untracked usage (Task "loader"): the loader does not group `itemLedger` by `documentLineId`. A stocked (Inventory) item is the net `itemLedger` Job Consumption per item over the whole job. Its step comes from the job's material line when all its lines share one operation. A Non-Inventory item is `jobMaterial.quantityIssued`.
> 2. Confirm takes `jobId`, `recordId` and `snapshotHash`, in the validator, the service function input and the route action. `recordId` and `snapshotHash` are `z.string().min(1)`.
> 3. Confirm locks the `job` row, then reads the record `FOR UPDATE` by `id`, `jobId` and `companyId`. It refuses a hash that differs from the sent `snapshotHash`. The final UPDATE also requires that hash. There is no unlocked first read.
> 4. The page shows Confirm only when the version on screen is Reviewed, and sends that version's id and hash.
>
> **Changes after review (2026-11-30 and 2026-12-01).** The spec changelog has the detail.
>
> 1. Custom fields: the header lists the Job's custom fields. The loader resolves a user, customer or supplier id to its name.
> 2. Heading: `companySettings.productionRecordTitle` and `productionRecordSubtitle` set the PDF heading (`20261202122501_production-record.sql`). The PDF route reads them at print time; they are not in the snapshot or its hash.
> 3. Equipment: a step lists the work centers of its production events only. Tools are gone.
> 4. Closed jobs: Review opens on a Completed or a Closed Job.
> 5. Scrap index: `20261202122501_production-record.sql` adds an index for the loader's scrap read.
> 6. Tests in CI: the live tests are in `tests/integration/production/` (`production-record-lock.test.ts`, `production-record-review-concurrency.test.ts`, `production-record-scrap.test.ts`). The Database tests workflow runs them.
> 7. Unplanned return: a return with no material picked draws down the job's lines (`drawDownUnplannedReturn`, `inventory.service.ts`) and adds no line. Spec decision 20.
> 8. Superseded versions: the PDF footer, a line under the title and a page banner name the version that replaced it (`supersededBy` from `getProductionRecord`).
> 9. One loader: callers use `loadProductionRecord` (record and hash). Both snapshot writes spread `productionRecordSnapshotColumns`.

## Progress

- [x] Task 1: Create the `productionRecord` migration
- [x] Task 2: Add the authz rule and the page table entry
- [x] Task 3: Add the `check_production_record_lock` interceptor
- [x] Task 4: Apply the migration, regenerate types, ship the RLS migration
- [x] Task 5: Prove the interceptor with a live database test
- [x] Task 6: Check that backups still restore
- [x] Task 7: Add the status colour map
- [x] Task 8: Write the pure record builder in `@carbon/database`
- [x] Task 9: Write the record loader and the hash in `@carbon/database`
- [x] Task 10: Add the building blocks, the validator and the wire tests in the ERP
- [x] Task 11: Add the three service functions and the gate test
- [x] Task 12: Add the path helpers and the Job view-menu entry
- [x] Task 13: Build the Production Record page
- [x] Task 14: Build the PDF component
- [x] Task 15: Add the PDF route
- [x] Task 16: Add the CSV and JSON routes
- [x] Task 17: Seed one Confirmed record in each demo dataset
- [x] Task 18: Write the docs page and update the AGENTS.md files
- [x] Task 19: Fill the translations (main agent)
- [ ] Task 20: Run the heavy checks and the browser test (main agent). Open: the heavy checks and the browser test have not run on the final code.

## Dependencies

| Task | Needs | Can run in parallel with |
|---|---|---|
| 1, 2, 3 | none | each other, 7, 8 |
| 4 | 1, 2, 3 | 7, 8 |
| 5, 6 | 4 | each other, 9, 12, 14 |
| 7 | none | 1–6, 8 |
| 8 | none | 1–7 |
| 9 | 4, 8 | 5, 6, 12, 14 |
| 10 | 9 | 12, 14, 17 |
| 11 | 10 | 12, 14, 17 |
| 12 | none (path helpers only) | 1–11 |
| 13 | 7, 11, 12 | 14, 15, 16, 17 |
| 14 | 8 | 9–13 |
| 15 | 11, 12, 14 | 13, 16, 17 |
| 16 | 11, 12 | 13, 15, 17 |
| 17 | 4, 9 | 10–16 |
| 18 | 13 | 15, 16, 17 |
| 19 | 13 | 18 |
| 20 | every other task | none |

Rules for every task:

- 🛑 A subagent never runs the `erp` typecheck, raw `tsc` in `apps/erp`, `pnpm generate:mcp` or `pnpm check:manifest`. Only Task 20 runs them, in the main agent.
- Start every new source file with its SPDX header. Run `pnpm --filter @carbon/checks license-headers <new files>` after you create them. Expected: the command exits 0 and lists the files it fixed.
- Run `pnpm exec biome check <changed files>` before you finish a task. Expected: no error-severity finding in the changed files (pre-existing warnings are allowed).
- Do not commit. The user commits.

## Design decisions made in this plan

| # | Decision | Why |
|---|---|---|
| P1 | The pure builder, its types, `canonicalJson` and the CSV row builder live in `packages/database/src/production-record.ts` (subpath `@carbon/database/production-record`). The Kysely loader and the SHA-256 hash live in `packages/database/src/production-record-reads.ts` (subpath `@carbon/database/production-record-reads`, server-only). | The demo datasets must write a Confirmed snapshot whose hash equals what the ERP builds live; otherwise every demo page shows "The Job changed". `packages/database` cannot import `apps/erp` (`.claude/rules/onboarding-company-templates.md:169-170`). Precedents: `project-plan.ts` (`toPlanSnapshot`, shared by the ERP and tier 09) and the `accounting-cutover` / `accounting-cutover-reads` split (client-safe vs server-only). |
| P2 | The ERP calls the shared loader and builder from `production.server.ts` and `production.service.ts`. The ERP building blocks hold the version rows, the review transaction and the confirm transaction. | Same as how the ERP uses `@carbon/database/quality`. |
| P3 | Quantities in the snapshot are plain numbers rounded with `round` (`packages/database/src/precision.ts:26`). Dates are `YYYY-MM-DD` strings in the company time zone. The UI, PDF and CSV format them at render time. | A locale-formatted string in the snapshot would make the hash depend on the reader's locale. The snapshot still holds no row ids (spec decision 16). |
| P4 | Every `REFERENCES "user"("id")` in the migration states `ON DELETE RESTRICT`. This is the only change to the spec's SQL. | The `no-foreign-key-without-on-delete` check (`packages/checks/src/conformance/no-foreign-key-without-on-delete.ts`, cutoff `20261120052902`) fails a new migration with a bare `REFERENCES`. `RESTRICT` keeps today's behaviour (NO ACTION). |
| P5 | The interceptor steps aside when `app.dataset_apply = 'true'` or `app.backup_load = 'on'`. | A dataset re-apply (`datasets/index.ts:142`, then `wipe.ts`) deletes the rows and nulls `previousRecordId`. A company restore sets `app.backup_load` (`packages/jobs/src/inngest/functions/tasks/company-restore.ts:160`). Both are maintenance of the whole company, not edits of a record. Every other system write is still refused. If the spec owner rejects this, STOP and report. |
| P6 | `getProductionRecord` takes an optional `version` (a number or `"live"`). With no `version`, it returns the Reviewed version when one exists, else the live record. | Lifecycle step 1: the live record shows only while no version waits for confirmation. One read serves the page, the PDF, the CSV and the JSON. |
| P7 | The Review and Confirm buttons sit in a toolbar at the top of the record page, not in `JobHeader`. | `JobHeader` is shared by every Job sub-page. |
| P8 | The generated RLS migration is named `production-record-rls`. | Precedent: `20261109200419_inspection-plan-parameters-rls.sql`. |

---

## Task 1: Create the `productionRecord` migration

**Depends on:** none
**Files:**
- Create: `packages/database/supabase/migrations/<timestamp>_production-record.sql` (made by the command below)
- Copy from (precedent): `packages/database/supabase/migrations/20261117120000_job-material-scrap.sql` (file shape: `SET lock_timeout`, `ENABLE ROW LEVEL SECURITY`, `NOTIFY pgrst`), `packages/database/supabase/migrations/20261110175010_job-corrections.sql` (an FK to `job`)

**Steps:**
1. Read `20240909194622_jobs.sql:127-158`. Confirm that `job` has `CONSTRAINT "job_pkey" PRIMARY KEY ("id")`. If the primary key is not the single column `"id"`, STOP and report.
2. Run `pnpm db:migrate:new production-record`.
3. Look at the new file name. If its HHMMSS part is `000000`, rename the file and change HHMMSS to a random value (for example `20261126143917`). Keep the date part.
4. Write this SQL into the file, exactly:

```sql
-- Production Record: a frozen, numbered copy of one Job's production history.
-- Only service functions write it (Kysely). check_production_record_lock
-- (event-system handler) keeps Confirmed and Superseded versions unchanged.
SET lock_timeout = '5s';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'productionRecordStatus') THEN
    CREATE TYPE "productionRecordStatus" AS ENUM ('Reviewed', 'Confirmed', 'Superseded');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "productionRecord" (
  "id" TEXT NOT NULL DEFAULT id('prec'),
  "companyId" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "status" "productionRecordStatus" NOT NULL DEFAULT 'Reviewed',
  "formatVersion" INTEGER NOT NULL DEFAULT 1,
  "snapshot" JSONB NOT NULL,
  "snapshotHash" TEXT NOT NULL,
  "correctionReason" TEXT,
  "previousRecordId" TEXT,
  "reviewedBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "reviewedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
  "confirmedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "confirmedAt" TIMESTAMP WITH TIME ZONE,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  PRIMARY KEY ("id", "companyId"),
  FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE,
  -- NO ACTION is checked at the end of the statement: a Job with a record
  -- cannot be deleted, but a company delete cascades through both tables.
  FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE NO ACTION,
  FOREIGN KEY ("previousRecordId", "companyId") REFERENCES "productionRecord"("id", "companyId") ON DELETE NO ACTION,
  CONSTRAINT "productionRecord_jobId_version_key" UNIQUE ("jobId", "version", "companyId"),
  CONSTRAINT "productionRecord_correction_check"
    CHECK ("version" = 1 OR "correctionReason" IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS "productionRecord_companyId_idx"
  ON "productionRecord" ("companyId");
CREATE INDEX IF NOT EXISTS "productionRecord_jobId_idx"
  ON "productionRecord" ("jobId");
CREATE INDEX IF NOT EXISTS "productionRecord_previousRecordId_idx"
  ON "productionRecord" ("previousRecordId", "companyId") WHERE "previousRecordId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "productionRecord_reviewedBy_idx"
  ON "productionRecord" ("reviewedBy");
CREATE INDEX IF NOT EXISTS "productionRecord_confirmedBy_idx"
  ON "productionRecord" ("confirmedBy") WHERE "confirmedBy" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "productionRecord_createdBy_idx"
  ON "productionRecord" ("createdBy");
CREATE INDEX IF NOT EXISTS "productionRecord_updatedBy_idx"
  ON "productionRecord" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

-- At most one version per Job waits for confirmation.
CREATE UNIQUE INDEX IF NOT EXISTS "productionRecord_oneReviewedPerJob_idx"
  ON "productionRecord" ("jobId", "companyId") WHERE "status" = 'Reviewed';

ALTER TABLE "public"."productionRecord" ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';

RESET lock_timeout;
```

5. Do not add a policy, a trigger or a function to this file. Task 2 and Task 3 own them.

**Verify:**
```bash
pnpm --filter @carbon/checks exec vitest run src/run.test.ts
# Expected: the test passes. No finding for migration-replay-safe, no-foreign-key-without-on-delete or no-authz-ddl-in-migrations on the new file.
```

**Out of scope:** policies, the interceptor, a view, any change to `job`.

---

## Task 2: Add the authz rule and the page table entry

**Depends on:** none
**Files:**
- Modify: `packages/database/src/authz/manifest.ts` — add the `productionRecord` rule
- Modify: `packages/database/src/access/pages/production.ts` — add `"productionRecord"` to the `production.jobs` page `tables`
- Copy from (precedent): `jobMaterialScrap` in `packages/database/src/authz/manifest.ts:874-875`

**Steps:**
1. In `manifest.ts`, find the line `productionQuantity: company({ read: "employee" }),`. Add these lines directly below it:

```ts
  // Written only by the production record service functions (system connection).
  productionRecord: company({
    read: "employee",
    create: false,
    update: false,
    delete: false
  }),
```

2. In `production.ts`, find `"productionQuantity",` inside the `production.jobs` `tables` array. Add `"productionRecord",` on the next line.
3. Do not touch any other page.

**Verify:**
```bash
pnpm --filter @carbon/database exec vitest run src/access
# Expected: all tests pass (registry.test.ts checks each table is on exactly one page).
```

**Out of scope:** `pnpm db:migrate` and `authz migration` (Task 4).

---

## Task 3: Add the `check_production_record_lock` interceptor

**Depends on:** none
**Files:**
- Create: `packages/database/src/event-system/handlers/check_production_record_lock.sql`
- Modify: `packages/database/src/event-system/attachments.ts` — add the `productionRecord` entry
- Copy from (precedent): `packages/database/src/event-system/handlers/check_workflow_version_lock.sql` (shape), `packages/database/src/event-system/handlers/prevent_posted_sales_invoice_deletion.sql` (the company deletion check)

**Steps:**
1. Read both precedent files. Note how `prevent_posted_sales_invoice_deletion.sql` returns when the company row is gone. That is how a company deletion passes (`.claude/rules/inspection-system.md:555-558`).
2. Create `check_production_record_lock.sql` with this SQL, exactly. It is SECURITY INVOKER (no `SECURITY DEFINER`), as `.claude/rules/event-system.md:61` requires. It raises a plain `RAISE` so the API shows the text.

```sql
CREATE OR REPLACE FUNCTION public.check_production_record_lock(p_table text, p_operation text, p_new jsonb, p_old jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  -- A demo dataset re-apply and a company restore clear and reload the whole
  -- company under these flags. Every other write is checked, system writes too.
  IF current_setting('app.dataset_apply', true) = 'true'
     OR current_setting('app.backup_load', true) = 'on' THEN
    RETURN;
  END IF;

  IF p_operation = 'INSERT' THEN
    RETURN;
  END IF;

  IF (p_old->>'status') IS NULL OR (p_old->>'status') NOT IN ('Confirmed', 'Superseded') THEN
    RETURN;
  END IF;

  IF p_operation = 'DELETE' THEN
    -- Inside a company delete's cascade the company row is already gone.
    IF NOT EXISTS (SELECT 1 FROM "company" WHERE id = (p_old->>'companyId')) THEN
      RETURN;
    END IF;
    RAISE EXCEPTION 'A confirmed production record cannot be deleted.';
  END IF;

  -- The only change allowed: a Confirmed version becomes Superseded when the
  -- next version is confirmed.
  IF (p_old->>'status') = 'Confirmed'
     AND (p_new->>'status') = 'Superseded'
     AND (p_new - 'status' - 'updatedBy' - 'updatedAt')
         IS NOT DISTINCT FROM (p_old - 'status' - 'updatedBy' - 'updatedAt') THEN
    RETURN;
  END IF;

  RAISE EXCEPTION 'A confirmed production record cannot be changed. Review the Job again to make a new version.';
END;
$function$;
```

3. In `attachments.ts`, find the `productionQuantity: { … }` entry (it ends with `statement: ["broadcast_table_changes"]` and `},`). Add this entry directly after it:

```ts
  productionRecord: { before: ["check_production_record_lock"] },
```

4. Do not add the function to a migration. `authz sync` applies it and `authz migration` ships it (`.claude/rules/authz-manifest.md:192-198`).

**Verify:**
```bash
pnpm --filter @carbon/database exec vitest run src/event-system
# Expected: all tests pass. If a test validates handler file names, it accepts check_production_record_lock.sql.
```

**Out of scope:** `events: true` or a broadcast for this table; the counts of handlers in `.claude/rules/authz-manifest.md` (already stale).

---

## Task 4: Apply the migration, regenerate types, ship the RLS migration

**Depends on:** 1, 2, 3
**Files:**
- Modify (generated): `packages/database/src/types.ts`, `packages/database/src/constants.ts` (by `pnpm db:migrate`)
- Create (generated): `packages/database/supabase/migrations/<timestamp>_production-record-rls.sql` (by `authz migration`)

**Steps:**
1. 🛑 The local stack must run (`crbn up`). If `pnpm db:migrate` says the database is unreachable, STOP and ask the user to start it. Never rebuild the database.
2. Run `pnpm db:migrate`. It applies the migration, then runs `pnpm db:types` (types regeneration), then `authz sync` (`packages/dev/src/services/migrations.ts:258-293`). There is no separate `generate:types` step to run.
3. Run `pnpm --filter @carbon/database authz migration production-record-rls`. It writes one generated migration with the `productionRecord` policies, the `check_production_record_lock` function and its `set_event_triggers` call.
4. Do not edit the generated migration by hand.

**Verify:**
```bash
grep -n "productionRecord: {" packages/database/src/types.ts && grep -n '"productionRecordStatus"\|productionRecordStatus:' packages/database/src/types.ts | head -3
# Expected: the table and the enum are in the generated types.
pnpm --filter @carbon/database authz check
# Expected: exit code 0 (no drift).
pnpm --filter @carbon/database exec vitest run src/authz
# Expected: all tests pass, including migration.test.ts.
```

**Out of scope:** any TypeScript that reads the table (later tasks).

---

## Task 5: Prove the interceptor with a live database test

**Depends on:** 4
**Files:**
- Create: `tests/integration/production/production-record-lock.test.ts` (it moved there from `packages/database`, so CI runs it)
- Copy from (precedent): `packages/database/src/units-of-measure-unique-code.test.ts` (company fixture, `describe.skipIf(!url)`), `packages/database/src/machine-time.test.ts:100-130` (fixtures inserted under `session_replication_role = replica`)

**Steps:**
1. Read both precedent files.
2. Create the test file. Use `pg` `Client` and `SUPABASE_DB_URL`, as the precedent does. Every case runs in one transaction that `afterEach` rolls back.
3. Write a `seed(status)` helper with these statements, in order:
   1. `BEGIN`.
   2. Insert a company: `INSERT INTO company (id, name, "countryCode", "baseCurrencyCode", timezone) VALUES ($1, $1, 'NO', 'NOK', 'UTC')` with `companyId = prectest-<random 8>`.
   3. `SET LOCAL session_replication_role = replica` (FKs and triggers off, so no job is needed).
   4. Insert one row: `INSERT INTO "productionRecord" (id, "companyId", "jobId", version, status, snapshot, "snapshotHash", "reviewedBy", "reviewedAt", "createdBy") VALUES ($1, $2, 'job-x', 1, $3, '{"formatVersion":1}', 'h1', 'system', NOW(), 'system')`.
   5. `SET LOCAL session_replication_role = origin` (the interceptor fires again).
4. Write an `attempt(sql, params)` helper. It runs `SAVEPOINT attempt`, then the statement. On success it runs `RELEASE SAVEPOINT attempt` and returns null. On error it runs `ROLLBACK TO SAVEPOINT attempt` and returns the error.
5. Write these 9 cases:

| # | Seed status | Statement | Expected |
|---|---|---|---|
| 1 | Confirmed | `UPDATE "productionRecord" SET snapshot = '{}' WHERE id = $1` | error message contains `cannot be changed` |
| 2 | Confirmed | `UPDATE … SET status = 'Superseded', "updatedBy" = 'system', "updatedAt" = NOW() WHERE id = $1` | null |
| 3 | Confirmed | `UPDATE … SET status = 'Superseded', snapshot = '{}' WHERE id = $1` | error contains `cannot be changed` |
| 4 | Superseded | `UPDATE … SET "updatedAt" = NOW() WHERE id = $1` | error contains `cannot be changed` |
| 5 | Confirmed | `DELETE FROM "productionRecord" WHERE id = $1` | error contains `cannot be deleted` |
| 6 | Reviewed | `UPDATE … SET snapshot = '{}' WHERE id = $1`, then `DELETE … WHERE id = $1` | both null |
| 7 | Confirmed | `DELETE FROM company WHERE id = $1` (the company id) | null |
| 8 | Confirmed | `SET LOCAL "app.dataset_apply" = 'true'`, then `DELETE FROM "productionRecord" WHERE id = $1` | null |
| 9 | Reviewed | under `replica`, insert a second row: same `jobId`, `version` 2, status `Reviewed`, `correctionReason` `'x'` | error `code` is `23505` (the partial unique index) |

6. If case 7 fails because another table's trigger refuses the company delete, STOP and report. Do not change other handlers.

**Verify:**
```bash
export SUPABASE_DB_URL=$(grep -E '^(SUPABASE_DB_URL|DATABASE_URL)=' .env.local | head -1 | cut -d= -f2-)
SUPABASE_DB_URL=… pnpm --filter @carbon/e2e exec vitest run database/production/production-record-lock.test.ts
# Expected: 9 passed, 0 skipped. If the run shows "skipped", SUPABASE_DB_URL is empty: STOP and report.
```

**Out of scope:** an ERP database test; a `.test.sql` file.

---

## Task 6: Check that backups still restore

**Depends on:** 4
**Files:**
- Modify (generated, only with `--stage`): `packages/jobs/manifests/schema.json`
- Read: `packages/jobs/src/backups/schema.ts:265-276`, `packages/jobs/src/backups/id-refs.ts:31-36`

**Steps:**
1. Read `id-refs.ts:31-36`. A column that holds a tenant row id with no FK must be listed there. `productionRecord` has a real FK on every id column (`jobId`, `previousRecordId`, `companyId`, the user columns). So it needs no `ID_REF_COLUMNS` entry.
2. Read `schema.ts:265-276`. The catalog finds every table with a `companyId` column, so the table needs no registration.
3. The snapshot holds display values only (Task 8), so a restore into another company needs no rewrite.
4. Run the check. The pre-commit hook regenerates `schema.json` with `--stage`; do not hand-edit it.

**Verify:**
```bash
pnpm db:check:backups
# Expected: success; no refusal that names productionRecord.
```

**Out of scope:** `id-refs.ts` edits; restore code.

---

## Task 7: Add the status colour map

**Depends on:** none
**Files:**
- Modify: `packages/utils/src/status-colors.ts` — add `PRODUCTION_RECORD_STATUS_COLOR_MAP` and register it in `statusColorMaps`
- Copy from (precedent): `ASSEMBLY_INSTRUCTION_STATUS_COLOR_MAP` in the same file

**Steps:**
1. After `JOB_OPERATION_STATUS_COLOR_MAP`, add:

```ts
/* productionRecord statuses (ProductionRecordStatus.tsx): a version waiting for
 * confirmation is yellow, the confirmed version green, an older version gray. */
export const PRODUCTION_RECORD_STATUS_COLOR_MAP = {
  Reviewed: "yellow",
  Confirmed: "green",
  Superseded: "gray"
} as const satisfies Record<string, StatusColor>;
```

2. In `export const statusColorMaps = {`, add `productionRecord: PRODUCTION_RECORD_STATUS_COLOR_MAP,` next to `jobOperation: JOB_OPERATION_STATUS_COLOR_MAP,`.

**Verify:**
```bash
pnpm --filter @carbon/utils test
# Expected: all tests pass.
```

**Out of scope:** the ERP component (Task 13).

---

## Task 8: Write the pure record builder in `@carbon/database`

**Depends on:** none
**Files:**
- Create: `packages/database/src/production-record.ts`
- Create: `packages/database/src/production-record.test.ts`
- Modify: `packages/database/package.json` — add `"./production-record": "./src/production-record.ts"` to `exports`, after `"./project-plan"`
- Copy from (precedent): `packages/database/src/project-plan.ts` (a shared pure snapshot module, its header comment)

**Steps:**
1. Write the header comment: the file holds the shape of `productionRecord.snapshot` and the pure builder. The ERP and the demo datasets share it. Browser code may import its types and pure functions. It imports nothing server-only.
2. Import only `parseAbsolute`, `parseDate`, `toCalendarDate` from `@internationalized/date` and `round` from `./precision`. Never use JS `Date` for parsing, formatting or arithmetic.
3. Define these exports, exactly:

```ts
export const PRODUCTION_RECORD_FORMAT_VERSION = 1 as const;

export type ProductionRecordStatus = "Reviewed" | "Confirmed" | "Superseded";

/** A timestamptz from node-postgres (a Date) or already an ISO string. */
export type RecordInstant = string | Date;
/** NUMERIC: a number when client.ts's parser is loaded, a string when not. */
export type RecordQuantity = number | string;

export type ProductionRecordData = {
  company: {
    name: string;
    addressLine1: string | null;
    addressLine2: string | null;
    city: string | null;
    stateProvince: string | null;
    postalCode: string | null;
    countryCode: string | null;
    taxId: string | null;
    vatNumber: string | null;
  };
  job: {
    id: string;
    jobId: string;
    status: string;
    quantity: RecordQuantity | null;
    quantityComplete: RecordQuantity | null;
    unitOfMeasureCode: string | null;
    releasedDate: RecordInstant | null;
    completedDate: RecordInstant | null;
    itemReadableId: string | null;
    itemName: string | null;
    locationName: string | null;
  };
  makeMethods: { id: string; parentMaterialId: string | null; createdAt: RecordInstant }[];
  operations: {
    id: string;
    jobMakeMethodId: string | null;
    order: RecordQuantity | null;
    description: string | null;
    processName: string | null;
  }[];
  events: {
    jobOperationId: string;
    startTime: RecordInstant | null;
    employeeName: string | null;
    workCenterName: string | null;
  }[];
  tools: { operationId: string; toolReadableId: string | null; toolName: string | null }[];
  materials: {
    id: string;
    itemId: string;
    jobOperationId: string | null;
    description: string | null;
  }[];
  trackedMovements: {
    type: "Consume" | "Unconsume";
    jobMaterialId: string | null;
    trackedEntityId: string;
    quantity: RecordQuantity;
    batch: string | null;
    itemReadableId: string | null;
    itemName: string | null;
    itemUnit: string | null;
    receiptReadableId: string | null;
    receiptSourceDocument: string | null;
    receiptSourceDocumentReadableId: string | null;
  }[];
  untrackedConsumption: {
    itemId: string;
    jobOperationId: string | null;
    quantity: RecordQuantity;
    itemReadableId: string | null;
    itemName: string | null;
    itemUnit: string | null;
  }[];
  operationScrap: {
    jobOperationId: string | null;
    quantity: RecordQuantity;
    reason: string | null;
    createdAt: RecordInstant;
  }[];
  materialScrap: {
    jobOperationId: string | null;
    quantity: RecordQuantity;
    reason: string | null;
    createdAt: RecordInstant;
    batch: string | null;
    itemReadableId: string | null;
    itemUnit: string | null;
  }[];
  outputs: { batch: string | null; storageUnitName: string | null; quantity: RecordQuantity }[];
};

export type ProductionRecordMaterial = {
  step: string | null;
  item: string | null;
  description: string | null;
  batch: string | null;
  unit: string | null;
  quantity: number;
};
export type ProductionRecordStep = {
  step: string;
  firstDate: string | null;
  people: string[];
  equipment: string[];
  materials: string[];
};
export type ProductionRecordScrap = {
  date: string;
  step: string | null;
  item: string | null;
  batch: string | null;
  reason: string | null;
  unit: string | null;
  quantity: number;
};
export type ProductionRecordOutputLot = { batch: string | null; storageUnit: string | null; quantity: number };
export type ProductionRecordPurchase = {
  item: string | null;
  description: string | null;
  batch: string | null;
  receipt: string;
  purchaseOrder: string | null;
};

export type ProductionRecordV1 = {
  formatVersion: 1;
  company: { name: string; address: string[]; taxId: string | null; vatNumber: string | null };
  job: {
    jobId: string;
    item: string | null;
    itemName: string | null;
    quantity: number;
    unit: string | null;
    location: string | null;
    startDate: string | null;
    endDate: string | null;
    durationDays: number | null;
  };
  materials: ProductionRecordMaterial[];
  steps: ProductionRecordStep[];
  scrap: ProductionRecordScrap[];
  output: { completedDate: string | null; quantity: number; unit: string | null; lots: ProductionRecordOutputLot[] };
  purchases: ProductionRecordPurchase[];
};

export function toInstant(value: RecordInstant): string;
export function buildProductionRecord(data: ProductionRecordData, options: { timeZone: string }): ProductionRecordV1;
export function canonicalJson(value: unknown): string;
export const PRODUCTION_RECORD_CSV_COLUMNS: readonly [
  "jobId", "version", "status", "section", "row", "date", "step", "item", "description",
  "batch", "unit", "quantity", "reason", "people", "equipment", "receipt", "purchaseOrder", "storageUnit"
];
export type ProductionRecordCsvRow = Record<(typeof PRODUCTION_RECORD_CSV_COLUMNS)[number], string | number>;
export function productionRecordCsvRows(
  record: ProductionRecordV1,
  meta: { version: number | null; status: ProductionRecordStatus | "Live" }
): ProductionRecordCsvRow[];
```

4. Write these private helpers:
   - `compareText(a, b)`: null sorts last; else `a < b ? -1 : a > b ? 1 : 0`. Never `localeCompare` (it depends on the ICU build, so the hash would too).
   - `quantity(value)`: `round(Number(value ?? 0))`.
   - `toInstant(value)`: return the string as is, or `value.toISOString()` for a Date. A Date from the driver is an absolute instant, the narrow exception in `.claude/rules/date-handling.md`.
   - `dayOf(value, timeZone)`: null for null, else `toCalendarDate(parseAbsolute(toInstant(value), timeZone)).toString()`.
   - `unique(values)`: drop null and empty strings, dedupe, sort with `compareText`.
5. Write `buildProductionRecord` with these rules, in order:
   1. **Make method rank.** The make method with `parentMaterialId === null` gets rank 0. Sort the others by `(toInstant(createdAt), id)` and give ranks 1, 2, 3. An operation whose `jobMakeMethodId` has no rank gets rank 9999.
   2. **Step order.** Sort `operations` by `(rank, quantity(order), id)`. The label of operation number `n` (1-based) is `` `${n}. ${name}` ``. `name` is the trimmed `description`, else the trimmed `processName`, else `"Operation"`. Keep a map from operation id to `{ label, index }`.
   3. **Step rows.** For each operation in that order: `firstDate` is the day of the smallest `toInstant(startTime)` among its events (null when it has none). `people` is `unique(employeeName)`. `equipment` is `unique(workCenterName)` followed by `unique(toolReadableId ?? toolName)` with any name already in the list left out. `materials` comes from step 7.
   4. **Tracked materials.** Net per key `` `${jobMaterialId ?? ""}|${trackedEntityId}` ``. A Consume adds `quantity`. An Unconsume subtracts `quantity`, only when the key already exists (as `apps/mes/app/services/traveler.server.ts:137-257` does). Keep the Consume row's item, batch, unit and receipt fields. Keep each key whose `round(net) > 0`. The step comes from the `materials` row with `id === jobMaterialId`, through its `jobOperationId`. The description is that material's `description`, else `itemName`. Merge rows with the same `(step, item, batch, unit, description)` by summing `quantity`.
   5. **Untracked materials.** For each `untrackedConsumption` row, `q = quantity(-row.quantity)` (ledger rows are negative). Skip it when `q <= 0`. The operation is `row.jobOperationId`. When that is null, take the `jobOperationId` values of the `materials` rows with the same `itemId`; use it when exactly one distinct non-null value exists, else null. `batch` is null; `description` is `itemName`.
   6. **Material order.** Sort all material rows by `(step index, null last)`, then `item`, then `batch`, then `quantity`.
   7. **Step materials.** For each step, `materials` is the list of `item` plus `` ` (${batch})` `` when a batch exists, from the material rows of that step, in material order, deduped.
   8. **Scrap.** An `operationScrap` row gives `{ date: dayOf(createdAt), step, item: job.itemReadableId, batch: null, reason, unit: job.unitOfMeasureCode, quantity }`. A `materialScrap` row gives `{ date, step, item: itemReadableId, batch, reason, unit: itemUnit, quantity }`. Skip rows with `quantity <= 0`. Sort by `(date, step index, item, batch, quantity)`.
   9. **Output.** `completedDate = dayOf(job.completedDate)`. `quantity = quantity(job.quantityComplete)`. `unit = job.unitOfMeasureCode`. `lots` holds each `outputs` row with `quantity > 0` as `{ batch, storageUnit: storageUnitName, quantity }`, sorted by `(batch, storageUnit)`.
   10. **Purchases.** From the kept tracked keys of step 4 with a non-null `receiptReadableId`: one row per distinct `(item, batch, receipt)`. `purchaseOrder` is `receiptSourceDocumentReadableId` when `receiptSourceDocument === "Purchase Order"`, else null. Untracked rows never appear here (spec decision 17). Sort by `(item, batch, receipt)`.
   11. **Header.** `startDate` is the day of the smallest event instant of the whole Job, else `dayOf(job.releasedDate)`. `endDate = dayOf(job.completedDate)`. `durationDays = parseDate(endDate).compare(parseDate(startDate)) + 1` when both exist, else null. `quantity = quantity(job.quantity)`. `item = itemReadableId`, `location = locationName`.
   12. **Company.** `address` is `[addressLine1, addressLine2, [postalCode, city] joined by " " when not empty, stateProvince, countryCode]`, trimmed, empty values left out.
6. Write `canonicalJson(value)`: `null`, a string, a number or a boolean gives `JSON.stringify(value)`. An array gives `[` + items joined by `,` + `]`. An object gives its keys sorted with `compareText`, each `JSON.stringify(key) + ":" + canonicalJson(value)`; keys whose value is `undefined` are left out.
7. Write `productionRecordCsvRows`. Each row has every column; a column that does not apply is `""`. `jobId` is `record.job.jobId`. `version` is the number or `""`. `status` is `meta.status`. `row` is the 1-based index inside its section. The sections, in order:

| section | One row per | Filled columns |
|---|---|---|
| `Job` | the record (1 row) | date = `job.endDate`, item = `job.item`, description = `job.itemName`, unit = `job.unit`, quantity = `job.quantity` |
| `Materials` | material row | step, item, description, batch, unit, quantity |
| `Steps` | step | date = `firstDate`, step, description = `materials` joined by `"; "`, people and equipment joined by `"; "` |
| `Scrap` | scrap row | date, step, item, batch, unit, quantity, reason |
| `Output` | lot; 1 row with `quantity = output.quantity` when `lots` is empty | date = `output.completedDate`, item = `job.item`, description = `job.itemName`, batch, unit = `output.unit`, quantity, storageUnit |
| `Purchases` | purchase row | item, description, batch, receipt, purchaseOrder |

8. Write `production-record.test.ts` (vitest, no database). Build one fixture `ProductionRecordData` for spec acceptance criterion 1:
   - 2 batch-tracked materials (lots `LOT-A`, `LOT-B`), each from a receipt; `LOT-A` from a `Purchase Order` receipt `RE001` / `PO001`; `LOT-B` from receipt `RE002` / `PO002`.
   - 1 Unconsume that gives back 1 unit of `LOT-A`.
   - 1 untracked material with `jobOperationId` null and one matching `materials` row.
   - 3 operations (one in a sub-assembly make method), 2 people, 1 work center, 1 tool.
   - 1 operation scrap with reason `Damaged`; 1 output lot in storage unit `FG-01`.
   - quantities given as strings in some rows (`"2.5"`), as numbers in others.
9. Assert these cases:

| # | Case | Expected |
|---|---|---|
| 1 | materials | 3 rows; `LOT-A` quantity is its consumed quantity minus 1 |
| 2 | purchases | 2 rows (`RE001`/`PO001`, `RE002`/`PO002`); the untracked item is absent |
| 3 | a receipt whose `receiptSourceDocument` is not `Purchase Order` | `purchaseOrder` is null |
| 4 | steps | the root make method's operations first; `people` sorted; `equipment` = work center, then tool |
| 5 | time zone | an event at `2026-03-01T23:30:00Z` with `timeZone: "Europe/Oslo"` gives `firstDate` `2026-03-02` |
| 6 | duration | start `2026-01-01`, end `2026-01-03` gives `durationDays` 3 |
| 7 | determinism | the fixture with every array reversed gives the same `canonicalJson(buildProductionRecord(...))` |
| 8 | Date vs string | `startTime` as `new Date("2026-03-01T10:00:00Z")` and as `"2026-03-01T10:00:00.000Z"` give the same record |
| 9 | untracked step | the untracked row takes the operation of its single matching material |
| 10 | CSV | the first row is section `Job`; every row has the 18 columns; no `Purchases` row names the untracked item |

**Verify:**
```bash
pnpm --filter @carbon/database exec vitest run src/production-record.test.ts
# Expected: 10 passed.
```

**Out of scope:** reading the database; the hash (Task 9); i18n of labels (labels are data).

---

## Task 9: Write the record loader and the hash in `@carbon/database`

**Depends on:** 4, 8
**Files:**
- Create: `packages/database/src/production-record-reads.ts`
- Modify: `packages/database/package.json` — add `"./production-record-reads": "./src/production-record-reads.ts"` after `"./production-record"`
- Modify: `packages/database/src/production-record.test.ts` — add 2 hash cases
- Copy from (precedent): `getJobReceiptSnapshot` in `apps/erp/app/modules/production/production.service.ts:3534-3610` (Kysely joins, `sql` on `attributes`), `packages/database/src/accounting-cutover-reads.ts` (a server-only read module)

**Steps:**
1. Header comment: server-only. It holds the reads of a Production Record and its hash. Kysely, because `itemLedger` is readable only with inventory or accounting view, and production users need the record (as `getJobReceiptSnapshot` says).
2. Imports: `createHash` from `node:crypto`; `sql` from `kysely`; `type Kysely` and `type KyselyDatabase` from `./client` (type-only, so client.ts's type parsers are not loaded); the types and `canonicalJson` from `./production-record`.
3. Export `hashProductionRecord(record: ProductionRecordV1): string` = `createHash("sha256").update(canonicalJson(record), "utf8").digest("hex")`.
4. Export `loadProductionRecordData(db: Kysely<KyselyDatabase>, companyId: string, jobId: string): Promise<ProductionRecordData | null>`. `jobId` is `job.id`. Run the queries one after another (no `Promise.all`): one query per source table, never one query per row. Every query carries `companyId`. Write them as follows (column names are from `packages/database/src/types.ts`):

```ts
const job = await db
  .selectFrom("job")
  .leftJoin("item", (join) =>
    join.onRef("item.id", "=", "job.itemId").onRef("item.companyId", "=", "job.companyId"))
  .leftJoin("location", (join) =>
    join.onRef("location.id", "=", "job.locationId").onRef("location.companyId", "=", "job.companyId"))
  .select([
    "job.id", "job.jobId", "job.status", "job.quantity", "job.quantityComplete",
    "job.unitOfMeasureCode", "job.releasedDate", "job.completedDate",
    "item.readableIdWithRevision as itemReadableId", "item.name as itemName",
    "location.name as locationName"
  ])
  .where("job.id", "=", jobId)
  .where("job.companyId", "=", companyId)
  .executeTakeFirst();
if (!job) return null;

const company = await db
  .selectFrom("company")
  .select(["name", "addressLine1", "addressLine2", "city", "stateProvince",
    "postalCode", "countryCode", "taxId", "vatNumber"])
  .where("id", "=", companyId)
  .executeTakeFirstOrThrow();

const makeMethods = await db
  .selectFrom("jobMakeMethod")
  .select(["id", "parentMaterialId", "createdAt"])
  .where("jobId", "=", jobId)
  .where("companyId", "=", companyId)
  .execute();

const operations = await db
  .selectFrom("jobOperation")
  .leftJoin("process", (join) =>
    join.onRef("process.id", "=", "jobOperation.processId")
      .onRef("process.companyId", "=", "jobOperation.companyId"))
  .select(["jobOperation.id", "jobOperation.jobMakeMethodId", "jobOperation.order",
    "jobOperation.description", "process.name as processName"])
  .where("jobOperation.jobId", "=", jobId)
  .where("jobOperation.companyId", "=", companyId)
  .execute();

const events = await db
  .selectFrom("productionEvent")
  .innerJoin("jobOperation", (join) =>
    join.onRef("jobOperation.id", "=", "productionEvent.jobOperationId")
      .onRef("jobOperation.companyId", "=", "productionEvent.companyId"))
  .leftJoin("user", "user.id", "productionEvent.employeeId")
  .leftJoin("workCenter", (join) =>
    join.onRef("workCenter.id", "=", "productionEvent.workCenterId")
      .onRef("workCenter.companyId", "=", "productionEvent.companyId"))
  .select(["productionEvent.jobOperationId", "productionEvent.startTime",
    "user.fullName as employeeName", "workCenter.name as workCenterName"])
  .where("jobOperation.jobId", "=", jobId)
  .where("productionEvent.companyId", "=", companyId)
  .execute();

const tools = await db
  .selectFrom("jobOperationTool")
  .innerJoin("jobOperation", (join) =>
    join.onRef("jobOperation.id", "=", "jobOperationTool.operationId")
      .onRef("jobOperation.companyId", "=", "jobOperationTool.companyId"))
  .leftJoin("item", (join) =>
    join.onRef("item.id", "=", "jobOperationTool.toolId")
      .onRef("item.companyId", "=", "jobOperationTool.companyId"))
  .select(["jobOperationTool.operationId", "item.readableIdWithRevision as toolReadableId",
    "item.name as toolName"])
  .where("jobOperation.jobId", "=", jobId)
  .where("jobOperationTool.companyId", "=", companyId)
  .execute();

const materials = await db
  .selectFrom("jobMaterial")
  .select(["id", "itemId", "jobOperationId", "description"])
  .where("jobId", "=", jobId)
  .where("companyId", "=", companyId)
  .execute();

const consumed = await db
  .selectFrom("trackedActivity as ta")
  .innerJoin("trackedActivityInput as link", (join) =>
    join.onRef("link.trackedActivityId", "=", "ta.id").onRef("link.companyId", "=", "ta.companyId"))
  .innerJoin("trackedEntity as te", (join) =>
    join.onRef("te.id", "=", "link.trackedEntityId").onRef("te.companyId", "=", "link.companyId"))
  .leftJoin("item", (join) =>
    join.onRef("item.id", "=", "te.itemId").onRef("item.companyId", "=", "te.companyId"))
  .leftJoin("receipt as r", (join) =>
    join.on((eb) => eb(sql<string>`te.attributes->>'Receipt'`, "=", eb.ref("r.id")))
      .onRef("r.companyId", "=", "te.companyId"))
  .select([
    sql<string | null>`ta.attributes->>'Job Material'`.as("jobMaterialId"),
    "link.trackedEntityId", "link.quantity", "te.readableId as batch",
    "item.readableIdWithRevision as itemReadableId", "item.name as itemName",
    "item.unitOfMeasureCode as itemUnit", "r.receiptId as receiptReadableId",
    "r.sourceDocument as receiptSourceDocument",
    "r.sourceDocumentReadableId as receiptSourceDocumentReadableId"
  ])
  .where("ta.companyId", "=", companyId)
  .where("ta.type", "=", "Consume")
  .where(sql<string>`ta.attributes->>'Job'`, "=", jobId)
  .execute();

// A give-back: the returned lot is the activity's output (traceability-model.md).
const returned = await db
  .selectFrom("trackedActivity as ta")
  .innerJoin("trackedActivityOutput as link", (join) =>
    join.onRef("link.trackedActivityId", "=", "ta.id").onRef("link.companyId", "=", "ta.companyId"))
  .select([
    sql<string | null>`ta.attributes->>'Job Material'`.as("jobMaterialId"),
    "link.trackedEntityId", "link.quantity"
  ])
  .where("ta.companyId", "=", companyId)
  .where("ta.type", "=", "Unconsume")
  .where(sql<string>`ta.attributes->>'Job'`, "=", jobId)
  .execute();

const untrackedConsumption = await db
  .selectFrom("itemLedger")
  .leftJoin("item", (join) =>
    join.onRef("item.id", "=", "itemLedger.itemId").onRef("item.companyId", "=", "itemLedger.companyId"))
  .select((eb) => [
    "itemLedger.itemId", "itemLedger.documentLineId as jobOperationId",
    eb.fn.sum<number>("itemLedger.quantity").as("quantity"),
    "item.readableIdWithRevision as itemReadableId", "item.name as itemName",
    "item.unitOfMeasureCode as itemUnit"
  ])
  .where("itemLedger.companyId", "=", companyId)
  .where("itemLedger.documentType", "=", "Job Consumption")
  .where("itemLedger.documentId", "=", jobId)
  .where("itemLedger.trackedEntityId", "is", null)
  .groupBy(["itemLedger.itemId", "itemLedger.documentLineId",
    "item.readableIdWithRevision", "item.name", "item.unitOfMeasureCode"])
  .execute();

const operationScrap = await db
  .selectFrom("productionQuantity")
  .innerJoin("jobOperation", (join) =>
    join.onRef("jobOperation.id", "=", "productionQuantity.jobOperationId")
      .onRef("jobOperation.companyId", "=", "productionQuantity.companyId"))
  .leftJoin("scrapReason", (join) =>
    join.onRef("scrapReason.id", "=", "productionQuantity.scrapReasonId")
      .onRef("scrapReason.companyId", "=", "productionQuantity.companyId"))
  .select(["productionQuantity.jobOperationId", "productionQuantity.quantity",
    "scrapReason.name as reason", "productionQuantity.createdAt"])
  .where("jobOperation.jobId", "=", jobId)
  .where("productionQuantity.companyId", "=", companyId)
  .where("productionQuantity.type", "=", "Scrap")
  .execute();

const materialScrap = await db
  .selectFrom("jobMaterialScrap")
  .innerJoin("jobOperation", (join) =>
    join.onRef("jobOperation.id", "=", "jobMaterialScrap.jobOperationId")
      .onRef("jobOperation.companyId", "=", "jobMaterialScrap.companyId"))
  .leftJoin("item", (join) =>
    join.onRef("item.id", "=", "jobMaterialScrap.itemId")
      .onRef("item.companyId", "=", "jobMaterialScrap.companyId"))
  .leftJoin("scrapReason", (join) =>
    join.onRef("scrapReason.id", "=", "jobMaterialScrap.scrapReasonId")
      .onRef("scrapReason.companyId", "=", "jobMaterialScrap.companyId"))
  .leftJoin("trackedEntity", (join) =>
    join.onRef("trackedEntity.id", "=", "jobMaterialScrap.trackedEntityId")
      .onRef("trackedEntity.companyId", "=", "jobMaterialScrap.companyId"))
  .select(["jobMaterialScrap.jobOperationId", "jobMaterialScrap.quantity",
    "scrapReason.name as reason", "jobMaterialScrap.createdAt",
    "trackedEntity.readableId as batch", "item.readableIdWithRevision as itemReadableId",
    "item.unitOfMeasureCode as itemUnit"])
  .where("jobOperation.jobId", "=", jobId)
  .where("jobMaterialScrap.companyId", "=", companyId)
  .execute();

const outputs = await db
  .selectFrom("itemLedger")
  .leftJoin("trackedEntity", (join) =>
    join.onRef("trackedEntity.id", "=", "itemLedger.trackedEntityId")
      .onRef("trackedEntity.companyId", "=", "itemLedger.companyId"))
  .leftJoin("storageUnit", (join) =>
    join.onRef("storageUnit.id", "=", "itemLedger.storageUnitId")
      .onRef("storageUnit.companyId", "=", "itemLedger.companyId"))
  .select((eb) => [
    "trackedEntity.readableId as batch", "storageUnit.name as storageUnitName",
    eb.fn.sum<number>("itemLedger.quantity").as("quantity")
  ])
  .where("itemLedger.companyId", "=", companyId)
  .where("itemLedger.documentType", "=", "Job Receipt")
  .where("itemLedger.documentId", "=", jobId)
  .groupBy(["trackedEntity.readableId", "storageUnit.name"])
  .execute();
```

5. Map `consumed` to `trackedMovements` with `type: "Consume"`. Map `returned` with `type: "Unconsume"` and null item, batch, unit and receipt fields. Return the `ProductionRecordData` object. Do not convert dates or numbers here; the builder does it.
6. If a query does not compile against `KyselyDatabase` (for example a join on a table with no `companyId`), keep the join on the id alone and say so in a comment. If a column named above does not exist in `types.ts`, STOP and report.
7. Add 2 cases to `production-record.test.ts`: `hashProductionRecord` returns 64 hex characters; it returns the same value for the fixture and the reversed fixture.

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=@carbon/database
# Expected: success (this is not the erp typecheck).
pnpm --filter @carbon/database exec vitest run src/production-record.test.ts
# Expected: 12 passed.
```

**Out of scope:** writing to `productionRecord`; the ERP.

---

## Task 10: Add the building blocks, the validator and the wire tests in the ERP

**Depends on:** 9
**Files:**
- Modify: `apps/erp/app/modules/production/production.service.ts` — add 4 building blocks
- Modify: `apps/erp/app/modules/production/production.models.ts` — add `productionRecordActionValidator`
- Modify: `apps/erp/app/modules/production/types.ts` — add 2 derived types
- Create: `apps/erp/app/modules/production/production.production-record.test.ts`
- Copy from (precedent): `apps/erp/app/modules/projects/transfer-planning-actions.test.ts:5-76` (`ScriptedDriver`, `database()`), `apps/erp/app/modules/projects/projects.models.ts:4171-4182` (an `intent` discriminated union)

**Steps:**
1. In `production.service.ts`, import `loadProductionRecordData` and `hashProductionRecord` from `@carbon/database/production-record-reads`, and `buildProductionRecord`, `toInstant`, `PRODUCTION_RECORD_FORMAT_VERSION`, `type ProductionRecordV1` from `@carbon/database/production-record`. Import `toJson` from `@carbon/database/json`.
2. Add the refusal type:

```ts
export type ProductionRecordRefusal = {
  refusal: { category: "notFound" | "rule" | "validation" | "conflict"; message: string };
};
```

3. Add `getProductionRecordVersions(db: Kysely<KyselyDatabase>, companyId: string, jobId: string)`. One query: `productionRecord as pr` left-joined to `user as reviewer` on `reviewer.id = pr.reviewedBy` and `user as confirmer` on `confirmer.id = pr.confirmedBy`. Select `pr.id`, `pr.version`, `pr.status`, `pr.correctionReason`, `pr.snapshotHash`, `pr.reviewedAt`, `pr.confirmedAt`, `reviewer.fullName as reviewedByName`, `confirmer.fullName as confirmedByName`. Filter `pr.jobId` and `pr.companyId`. Order by `pr.version` desc. Map `reviewedAt` with `toInstant` and `confirmedAt` with `toInstant` or null.
4. Add `getProductionRecordSnapshot(db, companyId: string, recordId: string): Promise<ProductionRecordV1 | null>`. Select `snapshot` by `id` and `companyId`; return it cast to `ProductionRecordV1`, or null.
5. Add `reviewProductionRecordVersion`. It runs inside the caller's transaction and never opens one:

```ts
export async function reviewProductionRecordVersion(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    jobId: string;
    userId: string;
    correctionReason: string | null;
    timeZone: string;
    now: string;
  },
  load: typeof loadProductionRecordData = loadProductionRecordData
): Promise<{ recordId: string; version: number } | ProductionRecordRefusal>
```

   Run these statements, in this order (the tests script their answers in this order):
   1. Lock the Job and read its status: `selectFrom("job").select(["id", "status"]).where("id", "=", jobId).where("companyId", "=", companyId).forUpdate().executeTakeFirst()`. No row: refuse `notFound`, "The job could not be found.". Status not `Completed`: refuse `rule`, "Review opens when the Job is completed.".
   2. Read the versions under that lock: `selectFrom("productionRecord").select(["id", "version", "status", "correctionReason"]).where("jobId", "=", jobId).where("companyId", "=", companyId).orderBy("version", "desc").execute()`.
   3. Find `reviewed` (status `Reviewed`) and `confirmed` (status `Confirmed`). Trim the reason; an empty reason is null.
   4. If no `reviewed` exists, a `confirmed` exists and the reason is null: refuse `validation`, "A correction needs a reason.".
   5. Call `load(db, companyId, jobId)`. Null: refuse `notFound` as in 1. Build the record with `{ timeZone }` and hash it.
   6. If `reviewed` exists (Review again): `updateTable("productionRecord").set({ snapshot: toJson(record), snapshotHash, reviewedBy: userId, reviewedAt: now, correctionReason: reviewed.version === 1 ? null : (reason ?? reviewed.correctionReason), updatedBy: userId, updatedAt: now }).where("id", "=", reviewed.id).where("companyId", "=", companyId).where("status", "=", "Reviewed").returning(["id"]).executeTakeFirst()`. No row: refuse `conflict`, "The production record changed. Reload the page.". Return `{ recordId: reviewed.id, version: reviewed.version }`.
   7. Else insert the next version: `version = (versions[0]?.version ?? 0) + 1`. `insertInto("productionRecord").values({ companyId, jobId, version, status: "Reviewed", formatVersion: PRODUCTION_RECORD_FORMAT_VERSION, snapshot: toJson(record), snapshotHash, correctionReason: version === 1 ? null : reason, previousRecordId: confirmed?.id ?? null, reviewedBy: userId, reviewedAt: now, createdBy: userId }).returning(["id"]).executeTakeFirstOrThrow()`. Return `{ recordId, version }`.

   The Job row lock serialises two Review calls (concurrency rule 1). The partial unique index is the backstop (spec criterion 9).
6. Add `confirmProductionRecordVersion` with the same `load` parameter and these arguments: `{ companyId, recordId, userId, timeZone, now }`. Run these statements, in this order:
   1. `selectFrom("productionRecord").select(["jobId"]).where("id", "=", recordId).where("companyId", "=", companyId).executeTakeFirst()`. No row: refuse `notFound`, "The production record could not be found.".
   2. Lock the Job: `selectFrom("job").select(["id"]).where("id", "=", jobId).where("companyId", "=", companyId).forUpdate().executeTakeFirst()`.
   3. Lock the record and read its status: `selectFrom("productionRecord").select(["id", "jobId", "version", "status", "snapshotHash"]).where("id", "=", recordId).where("companyId", "=", companyId).forUpdate().executeTakeFirst()`. No row, or status not `Reviewed`: refuse `conflict`, "Only a reviewed production record can be confirmed.".
   4. Load, build and hash the live record. Hash differs from `snapshotHash`: refuse `conflict`, "The Job changed since the review. Review it again.".
   5. Supersede the previous version: `updateTable("productionRecord").set({ status: "Superseded", updatedBy: userId, updatedAt: now }).where("companyId", "=", companyId).where("jobId", "=", jobId).where("status", "=", "Confirmed").returning(["id"]).execute()`.
   6. Confirm: `updateTable("productionRecord").set({ status: "Confirmed", confirmedBy: userId, confirmedAt: now, updatedBy: userId, updatedAt: now }).where("id", "=", recordId).where("companyId", "=", companyId).where("status", "=", "Reviewed").returning(["id"]).executeTakeFirst()`. No row: refuse `conflict`, "The production record changed. Reload the page.". Return `{ recordId, version }`.
7. In `production.models.ts` add:

```ts
export const productionRecordActionValidator = z
  .discriminatedUnion("intent", [
    z.object({
      intent: z.literal("review"),
      requiresReason: zfd.text(z.enum(["true", "false"]).optional()),
      correctionReason: zfd.text(z.string().trim().max(2000).optional())
    }),
    z.object({ intent: z.literal("confirm"), recordId: z.string().min(1) })
  ])
  .superRefine((data, ctx) => {
    if (data.intent === "review" && data.requiresReason === "true" && !data.correctionReason) {
      ctx.addIssue({ code: "custom", message: "A correction needs a reason.", path: ["correctionReason"] });
    }
  });
```

8. In `types.ts`, add `getProductionRecordVersions` to the `import type { … } from "./production.service"` block. Add `export type ProductionRecordVersion = Awaited<ReturnType<typeof getProductionRecordVersions>>[number];`. Add `export type { ProductionRecordV1 } from "@carbon/database/production-record";`.
9. Create `apps/erp/app/modules/production/production.production-record.test.ts`. Copy `ScriptedDriver` and `database(results)` from the precedent. Pass a fake `load` that returns a small fixture (`company`, `job`, empty arrays). Write these 4 cases:

| # | Case | Scripted answers | Assert |
|---|---|---|---|
| 1 | Review refuses a Job that is not Completed | `[[{ id: "j1", status: "In Progress" }]]` | refusal `rule`; `driver.sent.length === 1`; `sent[0].sql` contains `for update`; `sent[0].parameters` contain `"j1"` and `"c1"` |
| 2 | A correction needs a reason | `[[{ id: "j1", status: "Completed" }], [{ id: "r1", version: 1, status: "Confirmed", correctionReason: null }]]` | refusal `validation`; no sent SQL starts with `insert` |
| 3 | Confirm refuses on a hash mismatch | `[[{ jobId: "j1" }], [{ id: "j1" }], [{ id: "r2", jobId: "j1", version: 2, status: "Reviewed", snapshotHash: "not-the-hash" }]]` | refusal `conflict` with the exact message "The Job changed since the review. Review it again."; no sent SQL starts with `update` |
| 4 | Confirm names the from-state | as case 3 but `snapshotHash` = `hashProductionRecord(buildProductionRecord(fixture, { timeZone: "UTC" }))`, then `[[]]` (supersede) and `[[{ id: "r2" }]]` (confirm) | result `{ recordId: "r2", version: 2 }`; the last sent SQL contains `"status" = $`; its parameters contain `"Reviewed"` and `"Confirmed"`; the supersede SQL's parameters contain `"Confirmed"` and `"Superseded"` |

**Verify:**
```bash
pnpm --filter erp exec vitest run app/modules/production/production.production-record.test.ts
# Expected: 4 passed.
```

**Out of scope:** the service functions (Task 11); routes; the erp typecheck (Task 20).

---

## Task 11: Add the three service functions and the gate test

**Depends on:** 10
**Files:**
- Modify: `apps/erp/app/modules/production/production.server.ts` — add `getProductionRecord`, `reviewProductionRecord`, `confirmProductionRecord`
- Modify: `apps/erp/app/modules/production/production.production-record.test.ts` — add 1 gate case
- Copy from (precedent): `getJobReceiptSnapshot` (`production.server.ts:8118-8133`, a View read over `ctx.asSystem.pg`), `deleteWorkCenter` (`apps/erp/app/modules/resources/resources.server.ts:692-721`, `ctx.transaction` and `result.error`)

**Steps:**
1. Add imports to `production.server.ts`: `loadProductionRecordData` and `hashProductionRecord` from `@carbon/database/production-record-reads`; `buildProductionRecord` from `@carbon/database/production-record`. `datetime`, `getCompanyTimeZone`, `z` and `service` are already imported (`production.server.ts:5-133`).
2. Add `getProductionRecord`:

```ts
/**
 * Get the Production Record of a job
 *
 * @remarks
 * Builds the live record from the job's data on each call and lists every saved version. `version` picks a saved version, `"live"` the live record; with no `version`, the Reviewed version when one exists. `changedSinceConfirmed` is true when the latest Confirmed version no longer matches the live data.
 *
 * @mcp
 */
export const getProductionRecord = defineServiceFn({
  input: z.object({
    jobId: z.string(),
    version: z.union([z.number().int().positive(), z.literal("live")]).optional()
  }),
  permission: { "production.jobs": "View" },
  async run(ctx, { jobId, version }) {
    const db = ctx.asSystem.pg;
    const companyId = ctx.company.id;
    const timeZone = await getCompanyTimeZone(db, companyId);
    const data = await loadProductionRecordData(db, companyId, jobId);
    if (!data) return ctx.error("notFound", "The job could not be found.");
    const versions = await service.getProductionRecordVersions(db, companyId, jobId);
    const live = buildProductionRecord(data, { timeZone });
    const liveHash = hashProductionRecord(live);
    const reviewed = versions.find((v) => v.status === "Reviewed") ?? null;
    const confirmed = versions.find((v) => v.status === "Confirmed") ?? null;
    const target =
      version === "live" ? null
      : version === undefined ? reviewed
      : (versions.find((v) => v.version === version) ?? undefined);
    if (target === undefined) {
      return ctx.error("notFound", "This version of the production record does not exist.");
    }
    const snapshot = target
      ? await service.getProductionRecordSnapshot(db, companyId, target.id)
      : null;
    return {
      jobId,
      jobReadableId: data.job.jobId,
      jobStatus: data.job.status,
      live,
      versions,
      selected: target && snapshot ? { ...target, snapshot } : null,
      changedSinceConfirmed: !reviewed && !!confirmed && confirmed.snapshotHash !== liveHash
    };
  }
});
```

3. Add `reviewProductionRecord` with TSDoc (title "Review the Production Record of a completed job", `@remarks` = lifecycle steps 2 to 4 of the spec in one paragraph, `@mcp`). Input `z.object({ jobId: z.string(), correctionReason: z.string().trim().max(2000).optional() })`. Permission `{ "production.jobs": "Edit" }`. Body:

```ts
const timeZone = await getCompanyTimeZone(ctx.asSystem.pg, ctx.company.id);
const result = await ctx.transaction(async (tx) => {
  const outcome = await service.reviewProductionRecordVersion(tx.asSystem.pg, {
    companyId: ctx.company.id,
    jobId,
    userId: ctx.auditUserId,
    correctionReason: correctionReason || null,
    timeZone,
    now: datetime.timestamp()
  });
  if ("refusal" in outcome) return ctx.error(outcome.refusal.category, outcome.refusal.message);
  return outcome;
});
if (result.error) return result.error;
return result.data;
```

4. Add `confirmProductionRecord` the same way: title "Confirm a reviewed Production Record", `@mcp` (Full classifies it as destructive by itself). Input `z.object({ recordId: z.string() })`. Permission `{ "production.jobs": "Full" }`. It calls `service.confirmProductionRecordVersion`.
5. `reviewedBy` and `confirmedBy` hold `ctx.auditUserId`, the caller. No other user id reaches these columns, so no employee check is needed.
6. Add a gate case to the test file. Build a context with `createServiceContext` as `schedule-moves.test.ts:94-117` does, with `pageClaims({ production: { view: ["c1"], create: ["c1"], update: ["c1"], delete: [] } })` and a `pg` that throws. Call `confirmProductionRecord(context, { recordId: "r1" })`. Assert `result.error?.category === "forbidden"`.
7. `@mcp` changes the committed `apps/erp/app/routes/api+/mcp+/lib/tool-manifest.digest.json`. 🛑 Do not run `pnpm generate:mcp` here. Task 20 runs it in the main agent.

**Verify:**
```bash
pnpm --filter erp exec vitest run app/modules/production/production.production-record.test.ts
# Expected: 5 passed.
```

**Out of scope:** routes; the MCP digest (Task 20).

---

## Task 12: Add the path helpers and the Job view-menu entry

**Depends on:** none for the path helpers
**Files:**
- Modify: `apps/erp/app/utils/path.ts` — 4 helpers
- Modify: `apps/erp/app/modules/production/ui/Jobs/JobHeader.tsx` — 5 edit points and 1 icon import
- Copy from (precedent): `jobProductionQuantities` and `file.jobTravelerByJobId` in `path.ts`; the `"quantities"` cases in `JobHeader.tsx`

**Steps:**
1. In `path.ts` `to`, next to `jobProductionQuantities`, add:

```ts
      jobProductionRecord: (id: string) => generatePath(`${x}/job/${id}/record`),
```

2. In `path.ts` `file`, next to `jobTravelerByJobId`, add:

```ts
        jobProductionRecordPdf: (jobId: string, version?: number) =>
          `${generatePath(`${file}/job/${jobId}/record.pdf`)}${version ? `?version=${version}` : ""}`,
```

3. In `path.ts` `api`, next to `jobBillOfMaterialsCsv`, add:

```ts
        jobProductionRecordCsv: (jobId: string, version?: number) =>
          `${generatePath(`${api}/job/${jobId}/record.csv`)}${version ? `?version=${version}` : ""}`,
        jobProductionRecordJson: (jobId: string, version?: number) =>
          `${generatePath(`${api}/job/${jobId}/record.json`)}${version ? `?version=${version}` : ""}`,
```

4. In `JobHeader.tsx`:
   1. Add `LuFileCheck` to the `react-icons/lu` import block.
   2. `getExplorerLabel`: add `case "record": return t\`Production Record\`;` after the `"quantities"` case.
   3. `getOptionFromPath`: after the `jobProductionQuantities` line, add `if (location.pathname.includes(path.to.jobProductionRecord(jobId))) return "record";`.
   4. The dropdown group: change `["events", "quantities", "step-records"]` to `["events", "quantities", "step-records", "record"]`.
   5. `getExplorerMenuIcon`: add `case "record": return <LuFileCheck />;`.
   6. `getExplorePath`: add `case "record": return path.to.jobProductionRecord(jobId);`.

**Verify:**
```bash
pnpm exec biome check apps/erp/app/utils/path.ts apps/erp/app/modules/production/ui/Jobs/JobHeader.tsx
# Expected: no error-severity finding.
```

**Out of scope:** the route files (Tasks 13, 15, 16).

---

## Task 13: Build the Production Record page

**Depends on:** 7, 11, 12
**Files:**
- Create: `apps/erp/app/routes/x+/job+/$jobId.record.tsx`
- Create: `apps/erp/app/modules/production/ui/Jobs/ProductionRecordStatus.tsx`
- Create: `apps/erp/app/modules/production/ui/Jobs/ProductionRecordView.tsx`
- Create: `apps/erp/app/modules/production/ui/Jobs/ProductionRecordReviewModal.tsx`
- Create: `apps/erp/app/modules/production/ui/Jobs/ProductionRecordConfirmModal.tsx`
- Modify: `apps/erp/app/modules/production/ui/Jobs/index.ts` — export the 4 components
- Copy from (precedent):
  - Route loader and explorer collapse: `apps/erp/app/routes/x+/job+/$jobId.quantities.tsx`
  - Action with one service call per intent: `apps/erp/app/routes/x+/job+/$jobId.cancel.tsx` and `apps/erp/app/routes/x+/force-delete+/$documentType.$documentId.tsx:55-110`
  - Card with a plain table: `apps/erp/app/modules/production/ui/Jobs/JobEstimatesVsActuals.tsx` (Card, CardHeader, CardTitle, CardContent, Table, Thead, Tr, Th, Tbody, Td from `@carbon/react`)
  - Status badge: `apps/erp/app/modules/production/ui/Jobs/JobStatus.tsx`
  - Modal with ValidatedForm, a hidden discriminator and a reason TextArea: `apps/erp/app/modules/projects/ui/Billing/BillableItemActionModal.tsx`
  - Version selector: `VersionMenu` (`apps/erp/app/components/VersionMenu.tsx`) as used in `apps/erp/app/modules/production/ui/Procedures/ProcedureHeader.tsx`
  - Banner: the `Alert variant="warning"` block in `JobHeader.tsx` (search `receiptHolds.length`)
  - Download links: the Job Traveler `<a target="_blank">` item in `JobHeader.tsx`

**Steps:**
1. **Loader.** Copy the quantities loader shape. Call `authorize(request, { "production.jobs": "View" })`. Read `version` from the URL: `"live"` stays `"live"`; a string of digits becomes a number; anything else is `undefined`. Call `api.production.getProductionRecord({ jobId, version })`. On error, `throw redirect(requestReferrer(request) ?? path.to.job(jobId), await flash(request, error(result.error, "Failed to load the production record")))`. Return `{ record: result.data }`.
2. **Action.** `validator(productionRecordActionValidator).request(args, { params: ["jobId"] })`; return `input.invalid` when invalid. Then `const { api } = await authorize(args.request)`. For `review`, return `api.production.reviewProductionRecord({ jobId, correctionReason: input.data.correctionReason })`. For `confirm`, return `api.production.confirmProductionRecord({ recordId: input.data.recordId })`. Return the result as is: the modal's `useAction` shows the toast (precedent `$jobId.cancel.tsx`).
3. **Route component.** Collapse the explorer on mount, as the quantities route does. Render `<ProductionRecordView record={…} jobId={jobId} />`. The route has no child routes, so it renders no outlet.
4. **ProductionRecordStatus.** Copy `JobStatus.tsx`. Use `PRODUCTION_RECORD_STATUS_COLOR_MAP` from `@carbon/utils`. Show the label through `useLingui().t`: `t\`Reviewed\``, `t\`Confirmed\``, `t\`Superseded\``. Add `"Live"` as a gray `Status` with `t\`Live\``.
5. **ProductionRecordView**, top to bottom:
   1. A toolbar (`HStack`, `justify-between`):
      - Left: the selected version as `<Badge variant="outline">V{n}</Badge>` and `ProductionRecordStatus`, or the `Live` status when `selected` is null.
      - Right: `VersionMenu`. Its `versions` are a "Live record" entry followed by `record.versions`. `getHref` gives `${path.to.jobProductionRecord(jobId)}?version=live` for the live entry and `?version=${v.version}` for the others. `renderStatus` uses `ProductionRecordStatus`. Pass no `onNewVersion`.
      - Right: **Review** (`Button`). Show it when `permissions.has({ "production.jobs": "Edit" })` and `record.jobStatus === "Completed"`. It opens the review modal.
      - Right: **Confirm** (`Button variant="primary"`). Show it when `permissions.has({ "production.jobs": "Full" })` and a version with status `Reviewed` exists. It opens the confirm modal for that version's id.
      - Right: **Download** (`DropdownMenu`) with 3 `<a target="_blank" rel="noreferrer">` items: PDF, CSV and JSON. Each uses the matching path helper with the selected version number (none for live).
   2. When `record.jobStatus !== "Completed"`: muted text `<Trans>Review opens when the Job is completed.</Trans>`.
   3. When `record.changedSinceConfirmed`: `Alert variant="warning"` with the title `t\`The Job changed after version ${confirmedVersion} was confirmed\`` and a short description that Review makes a correction.
   4. When the shown version has a `correctionReason`: a Card "Correction reason" with the text.
   5. One Card per section, in spec order, each with a plain `Table`: Header (label and value rows), Materials, Steps, Scrap, Output, Purchase documents. The columns are the record fields of Task 8. Format a quantity with `formatQuantity(value, locale)` and a date with `formatDate(value)` (`@carbon/utils`). An empty section shows `<Trans>Nothing recorded.</Trans>`.
   6. A Sign-off Card for a saved version: "Reviewed by" name and `formatDateTime(reviewedAt)`, "Confirmed by" name and date or a dash.
   7. Show the snapshot of `selected` when it exists, else `live`.
6. **ProductionRecordReviewModal.** Copy `BillableItemActionModal`. Use `productionRecordActionValidator`, `method="post"`, `action={path.to.jobProductionRecord(jobId)}` and a `useAction` fetcher (`onSuccess: onClose`, `onError` toasts the message). Fields: `<Hidden name="intent" value="review" />`, `<Hidden name="requiresReason" value={String(needsReason)} />`, and `<TextArea name="correctionReason" label={t\`Correction reason\`} />` only when `needsReason`. `needsReason` is true when a Confirmed version exists and no Reviewed version exists. The title is "Review" (no version yet), "Review again" (a Reviewed version exists) or "Review a correction" (`needsReason`).
7. **ProductionRecordConfirmModal.** The same precedent, with `<Hidden name="intent" value="confirm" />` and `<Hidden name="recordId" value={recordId} />`, no text field. Its description says that Confirm freezes the version.
8. Wrap every visible literal in `<Trans>` or `t`. Leave the action's server messages in plain English.
9. Export the 4 components from `ui/Jobs/index.ts`, as the other Job components are.

**Verify:**
```bash
pnpm exec biome check "apps/erp/app/routes/x+/job+/\$jobId.record.tsx" apps/erp/app/modules/production/ui/Jobs/ProductionRecord*.tsx apps/erp/app/modules/production/ui/Jobs/index.ts
# Expected: no error-severity finding.
pnpm --filter @carbon/checks exec vitest run src/run.test.ts
# Expected: passes (no no-unmounting-dialog, no-unguarded-submit, no-server-code-in-client, route-action-shape or loader-reads-through-api finding).
```

**Out of scope:** the PDF, CSV and JSON routes; edits to `JobHeader` beyond Task 12.

---

## Task 14: Build the PDF component

**Depends on:** 8
**Files:**
- Create: `packages/documents/src/pdf/ProductionRecordPDF.tsx`
- Modify: `packages/documents/src/pdf/index.ts` — import and export it and its row types
- Copy from (precedent): `packages/documents/src/pdf/ContractFinancingRequestPDF.tsx` (Template + Header + body), `packages/documents/src/pdf/blocks/purchaseOrder/ApprovalBlock.tsx:22-62` (the signature line markup)

**Steps:**
1. Copy the structure of `ContractFinancingRequestPDF.tsx`: `Template` (A4, `title`, `meta`, `footerDocumentId`), then `Header`, then a body. The route formats every value.
2. Define these props, exactly:

```ts
export interface ProductionRecordSection {
  title: string;
  /** Each column: its label and a tw width class ("w-16", "flex-1"). */
  columns: { label: string; width: string }[];
  rows: string[][];
}

export interface ProductionRecordSignature {
  heading: string;
  name: string;
  date: string;
}

interface ProductionRecordPDFProps {
  company: Company;
  title: string;
  documentId: string;
  identification: { label: string; value: string }[];
  correctionReason?: string | null;
  sections: ProductionRecordSection[];
  signatures: ProductionRecordSignature[];
}
```

3. Body, in order:
   1. The identification rows (copy `RequestBody`'s label and value rows).
   2. When `correctionReason` is set: a bordered box with the bold label "Correction reason" and the text.
   3. For each section: the bold title, a header row of column labels, then one row per entry (`wrap={false}`, `flex flex-row gap-2 border-b border-gray-200 py-1`, one `Text` per cell with the column's width class). An empty section prints "Nothing recorded.".
   4. The signature boxes side by side in `<View wrap={false} style={tw("flex flex-row gap-8 mt-6")}>`. Each box copies ApprovalBlock's markup without the image: `<View style={tw("mt-4 mb-4 w-[240px]")}>`, the heading in `text-[9px] font-bold uppercase text-gray-600 mb-1`, an empty `<View style={tw("h-[40px] justify-end border-b border-gray-400 mb-1")} />` (the line to sign), then `<Text style={tw("text-[8px] text-gray-600")}>{name} · {date}</Text>`.
4. In `index.ts`: add `import ProductionRecordPDF from "./ProductionRecordPDF";` and `import type { ProductionRecordSection, ProductionRecordSignature } from "./ProductionRecordPDF";`. Add the two types to the `export type { … }` block and `ProductionRecordPDF` to the `export { … }` block, in alphabetical order.

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=@carbon/documents
# Expected: success.
```

**Out of scope:** saved signature images (spec non-goal); the template customizer.

---

## Task 15: Add the PDF route

**Depends on:** 11, 12, 14
**Files:**
- Create: `apps/erp/app/routes/file+/job+/$jobId.record[.]pdf.tsx`
- Copy from (precedent): `apps/erp/app/routes/file+/contract+/financing.$requestId[.]pdf.tsx`

**Steps:**
1. Copy the precedent's shape: `authorize`, `Promise.all` of the reads, `ensureFont()`, `renderToStream`, buffer the stream, return `application/pdf` with `inline; filename=…`.
2. Gate: `authorize(request, { "production.jobs": "View" })`. Read `?version=N` (digits only). No `version` means `"live"`.
3. Reads: `api.production.getProductionRecord({ jobId, version: version ?? "live" })`, `api.settings.getCompany({})`, and `getCompanyTimeZone(client, companyId)` from `~/modules/shared/shared.service` (a helper, called directly). On any error, log with `logger.error` and throw `new Response("The production record could not be found", { status: 404 })`.
4. The shown record is `selected?.snapshot ?? live`. Format quantities with `formatQuantity(value, locale)` and dates as `YYYY-MM-DD` strings; `locale` comes from `getPreferenceHeaders(request)`.
5. `identification`: Company (name and address joined by ", "), Tax ID, VAT number, Job, Item (id and name), Quantity (with unit), Location, Start date, End date, Duration (days).
6. `sections`: "1. Materials", "2. Steps", "3. Scrap", "4. Output", "5. Purchase documents". The columns follow the record fields of Task 8.
7. `signatures`: "Reviewed by" and "Confirmed by". The name is the version's `reviewedByName` / `confirmedByName`, else an empty string. The date is `datetime.businessDay(reviewedAt, timeZone).toString()` (and the same for `confirmedAt`), else an empty string. For the live record, both names and dates are empty.
8. `documentId`: `` `${jobReadableId} · v${version} · locked ${confirmedDay} ·` `` for a Confirmed or Superseded version. Use `` `${jobReadableId} · v${version} · Not confirmed ·` `` for a Reviewed version and `` `${jobReadableId} · Live · Not confirmed ·` `` for the live record. The Footer appends "Page X of Y" (`Footer.tsx:69-77`).
9. `correctionReason`: the selected version's reason (version 2 and later).
10. Title "Production Record". The file name is `` `${jobReadableId} production record v${version}.pdf` `` (or `live`).

**Verify:**
```bash
pnpm exec biome check "apps/erp/app/routes/file+/job+/\$jobId.record[.]pdf.tsx"
# Expected: no error-severity finding.
```

**Out of scope:** printing through the print queue.

---

## Task 16: Add the CSV and JSON routes

**Depends on:** 11, 12
**Files:**
- Create: `apps/erp/app/routes/api+/job.$jobId.record[.]csv.tsx`
- Create: `apps/erp/app/routes/api+/job.$jobId.record[.]json.tsx`
- Copy from (precedent): `apps/erp/app/routes/api+/inventory-count.$id[.]csv.tsx`

**Steps:**
1. Both routes: `authorize(request, { "production.jobs": "View" })`. Read `?version=N` (digits only); no version means `"live"`. Call `api.production.getProductionRecord({ jobId, version: version ?? "live" })`. On error, log and throw a 404 `Response` with "The production record could not be found.".
2. The record is `selected?.snapshot ?? live`. The status is `selected?.status ?? "Live"`. The version is `selected?.version ?? null`.
3. CSV: `encodeCsv(productionRecordCsvRows(record, { version, status }), { fields: [...PRODUCTION_RECORD_CSV_COLUMNS] })` (`@carbon/files/csv`, which strips formula prefixes). Headers: `Content-Type: CSV_CONTENT_TYPE`, `Content-Disposition: attachment; filename=${jobReadableId}-production-record-${version ?? "live"}.csv`.
4. JSON: body `JSON.stringify({ jobId: jobReadableId, version, status, ...record }, null, 2)`. The record already holds `formatVersion`. Headers: `Content-Type: application/json; charset=utf-8`, `Content-Disposition: attachment; filename=${jobReadableId}-production-record-${version ?? "live"}.json`.

**Verify:**
```bash
pnpm exec biome check "apps/erp/app/routes/api+/job.\$jobId.record[.]csv.tsx" "apps/erp/app/routes/api+/job.\$jobId.record[.]json.tsx"
# Expected: no error-severity finding.
```

**Out of scope:** a regulator's export format (spec non-goal).

---

## Task 17: Seed one Confirmed record in each demo dataset

**Depends on:** 4, 9
**Files:**
- Modify: `packages/database/src/datasets/types.ts` — add `productionRecordJobKey: string | null` to `ProductionData` (line 1656), next to `eventsJobKey`
- Modify: `packages/database/src/datasets/data/{satellite,robotics,precision,motor,defense}/production.ts` — set the key
- Modify: `packages/database/src/datasets/data/motor-line/index.ts:194` — `productionRecordJobKey: null`
- Modify: `packages/database/src/datasets/sql.ts` — add `kyselyOn(client)`
- Modify: `packages/database/src/datasets/tiers/06-production.ts` — add `seedProductionRecord(ctx)`
- Modify: `packages/database/src/datasets/tiers/12-planning.ts` — call it last
- Modify: `packages/database/src/datasets/validate.ts` — require and check the key
- Modify: `packages/database/src/datasets/coverage.ts` — add the floor
- Copy from (precedent): `seedProjectBaseline` (`packages/database/src/datasets/tiers/09-accounting.ts:1390-1433`, a JSONB snapshot written with a shared builder), `packages/database/src/machine-time.test.ts:43-58` (a Kysely handle over one `pg` client)

**Steps:**
1. Read `.claude/rules/onboarding-company-templates.md:29-51` and `:798-813`.
2. In each industry dataset's `production.ts`, add `productionRecordJobKey` next to `eventsJobKey`. Use the first Completed job that has `loggedTime`:

| Dataset | Key |
|---|---|
| satellite | `"done-adcs-pcb"` |
| robotics | `"done-io-pcb"` |
| precision | `"done-flange"` |
| motor | `"done-coil"` |
| defense | `"done-adcs-pcb"` |

3. In `sql.ts`, add a Kysely handle on the apply's own connection. It must never release or end that connection, so wrap it; never `Object.assign` onto `ctx.client`:

```ts
import { Kysely, PostgresDialect } from "kysely";
import type { KyselyDatabase } from "../client.ts";

/** A Kysely handle on the apply's own connection, so a shared Kysely reader sees
 *  the rows this transaction wrote. It never releases or ends the connection. */
export function kyselyOn(client: PoolClient): Kysely<KyselyDatabase> {
  const connection = {
    query: (text: string, params: unknown[]) => client.query(text, params),
    release: () => undefined
  };
  return new Kysely<KyselyDatabase>({
    dialect: new PostgresDialect({
      pool: { connect: async () => connection, end: async () => undefined } as never
    })
  });
}
```

4. In `06-production.ts`, import `loadProductionRecordData` and `hashProductionRecord` from `../../production-record-reads.ts`, `buildProductionRecord` and `PRODUCTION_RECORD_FORMAT_VERSION` from `../../production-record.ts`, `kyselyOn` from `../sql.ts`, and `resolveTimestamp` (already imported). Add:

```ts
/**
 * Version 1 of one Completed job's Production Record, Confirmed, as
 * confirmProductionRecord writes it. It is built with the ERP's own loader and
 * builder, so its hash matches the live record and the page shows no change.
 * Tier 12 calls it last, after every row the record reads exists.
 */
export async function seedProductionRecord(ctx: Ctx): Promise<void> {
  const key = ctx.dataset.production.productionRecordJobKey;
  if (!key) return;
  const spec = ctx.dataset.production.jobs.find((job) => job.key === key);
  if (!spec || spec.completedDateOffset === undefined) {
    throw new Error(`Seed: production record job "${key}" has no completed date`);
  }
  const jobId = need(ctx.refs.documents, `job:${key}`);
  const data = await loadProductionRecordData(kyselyOn(ctx.client), ctx.companyId, jobId);
  if (!data) throw new Error(`Seed: production record job "${key}" was not found`);
  const record = buildProductionRecord(data, { timeZone: ctx.timeZone });
  await insertRow(ctx, "productionRecord", {
    jobId,
    version: 1,
    status: "Confirmed",
    formatVersion: PRODUCTION_RECORD_FORMAT_VERSION,
    snapshot: JSON.stringify(record),
    snapshotHash: hashProductionRecord(record),
    reviewedBy: ctx.userId,
    reviewedAt: resolveTimestamp(ctx.anchor, spec.completedDateOffset + 1, "15:00:00"),
    confirmedBy: ctx.userId,
    confirmedAt: resolveTimestamp(ctx.anchor, spec.completedDateOffset + 1, "16:00:00")
  });
}
```

   `insertRow` fills `companyId` and `createdBy` (`sql.ts:69-76`). If `completedDateOffset` is not a plain number type (`DayOffset`), STOP and report.
5. In `12-planning.ts`, import `seedProductionRecord` from `./06-production.ts`. Call `await seedProductionRecord(ctx);` as the last statement of `runTier12`, with the comment `// Last: the record freezes what every earlier tier wrote.`
6. In `validate.ts` `datasetScope` (line 8290), add `["production.productionRecordJobKey", production.productionRecordJobKey],` to `stories`.
7. In `validate.ts`, directly after the `genealogyJobKey` check (around line 4535), add a check: when `productionRecordJobKey` is not null, find the job with `dataset.production.jobs.find((job) => job.key === key)`. Fail with `` `production.productionRecordJobKey "${key}" is not a Completed job with a completed date` `` when the job is missing, its status is not `Completed`, or `completedDateOffset` is undefined.
8. In `coverage.ts`, add `productionRecord: 1,` after `productionQuantity: 11,` (each industry dataset seeds exactly one).
9. The interceptor steps aside under `app.dataset_apply` (Task 3), so a re-apply can delete the row. The table has no CHECK across nullable FKs, so it needs no `PARENT_CHECK_TABLES` entry.

**Verify:**
```bash
pnpm db:check:datasets
# Expected: every dataset passes both layers (validate, apply + re-apply), with no shortfall for productionRecord.
```

**Out of scope:** a Reviewed or Superseded demo version; the walkthrough dataset.

---

## Task 18: Write the docs page and update the AGENTS.md files

**Depends on:** 13
**Files:**
- Create: `docs/content/docs/reference/production-record.mdx`
- Modify: `docs/content/docs/reference/meta.json` — add `"production-record"` after `"jobs"`
- Modify: `docs/app/docs/layout.tsx` — add `"production-record"` after `"jobs"` in the `Production` group of `REFERENCE_GROUPS`
- Modify: `docs/content/docs/reference/jobs.mdx` — one sentence that links to the new page
- Modify: `apps/erp/app/modules/production/AGENTS.md` — a table row, 3 service functions, 1 concept paragraph
- Modify: `packages/database/AGENTS.md` — 2 rows in Key Exports
- Copy from (precedent): `docs/content/docs/reference/jobs.mdx` (frontmatter, `<StatusFlow>`, `<FieldTable>`)

**Steps:**
1. Read `.claude/skills/carbon-docs/SKILL.md:22-232`. The page type is a Reference entity page (decided here; do not ask again). Ground every claim in the code of Tasks 1–17.
2. Write the page:
   - Frontmatter: `title: Production Record`, `description: One page per job that shows what was made, by whom, with which lots, and freezes it when a reviewer confirms it.` (no unquoted colon).
   - Lead: what the record shows and that Carbon builds it from the job's data.
   - `<StatusFlow entity="productionRecord">` with `Reviewed`, `Confirmed` and `Superseded` (terminal).
   - Sections: "What the record contains" (a `<FieldTable>` of the 6 sections), "Review and confirm" (Edit reviews, Full confirms, a change after review refuses Confirm), "Corrections" (a new version with a reason; the previous one becomes Superseded), "Print and export" (A4 PDF with two signature boxes, CSV, JSON), and a `<Callout type="info">` that Job data stays editable and the frozen copy is the evidence.
   - Never name a customer or a real part number. Use neutral examples.
3. Add the page slug to `meta.json` and `REFERENCE_GROUPS`.
4. In `apps/erp/app/modules/production/AGENTS.md`:
   - Key Data Model: after the `productionQuantity` row, add `` | `productionRecord` | Frozen, versioned Production Record of a job: `snapshot` JSONB (`@carbon/database/production-record`), `snapshotHash`, status Reviewed → Confirmed → Superseded. Written only by the service functions; `check_production_record_lock` refuses edits and deletes of Confirmed and Superseded versions | ``.
   - Key Service Functions: add `getProductionRecord`, `reviewProductionRecord` (Edit) and `confirmProductionRecord` (Full), each with one line.
5. In `packages/database/AGENTS.md` Key Exports, add `./production-record` (client-safe: snapshot types, `buildProductionRecord`, `canonicalJson`, `productionRecordCsvRows`) and `./production-record-reads` (server-only: `loadProductionRecordData`, `hashProductionRecord`).
6. Run the STE-80 review pass on the docs prose you wrote.

**Verify:**
```bash
cd docs && pnpm exec fumadocs-mdx && cd .. && pnpm --filter @carbon/content test
# Expected: both commands exit 0.
```

**Out of scope:** a changelog entry; screenshots.

---

## Task 19: Fill the translations (main agent)

**Depends on:** 13
**Files:**
- Modify: `packages/locale/locales/*/erp.po`

**Steps:**
1. Run the `/translate` skill (`.claude/skills/translate/SKILL.md`). It extracts the new strings and fills every empty `msgstr` against `packages/locale/locales/glossary.json`.
2. Use "Production Record" as one term in every locale. Add it to the glossary if the skill asks.
3. Keep only the `.po` changes that belong to the new strings. Revert unrelated churn from `lingui:extract`.

**Verify:**
```bash
grep -c 'msgid "Production Record"' packages/locale/locales/de/erp.po
# Expected: 1, and the translate skill's merge script reports Remaining: 0.
```

**Out of scope:** the `mes` catalog (no MES string changed).

---

## Task 20: Run the heavy checks and the browser test (main agent)

**Depends on:** every other task
**Files:**
- Modify (generated): `apps/erp/app/routes/api+/mcp+/lib/tool-manifest.digest.json`

**Steps:**
1. 🛑 Run these in the main agent only, one at a time (they take the machine-wide heavy lock).
2. Run `pnpm generate:mcp`. Then run `pnpm check:manifest`.
3. Run the scoped typechecks and the checks in the Verify block.
4. Fix every failure in the code. Never add a baseline entry.
5. Run the `/test` skill on the running dev stack. Cover spec acceptance criteria 1–12:

| # | Browser or command check |
|---|---|
| 1 | A demo Completed job with tracked lots, untracked material, 3 operations, 2 people, a scrap entry and an output bin shows each in the right card |
| 2 | Purchase documents lists the lot receipts and PO numbers, never the untracked item |
| 3 | A user with View only on Jobs sees the page and no Review or Confirm button |
| 4 | An In Progress job shows "Review opens when the Job is completed."; a direct POST of `intent=review` returns the refusal |
| 5 | An Edit user reviews: V1 Reviewed with their name and time; a POST of `intent=confirm` by that user is refused |
| 6 | Add a production event after review; Confirm shows "The Job changed since the review. Review it again." |
| 7 | A Full user confirms V1; Task 5's test proves UPDATE and DELETE fail |
| 8 | Add a scrap entry; the banner shows; Review asks for a reason; Confirm makes V2 Confirmed and V1 Superseded |
| 9 | Task 10 case 1 (the job lock) and Task 5 case 9 (the unique index) prove one version per two calls |
| 10 | The V2 PDF is A4, shows "Job · v2 · locked date · Page X of Y" on every page, the reason and two signature boxes |
| 11 | The V1 CSV and JSON still show V1 data after V2 exists |
| 12 | Switch the language to German: every string on the page is translated |

   Also check: the demo company's seeded record shows V1 Confirmed with no change banner.

**Verify:**
```bash
pnpm check:manifest
# Expected: exit 0 (the digest matches).
pnpm exec turbo run typecheck --filter=erp
# Expected: success.
pnpm exec turbo run typecheck --filter=@carbon/documents --filter=@carbon/database --filter=@carbon/utils
# Expected: success.
pnpm exec biome check
# Expected: no error-severity finding.
pnpm --filter @carbon/checks exec vitest run src/run.test.ts
# Expected: passes.
pnpm --filter erp exec vitest run app/modules/production/production.production-record.test.ts && SUPABASE_DB_URL=… pnpm --filter @carbon/e2e exec vitest run database/production/production-record- && pnpm --filter @carbon/database exec vitest run src/production-record.test.ts src/authz src/access
# Expected: all pass, none skipped.
pnpm db:check:datasets && pnpm db:check:backups
# Expected: both succeed.
```

**Out of scope:** committing, pushing and the PR (the user asks for those).
