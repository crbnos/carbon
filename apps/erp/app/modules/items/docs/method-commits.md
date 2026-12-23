# Method Commits

How a method changes: an item's make method, a quote line's or a job's. Every planning change is one commit, checked against the revision it was based on; it writes the rows and one history entry together.

## The rules are the test titles

```bash
# The planner: changesets, moves that carry tools and parts, refusals, upgrades, rollout states, snapshots
cd apps/erp && pnpm exec vitest list app/modules/items/items.utils app/modules/items/ui/MethodEditor
# Commits, conflicts, idempotency, drafts, locks, field rules, Copy from another item
cd tests && pnpm exec vitest list integration/items/method-commit integration/items/method-api integration/items/method-editability integration/items/method-copy-commit
# Lineage through copies and versions; upgrades, rollout
cd tests && pnpm exec vitest list integration/production/method-lineage-copy integration/production/method-upgrade
# Change requests (item Drafts and job methods): partial approval, conflicts, the race; release requests; who may approve
cd tests && pnpm exec vitest list integration/items/method-change-requests
# Save Method from a job or quote (Drafts, corrections), CAD sync, sourcing: the commit's lock
cd tests && pnpm exec vitest list integration/items/method-write-locks integration/production/save-back-version integration/production/save-back-lineage integration/production/correction-copy
```

## Rules no test proves yet

- The method editor saves each user's unsaved changes to their private draft (`methodDraft`) about two seconds after the last edit.

## Where to start reading

