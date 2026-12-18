# Methods editor redesign: one-page editor, commits, versions and job upgrades

> Status: draft
> Author: Dane Albaugh (with Claude)
> Date: 2026-12-09

## TLDR

The bill of process and bill of materials editors become one page: an outline of the whole method, a detail panel and a where-used matrix. Edits go into a private draft on the server. Nothing writes to the method until the user reviews a side-by-side diff and commits. Every write to a method, from any source, goes through one commit engine. The commit engine checks the revision the draft started from, so two users never overwrite each other unseen. Each commit is a revision (v6 draft, r4) with a field-level history.

A released version is an immutable, content-hashed snapshot. A job stays on its version, as at Base Power. A rollout screen upgrades open jobs to a new version with a three-way merge that never rewrites recorded work. Kit parts get a point of use, so the MES shows and scraps them at the step that uses them, without a second count.

The same editor and commit engine serve item methods, quote lines and jobs. Linear project: Methods Editor Redesign (P-ENG-9). Research: `.ai/research/methods-editor-redesign.md`.

## Overview diagram

```mermaid
sequenceDiagram
    participant U as "Engineer"
    participant E as "Method editor"
    participant C as "commitMethodChange"
    participant D as "Postgres"
    participant R as "Rollout job"
    U->>E: "Edit outline (draft)"
    E->>C: "PUT draft (private)"
    U->>E: "Review diff, commit"
    E->>C: "POST commit, baseRevision"
    C->>D: "UPDATE root revision+1 WHERE revision=base"
    D-->>C: "0 rows: conflict, 409"
    C-->>E: "Head + conflicts, rebase"
    E->>C: "POST commit, new base"
    C->>D: "Writes + methodRevision, one tx"
    U->>R: "Release v6, pick jobs"
    R->>C: "Upgrade commit per job"
```

## Problem Statement

1. The editor loses edits. Each operation and each step is its own form. A save reloads every loader, collapses the operation panel and unmounts the Steps tab. Other open step forms lose their unsaved state. Customers lost work this way.
2. The user must save and reopen a new operation before it takes steps, tools or parameters. One operation with one step takes 9 clicks (ENG-425).
3. No single view shows the whole process. The user opens each operation, then each step (ENG-70, ENG-64, ENG-65).
4. Moving work between operations is hard. A step, its tools and its parts move one at a time, by hand.
5. Nobody can see who changed what. The item and quote method tables, and all step, tool and parameter tables, have no change history. A step reorder shows every step as edited (ENG-386). Versions have no note and no diff (ENG-94).
6. Writes do not check for concurrent edits. Two users who edit the same method both save, and the last save wins.
7. A job cannot take a new method version. The only path is Get Method, which deletes and inserts every row. The server refuses it once a job has recorded work.
8. Kit parts have one operation link, which means "issued here". Nothing says which later step uses a kit part. The MES lists every material of a method at every operation (ENG-30), so scrap shows parts that the operation never touches.
9. The job server guards are uneven. Step, tool and parameter writes do not check the job status. A step delete cascades and deletes its recorded results. A quote's method rows do not check the quote status on the server.

## Proposed Solution

### 1. Terms

| Term | Meaning |
|---|---|
| Method root | The row that owns one editable method and its `revision` counter: `makeMethod` for an item, the root `quoteMakeMethod` of a quote line, the root `jobMakeMethod` of a job. A root covers its whole tree, kit methods included. |
| Lineage id | `lineageId`: an id that a method row keeps through every copy (new version, quote, job). It pairs "op 20 in v5" with "op 20 in v6" and "op 20 on job J-104". |
| Change | One entry of a changeset: `create`, `update`, `move` or `delete` of one entity. |
| Commit | One accepted changeset. It makes one `methodRevision` row and adds 1 to the root's `revision`. |
| Draft | One user's uncommitted changeset for one root, kept on the server. Private to that user. |
| Version | `makeMethod.version` of an item method (v5, v6). Unchanged. |
| Released snapshot | The immutable, content-hashed copy of a version, written when the version is activated. |
| Upgrade | A commit on a job that moves it from one released snapshot to a newer one, by a three-way merge. |
| Supply point | The operation where a part is issued (`methodOperationId`, `jobOperationId`). Only supply points count quantities. |
| Point of use | A later step that uses a kit part, with a quantity. It never counts toward demand, issue or cost. |

### 2. The commit engine (one write path)

Every write to a method row goes through the commit engine: `commitMethodChange`, a mediator in `items.service.ts`, and its pure helpers. This applies to the editor, every MCP and API operation, Onshape sync, change notice drafts, the assembly instruction sync, get-method copies and job upgrades. A single-row API call becomes a one-change commit with a generated message, such as "API: updated step 'Inspect bore'". A bulk writer (a copy, a sync, an import, a change notice draft) keeps its own SQL. It calls `stampMethodRevision` in the same transaction, so the revision still moves.

The commit engine runs one transaction at READ COMMITTED:

1. Read `methodRevision` by `idempotencyKey`. If a row exists, return it. Nothing else runs.
2. Lock the root and check the base in one statement: `UPDATE root SET revision = revision + 1 WHERE id = $1 AND "companyId" = $2 AND revision = $base RETURNING revision`.
3. If no row returns, read the root. Return `revision_conflict` (409) with the head revision, the commits after the base and the conflicts. Return `method_not_editable` (422) if the status forbids the write.
4. Take the parent lock with `FOR SHARE`. For an item, check that the status is Draft, then run `checkRevisionLock` and the change notice check. For a quote, check that `quote.status` is Draft. For a job, check that `job.status` is not Completed, Cancelled or Closed.
5. Lock every changed row `FOR UPDATE`, in id order, one statement per table.
6. Run `planMethodChange(current, changes)`, a pure function. It returns the row writes, the field-level before and after, and the refusals.
7. If one refusal exists, roll back and return `change_refused` (422) with every refusal.
8. Write the rows with one INSERT, one `UPDATE … FROM (VALUES …)` and one DELETE per table.
9. Insert the `methodRevision` row.
10. If the source is the editor, delete the user's draft.

After the commit, stage the out-of-band work as Inngest events with the key `{rootId}:{revision}`. This covers the quote line reprice, the job reschedule and the cost rollup. A retry of an event finds the first run by its key.

The UPDATE in step 2 takes the root row lock and checks the base atomically. A second commit on the same base waits for the first, then finds `revision` changed and gets 0 rows. READ COMMITTED is enough, because the root row is the one point of serialization. The transaction holds no lock across user think-time. It holds one root lock for the time of a few bulk statements.

A retried request with the same idempotency key can lose the race to its own first attempt. Then it gets 0 rows in step 2. Before it returns a 409, the commit engine reads by the key again and returns the stored revision.

The lock order is root, then parent (`FOR SHARE`), then the changed rows in id order. Every writer of method rows uses this order, so two commits cannot deadlock. MES issue and record writers lock only the child rows they change. Steps 5 and 6 read those rows under lock, so a refusal decision always uses committed values.

### 3. Changesets

A client sends only the changed fields. The server computes every "before" value from the locked rows.

```ts
type MethodChange =
  | { op: "create"; entity: MethodEntity; ref: string; parent?: EntityRef; position?: Position; fields: Record<string, unknown> }
  | { op: "update"; entity: MethodEntity; lineageId: string; fields: Record<string, unknown> }
  | { op: "move";   entity: "operation" | "step" | "material" | "tool"; lineageId: string; to: { operation?: EntityRef }; position?: Position }
  | { op: "delete"; entity: MethodEntity; lineageId: string };
type MethodEntity = "operation" | "step" | "slide" | "parameter" | "tool" | "toolStep"
  | "material" | "materialStep" | "materialUse" | "workInstruction";
type EntityRef = { lineageId: string } | { ref: string };   // ref: a row created earlier in the same changeset
type Position = { after: EntityRef | null };              // the server computes "order" / "sortOrder"
```

A `move` changes position or parent only. The history records it as a move, not as an edit of the other rows (ENG-386).

`planMethodChange` applies these rules. A refusal names the entity, the rule and the reason.

| Rule | Applies to |
|---|---|
| A moved step takes its tool links. If the target operation has the same tool, the step links to that tool. If not, the plan adds the tool with the same quantity. The plan removes the tool from the source operation when no source step still uses it. | all roots |
| A part whose step links all move, moves with them. A part linked to a moved step and to a step that stays is a refusal. The editor flags it, and the user splits the line, keeps it or moves it. | all roots |
| A part's step links (`methodMaterialStep`) are on the part's own operation. | all roots |
| The point-of-use quantities of a kit part add up to no more than the part's quantity per kit. | all roots |
| A point of use is a step at or after the kit's supply operation, in the same root. The part must be in the kit: in the kit line's child method for a BOM kit, or in the kit item's active method for a loose kit. | all roots |
| Delete an operation that has `productionEvent` or `productionQuantity` rows: refused. | job |
| Delete a step that has `jobOperationStepRecord` rows: refused. | job |
| Move a step with recorded results, or an issued material, to another operation: refused. | job |
| Delete a material with `quantityIssued > 0`, or set `estimatedQuantity` below `quantityIssued`: refused. | job |
| Any write when the quote is not Draft: refused. | quote |

Each automatic change in the first 2 rules is a separate entry in the review diff.

### 4. Drafts, review and conflicts

1. The editor keeps the working changeset in a Zustand store per root. It shows the head document with the changeset applied.
2. The store sends the changeset to `PUT …/draft` with a 2-second debounce. The draft is private. It is not a commit, and it survives a browser crash.
3. The draft keeps the base revision and, for each updated field, the base value it saw.
4. When the user clicks Save, the editor shows the review: the head on the left, the draft on the right and a required commit message. The review uses the diff engine (`diffMethod`) and pairs rows by lineage id.
5. On a 409, the server returns the conflicts. A conflict is a field in the draft that a commit after the base also changed, or a row that a later commit deleted. The server reads them from the `changes` of those revisions.
6. The editor rebases. The left side becomes the head. Changes that do not conflict carry over. Each conflict shows both values. A banner names each later commit, with its author, time and message, and links to its diff.
7. The Save button stays disabled until the user has resolved every conflict. The user then commits again on the new base.

