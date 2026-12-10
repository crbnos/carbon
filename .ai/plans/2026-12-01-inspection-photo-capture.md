# Photo capture on Inspection steps — implementation plan

**Spec:** .ai/specs/implemented/2026-12-01-inspection-photo-capture.md
**Research:** .ai/research/inspection-photo-capture.md
**Closest sibling:** the List step's `listValues` (step setup) and the step slide tables `*OperationStepSlide` (files on a step)
**Branches:** PR 1 `feat/inspection-photo-capture`. PR 2 `feat/inspection-photo-capture-batch`, made from PR 1's branch.

## Progress

### PR 1

- [x] Task 1: Add the shared photo capture module to `@carbon/utils`
- [x] Task 2: Add the photo resize to `@carbon/files`
- [x] Task 3: Write the schema migration and move the existing photos
- [x] Task 4: Add RLS, apply the migrations and regenerate types
- [x] Task 5: Accept `photoCaptures` in the ERP validators and upserts
- [x] Task 6: Carry `photoCaptures` through the explicit copy paths, with a database test
- [x] Task 7: Build the ERP Photos editor and add it to 5 step editors
- [x] Task 8: Enforce required photos in the MES write paths
- [x] Task 9: Build the MES photo sequence and use it in the record window
- [x] Task 10: Show step files in the 3 ERP views
- [x] Task 11: Add photo captures to the demo datasets
- [x] Task 12: Run the scoped gates for PR 1
- [x] Task 13: Verify PR 1 in the browser with `/test`

### PR 2

- [ ] Task 14: Take the photos once in the batch view
- [ ] Task 15: Run the gates and verify PR 2 in the browser

## Dependencies

- Tasks 1, 2 and 3 have no dependency. They can run in parallel.
- Task 4 needs Task 3.
- Tasks 5, 8, 10 and 11 need Tasks 1 and 4.
- Task 6 needs Task 5. Both edit `production.service.ts`, so run them one after the other.
- Task 7 needs Task 5.
- Task 9 needs Tasks 2 and 8.
- Task 10 can run in parallel with Tasks 6 to 9. It edits `production.service.ts` only in its select strings, so run it after Task 6.
- Task 12 runs after Tasks 1 to 11. Only the main agent runs it.
- Task 13 needs Task 12.
- PR 2 starts after the user approves PR 1.

## Rules for every task

- Start each new source file with its SPDX header. Run `pnpm --filter @carbon/checks license-headers` after you create files.
- Never run the `erp` typecheck, a raw `tsc` in `apps/erp`, `pnpm generate:mcp` or `pnpm check:manifest` from a subagent. Tasks 12 and 15 run them once.
- Write every user-facing string with Lingui (`t`, `<Trans>` or `plural()`).
- Never hand-edit `packages/database/src/types.ts` or `packages/jobs/manifests/schema.json`.
- Never rebuild the local database. If a command needs a running database and it is down, STOP and ask the user.
- Line numbers in this plan are from 2026-12-01. Read the code at each line before you edit it.

---

## Task 1: Add the shared photo capture module to `@carbon/utils`

**Depends on:** none
**Files:**
- Create: `packages/utils/src/photo-captures.ts`
- Create: `packages/utils/src/photo-captures.test.ts`
- Copy from (precedent): `packages/utils/src/ui-scale.ts` (a zod schema in `@carbon/utils`), `packages/utils/src/arrays.test.ts` (test style)

**Steps:**
1. Export the types and the limit:
   ```ts
   export type PhotoCapture = {
     id: string;
     label: string;
     required: boolean;
     referenceImagePath: string | null;
   };
   export type PhotoCaptures = {
     items: PhotoCapture[];
     keepFullResolution: boolean;
   };
   export const MAX_PHOTO_CAPTURES = 10;
   export const PHOTO_MAX_DIMENSION = 3000;
   ```
2. Export `photoCaptureSchema` for one item: `id` non-blank, `label` trimmed and non-blank, `required` boolean, `referenceImagePath` string or null (default null).
3. Export `photoCapturesSchema`: an object with `items` (array of `photoCaptureSchema`) and `keepFullResolution` (boolean, default false). Add these refinements:
   1. At most `MAX_PHOTO_CAPTURES` items. Message: "A step can have at most 10 photos".
   2. No two labels are equal after trim and lower case. Message: "Each photo needs a different label".
   3. No two ids are equal.