- The one write path: `commitMethodChange` (`items.service.ts`). It is called by `commitItemMethod`, `commitQuoteMethod` and `commitJobMethod`, and by every operation that writes one method row.
- What a changeset writes, pure, run in the browser too: `planMethodChange` (`items.utils.ts`). Allowed fields: `EDITABLE_FIELDS`, `ROOT_EDITABLE_FIELDS`, `canWriteField`.
- A plan also reads `readPlanContext` (work centers' processes, new kit lines). Step fields: `stepFieldsAsStored`.
- Bulk writers (a copy, a sync, an import, a change notice draft) keep their SQL and call `stampMethodRevision` (`packages/database/src/method-revision.ts`) in the same transaction.
- The document a commit plans against: `readMethodDocuments` (`items.service.ts`).
- The columns a document reads: `DOCUMENT_COLUMNS`; a new method table column fails the typecheck until read or listed in `UnreadColumns`. Its `labels` name what its rows name, read in the same statements (`labelOf`).
- A dry run of a commit for the review: `previewMethodCommit`. It plans read-only. With `proposal`, it plans a change request: View is enough, and a rule must cover the method.
- Corrections: `correction` and `correctionTrigger` changes plan on an item routing (`planMethodChange`); a change with `level` edits a correction's own rows in the same commit (`planMethodLevels`). Rules: `items.correction-plan.test.ts`.
- Released versions: one `methodVersionSnapshot` each, read by `readMakeMethodSnapshot`, built by `buildMethodSnapshot` (`items.utils.ts`). A correction's own rows sit under its name (`correctionRows`).
- Save Method from a job or quote: `saveBackMethod` (`production.service.ts`) writes into no version a commit could not change (`makeMethodsNotEditable`, under the row locks); nor does Get Method (`requireMethodCopyTarget`). A sub-assembly goes to its item's newest such Draft, else to a new Draft copied from its `activeMakeMethods` version (`saveBackTargets`); one a locked notice holds is refused by name. Rows keep the lineage of those they replace (`saveBackLineage`). Corrections keep triggers and targets.
- Job upgrades: `mergeMethodUpgrade`, `methodRolloutState`, `getMethodRollout`, `upgradeJobMethod`, queued by `upgradeJobMethods` and run by `methodUpgradeFunction` (`utils/method-upgrade.server.ts`).
- The editor: `routes/x+/method+/$rootType.$rootId.tsx` renders `ui/MethodEditor/Workspace.tsx`, its state in `state/` (`store.ts`, `model.ts`). It saves through `ReviewSheet.tsx`; `HistorySheet.tsx` lists commits; `WhereUsed.tsx` draws the Matrix view. Its lock: `getMethodEditability`, the commit's rule; a failed read locks.
- Job-only editor panels: `state/panels.tsx`, filled by `jobMethodPanels` (`production/ui/Jobs/job-method-panels.ts`).
- Read-only method card: `ui/MethodEditor/MethodSummary.tsx`, read by `getMethodSummary`.
- Upgrades from a version: `ui/Item/RolloutDialog.tsx`.
- The HTTP API: `apps/erp/app/routes/api+/methods+/`.
- Change requests: `submitMethodChange`, `approveMethodChanges`, and reject, withdraw, resubmit (`items.server.ts`); `approveMethodChangeRequest`, `methodApprovalRule` (`items.service.ts`); `selectRequestRows`, `requestConflicts`, `resolveRequestConflicts` (`items.utils.ts`); an item's rule: `getMethodChangeRule` (`packages/ee/src/approvals/service.ts`).
- Change requests in the editor: `ui/MethodEditor/ChangeRequestsSheet.tsx` (the queue) and `ChangeRequestReview.tsx` (`?request=<id>`). A returned request opens in the editor with `?edit=<id>`.

## Domain terms

- Root — the method a commit belongs to: a `makeMethod`, a `quoteMakeMethod` or a `jobMakeMethod`. Its `revision` counts its commits. A quote or job tree commits on its top method.
- Lineage — `lineageId`, an opaque id (`lin_…`) a row keeps through every copy and version. History, diffs and upgrades pair rows on it, never on row ids.
- Changeset — a list of `create`, `update`, `move` and `delete` changes, each naming a row by lineage.
- Commit — one `methodRevision` row: who, when, a message, a source (`Editor`, `API`, `Sync`, `Copy`, `Upgrade`, `Change Notice`, `Approval`) and the field changes.
- Release request — an `approvalRequest` (`methodRelease`) to make a Draft version Active under a rule.
- Change request — a `methodChangeRequest`: a changeset proposed for an item's Draft or a job's method, waiting on an approver (`Open`) or its author (`Returned`), then `Approved`, `Rejected` or `Withdrawn` (`methodChangeRequestStatus`).
- Order of parts and tools — an operation's materials and tools share one line of numbers (`"order"` on both). A tool inserted with no order goes after its operation's parts and tools: the planner sets it, else the `stamp_operation_tool_order` trigger.
- Change size — `methodRevision.changeSize`, `changeSizeOf` (`items.utils.ts`): Patch, Minor or Major. A release compares snapshots with `changeSizeBetween` and bumps `makeMethod.versionLabel` (`bumpVersionLabel`). A correction's header, triggers and own rows are Minor at most, Patch for words only. Rules: `items.change-size.test.ts`.
- Off — `active = false` on a `methodOperation` or `methodOperationStep`. The row stays on the item's method and is left off jobs and quotes; method-to-method copies keep it.
- Snapshot — a released version's rows as content, with a hash. A job or quote copied from it names it in `sourceSnapshotId`.

## Release requests

- A `methodChangeRequest` rule covers an item: its own (`approvalRule.itemId`), else the company's (`getMethodChangeRule`). On an item it approves each change to a Draft and then its release. Active and Archived take no commits.
- Only an approver, in person, makes a version Active. Others call `requestMethodRelease`: an `approvalRequest` (`methodRelease`, documentId the version), the note in `makeMethod.releaseNote`.
- A version with an `Open` change request is not released (`requireNoOpenRequests`); a new request takes the version's row lock first.
- While Pending, every commit and change request on the version is refused with `details.error` `release_pending` (`methodNotEditable`).
- `decideMethodRelease` Approved runs `releaseMethodVersion` (activation, label, Patch rollout); Rejected or `withdrawMethodRelease` unlocks. The generic `approveRequest` refuses a release.
- Every release writes through `releaseLockedMakeMethod` (snapshot, label) and approves a Pending request on the version. Ways around a rule: `integration/items/method-release-paths`.

## Change requests

- An item's Draft and a job's method take change requests; a job takes the rule of its item. A quote's method needs no approval.
- Only a person approves: `ctx.inPerson`, true only for a browser session through the app's `authorize` (`appContext`). An API key, MCP client, agent or workflow may submit, never approve a change or release, or make a covered version Active (`refuseUnlessInPerson`).
- Under a rule, `commitItemMethod`, `commitJobMethod` and every per-row method operation (`commitMethodRows`) refuse with `details.error` `approval_required` (`approvalRequiredRefusal`). The change becomes an `Open` `methodChangeRequest` with an `approvalRequest`.
- An approver approves a request, some of its rows, or several requests of one item, oldest first.
- A conflict is a field the target changed since the request's base, a row it removed, or a row's place (`position`: its operation and order) a newer move or reorder changed. A move conflicts only when the request carries the row's base place (`"{entity}:{lineageId}:position"` in `baseValues`) (`requestConflicts`).
- The approver has the final say: `resolutions` picks, per conflict key `"{entity}:{lineageId}:{field}"`, the method's `current` value or the `request`'s, for one request at a time. `current` drops that change, and every new row under a removed row (`resolveRequestConflicts`). A conflict without a pick, `request` for a removed row, or nothing left to merge is refused; the request stays `Open`.
- Without `resolutions`, a conflict returns the request to its author (`Returned`, with `conflicts`) and stops the batch. Rows not approved go back as a `Returned` request, each `{ ref }` to a row the approval created rewritten to its `{ lineageId }` (`resolveCreatedRefs`).
- An approver's own change is a request too.
- A write that is no change request (Get Method, Save Method, import, CAD sync) fills an empty version of a covered item and changes no version with content (`approvalGuardedMethods`).
- A row on a correction is keyed `"{entity}:{correction}/{lineageId}"` in base values, conflicts and ticks (`methodRowKey`). A submit gives each new row its lineage (`withCreatedLineages`).
- Every updated field of a request needs its base value (`requireBaseValues`).
- The review's dry run: `previewMethodChangeRequest`.
- With no rule left, a request cannot be resubmitted: the author, or anyone who may edit the method, withdraws it (`mayWithdrawUndecidable`).

## Locks and isolation

- READ COMMITTED. A commit locks the parent (item, quote or job) `FOR SHARE`, then the root (the conditional `UPDATE … SET revision = revision + 1 WHERE revision = base`), then the touched rows `FOR UPDATE` by id. A method import takes the item, then its make methods: the two queue, not deadlock.
- No row from the conditional update is a conflict: the response names the later commits and the fields that overlap. The editor rebases on them.
- An idempotency key returns its first commit to a retry for the same method and user, so a retry never commits twice. The key on another method or user is refused (`idempotency_key_reused`).
- An approval locks the request `FOR UPDATE`, then its Pending `approvalRequest`. A second approver waits, then is refused: the request is decided. A request never moves to the state it is in.
- Request numbers (`<item>-CR-<n>`) are taken under `pg_advisory_xact_lock` on the company and the item's readable id, and count across every item that shares it, as the unique index does.
- Every row id a change names must be the company's (`foreign_reference`): the engine skips row-level security.

## Never

- Write a method table outside `commitMethodChange` or a function that calls `stampMethodRevision`. Execution writes (status, quantities, issue) carry `// execution-state write`; the check `method-writes-through-commit` fails the rest.
- Pair rows of two versions or of a job and its version by row id. Use the lineage.
