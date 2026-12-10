# Photo capture on Inspection steps

> Status: implemented (on main, #2415)
> Author: Dane Albaugh
> Date: 2026-12-01

## TLDR

An engineer adds a numbered list of named photos to an Inspection step, for example "Aligned with Weld", "Clocked 90° to right" and "Top View". Each photo is required or optional and can have a reference image that shows the correct shot. A step setting decides if the MES keeps the full-resolution photo or makes it smaller before the upload. In the MES, the operator works through the photos one at a time, with the reference image next to the photo. **Take photo** opens the device camera and **Choose file** opens the file picker. Record stays disabled until every required photo has a file, and the server refuses the record for the same reason. Each photo is a row in a new child table of `jobOperationStepRecord`. That table is the only place an Inspection photo lives, and later work can use it for other inspection files. The ERP job views show every photo with its label. The work ships in 2 PRs. Research: `.ai/research/inspection-photo-capture.md`. Source: a customer request for named inspection photos.

## Overview diagram

```mermaid
sequenceDiagram
    participant E as "Engineer (ERP)"
    participant S as "Step tables"
    participant G as "getMethod copy"
    participant O as "Operator (MES)"
    participant B as "Storage bucket"
    participant R as "Record route"
    participant F as "jobOperationStepRecordFile"
    E->>S: "Save Inspection step with photoCaptures"
    S->>G: "Copy step to job"
    G->>O: "jobOperationStep with photoCaptures"
    O->>B: "Resize, then upload each photo"
    O->>R: "Record: pass/fail + file paths"
    R->>R: "Refuse if a required photo is missing"
    R->>F: "Write record + step files in one transaction"
```

## Problem Statement

1. An operator cannot open the device camera from the MES. The upload area uses `react-dropzone` with no `capture` attribute, so a phone shows the file picker.
2. An Inspection step accepts one optional file in `jobOperationStepRecord.value`. Nothing forces the operator to take a photo.
3. A step cannot ask for photos from more than one angle, and it cannot show the operator what each photo must look like.

A typical request asks for 6 numbered views in a fixed order:

1. Aligned with Weld
2. Clocked 90° to right
3. Clocked 180° to right
4. Clocked 270° to right
5. Top View
6. Down View

Each view has a reference photo that shows the correct shot. Some parts need 8 views. The photos are kept for first article (FA) and traceability.

## Proposed Solution

1. Add a `photoCaptures` JSONB column to 5 step tables. It holds `{ "items": [...], "keepFullResolution": false }`. The list order is the order the operator follows.
2. Show a **Photos** editor on the Inspection step form in each ERP step editor.
3. Carry `photoCaptures` through every step copy path. Prove the main paths with a database test.
4. Add the `jobOperationStepRecordFile` table. One row holds one photo of one step record. A migration moves the existing Inspection photos from `value` into this table.
5. Replace the dropzone in the MES record window for Inspection steps with a guided photo sequence.
6. Enforce required photos in 4 places:
   1. the record window
   2. the record route
   3. the batch record route
   4. the **Complete all steps** override
7. Show every photo with its label in 3 ERP views: the job **Steps** tab, the job Bill of Process and Traceability.
8. Let the operator take the photos once in the batch view (PR 2).

### Terms

| Term | Meaning |
|------|---------|
| photo capture | One item in a step's `photoCaptures.items`: an id, a label, a required flag and an optional reference image. |
| required photo | A photo capture with `required: true`. |
| reference image | An example photo that the engineer adds to a photo capture. It shows the operator the correct shot. |
| step file | One row in `jobOperationStepRecordFile`. |
| photo sequence | The MES control that steps the operator through the photo captures in order. |

### Rules

| # | Rule |
|---|------|
| 1 | Only an Inspection step uses `photoCaptures`. The validators drop it for every other type. |
| 2 | A required photo has no Not Applicable option. The record waits until it has a file. |
| 3 | A photo capture holds at most 1 step file for each step record. |
| 4 | The operator cannot add photos beyond the photo captures. |
| 5 | If an Inspection step has no photo captures, the record window shows one optional photo, labelled "Photo". This is the same as today's single optional file. |
| 6 | Pass/fail stays in `booleanValue`. A photo never sets it. |
| 7 | Step files are the only place an Inspection photo lives. Carbon writes `value = null` on an Inspection record. |
| 8 | When the operator deletes (undoes) a step record, Carbon deletes its step files. The nightly cleanup then deletes their storage objects (rule 20). |
| 9 | **Complete all steps** skips each Inspection step that has a required photo. |
| 10 | In the batch view, the operator takes each photo once. Each job gets its own copy of each photo. |
| 11 | The File step type does not change. |
| 12 | A step has at most 10 photo captures. |
| 13 | The operator can take the photos in any order. The sequence suggests the list order and moves to the next photo after each one. |
| 14 | Carbon never deletes a reference image when an engineer removes it from a step. Copied steps share the same storage object. |
| 15 | If `keepFullResolution` is false, the MES makes each photo at most 3000 px on its long edge, as JPEG, before the upload. If it is true, the MES uploads the original. HEIC always becomes JPEG. |
| 16 | When the operator records a step again, Carbon keeps each unchanged step file with its original `createdBy` and `createdAt`. It deletes only the removed files and inserts only the new files. |
| 17 | A step file stores the photo capture label at the time of the photo. A later rename of the photo capture does not change it. |
| 18 | If an engineer removes a view after a unit was recorded, that view's photo stays with the record as history. A re-record leaves it alone. The MES record window shows it read-only under **Earlier photos**, and the ERP views show it with the label it was taken with. Only an undo deletes it. |
| 20 | The nightly cleanup job deletes each object in an Inspection step's folder that no step file names and that is older than 24 hours. Nothing else deletes a photo's object: not the record route, not the undo, not the browser. |
| 21 | A photo counts only if storage holds its object as an image. The server reads the object's content type and file name from storage, never from the request. |
| 22 | One storage object belongs to one step file. A record cannot name another record's photo. |
| 19 | The MES resizes a photo in the browser (`createImageBitmap` and a canvas), so the EXIF orientation of a phone photo is applied to the stored pixels. |

### Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Where the photo list lives | A `photoCaptures` JSONB column on 5 step tables: `procedureStep`, `methodOperationStep`, `quoteOperationStep`, `jobOperationStep`, `assemblyInstructionStep` | The step tables already carry `listValues` this way. 11 of the 15 `getMethod` cases spread a full row, so they carry a new column with no change. A child definition table would need a new copy in every path. ION copies fields into the run step in the same way. |
| `qualityDocumentStep` | No column | It has no editor and no copy path to a job, so nothing would write the column. |
| JSON shape | An object `{ "items": [...], "keepFullResolution": false }`, not a bare array | Most step copies spread a full row into a Kysely insert. The driver sends a JS array as a Postgres array literal, which `jsonb` rejects (`.ai/lessons.md`, "A JS array bound for a jsonb column must be stringified on the Kysely path"). The driver sends an object as JSON text, so every spread copy works. The object also holds the step-level resolution setting. |
| Shared code for the list | `packages/utils/src/photo-captures.ts` (`@carbon/utils/photo-captures`): the type, the zod schema, a tolerant parser and the required-photo check | The ERP and the MES both read the list. The required-photo check is a pure decision, so it gets a unit test there. `@carbon/utils` already depends on zod. |
| Photo capture id | A `nanoid` string in the JSON item, made by the ERP editor | A step file points at a photo capture through it. The id stays the same through every copy. |
| Where photos live | A new child table `jobOperationStepRecordFile` | User decision. Later work can store torque curves, CSV files and other data points here. Follows ION's `FileAttachment`. |
| One place for photos | Move existing Inspection photos from `value` into step files in the migration. Write `value = null` on Inspection records. Readers read step files only. | Two places for one photo means every reader handles two shapes. The quality PDF and the customer portal do not read an Inspection `value` today. |
| Older tablet pages | If an Inspection request has no `files` and has a `value`, the server treats `value` as one file with no photo capture. The record window sends `filesSent`; a request without it and with no photo keeps the record's photos | A tablet with an old page still records a step with no photo captures, and its Update does not delete a photo it cannot show. A step with a required photo refuses, as it must. |
| Label on the step file | A `label` column, copied from the photo capture when the operator records the step | The history keeps the label the operator saw. The ERP views and a later export do not need to read the step's JSON. |
| Re-recording a step | Keep unchanged step files, delete removed ones, insert new ones | Keeps who took each photo and when. That is the audit trail FA needs. |
| Count rule or named photos | Named photos, each with a required flag | User decision. Research: no product uses a count rule. A count cannot say which angle is missing. |
| Not Applicable on a required photo | Not allowed | User decision (rule 2). |
| Extra photos | Not allowed | User decision (rule 4). |
| Step types | Inspection only | User decision. |
| Undo of a step record | Delete the step files and the storage objects | User decision (rule 8). |
| **Complete all steps** override | Skip Inspection steps with a required photo | User decision (rule 9). |
| Batch view | Upload each photo once, then copy it into each other job's folder with the storage `copy` call | User decision. 8 views for 10 jobs is 8 uploads from the phone, not 80. Each job owns its own object, so an undo on one job deletes only that job's copy. |
| Inspection step with no photo captures | One optional photo | User decision (rule 5). Keeps today's behavior for every existing step. |
| ERP scope | Show all photos in 3 views. Batch export goes to a later spec. | User decision. |
| Reference image | An optional `referenceImagePath` on each photo capture, uploaded in the ERP | User decision. The request shows an example shot ("target image on the left") for each view. The path sits in the JSON item, so every copy path carries it. |
| Reference image upload path | `{companyId}/parts/{nanoid}.{ext}`, HEIC converted to JPEG | The step slide upload in `BillOfProcess.tsx` uses this path and this conversion. |
| Reference image path check | None beyond the zod shape | Each company has its own bucket. The `storage()` wrapper in `@carbon/files` refuses a path under another company. Carbon never deletes a reference image, so a wrong path cannot remove a file. |
| MES layout | A guided photo sequence, one photo capture at a time | User decision. It fits a phone screen and a list of 8 views. A numbered strip lets the operator go back to any view. |
| Photo captures for each step | At most 10 | Keeps the numbered strip on one row of a tablet. The six-view example has 6 views and some parts need 8. Only the zod schema holds the limit. |
| Photo resolution | A **Keep full resolution** switch on the step, off by default. Off: the MES resizes to 3000 px on the long edge, JPEG quality 85. | User decision. A phone photo is 3 MB to 12 MB, and 8 views are close to 100 MB for each unit on shop Wi-Fi. 3000 px is about 0.5 MB to 1.5 MB. An engineer turns the switch on when FA needs full detail. |
| Resize code | `downscalePhoto` in `@carbon/files/media` decodes with the browser's `createImageBitmap(file, { imageOrientation: "from-image" })`, then scales and encodes on a canvas. `fitWithin` computes the size and has a unit test. | The jSquash decoder ignores the EXIF orientation, so a portrait phone photo was stored sideways (self-review). The browser decoder also needs far less memory than a 50-megapixel WebAssembly buffer. |
| Native camera | `<input type="file" accept="image/*" capture="environment">` behind **Take photo** | Follows ION, MasterControl Mx and Tulip. No new dependency. |
| Record and step files in one write | A Kysely transaction through `getDatabaseClient()` in the MES | Root `AGENTS.md`: a chain of Supabase-client writes is not a transaction. MES routes already use `getDatabaseClient()`. |
| Where the server checks required photos | `insertAttributeRecord` and `insertBatchStepRecords` | Both write paths check. An old tablet page cannot skip the rule. Follows ION and 1factory. |
| Step file path check | Each path must start with `{companyId}/job/{operationId}/{stepId}/`, its object must exist in storage as an image, and `("companyId", "path")` is unique | The API is the source of truth: a made-up path does not satisfy a required photo, and one record cannot take another record's photo. |
| Storage deletes | Only the nightly `cleanup` job deletes photo objects (`findUnusedInspectionPhotos`) | A delete in the request was one attempt with no retry. The job reads current state, so it is safe to run again, and the browser needs no cleanup code. |
| One write path | `writeStepRecords` serves the single record and the batch record | One transaction locks the steps, reads the stored objects once, checks every record, then writes records and step files. |
| Realtime | No broadcast on the new table | The record route writes the step files in the same transaction as the record and sets `updatedAt` on the record. The existing `jobOperationStepRecord` broadcast refreshes the MES. |
| Cross-company restore | Match `jobOperationStepRecordFile.path` by table in `company-backup.transforms.ts`, and rewrite each `referenceImagePath` in `photoCaptures` | `STORAGE_PATH_COLUMNS` is keyed by column name, so a `path` entry would rewrite the `path` of every table. |
| Copy path proof | A database test in `e2e/database/production/` | A text search proves that a word exists, not that a copy works. Precedent: `e2e/database/production/job-get-method-guard.test.ts`. |
| MCP and AI tool inputs | Not in this change | Not requested. The 10 `defineServiceFn` step operations keep their inputs. A later change can add `photoCaptures`. |
| Delivery | 2 PRs. PR 1: everything except the batch photo screen. PR 2: the batch photo screen. | Each PR is easier to review. PR 1 is complete on its own: the batch route refuses a missing required photo, and the batch window sends the operator to the job. |
| Multi-tenancy (heuristic 1) | `companyId`, composite PK `("id", "companyId")`, `id('srf')` | `.claude/rules/conventions-database.md`. |
| RLS (heuristic 3) | Authz manifest entry `company({ read: "employee", create: "employee" })`, the same as `jobOperationStepRecord`. A generated `*-policies` migration. | `.claude/rules/authz-manifest.md`. Migrations do not write policies by hand. |
| Service shape (heuristic 2) | MES: extend `insertAttributeRecord`, `insertBatchStepRecords`, `deleteAttributeRecord` and `completeAllStepsForUnit`. ERP: extend the step upserts. Each returns `{ data, error }` or `{ error, refusal }` as today. | Keeps the existing call sites. |
| Permissions (heuristic 4) | No change | The MES routes keep `authorize(request, {})`. The ERP step routes keep their current scopes. |
| Forms (heuristic 5) | `photoCaptures` goes in one hidden input as a JSON string. A zod schema parses it. | The list has 4 fields for each row, and `ArrayInput` holds strings only. |
| Module layout (heuristic 6) | New ERP components `apps/erp/app/components/Form/PhotoCaptures.tsx` and `apps/erp/app/components/StepFileThumbnails.tsx`. New MES component `apps/mes/app/components/JobOperation/components/PhotoSequence.tsx`. No new module files. | The editors and the views share one component each. |
| Backward compatibility (heuristic 7) | `photoCaptures` is null on every existing row. Null means no photo captures and no full resolution. No public API changes shape. | The ERP readers change in the same PR as the migration that moves the photos. |

## Data Model Changes

### Step tables

Add one nullable column to `procedureStep`, `methodOperationStep`, `quoteOperationStep`, `jobOperationStep` and `assemblyInstructionStep`:

```sql
ALTER TABLE "procedureStep" ADD COLUMN IF NOT EXISTS "photoCaptures" JSONB;
-- repeat for the other 4 step tables
```

Shape, checked by zod:

```json
{
  "keepFullResolution": false,
  "items": [
    {
      "id": "Vx3k9q",
      "label": "Aligned with Weld",
      "required": true,
      "referenceImagePath": "co_123/parts/a8Hk2LmQ.jpg"
    },
    {
      "id": "p2LmQa",
      "label": "Top View",
      "required": false,
      "referenceImagePath": null
    }
  ]
}
```

- If `items` is empty and `keepFullResolution` is false, the validators store null.
- If `items` is empty and `keepFullResolution` is true, the step has the single optional photo, kept at full resolution.

### Step files

```sql
CREATE TABLE IF NOT EXISTS "jobOperationStepRecordFile" (
  "id" TEXT NOT NULL DEFAULT id('srf'),
  "companyId" TEXT NOT NULL,
  "stepRecordId" TEXT NOT NULL,
  -- The photo capture this file answers. Null for the single optional photo
  -- of a step with no photo captures.
  "photoCaptureId" TEXT,
  -- The photo capture label when the operator took the photo.
  "label" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "fileName" TEXT NOT NULL,
  "contentType" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id"),
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id"),
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "jobOperationStepRecordFile_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "jobOperationStepRecordFile_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE,
  CONSTRAINT "jobOperationStepRecordFile_stepRecordId_fkey" FOREIGN KEY ("stepRecordId")
    REFERENCES "jobOperationStepRecord"("id") ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "jobOperationStepRecordFile_stepRecordId_photoCaptureId_key"
  ON "jobOperationStepRecordFile" ("stepRecordId", COALESCE("photoCaptureId", ''));
CREATE UNIQUE INDEX IF NOT EXISTS "jobOperationStepRecordFile_companyId_path_key"
  ON "jobOperationStepRecordFile" ("companyId", "path");

ALTER TABLE "jobOperationStepRecordFile" ENABLE ROW LEVEL SECURITY;
```

- `jobOperationStepRecord` has a single-column PK `"id"`, so the FK to it uses `"stepRecordId"` alone.
- The unique index enforces rule 3. It also serves the FK.
- RLS: add `jobOperationStepRecordFile: company({ read: "employee", create: "employee" })` to `packages/database/src/authz/manifest.ts`. Generate the policies migration with the authz command.
- Event triggers: none. See the Realtime row in Design Decisions.
- Precedent migrations: `20261117120000_job-material-scrap.sql` and `20261117120100_job-material-scrap-rls.sql`.

### Moving existing Inspection photos

The same migration moves each existing Inspection photo into a step file with 2 plain statements, then clears `value`. It moves a `value` only when it is a path under the company's folder: other text stays where it is. The schema keeps no function and no CHECK constraint for this feature.

```sql
INSERT INTO "jobOperationStepRecordFile"
  ("companyId", "stepRecordId", "photoCaptureId", "label", "path", "fileName",
   "sortOrder", "createdBy", "createdAt")
SELECT r."companyId", r."id", NULL, 'Photo', r."value",
       regexp_replace(r."value", '^.*/', ''), 0, r."createdBy", r."createdAt"
FROM "jobOperationStepRecord" r
JOIN "jobOperationStep" s ON s."id" = r."jobOperationStepId"
WHERE s."type" = 'Inspection'
  AND r."value" LIKE r."companyId" || '/%'
ON CONFLICT DO NOTHING;

UPDATE "jobOperationStepRecord" r
SET "value" = NULL
FROM "jobOperationStep" s
WHERE s."id" = r."jobOperationStepId"
  AND s."type" = 'Inspection'
  AND EXISTS (
    SELECT 1 FROM "jobOperationStepRecordFile" f
    WHERE f."stepRecordId" = r."id" AND f."path" = r."value"
  );
```

- Both statements are safe to run again: the unique index stops a second insert, and the update only touches rows that still have a `value`.
- The update only clears `value` when a step file exists, so no photo is lost.
- The update changes no other column. It deletes no row.

```mermaid
erDiagram
    jobOperationStep ||--o{ jobOperationStepRecord : "has"
    jobOperationStepRecord ||--o{ jobOperationStepRecordFile : "has"
    jobOperationStep {
        jsonb photoCaptures
    }
    jobOperationStepRecordFile {
        text stepRecordId
        text photoCaptureId
        text label
        text path
    }
```

## API / Service Changes

### Shared module (`@carbon/utils/photo-captures`)

- `photoCapturesSchema`: the object shape. It checks 4 things:
  1. Each label is not blank after a trim.
  2. No two labels are the same, case-insensitive.
  3. The list has 10 items or fewer.
  4. No two ids are the same.
- `parsePhotoCaptures(value)`: returns `{ items, keepFullResolution }` from the stored JSON. Bad items are dropped.
- `hasRequiredPhoto(value)`.
- `checkStepFiles({ stepType, photoCaptures, files, stored, held, pathPrefix })`: the pure required-photo decision. `stored` maps each submitted path to its content type, read with `findStoredContentTypes`. `held` is what the record already stores: a file it holds for the same view skips the folder and storage checks, so a migrated photo in an older folder, or one that is not an image, does not block a re-record. It returns the files to store, with `label` and `sortOrder`, or a refusal message.
- `submittedStepFiles(files, legacyValue)`: if the request has no files, it turns an older client's `value` into one file with no photo capture.

### Image resize (`@carbon/files`)

- Add `fitWithin(width, height, maxDimension)` and `downscalePhoto(file: File, maxDimension: number): Promise<File>` to `packages/files/src/media/image.ts` (`@carbon/files/media`). `ImageShapeOptions` does not change.
- `downscalePhoto` decodes with `createImageBitmap(file, { imageOrientation: "from-image" })`, scales on a canvas and encodes JPEG at quality 85. It returns the original file if decoding fails or it runs outside a browser. A JPEG that already fits keeps its bytes.

### ERP validation and upserts

- `apps/erp/app/modules/shared/shared.models.ts` adds `stepPhotoCapturesInput`, which parses the JSON string from the form with `photoCapturesSchema`.
- Add `photoCaptures: stepPhotoCapturesInput` to `operationStepValidator`, `procedureStepValidator` and the `assemblyInstructionStepFields` that `assemblyInstructionStepValidator` uses.
- The validators do not null `photoCaptures`. Each step save calls `photoCapturesColumn(type, photoCaptures)` (`@carbon/utils/photo-captures`): it writes null if `type` is not `Inspection`, and writes nothing if the request sent no list.
- The step upserts write the parsed object: `upsertProcedureStep`, `upsertMethodOperationStep`, `upsertQuoteOperationStep`, `upsertJobOperationStep`, `upsertAssemblyInstructionStep` and `newAssemblyStepColumns`.

### Copy paths that need `photoCaptures` by name

These paths list columns by hand. All other paths spread the full row and need no change.

| Path | Location |
|------|----------|
| `getMethod` jobMakeMethodToItem | `production.service.ts` (about line 21531) |
| `getMethod` jobToItem | `production.service.ts` (about line 21879) |
| `getMethod` jobToJob | `production.service.ts` (about line 22540) |
| `getMethod` procedureToOperation (insert and update) | `production.service.ts` (about lines 23006 to 23119) |
| `syncAssemblyInstructionToOperation` (select and payload) | `production.service.ts` (about lines 11446 and 11633) |
| `insertAssemblyDataForJobOperation` | `production.service.ts` (about line 26476) |
| `CORRECTION_STEP_COLUMNS` | `production.service.ts` (about line 16876) |
| `duplicateJobOperationStep` | `production.service.ts` (about line 5463) |
| `duplicateMethodOperationStep` | `items.service.ts` (about line 5673) |
| Dataset method copy | `packages/database/src/datasets/helpers/method-copy.ts` (about line 486) |

Out of scope: the CSV import of method steps (no photo column in the CSV) and the MES non-conformance steps in `x+/steps.inspection.tsx` (they have no photo captures).

A database test makes an item method with an Inspection step that has photo captures. It then runs 4 copies and checks the photo captures on each result:

1. itemToJob
2. jobToJob
3. jobToItem
4. procedureToOperation

### MES record

- `apps/mes/app/services/models.ts`: add `files` to `stepRecordValidator`. Each item has `path` and an optional `photoCaptureId`.
- `writeStepRecords` (`operations.service.ts`) is the one write path. `insertAttributeRecord` and `insertBatchStepRecords` call it. In one Kysely transaction it does these steps:
  1. Read the steps with `type`, `operationId` and `photoCaptures`, under a share lock.
  2. Lock the records it writes again (`FOR UPDATE`) and read the files they hold. A request without `filesSent` and with no photo (an older page) keeps those files.
  3. Read the stored objects for every submitted path in one query (`findStoredContentTypes`). An older client's `value` counts as one submitted path.
  4. Call `checkStepFiles` for each record. If one refuses, write nothing and return the refusal.
  5. Upsert the records. For an Inspection step, write `value = null`. Set `updatedAt` and `updatedBy`.
  6. For each record of an Inspection step, delete the current-view step files that the new list does not hold, insert the new ones, and update `sortOrder` on the kept ones.
- `recordStep` (`step-record.server.ts`) deletes nothing from storage. A replaced photo's object is left for the nightly cleanup.

### MES delete

- `deleteAttributeRecord`: one delete. The FK cascade deletes the step files, and the nightly cleanup removes their objects.

### MES batch record

- PR 1:
  - `batchStepRecordsValidator`: add `files` to each record.
  - `insertBatchStepRecords`: run `checkStepFiles` for each record. Write the records and the step files in one Kysely transaction.
  - `BatchRecordModal.tsx`: if an Inspection step has photo captures, show "Record this step from each job" and disable Record. A step with no photo captures keeps today's single-file flow, and the server turns its `value` into a step file.
- PR 2:
  - `BatchRecordModal.tsx` shows `PhotoSequence` once.
  - On submit, it uploads each photo once into the first job's folder. Then it copies each photo into each other job's folder with `storage(carbon).company(companyId).copy(from, to)`.

### MES complete all steps

- `completeAllStepsForUnit`: select `type` and `photoCaptures`. Skip each Inspection step that has a required photo. Return `skippedForPhotos`.
- `completeAllSteps`: if `skippedForPhotos` is more than 0, flash "{n} steps need photos" through a Lingui `plural()`, so one step reads "1 step needs photos".

### MES loads

- `getJobOperationProcedure` and `getJobAttributesByOperationId` select `jobOperationStepRecord(*, jobOperationStepRecordFile(id, photoCaptureId, label, path, sortOrder))`. `photoCaptures` comes with `*`.
- `getBatchWorkInstructions`: add `photoCaptures` to its explicit column list.

### ERP reads

- The job **Steps** page reads the photos of its page of records with `getStepRecordFiles`, a separate query paged by `fetchAllByIds`. `fetchJobStepRecords` reads them in a second query that runs beside the records query, and `fetchActivityStepRecords` gets them from `fetchJobStepRecords`. The Bill of Process select (`JOB_OPERATION_DETAIL_COLUMNS`) embeds `jobOperationStepRecordFile(id, path, label, sortOrder)`.
- `getJobOperationStepRecords` (the published read) returns no files, so an API caller no longer sees an Inspection photo.

### Backups

- `company-backup.transforms.ts`: `buildRowTransforms` rewrites `jobOperationStepRecordFile.path` (matched by table) and each `referenceImagePath` in `photoCaptures` (`rewritePhotoCaptureImages`). `STORAGE_PATH_COLUMNS` does not change.
- `packages/jobs/manifests/schema.json`: the pre-commit hook regenerates it.

## Closest Sibling

There are 2 siblings, one for each half of the change.

| Half | Sibling | Files the feature copies |
|------|---------|--------------------------|
| Photo list on a step (ERP) | The List step's `listValues` | The `{type === "List" && <ArrayInput name="listValues" />}` block in `BillOfProcess.tsx`, `QuoteBillOfProcess.tsx`, `JobBillOfProcess.tsx`, `ProcedureExplorer.tsx` and `AssemblyInstructionProperties.tsx`. `stepListValues` in `shared.models.ts`. |
| Files on a step record (data) | The step slide tables (`jobOperationStepSlide`) | Table shape in `20260705143722_mes-assembly-view.sql`. Image display through `ImageZoomViewer`, as in `StepMedia` (`Step.tsx`). |

Deviations from the siblings:

| Deviation | Reason |
|-----------|--------|
| `photoCaptures` is a JSONB object, not `TEXT[]` like `listValues` | Each item has 4 fields, and the step has 1 setting. |
| The editor is a new component, not `ArrayInput` | `ArrayInput` holds strings only. The new component keeps `ArrayInput`'s add and remove rows. |
| The step file table has a composite PK; the slide tables have `"id"` only | `.claude/rules/conventions-database.md` requires the composite PK for new tables. |

## UI Changes

### ERP: Photos editor on the step form

- Archetype: the step form in the Bill of Process side panel, the same as the List options.
- If `type` is `Inspection`, the form shows a **Photos** section under the description.
- Each row shows its number (1, 2, 3) in list order. The engineer drags a row to change the order.
- Each row has:
  1. A label input.
  2. A **Required** switch.
  3. A **Reference image** thumbnail. If the row has no image, an upload button shows in its place. A click on the thumbnail opens `ImageZoomViewer`. A remove control clears the image.
  4. A remove button for the row.
- **Add photo** adds a row with `required: true`, no reference image and a new `nanoid` id. At 10 rows, **Add photo** is disabled.
- A **Keep full resolution** switch shows under the rows. Its helper text: "Off: photos are resized to 3000 px to upload faster."
- Helper text: "Operators must take each required photo before they can record the step."
- If the list is empty, the helper text says: "With no photos listed, the operator can attach one optional photo."
- The component is `apps/erp/app/components/Form/PhotoCaptures.tsx`. All 5 editors use it.

### MES: record window for an Inspection step

- The record window in `Step.tsx` (`RecordBody`) replaces the `FileDropzone` for Inspection with `PhotoSequence`. The operation view and the assembly view both use `RecordBody`, so both get the change.
- `PhotoSequence` shows one photo capture at a time:
  1. A header with the number and the label, for example "2 of 6 · Clocked 90° to right", and a **Required** badge if it applies.
  2. Two panes, side by side on a tablet and stacked on a phone. The left pane shows the reference image. The right pane shows the operator's photo.
  3. If the photo capture has no reference image, the photo pane fills the width.
  4. If the photo pane is empty: a **Take photo** button (primary, camera icon) and a **Choose file** button (secondary).
  5. If the photo pane has a photo: the photo, a **Retake** button and a **Remove** button. A click on either image opens `ImageZoomViewer`.
  6. While the photo resizes and uploads: a spinner on the photo pane.
- After an upload succeeds, the sequence moves to the next photo capture that has no photo.
- A strip of numbered thumbnails runs under the panes, one for each photo capture. A thumbnail shows the photo, or the number on an empty tile. A required tile with no photo has a red outline. A tap on a tile opens that photo capture.
- **Previous** and **Next** buttons move one photo capture at a time.
- On a desktop, a drop on the photo pane uploads the file.
- **Take photo** opens a hidden `<input type="file" accept="image/*" capture="environment">`.
- **Choose file** opens a hidden `<input type="file" accept="image/*">`.
- The upload path stays `{companyId}/job/{operationId}/{stepId}/{nanoid}/{fileName}`. The customer portal parser (`parseJobFilePath`) accepts this shape.
- A line above the strip counts the required photos: "4 of 6 required photos".
- **Record** stays disabled while a required photo is missing or an upload runs. The button tooltip names the missing photos.
- **Update** opens the window with the recorded photos in the sequence, at photo capture 1.
- If the operator closes the window without a record, the uploaded photos stay in storage until the nightly cleanup removes them (rule 20).
- If the step has no photo captures, `PhotoSequence` shows one optional "Photo" pane with no header, strip or reference image.
- The **Passed Inspection** switch does not change.

### MES: step list and assembly view

- `PreviewStepRecord` shows a camera icon and the count of step files, for example "3".
- `AssemblyView` `recordedStepValue` shows "3 photos" for an Inspection record with step files.

### MES: batch view

- PR 1: for an Inspection step with photo captures, the window shows "Record this step from each job", and **Record** is disabled.
- PR 2: `BatchRecordModal` shows `PhotoSequence` once, above the job rows. **Record** stays disabled until every required photo has a file.

### ERP: viewing photos

- The job **Steps** tab (`JobOperationStepRecordsTable.tsx`), the Bill of Process record list (`JobBillOfProcess.tsx`) and Traceability (`StepRecordsList.tsx`) show `StepFileThumbnails` for an Inspection record.
- Each thumbnail has the step file's `label` under it. A click opens `ImageZoomViewer`.
- File step records keep today's **View File** link.

## Acceptance Criteria

### PR 1

- [ ] In the ERP, an engineer opens a procedure Inspection step, adds "Front" (required), "Left side" (required) and "Part marking" (optional), and saves. Reopening the step shows the 3 rows in the same order with the same flags.
- [ ] The engineer adds a reference image to "Front". The image shows as a thumbnail on the row. A job made from that method shows the same image in the MES.
- [ ] The engineer changes the step type to Checkbox and saves. `photoCaptures` is null in the database.
- [ ] The ERP editor disables **Add photo** at 10 rows. A POST to the step route with 11 photo captures returns a validation error.
- [ ] The database test passes: itemToJob, jobToJob, jobToItem and procedureToOperation keep the photo captures with the same ids.
- [ ] An engineer sets up the six-view example: 6 required photo captures, each with a reference image. In the MES the sequence opens at "1 of 6 · Aligned with Weld" with the reference image on the left.
- [ ] On a phone, **Take photo** opens the rear camera. After the upload, the sequence moves to "2 of 6". Tile 1 of the strip shows the photo.
- [ ] With **Keep full resolution** off, a 4032 × 3024 photo uploads as a 3000 × 2250 JPEG. With it on, the photo uploads at 4032 × 3024.
- [ ] With 5 of 6 photos set, **Record** is disabled. The window shows "5 of 6 required photos".
- [ ] A POST to `/x/record` with no file for "Down View" returns the refusal "Take a photo for: Down View". No record row exists afterwards.
- [ ] The record route refuses a POST to `/x/record` with a path outside the step's folder.
- [ ] With all 6 photos set, the operator records a pass. The database has 1 `jobOperationStepRecord` row with `value` null and 6 `jobOperationStepRecordFile` rows, each with its label.
- [ ] The operator clicks **Update**, retakes "Aligned with Weld" and records again. The database has 6 step files. 5 of them keep their original `createdAt`. The old object no longer exists in storage.
- [ ] The operator undoes the record. The record row, the 6 step file rows and the 6 storage objects no longer exist.
- [ ] An existing Inspection step with no photo captures shows one optional "Photo" pane. The operator records a pass with no photo.
- [ ] After the migration, an Inspection record that had a `value` has 1 step file with that path and the label "Photo", and its `value` is null. The ERP job **Steps** tab shows the photo.
- [ ] **Complete all steps** on a unit with one open Inspection step that has a required photo records every other step. It leaves that step open and shows "1 step needs photos".
- [ ] In the batch view, an Inspection step with photo captures shows "Record this step from each job". A POST to the batch record route with a required photo missing is refused.
- [ ] In the assembly view, the step with required photos does not advance until the operator records it with the photos.
- [ ] The job **Steps** tab in the ERP shows 6 labelled thumbnails for that record. A click opens the image viewer.
- [ ] A HEIC photo from an iPhone uploads as a JPEG.

### PR 2

- [ ] In the batch view, the operator takes 6 required photos once and records 3 jobs. The browser makes 6 uploads. Each of the 3 records has 6 step files, under its own job's folder.
- [ ] Undo on one batch job deletes only that job's 6 storage objects.

## Risks

| Risk | Severity | Mitigation |
|------|----------|------------|
| A copy path that lists columns by hand drops `photoCaptures`, so a job loses its required photos | High | The database test covers the 4 main copies. The plan names each of the 10 explicit paths. |
| The migration that moves photos misses a record or clears a `value` with no step file | Medium | The update clears `value` only where a step file exists. The plan checks the counts before and after on the local database. |
| A 48-megapixel photo is too large for the phone's memory during the resize | Medium | `downscalePhoto` decodes with the browser, which needs far less memory than a WebAssembly buffer. If decoding fails, it uploads the original file. |
| Phone photos at full resolution are slow on shop Wi-Fi | Medium | **Keep full resolution** is off by default. Each photo uploads as soon as the operator takes it. |
| An upload with no record leaves an object in storage (a closed tab, a lost connection, a retake, an undo) | Low | The nightly cleanup removes it after 24 hours (rule 20). It leaves the folder of a step that no longer exists. |
| A tablet with an old page sends `value` and no `files` | Low | The server turns `value` into one step file. An Update with no photo keeps the record's photos. A step with a required photo refuses. |
| `capture="environment"` does nothing on a desktop browser | Low | **Take photo** then opens the file picker. **Choose file** and drag-and-drop still work. |
| A re-record that commits at the same moment as an undo can leave storage objects with no row | Low | No row ever points at a missing object. The nightly cleanup removes the objects. |
| `procedureToOperation` already drops `listValues`, `fileTypes` and `required` | Low | This change adds `photoCaptures` only. The old gap needs a separate fix. |

## Out of scope

- Station cameras (USB or IP) and a live camera feed. The request mentions a CCD camera. A later spec can add these.
- Batch query and export of photos.
- Torque and balancing data. They will use `jobOperationStepRecordFile` in a later spec.
- Photos on the File step type.
- Showing Inspection photos in the customer portal.
- `photoCaptures` in the MCP and AI tool inputs.
- A photo list on `qualityDocumentStep`.

## Open Questions

> HARD STOP: Do not proceed with implementation until these are answered.

- [x] Does a required photo allow Not Applicable? — **Answer:** No. A required photo always needs a file.
- [x] Can the operator add photos beyond the photo captures? — **Answer:** No.
- [x] What happens to the photos when the operator undoes a step record? — **Answer:** Carbon deletes the step files and their storage objects.
- [x] Do photo captures apply to step types other than Inspection? — **Answer:** No, Inspection only.
- [x] What does **Complete all steps** do with an Inspection step that has a required photo? — **Answer:** It skips the step and tells the manager how many steps need photos.
- [x] How do photo captures work in the batch view? — **Answer:** The operator takes each photo once, and each job gets its own copy.
- [x] What does an Inspection step with no photo captures show? — **Answer:** One optional photo, the same as today.
- [x] How much ERP viewing belongs in this change? — **Answer:** Show every photo with its label in the job Steps tab, the Bill of Process and Traceability. Batch export goes to a later spec.
- [x] Where do the photos live? — **Answer:** In a child table of the step record. Later work will put other inspection data points there.
- [x] How does the operator open the camera on a phone? — **Answer:** Two buttons, **Take photo** (native rear camera) and **Choose file**.
- [x] Is there a limit on photo captures for each step? — **Answer:** 10. Some parts need 8.
- [x] Does a photo capture have a reference image? — **Answer:** Yes, optional. The engineer uploads it in the ERP. The MES shows it next to the operator's photo.
- [x] How does the operator move through the photo captures? — **Answer:** A guided sequence, one photo capture at a time, with a numbered strip to go back.
- [x] Does the MES resize photos before the upload? — **Answer:** The engineer decides on each step with **Keep full resolution**. Off by default: 3000 px on the long edge.
- [x] Which review changes go in? — **Answer:** All 9 from the staff-level review: one place for photos, no reference image path check, no `qualityDocumentStep` column, no AI tool inputs, keep unchanged photos, store the label, upload once and copy in the batch view, a database test for copies, and 2 PRs.

## Changelog

- 2026-12-01: Created. All 10 open questions resolved with the user before writing.
- 2026-12-01: Added the reference image for each photo capture and the guided photo sequence in the MES, from the six-view example. Stated the limit of 10 photo captures.
- 2026-12-01: While planning: changed `photoCaptures` from a bare array to an object, so the Kysely spread copies keep working. Moved the shared schema and the required-photo check to `@carbon/utils/photo-captures`. Added `updatedBy`, `updatedAt` and a `createdBy` index to the step file table.
- 2026-12-01: Code review against the owner's conventions. The server checks each photo against storage (rule 21). A unique `("companyId", "path")` index (rule 22). Storage deletes moved to the nightly cleanup job (rule 20), which removed the request-time deletes and the browser cleanup. One transactional write path, `writeStepRecords`. The migration keeps no function, CHECK constraint or audit index; the photo-move test went with the function. The Steps page fails on a failed photo read. Traceability reads photos in one query.
- 2026-12-01: Self-review. Resize moved to the browser decoder (EXIF orientation). Photos of removed views are kept as history (rule 18, user decision). The record window keeps the photos of a record that is still saving. The photo move became a tested function and moves only path values. The restore rewrites `referenceImagePath`. Database tests cover the assembly sync and the photo move.
- 2026-12-01: Staff-level review. Step files are now the only place an Inspection photo lives, and a migration moves the existing photos. Added the `label` column and the keep-unchanged rule for re-records. Added **Keep full resolution** and the resize. The batch view uploads once and copies. Removed the `qualityDocumentStep` column, the reference image path check and the AI tool inputs. Added a database test for the copy paths. Split the work into 2 PRs.