4. Export `parsePhotoCaptures(value: unknown): PhotoCaptures`. For null or a value with no valid shape, it returns `{ items: [], keepFullResolution: false }`. It drops each item that fails `photoCaptureSchema`.
5. Export `hasRequiredPhoto(value: unknown): boolean`.
6. Export the pure decision:
   ```ts
   export type StepFileInput = {
     path: string;
     fileName: string;
     contentType?: string | null;
     photoCaptureId?: string | null;
   };
   export type StepFileToStore = StepFileInput & {
     photoCaptureId: string | null;
     label: string;
     sortOrder: number;
   };
   export function checkStepFiles(args: {
     stepType: string;
     photoCaptures: unknown;
     files: StepFileInput[];
     legacyValue?: string | null;
     pathPrefix: string; // `${companyId}/job/${operationId}/${stepId}/`
   }): { ok: true; files: StepFileToStore[] } | { ok: false; refusal: string };
   ```
   Rules, in this order:
   1. If `stepType` is not `"Inspection"`: if `files` is not empty, refuse "This step takes no photos". Otherwise return `{ ok: true, files: [] }`.
   2. If `files` is empty and `legacyValue` is a non-blank string, use one file: `{ path: legacyValue, fileName: <last path segment>, photoCaptureId: null }`.
   3. If a path does not start with `pathPrefix`, refuse "A photo is not part of this step".
   4. If the step has no photo captures: refuse more than 1 file ("This step takes one photo"). Refuse a file with a `photoCaptureId` ("A photo is not part of this step"). Give the file the label "Photo".
   5. If the step has photo captures: refuse a file with no `photoCaptureId` or an unknown one ("A photo is not part of this step"). Refuse 2 files for one `photoCaptureId` ("Take one photo for each view"). Give each file its photo capture's label.
   6. Collect the labels of the required photo captures that have no file. If the list is not empty, refuse `Take a photo for: ${labels.join(", ")}`.
   7. Return the files sorted by photo capture order, with `sortOrder` 0, 1, 2.
7. In `photo-captures.test.ts`, test `checkStepFiles` with hand-written cases:
   1. The six-view list (6 required) with 6 files in reverse order returns `ok`, in list order, with the right labels.
   2. The same list with "Top View" and "Down View" missing returns "Take a photo for: Top View, Down View".
   3. An optional photo capture with no file returns `ok`.
   4. A step with no photo captures and 1 file returns `ok` with label "Photo". With 2 files it refuses.
   5. A step with no photo captures, no files and a `legacyValue` under the prefix returns 1 file named after the last path segment.
   6. A step with required photos, no files and a `legacyValue` refuses.
   7. A path under `co_other/job/...` refuses.
   8. A Checkbox step with 1 file refuses. A Checkbox step with no files returns `ok` and no files.
   9. A duplicate `photoCaptureId` refuses.
8. Test `photoCapturesSchema`: 11 items fail. Labels "Front" and " front " fail. A missing `keepFullResolution` parses as false.

**Verify:**
```bash
pnpm --filter @carbon/utils exec vitest run src/photo-captures.test.ts
# Expected: all tests pass, 0 failed
pnpm exec turbo run typecheck --filter=@carbon/utils
# Expected: Tasks: 1 successful
```

**Out of scope:** any React code, any database access.

---

## Task 2: Add the photo resize to `@carbon/files`

**Depends on:** none
**Files:**
- Modify: `packages/files/src/media/image-pipeline.ts` — `ImageShapeOptions` (line 22) and `shapeImage` (line 266)
- Modify: `packages/files/src/media/image.ts` — add `downscalePhoto`
- Modify: `packages/files/src/media/image-pipeline.test.ts`
- Copy from (precedent): the `height` branch of `shapeImage` (lines 270 to 276); the test "resizes to a target height keeping aspect (logos)" (line 61)

**Steps:**
1. Add `maxDimension?: number` to `ImageShapeOptions`, with the comment "Shrink so the long edge is at most this. Never enlarges."
2. In `shapeImage`, before the `contained` branch, handle `maxDimension`:
   1. If `Math.max(width, height) <= maxDimension`, return the image as it is.
   2. Otherwise scale both edges by `maxDimension / Math.max(width, height)`. Round with `round(..., 0, RoundingMode.HalfUp)`, as the `height` branch does. Call `resizeImage`.
3. Add 2 tests: a 4000 × 3000 image with `maxDimension: 3000` becomes 3000 × 2250. A 2000 × 1500 image keeps its size.
4. In `image.ts`, export:
   ```ts
   export async function downscalePhoto(
     file: File,
     maxDimension: number,
     maxPixels = 50_000_000
   ): Promise<File>
   ```
   It reads the bytes, calls `decodeImage(bytes, extension, maxPixels)`, then `shapeImage(image, { maxDimension })`, then `encodeImage(shaped, "jpeg")`. It returns a new `File` named `<base>.jpg` with type `image/jpeg`. If any step throws, it returns the original file.
5. Confirm that `downscalePhoto` is exported from `@carbon/files/media` (`packages/files/src/media/index.ts`).

**Verify:**
```bash
pnpm --filter @carbon/files exec vitest run src/media/image-pipeline.test.ts
# Expected: all tests pass
pnpm exec turbo run typecheck --filter=@carbon/files
# Expected: Tasks: 1 successful
```

**Out of scope:** the thumbnail and avatar shapes.

---

## Task 3: Write the schema migration and move the existing photos

