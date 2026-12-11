# Method change requests: propose, approve, merge

> Status: implemented
> Plan: `.ai/plans/2026-12-10-method-change-requests.md`
> Author: Claude (with Dane Albaugh)
> Date: 2026-12-10
> Research: `.ai/research/method-change-approvals.md`
> Builds on: `.ai/specs/2026-12-09-methods-editor-redesign.md` (drafts, revisions, lineage, conflicts)

## TLDR

A person who can view an item proposes a change to its method in the method editor. The change becomes a **change request**. An approver reviews it on the shop-floor view the operator will see, or in a field table. The approver approves it whole or by row, and picks the method version it goes into.

Approver rules use the existing approval engine. A rule names one item, or applies to every item as the fallback. The most specific rule applies, and any one of its approvers may approve. An approver may approve their own change: for an approver, Save submits and approves in one step.

Many requests can be open on one method. They form a queue, oldest first. An approver approves one, a selection or all of them. Each approval is its own revision. A request that edits a field an earlier approval changed goes back to its author.

Rules cover item methods and job methods. Quote methods stay as they are. The feature is commercial (`packages/ee`), behind the `APPROVAL_RULES` entitlement, like the other approvals.

## Overview diagram

```mermaid
stateDiagram-v2
    [*] --> Open: "Submit for approval"
    [*] --> Approved: "Approver saves (self-approved)"
    Open --> Approved: "Approve all rows"
    Open --> Returned: "Approve some rows, or conflict"
    Open --> Rejected: "Reject with a note"
    Open --> Withdrawn: "Author withdraws"
    Returned --> Open: "Author resubmits"
    Returned --> Withdrawn: "Author withdraws"
    Approved --> [*]
    Rejected --> [*]
    Withdrawn --> [*]
```

## Problem Statement

1. Today a person with Edit on parts saves a method change at once. No second person sees it before it reaches a Draft version, or a job.
2. People who see a mistake in a work instruction cannot propose a fix. They need Edit, or they must ask an engineer.
3. Change notices have approval, but they are heavy. Each notice owns a new method version and moves through 5 stages. One company-wide rule approves the whole notice. A one-line instruction fix does not need that.
4. The approval engine (`approvalRule`) scopes a rule by document type and amount only. It cannot name an item.

## Proposed Solution

### The flow

1. An author opens the method editor of an item or a job. The editor accepts edits if an approver rule covers the method, even on an Active version.
2. The author clicks **Submit for approval**. The server stores a `methodChangeRequest` with the changes, the `baseValues` and the method the author edited. It opens an `approvalRequest` and notifies the approvers.
3. An approver opens the request. It shows the field table, with a tick box on each row. A **Preview on the shop floor** button opens the shop-floor view, with the changed operations marked.
4. For an item method, the approver picks the target version: an existing Draft version, or **New version**. A job method has one target, the job.
5. The approver approves all rows, approves the ticked rows, or rejects with a note.
6. The server merges the approved rows into the target as one revision. The revision names the request and the approver.

### Approval and merge, in one transaction

1. Lock the request row `FOR UPDATE`. Refuse unless its status is `Open`.
2. Check the caller against the rule (`canApproveRequest`).
3. Build the change set: the ticked rows and every row they depend on (see "Partial approval").
4. Compare each changed field with the target's current value. If the target value differs from the request's base value and from the request's new value, the field is a conflict.
5. If a conflict exists, set the request to `Returned` with the conflicts. Commit nothing.
6. Otherwise call `commitMethodChange` on the target at its current revision, with source `Approval`.
7. Set the request to `Approved`, or to `Returned` with the rows not approved.
8. Decide the `approvalRequest` with `decideApprovalRequest`.

The comparison in step 4 uses lineage ids. So it works on a version other than the one the author edited.

### Approve selected and approve all

1. The server sorts the chosen requests by `submittedAt`, oldest first.
2. It approves each one in its own transaction, as above, with one target version for the batch.
3. It stops at the first request that conflicts. It returns that request, and the ones after it stay `Open`.

### Partial approval

