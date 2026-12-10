# MES Call for help — implementation plan

**Spec:** .ai/specs/2026-12-10-mes-call-for-help.md
**Research:** .ai/research/mes-andon-help-calls.md
**Closest sibling:** material request (help call), scrap reason (help call reason)
**Branch:** dane/peaceful-pascal-f2mvf3

## Progress

- [x] Task 1: Correct the spec from planning findings
- [x] Task 2: Write the migration for both tables and the seed backfill
- [x] Task 3: Add the `helpCall` lifecycle machine
- [x] Task 4: Add the authz rules, pages, realtime entry and backup id map
- [ ] Task 5: Apply the migrations and generate the types — not run: this container has no database
- [x] Task 6: Seed reasons for new companies and add both tables to the wipe
- [x] Task 7: Add help calls to the demo datasets
- [x] Task 8: Write the building blocks and their SQL tests
- [ ] Task 9: Write the integration tests — written and typechecked; not run: this container has no database
- [x] Task 10: Add the notification event, its content and its MES link
- [x] Task 11: Add the ERP operations and validators
- [x] Task 12: Build the ERP Help Call Reasons list
- [x] Task 13: Add the MES routes
- [x] Task 14: Build the MES Help button and sheet
- [x] Task 15: Build the MES Help calls board
- [x] Task 16: Extract and translate the new strings
- [x] Task 17: Update the guides and the product docs
- [ ] Task 18: Run the scoped checks — typechecks, unit tests, lint, `generate:mcp` and the gate pass; `db:check:*` and the integration tests are not run
- [ ] Task 19: Verify in the browser — not run: this container has no stack

## Deviations

| Deviation | Reason |
| --- | --- |
| `settings.service` seeds the reasons for a new company, beside the other seed lists. | The company setup path already seeds its lists there. |
| The migration has the history index `helpCall_history_idx`. | The board's Resolved and Cancelled tabs read one closed status at one location, newest first. |
| The history tabs show the 50 newest closed calls, not today's. | "Today" needs the location's time zone. A limit of 50 needs no zone and keeps the read on the index. |
| `notifyHelpCallCreated` lives in `@carbon/lib/help-call`. | The ERP operation and the MES route both send the event. One copy keeps the event id the same. |
| `@carbon/database/help-call-options` holds the icon and colour keys. | Both apps read the keys, and the module has no server import. |
| `production.server.ts` has 10 operations, not 9. | The Task 11 file list says 9, but its steps name 10. The steps are right. |
| Slack is the default destination of `HelpCallCreated`. | A responder away from a screen must see the call. |
| The ERP reason routes call `api.production.*`. | The `route-action-shape` check refuses a building block in a route. |
| The board and the help sheet share `formatWait` (`components/HelpCall/WaitTime.tsx`). | The `no-raw-rounding` check refuses `Math.floor`. One whole-number formatter serves both screens. |
| The icon map is `HelpCallReasonIcon` in `@carbon/react`, not `components/HelpCall/icons.ts`. | The ERP reasons list and form show the same tile. The `no-duplicated-app-file` check refuses a copy in each app. |
| The board loader asks for no page grant. | A notify group member responds without one. The move routes hold the responder rule. |
| The ERP typecheck runs as `CI=1 pnpm typecheck`, and turbo does not run. | This container has no `tsrs`, and turbo cannot start its processes here. |

## Dependencies

- Task 2 → Task 4 → Task 5. Every later task needs the types of Task 5.
- Task 3 has no dependency. Task 8 needs Tasks 3 and 5.
- Tasks 6, 7 and 10 need Task 5. They are independent of each other.
- Task 9 needs Task 8. Task 11 needs Tasks 8 and 10. Task 12 needs Task 11.
- Task 13 needs Tasks 8 and 10. Tasks 14 and 15 need Task 13. Tasks 14 and 15 are independent.
- Tasks 16 to 19 run last, in order.

## Environment note

Tasks 5, 7, 9, 18 and 19 need the local Supabase stack (`crbn up`). If `pnpm db:migrate` cannot reach a database, STOP and report. Never hand-edit `packages/database/src/types.ts`.

---

## Task 1: Correct the spec from planning findings

**Depends on:** none
**Files:**

- Modify: `.ai/specs/2026-12-10-mes-call-for-help.md`

**Steps:**