**Depends on:** none
**Files:**
- Create: `packages/database/supabase/migrations/<timestamp>_inspection-photo-captures.sql`
- Copy from (precedent): `packages/database/supabase/migrations/20261117120000_job-material-scrap.sql`, `20260705143722_mes-assembly-view.sql` (the slide table shape)

**Steps:**
1. Run `pnpm db:migrate:new inspection-photo-captures`.
2. Run `git fetch origin main && pnpm --filter @carbon/checks migration-order`. If it fails, `git mv` the file to a later timestamp.
3. Run `grep -rn "id('srf')" packages/database/supabase/migrations`. If it finds a match, STOP and report.
4. Write the SQL from the spec, "Data Model Changes", in this order:
   1. The `photoCaptures` column and CHECK constraint on the 5 step tables. Use a `DO` block over the 5 table names with `ADD COLUMN IF NOT EXISTS` and `DROP CONSTRAINT IF EXISTS` before `ADD CONSTRAINT`. Do not add the column to `qualityDocumentStep`.
   2. The `jobOperationStepRecordFile` table, its 3 indexes and `ENABLE ROW LEVEL SECURITY`.
   3. The `INSERT ... ON CONFLICT DO NOTHING` that moves the existing Inspection photos.
   4. The `UPDATE` that clears `value` where a step file exists.
5. Add a header comment that says why `photoCaptures` is an object and not an array.
6. Do not write a policy. Task 4 generates the policies.

**Verify:**
```bash
pnpm --filter @carbon/checks exec vitest run src/run.test.ts
# Expected: no new violation (migration-replay-safe and migration-order pass)
```

**Out of scope:** event triggers and realtime for the new table.

---

## Task 4: Add RLS, apply the migrations and regenerate types

**Depends on:** Task 3
**Files:**
- Modify: `packages/database/src/authz/manifest.ts` — add the new table under `jobOperationStepRecord` (line 890)
- Create: the generated `<timestamp>_job-operation-step-record-file-policies.sql`
- Modify: `packages/jobs/src/inngest/functions/tasks/company-backup.ts` — `STORAGE_PATH_COLUMNS` (line 61)
- Copy from (precedent): `packages/database/supabase/migrations/20261117120100_job-material-scrap-rls.sql`

**Steps:**
1. Before you apply anything, count the Inspection photos to move. Save the number in the run log:
   ```sql
   SELECT count(*) FROM "jobOperationStepRecord" r
   JOIN "jobOperationStep" s ON s."id" = r."jobOperationStepId"
   WHERE s."type" = 'Inspection' AND r."value" IS NOT NULL AND r."value" <> '';
   ```
2. Add `jobOperationStepRecordFile: company({ read: "employee", create: "employee" }),` under `jobOperationStepRecord` in `manifest.ts`.
3. Run `pnpm --filter @carbon/database authz migration job-operation-step-record-file-policies`.
4. Open the generated file. Confirm it creates policies for `jobOperationStepRecordFile` only.
5. Add `jobOperationStepRecordFile` with its `path` column to `STORAGE_PATH_COLUMNS`. Copy the format of the existing entries.
6. Run `pnpm db:migrate`. It applies both migrations and regenerates the types.
7. Count the step files. The count must equal the number from Step 1. Count the Inspection records that still have a `value`. That count must be 0.

**Verify:**
```bash
grep -c "photoCaptures" packages/database/src/types.ts
# Expected: 15 (Row, Insert and Update on 5 tables)
grep -n "jobOperationStepRecordFile: {" packages/database/src/types.ts
# Expected: 1 line
pnpm --filter @carbon/database exec vitest run src/authz
# Expected: all tests pass
```

**Out of scope:** `packages/jobs/manifests/schema.json` (the pre-commit hook regenerates it).

---

## Task 5: Accept `photoCaptures` in the ERP validators and upserts

**Depends on:** Tasks 1, 4
**Files:**
- Modify: `apps/erp/app/modules/shared/shared.models.ts` — add `photoCapturesInput`; add it to `operationStepValidator` (line 348)
- Modify: `apps/erp/app/modules/production/production.models.ts` — `procedureStepValidator` (line 1233), `assemblyInstructionStepValidator` (line 1852)
- Modify: `apps/erp/app/modules/production/production.service.ts` — `upsertJobOperationStep` (line 5396), `upsertProcedureStep` (line 6243), `newAssemblyStepColumns` and `upsertAssemblyInstructionStep` (lines 9428 to 9451)
- Modify: `apps/erp/app/modules/items/items.service.ts` — `upsertMethodOperationStep` (line 5608)
- Modify: `apps/erp/app/modules/sales/sales.service.ts` — `upsertQuoteOperationStep` (line 6108)
- Copy from (precedent): `stepListValues` in `shared.models.ts` (line 343)

**Steps:**
1. Add `photoCapturesInput` to `shared.models.ts`. It is a `zfd.text(z.string().optional())` that parses the JSON string with `photoCapturesSchema`. On a parse error, it adds the zod message at the path `photoCaptures`.
2. Add `photoCaptures: photoCapturesInput` to the 3 validators.
3. Add a final transform to each validator:
   1. If `type !== "Inspection"`, set `photoCaptures` to `null`.
   2. If `items` is empty and `keepFullResolution` is false, set `photoCaptures` to `null`.