The approver ticks rows of the field table. A row is one entity of one lineage: an operation, a step, a slide, a material, a tool, or a link.

The server adds every row a ticked row needs:

- the create of its parent (a new step needs its new operation);
- a create named by its `position.after`;
- a create named by a link target;
- for a ticked delete, the deletes of its children.

The rows the approver did not tick stay on the request. The request goes to `Returned`, so the author can resubmit or withdraw them.

### Who sees what

| Person | Method with a rule | Method with no rule |
| --- | --- | --- |
| Can view, not an approver | Edits; Save is **Submit for approval** | Read only, as today (Edit permission needed) |
| Has Edit, not an approver | Edits; Save is **Submit for approval** | Saves directly, as today |
| Approver of the rule | Edits; Save submits and approves in one step, with a target version picker | Saves directly, as today |

### Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Unit of change | A new `methodChangeRequest` record on the method editor. Change notices stay as they are. | User choice. A request is light; a change notice stays for formal engineering changes. |
| What a request targets | The author edits any version, the Active one included. The approver picks the target at approval: a Draft version or a new one. | User choice. Released versions stay immutable. The approver decides what goes into which version. |
| Rule scope | `approvalRule.itemId`: one item, or null for every item. | User choice: item and fallback only. Item group and process scopes wait for a later version. |
| Rule matching | Most specific rule only; any one of its approvers. | User choice. Matches CODEOWNERS and the existing approval rules. |
| Self-approval | Allowed. An approver's Save submits and approves at once; history marks it self-approved. | User choice. |
| Who may propose | Anyone with View on the item's page, in the ERP. | User choice. The approver is the gate. A shop-floor entry point waits for a later version. |
| Many open requests | An independent queue, oldest first; no dependent stacks. | User choice. Each request starts from the latest state. |
| Approve all | One revision per request, oldest first; it stops at the first conflict. | User choice. Each revision names its request and author. |
| Partial approval | By row, with the rows they depend on added by the server. | User choice. Selecting single fields inside a row is out of scope. |
| Methods covered | Item methods and job methods. Quote methods are not covered. | User choice. A job takes the rule of the job's item. |
| Release of a version | Activating a version does not touch open requests; they still wait for a target. | Follows from the approver picking the target. |
| Review view | The field table, with a button that opens the shop-floor view, read only, with marks. | The user chose the shop-floor view first. The preview is a modal, so the build opens it from a button (see Changelog). |
| Licensing | Commercial, behind `APPROVAL_RULES`. Without the entitlement, no rule matches. | User choice. Same as other approvals. |
| Conflict check | Per field, against the request's `baseValues`, by lineage. | Works across versions. It needs no revision history of the target. |
| Idempotency | The server keys the approval commit `approval:{requestId}:{approvalRequestId}`. | A retry never commits twice. A caller key cannot use this prefix (see Risks). |
| Multi-tenancy (heuristic 1) | `methodChangeRequest` has `companyId`, PK `("id", "companyId")`, `id('mcr')`. | Repo convention. |
| Service shape (heuristic 2) | Operations in `items.server.ts`, for item and job methods; building blocks in `items.service.ts`. | Same as the method commit operations, which take a `root`. |
| RLS (heuristic 3) | `methodChangeRequest` is `serviceOnly()` in the authz manifest. | Same as `approvalRequest`. Every read goes through a service function. |
| Permissions (heuristic 4) | Submit: `methodRootRule("View", root.type)`, checked in `run`. Approve: `canApproveRequest`, checked in the service. | The approver rule is the gate, not the page level. |
| Forms (heuristic 5) | The editor posts JSON to `api+/methods+` routes, which parse it with the validators in `items.models.ts`. | The method editor already saves this way. A request carries a change list, not form fields. |
| Module layout (heuristic 6) | No new module. Items owns the request; production adds the job operations. | A request is a method change. |
| Contracts (heuristic 7) | New operations and a new enum value. `commitItemMethod` and `commitJobMethod` refuse a direct save when a rule covers the method. | This changes a published operation. Callers get `approval_required` and use the submit operation. |

## Data Model Changes

