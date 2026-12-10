# Method change requests — implementation plan

**Spec:** .ai/specs/implemented/2026-12-10-method-change-requests.md
**Research:** .ai/research/method-change-approvals.md
**Closest sibling:** project change request (`projectChangeRequest`)
**Branch:** dane/adoring-ptolemy-x4l7gi

## Progress

- [x] Task 1: Migration: the request table, the rule scope, the revision columns, the view
- [x] Task 2: Authz manifest, apply the migrations, generate types
- [x] Task 3: The request lifecycle machine
- [x] Task 4: Approval engine: item rules, approver check, labels, notifications
- [x] Task 5: Pure core: request conflicts and row selection
- [x] Task 6: Building blocks: submit, approve, reject, withdraw, resubmit, queue reads
- [x] Task 7: Service functions and the direct-save refusal
- [x] Task 8: Integration tests
- [x] Task 9: API routes and path helpers
- [x] Task 10: Settings: the method change rule card and the Item field
- [x] Task 11: Method editor: approval state, Submit for approval, target picker
- [x] Task 12: The Requests sheet and the request review
- [x] Task 13: The author's returned request
- [x] Task 14: History: approved by, self-approved
- [x] Task 15: Demo datasets and database checks
- [x] Task 16: Docs, guides and the spec changelog
- [x] Task 17: E2E test and browser verification

## Dependencies

- Task 2 needs Task 1. Every later task needs Task 2 (types).
- Tasks 3, 4 and 5 are independent of each other.
- Task 6 needs Tasks 3, 4 and 5. Task 7 needs Task 6. Task 8 needs Task 7.
- Task 9 needs Task 7. Tasks 10 and 14 need Task 9 only, and are independent.
- Task 11 needs Task 9. Task 12 needs Task 11. Task 13 needs Task 12.
- Tasks 15 and 16 need Task 8. Task 17 is last.

## Decisions this plan makes inside the spec

The spec leaves these to the plan. Each is recorded in the spec changelog in Task 16.

| Topic | Choice | Reason |
| --- | --- | --- |
| Submit operations | One `submitMethodChange({ root })` for `make` and `job` roots, not `submitItemMethodChange` and `submitJobMethodChange`. | The other method operations (`getMethodDocument`, `previewMethodCommit`) take a `root`. One body, one gate. |
| New version target | `approveMethodChanges` takes an existing `targetMakeMethodId`. For **New version**, the UI first calls the existing `createMethodVersion`. | Each call stays one retry-safe step. A failed approval never leaves a hidden version behind. MCP callers have both operations. |
| Approval state read | The method route loader returns `approval: { required, canApprove, openCount }`. No separate endpoint. | The loader already authorizes the page. It saves one request per page load. |
| Request number | `readableId` is `<item readableId>-CR-<n>`. The service takes `pg_advisory_xact_lock` on the item scope, then reads `max(n) + 1`. A unique index backs it. | No sequence row per company. No lock on the item row. |
| Revision author | The revision's `createdBy` is the request's author. `approvedBy` is the approver. | History shows who wrote the change and who approved it. |
| Approval request on partial approval | The `approvalRequest` is decided `Approved`. A resubmit opens a new one. | One approval request per decision. |

---

## Task 1: Migration: the request table, the rule scope, the revision columns, the view

**Depends on:** none
**Files:**

- Create: `packages/database/supabase/migrations/<timestamp>_method-change-requests.sql` (made by the command in step 1)
- Copy from (precedent): `packages/database/supabase/migrations/20261110230000_document-force-delete.sql` (`ADD VALUE`, then `COMMIT;`, then the view), `packages/database/supabase/migrations/20261021002000_projects-baselines.sql` (`projectChangeRequest`)

**Steps:**

1. Run `pnpm db:migrate:new method-change-requests`.
2. Run `git fetch origin main && pnpm --filter @carbon/checks migration-order`. If the file does not sort last, `git mv` it to a later time.
3. Write this SQL into the file:

```sql
ALTER TYPE "approvalDocumentType" ADD VALUE IF NOT EXISTS 'methodChangeRequest';
ALTER TYPE "methodRevisionSource" ADD VALUE IF NOT EXISTS 'Approval';
COMMIT;

DO $$ BEGIN
  CREATE TYPE "methodChangeRequestStatus" AS ENUM ('Open', 'Returned', 'Approved', 'Rejected', 'Withdrawn');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A method change rule names one item, or none for every item.
ALTER TABLE "approvalRule" ADD COLUMN IF NOT EXISTS "itemId" TEXT;
ALTER TABLE "approvalRule" DROP CONSTRAINT IF EXISTS "approvalRule_itemId_fkey";
ALTER TABLE "approvalRule" ADD CONSTRAINT "approvalRule_itemId_fkey"
  FOREIGN KEY ("itemId", "companyId") REFERENCES "item"("id", "companyId") ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS "approvalRule_itemId_idx"
  ON "approvalRule" ("itemId", "companyId") WHERE "itemId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "approvalRule_methodChange_item_key"
  ON "approvalRule" ("companyId", COALESCE("itemId", ''))
  WHERE "documentType" = 'methodChangeRequest';

CREATE TABLE IF NOT EXISTS "methodChangeRequest" (
  "id" TEXT NOT NULL DEFAULT id('mcr'),
  "companyId" TEXT NOT NULL,
  "readableId" TEXT NOT NULL DEFAULT '',
  "itemId" TEXT NOT NULL,
  "makeMethodId" TEXT,
  "jobMakeMethodId" TEXT,
  "baseRevision" INTEGER NOT NULL DEFAULT 0,
  "changes" JSONB NOT NULL DEFAULT '{"changes": [], "baseValues": {}}',
  "message" TEXT NOT NULL DEFAULT '',
  "status" "methodChangeRequestStatus" NOT NULL DEFAULT 'Open',
  "conflicts" JSONB,
  "submittedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "decidedBy" TEXT,
  "decidedAt" TIMESTAMP WITH TIME ZONE,
  "decisionNotes" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "methodChangeRequest_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "methodChangeRequest_one_root" CHECK (num_nonnulls("makeMethodId", "jobMakeMethodId") <= 1),
  CONSTRAINT "methodChangeRequest_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE,
  CONSTRAINT "methodChangeRequest_item_fkey" FOREIGN KEY ("itemId", "companyId") REFERENCES "item"("id", "companyId") ON DELETE CASCADE,
  CONSTRAINT "methodChangeRequest_makeMethod_fkey" FOREIGN KEY ("makeMethodId", "companyId") REFERENCES "makeMethod"("id", "companyId") ON DELETE SET NULL ("makeMethodId"),
  CONSTRAINT "methodChangeRequest_jobMakeMethod_fkey" FOREIGN KEY ("jobMakeMethodId", "companyId") REFERENCES "jobMakeMethod"("id", "companyId") ON DELETE CASCADE,
  CONSTRAINT "methodChangeRequest_decidedBy_fkey" FOREIGN KEY ("decidedBy") REFERENCES "user"("id") ON DELETE SET NULL,
  CONSTRAINT "methodChangeRequest_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "user"("id") ON DELETE RESTRICT,
  CONSTRAINT "methodChangeRequest_updatedBy_fkey" FOREIGN KEY ("updatedBy") REFERENCES "user"("id") ON DELETE SET NULL
);

-- The queue of an item, oldest first.
CREATE INDEX IF NOT EXISTS "methodChangeRequest_item_queue_idx"
  ON "methodChangeRequest" ("companyId", "itemId", "status", "submittedAt");
CREATE UNIQUE INDEX IF NOT EXISTS "methodChangeRequest_readableId_key"
  ON "methodChangeRequest" ("companyId", "readableId");
CREATE INDEX IF NOT EXISTS "methodChangeRequest_makeMethodId_idx"
  ON "methodChangeRequest" ("makeMethodId", "companyId") WHERE "makeMethodId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "methodChangeRequest_jobMakeMethodId_idx"
  ON "methodChangeRequest" ("jobMakeMethodId", "companyId") WHERE "jobMakeMethodId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "methodChangeRequest_createdBy_idx" ON "methodChangeRequest" ("createdBy");
CREATE INDEX IF NOT EXISTS "methodChangeRequest_decidedBy_idx"
  ON "methodChangeRequest" ("decidedBy") WHERE "decidedBy" IS NOT NULL;

-- A revision names the request it came from, and who approved it.
ALTER TABLE "methodRevision" ADD COLUMN IF NOT EXISTS "changeRequestId" TEXT;
ALTER TABLE "methodRevision" ADD COLUMN IF NOT EXISTS "approvedBy" TEXT;
ALTER TABLE "methodRevision" DROP CONSTRAINT IF EXISTS "methodRevision_changeRequest_fkey";
ALTER TABLE "methodRevision" ADD CONSTRAINT "methodRevision_changeRequest_fkey"
  FOREIGN KEY ("changeRequestId", "companyId") REFERENCES "methodChangeRequest"("id", "companyId") ON DELETE SET NULL ("changeRequestId");
ALTER TABLE "methodRevision" DROP CONSTRAINT IF EXISTS "methodRevision_approvedBy_fkey";
ALTER TABLE "methodRevision" ADD CONSTRAINT "methodRevision_approvedBy_fkey"
  FOREIGN KEY ("approvedBy") REFERENCES "user"("id") ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "methodRevision_changeRequestId_idx"
  ON "methodRevision" ("changeRequestId", "companyId") WHERE "changeRequestId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "methodRevision_approvedBy_idx"
  ON "methodRevision" ("approvedBy") WHERE "approvedBy" IS NOT NULL;
```

4. Copy the newest `CREATE OR REPLACE VIEW "approvalRequests"` from `20261110230000_document-force-delete.sql` (line 69) to the end of the file. Keep `WITH (SECURITY_INVOKER=true)`.
5. In that view, add `WHEN ar."documentType" = 'methodChangeRequest' THEN mcr."readableId"` to the `documentReadableId` `CASE`.
6. Add `WHEN ar."documentType" = 'methodChangeRequest' THEN mcr."message"` to the `documentDescription` `CASE`.
7. Add this join beside the `projectChangeRequest` join:
   `LEFT JOIN "methodChangeRequest" mcr ON ar."documentType" = 'methodChangeRequest' AND ar."documentId" = mcr."id" AND ar."companyId" = mcr."companyId"`.

The CHECK is `<= 1`, not `= 1`: a deleted Draft version sets `makeMethodId` to null, and the request keeps its item.

If a later migration than `20261110230000` redefines `approvalRequests`, copy that one instead. If you cannot tell which is newest, STOP and report.

**Verify:**

```bash
pnpm --filter @carbon/checks migration-order
# Expected: exits 0
grep -c "methodChangeRequest" packages/database/supabase/migrations/*_method-change-requests.sql
# Expected: 15 or more
```

**Out of scope:** the authz policy (Task 2). Any change to `projectChangeRequest`.

---

## Task 2: Authz manifest, apply the migrations, generate types

**Depends on:** 1
**Files:**

- Modify: `packages/database/src/authz/manifest.ts` — add `methodChangeRequest: serviceOnly(),` beside `approvalRequest: serviceOnly(),` (line 270)
- Create: the authz migration (made by the command in step 2)

**Steps:**

1. Add the manifest line.
2. Run `pnpm --filter @carbon/database authz migration method-change-requests-authz`.
3. Run `pnpm db:migrate`. It applies both files and regenerates the types and swagger.
4. Run `pnpm db:check:backups`. If it names `methodChangeRequest.changes`, leave it out of `ID_REF_COLUMNS`: the JSONB holds lineage ids, which a restore keeps.

If `pnpm db:migrate` fails, STOP and report the error. Never rebuild the database.

**Verify:**

```bash
grep -n "methodChangeRequestStatus\|\"Approval\"" packages/database/src/types.ts | head -3
# Expected: the new enum and the new methodRevisionSource value
pnpm exec turbo run typecheck --filter=@carbon/database
# Expected: Tasks: N successful
pnpm db:check:backups
# Expected: exits 0
```

**Out of scope:** hand edits of `packages/database/src/types.ts`.

---