4. Make each upsert write `photoCaptures`. The upserts use supabase-js, so pass the object as it is.
5. Do not change the `defineServiceFn` inputs in `*.server.ts`.

**Verify:**
```bash
pnpm --filter erp exec vitest run app/modules/shared
# Expected: all tests pass
grep -c "photoCaptures" apps/erp/app/modules/shared/shared.models.ts apps/erp/app/modules/production/production.models.ts
# Expected: at least 2 in each file
```

**Out of scope:** the copy paths (Task 6), the editor UI (Task 7), the MCP inputs.

---

## Task 6: Carry `photoCaptures` through the explicit copy paths, with a database test

**Depends on:** Task 5
**Files:**
- Modify: `apps/erp/app/modules/production/production.service.ts`
- Modify: `apps/erp/app/modules/items/items.service.ts`
- Modify: `packages/database/src/datasets/helpers/method-copy.ts`
- Create: `e2e/database/production/inspection-photo-captures.test.ts`
- Copy from (precedent): `e2e/database/production/job-get-method-guard.test.ts`

**Steps:**
1. Add `photoCaptures` beside `listValues` in each column list below.

   | Path | File and line |
   |------|---------------|
   | `getMethod` jobMakeMethodToItem | `production.service.ts` about 21531 to 21545 |
   | `getMethod` jobToItem | `production.service.ts` about 21879 to 21893 |
   | `getMethod` jobToJob | `production.service.ts` about 22540 to 22557 |
   | `getMethod` procedureToOperation: select, update and insert | `production.service.ts` about 23006, 23081, 23119 |
   | `syncAssemblyInstructionToOperation`: select and payload | `production.service.ts` about 11446 to 11460 and 11633 to 11650 |
   | `insertAssemblyDataForJobOperation` | `production.service.ts` about 26476 to 26493 |
   | `CORRECTION_STEP_COLUMNS` | `production.service.ts` about 16876 |
   | `duplicateJobOperationStep` | `production.service.ts` about 5463 to 5474 |
   | `duplicateMethodOperationStep` | `items.service.ts` about 5673 to 5684 |
   | Dataset method copy (SQL column list and select) | `method-copy.ts` about 486 to 489 |

2. If a path builds the value in a way that is not a plain copy of the column, STOP and report.
3. Do not add `listValues`, `fileTypes` or `required` to `procedureToOperation`. That older gap is out of scope.
4. Write the database test. Use the helpers of the precedent (`createCompany`, `seed`, `createJob`). Use the six-view list with 6 items, 2 with a `referenceImagePath`. Assert that `photoCaptures` equals the source object after each copy:
   1. An item method with the Inspection step, copied to a job (itemToJob).
   2. That job copied to a new job (jobToJob).
   3. That job's method saved back to a new item (jobToItem).
   4. A procedure with the Inspection step, copied to a job operation (procedureToOperation).

**Verify:**
```bash
SUPABASE_DB_URL=<local db url from .env.local> pnpm --filter @carbon/e2e exec vitest run database/production/inspection-photo-captures.test.ts
# Expected: 4 tests pass
```

If the precedent's helpers cannot make a procedure step, STOP and report. Do not insert the rows with raw SQL.

**Out of scope:** the CSV import in `shared.service.ts`, `apps/mes/app/routes/x+/steps.inspection.tsx`, and every path that spreads the full row.

---

## Task 7: Build the ERP Photos editor and add it to 5 step editors

**Depends on:** Task 5
**Files:**
- Create: `apps/erp/app/components/Form/PhotoCaptures.tsx`
- Modify: `apps/erp/app/modules/items/ui/Item/BillOfProcess.tsx` — `AttributesForm` (line 1951), beside the List `ArrayInput` (lines 2434 and 2851)
- Modify: `apps/erp/app/modules/sales/ui/Quotes/QuoteBillOfProcess.tsx` — `AttributesForm` (line 837), lines 1064 and 1318
- Modify: `apps/erp/app/modules/production/ui/Jobs/JobBillOfProcess.tsx` — `StepsForm` (line 1157), lines 1658 and 2307
- Modify: `apps/erp/app/modules/production/ui/Procedures/ProcedureExplorer.tsx` — `ProcedureStepFormBody` (line 738), line 901
- Modify: `apps/erp/app/modules/production/ui/Assemblies/AssemblyInstructionProperties.tsx` — `StepForm` (line 423), line 624
- Copy from (precedent): the `ArrayInput` field in `packages/form` (add and remove rows), the slide image upload in `BillOfProcess.tsx` (lines 2120 to 2145), `apps/erp/app/components/SlidesEditor.tsx` (drag to reorder, thumbnail and `ImageZoomViewer`)