```mermaid
erDiagram
    approvalRule ||--o{ methodChangeRequest : "matches"
    methodChangeRequest ||--o{ methodRevision : "approved as"
    methodChangeRequest ||--o| approvalRequest : "decided by"
    makeMethod ||--o{ methodChangeRequest : "edited from"
    jobMakeMethod ||--o{ methodChangeRequest : "edited from"
```

```sql
-- Rule scope: null means every item.
ALTER TABLE "approvalRule" ADD COLUMN "itemId" TEXT;
ALTER TABLE "approvalRule" ADD CONSTRAINT "approvalRule_itemId_fkey"
  FOREIGN KEY ("itemId") REFERENCES "item"("id") ON DELETE CASCADE;
CREATE UNIQUE INDEX "approvalRule_methodChange_item_key"
  ON "approvalRule" ("companyId", COALESCE("itemId", ''))
  WHERE "documentType" = 'methodChangeRequest';

ALTER TYPE "approvalDocumentType" ADD VALUE 'methodChangeRequest';
ALTER TYPE "methodRevisionSource" ADD VALUE 'Approval';

CREATE TYPE "methodChangeRequestStatus" AS ENUM
  ('Open', 'Returned', 'Approved', 'Rejected', 'Withdrawn');

CREATE TABLE "methodChangeRequest" (
  "id" TEXT NOT NULL DEFAULT id('mcr'),
  "companyId" TEXT NOT NULL,
  "readableId" TEXT NOT NULL DEFAULT '',  -- '<item readableId>-CR-<n>', set by the service
  "itemId" TEXT NOT NULL,                 -- the rule is matched on this item
  "makeMethodId" TEXT,                    -- the version the author edited
  "jobMakeMethodId" TEXT,                 -- or the job method
  "baseRevision" INTEGER NOT NULL DEFAULT 0,
  "changes" JSONB NOT NULL DEFAULT '{"changes": [], "baseValues": {}}',
  "message" TEXT NOT NULL DEFAULT '',
  "status" "methodChangeRequestStatus" NOT NULL DEFAULT 'Open',
  "conflicts" JSONB,                      -- set when an approval returns it
  "submittedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "decidedBy" TEXT,
  "decidedAt" TIMESTAMP WITH TIME ZONE,
  "decisionNotes" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "methodChangeRequest_pkey" PRIMARY KEY ("id", "companyId"),
  -- <= 1, not = 1: deleting the edited Draft version sets makeMethodId to null.
  CONSTRAINT "methodChangeRequest_one_root" CHECK (num_nonnulls("makeMethodId", "jobMakeMethodId") <= 1),
  CONSTRAINT "methodChangeRequest_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE,
  -- item, makeMethod and jobMakeMethod have a primary key on "id" alone.
  CONSTRAINT "methodChangeRequest_item_fkey" FOREIGN KEY ("itemId") REFERENCES "item"("id") ON DELETE CASCADE,
  CONSTRAINT "methodChangeRequest_makeMethod_fkey" FOREIGN KEY ("makeMethodId") REFERENCES "makeMethod"("id") ON DELETE SET NULL,
  CONSTRAINT "methodChangeRequest_jobMakeMethod_fkey" FOREIGN KEY ("jobMakeMethodId") REFERENCES "jobMakeMethod"("id") ON DELETE CASCADE,
  CONSTRAINT "methodChangeRequest_decidedBy_fkey" FOREIGN KEY ("decidedBy") REFERENCES "user"("id") ON DELETE SET NULL,
  CONSTRAINT "methodChangeRequest_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "user"("id") ON DELETE RESTRICT,
  CONSTRAINT "methodChangeRequest_updatedBy_fkey" FOREIGN KEY ("updatedBy") REFERENCES "user"("id") ON DELETE SET NULL
);
-- The queue of an item, oldest first.
CREATE INDEX "methodChangeRequest_item_queue_idx"
  ON "methodChangeRequest" ("companyId", "itemId", "status", "submittedAt");
CREATE UNIQUE INDEX "methodChangeRequest_readableId_key"
  ON "methodChangeRequest" ("companyId", "readableId");
-- Plus partial indexes on makeMethodId, jobMakeMethodId, createdBy and decidedBy.

-- A revision names the request it came from, and who approved it.
ALTER TABLE "methodRevision" ADD COLUMN "changeRequestId" TEXT;
ALTER TABLE "methodRevision" ADD COLUMN "approvedBy" TEXT;
ALTER TABLE "methodRevision" ADD CONSTRAINT "methodRevision_changeRequest_fkey"
  FOREIGN KEY ("changeRequestId", "companyId") REFERENCES "methodChangeRequest"("id", "companyId") ON DELETE SET NULL ("changeRequestId");
ALTER TABLE "methodRevision" ADD CONSTRAINT "methodRevision_approvedBy_fkey"
  FOREIGN KEY ("approvedBy") REFERENCES "user"("id") ON DELETE SET NULL;
```

