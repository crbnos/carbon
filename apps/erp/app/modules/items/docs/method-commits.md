# Method Commits

How a method changes: an item's make method, a quote line's method and a job's method. Every planning change is one commit. A commit is checked against the revision it was based on, and it writes the rows and one history entry together.

## The rules are the test titles

```bash
# The planner: changesets, moves that take tools and parts with them, refusals, upgrades, rollout states, snapshots
cd apps/erp && pnpm exec vitest list app/modules/items/items.utils app/modules/items/ui/MethodEditor
# Commits, conflicts, idempotency, drafts, locks against status changes
cd tests && pnpm exec vitest list integration/items/method-commit integration/items/method-api
# Lineage through copies and new versions; upgrades and the rollout
cd tests && pnpm exec vitest list integration/production/method-lineage-copy integration/production/method-upgrade
```

Write a title as the rule ("a step with records cannot be deleted"), never as the mechanism.

## Rules no test proves yet

- The method editor saves each user's unsaved changes to their private draft (`methodDraft`) about two seconds after the last edit.

## Where to start reading

- The one write path: `commitMethodChange` (`items.service.ts`). It is called by `commitItemMethod`, `commitQuoteMethod` and `commitJobMethod`, and by every operation that writes one method row.
- What a changeset writes, pure, run in the browser too: `planMethodChange` (`items.utils.ts`). Allowed fields: `EDITABLE_FIELDS`, `ROOT_EDITABLE_FIELDS`, `canWriteField`.
- Bulk writers (a copy, a sync, an import, a change notice draft) keep their SQL and call `stampMethodRevision` (`packages/database/src/method-revision.ts`) in the same transaction.
- The document a commit plans against: `readMethodDocuments` (`items.service.ts`).
- The columns a document reads: `DOCUMENT_COLUMNS`; a new column of a method table fails the typecheck until it is read or listed in `UnreadColumns`. Its `labels` name what its rows name, read in the same statements (`labelOf`).
- A dry run of a commit for the review: `previewMethodCommit` (`items.service.ts`, `items.server.ts`). It plans in a read-only transaction and writes nothing.
- Released versions: `buildMethodSnapshot` (`items.utils.ts`) runs when a version is made Active; one `methodVersionSnapshot` per version.
- Job upgrades: `mergeMethodUpgrade` and `methodRolloutState` (`items.utils.ts`), `getMethodRollout` and `upgradeJobMethod` (`items.service.ts`), queued by `upgradeJobMethods` (`production.server.ts`) and run by `methodUpgradeFunction` (`apps/erp/app/utils/method-upgrade.server.ts`).
- The editor: the route `apps/erp/app/routes/x+/method+/$rootType.$rootId.tsx` (`/x/method/{make|quote|job}/{id}`) renders `ui/MethodEditor/Workspace.tsx`. Its state is in `ui/MethodEditor/state/` (`store.ts`, `model.ts`); it saves through `ReviewSheet.tsx`. `HistorySheet.tsx` lists the commits, and `WhereUsed.tsx` is the list pane's second view.
- Job-only panels in the editor (status, events, chat, procedure sync, step records): the `panels` slot (`state/panels.tsx`), filled by `jobMethodPanels` (`production/ui/Jobs/JobMethodPanels.tsx`) from `getJobMethodLive` (`production.server.ts`).
- The read-only method card on item, quote and job pages: `ui/MethodEditor/MethodSummary.tsx`, read by `getMethodSummary` (`items.server.ts`) in one statement.
- Job upgrades from a version: `ui/Item/RolloutDialog.tsx`.
- The HTTP API: `apps/erp/app/routes/api+/methods+/`.

## Domain terms

- Root — the method a commit belongs to: a `makeMethod`, a `quoteMakeMethod` or a `jobMakeMethod`. Its `revision` counts its commits. A quote or job tree commits on its top method.
- Lineage — `lineageId`, an opaque id (`lin_…`) a row keeps through every copy and version. History, diffs and upgrades pair rows on it, never on row ids.
- Changeset — a list of `create`, `update`, `move` and `delete` changes, each naming a row by lineage.
- Commit — one `methodRevision` row: who, when, a message, a source (`Editor`, `API`, `Sync`, `Copy`, `Upgrade`, `Change Notice`) and the field changes.
- Snapshot — a released version's rows as content, with a hash. A job or quote copied from it names it in `sourceSnapshotId`.

## Locks and isolation

- READ COMMITTED. A commit locks the parent `FOR SHARE` (the item, quote or job), then the root (the conditional `UPDATE … SET revision = revision + 1 WHERE revision = base`), then the touched rows `FOR UPDATE` by id. A method import takes the item, then its make methods, so the two queue instead of deadlocking.
- No row from the conditional update is a conflict: the response names the later commits and the fields that overlap. The editor rebases on them.
- An idempotency key returns its first commit to a retry for the same method and user, so a retry never commits twice. The key on another method or user is refused (`idempotency_key_reused`).
- Every row id a change names (item, process, work center, tool, storage unit…) must be the company's (`foreign_reference`): the engine writes without row-level security, and those foreign keys do not carry `companyId`.

## Never

- Write a method table outside `commitMethodChange` or a function that calls `stampMethodRevision`. Execution writes (status, quantities, issue) carry `// execution-state write`. The check `method-writes-through-commit` fails anything else.
- Pair rows of two versions or of a job and its version by row id. Use the lineage.