The editor reads the other users' drafts (`methodDraft` rows of the root, `updatedAt` in the last 15 minutes) and shows "Alex is editing". It does not lock the method.

Slide images and models upload to storage when the user adds them. The draft holds their paths. A nightly job deletes uploads of drafts that the user discarded more than 7 days ago. <!-- NOT BUILT: no cleanup job exists yet; discarded draft uploads stay in storage. -->

### 5. Versions, history and released snapshots

- Commits go only to Draft item versions. An Active version is never edited, as today. A change to an Active version is a new version.
- A draft revision shows as "v6 draft, r4": `makeMethod.version` and `makeMethod.revision`.
- Activation (`activateMethodVersion`, under `lockItemMakeMethods`) builds the snapshot in the same transaction. The snapshot is the canonical JSON of the whole tree. The transaction inserts it into `methodVersionSnapshot` with a SHA-256 `contentHash`. No code path updates or deletes a snapshot, and no RLS policy allows it.
- The history panel lists the revisions with their author, time, message and source. One query reads them, without `changes`. A click loads one revision's `changes`.
- A diff between 2 released versions reads 2 snapshot rows. A diff between 2 revisions of one draft merges the `changes` of the revisions between them.
- The method history lives in `methodRevision`, not in the audit log. The audit log archives rows after 30 days. A method's history must stay as long as the method.

### 6. Job upgrades and rollout

A job records the snapshot it came from in `jobMakeMethod.sourceSnapshotId` (root only). A quote line records it in `quoteMakeMethod.sourceSnapshotId`. `quoteLineToJob` copies it to the job. A job stays on its snapshot until a user upgrades it.

An upgrade is a three-way merge:

- base: the job's source snapshot
- theirs: the new snapshot
- ours: the job's current rows, local edits included

The merge pairs rows by lineage id. It produces one changeset with the source `Upgrade`. The commit engine applies it with the job rules of section 3. Rows that both sides changed, and changes that a job rule refuses, are conflicts.

After an item version is activated, the rollout screen lists the open jobs of that item on an older snapshot, 25 per page. For each page it reads the 2 snapshots once. It reads the jobs' rows and recorded work with one query per table (`jobId IN (…)`).

| Job state for this diff | Shown as | Default |
|---|---|---|
| No production recorded | Ready | Selected |
| Work recorded, but no change touches it | Ready | Not selected |
| A change touches recorded or in-progress work | Needs review | Not selected |
| No `sourceSnapshotId` (created from an unreleased method, or before this change) | No upgrade base | Not selectable |

For a job that needs review, the user opens it and resolves each conflict. The user keeps the job's side, or skips the job. A kept side is an exception. The job shows "v6, 1 exception".

`POST /api/jobs/{jobId}/upgrades` and the bulk rollout send one Inngest event per job, with the id `upgrade:{jobId}:{snapshotId}`. The step calls `commitMethodChange` with the job revision read at plan time, and with that id as the idempotency key. If the job changed after the plan, the step marks the job "Needs review" and does not retry the merge blindly.

An upgrade updates rows in place and keeps their ids. A MES operator on an open operation sees the new instructions at the next realtime refresh. The MES does not send the operator away with "This operation has been deleted".

### 7. Kit parts: supply point and point of use

- A supply point stays as it is: `methodOperationId` and `jobOperationId`, and the kit line's operation for kit parts.
- Issue (`issueJobOperationMaterials`), backflush, MRP demand (`openJobMaterialLines`) and cost read only supply points. They do not change.
- A point of use is a `methodMaterialUse` row (and its quote and job copies). It holds the kit line, the part's item, the step and a quantity.
- A point of use names the item, not a row id. One table therefore serves BOM kits and loose kits, and the link survives a new version of the kit.
- `getScrappableParts` at an operation lists each part once. It lists the parts supplied there that have no point of use elsewhere, plus the kit parts whose point of use is on that operation. A part with no operation and no point of use still shows at every operation, as today.
- A scrap posts against the one existing part row (`jobMaterial`, or the kit serial for tracked parts). The current relief logic (`relieveConsumedToScrap`) then relieves it once.
- The where-used matrix shows kit parts at their point of use as "via Kit K-100 (issued at op 10)". Its totals count supply points only.

This project also fixes 2 issue bugs:

1. `issueJobOperationMaterials` can hold a row twice when a kit part is also linked to the kit's operation. The fix de-duplicates `materialsToIssue` by `jobMaterial.id`.
2. The issue formula multiplies a kit part's per-kit `quantity` by the parent operation's units. The fix multiplies it by the kit line's quantity.

### 8. The editor page

The archetype is the record detail workspace of `carbon-design` (`references/page-archetypes.md`). It replaces the Bill of Process and Bill of Materials cards on an item make method, a quote line and a job.