The migration is `20261210200840_method-change-requests.sql`. It also adds the `methodChangeRequest` branch to the `approvalRequests` view.

Notes:

- `makeMethodId` is `SET NULL` on delete: a request outlives a deleted Draft version, and its changes still find their rows by lineage.
- The status machine goes in `packages/database/src/lifecycle/methodChangeRequest.ts`. Every status write goes through it (`status-write-through-machine`).
- No trigger. The service writes every row.

## API / Service Changes

| Operation | File | Does |
| --- | --- | --- |
| `submitMethodChange` | `items.server.ts` | Stores a request from the author's changes to a `make` or `job` root. It opens the `approvalRequest` and notifies the approvers. It refuses when no rule covers the item. With `approve`, an approver's change merges at once. |
| `approveMethodChanges` | `items.server.ts` | Approves 1 to 100 requests of one item, oldest first, into one target. Takes `{ requestIds, rows?, target }`. `rows` is for one request only. |
| `rejectMethodChange` | `items.server.ts` | Rejects one request, with a note. |
| `withdrawMethodChange` | `items.server.ts` | The author withdraws an `Open` or `Returned` request. |
| `resubmitMethodChange` | `items.server.ts` | The author sends a `Returned` request back to `Open`, with new changes. |
| `getMethodChangeRequests` | `items.server.ts` | The queue of an item or a job method: one page, with author, status and change counts. No `changes` column. |
| `getMethodChangeRequest` | `items.server.ts` | One request with its changes and its preview against a target. |
| `getMethodApprovalState` | `items.server.ts` | Whether a rule covers a method, and whether the caller is an approver. The editor reads it to choose its Save button. |

Changes to existing code:

- `commitItemMethod` and `commitJobMethod` refuse with `approval_required` when a rule covers the method. The approver's one-step save calls `submitMethodChange` with `approve`, which stores the request and merges it in one transaction.
- `commitMethodChange` takes an optional `{ changeRequestId, approvedBy }` and writes them on the revision.
- `methodNotEditable` lets a request read an Active version. Commits into an Active version stay refused.
- `approveRequest` and `rejectRequest` (`packages/ee/src/approvals/service.ts`) get a `methodChangeRequest` branch that only decides the `approvalRequest`. The merge runs in `approveMethodChanges`, which calls `decideApprovalRequest` in its transaction.
- `getApprovalRuleByAmount` gets a sibling, `getMethodChangeRule(itemId)`. It returns the item's rule, else the fallback rule, else null.
- The `approvalRequests` view gets a `methodChangeRequest` branch. `content.ts` gets its notification copy.
- Caller idempotency keys get a `user:` prefix inside `commitMethodChange`. Server keys (`approval:`, `upgrade:`, `Copy:`) then cannot collide with a caller key.

## Closest Sibling

**Project change requests** (`projectChangeRequest`). A project change request stages a JSON change, goes through approval, and the ERP applies it on approval. This feature copies:

| Sibling file | Copied as |
| --- | --- |
| `packages/database/supabase/migrations/20261021002000_projects-baselines.sql` (`projectChangeRequest`) | The `methodChangeRequest` table shape: `readableId`, `decidedBy`, `decidedAt`, `decisionNotes`, `submittedAt` |
| `apps/erp/app/routes/x+/project+/$projectId.change-requests.$crId.tsx` | `apps/erp/app/routes/api+/methods+/requests.$requestId.ts` (read) and `$rootType.$rootId.requests.ts` (queue and submit) |
| `apps/erp/app/routes/x+/project+/$projectId.change-requests.$crId.status.tsx` | `apps/erp/app/routes/api+/methods+/requests.$requestId.$action.ts` (reject, withdraw, resubmit) and `requests.approve.ts` |
| `modules/projects/ui/ChangeRequests/ChangeRequestsTable.tsx` | `modules/items/ui/MethodEditor/ChangeRequestsSheet.tsx` (the queue) |
| `modules/projects/ui/ChangeRequests/ChangeRequestReview.tsx` | `modules/items/ui/MethodEditor/ChangeRequestReview.tsx` |
| `modules/projects/ui/ChangeRequests/ChangeRequestStatus.tsx` | `modules/items/ui/MethodEditor/ChangeRequestStatus.tsx` |
| `apps/erp/app/components/Modals/ApprovalDecision/ApprovalDecision.tsx` | Not reused. The review has its own reject dialog, with a required note. |

Deviations from the sibling:

1. A project change request has a `Draft` status. A method change request does not: the author's `methodDraft` is the draft.
2. The queue is a sheet inside the method workspace, not a table page. The work is on the method.
3. The review adds a target version picker and per-row tick boxes.
4. The routes are JSON `api+` routes. The workspace route (`x+/method+/$rootType.$rootId.tsx`) hosts the sheet and the review.

## UI Changes

Archetype: the document workspace (the method workspace this branch built), with a sheet for the queue.

1. **Method workspace header.** A **Requests** button with the count of `Open` requests. It opens the queue sheet.
2. **Save button.** `getMethodApprovalState` picks the label:
   - **Submit for approval** for a non-approver.
   - **Review and save** for an approver, as today. The review sheet adds the target version picker for an item method.
3. **Queue sheet.** One row per request, oldest first: readable id, author, message, status, change count, age. Tick boxes, then **Approve selected** and **Approve all**. A target version picker sits above the buttons.
4. **Request review.** It opens from a queue row. It shows the review table (`reviewGroups`), with a tick box per row. A **Preview on the shop floor** button opens the shop-floor view (`ShopFloorPreview`), read only, with the changed operations marked. Its buttons are **Approve**, **Approve ticked rows** and **Reject**.
5. **Author view.** A `Returned` request shows its conflicts in the existing base/theirs/yours cards. The author edits and resubmits, or withdraws.
6. **Settings → Approval rules.** The rule form shows an **Item** field when the document type is **Method change**. An empty field makes the fallback rule.
7. **History.** A revision from a request shows "Approved by {name}" and links the request. A self-approved revision shows "Self-approved".

The ERP sidebar's approvals list (`getApprovalsForUser`) lists method change requests like the other document types.

Copy: "Submit for approval", "Approve selected", "Approve all", "Approve ticked rows", "Into version", "New version", "Returned to author", "Self-approved". All strings use Lingui.

## Acceptance Criteria

Each criterion has a test in `tests/integration/items/method-change-requests.test.ts`, `method-change-requests-community.test.ts` (no entitlement) or `tests/e2e/items/method-change-requests.e2e.ts`. The notification in the first criterion has no test.

