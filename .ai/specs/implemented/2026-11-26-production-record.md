# Production Record

Status: **Implemented** (on main, #2441). Edit document rules: `2026-12-04-production-record-document-edit.md`.
Date: 2026-11-26
Research: `.ai/research/2026-11-26-production-record.md`

## TL;DR

- Every Job gets a **Production Record**: one page that shows what was done, by whom, with which materials and lots, what was scrapped, what came out, and where the materials were bought.
- The record is built from data that Carbon already stores. Nobody types it in.
- At the end of a Job, one person reviews the record and a second step confirms it. Confirm freezes a copy as a numbered version.
- A correction never overwrites a confirmed version. It makes the next version, with a required reason.
- The record prints as an A4 PDF with two signature boxes, and downloads as CSV and JSON.
- Nothing else in Carbon changes: Job data stays editable, and no screen is blocked.

## Problem

A manufacturer must show an auditor the full history of one production run: every step, every material lot, every person, every machine, the scrap, the output lot and the purchase documents of the materials. Carbon stores all of this data, but on six different Job pages and in the stock ledger. No page puts it together, nothing records that someone checked it, and nothing freezes it.

## Goals

1. Show the complete record of one Job on one page, built from existing data.
2. Let one person review it and a person with Full access on Jobs confirm it.
3. Freeze each confirmed record as a version that nobody can change or delete.
4. Make corrections as new, linked versions with a reason.
5. Print it on A4 for a hand signature, and export it as CSV and JSON.

## Non-goals (this version)

| Not in this version | Why |
|---|---|
| Fields that the record does not hold | The CSV and JSON hold exactly what is on the record. A new field goes on the record first. |
| A warning for steps logged late | Steps are logged when they are done, so the check has no consumer. |
| Blocking edits to Job data after confirm | The frozen copy is the evidence. A change to live data shows a banner instead. |
| Purchase documents for untracked materials | Carbon keeps no link from an untracked issue to a receipt. Only lot- or serial-tracked materials show a receipt and a PO. |
| Saved signature images on the PDF | The PDF prints the names and dates from Carbon and an empty line for a hand signature. |
| The approvals engine (`approvalRequest`) | It is one-step and commercial-licensed. Review → confirm is two steps on one record. |

## Design

### What the record contains

The record is one object, version 1 of its format (`formatVersion = 1`). Every value is a display value (readable ids, names, formatted quantities). It holds no internal row ids, so a backup restore into another company needs no rewrite of the snapshot.

| Section | Rows | Source (see research Part A) |
|---|---|---|
| Header | Company name, address, tax id, VAT number. Job id, item made (readable id + name), quantity, location. Start date, end date, duration in days. | `company`; `job`. Start = the earliest `productionEvent.startTime` of the Job, else `job.releasedDate`. End = `job.completedDate`. Dates are in the company time zone. When the start is after the end, the duration is empty. |
| Custom fields (in the header, `job.customFields`) | One `{ name, value }` per Job custom field that holds a value, ordered by the definition's `sortOrder`, then name. | `job.customFields` and the active `customField` rows of table `job`, with `attributeDataType` for the type. Yes/No in English, a date as `YYYY-MM-DD`. A user, customer or supplier value shows the name: one query per type, scoped to the company. An id with no match shows as stored. |
| 1. Materials | One row per material line: step, item, description, batch or serial number, unit, quantity used. | Serial and batch: `trackedActivity` type `Consume` with `attributes @> {Job}`, net of `Unconsume`, through `trackedActivityInput` to `trackedEntity`. Inventory: net `itemLedger` Job Consumption per item over the whole job, step from the job's material line when unique. Non-Inventory: `jobMaterial.quantityIssued`. Serial and batch rows take the step from `jobMaterial.jobOperationId`. |
| 2. Steps | One row per Job operation, in method order: first date worked, the people who worked it, equipment, operation description, the material rows it used. | `jobOperation`; `productionEvent` (`startTime`, `employeeId`, `workCenterId`). Equipment = the work centers of its production events. Tools are not equipment. An operation with no production event shows no date and no person. |
| 3. Scrap | One row per scrap entry: item and its name, quantity, unit, reason, step. | `productionQuantity` with `type = 'Scrap'` and `scrapReason`; `jobMaterialScrap` with `scrapReason` (its Scrap activity names the row in the `Job Material Scrap` attribute; activities written before it are backfilled by the migration); a used part scrapped from the shop floor: `trackedActivity` type `Scrap` with the `Job Make Method` attribute (written only by `issue` `scrapTrackedEntity`), its input unit and its `Scrap Reason`. |
| 4. Output | Completed date, output batch or serial numbers, quantity, storage unit. Output with no batch and no storage unit lists no lot row. | `job.completedDate`, `job.quantityComplete`; `itemLedger` rows with `documentType = 'Job Receipt'` and `documentId = job.id` → `trackedEntity.readableId`, `storageUnit.name`. |
| 5. Purchase documents | One row per consumed lot and receipt it came from: item, description, batch, receipt number, PO number. | `trackedEntity.attributes->>'Receipt'` → `receipt.receiptId`, `receipt.sourceDocumentReadableId` when `sourceDocument = 'Purchase Order'`. A merged lot has no `Receipt` of its own: the loader follows `Merged From Entity IDs` back, up to 20 merges, and lists each receipt it finds. |
| Sign-off | Reviewed by + date, confirmed by + date, correction reason (version 2 and later). | `productionRecord` row. |

A Job with sub-assembly make methods includes the operations and materials of every make method of the Job.

### Lifecycle

```
(no row) ──Review──▶ Reviewed ──Confirm──▶ Confirmed ──(next version confirmed)──▶ Superseded
              ▲          │
              └─Review again (same version, new snapshot)
```

1. While no version exists, or the latest version is Confirmed, the page shows the **live** record, built on each load.
2. **Review** is available when the Job is `Completed` or `Closed` (`PRODUCTION_RECORD_REVIEWABLE_JOB_STATUSES`, `production.models.ts`). A Closed Job cannot be reopened, so Review must stay open after the close. Review builds the record, stores it as a snapshot and sets the version to `Reviewed`. It needs Edit on Jobs.
3. If a Confirmed version exists, Review makes the next version and requires a correction reason.
4. **Review again** on a `Reviewed` version replaces its snapshot with the current data and resets the reviewer.
5. **Confirm** needs Full on Jobs. The page offers it only when the version on screen is Reviewed. It sends that version's id and `snapshotHash`. Confirm runs these checks in order:
   1. It locks the `job` row, then the record row.
   2. If the Job is no longer `Completed` or `Closed`, it refuses with "Confirm opens when the Job is completed." This happens when someone reopened the Job after the review. The status is not a fact, so step 6 does not catch it.
   3. If the record is not one of the Job's versions, it refuses with "The production record could not be found."
   4. If the record is not Reviewed, it refuses with "Only a reviewed production record can be confirmed."
   5. If the record no longer has the sent hash, it refuses with "The production record changed since you opened it. Reload the page." This happens when someone reviewed it again.
   6. It reads the Job again. If its `factsHash` differs from the stored `factsHash`, it refuses with "The Job changed since the review. Review it again."
   7. It sets `Confirmed`, `confirmedBy` and `confirmedAt`. The UPDATE requires `status = 'Reviewed'` and the sent hash, so the guard holds without the locks too.
6. When version N is confirmed, version N − 1 becomes `Superseded` in the same transaction.
7. The same person can review and confirm.
8. While no version is Reviewed, the page compares the live `factsHash` with the Confirmed version's stored `factsHash`. The facts hash covers only what the Job owns, by id: quantities, instants in UTC, who and which work center worked each event, materials, lots, scrap, outputs, receipts and the stored custom field values. A rename of a person, item, work center or location, a change to the company's address or time zone, or a change to how the record is drawn does not change it. It does this on the live record and on the Confirmed version, not on a Superseded one. If they differ, it shows "The Job changed after version N was confirmed" and offers Review (a correction).

### Data model

One new table and one new enum, in the `production.jobs` page.

```sql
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
  "factsHash" TEXT NOT NULL,
  "correctionReason" TEXT,
  "previousRecordId" TEXT,
  "reviewedBy" TEXT NOT NULL REFERENCES "user"("id"),
  "reviewedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
  "confirmedBy" TEXT REFERENCES "user"("id"),
  "confirmedAt" TIMESTAMP WITH TIME ZONE,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id"),
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id"),
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  PRIMARY KEY ("id", "companyId"),
  FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE,
  -- NO ACTION is checked at the end of the statement: a Job with a record cannot be deleted,
  -- but a company delete cascades through both tables
  FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE NO ACTION,
  FOREIGN KEY ("previousRecordId", "companyId") REFERENCES "productionRecord"("id", "companyId") ON DELETE NO ACTION,
  CONSTRAINT "productionRecord_jobId_version_key" UNIQUE ("jobId", "version", "companyId"),
  CONSTRAINT "productionRecord_correction_check"
    CHECK ("version" = 1 OR "correctionReason" IS NOT NULL)
);
```

- Indexes on `companyId`, `jobId`, `previousRecordId`, `reviewedBy`, `confirmedBy`, `createdBy`, `updatedBy`.
- A partial unique index allows at most one `Reviewed` version per Job.
- A second partial unique index allows at most one `Confirmed` version per Job.
- The version number is the Job's `MAX(version) + 1`, read under a `FOR UPDATE` lock on the `job` row (concurrency rule 1).
- Authz: `productionRecord: company({ create: false, update: false, delete: false })`. Read follows the page default: View on a page of the production module. Only service functions write it, over Kysely.
- Immutability: a BEFORE interceptor `check_production_record_lock` refuses any UPDATE of a `Confirmed` row except `status` → `Superseded`, refuses any change to a `Superseded` row, and refuses DELETE of a `Confirmed` or `Superseded` row. A company deletion is not refused. Unlike `check_workflow_version_lock`, it applies to system writes too.
- Retention: a Confirmed version is never deleted while the company exists, so the 3-year rule holds.

Two nullable columns on `companySettings` hold the heading of the printed record (`20261204060000_production-record.sql`):

```sql
ALTER TABLE "companySettings"
  ADD COLUMN IF NOT EXISTS "productionRecordTitle" TEXT,
  ADD COLUMN IF NOT EXISTS "productionRecordSubtitle" TEXT;
```

- The Production settings page edits both in a "Production Record" card, through `updateProductionSettings`. A blank field clears the column.
- The PDF route reads them at print time. They are not in the snapshot or its hash.

### Service functions (`production.server.ts`)

| Operation | Gate | Does |
|---|---|---|
| `getProductionRecord({ jobId, version? })` | `production.jobs` View | The input schema parses `version`: a number, its digits as text, or `"live"`. With none, the Reviewed version, else live. Returns `record` (the record to show), `selected` (that version, null for live), every version (number, status, hash, who, when, reason), `jobReadableId`, `jobStatus`, `supersededBy` (for a Superseded version: the version confirmed next and its time) and `changedSinceConfirmed`. It builds the live record only when the live record or the Confirmed version is shown. |
| `reviewProductionRecord({ jobId, correctionReason? })` | `production.jobs` Edit | Lifecycle steps 2–4, in one `ctx.transaction`. |
| `confirmProductionRecord({ jobId, recordId, snapshotHash })` | `production.jobs` Full | Lifecycle steps 5–6, in one `ctx.transaction`. It builds the record once, under the locks. Status write names its from-state (`Reviewed`). |

Building blocks in `packages/database/src/production-record-reads.ts` (`@carbon/database/production-record-reads`):

- `loadProductionRecordData(db, companyId, jobId)`: the reads, over Kysely, one query per source table, no query per row. Kysely is needed because `itemLedger` is readable only with the inventory or accounting page.
- `hashProductionRecord(record)`: SHA-256 of the canonical JSON. Stored as `snapshotHash`: the snapshot's integrity.
- `hashProductionRecordFacts(data)`: SHA-256 of the canonical JSON of `productionRecordFacts(data)`, the facts the Job owns by id. Stored as `factsHash`: what "the Job changed" compares (`productionRecordChanged`).

Building blocks in `packages/database/src/production-record.ts` (`@carbon/database/production-record`):

- `buildProductionRecord(data, { timeZone })`: pure. Turns the rows into the record object. It sorts every list in a fixed order, so the same data always gives the same hash.

Building blocks in `production.service.ts`:

- `getProductionRecordJob(db, companyId, jobId)`: the Job's readable id and status, or none when the Job is not the company's.
- `getProductionRecordVersions(db, companyId, jobId)`: every version of the Job, newest first.
- `getProductionRecordSnapshot(db, companyId, recordId)`: the snapshot of one version.
- `reviewProductionRecordVersion(ctx, args, load?)`: lifecycle steps 2–4, under the `job` row lock.
- `confirmProductionRecordVersion(ctx, args, load?)`: lifecycle steps 5–6.

Both blocks take the transaction's `ServiceContext` and return `ctx.error(category, message)` to refuse. The returned `CarbonError` rolls the transaction back. `load` is the test seam for `loadProductionRecordData`.

### UI

- The Job header's view menu (`JobHeader.tsx`) gets **Production Record** next to Events and Quantities. It shows for every company.
- Route `apps/erp/app/routes/x+/job+/$jobId.record.tsx`. The page copies the layout of the Job details page: a card per section with a plain table, the record's version and status badge at the top, and the sign-off card at the bottom.
- Actions in the page header: **Review** (Edit, Job `Completed` or `Closed`; opens a dialog with a required reason when a Confirmed version exists), **Confirm** (Full, the version on screen is `Reviewed`), and **Download** (PDF, CSV, JSON).
- A version selector shows each saved version. The page shows the selected version's snapshot, not the live data.
- Before the Job is Completed or Closed, the page shows the live record and the text "Review opens when the Job is completed."
- The page and the PDF, CSV and JSON routes show `record` as the service function returns it. The PDF, CSV and JSON routes share `getProductionRecordDownload` (`apps/erp/app/utils/production-record.server.ts`). A download with no `version` serves the live record.

### PDF

- Component `packages/documents/src/pdf/ProductionRecordPDF.tsx`. It copies `ContractFinancingRequestPDF`: `Template` (A4) + `Header` + body + `Footer`.
- Route `apps/erp/app/routes/file+/job+/$jobId.record[.]pdf.tsx?version=N`. No `version` prints the live record.
- The first page header prints `productionRecordTitle`, else "Production Record". Under it, the header prints the lines of `productionRecordSubtitle`.
- The Job header block lists the custom fields after the duration.
- Every page shows the Job id, version, lock date and "Page X of Y" through the `Footer` document id slot. A live or Reviewed record prints "Not confirmed" in place of the lock date. A Superseded version prints "superseded by v<N>" in its place.
- A Superseded version prints "Superseded by version N on <date>" in bold under the header.
- The last page has two signature boxes side by side: "Reviewed by" and "Confirmed by". Each box prints the name and date from Carbon and an empty line for a hand signature. The markup copies `ApprovalBlock.tsx` without the image.
- A version 2 or later prints its correction reason under the header.

### Export

- `apps/erp/app/routes/api+/job.$jobId.record[.]csv.tsx` and `…record[.]json.tsx`, same `?version=N` rule, gate `production.jobs` View.
- JSON: the record object as stored, with `jobId`, `version`, `status`, `formatVersion`.
- CSV: one row per entry of every section. Columns: `jobId, version, status, section, row, date, step, item, description, batch, unit, quantity, reason, people, equipment, receipt, purchaseOrder, storageUnit, field, value`. A column that does not apply to a section is empty. Section `Custom Fields` has one row per custom field, with `field` and `value`. It uses `encodeCsv`, which strips formula prefixes.

### Docs and demo data

- A docs page under `docs/content` explains the record, the review → confirm flow and corrections.
- Each demo dataset gets one Completed Job with a Confirmed version 1, and `datasets/coverage.ts` gets a floor for `productionRecord`.

## Design decisions

| # | Decision | Chosen | Why |
|---|---|---|---|
| 1 | What locks at confirm | A frozen copy (snapshot) per version | User answer. Blocking Job edits would touch stock flows across many screens. |
| 2 | Name | Production Record | User answer. The general manufacturing term, for any industry. |
| 3 | Who sees it | Every company, no setting | User answer. It only reads data the Job already has. |
| 4 | Step rows | One per operation | User answer. |
| 5 | Equipment | Work centers of the step's production events only | User answer. A tool on the routing is not proof that it was used. |
| 6 | Same person reviews and confirms | Allowed | User answer. |
| 7 | When review opens | Job `Completed` or `Closed` | User answer. The output exists only after completion. A Closed Job cannot be reopened, so its record must stay reviewable. |
| 8 | Correction | New version, reason required, previous becomes Superseded | User answer. A confirmed version is never overwritten. |
| 9 | Export | CSV + JSON of the record fields only | User answer. |
| 10 | Permissions | Review = Edit on Jobs, Confirm = Full on Jobs | User answer. |
| 11 | Signature boxes | Name + date from Carbon, empty line | User answer. |
| 12 | Snapshot form | JSONB + `formatVersion` + per-Job `version` | Copies `projectBaseline`. Nothing is restored from it, so the PO-version lesson about JSONB does not apply. |
| 13 | Confirm after data changed | Refused; review again | Confirm must lock what the reviewer saw. The hash makes the check exact. |
| 14 | Immutability | RLS denies writes + a BEFORE interceptor that also stops system writes | RLS alone does not stop Kysely writes (research Part B §3). |
| 15 | Approvals engine | Not used | One-step and commercial-licensed (research Part B §2). |
| 16 | Snapshot values | Display values only, no row ids | A restore into another company rewrites FKs, not JSON. |
| 17 | Untracked materials in Purchase documents | Left out | No stored link from an untracked issue to a receipt (research Part A §7). |
| 18 | Fields outside the Job's data | Not on the record | User answer: the record holds only data that Carbon already stores. |
| 19 | Licence | AGPL (not `packages/ee/`) | General feature in the production module. |
| 20 | A return with no material picked | `issueMaterial` takes it from the job's lines of the item, this step's lines first, and adds no line. It refuses a return above what those lines hold. It never lowers a Make to Order line. Ships in its own pull request, not with this feature. | A return used to add a second line with a positive `quantityIssued`. The part then looked issued twice, on the Job and on the record. |

## Acceptance criteria

1. A Completed Job that used 2 batch-tracked materials and 1 untracked material, ran 3 operations by 2 people, scrapped 1 unit with a reason and completed into a named storage unit shows all of it on its Production Record page, in the right sections.
2. The batch-tracked materials show their receipt number and PO number in Purchase documents. The untracked material does not appear there.
3. A user with View on Jobs sees the page but no Review or Confirm button.
4. On a Job that is In Progress, Review is not offered and the server refuses a direct call.
5. A user with Edit reviews the record; version 1 is `Reviewed` with their name and time. A user with only Edit cannot confirm; the server refuses.
6. If a production event changes between review and confirm, Confirm is refused with "The Job changed since the review. Review it again."
7. A user with Full confirms; version 1 is `Confirmed`. A direct SQL UPDATE of its snapshot, or a DELETE of it, fails.
8. After a scrap entry is added to the confirmed Job, the page shows "The Job changed after version 1 was confirmed". Review then requires a reason, and confirming makes version 2 `Confirmed` and version 1 `Superseded`.
9. Two concurrent Review calls on the same Job make one version, not two.
10. The PDF of version 2 is A4, shows "Job id · v2 · locked date · Page X of Y" on every page, the correction reason, and two signature boxes with names and dates.
11. The CSV and JSON of version 1 still show version 1's data after version 2 exists.
12. Every string on the page is translated in the `.po` catalogs. The PDF prints English, like every PDF in Carbon.
13. If someone reviews again between page load and Confirm, Confirm is refused with "The production record changed since you opened it. Reload the page."
14. The Confirm button shows only when the version on screen is Reviewed.
15. An untracked stocked material that was issued, partly returned and backflushed shows the net quantity the job used.
16. A used serial scrapped from the shop floor shows in Scrap with its reason.
17. The PDF of a Superseded version 1 shows "Job id · v1 · superseded by v2 · Page X of Y" on every page and "Superseded by version 2 on <date>" under the title. The page shows the same line as a banner.

## Open questions — resolved

- [x] What locks at confirm? — **Answer:** a frozen copy per version; Job data stays editable and a change shows a banner.
- [x] Does the record hold fields that Carbon does not store? — **Answer:** no, only data that Carbon already stores.
- [x] Is it industry-specific? — **Answer:** no. A general per-Job record for any manufacturer.
- [x] Name? — **Answer:** Production Record.
- [x] Who sees it? — **Answer:** every company.
- [x] Step rows? — **Answer:** one per operation.
- [x] Equipment? — **Answer:** work centers only (changed 2026-11-30).
- [x] Can one person review and confirm? — **Answer:** yes.
- [x] When does review open? — **Answer:** after the Job is Completed.
- [x] Reason on a correction? — **Answer:** required.
- [x] Export contents? — **Answer:** exactly what is on the record.
- [x] Permissions? — **Answer:** review = Edit, confirm = Full on Jobs.
- [x] Signature boxes? — **Answer:** name + date from Carbon, empty line to sign.

## Changelog

- 2026-11-26: First draft after the design interview.
- 2026-11-26: Review fixes: reads limited to the production module, Confirm checks the hash the confirmer saw, untracked usage from `jobMaterial.quantityIssued`, shop-floor scrap added.
- 2026-11-26: Second review fixes: Confirm shows only on the Reviewed version on screen, and its final UPDATE requires the hash. Stocked untracked usage is the net Job Consumption per item. The authz line, the service signatures and the building blocks match the code.
- 2026-11-30: The header adds the Job's custom fields. Equipment is the work centers only; tools are gone. Two `companySettings` columns set the PDF title and subtitle.
- 2026-12-01: Decision 20: a return with no material picked draws down the job's lines and adds no line. Operation scrap names the item of its make method. A partial batch scrap matches its Unscrap on the split lot.
- 2026-12-01: Review also opens on a Closed Job. `getProductionRecord` returns only the record to show and parses `version` in its input schema. The building blocks refuse with `ctx.error`.
- 2026-12-01: Third review fixes. A Superseded version says so: the PDF footer prints "superseded by v<N>", a line under the title gives the version and date that replaced it, and the page shows a banner. `getProductionRecord` returns `supersededBy` for this. Callers load the record through `loadProductionRecord`, and both writes of a snapshot spread `productionRecordSnapshotColumns`. A snapshot of another `formatVersion` is not shown. Acceptance criterion 12 covers the page, not the PDF: no PDF in Carbon is translated.
- 2026-12-02: "The Job changed" compares `factsHash`, the hash of only the facts the Job owns by id, not the hash of the rendered record. A rename elsewhere or a new company time zone no longer flags every Confirmed version or refuses every pending Confirm. `snapshotHash` stays as the snapshot's integrity.
- 2026-12-02: Fourth review fixes. Confirm refuses a Job reopened since the review. `factsHash` is NOT NULL, and the four migrations of this feature are one. After Review the page opens the version it saved.
- 2026-12-03: Fifth review fixes. Decision 20 moves to its own pull request. A merged lot lists the receipts of the lots merged into it. The scrap link reads the `Job Material Scrap` attribute, not an equal `createdAt`. A partial unique index keeps one Confirmed version per Job. Confirm hides on a reopened Job. A start after the end gives no duration.