## Task 3: The request lifecycle machine

**Depends on:** 2
**Files:**

- Create: `packages/database/src/lifecycle/methodChangeRequest.ts`
- Modify: `packages/database/src/lifecycle/index.ts` — export it, in name order
- Modify: `packages/database/src/lifecycle/lifecycle.test.ts` — add `"methodChangeRequest.status": [lifecycle.methodChangeRequestStatus, "methodChangeRequestStatus"]` to the map at line 229
- Copy from (precedent): `packages/database/src/lifecycle/projectChangeRequest.ts`

**Steps:**

1. Write the machine:

```ts
export const methodChangeRequestStatus =
  /* @__PURE__ */ defineMachine<MethodChangeRequestStatus>({
    table: "methodChangeRequest",
    column: "status",
    noun: "change request",
    states: ["Open", "Returned", "Approved", "Rejected", "Withdrawn"],
    initial: ["Open"],
    moves: {
      // `approveMethodChanges` (all rows, or some), `rejectMethodChange`, `withdrawMethodChange`.
      Open: ["Approved", "Returned", "Rejected", "Withdrawn"],
      // `resubmitMethodChange`, `withdrawMethodChange`.
      Returned: ["Open", "Withdrawn"],
      Approved: [],
      Rejected: [],
      Withdrawn: []
    },
    sets: { waiting: ["Open"], authorOwns: ["Open", "Returned"] }
  });
```

2. If `defineMachine` has no `sets` option, read `machine.ts` for the option name. If it has none, drop `sets` and STOP to report.
3. Run `pnpm --filter @carbon/checks license-headers`.

**Verify:**

```bash
cd packages/database && pnpm exec vitest run src/lifecycle
# Expected: all pass
```

**Out of scope:** writes to the status (Task 6).

---

## Task 4: Approval engine: item rules, approver check, labels, notifications

**Depends on:** 2
**Files:**

- Modify: `packages/ee/src/approvals/models.ts` — add `"methodChangeRequest"` to `approvalDocumentType` (line 20); label "Method change" in `approvalDocumentTypeLabel` (line 33); `itemId: zfd.text(z.string().optional())` in `approvalRuleValidator` (line 92)
- Modify: `packages/ee/src/approvals/types.ts` — add `documentId?: string` to `ApprovalRequestForApproveCheck`; add `itemId` to `UpsertApprovalRuleInput`
- Modify: `packages/ee/src/approvals/service.ts` — `getMethodChangeRule`, a branch in `canApproveRequest`, `itemId` in `upsertApprovalRule`
- Modify: `packages/ee/src/approvals/document.server.ts` — pass `documentId: doc.documentId` to `canApproveRequest` (around line 60)
- Modify: `apps/erp/app/modules/settings/ui/Approvals/ApprovalRuleCard.ee.tsx` — label at line 54
- Modify: `packages/jobs/src/inngest/functions/notifications/content.ts` — a `methodChangeRequest` block in each of `ApprovalRequested`, `ApprovalApproved`, `ApprovalRejected`
- Modify: `apps/erp/app/utils/notification-target.ts` — a `methodChangeRequest` target
- Copy from (precedent): the `projectChangeRequest` blocks in `content.ts` (line 1419) and `notification-target.ts` (line 86)

**Steps:**

1. Add `getMethodChangeRule(client, companyId, itemId)` to `service.ts`, beside `getApprovalRuleByAmount` (line 668):
   1. Return `{ data: null, error: null }` when `companyHasFeature(client, companyId, "APPROVAL_RULES")` is false.
   2. Read enabled rules with `documentType = 'methodChangeRequest'`, `companyId`, and `itemId` equal to the item or null. Use `.or(\`itemId.eq.${itemId},itemId.is.null\`)` only if `no-raw-or-search` allows it; else run 2 `.maybeSingle()` reads in `Promise.all`.
   3. Return the item's rule if it exists, else the fallback rule, else null.
2. In `canApproveRequest` (line 398), branch first on `documentType === "methodChangeRequest"`:
   1. Return false when `documentId` is missing.
   2. Read `itemId` from `methodChangeRequest` by `documentId` and `companyId`.
   3. Read the rule with `getMethodChangeRule`. Return false when there is none.
   4. Return true when the user is `defaultApproverId`, is in `approverGroupIds`, or is in a listed group (`rpc("groups_for_user")`, as the existing branch does).
   5. Do not apply the amount tier logic. Self-approval is allowed: do not compare with `requestedBy`.
3. Extract the "user is on this rule" test into a local `isRuleApprover(client, rule, userId)` if the existing branch has it inline. Both branches call it.
4. Give `upsertApprovalRule` the `itemId` column. Send `itemId` only when `documentType` is `methodChangeRequest`; send null otherwise.
5. In `upsertApprovalRule`, branch on `isUniqueViolation(error)`. Return the message "This item already has a method change rule".
6. Do not add a `methodChangeRequest` branch to `approveRequest` or `rejectRequest`. The ERP service moves the request status itself, under its row lock. If either function throws on an unknown document type, add an empty branch with the comment "The ERP moves the request: `approveMethodChanges`."
7. In `content.ts`, each block reads `readableId, message` from `methodChangeRequest` by id. The event's `documentId` is `"<rootType>:<rootId>:<requestId>"`; read the id with `split(":").pop()`.
8. In `notification-target.ts`, parse `"<rootType>:<rootId>:<requestId>"` to `path.to.method(rootType, rootId)` with `?request=<requestId>`.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee --filter=@carbon/jobs
# Expected: Tasks: N successful
cd packages/ee && pnpm exec vitest run src/approvals
# Expected: all pass
```

**Out of scope:** `getApprovalRuleByAmount` and the amount tiers. The `approvalRequest` table.

---

## Task 5: Pure core: request conflicts and row selection

**Depends on:** 2
**Files:**

- Modify: `apps/erp/app/modules/items/items.utils.ts` — add `requestConflicts` and `selectRequestRows`
- Modify: `apps/erp/app/modules/items/items.models.ts` — add the request validators
- Modify: `apps/erp/app/modules/items/items.utils.test.ts` — tests
- Copy from (precedent): `methodConflictValues` (`items.utils.ts:1982`), `conflictsSince` (`items.service.ts:13344`)

**Steps:**

1. Add to `items.models.ts`:

```ts
export const methodChangeRequestRootValidator = methodRootValidator.extend({
  type: z.enum(["make", "job"])
});
export const methodChangeRequestSubmitValidator = methodDraftValidator.extend({
  root: methodChangeRequestRootValidator,
  message: z.string().trim().min(1).max(500),
  // An approver's save: approve at once, into this make method (ignored for a job).
  approve: z.object({ targetMakeMethodId: z.string().min(1).optional() }).optional()
});
export const methodChangeApproveValidator = z.object({
  requestIds: z.array(z.string().min(1)).min(1).max(100),
  // Row keys "{entity}:{lineageId or ref}" of one request; absent means every row.
  rows: z.array(z.string().min(1)).min(1).max(2000).optional(),
  targetMakeMethodId: z.string().min(1).optional()
}).refine((v) => !v.rows || v.requestIds.length === 1, {
  message: "Pick rows of one request only",
  path: ["rows"]
});
export const methodChangeDecisionValidator = z.object({
  requestId: z.string().min(1),
  notes: z.string().trim().max(2000).optional()
});
export const methodChangeResubmitValidator = methodDraftValidator
  .pick({ baseRevision: true, changes: true, baseValues: true })
  .extend({ requestId: z.string().min(1), message: z.string().trim().min(1).max(500) });