**Steps:**
1. Build `PhotoCaptures` as a controlled field: `{ name: string; defaultValue: unknown; companyId: string }`.
2. Parse `defaultValue` with `parsePhotoCaptures`. Keep the rows and `keepFullResolution` in state.
3. Render a hidden input `name={name}` with `JSON.stringify({ items, keepFullResolution })`.
4. Render one row for each item:
   1. Its number (1, 2, 3).
   2. A drag handle. Copy the reorder pattern of `SlidesEditor.tsx`.
   3. A label input.
   4. A **Required** `Switch`.
   5. A reference image thumbnail, or an upload button when the row has none. Upload to `${companyId}/parts/${nanoid()}.${ext}` with the HEIC conversion of `BillOfProcess.tsx` lines 2123 to 2133. A click on the thumbnail opens `ImageZoomViewer`. A remove control sets the path to null.
   6. A remove button for the row.
5. Render **Add photo** under the rows. It adds `{ id: nanoid(), label: "", required: true, referenceImagePath: null }`. Disable it at `MAX_PHOTO_CAPTURES` rows.
6. Render the **Keep full resolution** switch and the helper texts from the spec, UI Changes, "ERP: Photos editor on the step form".
7. In each of the 5 editors, render `<PhotoCaptures name="photoCaptures" ... />` when `type === "Inspection"`. Put it where the List editor puts `ArrayInput`. Pass the step's `photoCaptures` as `defaultValue`.
8. Never delete a storage object from this component (spec rule 14).

**Verify:**
```bash
grep -l "PhotoCaptures" apps/erp/app/modules/items/ui/Item/BillOfProcess.tsx apps/erp/app/modules/sales/ui/Quotes/QuoteBillOfProcess.tsx apps/erp/app/modules/production/ui/Jobs/JobBillOfProcess.tsx apps/erp/app/modules/production/ui/Procedures/ProcedureExplorer.tsx apps/erp/app/modules/production/ui/Assemblies/AssemblyInstructionProperties.tsx | wc -l
# Expected: 5
pnpm exec oxlint apps/erp/app/components/Form/PhotoCaptures.tsx
# Expected: Found 0 errors
```

The browser check is in Task 13.

**Out of scope:** `qualityDocumentStep`.

---

## Task 8: Enforce required photos in the MES write paths

**Depends on:** Tasks 1, 4
**Files:**
- Modify: `apps/mes/app/services/models.ts` — `stepRecordValidator` (line 124), `batchStepRecordsValidator` (line 147)
- Modify: `apps/mes/app/services/operations.service.ts` — `deleteAttributeRecord` (line 737), the selects at lines 1041 and 1121, `getBatchWorkInstructions` (lines 1405 and 1430), `insertAttributeRecord` (line 2749), `insertBatchStepRecords` (line 2794), `completeAllStepsForUnit` (about line 2844)
- Modify: `apps/mes/app/services/step-record.server.ts` — `recordStep`, `completeAllSteps`
- Modify: `apps/mes/app/routes/x+/record.tsx`, `apps/mes/app/routes/x+/record.$id.delete.tsx`, `apps/mes/app/routes/x+/batch.$batchId.record.tsx`
- Modify: `apps/mes/app/components/JobOperation/components/BatchRecordModal.tsx` — the PR 1 notice only
- Create: `e2e/database/mes/step-record-files.test.ts`
- Copy from (precedent): `apps/mes/app/services/production-quantity.server.ts` (a Kysely transaction in the MES), `apps/mes/app/routes/x+/inspection-lot.$id.measurement.tsx` (`getDatabaseClient()` in a route), `e2e/database/mes/operation-writes.test.ts`

**Steps:**
1. Add to `stepRecordValidator`, and to each record of `batchStepRecordsValidator`:
   ```ts
   files: z
     .array(z.object({
       path: z.string().min(1),
       fileName: z.string().min(1),
       contentType: zfd.text(z.string().optional()),
       photoCaptureId: zfd.text(z.string().optional())
     }))
     .optional()
     .default([])
   ```
2. Add a shared helper in `operations.service.ts`:
   ```ts
   async function writeStepFiles(
     trx: KyselyTx,
     args: { stepRecordId: string; companyId: string; userId: string; files: StepFileToStore[] }
   ): Promise<string[]> // the removed paths
   ```
   It reads the record's step files, deletes those whose path is not in `files`, inserts the files whose path is new, and updates `sortOrder` on the kept files.
3. Change `insertAttributeRecord` to take a Kysely `db` beside the supabase client. Then:
   1. Select `id, type, operationId, photoCaptures` for the step.
   2. Call `checkStepFiles` with `pathPrefix = ${companyId}/job/${operationId}/${stepId}/` and `legacyValue = data.value`. If it refuses, return `{ error: null, refusal }`.
   3. Keep the Measurement refusal as it is.
   4. In `db.transaction().execute(...)`: upsert the record on `("jobOperationStepId", "index")`. For an Inspection step, write `value = null`. Set `updatedAt` and `updatedBy` on conflict. Then call `writeStepFiles`.
   5. Return `{ error: null, refusal: null, removedPaths }`.