1. In Design Decisions, row "Permissions", add: "A role with a Production module grant holds both pages; no backfill."
2. In "Other schema and config changes", delete item 5 (the grant backfill). Renumber the list.
3. Add item: "Add `helpCallReason.notifyGroupIds` to `ID_REF_COLUMNS` in `packages/jobs/src/backups/id-refs.ts`."
4. In the Operations table, replace `upsertHelpCallReason` with 2 rows: `createHelpCallReason` and `updateHelpCallReason`, both `{ "production.helpCallReasons": "Edit" }`. Add `getHelpCallReason` (View, `@mcp`).
5. In "ERP: Help Call Reasons", replace "Sort by drag, through `updateSortOrder`." with "Sort order is a number field."
6. In "Notification", replace step 3 with: "`notificationTarget` returns an external target, `${MES_URL}/x/help-calls`. The topbar row and `api+/link.ts` follow it."
7. In "MES: the Help button and sheet", replace the first bullet with: "A floating Help button in the MES shell (`x+/_layout.tsx`), on every screen, above the tab bar."
8. Replace the bullet on screen context with: "The sheet reads the operation route's loader data (`useRouteLoaderData`) for the operation and work center."
9. Add a changelog line: "2026-12-10: Corrected from planning: grants, sort order, reason operations, MES link, button place."
10. Do the STE-80 review pass on the spec.

**Verify:**

```bash
grep -c "upsertHelpCallReason\|updateSortOrder" .ai/specs/2026-12-10-mes-call-for-help.md
# Expected: 0
```

**Out of scope:** Any change to a decision the user made.

## Task 2: Write the migration for both tables and the seed backfill

**Depends on:** none
**Files:**

- Create: `packages/database/supabase/migrations/<timestamp>_help-calls.sql` (from `pnpm db:migrate:new help-calls`)
- Copy from (precedent): `packages/database/supabase/migrations/20261112180112_serial-traveler-schema.sql` (section 3, `materialRequest`)

**Steps:**

1. Run `pnpm db:migrate:new help-calls`.
2. If the timestamp ends in `000000`, `git mv` the file to a random HHMMSS on the same day.
3. Write `SET lock_timeout = '5s';` first and `RESET lock_timeout;` last.
4. Create both enums in `DO $$ BEGIN … EXCEPTION WHEN duplicate_object THEN NULL; END $$;` blocks: `helpCallReasonAction` ('Call', 'Material', 'Maintenance', 'Quality') and `helpCallStatus` ('Open', 'Acknowledged', 'Resolved', 'Cancelled').
5. Create `helpCallReason` and `helpCall` with `CREATE TABLE IF NOT EXISTS`. Copy the columns, keys and CHECK from the spec's Data Model SQL exactly.
6. Add `helpCallReason_name_unique` inside a `DO` block that skips `duplicate_object` and `duplicate_table`.
7. Create every index of the spec with `CREATE [UNIQUE] INDEX IF NOT EXISTS`.
8. Add `CREATE INDEX IF NOT EXISTS "helpCallReason_companyId_idx" ON "helpCallReason" ("companyId");`.
9. Add `ALTER TABLE "public"."helpCallReason" ENABLE ROW LEVEL SECURITY;` and the same for `helpCall`.
10. Insert the 5 seed reasons for every existing company, in one statement:

```sql
INSERT INTO "helpCallReason" ("companyId", "name", "action", "sortOrder", "createdBy")
SELECT c."id", r."name", r."action"::"helpCallReasonAction", r."sortOrder", 'system'
FROM "company" c
CROSS JOIN (VALUES
  ('Need a tool', 'Material', 1),
  ('Don''t know what to do', 'Call', 2),
  ('Need a supervisor', 'Call', 3),
  ('Machine problem', 'Maintenance', 4),
  ('Quality problem', 'Quality', 5)
) AS r("name", "action", "sortOrder")
ON CONFLICT ("companyId", "name") DO NOTHING;
```

11. End with `NOTIFY pgrst, 'reload schema';`.
12. Put no policy in the file.

**Verify:**

```bash
git fetch origin main && pnpm --filter @carbon/checks migration-order
# Expected: exit 0
grep -c "CREATE POLICY" packages/database/supabase/migrations/*_help-calls.sql
# Expected: 0
```

If the user `system` does not exist in `"user"`, STOP and report. `bootstrap.ts` uses it for `scrapReason`, so it must exist.

**Out of scope:** Policies, triggers, the event-system attachment.

## Task 3: Add the `helpCall` lifecycle machine

**Depends on:** none
**Files:**

- Create: `packages/database/src/lifecycle/helpCall.ts`
- Modify: `packages/database/src/lifecycle/index.ts` — export `helpCallStatus`
- Copy from (precedent): `packages/database/src/lifecycle/materialRequest.ts`

**Steps:**

1. Define `helpCallStatus` with `defineMachine<HelpCallStatus>`: `table: "helpCall"`, `column: "status"`, `noun: "help call"`.
2. Set `states: ["Open", "Acknowledged", "Resolved", "Cancelled"]` and `initial: ["Open"]`.
3. Set the moves: `Open: ["Acknowledged", "Resolved", "Cancelled"]`, `Acknowledged: ["Resolved", "Cancelled"]`, `Resolved: []`, `Cancelled: []`.
4. Add the set `active: ["Open", "Acknowledged"]`, written as the machine's other sets are.
5. Export it from the lifecycle index beside `materialRequestStatus`.