```

2. Dedupe `requestIds` with `.transform((ids) => [...new Set(ids)])` before `.min(1)` is read.
3. Add `requestConflicts(target: MethodDocument, changes: readonly MethodChange[], baseValues: Readonly<Record<string, unknown>>): MethodConflictValues[]` to `items.utils.ts`:
   1. For each `update`: find the row of `entity` and `lineageId` in `target`. If no row exists, report a conflict with no `field`.
   2. For each field of the update: read `base = baseValues["{entity}:{lineageId}:{field}"]`, `theirs` = the target row's value, `yours` = the change's value.
   3. Report a conflict when `theirs` differs from `base` and from `yours`. Compare with the equality `planMethodChange` uses to drop an update that changes nothing.
   4. For each `delete` and `move`: report a conflict with no `field` when the row is missing.
   5. For each `create` with `parent: { lineageId }`: report a conflict with no `field` when the parent row is missing.
   6. Return one entry per conflict, in change order, with `{ entity, lineageId, field?, base, theirs, yours }`.
4. Use the type `MethodConflictValues` if its fields match step 3.6. If they do not, export a new type `RequestConflict` with those fields.
5. Add `selectRequestRows(doc: MethodDocument, changes: readonly MethodChange[], keys: ReadonlySet<string>): { approved: MethodChange[]; remaining: MethodChange[] }`:
   1. A row key is `"{entity}:{lineageId}"` for update, move and delete, and `"{entity}:{ref}"` for create.
   2. Start with the changes whose key is in `keys`.
   3. Repeat until nothing is added: add the create named by a selected change's `parent.ref`, by `position.after.ref`, and by any field or `to.operation` that is `{ ref }`.
   4. For a selected `delete`, add every `delete` in `changes` whose row is a descendant of the deleted row in `doc`.
   5. Keep the order of `changes` in both outputs. `remaining` is every change not in `approved`.
6. Write the tests below. Run them red first, then green.

Tests to add (titles):

- "a field changed by someone else since the request is a conflict"
- "a field changed to the request's own value is not a conflict"
- "a row deleted from the target is a conflict with no field"
- "a new row under a deleted operation is a conflict"
- "a ticked step brings the new operation it belongs to"
- "a ticked row brings the new row it is placed after"
- "a ticked operation delete brings the deletes of its steps"
- "rows not ticked stay on the request, in order"

Build each fixture with one `base({ ...overrides })` builder of a `MethodDocument`. Reuse the document builder already in `items.utils.test.ts` if it has one.

If the document has no lookup of a row by entity and lineage id, STOP and report: do not write a second index.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/items.utils.test.ts
# Expected: all pass, the 8 new titles listed
```

**Out of scope:** database reads. `planMethodChange` itself.

---

## Task 6: Building blocks: submit, approve, reject, withdraw, resubmit, queue reads

**Depends on:** 3, 4, 5
**Files:**

- Modify: `apps/erp/app/modules/items/items.service.ts`
- Modify: `packages/database/src/method-revision.ts` — `insertMethodRevision` takes `changeRequestId?` and `approvedBy?`
- Copy from (precedent): `applyChangeRequest` (`apps/erp/app/modules/projects/projects.service.ts:11218`), `commitMethodChange` (`items.service.ts:13659`)

**Steps:**

1. Give `commitMethodChange` an optional `approval?: { changeRequestId: string; approvedBy: string }`. Pass it to `insertMethodRevision`, which writes both columns.
2. In `runMethodCommit` (line 13912), prefix a caller's key: `idempotencyKey: input.idempotencyKey ? \`user:${input.idempotencyKey}\` : \`api:${nanoid()}\``. Server keys (`approval:`, `upgrade:`, the `stampMethodRevision` keys) then never meet a caller key.
3. Add `methodRequestScope(db, root: { type: "make" | "job"; id: string }, companyId): Promise<{ itemId: string; itemReadableId: string } | null>`:
   - `make`: `makeMethod.itemId` joined to `item.readableId`.
   - `job`: `jobMakeMethod.jobId` → `job.itemId` joined to `item.readableId`. The job's item decides the rule (spec).
4. Add `methodApprovalRule(client, db, root, companyId)`: `methodRequestScope`, then `getMethodChangeRule`. It returns `{ scope, rule } | null`.
5. Add `insertMethodChangeRequest(tx, input)`:
   1. Run `sql\`SELECT pg_advisory_xact_lock(hashtextextended(${\`mcr:${companyId}:${itemId}\`}, 0))\`.execute(tx)`.
   2. Read the largest `n` of `readableId` `'<itemReadableId>-CR-%'` for the item. Parse the suffix.
   3. Insert with `readableId = \`${itemReadableId}-CR-${n + 1}\``, `status: "Open"`, `changes: { changes, baseValues }`, `createdBy`.
   4. Return `{ id, readableId }`.