| Area | Content |
|---|---|
| Header bar | Version and revision ("v6 draft, r4"), status, presence, History. A sticky bar: "14 unsaved changes · Discard · Review & save". |
| Outline (left, default) | Operations, then steps. Each row shows its process, work center, times and counts of steps, tools and parts. Expand all and Collapse all. Dirty marks on each row: added, changed, moved, deleted. |
| Detail panel (right) | The selected operation or step: fields, work instruction, parameters, tools, parts and points of use, slides. A new operation takes steps at once, because it is in the draft (ENG-425). |
| Where-used matrix (tab) | Rows are parts and tools. Columns are operations. A cell shows the quantity and the steps. Drag a cell to another column to move the use. |
| Commands | Drag and drop with `@dnd-kit` (already a dependency) inside and across operations. Multi-select. "Move to op…". Cut and paste. Cmd+Enter opens the review (ENG-297). A browser prompt blocks navigation with unsaved changes. |

**As built (December 2026).** The build differs from this section in 5 ways:

| Spec | As built |
|---|---|
| The editor replaces the cards on the item, quote and job pages. | The editor has its own route, `/x/method/{make\|quote\|job}/{id}`. The pages show a read-only summary with an "Edit method" link. |
| Outline and detail panel side by side. | A tree of operations and steps beside an inspector for the selected row. A handle resizes the two panes, and each pane collapses to a slice or hides. |
| The review uses the change notice diff viewer. | A full-screen review sheet shows each field before and after, from `previewMethodCommit`. |
| Where Used is a tab. | Where Used is a second view of the list pane (`?view=where-used`). |
| No preview for the shop floor. | A shop floor preview shows the operator screen with a sample job. |

The page reads one document per root: `GET …/document` returns the tree, the revision and the drafts of other users, in one loader. The page does not revalidate other loaders after a draft save. A commit replaces the document in the store from the response.