**Verify:** Task 5 runs the lifecycle test after the types exist.

```bash
cd packages/database && pnpm exec vitest run src/lifecycle/lifecycle.test.ts
# Expected: all tests pass
```

**Out of scope:** A machine for `helpCallReason`. It has no status.

## Task 4: Add the authz rules, pages, realtime entry and backup id map

**Depends on:** Task 2
**Files:**

- Modify: `packages/database/src/authz/manifest.ts` — 2 rules
- Modify: `packages/database/src/access/pages/production.ts` — 2 pages
- Modify: `packages/database/src/event-system/attachments.ts` — `helpCall` entry
- Modify: `packages/jobs/src/backups/id-refs.ts` — `helpCallReason.notifyGroupIds`
- Copy from (precedent): `materialRequest` and `scrapReason` in `manifest.ts`; `production.scrapReasons` in `production.ts`

**Steps:**

1. Add `helpCall: company({ read: "employee", create: false, update: false, delete: false })`.
2. If `company()` does not take `false` for `create` or `delete`, use `policies({ select: inCompany("companyId", "employee") })`. If neither works, STOP and report.
3. Add `helpCallReason: company({ read: "employee" })`, as `scrapReason` has.
4. Add page `production.helpCalls`: label "Help Calls", `maxLevel: "Full"`, `tables: ["helpCall"]`, `paths: []`.
5. Add page `production.helpCallReasons`: label "Help Call Reasons", `maxLevel: "Full"`, `tables: ["helpCallReason"]`, `paths: ["/x/production/help-call-reasons"]`.
6. Add `helpCall: { statement: ["broadcast_table_changes"] }` in `attachments.ts`, in alphabetical order.
7. Add `helpCallReason.notifyGroupIds` to `ID_REF_COLUMNS`, in the shape of the entries beside it.
8. Run `pnpm --filter @carbon/database authz migration help-calls-authz` after Task 5's `db:migrate`.

**Verify:**

```bash
cd packages/database && pnpm exec vitest run src/authz src/access
# Expected: all tests pass, including migration.test.ts and registry.test.ts
```

**Out of scope:** Grants for roles. A Production module grant covers both pages.

## Task 5: Apply the migrations and generate the types

**Depends on:** Tasks 2, 3, 4
**Files:**

- Modify (generated): `packages/database/src/types.ts`, the swagger output, `util.module_pages.sql`

**Steps:**

1. Run `pnpm db:migrate`.
2. Run `pnpm --filter @carbon/database authz migration help-calls-authz`.
3. Run `pnpm db:migrate` again to apply the authz migration.
4. Run `pnpm run generate:types`.
5. Run `pnpm exec turbo run typecheck --filter=@carbon/database`.

**Verify:**

```bash
grep -c '"helpCall"\|"helpCallReason"\|helpCallStatus' packages/database/src/types.ts
# Expected: a count above 0
pnpm db:check:backups
# Expected: exit 0
```

**Out of scope:** A hand edit of any generated file.

## Task 6: Seed reasons for new companies and add both tables to the wipe

**Depends on:** Task 5
**Files:**

- Modify: `packages/database/src/seed-data.ts` — `helpCallReasons`
- Modify: `packages/database/src/datasets/bootstrap.ts` — one insert
- Modify: `packages/database/src/datasets/wipe.ts` — `helpCall`, `helpCallReason`
- Copy from (precedent): `scrapReasons` in both files

**Steps:**

1. Export `helpCallReasons` from `seed-data.ts`: the 5 rows of the spec's seed table, `as const`, each `{ name, action, sortOrder }`.
2. In `bootstrap.ts`, insert all 5 rows in one `INSERT … VALUES ($1…), ($4…)` statement. Do not loop one query per row.
3. Add `"helpCall"` before `"helpCallReason"` in the wipe list, so the child goes first.

**Verify:**

```bash
pnpm db:check:datasets
# Expected: exit 0
```

**Out of scope:** Converting the `scrapReasons` loop.

## Task 7: Add help calls to the demo datasets

**Depends on:** Task 5
**Files:**

- Modify: `packages/database/src/datasets/types.ts` — `HelpCallSpec`, `production.helpCalls`
- Modify: `packages/database/src/datasets/validate.ts` — validate each entry
- Modify: the dataset loader that reads `production.materialRequests`
- Modify: `packages/database/src/datasets/data/{precision,defense,motor,satellite,robotics}/production.ts` and `motor-line/index.ts`
- Modify: `packages/database/src/datasets/coverage.ts` — `helpCall: 2`
- Copy from (precedent): every use of `MaterialRequestSpec` and `materialRequests` (`grep -rn "MaterialRequestSpec\|materialRequests" packages/database/src/datasets`)

