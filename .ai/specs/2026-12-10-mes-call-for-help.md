# MES: Call for help

> Status: draft
> Author: Claude, with Dane
> Date: 2026-12-10

## TLDR

A line-side operator can call for help from any MES screen in 2 taps: the Help button, then a reason tile. The server fills in the location, the work center, the operation and the job. The operator types nothing. Each company configures its reasons. A reason either makes a help call or opens a flow that already exists: Need material, Maintenance or Quality issue. A help call is Open, then Acknowledged, then Resolved, and it records who and when at each step. The reason's notify group gets a notification. A "Help calls" board in the MES shows every active call with its wait time, live. A help call never stops a timer or marks a work center down. Research: `.ai/research/mes-andon-help-calls.md`.

## Overview diagram

```mermaid
sequenceDiagram
    participant O as Operator
    participant M as MES route
    participant DB as helpCall
    participant J as notify job
    participant R as Responder
    participant B as Help calls board
    O->>M: Help, then a reason tile
    M->>DB: insert or return the active call
    M->>J: send event, id helpCall created
    J->>R: bell and push to the notify group
    DB-->>B: broadcast, board shows the call
    R->>M: Acknowledge
    M->>DB: Open to Acknowledged, guarded
    DB-->>O: broadcast, screen shows who comes
    R->>M: Resolve
    M->>DB: Acknowledged to Resolved, guarded
```

## Problem Statement

An operator who needs help has no fast way to ask for it. Today the MES offers 3 paths, and all of them sit in the operation's Actions sheet:

| Operator's problem | Path today | Cost |
| --- | --- | --- |
| "I don't have a tool" | Need material, which lists the operation's tools (`getJobRequestItems`) | Good, but only from an open operation |
| "I don't know what to do" | None. The operation chat sends a note that nobody owns. | Typing on a touch screen, no alert |
| "I need a supervisor" | None | No alert |
| Machine problem | Maintenance (`MaintenanceDispatch.tsx`): 5 fields | Slow |
| Quality problem | Quality issue (`QualityIssueModal.tsx`) | A full form |

Four more gaps:

1. An operator with no operation open (between jobs) cannot ask for anything.
2. The operator never sees that someone is coming.
3. The display boards show "Down for maintenance" only. A supervisor cannot see who waits.
4. Nobody measures the time to acknowledge or the time to resolve.

## Proposed Solution

1. Add a Help button to the MES shell. It shows on every screen of a console (console mode) and nowhere else.
2. The button opens a sheet of large reason tiles. The sheet shows only the reasons that the current screen can serve.
3. One tap on a Call reason creates the help call. One tap on a forwarding reason opens its existing flow.
4. After the tap, the sheet shows "Help called" and the wait time. When a responder acknowledges, the sheet shows "{name} is coming". The operator can cancel the call.
5. The notify job sends a bell and a push notification to the reason's notify group.
6. A "Help calls" board in the MES lists the active calls of the location. A console never shows the board, and it cannot acknowledge or resolve a call. A responder acknowledges and resolves from the board.
7. An ERP settings list, "Help Call Reasons", lets a company configure its reasons.

### What each reason action does

| `action` | Tap result | Shown when |
| --- | --- | --- |
| `Call` | Creates a help call | Always |
| `Material` | Opens Need material on the operation's list (tools included) | An operation is on screen |
| `Maintenance` | Opens the maintenance dispatch form | A work center is on screen |
| `Quality` | Opens the quality issue form | An operation is on screen |

The sheet hides a forwarding reason that the screen cannot serve. The server still checks each flow's own inputs, so the sheet only gives a hint. A forwarding reason makes no help call row. Its own record (material request, maintenance dispatch, quality issue) holds its history.

### Lifecycle

| From | To | Who | Records |
| --- | --- | --- | --- |
| (new) | Open | Any employee | `createdBy`, `createdAt` |
| Open | Acknowledged | A responder | `acknowledgedBy`, `acknowledgedAt` |
| Open | Resolved | A responder | `acknowledgedBy/At` and `resolvedBy/At`, all from the same instant |
| Acknowledged | Resolved | A responder | `resolvedBy`, `resolvedAt` |
| Open, Acknowledged | Cancelled | The caller only | `updatedBy`, `updatedAt` |