4. In `recordStep`, pass `getDatabaseClient()`. After success, remove `removedPaths` with `storage(client).company(companyId).remove(paths)`. Copy the call from `apps/erp/app/modules/documents/documents.service.ts` (line 308). If it fails, log the error and continue.
5. In `deleteAttributeRecord`, read the record's step file paths first. Delete the record as today. Then remove those paths from storage.
6. In `insertBatchStepRecords`, select `id, type, operationId, photoCaptures` for the steps. Run `checkStepFiles` for each record. If one refuses, return the refusal and write nothing. Write the records and call `writeStepFiles` for each, in one transaction. Pass `getDatabaseClient()` from the batch route.
7. In `completeAllStepsForUnit`, select `id, type, photoCaptures, jobOperationStepRecord(index)`. Skip each step where `type === "Inspection"` and `hasRequiredPhoto(photoCaptures)`. Return `skippedForPhotos`.
8. In `completeAllSteps`, if `skippedForPhotos > 0`, flash a warning with Lingui `plural()`: "1 step needs photos" or "# steps need photos".
9. Change the selects at lines 1041 and 1121 to `jobOperationStepRecord(*, jobOperationStepRecordFile(*))`. Add `photoCaptures` to `getBatchWorkInstructions`.
10. In `BatchRecordModal.tsx`, if the step is Inspection and `parsePhotoCaptures(step.photoCaptures).items.length > 0`, show "Record this step from each job" and disable Record. Leave the rest of the window as it is.
11. Write the database test with 4 cases. Use a step with 2 required photo captures:
    1. A record with 1 file refuses with "Take a photo for: <label>". No record row exists.
    2. A record with 2 files writes 1 record with `value` null and 2 step files with their labels.
    3. A second record with 1 new file and 1 kept file keeps the kept row's `id` and `createdAt`, and returns the removed path.
    4. `deleteAttributeRecord` removes the record and both step files.

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=mes
# Expected: Tasks: 1 successful
pnpm --filter mes exec vitest run app/services
# Expected: all tests pass
SUPABASE_DB_URL=<local db url from .env.local> pnpm --filter @carbon/e2e exec vitest run database/mes/step-record-files.test.ts
# Expected: 4 tests pass
```

If `insertAttributeRecord` has a caller other than `recordStep` (`grep -rn "insertAttributeRecord" apps/mes/app`), update it in the same way. If a caller cannot get a Kysely client, STOP and report.

**Out of scope:** the photo sequence UI (Task 9), the batch photo screen (Task 14).

---

## Task 9: Build the MES photo sequence and use it in the record window

**Depends on:** Tasks 2, 8
**Files:**
- Create: `apps/mes/app/components/JobOperation/components/PhotoSequence.tsx`
- Modify: `apps/mes/app/components/JobOperation/components/Step.tsx` — `RecordBody` (lines 623 to 905), `PreviewStepRecord` (lines 545 to 555)
- Modify: `apps/mes/app/components/AssemblyView.tsx` — `recordedStepValue` (line 237)
- Modify: `apps/mes/app/services/types.ts` — if `JobOperationStep` needs the step file type
- Copy from (precedent): `apps/mes/app/components/FileDropzone.tsx` (HEIC conversion), `StepMedia` in `Step.tsx` (lines 333 to 425, image and `ImageZoomViewer`), `onDrop` in `RecordBody` (lines 672 to 699, the upload)

**Steps:**
1. Build `PhotoSequence` with these props:
   ```ts
   type PhotoSequenceFile = {
     path: string;
     fileName: string;
     contentType: string | null;
     photoCaptureId: string | null;
   };
   type Props = {
     photoCaptures: unknown;
     value: PhotoSequenceFile[];
     onChange: (files: PhotoSequenceFile[]) => void;
     uploadFile: (file: File) => Promise<{ path: string } | null>;
     onUploadingChange?: (uploading: boolean) => void;
   };
   ```
2. Parse the list with `parsePhotoCaptures`. If `items` is empty, show one optional "Photo" pane with no header, strip or reference image.
3. Keep the current position in state, starting at 0.
4. Render the header "{n} of {total} · {label}" and a **Required** badge.
5. Render the 2 panes with `grid md:grid-cols-2`. The left pane is the reference image (`getPrivateUrl`). If there is no reference image, the photo pane fills the width.
6. Render 2 hidden inputs: `accept="image/*" capture="environment"` for **Take photo**, and `accept="image/*"` for **Choose file**.
7. On a file:
   1. Convert HEIC with `MediaUploader.prepareForUpload`, as `FileDropzone` does.
   2. If `keepFullResolution` is false, call `downscalePhoto(file, PHOTO_MAX_DIMENSION)`.
   3. Call `uploadFile`.
   4. On success, set the file for the current photo capture. Move to the next photo capture that has no file.
8. Show **Retake** and **Remove** when the pane has a photo. **Remove** clears the file from `value`. The parent removes the storage object (Step 11.4).
9. Accept a drop on the photo pane with `react-dropzone` (`noClick: true`). Send the file through Step 7.
10. Render the strip and the count line from the spec, UI Changes, "MES: record window". Add **Previous** and **Next** buttons.
11. In `RecordBody`, for `attribute.type === "Inspection"`:
    1. Remove the `FileDropzone` and the `Hidden name="value"`.
    2. Seed the files from `record.jobOperationStepRecordFile`, ordered by `sortOrder`.
    3. Upload to `${company.id}/job/${attribute.operationId}/${attribute.id}/${nanoid()}/${safeName}`, as `onDrop` does today.
    4. Keep a list of paths this window uploaded. On close without a record, remove from storage each uploaded path that the record does not use.
    5. Render hidden fields for each file: `files[i].path`, `files[i].fileName`, `files[i].contentType`, `files[i].photoCaptureId`.
    6. Disable **Record** while an upload runs or a required photo has no file. Set its `title` to the missing labels.
12. Leave the File step type exactly as it is.
13. In `PreviewStepRecord`, for Inspection, show `LuCamera` and the count of step files when the count is above 0.
14. In `recordedStepValue` (`AssemblyView.tsx`), for an Inspection record with step files, return a Lingui `plural()`: "1 photo" or "# photos".

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=mes
# Expected: Tasks: 1 successful
pnpm exec oxlint apps/mes/app/components/JobOperation/components/PhotoSequence.tsx
# Expected: Found 0 errors
```