6. Add `openMethodChangeApproval(client, input)`: `createApprovalRequest` with `documentType: "methodChangeRequest"`, `documentId: requestId`. Return the approval request id and the approver ids from `getApproverUserIdsForRule`.
7. Add `approveMethodChangeRequest(tx, input)`. Input: `{ requestId, rows?, targetMakeMethodId?, approverId, approvalRequestId, companyId }`. Steps, in one transaction:
   1. `SELECT … FOR UPDATE` the request by `id` and `companyId`. Refuse "not found" when no row.
   2. Refuse `machine.refusal(status, "Approved")` unless `methodChangeRequestStatus.can(status, "Approved")`.
   3. Choose the target root: a job request targets `{ type: "job", id: jobMakeMethodId }`. An item request needs `targetMakeMethodId`.
   4. For an item request, read the target `makeMethod`. Refuse unless its `itemId` equals the request's and its status is `Draft`.
   5. `readMethodDocument(tx, target, companyId)`.
   6. Choose the rows with `selectRequestRows` when `rows` is set; else all changes.
   7. Run `requestConflicts` on the chosen rows. On any conflict: set the request `Returned` with `conflicts`, guarded by `methodChangeRequestStatus.from("Returned")`. Return `{ outcome: "returned", conflicts }`. Commit nothing to the method.
   8. Call `commitMethodChange(tx, { root: target, baseRevision: doc.root.revision, changes: approved, message: request.message, source: "Approval", idempotencyKey: \`approval:${requestId}:${approvalRequestId}\`, userId: request.createdBy, companyId, approval: { changeRequestId: requestId, approvedBy: approverId } })`.
   9. If the result is `revision_conflict`, throw a `CarbonError("conflict", "The method changed while you approved. Try again.")` so the transaction rolls back and the request stays Open.
   10. If the result is any other failure, throw the mapped `CarbonError` (`methodCommitOutcome`).
   11. Set the request `Approved`, or `Returned` with `changes: { changes: remaining, baseValues }` when rows remain. Guard each with `methodChangeRequestStatus.from(to)`. Set `decidedBy`, `decidedAt`, `updatedBy`, `updatedAt`.
   12. Call `decideApprovalRequest(serviceRole, tx, { documentType: "methodChangeRequest", documentId: requestId, companyId, userId: approverId, approvalRequestId, decision: "Approved" })`. Throw on its error.
   13. Return `{ outcome: "approved" | "returned", revision, requestedBy: request.createdBy }`.
8. Add `rejectMethodChangeRequest(tx, input)`: lock, check `can(status, "Rejected")`, set `Rejected` with notes, then `decideApprovalRequest` with `"Rejected"`.
9. Add `withdrawMethodChangeRequest(tx, input)`: lock, refuse unless `createdBy` is the caller, set `Withdrawn` with `from("Withdrawn")`, then `cancelPendingApprovals` for the request.
10. Add `resubmitMethodChangeRequest(tx, input)`: lock, refuse unless `createdBy` is the caller, set `Open` with `from("Open")`, new `changes`, `message`, `baseRevision`, `conflicts: null`, `submittedAt: now`. The caller opens a new approval request after the transaction (step 6).
11. Add `getMethodChangeRequests(db, { companyId, itemId, jobMakeMethodId?, statuses, before?, limit })`. Select `id, readableId, status, message, submittedAt, createdBy, makeMethodId, jobMakeMethodId, decidedBy, decidedAt` and `jsonb_array_length("changes"->'changes') AS "changeCount"`. Order `submittedAt asc, id asc`. Never select `changes`.
12. Add `getMethodChangeRequest(db, { companyId, requestId })`: every column, plus the pending approval request id (`getLatestApprovalRequestForDocument`).
13. Notifications run after the transaction commits, in the service functions (Task 7). No building block calls `trigger`.

