# Device results on Inspection steps

> Status: draft
> Author: Dane Albaugh
> Date: 2026-12-08

## TLDR

An Inspection step can now take results from a device or an outside app, not only from the operator. An engineer adds 3 optional things to the step: named **metrics** (key, unit, optional min and max), named **files** (the existing photo list, now for any file type), and **positions** (for example 6 screw holes). A station or script sends each attempt to 1 API call. The call names the unit by serial number and the step by a stable **step key**. Carbon stores 1 **result** row for each attempt, with its verdict, metrics, files and the raw data the device sent. The MES shows each position as waiting, pass or fail, and refreshes when a result arrives. The ERP shows every attempt. A paged API read and a CSV export return the results across jobs. The first user is a Kolver K-DUCER screwdriver whose curves an internal script checks. The same design serves a balancing app, a leak tester, a CMM or a vision system, and an operator who types the values in by hand. Builds on `.ai/specs/2026-12-01-inspection-photo-capture.md`.

## Overview diagram

```mermaid
sequenceDiagram
    participant D as "Device (Kolver)"
    participant S as "Station script"
    participant A as "Carbon API"
    participant B as "Storage bucket"
    participant T as "Result tables"
    participant M as "MES screen"
    M->>M: "Position P2 waiting for device"
    D->>S: "Raw torque curve CSV"
    S->>S: "Analysis: verdict, metrics, curve image"
    S->>A: "createInspectionResultUploads(serial, stepKey, files)"
    A-->>S: "Signed upload URLs"
    S->>B: "Upload CSV, JSON, PNG"
    S->>A: "recordInspectionResult(idempotencyKey, serial, stepKey, position, verdict, metrics, data, files)"
    A->>T: "1 transaction: lock unit's step record, insert result + files, update step record"
    T-->>M: "Existing step record broadcast"
    M->>M: "P2: PASS, curve, Max / Clamp torque, Clamp angle"
```

## Problem Statement

1. Only the MES can write a step record. No API call creates one or attaches a file to one. A device or script cannot record a result.
2. A step record holds 1 value. A screw fire produces a verdict, a failure mode, about 15 metrics, the limits used, and 3 files: the raw curve, the analysis output and a curve image.
3. A step has no positions or attempts. 6 screws on one unit, each fired again after a failure, do not fit 1 record per unit.
4. A step record names its unit by `index`, the unit's place in the job's serial order (see `getTrackedEntitiesForMakeMethod` in `apps/mes/app/services/operations.service.ts`). An outside caller knows the serial number, not the index.
5. Carbon has no stable name for a step that an outside system can use. Step ids change on every job.
6. There is no way to read or export results across jobs for later analysis.

### Example: the Kolver workflow (customer request, 2026-12-01)

| Field | Source | Shown in MES |
|---|---|---|
| Serial, position, fire number, fire time | Raw file name `SN12345_pos_2_num_1_20261201143005.csv` | Position P2, attempt 1 |
| Verdict, failure mode, failed specs | Analysis script | PASS / FAIL, failure mode |
| Max torque, clamp torque, clamp angle | Analysis script | Yes |
| About 12 more metrics and 18 analysis settings | Analysis script | No (stored, exported) |
| Raw curve CSV, analysis JSON, curve PNG | Device and script | The PNG |
| Screw specs | Engineer | Yes, read-only |

## Proposed Solution