**Steps:**

1. Define `HelpCallSpec`: `reason` (a seed reason name), `job?`, `operationOrder?`, `note?`, `status`.
2. Copy each validation of `materialRequests` that applies: job, operation and status.
3. Refuse a reason whose seed `action` is not `Call`.
4. Copy the loader for `materialRequests`. Set `acknowledgedAt` and `resolvedAt` so the CHECK holds.
5. Add 3 entries to each of the 5 full datasets: one Open, one Acknowledged, one Resolved.
6. Write each note as a real operator would. Give `motor-line` an empty list.

**Verify:**

```bash
cd packages/database && pnpm exec vitest run src/datasets
# Expected: all tests pass
pnpm db:check:datasets
# Expected: exit 0
```

If the dataset loader has no `materialRequests` step to copy, STOP and report.

**Out of scope:** Changes to other dataset tables.

## Task 8: Write the building blocks and their SQL tests

**Depends on:** Tasks 3, 5
**Files:**

- Create: `packages/database/src/help-call.ts`
- Create: `packages/database/src/help-call.test.ts`
- Modify: `packages/database/package.json` — export `./help-call`, as `./material-request` is exported
- Copy from (precedent): `packages/database/src/material-request.ts`; the DummyDriver test `apps/erp/app/modules/shared/sort-order.test.ts`

**Steps:**

1. Write `createHelpCall(db: Kysely<KyselyDatabase>, args)`. `args`: `companyId`, `userId`, `reasonId`, `locationId`, `workCenterId?`, `jobOperationId?`, `note?`.
2. In it, read the reason by `id` and `companyId`. Refuse "Reason not found", "This reason is not active" or "This reason opens another form" (action is not `Call`).
3. If `jobOperationId` is set, read the operation's `workCenterId` and its work center's `locationId`, scoped by `companyId`. Refuse "Operation not found".
4. Take `workCenterId` from the operation when it has one. Else take the argument. Take `locationId` from the work center when it has one. Else take the argument.
5. Run the insert:

```ts
const inserted = await db
  .insertInto("helpCall")
  .values({ companyId, reasonId, locationId, workCenterId, jobOperationId, note, createdBy: userId })
  .onConflict((oc) =>
    oc
      .columns(["companyId", "createdBy", "reasonId", "workCenterId"])
      .where("status", "in", [...helpCallStatus.sets.active])
      .doNothing()
  )
  .returning("id")
  .executeTakeFirst();
```

6. If `inserted` is undefined, read the active row with the same 4 columns. Use `IS NOT DISTINCT FROM` for `workCenterId`.
7. Return `{ data: { id, created: inserted !== undefined }, error: null }`. Catch a Kysely throw and return `{ data: null, error: message }`.
8. Write `moveHelpCall(db, args)`. `args`: `companyId`, `userId`, `helpCallId`, `to` ("Acknowledged" | "Resolved" | "Cancelled"), `canEdit`, `at`.
9. Build one `updateTable("helpCall")` with `where("id")`, `where("companyId")` and `where("status", "in", helpCallStatus.from(to))`.
10. For Acknowledged, set `acknowledgedBy`, `acknowledgedAt`, `updatedBy`, `updatedAt`.
11. For Resolved, set `resolvedBy`, `resolvedAt`, `acknowledgedBy = COALESCE("acknowledgedBy", userId)` and `acknowledgedAt = COALESCE("acknowledgedAt", at)`.
12. For Cancelled, set `updatedBy`, `updatedAt`, and add `where("createdBy", "=", userId)`.
13. For Acknowledged and Resolved, if `canEdit` is false, add this predicate:

```ts
eb.exists(
  eb.selectFrom("helpCallReason as r")
    .select(sql.lit(1).as("one"))
    .whereRef("r.id", "=", "helpCall.reasonId")
    .where("r.companyId", "=", companyId)
    .where(sql<boolean>`${sql.ref("r.notifyGroupIds")} && groups_for_user(${userId})`)
)
```