A responder is a user who holds `production.helpCalls` Edit, or a member of a group in the reason's `notifyGroupIds`. Group membership is nested; `groups_for_user` resolves it. "Active" means Open or Acknowledged. Resolved and Cancelled are final.

When Resolve moves a call straight from Open, it also sets the acknowledgement. Time to acknowledge then equals time to resolve, which is the truth: the responder arrived and fixed it at once.

### Design Decisions

| Decision | Choice | Rationale |
| --- | --- | --- |
| Reasons | A `helpCallReason` table that each company configures | User answer. Every plant names its own problems. The research found that every product uses a configured list. |
| Tools | A reason may forward to Need material, Maintenance or Quality issue | User answer. Need material already lists the operation's tools. A second request type for tools would split the line feed board. |
| Who sees what | The Help button shows on a console only. The board and its link show outside console mode only; its loader redirects a console. A console cannot acknowledge or resolve. | User answer. The operator's station calls; the supervisor's screen answers. |
| Where a call starts | Any screen of a console. `locationId` is required. `workCenterId` and `jobOperationId` are optional. | User answer. An operator between jobs must be able to call. |
| Responders | The MES board and the notification. Responder = `production.helpCalls` Edit or a notify group member. | User answer. The people the system notifies can also answer. |
| Escalation | Not in v1. The board shows the wait time. | User answer. A later spec adds tiers. |
| Live updates | Attach `helpCall` to `broadcast_table_changes` in `attachments.ts` | User answer. It reuses the platform's generic trigger, adds no trigger function, and keeps catch-up through `table_changes_since`. |
| Line stop | Never. A help call does not end a production event or set OEE. | User answer. The research agrees. A machine stop forwards to Maintenance, which already ends production events. |
| Duplicates | One active call per caller, reason and work center. A second tap returns the active call. | User answer. Gloved double taps and network retries must not notify twice. |
| Name | `helpCall`, "Call for help", "Help calls" | User answer. Operators read plain words without training. |
| Public API | `defineServiceFn` operations in `production.server.ts`, with `@mcp` tags | User answer. A physical button, a TV board or a workflow can use the same gate. |
| Permissions | New page keys `production.helpCalls` and `production.helpCallReasons`. Create and cancel need only `"employee"`. A role with a Production module grant holds both pages; no backfill. | User answer. A plant can grant help calls alone. A page grant falls back to its module grant. |
| Building blocks | `packages/database/src/help-call.ts`, called by the MES routes and the ERP operations | Copies `material-request.ts`. The MES cannot import ERP module code. |
| Create write | One Kysely `INSERT … ON CONFLICT DO NOTHING` on the partial unique index, then a read of the active row if the insert returned none | One statement settles a race. Two concurrent taps make one row. No transaction is needed. |
| Status writes | One guarded `UPDATE`: `status IN machine.from(to)`, plus the responder rule in the same `WHERE` | No read-then-write. Two responders cannot both acknowledge. The `lifecycle` rule requires the machine predicate. |
| Responder rule in SQL | `EXISTS (SELECT 1 FROM "helpCallReason" r WHERE … AND r."notifyGroupIds" && groups_for_user($userId))` | The permission check and the write are one statement. A group change between check and write cannot slip through. |
| Notification | `trigger("notify", …, { id: "help-call-created:" + id })` after the insert | Inngest drops a second event with the same id for 24 hours. A create retry returns the same call and sends the same id. |
| Failed send | If the send throws, the create returns an error. The call stays. | The operator taps again, gets the same call, and the send runs again with the same id. No outbox table is needed. |
| Reason deletion | `ON DELETE RESTRICT` from `helpCall`. The list offers Active on and off. | A call must keep its reason for metrics. |
| Notify group empty | The call is made and shows on the board. The ERP reason form warns. | A board without a notification still helps. A refusal would leave the operator with nothing. |
| Seed reasons | 5 reasons per company, one multi-row insert in `bootstrap.ts`, and a backfill for existing companies | Copies `scrapReasons`. One statement, not one per row. |
| Metrics | Timestamps only in v1. No report. | The columns make a later report a query. |
| Multi-tenancy (heuristic 1) | Both tables: `companyId`, composite PK, `id('hcr')` and `id('hc')` | `conventions-database` |
| Service shape (heuristic 2) | Building blocks take the client or `db` first and return `{ data, error }` | `database-patterns` |
| RLS (heuristic 3) | Rules in `authz/manifest.ts`. `helpCall`: SELECT for employees, no write policy. `helpCallReason`: SELECT for employees, writes on `production.helpCallReasons`. | Writes to `helpCall` go only through the operations, as with `materialRequest` updates. |
| Form pattern (heuristic 5) | The ERP reason form: `ValidatedForm` and a validator in `production.models.ts`. The MES tiles post with `useAction`, no form. | A tap needs no form. |
| Module layout (heuristic 6) | Operations in `production.server.ts`, validators in `production.models.ts`, UI in `production/ui/HelpCallReasons/`. No barrel. | `module-files` (the template's "barrel" line is out of date) |
| Backward compatibility (heuristic 7) | Additive only: 2 tables, 2 enums, 2 page keys, 1 notification event, 9 operations | No existing contract changes. |

## Data Model Changes

```mermaid
erDiagram
    helpCallReason ||--o{ helpCall : "reasonId"
    location ||--o{ helpCall : "locationId"
    workCenter ||--o{ helpCall : "workCenterId"
    jobOperation ||--o{ helpCall : "jobOperationId"
```

```sql
CREATE TYPE "helpCallReasonAction" AS ENUM ('Call', 'Material', 'Maintenance', 'Quality');
CREATE TYPE "helpCallStatus" AS ENUM ('Open', 'Acknowledged', 'Resolved', 'Cancelled');

CREATE TABLE "helpCallReason" (
  "id" TEXT NOT NULL DEFAULT id('hcr'),
  "companyId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "action" "helpCallReasonAction" NOT NULL DEFAULT 'Call',
  "icon" TEXT,            -- a key of the MES icon map; null shows the default icon
  "color" TEXT,           -- a theme token name, never a hex value
  "notifyGroupIds" TEXT[] NOT NULL DEFAULT '{}',
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE SET NULL,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "helpCallReason_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "helpCallReason_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
ALTER TABLE "helpCallReason"
  ADD CONSTRAINT "helpCallReason_name_unique" UNIQUE ("companyId", "name");
CREATE INDEX "helpCallReason_createdBy_idx" ON "helpCallReason" ("createdBy");
CREATE INDEX "helpCallReason_updatedBy_idx" ON "helpCallReason" ("updatedBy");

CREATE TABLE "helpCall" (
  "id" TEXT NOT NULL DEFAULT id('hc'),
  "companyId" TEXT NOT NULL,
  "reasonId" TEXT NOT NULL,
  "locationId" TEXT NOT NULL,
  "workCenterId" TEXT,
  "jobOperationId" TEXT,
  "note" TEXT,
  "status" "helpCallStatus" NOT NULL DEFAULT 'Open',
  "acknowledgedBy" TEXT REFERENCES "user"("id") ON DELETE SET NULL,
  "acknowledgedAt" TIMESTAMP WITH TIME ZONE,
  "resolvedBy" TEXT REFERENCES "user"("id") ON DELETE SET NULL,
  "resolvedAt" TIMESTAMP WITH TIME ZONE,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE SET NULL,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "helpCall_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "helpCall_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "helpCall_reasonId_fkey" FOREIGN KEY ("reasonId", "companyId")
    REFERENCES "helpCallReason"("id", "companyId") ON DELETE RESTRICT,
  CONSTRAINT "helpCall_locationId_fkey" FOREIGN KEY ("locationId", "companyId")
    REFERENCES "location"("id", "companyId") ON DELETE CASCADE,
  CONSTRAINT "helpCall_workCenterId_fkey" FOREIGN KEY ("workCenterId", "companyId")
    REFERENCES "workCenter"("id", "companyId") ON DELETE SET NULL ("workCenterId"),
  CONSTRAINT "helpCall_jobOperationId_fkey" FOREIGN KEY ("jobOperationId")
    REFERENCES "jobOperation"("id") ON DELETE SET NULL,
  -- Open: not acknowledged. Acknowledged, Resolved: acknowledged. Cancelled: either.
  -- Resolved: resolved. Nothing else.
  CONSTRAINT "helpCall_stamps_check" CHECK (
    CASE "status"
      WHEN 'Open' THEN "acknowledgedAt" IS NULL
      WHEN 'Cancelled' THEN true
      ELSE "acknowledgedAt" IS NOT NULL
    END
    AND ("status" = 'Resolved') = ("resolvedAt" IS NOT NULL)
  )
);

-- One active call per caller, reason, location and work center. A null work center counts as one value.
CREATE UNIQUE INDEX "helpCall_active_unique"
  ON "helpCall" ("companyId", "createdBy", "reasonId", "locationId", "workCenterId") NULLS NOT DISTINCT
  WHERE "status" IN ('Open', 'Acknowledged');
-- The board: the active calls of one location.
CREATE INDEX "helpCall_active_location_idx"
  ON "helpCall" ("companyId", "locationId", "createdAt")
  WHERE "status" IN ('Open', 'Acknowledged');
CREATE INDEX "helpCall_reasonId_idx" ON "helpCall" ("reasonId", "companyId");
CREATE INDEX "helpCall_workCenterId_idx" ON "helpCall" ("workCenterId");
CREATE INDEX "helpCall_jobOperationId_idx" ON "helpCall" ("jobOperationId");
CREATE INDEX "helpCall_createdBy_idx" ON "helpCall" ("createdBy");
CREATE INDEX "helpCall_acknowledgedBy_idx" ON "helpCall" ("acknowledgedBy");
CREATE INDEX "helpCall_resolvedBy_idx" ON "helpCall" ("resolvedBy");
CREATE INDEX "helpCall_updatedBy_idx" ON "helpCall" ("updatedBy");
```

Notes:

- `helpCall_companyId_idx` is not needed. Every composite foreign key and both partial indexes start with or include `companyId`, and the board reads through `helpCall_active_location_idx`.
- The `notify` path never reads `helpCall` by `createdAt` across a company. A report index waits for the report.
- `id('hc')` and `id('hcr')`: confirm the prefixes are free in the plan.

Other schema and config changes:

1. Add the lifecycle machine `packages/database/src/lifecycle/helpCall.ts` with the moves in the Lifecycle table.
2. Add `helpCall: { statement: ["broadcast_table_changes"] }` to `packages/database/src/event-system/attachments.ts`.
3. Add both RLS rules to `packages/database/src/authz/manifest.ts`. Generate the authz migration.
4. Add the pages `production.helpCalls` (tables `helpCall`) and `production.helpCallReasons` (tables `helpCallReason`, path `/x/production/help-call-reasons`) to `packages/database/src/access/pages/production.ts`.
5. Add `helpCallReasons to `seed-data.ts` and one multi-row insert to `bootstrap.ts`. Add the same 5 rows to existing companies in the migration, `createdBy 'system'`.
6. Add `helpCall` and `helpCallReason` to `packages/database/src/datasets/wipe.ts`.
7. Add `helpCallReason.notifyGroupIds` to `ID_REF_COLUMNS` in `packages/jobs/src/backups/id-refs.ts`.

Seed reasons:

| `sortOrder` | `name` | `action` |
| --- | --- | --- |
| 1 | Need a tool | `Material` |
| 2 | Don't know what to do | `Call` |
| 3 | Need a supervisor | `Call` |
| 4 | Machine problem | `Maintenance` |
| 5 | Quality problem | `Quality` |

## API / Service Changes

### Building blocks: `packages/database/src/help-call.ts`

| Function | Does |
| --- | --- |
| `createHelpCall(db, args)` | Checks the reason (active, `Call`, this company). Derives `workCenterId` and `locationId` from the operation when one is given. Runs the insert on conflict. If the insert returned no row, reads the active row. Returns `{ data: { id, created }, error }`. |
| `moveHelpCall(db, args)` | One guarded `UPDATE` for Acknowledge, Resolve and Cancel. Puts the machine predicate and the actor rule in the `WHERE`. Returns the id, or `explainRefusal`. |
| `explainRefusal(db, args, to)` | Reads the row once. Returns "Help call not found", "{name} already acknowledged it", or `helpCallStatus.refusal(current, to)`. |
| `getActiveHelpCalls(client, args)` | The board read: active calls of one location, oldest first, with the reason, the caller's name, the work center and the job's readable id in one embed. |
| `getMyActiveHelpCalls(client, args)` | The caller's active calls, with the acknowledger's name. At most a few rows. |

The actor rule in `moveHelpCall`:

| Move | `WHERE` addition |
| --- | --- |
| Acknowledge, Resolve | `($canEdit OR EXISTS (SELECT 1 FROM "helpCallReason" r WHERE r."id" = "reasonId" AND r."companyId" = $companyId AND r."notifyGroupIds" && groups_for_user($userId)))` |
| Cancel | `"createdBy" = $userId` |

`$canEdit` comes from the caller's permissions (`production.helpCalls` Edit). The caller computes it before the write; it does not read the row.

### Operations: `apps/erp/app/modules/production/production.server.ts`

| Operation | `permission` | `@mcp` |
| --- | --- | --- |
| `getHelpCalls` (filters: `status`, `locationId`, `workCenterId`; paged) | `{ "production.helpCalls": "View" }` | read |
| `createHelpCall` (`reasonId`, `locationId`, `workCenterId?`, `jobOperationId?`, `note?`) | `"employee"` | write |
| `acknowledgeHelpCall` (`helpCallId`) | `"employee"`; the row rule decides | write |
| `resolveHelpCall` (`helpCallId`) | `"employee"`; the row rule decides | write |
| `cancelHelpCall` (`helpCallId`) | `"employee"`; the row rule decides | write |
| `getHelpCallReasons` | `"employee"` | read |
| `getHelpCallReason` | `{ "production.helpCallReasons": "View" }` | read |
| `createHelpCallReason` | `{ "production.helpCallReasons": "Edit" }` | write |
| `updateHelpCallReason` | `{ "production.helpCallReasons": "Edit" }` | write |
| `deleteHelpCallReason` | `{ "production.helpCallReasons": "Delete" }` | destructive |

`createHelpCall` returns `{ id, created }` with status 200 in both cases. `created: false` means the active call already existed. After the insert or the read, the operation sends the notify event with the fixed id.

### Notification

1. Add `NotificationEvent.HelpCallCreated = "help-call-created"` to `packages/notifications`.
2. Add its content to `packages/jobs/src/inngest/functions/notifications/content.ts`: "{caller} needs help: {reason} at {work center or location}".
3. `notificationTarget` returns an external target, `${MES_URL}/x/help-calls`. The topbar row and `api+/link.ts` follow it.
4. The recipient is `{ type: "group", groupIds: reason.notifyGroupIds }`. Skip the send when the list is empty.

### MES routes: `apps/mes/app/routes/`

| Route | Kind | Calls |
| --- | --- | --- |
| `api+/help-call.reasons.ts` | loader, `cachedClientLoader` | `getHelpCallReasons` (active only) |
| `api+/help-call.mine.ts` | loader | `getMyActiveHelpCalls` |
| `x+/help-call.new.tsx` | action | `createHelpCall`, then the notify send |
| `x+/help-call.$helpCallId.acknowledge.tsx` | action | `moveHelpCall` to Acknowledged |
| `x+/help-call.$helpCallId.resolve.tsx` | action | `moveHelpCall` to Resolved |
| `x+/help-call.$helpCallId.cancel.tsx` | action | `moveHelpCall` to Cancelled |
| `x+/help-calls.tsx` | page | `getActiveHelpCalls`; `handle.realtime: ["helpCall"]` |

## Closest Sibling

The help call copies the material request. The reason list copies scrap reasons.

| Part | Copies |
| --- | --- |
| Building blocks | `packages/database/src/material-request.ts` (`createMaterialRequest`, `dismissMaterialRequest`, `cancelMaterialRequest`, `explainRefusal`) |
| Machine | `packages/database/src/lifecycle/materialRequest.ts` |
| ERP operations | `createMaterialRequest`, `dismissMaterialRequest` in `apps/erp/app/modules/inventory/inventory.server.ts` |
| MES write routes | `x+/material-request.new.tsx`, `x+/line-feed.$materialRequestId.resolve.tsx`, `x+/material-request.$materialRequestId.cancel.tsx` |
| MES board | `x+/material-requests.tsx` (tabs, `handle.realtime`) |
| Reason list | `apps/erp/app/routes/x+/production+/scrap-reasons*.tsx` and the `production.scrapReasons` page |
| Seed | `scrapReasons` in `packages/database/src/datasets/bootstrap.ts` |

Deviations, each in Design Decisions:

1. The create is idempotent through a partial unique index. `materialRequest` has none.
2. The create runs on Kysely, because supabase-js cannot target a partial index in `ON CONFLICT`.
3. The responder rule sits in the `UPDATE`. Material requests check a permission in the route.
4. The reason has `action`, `notifyGroupIds`, `icon`, `color`, `sortOrder` and `active`. A scrap reason has a name only.
5. The building blocks return `created`, so the operator's screen can say "Already called".

## UI Changes

### MES: the Help button and sheet

- A floating `HelpCallButton` sits in the MES shell (`x+/_layout.tsx`), on every screen, above the tab bar. Its badge shows the number of the caller's active calls.
- The sheet is a plain `Modal`; on a phone it renders a bottom sheet. Body component inside `ModalContent`.
- The tiles: a 2-column grid of large buttons, at least 96 px high, icon over name, in `sortOrder`. `useLoaderQuery` reads `api+/help-call.reasons`.
- The sheet reads the operation route's loader data (`useRouteLoaderData`) for the operation and work center. It hides a forwarding reason that this context cannot serve.
- A `Call` tile posts with `useAction` to `x+/help-call.new`. The tile shows a spinner and disables while the post runs.
- After a call, the sheet shows the caller's active calls from `api+/help-call.mine`: reason, "Waiting 2:14" or "{name} is coming", and a Cancel button.
- A `Material` tile opens `NeedMaterialModal`. A `Maintenance` tile opens `MaintenanceDispatch`. A `Quality` tile opens `QualityIssueModal`. Each stays the same component as today.
- The wait timer reads one shared clock hook, not one interval per row. It compares instants only (the date-handling narrow exception).

### MES: the Help calls board

- Archetype: the Material requests board (`x+/material-requests.tsx`), a list page.
- It lists the active calls of the user's location, oldest first. Each card shows the reason with its colour, the caller, the work center, the job, the wait time and the acknowledger.
- Buttons come from `helpCallStatus.next(status)`: Acknowledge, Resolve. The server decides; a refused move shows the refusal text.
- A tab shows today's Resolved and Cancelled calls.
- The board joins the MES navigation beside Material requests.

### ERP: Help Call Reasons

- Archetype: the Scrap Reasons settings list and its drawer form, under Production.
- Fields: Name, Action, Icon, Colour, Notify groups (the existing group picker), Active. Sort order is a number field.
- If Action is `Call` and Notify groups is empty, the form shows a warning: "Nobody gets a notification for this reason. Calls show on the board only."

## Acceptance Criteria

- [ ] An operator with no operation open taps Help, then "Need a supervisor". One `helpCall` row exists with `locationId` set and `jobOperationId` null.
- [ ] An operator on an operation taps "Don't know what to do". The row has the operation, its work center and the location.
- [ ] Two taps on the same reason within 1 second make one row. Both responses have the same id; the second has `created: false`.
- [ ] Two concurrent `createHelpCall` requests for the same caller, reason and work center make one row and one notify event id.
- [ ] A user in the reason's notify group gets one bell notification and one push per call.
- [ ] The Help calls board shows a new call within 2 seconds, without a reload.
- [ ] Two responders press Acknowledge on the same call at the same time. One succeeds. The other sees "{name} already acknowledged it".
- [ ] A user without `production.helpCalls` Edit and outside the notify group gets a refusal on Acknowledge. The row does not change.
- [ ] Resolve on an Open call sets `acknowledgedAt` and `resolvedAt` to the same instant.
- [ ] Only the caller can cancel. The server refuses another user's cancel with "Help call not found".
- [ ] `createHelpCall` refuses a `Material` reason, an inactive reason and another company's reason.
- [ ] A help call does not end any production event and does not change the work center's status.
- [ ] The "Need a tool" tile on an operation opens Need material on the operation's tool list. With no operation on screen, the tile does not show.
- [ ] A new company gets the 5 seed reasons. An existing company gets them from the migration.
- [ ] `deleteHelpCallReason` refuses a reason that has calls. Active off hides the reason from the sheet.
- [ ] The MCP tools `production_createHelpCall` and `production_acknowledgeHelpCall` work from `pnpm run generate:mcp`.

## Risks

| Risk | Severity | Mitigation |
| --- | --- | --- |
| The notify send fails after the insert. Nobody gets a notification. | Med | The create returns an error, the operator taps again, and the same event id sends again. The board shows the call in any case. |
| `groups_for_user` is recursive and runs inside the `UPDATE` | Low | It runs once per statement, for one user. Membership graphs are small. |
| `NULLS NOT DISTINCT` needs Postgres 15 | Low | Supabase runs 15 or later. The plan confirms the version. |
| A notification link opens only ERP pages today | Med | `notificationTarget` gains an external target. `api+/link.ts` follows it with `redirectExternal`. |
| Operators ignore the button because nobody answers | Med | The board shows wait times. The ERP form warns about reasons with no notify group. Escalation follows in a later spec. |
| Shared kiosk: the wrong person is the caller | Low | The call uses the effective user (`userId` from `authorize`), which is the pinned-in operator in console mode. |

## Open Questions

> All resolved with the user on 2026-12-10, before this spec was written.

- [x] Reasons: fixed list or configured? — **Answer:** Each company configures them in a `helpCallReason` table, with seeded defaults.
- [x] "I don't have a tool": reuse Need material or a plain call? — **Answer:** A reason can forward to Need material, Maintenance or Quality issue. "Need a tool" forwards to Need material.
- [x] Where can an operator call, and what must a call name? — **Answer:** Any MES screen. A location is required; work center and operation are optional.
- [x] Who answers, and where? — **Answer:** The MES board and the notification. A responder holds `production.helpCalls` Edit or is in the reason's notify group. The caller can cancel.
- [x] Escalation in v1? — **Answer:** No. The board shows the wait time.
- [x] How do screens get live updates? — **Answer:** Attach `helpCall` to the shared `broadcast_table_changes` trigger.
- [x] Does a call stop work or set OEE? — **Answer:** Never.
- [x] What does a second tap do? — **Answer:** It returns the active call for the same caller, reason and work center.
- [x] The name? — **Answer:** `helpCall`, "Call for help", "Help calls".
- [x] Public operations? — **Answer:** Yes, `defineServiceFn` operations with `@mcp` tags.
- [x] Permissions? — **Answer:** New page keys `production.helpCalls` and `production.helpCallReasons`. Create and cancel need only an employee.

## Changelog

- 2026-12-10: Created. Research in `.ai/research/mes-andon-help-calls.md`.
- 2026-12-10: Corrected from planning: grants, sort order, reason operations, MES link, button place.