1. Replace the `photoCaptures` column on the 5 step tables with an `inspectionSpec` JSONB column. It holds the file list (today's photo captures, plus an `accept` type), the metrics, the positions and the source. A migration moves every `photoCaptures` value across. The column is 6 days old and has 1 reader and 1 writer in each app.
2. Add a `key` column to the 5 step tables. The engineer sets it, and every step copy carries it. It is unique within an operation.
3. Add a `jobOperationStepResult` table: 1 row per attempt.
4. Add a nullable `resultId` to `jobOperationStepRecordFile`, so each attempt has its own files. Rename `photoCaptureId` to `captureId`.
5. Add 3 API operations in the production module: `createInspectionResultUploads`, `recordInspectionResult` and `getInspectionResults`.
6. Put the verdict rules in 1 pure helper that the ERP, the MES and the server all use.
7. MES: show a positions grid on an Inspection step that has metrics or positions. It refreshes through the existing step record broadcast. Where the step allows it, an operator can enter a result by hand. That entry goes through the same service.
8. ERP: show results for each attempt on the job Steps tab and in Traceability. Add an `inspectionResults` handler to the table export framework.

### Terms

| Term | Meaning |
|---|---|
| inspection spec | The `inspectionSpec` JSONB on a step. It is the step's definition and operators cannot change it. |
| metric | 1 item in `inspectionSpec.metrics`: `{ key, label, unit?, min?, max?, display }`. |
| file capture | 1 item in `inspectionSpec.files`: today's photo capture with an `accept` type of `image`, `csv`, `json`, `pdf` or `any`. |
| position | 1 item in `inspectionSpec.positions`: `{ key, label }`, for example `{ "key": "2", "label": "Screw 2" }`. |
| result | 1 row in `jobOperationStepResult`: 1 attempt at 1 position of 1 unit. |
| step key | `jobOperationStep.key`, for example `seating-torque`. It does not change from job to job. |
| outcome | The step's state for a unit, worked out from its results by `inspectionOutcome`. |

### Rules

| # | Rule |
|---|---|
| 1 | An Inspection step with no metrics, no positions and source `operator` works as it does today. |
| 2 | A result belongs to exactly 1 unit's step record. Carbon creates that record if it does not exist. |
| 3 | A position's latest attempt decides that position. Earlier attempts stay as history. |
| 4 | The step passes for a unit when every position's latest attempt passes. A step with no positions passes when its latest attempt passes. Carbon writes this to the step record's `booleanValue` in the same transaction as the result. |
| 5 | If the caller sends a verdict, it is the verdict (`verdictSource = 'Caller'`). If not, Carbon checks each metric against its limits and the result passes only if every metric is in limits (`verdictSource = 'Limits'`). |
| 6 | Carbon always stores each metric with the min, max and unit in force when the result was recorded. A later spec change does not alter history. |
| 7 | A metric key the spec does not define is refused. Anything else the device sends goes in `data`, which holds at most 64 KB. |
| 8 | A required file capture must have a file on every result. A result with a missing required file is refused. |
| 9 | Every result has an idempotency key. The same key with the same request returns the stored result. The same key with a different request is refused with 409. |
| 10 | The caller may send the attempt number (for example Kolver's `num_#`). If it does not, Carbon uses the position's highest attempt plus 1. An attempt number already used at that position is refused with 409. |
| 11 | Source `device` hides manual entry in the MES. Source `operator` refuses API results. Source `either` allows both. |
| 12 | The `(serial, stepKey)` target resolves to exactly 1 job step. With more than 1 match (for example a rework operation), the operation that is In Progress wins. If that still leaves more than 1, the call is refused and lists the matches. |
| 13 | A result names its unit by `trackedEntityId`, never by its place in the serial order. Carbon works out the step record's `index` with the existing unit resolver. |
| 14 | File rules from the photo-capture spec still hold. The path must be under `{companyId}/job/{operationId}/{stepId}/`. The server reads the object's type and size from storage. 1 object belongs to 1 step file. The nightly cleanup deletes files no step file names. |
| 15 | Undoing a step record deletes its results and their step files. A single result cannot be deleted: a mistake is fixed by a new attempt, so the history stays complete. |
| 16 | A step has at most 50 metrics, 20 file captures and 100 positions. A file is at most 50 MB. |

### Design Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Step type | Extend Inspection | User decision. Every check that comes with evidence (torque, balancing, CMM, vision) is an Inspection with data. Required files, the ERP views and the copy paths already exist. |
| Definition storage | 1 `inspectionSpec` JSONB object that replaces `photoCaptures` | 2 lists of file slots would mean 2 checks for required files. The copy paths already carry a JSONB object column (photo-capture spec, "JSON shape"). |
| Spec snapshot | Copied onto the job step through `getMethod`, as `photoCaptures` is today | The engineer's limits are read-only in the MES. The job keeps the limits it was built with. |
| Targeting | `serialNumber` + `stepKey`. A non-serial job sends `jobId` + `stepKey` | User decision. The station already has the serial number from the Kolver file name and needs no Carbon ids. |
| Step key column | A real `key` TEXT column, not part of the JSON | The lookup filters on it. It is unique within an operation: a partial unique index on `(operationId, key)` where key is not null. |
| Result storage | A new child table, not more columns on `jobOperationStepRecord` | A unit has many attempts. The step record stays the unit's summary, so every reader of it today keeps working. |
| Metrics shape | `metrics` JSONB `{ "<key>": { "value": 1.21, "min": 1.14, "max": 1.26, "unit": "N·m" } }` | 1 read returns everything needed to show or export a result. The SQL for analysis stays simple (`metrics->'max_torque'->>'value'`). No GIN index until a real query filters on a metric value. |
| Raw device data | `data` JSONB, plus the files | The analysis JSON is kept whole as a file. `data` holds the fields worth querying, such as `failure_mode` and `failed_specs`. |
| Verdict | Caller's verdict if sent, otherwise limits | Different users work differently: the Kolver script decides itself, while a leak tester sends only numbers. |
| Pass/fail rules | 1 pure `inspectionOutcome(spec, results)` in `@carbon/utils` | The MES uses it to show the state and the server uses it as the truth (frontend hints only). It gets a unit test. |
| Concurrency | `READ COMMITTED`. Upsert the unit's step record, then `SELECT … FOR UPDATE` on it before giving out the attempt number and writing the outcome | 2 screws on 1 unit fire seconds apart. The lock covers only 1 unit's step, so different units never wait on each other. |
| Idempotency | Unique `(companyId, idempotencyKey)`. The insert uses `ON CONFLICT DO NOTHING`. If nothing was inserted, compare `requestHash` | A retry after a timeout returns the first answer. A concurrent duplicate waits on the unique index, then replays. No extra table is needed. |
| Uploads | 2 steps: get signed URLs, then record | Files never go through the ERP request. A failed record leaves files no row names, and the nightly cleanup deletes them. |
| Background work | None while recording. The CSV export runs as a table export job | The record call is 1 short transaction. The export framework already handles parts, locks, retries and the "ready" notice. |
| History columns | `stepKey`, `jobId` and `trackedEntityId` copied onto the result | The export filters on step key and date across jobs without joining 4 tables. These values never change once a result is written. |
| Manual MES entry | Through the same service as the API | 1 write path, so the rules cannot drift between the two. |
| Import mappings for raw vendor files | Not in this spec | User decision. They come in a later spec, once a second customer's format shows what is needed. |

## Data Model Changes

```sql
-- 5 step tables: procedureStep, methodOperationStep, quoteOperationStep,
-- jobOperationStep, assemblyInstructionStep
ALTER TABLE "<step>" ADD COLUMN "key" TEXT;
ALTER TABLE "<step>" ADD COLUMN "inspectionSpec" JSONB;
-- migrate: inspectionSpec = { source: 'operator', files: photoCaptures.items (accept 'image'),
--   keepFullResolution: photoCaptures.keepFullResolution, metrics: [], positions: [] }
ALTER TABLE "<step>" DROP COLUMN "photoCaptures";
CREATE UNIQUE INDEX ON "jobOperationStep" ("operationId", "key") WHERE "key" IS NOT NULL;

CREATE TYPE "inspectionVerdict" AS ENUM ('Pass', 'Fail');
CREATE TYPE "inspectionVerdictSource" AS ENUM ('Caller', 'Limits');

CREATE TABLE "jobOperationStepResult" (
  "id" TEXT NOT NULL DEFAULT id('sres'),
  "companyId" TEXT NOT NULL REFERENCES "company"("id") ON DELETE CASCADE,
  "stepRecordId" TEXT NOT NULL REFERENCES "jobOperationStepRecord"("id") ON DELETE CASCADE,
  "jobOperationStepId" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "stepKey" TEXT,
  "trackedEntityId" TEXT,
  "position" TEXT,                -- position key, null when the step has none
  "attempt" INTEGER NOT NULL,
  "verdict" "inspectionVerdict" NOT NULL,
  "verdictSource" "inspectionVerdictSource" NOT NULL,
  "metrics" JSONB NOT NULL DEFAULT '{}',
  "data" JSONB,
  "source" TEXT NOT NULL,         -- 'mes' or the caller's name, e.g. 'kolver-seating'
  "idempotencyKey" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "occurredAt" TIMESTAMPTZ NOT NULL,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY ("id", "companyId")
);
CREATE UNIQUE INDEX ON "jobOperationStepResult" ("companyId", "idempotencyKey");
CREATE UNIQUE INDEX ON "jobOperationStepResult" ("stepRecordId", COALESCE("position", ''), "attempt");
CREATE INDEX ON "jobOperationStepResult" ("companyId", "stepKey", "occurredAt", "id");   -- export / query
CREATE INDEX ON "jobOperationStepResult" ("companyId", "trackedEntityId", "occurredAt"); -- by serial
CREATE INDEX ON "jobOperationStepResult" ("companyId", "jobId", "occurredAt");
CREATE INDEX ON "jobOperationStepResult" ("createdBy");

ALTER TABLE "jobOperationStepRecordFile" RENAME COLUMN "photoCaptureId" TO "captureId";
ALTER TABLE "jobOperationStepRecordFile" ADD COLUMN "resultId" TEXT;  -- FK to jobOperationStepResult, ON DELETE CASCADE
-- replace the 1-file-per-capture-per-record index:
CREATE UNIQUE INDEX ON "jobOperationStepRecordFile"
  ("stepRecordId", COALESCE("resultId", ''), COALESCE("captureId", ''));
CREATE INDEX ON "jobOperationStepRecordFile" ("resultId") WHERE "resultId" IS NOT NULL;
```

The rules ship through the authz manifest, the same as `jobOperationStepRecordFile`. No triggers. The step record's `booleanValue` is written by the service in the result's transaction (rule 4).

`inspectionSpec` shape (zod in `@carbon/utils/inspection-spec`, replacing `photo-captures`):

```json
{
  "source": "device",
  "keepFullResolution": false,
  "metrics": [
    { "key": "max_torque", "label": "Max Torque", "unit": "N·m", "min": 1.14, "max": 1.26, "display": true },
    { "key": "clamp_torque", "label": "Clamp Torque", "unit": "N·m", "display": true },
    { "key": "clamp_angle", "label": "Clamp Angle", "unit": "°", "display": true },
    { "key": "friction_integral", "label": "Friction integral", "max": 0.5, "display": false }
  ],
  "files": [
    { "id": "raw", "label": "Raw torque curve", "accept": "csv", "required": true },
    { "id": "analysis", "label": "Analysis output", "accept": "json", "required": true },
    { "id": "curve", "label": "Torque curve", "accept": "image", "required": true, "display": "inline" }
  ],
  "positions": [
    { "key": "1", "label": "Screw 1" }, { "key": "2", "label": "Screw 2" }
  ]
}
```

## API / Service Changes

All 3 are `defineServiceFn` operations in `apps/erp/app/modules/production/`, so the REST API, the MCP server and the MES share them. Permission: `production.jobs_update` for the writes and `production.jobs_view` for the read.

**`production_createInspectionResultUploads`**
Input: `{ target, files: [{ captureId, fileName, contentType, size }] }`. It resolves the target (rule 12) and checks each capture against the spec. It returns `[{ captureId, path, signedUrl }]` with `path = {companyId}/job/{operationId}/{stepId}/{nanoid}-{fileName}`. Nothing is written to the database.

**`production_recordInspectionResult`**
Input:

```json
{
  "idempotencyKey": "SN12345_pos_2_num_1_20261201143005",
  "target": { "serialNumber": "SN12345", "stepKey": "seating-torque" },
  "position": "2",
  "attempt": 1,
  "occurredAt": "2026-12-01T14:30:05Z",
  "verdict": "Pass",
  "metrics": { "max_torque": 1.2026, "clamp_torque": 1.18, "clamp_angle": 12.5, "friction_integral": 0.41 },
  "data": { "failure_mode": null, "failed_specs": null, "algorithm": "seating-v3" },
  "files": [{ "captureId": "raw", "path": "…" }, { "captureId": "analysis", "path": "…" }, { "captureId": "curve", "path": "…" }],
  "source": "kolver-seating"
}
```

The call runs in 1 transaction:

1. Resolve the target, the step and the spec. Resolve the unit with the unit resolver.
2. Validate everything against the spec: metric keys, file captures, required files, and that the position exists.
3. Upsert the unit's `jobOperationStepRecord`, then lock it with `FOR UPDATE`.
4. Insert the result with `ON CONFLICT ("companyId", "idempotencyKey") DO NOTHING`. If nothing was inserted, replay the stored result or refuse with 409 (rule 9).
5. Check the file objects in storage once, then insert the step files.
6. Load the unit's results for this step, run `inspectionOutcome`, and write `booleanValue` and `updatedAt` on the step record. The update triggers the existing broadcast.

It returns the result, with its `verdict`, the step's `outcome` (per position and overall) and the file ids. Mediator: `recordInspectionResult(tx, input)` in the production service. The MES manual-entry route calls the same mediator.

**`production_getInspectionResults`**
Paged with a keyset cursor on `(occurredAt, id)`. Filters: `stepKey`, `jobId`, `serialNumber`, `position`, `verdict`, `from` and `to`. `includeFiles` adds the file paths. Fields come from the result row only, plus the serial number's `readableId`.

**CSV export**
The `inspectionResults` handler in `packages/jobs/src/table-jobs` uses the same filters. It writes 1 row per result: fixed columns, then 1 column per metric key that appears in the export, then `data` as JSON.

## Closest Sibling

`.ai/specs/2026-12-01-inspection-photo-capture.md` and its `writeStepRecords` path in `apps/mes/app/services/operations.service.ts`. This spec moves that write path into an ERP mediator that the MES and the API share.

## UI Changes

- **ERP step editor (Inspection):** the Photos editor becomes **Files** and gains a type for each file. There are new **Metrics** and **Positions** editors, a **Step key** field and a **Source** setting.
- **MES record window:** if the spec has metrics or positions, the window shows a grid with 1 tile per position: Waiting, Pass or Fail, with the attempt count. Picking a tile shows the latest attempt: inline image files, the displayed metrics against their limits, and the failure reason. Earlier attempts are listed below. With source `either` or `operator`, **Enter result** opens a form for the metrics and files. Data comes from the route loader. The route declares `jobOperationStepRecord` in `handle.realtime`, so a result reloads the page. No `useEffect`.
- **ERP job Steps tab and Traceability:** results for each attempt, with files, under each step.

## Acceptance Criteria

1. The Kolver example from the Problem Statement can be recorded through the API only, and the MES shows P2 as PASS with its curve image within 2 s.
2. Sending the same request with the same idempotency key twice stores 1 result. Sending a different request with that key returns 409.
3. 6 concurrent results for 6 positions of 1 unit store 6 results and give the step the right outcome. Results for 2 different units do not block each other.
4. A result missing a required file, or with a metric key the spec does not define, is refused and writes nothing.
5. A result with no verdict gets its verdict from the metric limits.
6. Changing a metric's limits on the method does not change stored results.
7. An existing Inspection step with photos behaves exactly as before the migration (database test on the moved data).
8. `getInspectionResults` and the CSV export return the same rows for the same filters.

## Risks

| Risk | Mitigation |
|---|---|
| Moving `photoCaptures` breaks a copy path | The database test in `e2e/database/production/` covers copies of the new column. Every reader changes in the same PR. |
| A unit resolves to the wrong index | The result stores `trackedEntityId`. The index comes from the unit resolver that the conformance check already enforces. |
| `metrics` JSONB grows into an analysis store | Limits per step (rule 16). Add a generated column or a separate store when real analysis queries need one. |
| 2 operations share a step key on a rework | Rule 12, with a refusal that lists the matches. |

## Open Questions

None. Resolved 2026-12-08: extend Inspection; serial number plus step key; API and manual MES entry only, with import mappings later; a query API and CSV export in this phase.

## Changelog

- 2026-12-08: Draft.

## Delivery

1. **PR 1:** schema, `inspectionSpec` migration, `inspectionOutcome`, the 3 API operations, and integration tests.
2. **PR 2:** ERP step editor and ERP views.
3. **PR 3:** MES positions grid and manual entry.
4. **PR 4:** CSV export handler.

## Notes for the Kolver integration (not Carbon work)

- The script's output has `seating_rise_pct` twice: once as the measured value and once as the limit. The limit overwrites the measurement, so all 520 sample rows read 40.0. Rename the limit before sending results.
- Send the 18 analysis settings once, as the step's limits or as a file, not on every result.
- Use the raw file name as the idempotency key. Its `num_#` is the attempt number.