14. Return the id from `.returning("id")`. If no row returns, call `explainHelpCallRefusal`.
15. Write `explainHelpCallRefusal(db, args, to)`. Read the row once, with the acknowledger's full name.
16. Return "Help call not found" for no row. For Cancelled, also return it when `createdBy` is another user.
17. Return "{name} already acknowledged it" for Acknowledged on an Acknowledged row.
18. Return `helpCallStatus.refusal(current, to)` for a final state. Else return "You are not a responder for this reason".
19. Write `getActiveHelpCalls(client, { companyId, locationId })` with supabase-js. Use one embed: `id, status, note, createdAt, acknowledgedAt, createdBy, acknowledgedBy, helpCallReason(name, icon, color), workCenter(name), jobOperation(job(jobId))`.
20. Filter it by `status in active`, order by `createdAt` then `id`, and cap it at 200 rows.
21. Write `getMyActiveHelpCalls(client, { companyId, userId })`: the caller's active rows, with the reason name and `acknowledgedBy`.
22. Write `getHelpCallReasonsForScreen(client, { companyId })`: active reasons, `id, name, action, icon, color`, by `sortOrder` then `name`.
23. Give each export a TSDoc summary line.
24. In `help-call.test.ts`, compile the create and the 3 moves with a `DummyDriver`.
25. Assert the `ON CONFLICT … WHERE "status" in` clause and its parameters.
26. Assert each move's `status in` list.
27. Assert the `groups_for_user` predicate only when `canEdit` is false.
28. Assert `createdBy` only on Cancelled.

**Verify:**

```bash
cd packages/database && pnpm exec vitest run src/help-call.test.ts
# Expected: all tests pass
pnpm exec turbo run typecheck --filter=@carbon/database
# Expected: no errors
```

If `groups_for_user` is not executable by the database role Kysely uses, STOP and report.

**Out of scope:** Escalation, metrics reads.

## Task 9: Write the integration tests

**Depends on:** Task 8
**Files:**

- Create: `tests/integration/mes/help-call.test.ts`
- Copy from (precedent): `tests/integration/mes/material-request.test.ts` (`createJob`, `seed`, `USER`)

**Steps:**

1. Test: two concurrent `createHelpCall` calls for one caller, reason and work center make one row. Both return its id. Exactly one has `created: true`.
2. Test: a call with no work center, then a second, make one row (`NULLS NOT DISTINCT`).
3. Test: a call for another reason makes a second row.
4. Test: after Resolve, the same tap makes a new row.
5. Test: a `Material` reason, an inactive reason and another company's reason each refuse, and no row exists.
6. Test: a call with `jobOperationId` takes the operation's work center and location.
7. Test: two concurrent Acknowledges with `canEdit: true` move the row once. One refusal reads "… already acknowledged it".
8. Test: a member of a notify group acknowledges with `canEdit: false`. A user outside every group is refused. The row does not change.
9. Test: Resolve from Open sets `acknowledgedAt` equal to `resolvedAt`.
10. Test: Cancel by another user returns "Help call not found". Cancel by the caller works.
11. Test: Resolve on a Cancelled call returns the machine refusal.

**Verify:**

```bash
cd tests && pnpm integration integration/mes/help-call.test.ts
# Expected: 11 passing tests
```

**Out of scope:** Browser tests.

## Task 10: Add the notification event, its content and its MES link

**Depends on:** Task 5
**Files:**

- Modify: `packages/notifications/src/index.ts` — event, topic, heading, from-label
- Modify: `packages/jobs/src/inngest/functions/notifications/content.ts` — content case
- Modify: `apps/erp/app/utils/notification-target.ts` — `external` target
- Modify: `apps/erp/app/routes/api+/link.ts` — follow an external target
- Modify: `apps/erp/app/components/Layout/Topbar/Notifications.tsx` — full page load for an external target
- Copy from (precedent): every `MaintenanceDispatchCreated` case in these files

**Steps:**