- [x] With a rule on item PN-1001 (approver Jane), a user with View on parts edits the Active method of PN-1001 and submits. Jane gets a notification. The request shows `Open` in the queue.
- [x] Jane approves it into the item's Draft version 4. Version 4 has one new revision, with `changeRequestId` set and `approvedBy` Jane. The Active version did not change.
- [x] Jane approves it into **New version**. The server creates version 5 as a Draft copy of the Active version, and the change is in version 5.
- [x] Two open requests edit different fields of one step. **Approve all** gives 2 revisions, oldest first. Both requests are `Approved`.
- [x] Two open requests edit the same field. **Approve all** approves the first and returns the second, with a conflict that shows base, theirs and yours.
- [x] A request adds an operation with 2 steps. The approver ticks one step only. The revision holds the new operation and that step. The request is `Returned` with the other step.
- [x] Jane edits PN-1001 herself and clicks Save. One revision is written, marked self-approved, with no `Open` request left.
- [x] Raj, an approver of the fallback rule only, cannot approve a request on PN-1001 (it has its own rule). The server refuses, whatever the UI shows.
- [x] An item with no rule and no fallback rule saves as today. `commitItemMethod` succeeds.
- [x] With a rule in place, `commitItemMethod` through MCP refuses with `approval_required`.
- [x] A job of PN-1001 takes PN-1001's rule. A supervisor's change to the job method waits for approval.
- [x] Without the `APPROVAL_RULES` entitlement, no rule matches and every save is direct.
- [x] A retry of the same approval commits once (same idempotency key).
- [x] Two approvers approve the same request at the same time. One commit happens; the other caller gets "already decided".
- [x] Activating version 4 leaves open requests `Open`.

## Risks

| Risk | Severity | Mitigation |
|------|----------|------------|
| A caller idempotency key collides with a server key (found in the branch review) | High | Prefix caller keys with `user:` in `commitMethodChange`. Check the source and target of a replayed upgrade. |
| Two approvals of one request race | Med | Lock the request `FOR UPDATE` and check `status = 'Open'` in the approval transaction. |
| Approve all holds locks for a long time | Med | One transaction per request, not one for the batch. At most 100 requests per call. |
| Partial approval misses a dependency, so a commit is refused | Med | The planner refuses a dangling ref (`required_field`, `duplicate_ref`). Unit tests cover the closure over parent, `position.after` and link refs. |
| A request's row no longer exists in the target version | Low | The conflict check reports a deleted row as a conflict, and the request is returned. |
| View users write rows (`methodChangeRequest`) | Med | Only through the service, with `itemRule("View")`. The table is `serviceOnly()`. A request changes no method until an approver approves it. |
| A changed published operation (`commitItemMethod` refuses with a rule) | Med | Only companies with a rule see it. The changelog names the new error and the submit operation. |

## Open Questions

> All answered by the user on 2026-12-10, before the spec was written.

- [x] What is a "request for change"? — **Answer:** a new lightweight change request on the method editor. Change notices stay as they are.
- [x] Which version does a request target? — **Answer:** the author proposes against any version, the Active one included. Released versions stay immutable.
- [x] Where does an approved change land? — **Answer:** the approver picks the target version at approval: an existing Draft or a new version.
- [x] What can a rule be scoped to? — **Answer:** one item, or every item as the fallback.
- [x] How many approvals does a request need? — **Answer:** the most specific rule only; any one of its approvers.
- [x] Can people save directly when a rule covers the method? — **Answer:** no, all changes go through a request.
- [x] Can an approver approve their own change? — **Answer:** yes. The user first chose "no", then changed it to "yes".
- [x] What does Save do for an approver? — **Answer:** it submits and approves in one step, and history marks it self-approved.
- [x] Who can submit, and from where? — **Answer:** anyone with View on the item, in the ERP only.
- [x] How do many open requests relate? — **Answer:** an independent queue, oldest first. "Approve all" makes one revision per request and stops at the first conflict.
- [x] Can an approver accept part of one request? — **Answer:** yes, by row, with the rows they depend on added.
- [x] Which methods are covered? — **Answer:** item methods and job methods.
- [x] How does an approver see a request? — **Answer:** the shop-floor view first, with marks, and the field table second.
- [x] Is it a paid feature? — **Answer:** yes, behind `APPROVAL_RULES`, like the other approvals.

## Changelog

- 2026-12-10: Created, after the questions above were answered.
- 2026-12-10: The plan (`.ai/plans/2026-12-10-method-change-requests.md`) settled these points. The build follows them.

