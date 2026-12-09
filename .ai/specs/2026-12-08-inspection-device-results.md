# Device results on Inspection steps

> Status: implemented
> Author: Dane Albaugh
> Date: 2026-12-08

## TLDR

An Inspection step can now take results from a device or an outside app, not only from the operator. An engineer adds 3 optional things to the step: named **metrics** (key, unit, optional min and max), named **files** (the existing photo list, now for any file type), and **positions** (for example 6 screw holes). A station or script sends each attempt to 1 API call. The call names the unit by serial number and the step by a stable **step key**. Carbon stores 1 **result** row for each attempt, with its verdict, metrics, files and the raw data the device sent. The MES shows each position as waiting, pass or fail, and refreshes when a result arrives. The ERP shows every attempt on the job. A paged API read and a CSV export return the results across jobs. The first user is a Kolver K-DUCER screwdriver whose curves an internal script checks. The same design serves a balancing app, a leak tester, a CMM or a vision system, and an operator who types the values in by hand. Builds on `.ai/specs/2026-12-01-inspection-photo-capture.md`.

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
    A->>T: "1 transaction: lock the unit's step, insert result + files, write the step record once every position is decided"
    A-->>M: "Step record broadcast, sent by the service"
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

1. Add an `inspectionSpec` JSONB column to the 5 step tables, next to `photoCaptures`. It holds the metrics, the result files, the positions and the source. `photoCaptures` stays as it is: a step with no spec is a plain Inspection (the operator's Pass or Fail, with photos).
2. Add a `key` column to the 5 step tables. The engineer sets it, and every step copy carries it.
3. Add a `jobOperationStepResult` table (1 row per attempt) and a `jobOperationStepResultFile` table (its files).
4. Add 3 API operations in the production module: `createInspectionResultUploads`, `recordInspectionResult` and `getInspectionResults`.
5. Put the spec and verdict rules in 1 pure module, `@carbon/utils/inspection-spec`, that the ERP, the MES and the server all use.
6. Put the write in 1 mediator, `recordInspectionResult` in `@carbon/lib/production/inspection-results`. The API operation and the MES route both call it.
7. MES: an Inspection step with a spec shows a chip per position on its row, and its window shows each position's latest attempt. Where the step allows it, the operator enters a result by hand.
8. ERP: a **Step key** field and a **Record results** editor on the Inspection step. A job **Inspection Results** page lists every attempt and exports CSV.

### Terms

| Term | Meaning |
|---|---|
| inspection spec | The `inspectionSpec` JSONB on a step. It is the step's definition and operators cannot change it. Null: a plain Inspection. |
| metric | 1 item in `inspectionSpec.metrics`: `{ key, label, unit, min, max, display }`. |
| result file | 1 item in `inspectionSpec.files`: `{ id, label, accept, required, display }`, `accept` being `image`, `csv`, `json`, `pdf` or `any`. |
| position | 1 item in `inspectionSpec.positions`: `{ key, label }`, for example `{ "key": "2", "label": "Screw 2" }`. |
| result | 1 row in `jobOperationStepResult`: 1 attempt at 1 position of 1 unit. |
| unit index | The unit's place in the job's serial order, the same `index` a step record has. |
| step key | `jobOperationStep.key`, for example `seating-torque`. It does not change from job to job. |
| outcome | The step's state for a unit, worked out from its results by `inspectionOutcome`. |

### Rules

| # | Rule |
|---|---|
| 1 | An Inspection step with no spec works as it does today. |
| 2 | A result belongs to 1 unit of 1 step: `(jobOperationStepId, unitIndex)`. |
| 3 | A position's latest attempt decides that position. Earlier attempts stay as history. |
| 4 | Once every position has a result, the service writes the unit's step record with `booleanValue` = every latest attempt passed, in the result's transaction. Until then there is no step record, so the MES does not show the step as done. A later attempt rewrites `booleanValue`. |
| 5 | If the caller sends a verdict, it is the verdict (`verdictSource = 'Caller'`). If not, every metric with limits must be sent, and the result passes only if every one is in limits (`verdictSource = 'Limits'`). |
| 6 | Carbon stores each metric with the min, max and unit in force when the result was recorded. A later spec change does not alter history. |
| 6a | A failed result may carry a `failureReason` (up to 500 characters) that the operator reads. A passing result with one is refused. When the limits fail a result and the caller sent no reason, Carbon names the metrics outside their limits ("Max Torque 1.31 N·m is above 1.26"). |
| 7 | A metric key the spec does not define is refused. Anything else the device sends goes in `data`, which holds at most 64 KB. |
| 8 | A required result file must be on every result. A result with a missing required file is refused. |
| 9 | Every result has an idempotency key. The same key with the same request returns the stored result. The same key with a different request is refused with 409. The MES prefixes its keys with `mes:`. |
| 10 | The caller may send the attempt number (for example Kolver's `num_#`). If it does not, Carbon uses the position's highest attempt plus 1. An attempt number already used at that position is refused with 409. |
| 11 | Source `device` hides manual entry in the MES and refuses MES results. Source `operator` refuses API results. Source `either` allows both. |
| 12 | The `(serial, stepKey)` target resolves to exactly 1 job step. With more than 1 match (for example a rework operation), the operation that is In Progress wins. If that still leaves more than 1, the call is refused with 409. |
| 13 | A result names its unit by serial number or `trackedEntityId`. Carbon works out the unit index with the unit resolver (`resolveWorkUnit`). |
| 14 | A file's path must be under `{companyId}/job/{operationId}/{stepId}/`. The server reads the object's type and size from storage and checks the type against `accept`. The nightly cleanup deletes uploads no step file or result file names. |
| 15 | Undoing a unit's step record in the MES deletes the unit's results for that step in the same transaction, under the same `(step, unitIndex)` lock a result takes. A single result cannot be deleted: a mistake is fixed by a new attempt, so the history stays complete. |
| 16 | A step has at most 50 metrics, 20 result files and 100 positions. A file is at most 50 MB. |

### Design Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Step type | Extend Inspection | User decision. Every check that comes with evidence (torque, balancing, CMM, vision) is an Inspection with data. |
| Definition storage | A new `inspectionSpec` JSONB, `photoCaptures` kept | A plain Inspection keeps its photo flow and every reader of `photoCaptures`. No data migration. |
| Spec snapshot | Copied onto the job step through `getMethod`, as `photoCaptures` is | The job keeps the limits it was built with. |
| Targeting | `serialNumber` + `stepKey`. A non-serial job sends `jobId` + `stepKey` | User decision. The station already has the serial number from the Kolver file name and needs no Carbon ids. |
| Step key column | A real `key` TEXT column, not part of the JSON | The lookup filters on it. Not unique by index: a method copied into a job twice (rework) shares keys, and rule 12 decides. |
| Result key | `(jobOperationStepId, unitIndex)`, not a step record id | The step record means "done" to the MES. Results arrive before the unit is decided (rule 4). |
| Result files | Their own table, `jobOperationStepResultFile` | A step record's files are 1 per photo capture. A result's files belong to 1 attempt. |
| Metrics shape | `metrics` JSONB `{ "<key>": { "value": 1.21, "min": 1.14, "max": 1.26, "unit": "N·m" } }` | 1 read returns everything needed to show or export a result. No GIN index until a real query filters on a metric value. |
| Failure reason | A `failureReason` column, not a key inside `data` | The MES shows it without loading `data` (up to 64 KB a result), and no screen depends on 1 vendor's key names. |
| Raw device data | `data` JSONB, plus the files | The analysis JSON is kept whole as a file. `data` holds the fields worth querying, such as `failure_mode`. |
| Pass/fail rules | 1 pure `inspectionOutcome(spec, results)` and `checkInspectionResult` in `@carbon/utils` | The MES uses them for hints, the server as the truth. Unit tested. |
| Concurrency | `READ COMMITTED` and a transaction-scoped advisory lock on `(step, unitIndex)` before reading prior attempts | 2 screws on 1 unit fire seconds apart. No row exists to lock before the step record is written. Different units never wait on each other. |
| Idempotency | Unique `(companyId, idempotencyKey)`, insert with `ON CONFLICT DO NOTHING`, then compare `requestHash` | A retry after a timeout returns the first answer. A concurrent duplicate replays. No extra table. |
| Uploads | 2 steps: get signed URLs, then record | Files never go through the ERP request. |
| Realtime | The service calls `realtime.send` in the transaction, on the step record's topic | A result before the unit is decided writes no step record. No trigger. |
| History columns | `stepKey`, `jobId` and `trackedEntityId` copied onto the result | The query filters on step key, serial and date across jobs without joining 4 tables. |
| Manual MES entry | Through the same mediator as the API | 1 write path, so the rules cannot drift. |
| CSV export | A streaming route over the keyset read, 500 rows a request, at most 100,000 rows | Results are bounded by a job. The table export framework reads PostgREST lists, not this keyset read. |
| Import mappings for raw vendor files | Not in this spec | User decision. A later spec, once a second customer's format shows what is needed. |

## Data Model Changes

Migration `20261208170000_inspection-device-results.sql`:

```sql
-- 5 step tables: procedureStep, methodOperationStep, quoteOperationStep,
-- jobOperationStep, assemblyInstructionStep
ALTER TABLE "<step>" ADD COLUMN "key" TEXT, ADD COLUMN "inspectionSpec" JSONB;

CREATE TYPE "inspectionResultVerdict" AS ENUM ('Pass', 'Fail');
CREATE TYPE "inspectionResultVerdictSource" AS ENUM ('Caller', 'Limits');

CREATE TABLE "jobOperationStepResult" (
  "id" TEXT NOT NULL DEFAULT id('sres'),
  "companyId" TEXT NOT NULL,
  "jobOperationStepId" TEXT NOT NULL,   -- FK, ON DELETE CASCADE
  "unitIndex" INTEGER NOT NULL DEFAULT 0 CHECK ("unitIndex" >= 0),
  "jobId" TEXT NOT NULL,                -- FK, ON DELETE CASCADE
  "stepKey" TEXT,
  "trackedEntityId" TEXT,               -- FK, ON DELETE SET NULL
  "position" TEXT,
  "attempt" INTEGER NOT NULL CHECK ("attempt" >= 1),
  "verdict" "inspectionResultVerdict" NOT NULL,
  "verdictSource" "inspectionResultVerdictSource" NOT NULL,
  "metrics" JSONB NOT NULL DEFAULT '{}',
  "data" JSONB,
  "failureReason" TEXT CHECK (char_length("failureReason") <= 500),
  "source" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "occurredAt" TIMESTAMPTZ NOT NULL,
  -- createdBy/createdAt/updatedBy/updatedAt
  PRIMARY KEY ("id", "companyId")
);
-- unique: (companyId, idempotencyKey); (jobOperationStepId, unitIndex, COALESCE(position, ''), attempt)
-- keyset reads: (companyId, stepKey|trackedEntityId|jobId, occurredAt, id) and (companyId, occurredAt, id)

CREATE TABLE "jobOperationStepResultFile" (
  "id" TEXT NOT NULL DEFAULT id('srsf'),
  "resultId" TEXT NOT NULL, "companyId" TEXT NOT NULL,  -- FK to the result, ON DELETE CASCADE
  "captureId" TEXT NOT NULL, "label" TEXT NOT NULL,
  "path" TEXT NOT NULL, "fileName" TEXT NOT NULL,
  "contentType" TEXT, "size" BIGINT, "sortOrder" INTEGER NOT NULL
);
-- unique: (resultId, captureId); (companyId, path)
```

Both tables are read-only to employees of the company (authz manifest, `20261208222648_inspection-device-results-policies.sql`). Only the service writes them, through the system connection. No triggers.

`inspectionSpec` shape (zod in `@carbon/utils/inspection-spec`):

```json
{
  "source": "device",
  "metrics": [
    { "key": "max_torque", "label": "Max Torque", "unit": "N·m", "min": 1.14, "max": 1.26, "display": true },
    { "key": "clamp_torque", "label": "Clamp Torque", "unit": "N·m", "min": null, "max": null, "display": true },
    { "key": "friction_integral", "label": "Friction integral", "unit": null, "min": null, "max": 0.5, "display": false }
  ],
  "files": [
    { "id": "raw", "label": "Raw torque curve", "accept": "csv", "required": true, "display": false },
    { "id": "analysis", "label": "Analysis output", "accept": "json", "required": true, "display": false },
    { "id": "curve", "label": "Torque curve", "accept": "image", "required": true, "display": true }
  ],
  "positions": [{ "key": "1", "label": "Screw 1" }, { "key": "2", "label": "Screw 2" }]
}
```

## API / Service Changes

All 3 are `defineServiceFn` operations in `apps/erp/app/modules/production/production.server.ts`, so the REST API and the MCP server share them. Permission: `production.jobs` Edit for the writes and View for the read.

**`production_createInspectionResultUploads`**
Input: `{ target, files: [{ captureId, fileName }] }`. It resolves the target (rule 12) and returns `[{ captureId, path, signedUrl, token }]` with `path = {companyId}/job/{operationId}/{stepId}/{nanoid}-{fileName}`. Nothing is written to the database.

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
  "metrics": { "max_torque": 1.2026, "clamp_torque": 1.18, "friction_integral": 0.41 },
  "data": { "failure_mode": null, "algorithm": "seating-v3" },
  "failureReason": null,
  "files": [{ "captureId": "raw", "path": "…" }, { "captureId": "analysis", "path": "…" }, { "captureId": "curve", "path": "…" }],
  "source": "kolver-seating"
}
```

The mediator:

1. Replays a stored idempotency key, or refuses a different request with it (rule 9).
2. Resolves the target, the step, the spec and the unit index. Reads the files' storage objects once. Checks the result against the spec with `checkInspectionResult`.
3. In 1 transaction: takes the advisory lock on `(step, unitIndex)`, reads the unit's attempts, inserts the result (`ON CONFLICT DO NOTHING`; a concurrent duplicate is replayed) and its files, runs `inspectionOutcome`, and once every position is decided upserts the step record (rule 4). Sends the realtime change.

It returns `{ result, files, outcome, replayed }`.

**`production_getInspectionResults`**
Keyset cursor on `(occurredAt, id)`, up to 500 a page. `occurredAt` is stored to the millisecond, so the cursor carries the stored value exactly. Filters: `stepKey`, `jobId`, `serialNumber` (every unit carrying it), `position`, `verdict`, `from` and `to`. `includeFiles` adds the files.

**CSV export**
`/x/job/:jobId/inspection-results.csv` streams the same read for a job: fixed columns, 1 column per metric of the job's result steps (of the one step when `?stepKey=` names it), then the full metric snapshot, `data` and the file paths.

## Closest Sibling

`.ai/specs/2026-12-01-inspection-photo-capture.md` and its `writeStepRecords` path in `apps/mes/app/services/operations.service.ts`, which now refuses a result step: its records come only from the mediator.

## UI Changes

- **ERP step editor (Inspection), in the 5 editors:** a **Step key** field and a **Record results** switch. On, it shows **Results from** (operator, device, or both), **Positions** (comma-separated, `key=Label`), and **Metrics** and **Files** rows. The server validates the spec.
- **MES step row:** a result step shows a chip per position (Waiting, Pass, Fail) and a **Results** button in place of Record. The operation loader embeds only each result's unit, position, attempt and verdict.
- **MES batch view:** a result step is recorded from each job, as named photos are.
- **MES record window:** each position's latest attempt, with its failure reason, its displayed metrics against the limits it was judged by, inline images and file links. Unless the source is `device`, a form takes the position, the metrics, the files and an optional verdict, and a reason once the operator chooses Fail. The window reads the open unit's results from `/api/inspection-results` (`getUnitInspectionResults`) through the query cache, which a realtime change or a save invalidates. No `useEffect`.
- **ERP job Inspection Results page:** every attempt, with its metrics and files, paged, with **Export CSV**.

## Acceptance Criteria

1. The Kolver example can be recorded through the API only. The step record is written once every position has a result.
2. Sending the same request with the same idempotency key twice stores 1 result. Sending a different request with that key returns 409.
3. 6 concurrent results for 6 positions of 1 unit store 6 results and give the step the right outcome.
4. A result missing a required file, or with a metric key the spec does not define, is refused and writes nothing.
5. A result with no verdict gets its verdict from the metric limits.
6. Changing a metric's limits does not change stored results.
7. An existing Inspection step with photos behaves as before.

`tests/integration/production/inspection-results.test.ts` and `packages/utils/src/inspection-spec.test.ts` cover 1 to 6.

## Risks

| Risk | Mitigation |
|---|---|
| A unit resolves to the wrong index | The result stores `trackedEntityId`. The index comes from the unit resolver the conformance check enforces. |
| `metrics` JSONB grows into an analysis store | Limits per step (rule 16). Add a generated column or a separate store when real analysis queries need one. |
| 2 operations share a step key on a rework | Rule 12, with a refusal. |

## Open Questions

None. Resolved 2026-12-08: extend Inspection; serial number plus step key; API and manual MES entry only, with import mappings later; a query API and CSV export in this phase.

## Changelog

- 2026-12-08: Draft.
- 2026-12-08: Implemented in 1 PR. Changes from the draft: `photoCaptures` kept beside a new `inspectionSpec`; results keyed by unit index and the step record written only once every position is decided; result files in their own table; an advisory lock instead of a row lock; realtime sent by the service; step keys not unique by index; CSV from a streaming route.
- 2026-12-08: `failureReason` on a result (rule 6a), shown in the MES and the ERP and exported.
- 2026-12-09: Review fixes. `occurredAt` stored to the millisecond, so the cursor never repeats a row. The MES undo takes the unit's lock. The MES embeds verdicts only and reads the open unit's details on their own. A unit named by the MES is kept only when it is the operation's unit. The serial filter covers every unit with that serial. Batch mode sends result steps to each job.

## Notes for the Kolver integration (not Carbon work)

- The script's output has `seating_rise_pct` twice: once as the measured value and once as the limit. The limit overwrites the measurement, so all 520 sample rows read 40.0. Rename the limit before sending results.
- Send the 18 analysis settings once, as the step's limits or as a file, not on every result.
- Use the raw file name as the idempotency key. Its `num_#` is the attempt number.