If `decideApprovalRequest` cannot take a Kysely transaction as its `db`, STOP and report.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=@carbon/database
# Expected: Tasks: N successful
pnpm exec oxlint apps/erp/app/modules/items/items.service.ts
# Expected: 0 errors
```

The `erp` typecheck runs in Task 7, after the service functions exist.

**Out of scope:** `planMethodChange`. Quote methods.

---

## Task 7: Service functions and the direct-save refusal

**Depends on:** 6
**Files:**

- Modify: `apps/erp/app/modules/items/items.server.ts`
- Modify: `apps/erp/app/modules/items/items.service.ts` — `runMethodCommit` refuses when a rule covers the method
- Copy from (precedent): `decideChangeNoticeApproval` (`items.server.ts:1798`), `getMethodDocument` (`items.server.ts:7798`)

**Steps:**

1. In `runMethodCommit`, for a `make` or `job` root, call `methodApprovalRule` first. When it returns a rule, return `new CarbonError("rule", "This method needs approval. Submit the change for approval.", undefined, { reason: "approval_required" })`. Quote roots skip the check.
2. Add these service functions, each with TSDoc and `@mcp` (reads `@mcp read`):

| Name | Input | Permission | Body |
| --- | --- | --- | --- |
| `submitMethodChange` | `methodChangeRequestSubmitValidator` | `"employee"`, then `refusalOf(ctx, service.methodRootRule("View", root.type), root)`, then `refuseKeyWithout` | Refuse `"rule"` when no rule covers the method. In one transaction: insert the request, open the approval request. When `approve` is set and the caller can approve, approve it in the same transaction. After commit, notify the approvers (`ApprovalRequested`), unless approved. |
| `approveMethodChanges` | `methodChangeApproveValidator` | `"employee"`, then `refuseKeyWithout` | Read the requests by id and company in one query. Refuse when they name more than one item. Sort by `submittedAt`. For each: check `canApproveRequest`, then run `approveMethodChangeRequest` in its own `ctx.transaction`. Stop at the first `returned`. After each commit, notify the author (`ApprovalApproved`) unless the author is the caller. Return `{ approved: [{ requestId, revision }], returned?: { requestId, conflicts } }`. |
| `rejectMethodChange` | `methodChangeDecisionValidator` | `"employee"`, `refuseKeyWithout` | Check `canApproveRequest`. Run `rejectMethodChangeRequest` in a transaction. Notify the author after commit. |
| `withdrawMethodChange` | `methodChangeDecisionValidator.pick({ requestId: true })` | `"employee"`, `refuseKeyWithout` | Run `withdrawMethodChangeRequest`. |
| `resubmitMethodChange` | `methodChangeResubmitValidator` | `"employee"`, `refuseKeyWithout` | Run `resubmitMethodChangeRequest`, then open a new approval request and notify the approvers. |
| `getMethodChangeRequests` | `{ root: methodChangeRequestRootValidator, statuses?: enum[], before?: string, limit: 1-100 default 50 }` | `"employee"`, then `refusalOf(methodRootRule("View"))` | For `make`: the item's requests. For `job`: the job method's requests. |
| `getMethodChangeRequest` | `{ requestId }` | `"employee"` | Read the request. Then `refusalOf(methodRootRule("View"))` on its root. Return it with `canApprove`. |

3. The notification `documentId` is `"<rootType>:<rootId>:<requestId>"`. Log and swallow a failed `trigger`, as `decideChangeNoticeApproval` does.
4. Map `CarbonError` refusals with `ctx.error` categories: "not found" → `notFound`, a status refusal → `rule`, a non-author → `forbidden`, a non-approver → `forbidden`, a moved method → `conflict`.
5. Run `pnpm run generate:mcp`.
6. Run the `erp` typecheck (main agent only).

**Verify:**

```bash
pnpm run generate:mcp
# Expected: exits 0; tool-manifest.digest.json changes
pnpm exec turbo run typecheck --filter=erp
# Expected: Tasks: 2 successful
```

**Out of scope:** `commitQuoteMethod` (`sales.server.ts:12941`). The change notice flow.

---

## Task 8: Integration tests

**Depends on:** 7
**Files:**

- Create: `tests/integration/items/method-change-requests.test.ts`
- Modify: `tests/integration/items/method-commit-concurrency.test.ts` — only if a helper there is reused; do not change its tests
- Copy from (precedent): `tests/integration/items/change-notice-approval.test.ts` (enterprise environment, rules, two users), `tests/integration/items/method-commit-concurrency.test.ts` (two connections)

**Steps:**

1. Start the file with `// @vitest-environment-options {"CARBON_EDITION":"enterprise"}`.
2. Build a company, an item with an Active version and a Draft version, 2 users (author, approver) and a rule on the item.
3. Write one test per title:
   - "with a rule on the item, a direct save is refused as approval required"
   - "an item with no rule and no fallback saves directly"
   - "a request approved into a Draft version writes one revision with the request and the approver"
   - "the Active version does not change when a request is approved"
   - "an approver's own save is approved at once and leaves no open request"
   - "approve all writes one revision per request, oldest first"
   - "approve all stops at a conflict and returns that request with base, theirs and yours"
   - "approving some rows returns the request with the rows not approved"
   - "an approver of the fallback rule cannot approve a request on an item with its own rule"
   - "a job method takes the rule of the job's item"
   - "a retried approval commits once"
   - "two approvers approving one request at once commit once; the second is told it is decided"
   - "a caller idempotency key cannot replay a server key"
   - "only the author withdraws or resubmits a request"
4. The race test opens 2 connections with `connect`. One holds `FOR UPDATE` on the request. The second runs `approveMethodChangeRequest` and must wait, then be refused. Wait with `waitUntilBlocked`.
5. Add the race test to `ci/checks/guarded-code.json` with `approveMethodChangeRequest`.

**Verify:**

```bash
packages/dev/bin/crbn test --integration -- integration/items/method-change-requests.test.ts
# Expected: 14 passed
```

If the integration stack does not start, STOP and report. Do not mark the task done.

**Out of scope:** e2e (Task 17).

---

## Task 9: API routes and path helpers

**Depends on:** 7
**Files:**

- Create: `apps/erp/app/routes/api+/methods+/$rootType.$rootId.requests.ts` — GET queue, POST submit
- Create: `apps/erp/app/routes/api+/methods+/requests.$requestId.ts` — GET one request
- Create: `apps/erp/app/routes/api+/methods+/requests.approve.ts` — POST approve
- Create: `apps/erp/app/routes/api+/methods+/requests.$requestId.$action.ts` — POST `reject`, `withdraw`, `resubmit`
- Modify: `apps/erp/app/utils/path.ts` — `methodChangeRequests(rootType, rootId)`, `methodChangeRequest(requestId)`, `methodChangeRequestsApprove`, `methodChangeRequestAction(requestId, action)` under `path.to.api` (line 318)
- Copy from (precedent): `apps/erp/app/routes/api+/methods+/$rootType.$rootId.commits.ts` (`methodApiResponse`, `methodApiInvalid`, `safeParse`)

**Steps:**