| Topic | Choice | Reason |
| --- | --- | --- |
| Submit operation | One `submitMethodChange({ root })` takes `make` and `job` roots. | The other method operations take a `root`. One body has one gate. |
| New version target | `approveMethodChanges` and `submitMethodChange` take `targetMakeMethodId` or `newVersion`. The server makes the new version in the approval's transaction. | A failed approval leaves no version behind. (Changed 2026-12-11; the first build made it from the UI first.) |
| Approval state read | The method route loader calls `getMethodApprovalState`. It returns `required`, `canApprove`, `openCount` and the item's versions. | The loader already reads the method. No extra request per page load. |
| Request number | `readableId` is `<item readableId>-CR-<n>`, read under `pg_advisory_xact_lock` on the item scope. A unique index backs it. | No sequence row per company, and no lock on the item row. |
| Revision author | The revision's `createdBy` is the request's author. `approvedBy` is the approver. | History shows who wrote the change and who approved it. |
| Approval request on partial approval | The `approvalRequest` is decided `Approved`. A resubmit opens a new one. | One approval request per decision. |
| Approval request on submit | `insertMethodChangeRequest` inserts the `approvalRequest` with Kysely, in the transaction of the request. | A failed submit leaves no request without its approval. |
| A move to the same state | `lockMethodChangeRequest` refuses a move to the state the request is in. | Without it, a second approval of an Approved request and a resubmit of an Open one passed the machine check. |
| Review store | The request review and the author's `?edit=` session use an editor store that never saves a draft (`persist: false`). | A review must not overwrite the user's own draft of the same method. |
| Shop floor preview | The review opens the preview from a button, read only, with the changed operations marked. It is not a tab. | The preview is a modal. A read-only view stops an approver from editing a request. |
- 2026-12-10: Implemented, and moved to `implemented/`. The build differs from the first draft in these points. The sections above now show the build.

| Topic | Built | Reason |
| --- | --- | --- |
| Foreign keys | Single-column keys to `item`, `makeMethod` and `jobMakeMethod`. | Those tables have a primary key on `id` alone. |
| One root | `CHECK (num_nonnulls(...) <= 1)`, not `= 1`. | Deleting the edited Draft version sets `makeMethodId` to null. |
| Routes | JSON routes under `api+/methods+`, called with `useMutation`. | The editor already saves through these routes. |
| Proposal preview | `previewMethodCommit` takes `proposal`. It plans a change to an Active version that a rule covers. | Without it, **Submit for approval** stayed disabled on an Active version. |
| Per-row operations | The per-row method writes (`deleteMethodOperation` and others) also refuse with `approval_required`. | Without it, a caller could skip the request through a per-row write. |
| Request number | `<n>` counts the requests of every version of the part number. | Two revisions of one part share the readable id. |
| Leftover rows | A partial approval returns the rows not approved, pointing at the rows it made. | A resubmit then finds the new rows by lineage. |
| History source | A revision from a request has the source `Approval`. History shows "from a change request". | The browser check found the label missing. |

- 2026-12-11: Tests added for the last 3 acceptance criteria: a new version as the target, no entitlement, and activating a version.
- 2026-12-11: Fixes from the self-review of the branch.

| Topic | Change | Reason |
| --- | --- | --- |
| API | `approveMethodChanges` and `submitMethodChange.approve` take `newVersion`. `approveMethodChanges` returns `targetMakeMethodId`. | The UI no longer makes a version that a failed approval would leave behind. |
| API | `submitMethodChange` takes `idempotencyKey`, and returns `replayed`. A new column and partial unique index back it. | A submit whose answer was lost opens no second request. |
| API | `submitMethodChange` and `resubmitMethodChange` refuse an updated field with no base value. | A missing base value made every target conflict. |
| API | New `previewMethodChangeRequest`. `getMethodChangeRequest` takes `root`. | The review previews against the picked target. `?edit=` reads only a request of its own method. |
| Rules | An approver's own save into a bad target is refused, and opens no request. A resubmit re-checks View and the rule. A rule's item must be the company's. | Each was a missing guard. |
| Notifications | A partial approval and a conflict return say so. The author is told about a conflict return. | "Approved" was wrong for both. |
| UI | A request whose version was deleted can be rejected or withdrawn. An author who approves can withdraw. The header stays one row at 1024 px. | Dead ends found in review. |