The browser check is in Task 13.

**Out of scope:** the batch photo screen (Task 14), station cameras, a live camera feed.

---

## Task 10: Show step files in the 3 ERP views

**Depends on:** Task 4 (and Task 6, because both edit `production.service.ts`)
**Files:**
- Modify: `apps/erp/app/modules/production/production.service.ts` — `getJobOperationStepRecords` (line 2518) and the step select (line 2483)
- Modify: `apps/erp/app/modules/inventory/inventory.service.ts` — `fetchJobStepRecords` (line 10422), `fetchActivityStepRecords` (line 10444)
- Modify: `apps/erp/app/modules/production/ui/Jobs/JobOperationStepRecordsTable.tsx` (lines 146 to 174)
- Modify: `apps/erp/app/modules/production/ui/Jobs/JobBillOfProcess.tsx` (about lines 2570 to 2590)
- Modify: `apps/erp/app/modules/inventory/ui/Traceability/StepRecordsList.tsx` (lines 152 to 170)
- Create: `apps/erp/app/components/StepFileThumbnails.tsx`
- Copy from (precedent): `StepMedia` in `apps/mes/app/components/JobOperation/components/Step.tsx`, `apps/erp/app/components/SlidesEditor.tsx` lines 350 to 425

**Steps:**
1. Add `jobOperationStepRecordFile(*)` to the step record selects.
2. Build `StepFileThumbnails({ files })`. Sort the files by `sortOrder`. Show each one as a 64 px thumbnail with its `label` under it. A click opens `ImageZoomViewer`.
3. In the 3 views, render `StepFileThumbnails` for an Inspection record. Keep the **View File** link for File step records.

**Verify:**
```bash
grep -l "StepFileThumbnails" apps/erp/app/modules/production/ui/Jobs/JobOperationStepRecordsTable.tsx apps/erp/app/modules/production/ui/Jobs/JobBillOfProcess.tsx apps/erp/app/modules/inventory/ui/Traceability/StepRecordsList.tsx | wc -l
# Expected: 3
```

**Out of scope:** the quality PDF, the customer portal, batch export.

---

## Task 11: Add photo captures to the demo datasets

**Depends on:** Tasks 1, 4, 6
**Files:**
- Modify: `packages/database/src/datasets/types.ts` — `ProcedureStepSpec` (lines 15 to 36)
- Modify: `packages/database/src/datasets/tiers/01-foundation.ts` — the procedure step insert (line 698)
- Modify: `packages/database/src/datasets/data/robotics/foundation.ts` (line 725), `data/motor/foundation.ts` (line 871), `data/satellite/foundation.ts` (line 697)
- Modify: the Inspection procedure step in `data/precision/foundation.ts`, if one exists (`grep -n 'type: "Inspection"' packages/database/src/datasets/data/precision/foundation.ts`)

**Steps:**
1. Add `photoCaptures?: { label: string; required: boolean }[]` to `ProcedureStepSpec`.
2. In `01-foundation.ts`, write `{ items, keepFullResolution: false }`. Give each item a stable id made from the step name and its index, and `referenceImagePath: null`. Write null when the spec has none.
3. Add 3 photo captures to each Inspection procedure step above, with labels that fit the product. Example for motor: "Winding end", "Terminal box", "Nameplate" (required, required, optional).
4. Do not seed step files. The datasets have no storage objects.
5. Do not add a coverage floor for `jobOperationStepRecordFile`.