1. Add `HelpCallCreated = "help-call-created"` to `NotificationEvent`.
2. Map it to the topic of `JobOperationMessage`. Set its heading to "Help called". Set its from-label to "Called by".
3. Add the icon for it to `NOTIFICATION_ICONS`, using `LuHand` from `react-icons/lu`.
4. In `content.ts`, read `helpCall` with `helpCallReason(name)`, `workCenter(name)`, `location(name)` and the caller's name, scoped by `companyId`.
5. Return the description "{caller} needs help: {reason}". Return details for Work center, Location and Note.
6. Add `external: boolean` to `NotificationTarget`. Set it to false in `page()`.
7. Return `{ path: `${MES_URL}/x/help-calls`, download: false, external: true }` for `HelpCallCreated`. Import `MES_URL` from `~/utils/path`.
8. In `link.ts`, call `redirectExternal(target.path)` when `external` is true, after the company switch. Keep the cookies.
9. In `Notifications.tsx`, pass `reloadDocument` when `download` or `external` is true.
10. Add unit tests beside `notification-target.ts` if a test file exists. Else assert the target in a new `notification-target.test.ts`.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=@carbon/notifications --filter=@carbon/jobs
# Expected: no errors
cd apps/erp && pnpm exec vitest run app/utils/notification-target
# Expected: all tests pass
```

**Out of scope:** Notifications inside the MES app.

## Task 11: Add the ERP operations and validators

**Depends on:** Tasks 8, 10
**Files:**

- Modify: `apps/erp/app/modules/production/production.server.ts` — 9 operations
- Modify: `apps/erp/app/modules/production/production.service.ts` — reason reads and writes, `getHelpCalls`
- Modify: `apps/erp/app/modules/production/production.models.ts` — `helpCallReasonValidator`
- Copy from (precedent): `createMaterialRequest`, `dismissMaterialRequest` in `inventory.server.ts`; `getScrapReasons`, `getScrapReason`, `createScrapReason`, `updateScrapReason`, `deleteScrapReason` in `production.server.ts`

**Steps:**

1. Write `helpCallReasonValidator`: `id` optional, `name` 1–100, `action` `z.enum(helpCallReasonActions)`, `icon` optional, `color` optional, `notifyGroupIds` `zfd.repeatableOfType(z.string())`, `sortOrder` `zfd.numeric(z.number().int().min(0))`, `active` `zfd.checkbox()`.
2. Export `helpCallReasonActions` from `Constants.public.Enums.helpCallReasonAction`.
3. Copy the 5 scrap reason operations to `getHelpCallReasons`, `getHelpCallReason`, `createHelpCallReason`, `updateHelpCallReason` and `deleteHelpCallReason`, gated on `production.helpCallReasons`.
4. Make `deleteHelpCallReason` return "This reason has help calls. Turn Active off instead." on a foreign key violation (`23503`).
5. Write `getHelpCalls`: paged, `GenericQueryFilters`, `{ "production.helpCalls": "View" }`, `@mcp`.
6. Write `createHelpCall`: `"employee"`, `@mcp`. Call `refuseKeyWithout` first.
7. In `createHelpCall`, call `helpCalls.createHelpCall(ctx.asSystem.pg, …)` with `ctx.company.id` and `ctx.auditUserId`.
8. In `createHelpCall`, send the event: `await trigger("notify", { … }, { id: `help-call-created:${id}` })`. Skip it when the reason has no notify group.
9. If the send throws, return `ctx.error("internal", "The help call is saved, but nobody was told. Try again.")`.
10. Return `{ helpCallId, created }`.
11. Write `acknowledgeHelpCall`, `resolveHelpCall` and `cancelHelpCall`: `"employee"`, `@mcp`, `refuseKeyWithout` first.
12. Compute `canEdit` with `ctx.can({ "production.helpCalls": "Edit" })`. Call `moveHelpCall` with `ctx.asSystem.pg` and `at: datetime.timestamp()`.
13. Return a refusal with `ctx.error("rule", message)`.
14. Write the TSDoc of each operation: summary, `@remarks`, `@param` lines, `@mcp`.

**Verify:**

```bash
pnpm run generate:mcp
# Expected: exit 0; the output lists production_createHelpCall and production_acknowledgeHelpCall
```

If `ctx.can` does not exist with that shape, STOP and report.

**Out of scope:** Escalation, a help call report.

## Task 12: Build the ERP Help Call Reasons list

**Depends on:** Task 11
**Files:**

- Create: `apps/erp/app/modules/production/ui/HelpCallReasons/HelpCallReasonsTable.tsx`
- Create: `apps/erp/app/modules/production/ui/HelpCallReasons/HelpCallReasonForm.tsx`
- Create: `apps/erp/app/routes/x+/production+/help-call-reasons.tsx`, `help-call-reasons.new.tsx`, `help-call-reasons.$helpCallReasonId.tsx`, `help-call-reasons.delete.$helpCallReasonId.tsx`
- Modify: `apps/erp/app/utils/path.ts` — 4 paths beside the scrap reason paths
- Modify: `apps/erp/app/modules/production/ui/useProductionSubmodules.tsx` — the nav entry after Scrap Reasons
- Copy from (precedent): `apps/erp/app/modules/production/ui/ScrapReasons/*`, `apps/erp/app/routes/x+/production+/scrap-reasons*.tsx`

**Steps:**

1. Copy each scrap reason file to its help call reason file. Rename every identifier.
2. Add the columns Action, Notify groups (count) and Active to the table.
3. Add the fields Action, Icon, Colour, Notify groups, Sort order and Active.
4. Use a `Select` for Action, Icon (MES icon keys) and Colour (theme tokens). Use the `Users` group picker for Notify groups.
5. Show Notify groups only when Action is `Call`.
6. If Action is `Call` and Notify groups is empty, show the warning text from the spec.
7. Gate each route on `production.helpCallReasons`, as the scrap reason routes use `production.scrapReasons`.
8. Run `pnpm --filter @carbon/checks license-headers`.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
# Expected: no errors (main agent only)
```

**Out of scope:** Drag sorting. The help calls list in the ERP.

## Task 13: Add the MES routes

**Depends on:** Tasks 8, 10
**Files:**

- Create: `apps/mes/app/routes/api+/help-call.reasons.ts`, `apps/mes/app/routes/api+/help-call.mine.ts`
- Create: `apps/mes/app/routes/x+/help-call.new.tsx`, `help-call.$helpCallId.acknowledge.tsx`, `help-call.$helpCallId.resolve.tsx`, `help-call.$helpCallId.cancel.tsx`
- Create: `apps/mes/app/services/help-call.server.ts` — the notify send shared by the create route
- Modify: `apps/mes/app/utils/path.ts` — the 6 paths and `helpCalls`
- Modify: `apps/mes/app/services/models.ts` — `helpCallValidator`
- Copy from (precedent): `x+/material-request.new.tsx`, `x+/material-request.$materialRequestId.cancel.tsx`, `x+/line-feed.$materialRequestId.resolve.tsx`, `api+/material-request.mine.ts`

**Steps:**

1. Write `helpCallValidator`: `reasonId`, `jobOperationId` optional, `workCenterId` optional, `note` optional.
2. In `api+/help-call.reasons.ts`, read `getHelpCallReasonsForScreen`. Export `clientLoader = cachedClientLoader<typeof loader>()`.
3. In `api+/help-call.mine.ts`, read `getMyActiveHelpCalls` for the effective user.
4. In `help-call.new.tsx`, call `authorize(request, {})` and validate the form.
5. Take `locationId` from `context.get(userContext)?.locationId`. Refuse "No location" when it is missing.
6. Call `createHelpCall(getDatabaseClient(), …)`. Then call `notifyHelpCall` from `help-call.server.ts`.
7. Write `notifyHelpCall` with the same event, id and group rule as Task 11, step 8.
8. Return `{ success, message, helpCallId, created }`. Write "Help called" or "Already called".
9. In the 3 move routes, compute `canEdit` from `permissions` (`production.helpCalls` Edit), as the resolve route reads its permission.
10. Call `moveHelpCall` and return `{ success, message }`.
11. Add `"/x/help-call"` POST paths to no `skipPaths`: they change data.
12. Run `pnpm --filter @carbon/checks license-headers`.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=mes
# Expected: no errors
```

**Out of scope:** Changes to the material request, maintenance or quality routes.

## Task 14: Build the MES Help button and sheet

**Depends on:** Task 13
**Files:**

- Create: `apps/mes/app/components/HelpCall/HelpCallButton.tsx`
- Create: `apps/mes/app/components/HelpCall/HelpCallSheet.tsx`
- Create: `apps/mes/app/components/HelpCall/icons.ts` — the icon key map
- Create: `apps/mes/app/hooks/useNow.ts` — one shared 1-second clock
- Modify: `apps/mes/app/routes/x+/_layout.tsx` — render `HelpCallButton`
- Modify: `apps/mes/app/shortcuts.ts` — `helpCall` combo; list it in `ShortcutHelp.tsx`
- Copy from (precedent): `NeedMaterialModal.tsx` (modal shell and body), the Actions sheet buttons in `JobOperation.tsx` (tile style), `MesBottomBar.tsx` (fixed position over the tab bar)

**Steps:**

1. Render `HelpCallButton` in `_layout.tsx` after `<MesTabBar />`.
2. Place it `fixed`, bottom right, above `--mes-tab-bar-h` on phones, at least 56 px. Label it "Call for help" (`aria-label`).
3. Show a `Count` badge with the length of `api+/help-call.mine`.
4. Read the operation context with `useRouteLoaderData("routes/x+/operation.$operationId")`: `operation.id` and `workCenter`.
5. If the route id differs, read it from `apps/mes/app/routes.ts`. If no id gives the loader data, STOP and report.
6. Write `HelpCallSheet` as a thin `Modal` shell with a body component inside `ModalContent`.
7. Read the tiles with `useLoaderQuery("api+/help-call.reasons")`.
8. Hide a `Material` or `Quality` tile with no operation. Hide a `Maintenance` tile with no work center or with a blocked work center.
9. Render the tiles in a 2-column grid, each at least 96 px high, icon over name, `active:scale-[0.98]`.
10. Post a `Call` tile with `useAction` to `path.to.helpCallNew`. Disable every tile while the post runs.
11. Toast the action's `message` in `onSuccess` and `onError`.
12. Open `NeedMaterialModal`, `MaintenanceDispatch` or `QualityIssueModal` for a forwarding tile, with the operation id or work center.
13. Below the tiles, list the caller's active calls: reason, "Waiting m:ss" or "{name} is coming", and a Cancel button.
14. Read `useNow()` once in the list and pass the instant down. Compute the wait from `Date.parse` of the instants.
15. Write `useNow` with `useSyncExternalStore` over one module-level interval. Start it on the first subscriber. Stop it on the last.
16. Bind `helpCall` to open the sheet with `useShortcutKeys`.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=mes
# Expected: no errors
pnpm run lint
# Expected: no new errors
```

**Out of scope:** Changes to the Actions sheet of `JobOperation.tsx`. Voice notes.

## Task 15: Build the MES Help calls board

**Depends on:** Task 13
**Files:**

- Create: `apps/mes/app/routes/x+/help-calls.tsx`
- Modify: `apps/mes/app/components/AppSidebar.tsx` — `helpCalls` queue, its title and count
- Modify: `apps/mes/app/routes/x+/_layout.tsx` — `openHelpCallCount` in the loader's `Promise.all`
- Copy from (precedent): `apps/mes/app/routes/x+/material-requests.tsx`, `openMaterialRequestCount` in `_layout.tsx`

**Steps:**

1. Set `handle.realtime` to `["helpCall"]` and `meta` to `pageMeta("Help calls")`.
2. In the loader, read `getActiveHelpCalls` for the user's location.
3. Read today's Resolved and Cancelled calls only when the `?status=` tab asks for them.
4. Render one card per call: reason with its colour token, caller, work center, job, "Waiting m:ss", acknowledger.
5. Render the buttons from `helpCallStatus.next(status)`, without Cancelled.
6. Post each button with `useAction` to its move route. Toast the result.
7. Show `MesEmptyState` with "Nobody needs help right now" when the list is empty.
8. Add the queue `helpCalls` with `LuHand` after `materialRequests`, and its title "Help calls".
9. Count active calls in `_layout.tsx` with `{ count: "exact", head: true }` and the partial index's filter.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=mes
# Expected: no errors
```

**Out of scope:** The display boards under `display+`. A follow-up spec covers them.

## Task 16: Extract and translate the new strings

**Depends on:** Tasks 12, 14, 15
**Files:**

- Modify (generated): `packages/locale/locales/*/erp.po`, `packages/locale/locales/*/mes.po`

**Steps:**

1. Run `pnpm lingui:extract`.
2. Run the `translate` skill for the missing strings.

**Verify:**

```bash
git diff --stat packages/locale/locales | tail -1
# Expected: changes in erp.po and mes.po
```

**Out of scope:** Translations of strings outside this feature.

## Task 17: Update the guides and the product docs

**Depends on:** Tasks 11, 15
**Files:**

- Modify: `apps/mes/app/components/JobOperation/AGENTS.md` — help call rules and where to start reading
- Modify: `apps/erp/app/modules/production/AGENTS.md` — the 2 tables and the operations
- Create or modify: a page under `docs/content/` for help calls, with the `carbon-docs` skill

**Steps:**

1. Add to "Rules no test proves yet" only what Task 9 does not test.
2. Add `createHelpCall`, `moveHelpCall` and the board to "Where to start reading".
3. Add "Help call" and "Responder" to "Domain terms".
4. Write the product page: what the operator taps, who gets told, how to set up reasons.

**Verify:**

```bash
pnpm --filter @carbon/checks agents-md 2>/dev/null || echo "no agents-md check"
# Expected: exit 0 or the echo
```

**Out of scope:** Other guides.

## Task 18: Run the scoped checks

**Depends on:** Tasks 1 to 17
**Files:** none

**Steps:**

1. Run `pnpm run generate:mcp`.
2. Run `pnpm exec turbo run typecheck --filter=@carbon/database --filter=@carbon/notifications --filter=@carbon/jobs --filter=mes`.
3. Run `pnpm exec turbo run typecheck --filter=erp` once (main agent only).
4. Run `pnpm run lint` and `pnpm run format`.
5. Run `pnpm --filter @carbon/database test` and `cd apps/mes && pnpm exec vitest run`.
6. Run `cd tests && pnpm integration integration/mes/help-call.test.ts`.
7. Run `pnpm db:check:datasets` and `pnpm db:check:backups`.

**Verify:** Every command exits 0.

**Out of scope:** A whole-repo typecheck.

## Task 19: Verify in the browser

**Depends on:** Task 18
**Files:** none

**Steps:**

1. Run the `auth` skill, then the `test` skill on the MES.
2. Check the 2-tap call and the double tap.
3. Check that the board shows a new call without a reload.
4. Acknowledge from a second session. Check the "is coming" text on the first.
5. Check the ERP Help Call Reasons list: create, edit, Active off, and the empty-group warning.
6. Record the result for the PR's Evidence.

**Verify:** Every acceptance criterion that a screen shows passes in the browser.

**Out of scope:** The display boards.