1. Each route parses its body or query with `safeParse` and answers 400 with `methodApiInvalid` on failure.
2. Each route calls the service function from `authorize(request)`'s `api` and answers with `methodApiResponse`.
3. Do not add these POST paths to `skipPaths`. They change data, so the middleware must mark the loaders stale.
4. Run `pnpm --filter @carbon/checks license-headers`.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
# Expected: Tasks: 2 successful
```

**Out of scope:** UI.

---

## Task 10: Settings: the method change rule card and the Item field

**Depends on:** 9
**Files:**

- Modify: `apps/erp/app/modules/settings/ui/Approvals/ApprovalRules.ee.tsx` — a **Method changes** card, beside the `projectChangeRequest` card (line 255)
- Modify: `apps/erp/app/modules/settings/ui/Approvals/ApprovalRuleForm.ee.tsx` — an `Item` field when the type is `methodChangeRequest`; hide `lowerBoundAmount`
- Modify: `apps/erp/app/routes/x+/settings+/approval-rules.tsx` — `methodChangeRules` (lines 67-85)
- Modify: `apps/erp/app/routes/x+/settings+/approval-rules.new.tsx` — accept `methodChangeRequest` and `projectChangeRequest` in the `?type=` whitelist (lines 38-43)
- Copy from (precedent): the `projectChangeRequest` card in `ApprovalRules.ee.tsx`; the `Item` field in `apps/erp/app/modules/sales/ui/SalesOrder/SalesOrderLineForm.tsx`

**Steps:**

1. Add the card. Each rule row shows the item's readable id, or "Every item" for the fallback.
2. Add `<Item name="itemId" label={t\`Item\`} />` from `~/components/Form`. Its helper text: "Leave empty to cover every item."
3. Fix the whitelist with `approvalDocumentType.includes(typeParam)` from `@carbon/ee/approvals`, not a list of literals.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
# Expected: Tasks: 2 successful
```

Browser check in Task 17.

**Out of scope:** the other cards.

---

## Task 11: Method editor: approval state, Submit for approval, target picker

**Depends on:** 9
**Files:**

- Modify: `apps/erp/app/routes/x+/method+/$rootType.$rootId.tsx` — loader returns `approval`; `lockReason` skips `"released"` when a rule covers the method
- Modify: `apps/erp/app/modules/items/ui/MethodEditor/Workspace.tsx` — prop `approval?: { required: boolean; canApprove: boolean; openCount: number }`, default `undefined` keeps today's behavior
- Modify: `apps/erp/app/modules/items/ui/MethodEditor/ReviewSheet.tsx` — the submit path and the target picker
- Create: `apps/erp/app/modules/items/ui/MethodEditor/TargetVersionPicker.tsx`
- Copy from (precedent): `useMethodCommit` in `ReviewSheet.tsx` (lines 142-201)

**Steps:**

1. In the loader, for a `make` or `job` root, read the rule with `methodApprovalRule` through a new `@mcp read` service function `getMethodApprovalState({ root })` (`"employee"` + `refusalOf` View). It returns `{ required, canApprove, openCount }`. `openCount` is one `count` query on the queue index.
2. Unlock the editor for View users when `approval.required`: the route passes `isDisabled` false for them.
3. When `approval.required` and the root is an Active `make` version, keep `lockReason` null.
4. In `ReviewSheet`, when `approval.required`:
   1. The submit button says **Submit for approval** for a non-approver. It says **Save** for an approver.
   2. The mutation posts to `path.to.api.methodChangeRequests(type, id)` with `{ baseRevision, changes, baseValues, message, approve? }`. Reuse the `hold`, `Idempotency-Key` and `onRejected` handling of `useMethodCommit`.
   3. An approver on a `make` root picks the target with `TargetVersionPicker`. It lists the item's Draft versions and **New version**.
   4. **New version** first posts to the existing `createMethodVersion` route, then submits with `approve.targetMakeMethodId` set to the new id.
   5. On success: toast "Submitted for approval" or "Method saved", then `committed(head)` with the head from `fetchHead`. If `fetchHead` fails, clear the draft with `discard()` instead of `flush()`, so a committed change is never sent again as a draft.
5. `TargetVersionPicker` reads the item's versions from the loader data. Pass them from the loader: `id, version, status` for this item's `makeMethod` rows.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
# Expected: Tasks: 2 successful
pnpm exec oxlint apps/erp/app/modules/items/ui/MethodEditor
# Expected: 0 errors
```

**Out of scope:** the queue (Task 12). Quote roots.

---

## Task 12: The Requests sheet and the request review

**Depends on:** 11
**Files:**

- Create: `apps/erp/app/modules/items/ui/MethodEditor/ChangeRequestStatus.tsx`
- Create: `apps/erp/app/modules/items/ui/MethodEditor/ChangeRequestsSheet.tsx`
- Create: `apps/erp/app/modules/items/ui/MethodEditor/ChangeRequestReview.tsx`
- Modify: `packages/utils/src/status-colors.ts` — `METHOD_CHANGE_REQUEST_STATUS_COLOR_MAP`
- Modify: `apps/erp/app/modules/items/ui/MethodEditor/ReviewSheet.tsx` — export `ReviewGroups` (from `GroupTable`, `RowChanges`, `RowTitle`, `RowStatus`) with an optional `selection?: { keys: ReadonlySet<string>; onToggle(key: string): void }`; export `ConflictCard`
- Modify: `apps/erp/app/modules/items/ui/MethodEditor/ShopFloorPreview.tsx` — optional `changed?: ReadonlySet<RowKey>` that marks rows; absent keeps today's look
- Modify: `apps/erp/app/routes/x+/method+/$rootType.$rootId.tsx` — the **Requests** button in `actions`
- Copy from (precedent): `apps/erp/app/modules/projects/ui/ChangeRequests/ChangeRequestStatus.tsx`, `ChangeRequestsTable.tsx`, `ChangeRequestReview.tsx` (header actions, `RejectForm`); `HistorySheet.tsx` (a `Drawer` with `useLoaderQuery`)

**Steps:**

1. Status colors: `Open: "yellow"`, `Returned: "orange"`, `Approved: "green"`, `Rejected: "red"`, `Withdrawn: "gray"`. Use only `StatusColor` values; check the type.
2. The **Requests** button shows `approval.openCount`. It opens `ChangeRequestsSheet` (`Drawer`, size `lg`).
3. The sheet reads `path.to.api.methodChangeRequests(type, id)` with `useLoaderQuery`. One row per request: readable id, author avatar, message, status, change count, age.
4. An approver sees tick boxes, `TargetVersionPicker` (item roots), **Approve selected** and **Approve all**. Both post to `methodChangeRequestsApprove` with `useAction`.
5. A result with `returned` shows a toast that names the request. The sheet refreshes.
6. A row click opens `ChangeRequestReview` (`Drawer`, size `full`), keyed by `?request=<id>` in the URL.
7. The review reads `path.to.api.methodChangeRequest(id)`. It builds a second editor store with `createMethodEditorStore({ root: target, head: targetDocument, draft: request.changes })`. It renders inside its own `MethodEditorStoreProvider`.
8. The **Preview** tab renders `ShopFloorPreview` with `changed` = the row keys of the request's changes.
9. The **Changes** tab renders `ReviewGroups` with `selection`. Its diff comes from `path.to.api.methodCommitPreview(target)`, as the review sheet does.
10. The buttons are **Approve**, **Approve ticked rows** (disabled until a row is ticked) and **Reject**. Reject opens a notes form and posts to `methodChangeRequestAction(id, "reject")`.
11. Show actions only from `methodChangeRequestStatus.next(status)` and `canApprove`.
12. Every string uses Lingui.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
# Expected: Tasks: 2 successful
pnpm exec oxlint apps/erp/app/modules/items/ui/MethodEditor
# Expected: 0 errors
```

**Out of scope:** the author's edit flow (Task 13).

---

## Task 13: The author's returned request

**Depends on:** 12
**Files:**

- Modify: `apps/erp/app/modules/items/ui/MethodEditor/ChangeRequestReview.tsx` — the author's actions
- Modify: `apps/erp/app/routes/x+/method+/$rootType.$rootId.tsx` — `?edit=<requestId>` seeds the editor from the request
- Modify: `apps/erp/app/modules/items/ui/MethodEditor/ReviewSheet.tsx` — resubmit path
- Copy from (precedent): `Conflicts` and `ConflictCard` (`ReviewSheet.tsx:633-772`)

**Steps:**

1. A `Returned` request shows its `conflicts` with `ConflictCard`, read only.
2. The author sees **Edit and resubmit** and **Withdraw**. Withdraw posts to `methodChangeRequestAction(id, "withdraw")`.
3. **Edit and resubmit** goes to `path.to.method(type, id)` with `?edit=<requestId>`.
4. With `?edit=`, the loader reads the request through `getMethodChangeRequest` and passes it as the `draft` (`{ baseRevision, changes, baseValues }`). It ignores the user's `methodDraft`.
5. With `?edit=`, the review sheet posts to `methodChangeRequestAction(id, "resubmit")`.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
# Expected: Tasks: 2 successful
```

**Out of scope:** changing a request of another author.

---

## Task 14: History: approved by, self-approved

**Depends on:** 9
**Files:**

- Modify: `apps/erp/app/modules/items/items.service.ts` — the commit list and one-commit reads select `changeRequestId`, `approvedBy`, and the request's `readableId`
- Modify: `apps/erp/app/modules/items/ui/MethodEditor/HistorySheet.tsx`
- Copy from (precedent): the author line in `HistorySheet.tsx`

**Steps:**

1. Add the 2 columns and a left join to `methodChangeRequest` for `readableId` to the reads behind `getItemMethodCommits` and `getItemMethodCommit`, and their job twins.
2. A revision with `approvedBy` equal to `createdBy` shows "Self-approved".
3. Otherwise it shows "Approved by {name}" and the request's readable id, linked to `?request=<id>`.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
# Expected: Tasks: 2 successful
```

**Out of scope:** the commit detail diff.

---

## Task 15: Demo datasets and database checks

**Depends on:** 8
**Files:**

- Modify: `packages/database/src/datasets/` — the four datasets (find them in `packages/database/src/datasets/docs/onboarding-company-templates.md`)
- Modify: `packages/database/src/datasets/coverage.ts`

**Steps:**

1. In each dataset, add one `approvalRule` with `documentType: "methodChangeRequest"` and the `itemId` of one made part. Never add a fallback rule: it would turn every demo save into a request.
2. Add one `Open` `methodChangeRequest` on that part, with one update change to a step name.
3. Add a floor of 1 for `methodChangeRequest` in `coverage.ts`.
4. Run `pnpm db:check:datasets`.

If a dataset has no made part with a method, STOP and report.

**Verify:**

```bash
pnpm db:check:datasets
# Expected: exits 0
pnpm db:check:backups
# Expected: exits 0
```

**Out of scope:** other dataset rows.

---

## Task 16: Docs, guides and the spec changelog

**Depends on:** 8
**Files:**

- Modify: `apps/erp/app/modules/items/AGENTS.md` — the new operations and table
- Modify: `apps/erp/app/modules/items/docs/method-commits.md` — the approval path, `approval_required`, the `user:` key prefix
- Modify: `packages/ee/src/approvals/` guide if one exists (`AGENTS.md`)
- Modify: `docs/content/docs/reference/methods.mdx` — a "Change requests" section (use the `carbon-docs` skill)
- Modify: `.ai/specs/implemented/2026-12-10-method-change-requests.md` — changelog with the decisions table of this plan; status
- Create: a changelog entry with the `changelog-entry` skill: `commitItemMethod` and `commitJobMethod` refuse with `approval_required` when a rule covers the method

**Steps:**

1. Load the `carbon-docs` skill before editing `docs/content`.
2. Load the `changelog-entry` skill before writing the entry.
3. Do the STE-80 review pass on the spec after the edit.

**Verify:**

```bash
grep -n "methodChangeRequest" apps/erp/app/modules/items/AGENTS.md apps/erp/app/modules/items/docs/method-commits.md
# Expected: at least one line in each
```

**Out of scope:** moving either spec to `implemented/`.

---

## Task 17: E2E test and browser verification

**Depends on:** 10, 12, 13, 14, 15, 16
**Files:**

- Create: `tests/e2e/items/method-change-requests.e2e.ts`
- Copy from (precedent): `tests/e2e/items/method-editor.e2e.ts`; the second Admin (`test+admin2@carbon.ms`) in the `auth` skill

**Steps:**

1. Write one test: "a change another person submits waits for the approver, then lands in the Draft version":
   1. As the Admin, add a method change rule on a new part, with the second Admin as approver.
   2. As the Admin, rename a step and submit for approval.
   3. As the second Admin, open the Requests sheet, approve into a new version.
   4. Assert the new version shows the step's new name, and the Active version does not.
2. Run the new file and the method editor file.
3. With the `test` skill, check the settings card, the Requests sheet, the review tabs and History at 1440 and 1024 px.

**Verify:**

```bash
pnpm --filter @carbon/tests e2e items/method-change-requests.e2e.ts items/method-editor.e2e.ts
# Expected: all passed
```

**Out of scope:** a PR. Open one only when the user asks.