**Verify:**
```bash
pnpm db:check:datasets
# Expected: 4 of 4 datasets apply
```

If `pnpm db:check:datasets` fails in `06-production.ts` because it records an Inspection step, STOP and report.

**Out of scope:** reference images in the datasets.

---

## Task 12: Run the scoped gates for PR 1

**Depends on:** Tasks 1 to 11
**Files:** none

**Steps:**
1. Run `pnpm --filter @carbon/checks license-headers`.
2. Run the commands below in order. Fix each failure before the next command.

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=@carbon/utils --filter=@carbon/files --filter=@carbon/database --filter=@carbon/jobs --filter=mes --filter=erp
# Expected: all tasks successful
pnpm exec turbo run test --filter=@carbon/utils --filter=@carbon/files --filter=mes --filter=erp
# Expected: all tasks successful
pnpm run lint
# Expected: Found 0 errors
pnpm exec oxfmt --check
# Expected: no files listed
pnpm --filter @carbon/checks exec vitest run src/run.test.ts
# Expected: all tests pass
pnpm generate:mcp && pnpm check:manifest
# Expected: both exit 0
pnpm db:check:backups
# Expected: pass
```

**Out of scope:** a whole-repo `pnpm typecheck`.

---

## Task 13: Verify PR 1 in the browser with `/test`

**Depends on:** Task 12
**Files:** none

**Steps:**
1. Run `/auth`, then `/test` against the spec's PR 1 Acceptance Criteria.
2. Follow `.ai/lessons.md`, "Browser-testing MES flows that write data": delete the rows, reload, then check the database after each action.
3. Cover these flows:
   1. Set up the six-view example on a method Inspection step: 6 required photos, 2 with reference images. Leave **Keep full resolution** off.
   2. Make a job from that item. Query `jobOperationStep."photoCaptures"` and confirm 6 items with the same ids.
   3. In the MES, open the step. Confirm "1 of 6 · Aligned with Weld" and the reference image.
   4. Upload a 4032 × 3024 JPEG with **Choose file**. Download the stored object and confirm it is 3000 × 2250.
   5. Upload 4 more photos. Confirm that **Record** is disabled and "5 of 6 required photos" shows.
   6. Upload the 6th. Record a pass. Confirm 6 step file rows with their labels and `value` null.
   7. Retake photo 1 through **Update**. Confirm 6 rows, 5 with their original `createdAt`, and the old object gone from storage.
   8. Undo the record. Confirm 0 record rows, 0 step file rows and 0 storage objects.
   9. Run **Complete all steps** on a new unit. Confirm the Inspection step stays open and the toast says "1 step needs photos".
   10. Open the batch view for a batch with that step. Confirm "Record this step from each job".
   11. Open the job Steps tab in the ERP. Confirm 6 labelled thumbnails.
   12. POST to `/x/record` with one photo missing. Confirm the refusal "Take a photo for: Down View".
4. Report that **Take photo** with the native camera needs a real phone. The user checks it by hand.

**Verify:** `/test` reports each flow above as pass.

**Out of scope:** the native camera itself (needs a device).

---

## Task 14: Take the photos once in the batch view

**Depends on:** PR 1 approved
**Files:**
- Modify: `apps/mes/app/components/JobOperation/components/BatchRecordModal.tsx` — remove the PR 1 notice; the upload in `submit` (lines 168 to 211)
- Copy from (precedent): `RecordBody` from Task 9 (the use of `PhotoSequence`); `packages/files/src/storage.ts` line 329 (the `copy` call)

**Steps:**
1. Run `git switch -c feat/inspection-photo-capture-batch` from PR 1's branch.
2. For an Inspection step, render `PhotoSequence` once above the job rows. Its `uploadFile` uploads into the first changed job's folder.
3. On submit:
   1. For each other changed job, copy each photo into that job's folder with `storage(carbon).company(company.id).copy(from, to)`. Use `${company.id}/job/${jobOperationId}/${stepId}/${nanoid()}/${fileName}` as `to`.
   2. If a copy fails, show `toastError` and stop. Do not submit.
   3. Append `records[i].files[j].*` for each job, with that job's paths.
4. Disable **Record** until every required photo has a file.
5. On close without a record, remove every object the window uploaded or copied.

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=mes
# Expected: Tasks: 1 successful
```

**Out of scope:** a different photo for each job.

---

## Task 15: Run the gates and verify PR 2 in the browser

**Depends on:** Task 14
**Files:** none

**Steps:**
1. Run the Task 12 commands for `mes`.
2. Run `/test` against the spec's PR 2 Acceptance Criteria:
   1. Take 6 photos once and record 3 jobs. Confirm 6 uploads in the network log and 6 step files on each of the 3 records, each under its own job's folder.
   2. Undo one job's record. Confirm that only that job's 6 objects are gone.

**Verify:** each command in Task 12 passes for `mes`, and `/test` reports both flows as pass.

**Out of scope:** anything outside the batch view.