### Design Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Write path | All method writes go through `commitMethodChange` | A write that skips it would break the conflict check and leave gaps in the history. User decision Q1. |
| Concurrency | Optimistic: a conditional UPDATE of `revision` on the root, at READ COMMITTED | The single row lock serializes commits per method. No lock is held while a user edits. User decision. |
| Lock order | Root, then parent `FOR SHARE`, then changed rows in id order | A fixed order prevents deadlocks. The checks read under the lock (`.claude/rules/concurrency.md`). |
| Unit of a commit | The method root and its whole tree | One lock per commit. A point of use can link a kit part to a parent step in one commit. |
| Draft storage | Server, private to the user, one per user and root | Work survives a crash. It is still not autosave to the method. User decision Q2 of the first round. |
| Conflict handling | Carry over changes that do not conflict, show conflicts, require a new confirmation | No work is lost, and the user sees what they overwrite. User decision Q3. |
| Editable versions | Draft only. Active and Archived are frozen. | Same rule as today and as every competitor in the research. Decided by Claude (delegated). |
| Version labels | **Changed 2026-12-18:** `v{major}.{minor}.{patch}` once released, bumped by the largest change since the replaced version (`versionLabel`). Earlier: `v{version}`, with no major, minor or patch label. | The user reversed the earlier call after Talos asked for it (#planning, 12 Dec; #ext-carbon-talos, 13 Dec). Patch is text only, Minor values, parts and tools, Major operations or steps added, removed, moved or turned off. A Patch release upgrades open jobs that merge cleanly. |
| Released versions | Immutable JSONB snapshot with a SHA-256 content hash | Diffs and history read 1 row per version. The hash proves a version never changed. Base Power uses the same model. |
| Row pairing | `lineageId` on every method, quote and job row | Pairing by matching fields (`correlate`) cannot safely drive an upgrade of a live job. |
| History store | `methodRevision`, one row per commit with a `changes` JSONB | It is always read whole. It is never archived. The audit log stays as it is. |
| Job upgrades | Three-way merge, chosen per job on a rollout screen, never automatic | Jobs stay on their version unless a user chooses (Base Power). Recorded work is never rewritten. User decision Q5. |
| Job rules | Refusals in section 3 | They close the server gaps that the research found. |
| Step record delete | Change the `jobOperationStepRecord` FK from CASCADE to RESTRICT | A constraint, not a trigger. It also covers a race with a MES record. |
| Kit parts | Supply point counts. Point of use only shows. | Quantities count once. User decision. |
| Out-of-band work | Inngest events keyed by `{rootId}:{revision}` | A retry finds the first run. A side effect never runs inside the transaction. |
| Code location | The commit engine is in the items module. Sales and production call it for quote and job roots. | The items module owns make methods and `diffMethod`. One commit engine serves the 3 root types. |
| 1. Multi-tenancy | Every new table has `companyId`, a composite PK `("id", "companyId")` and `id('prefix')` | Repository rule. |
| 2. Service shape | Operations use `defineServiceFn` in `items.server.ts`. Building blocks take `db` and return `{ data, error }`. | Root `AGENTS.md` (`no-db-client-in-service`). |
| 3. RLS | Snapshots and revisions: SELECT and INSERT only. Drafts: the owner only. Points of use: same policies as `methodMaterialStep`. | Append-only history. A draft is private. |
| 4. Permissions | Item root: `parts` Edit. Quote root: `sales` Edit. Job root: `production` Edit. Rollout: `production` Edit. | The same pages that guard the method today. |
| 5. Forms | The editor is not a `ValidatedForm` page. Field inputs validate with zod in the store. The commit endpoint validates the changeset with zod. | One changeset replaces many forms. The server stays the source of truth. |
| 6. Module layout | No new module. New code goes in `items.server.ts`, `items.service.ts`, `items.models.ts` and `items/ui/MethodEditor/`. | `module-shape` rule. |
| 7. Backward compatibility | MCP operations keep their names and inputs. They become one-change commits. New columns are additive. | No public contract breaks. |

## Data Model Changes

### New columns

| Table | Column | Notes |
|---|---|---|
| `methodOperation`, `methodOperationStep`, `methodOperationStepSlide`, `methodOperationParameter`, `methodOperationTool`, `methodMaterial`, and the 6 `quote*` and 6 `job*` copies | `lineageId TEXT NOT NULL` | A new row gets an opaque id, `id('lin')`. A copy keeps the source's `lineageId`. Unique `("makeMethodId", "lineageId")` on operation and material tables. The commit enforces uniqueness for child rows. |
| `makeMethod`, `quoteMakeMethod`, `jobMakeMethod` | `revision INTEGER NOT NULL DEFAULT 0` | Only the root row of a quote or job uses it. |
| `quoteMakeMethod`, `jobMakeMethod` | `sourceSnapshotId TEXT NULL` | Root only. FK to `methodVersionSnapshot`. |

Backfill: add each `lineageId` column as nullable. Release the code that writes it. Backfill each row with a new `id('lin')`. Then add `CHECK ("lineageId" IS NOT NULL) NOT VALID`, and `VALIDATE` it. Jobs and quotes that exist before this change get no `sourceSnapshotId`, so they cannot upgrade.

### New tables

```mermaid
erDiagram
    makeMethod ||--o{ methodRevision : "has commits"
    makeMethod ||--o{ methodVersionSnapshot : "released as"
    makeMethod ||--o{ methodDraft : "drafted by user"
    methodVersionSnapshot ||--o{ jobMakeMethod : "source of"
    methodMaterial ||--o{ methodMaterialUse : "kit line has uses"
    methodOperationStep ||--o{ methodMaterialUse : "point of use"
```

```sql
CREATE TYPE "methodRevisionSource" AS ENUM ('Editor', 'API', 'Sync', 'Copy', 'Upgrade', 'Change Notice');

CREATE TABLE "methodRevision" (
    "id" TEXT NOT NULL DEFAULT id('mrev'),
    "companyId" TEXT NOT NULL,
    "makeMethodId" TEXT,
    "quoteMakeMethodId" TEXT,
    "jobMakeMethodId" TEXT,
    "revision" INTEGER NOT NULL,
    "baseRevision" INTEGER NOT NULL,
    "source" "methodRevisionSource" NOT NULL,
    "message" TEXT NOT NULL,
    "changes" JSONB NOT NULL,              -- [{ entity, lineageId, op, fields: { f: { before, after } } }]
    "fromSnapshotId" TEXT,                 -- Upgrade only
    "toSnapshotId" TEXT,                   -- Upgrade only
    "exceptions" JSONB,                    -- Upgrade only: lineage ids kept on the job side
    "idempotencyKey" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL REFERENCES "user"("id"),
    "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    CONSTRAINT "methodRevision_pkey" PRIMARY KEY ("id", "companyId"),
    CONSTRAINT "methodRevision_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE,
    CONSTRAINT "methodRevision_one_root" CHECK (num_nonnulls("makeMethodId", "quoteMakeMethodId", "jobMakeMethodId") = 1)
    -- plus composite FKs to the 3 root tables, ON DELETE CASCADE
);
CREATE UNIQUE INDEX "methodRevision_make_rev" ON "methodRevision" ("makeMethodId", "revision") WHERE "makeMethodId" IS NOT NULL;
CREATE UNIQUE INDEX "methodRevision_quote_rev" ON "methodRevision" ("quoteMakeMethodId", "revision") WHERE "quoteMakeMethodId" IS NOT NULL;
CREATE UNIQUE INDEX "methodRevision_job_rev" ON "methodRevision" ("jobMakeMethodId", "revision") WHERE "jobMakeMethodId" IS NOT NULL;
CREATE UNIQUE INDEX "methodRevision_idempotency" ON "methodRevision" ("companyId", "idempotencyKey");

CREATE TABLE "methodVersionSnapshot" (
    "id" TEXT NOT NULL DEFAULT id('mvs'),
    "companyId" TEXT NOT NULL,
    "makeMethodId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "version" NUMERIC(10,2) NOT NULL,
    "revision" INTEGER NOT NULL,           -- the draft revision that was released
    "contentHash" TEXT NOT NULL,           -- SHA-256 of the canonical snapshot JSON
    "snapshot" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL REFERENCES "user"("id"),
    "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    CONSTRAINT "methodVersionSnapshot_pkey" PRIMARY KEY ("id", "companyId"),
    CONSTRAINT "methodVersionSnapshot_makeMethod_unique" UNIQUE ("makeMethodId", "companyId")
);
CREATE INDEX "methodVersionSnapshot_item" ON "methodVersionSnapshot" ("companyId", "itemId", "version");

CREATE TABLE "methodDraft" (
    "id" TEXT NOT NULL DEFAULT id('mdft'),
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL REFERENCES "user"("id"),
    "makeMethodId" TEXT,
    "quoteMakeMethodId" TEXT,
    "jobMakeMethodId" TEXT,
    "baseRevision" INTEGER NOT NULL,
    "changes" JSONB NOT NULL,              -- MethodChange[] plus the base value of each updated field
    "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    CONSTRAINT "methodDraft_pkey" PRIMARY KEY ("id", "companyId"),
    CONSTRAINT "methodDraft_one_root" CHECK (num_nonnulls("makeMethodId", "quoteMakeMethodId", "jobMakeMethodId") = 1)
);
CREATE UNIQUE INDEX "methodDraft_user_root" ON "methodDraft"
    ("userId", COALESCE("makeMethodId", "quoteMakeMethodId", "jobMakeMethodId"));

CREATE TABLE "methodMaterialUse" (
    "id" TEXT NOT NULL DEFAULT id('mmu'),
    "companyId" TEXT NOT NULL,
    "kitMaterialId" TEXT NOT NULL,         -- the kit line (BOM kit or loose kit)
    "itemId" TEXT NOT NULL,                -- the part inside the kit
    "methodOperationStepId" TEXT NOT NULL, -- the step that uses it
    "quantity" NUMERIC NOT NULL CHECK ("quantity" > 0),
    "createdBy" TEXT NOT NULL REFERENCES "user"("id"),
    "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    "updatedBy" TEXT REFERENCES "user"("id"),
    "updatedAt" TIMESTAMP WITH TIME ZONE,
    CONSTRAINT "methodMaterialUse_pkey" PRIMARY KEY ("id", "companyId"),
    CONSTRAINT "methodMaterialUse_unique" UNIQUE ("kitMaterialId", "itemId", "methodOperationStepId")
    -- FKs: kitMaterialId -> methodMaterial, methodOperationStepId -> methodOperationStep, both ON DELETE CASCADE
);
-- quoteMaterialUse and jobMaterialUse: the same shape on the quote and job tables.
```

Other schema changes:

- `jobOperationStepRecord_jobOperationStepId_fkey` changes from ON DELETE CASCADE to ON DELETE RESTRICT.
- This change adds no triggers.
- `get_method_tree` and the get-method copy paths carry `lineageId` and the use tables.

## API / Service Changes

Resource routes under `apps/erp/app/routes/api+/methods+/`. `{root}` is `make/{id}`, `quote/{id}` or `job/{id}`. Every write takes an `Idempotency-Key` header. Errors use one shape: `{ error: { type, message, details } }`.

| Method and path | Purpose | Responses |
|---|---|---|
| `GET /methods/{root}/document` | The tree, `revision`, `version`, status and other users' drafts | 200 |
| `PUT /methods/{root}/draft` | Save the user's draft | 200 |
| `DELETE /methods/{root}/draft` | Discard the draft | 204 |
| `POST /methods/{root}/commits` | `{ baseRevision, message, changes }` | 201 `{ revision }`, 409 `revision_conflict { headRevision, commits, conflicts }`, 422 `change_refused { refusals }` or `method_not_editable` |
| `GET /methods/{root}/commits?cursor=` | Commit list without `changes`, 25 per page, newest first | 200 |
| `GET /methods/{root}/commits/{revision}` | One commit with `changes` | 200 |
| `GET /methods/make/{id}/diff?against={makeMethodId}` | Diff of 2 released snapshots | 200 |
| `GET /method-versions/{snapshotId}/rollout?cursor=` | Open jobs on older snapshots, with their state | 200 |
| `POST /jobs/{jobId}/upgrades` | `{ snapshotId, expectedRevision, resolutions }` | 202 (queued), 409 if the job changed |

Service functions:

| Function | File | Role |
|---|---|---|
| `commitMethodChange` | `items.service.ts` | The commit engine (section 2) |
| `planMethodChange` | `items.service.ts` | Pure. Rules, writes and field-level diff. |
| `readMethodDocument` | `items.service.ts` | One read per table for one root |
| `buildMethodSnapshot`, `hashMethodSnapshot` | `items.service.ts` | Canonical JSON and SHA-256 |
| `mergeMethodUpgrade` | `items.service.ts` | Pure three-way merge to a changeset plus conflicts |
| `commitItemMethod`, `saveMethodDraft`; `commitQuoteMethod`; `commitJobMethod`, `upgradeJobMethods` | `items.server.ts`, `sales.server.ts`, `production.server.ts` | `defineServiceFn` operations, so MCP gets them |
| `methodUpgradeFunction` | `apps/erp/app/utils/method-upgrade.server.ts` | Inngest, one event per job |

Existing write operations (`createMethodOperation`, `updateMethodOperation`, the step, tool, parameter and material operations, the quote and job equivalents) keep their contracts. Each builds a one-change changeset and calls `commitMethodChange` with the head revision as the base. A concurrent commit then gives a 409 that the caller can retry.

## Closest Sibling

- Editor: today's `BillOfProcess.tsx` and `BillOfMaterial.tsx` (items), `QuoteBillOfProcess.tsx` and `JobBillOfProcess.tsx`. The new editor replaces all 6 with one `MethodEditor` and a root adapter.
- Review and history: the change notice diff, `diffMethod` (`items.service.ts`) and `ChangeNoticeDiffViewer.tsx`. The review screen uses this component, with lineage pairing in place of `correlate`.
- Version activation: `activateMethodVersion` and `lockItemMakeMethods`.

Deviations from the sibling:

1. The editor uses one changeset in place of one form per record.
2. Rows pair by `lineageId`, not by matching fields.

Both are rows in Design Decisions.

## UI Changes

- New `apps/erp/app/modules/items/ui/MethodEditor/`, which holds the outline, the detail panel, the matrix, the review, the history panel and the rollout table.
- The new editor replaces the Bill of Process and Bill of Materials cards in 3 places:
  - `x+/part+/$itemId.make.$makeMethodId.tsx` and its tool and service equivalents
  - the quote line method route
  - the job method route
- The rollout screen is a tab on the item's method version page, after activation.
- The MES step view lists the kit parts with a point of use at that step. The MES scrap list follows section 7.
- The editor uses no `useEffect` for data flow. It uses the Zustand store with selectors, a debounced draft save in a store action, and `@dnd-kit`.

## Acceptance Criteria

- [ ] A user edits 3 steps on 2 operations and commits once. The method holds all 3 changes, and the editor loses no open edit.
- [ ] A user adds a new operation with 2 steps and a tool, then commits once. The tabs are never disabled.
- [ ] The editor shows "N unsaved changes" and a dirty mark on each changed row. Navigation away with changes asks for confirmation.
- [ ] A user closes the browser with a draft, opens the method again and gets the draft back.
- [ ] User A and user B start from r3. A commits r4. B commits and gets a 409. B sees A's commit, the carried-over changes and the conflicts. B resolves them and commits r5.
- [ ] Two parallel `POST …/commits` on the same base make exactly one revision. The other gets 409. A two-connection integration test proves this.
- [ ] The same commit request sent twice with one idempotency key makes one revision, and both calls return it.
- [ ] An MCP `updateMethodOperation` call makes one revision with source API, and the history shows it.
- [ ] Moving a step from op 50 to op 60 moves its tool links and its parts linked only to that step. The review lists each moved row.
- [ ] The commit refuses a step move whose part a staying step shares, until the user resolves the part.
- [ ] A step reorder records one move entry. The history does not show the other steps as edited.
- [ ] The commit engine refuses a commit to an Active version, a non-Draft quote or a Completed job with `method_not_editable`.
- [ ] On an In Progress job, the commit refuses the delete of a step with recorded results. A text edit of the same step commits and keeps the step id.
- [ ] Activating v6 writes one snapshot. Its `contentHash` equals the hash of a rebuilt snapshot of the same rows.
- [ ] The rollout for v6 shows a job with no production as Ready and selected. A job with a recorded result on a changed step shows as Needs review.
- [ ] An upgraded job keeps every row id that both versions share. Its history shows "Upgraded v5 to v6".
- [ ] A kit part has 4 per kit, with points of use at op 20 (3) and op 30 (1). The MES shows it at both steps. MRP demand and the issue quantity stay at 4.
- [ ] Scrapping that part at op 30 relieves it once. The scrap list at op 10 does not show it.
- [ ] The commit refuses points of use of 3 and 3 for a part with 4 per kit.
- [ ] `issueJobOperationMaterials` issues a part once when it is also linked to its kit's operation.
- [ ] The history panel lists 100 commits with one query, and opens one commit's changes with one query.

## Risks

| Risk | Severity | Mitigation |
|---|---|---|
| A write path that skips `commitMethodChange` breaks the conflict check | High | A `@carbon/checks` rule refuses direct writes to method tables outside `items.service.ts`. Every existing path moves in this project. |
| The lineage backfill on the job tables is slow | Medium | Nullable column, batched backfill, `NOT VALID` check, then `VALIDATE`. |
| Large `changes` JSONB on a big commit (a copy of a 500-row method) | Low | A copy writes one summary change (`{ op: "copy", source }`), not every field. |
| Rollout merge on a page of 25 jobs is slow | Medium | One query per table per page, and the pure merge in memory. A benchmark on a 200-operation method is part of the plan. |
| The CASCADE to RESTRICT change breaks a path that deleted steps with records | Medium | That path is the bug in Problem 9. The commit refuses it first, with a clear reason. |
| Old jobs cannot upgrade | Low | They keep Get Method. The rollout shows "No upgrade base". |
| One editor for 3 roots grows special cases | Medium | One root adapter per root type: read, rules and permissions. The commit engine has no root-specific code. |

## Open Questions

> HARD STOP: Do not proceed with implementation until these are answered.

- [x] Layout — **Answer:** One outline of the whole method, a detail panel to dig in, and a where-used matrix.
- [x] Save model — **Answer:** No autosave to the method. A clear dirty state, and a review diff before each commit.
- [x] Scope — **Answer:** Bill of process and bill of materials, redesigned from the start. Item methods, quote lines and jobs, all in one release.
- [x] Hard lock or optimistic — **Answer:** Optimistic, with a presence indicator.
- [x] Draft safety — **Answer:** A private draft on the server.
- [x] Editable versions — **Answer (delegated to Claude):** Draft versions only. Active versions are frozen.
- [x] Q1 Write path — **Answer:** Every write to a method goes through one shared commit function.
- [x] Q2 Moving a step — **Answer:** The step takes its tools and parts. A shared part is a refusal until the user resolves it. A part's step links must be on its own operation.
- [x] Q3 Rebase after a conflict — **Answer:** Carry over the changes that do not conflict, show the conflicts, and require a new confirmation.
- [x] Q4 Phasing — **Answer:** Everything in one release: commit engine, editor, history, matrix, quotes and jobs.
- [x] Q5 Jobs and versions — **Answer (decided by Claude after the Base Power article, on the user's instruction):** Jobs stay on their version. A rollout screen upgrades chosen jobs with a three-way merge. No major, minor or patch labels. **Revised 2026-12-18 by the user:** releases take a major, minor or patch label, and a Patch release rolls out to open jobs that merge cleanly; Minor and Major still go through the rollout screen. **Also decided 2026-12-18 by the user:** a Draft version is just a draft. Its edits save directly, with no change requests and no revision numbers on screen; under an approval rule, making it Active is one release request an approver approves, and the Draft is locked while it waits. Versions are named by label only. A job's method keeps per-change change requests, because it is live work with no release step.
- [x] Q6 Kit parts — **Answer:** Separate supply point from point of use. Only supply points count. Fix the 2 issue bugs in this project.
- [x] Schema approval — **Answer:** Approved. The approval covers `lineageId` on method, quote and job tables, and the `revision` counters. It also covers the snapshot, revision, draft and point-of-use tables.

## Changelog

- 2026-12-09: Created
- 2026-12-10: Updated to match the implementation.
  - A lineage id is an opaque `id('lin')`, not the row id. A backup restore then needs no id map.
  - Bulk writers keep their SQL and call `stampMethodRevision`.
  - A part that requires configuration keeps the old editor until the new editor has configuration rules.
  - The rollout is a dialog on the Active version. `upgradeJobMethods` queues up to 100 jobs in one request.
  - The feature guide is `apps/erp/app/modules/items/docs/method-commits.md`.
- 2026-12-10: Deviations recorded in the implementation plans, kept here when the plans were deleted.
  - Three commit operations, one per page gate: `commitItemMethod`, `commitQuoteMethod`, `commitJobMethod`. They share `runMethodCommit`.
  - The stamp helper is in `@carbon/database/method-revision`, so `packages/ee` can call it.
  - The `method-writes-through-commit` check allows an in-file stamping wrapper, and rows marked `// deleted with its method`.
  - These writers are not stamped yet: the Onshape line push, release deletes (`settings.service.ts`), Paperless `createPartFromComponent` and `insertQuoteLines`, and the MES inspection steps route. Each writes through the Supabase client with no transaction.
  - A change notice draft is stamped `Copy`, not `Change Notice`, because it writes through `getMethod`.
  - The backfill and upgrade Inngest functions are in the ERP (`apps/erp/app/utils/`), because they call `items.service`.
  - The version diff takes 2 make method ids (`diffMethodVersions`), not 2 snapshot ids.
  - History pages by `before` (a revision), returned as `nextBefore`.
  - `CarbonError` has an optional `details` field, so a 409 names the later commits.
  - The upgrade has one choice, `keepJobOnConflict`. The rollout reads "Needs review" live; nothing stores it.
  - The pure planner and diff engine are in `items.utils.ts`, so the editor runs the server's planner in the browser.
  - Rows open inline into their fields. A new row with a required field is added through a dialog.
  - Where used groups by item and tool, one cell per operation. A kit part's point-of-use cell does not drag.
  - The method type is editable in the editor. A part line description is a quote and job column only.
- 2026-12-10: Two regressions found by the full e2e run, fixed.
  - A part added from the picker to a job or quote line now takes its item's name as its description (`partFieldsOf`).
  - A new job material takes its item's storage unit at the job's location, on the server (`withDefaultStorageUnits`).

