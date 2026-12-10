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

- The method editor keeps each user's unsaved changes in a private server draft (`methodDraft`), saved about two seconds after the last edit. A commit from the editor deletes the caller's draft.
- A part line `description` is a quote and job column only. An item method commit that names one is refused with `unknown_field` (`canWriteField`).

## Where to start reading

- The one write path: `commitMethodChange` (`items.service.ts`). It is called by `commitItemMethod`, `commitQuoteMethod` and `commitJobMethod`, and by every operation that writes one method row.
- What a changeset writes, pure, run in the browser too: `planMethodChange` (`items.utils.ts`). Allowed fields: `EDITABLE_FIELDS`, `ROOT_EDITABLE_FIELDS`, `canWriteField`.
- Bulk writers (a copy, a sync, an import, a change notice draft) keep their SQL and call `stampMethodRevision` (`packages/database/src/method-revision.ts`) in the same transaction.
- The document a commit plans against: `readMethodDocuments` (`items.service.ts`).
- Released versions: `buildMethodSnapshot` (`items.utils.ts`) runs when a version is made Active; one `methodVersionSnapshot` per version.
- Job upgrades: `mergeMethodUpgrade` and `methodRolloutState` (`items.utils.ts`), `getMethodRollout` and `upgradeJobMethod` (`items.service.ts`), queued by `upgradeJobMethods` (`production.server.ts`) and run by `methodUpgradeFunction` (`apps/erp/app/utils/method-upgrade.server.ts`).
- The editor: `apps/erp/app/modules/items/ui/MethodEditor/` (`MethodEditor.tsx`, `store.ts`, `ReviewDialog.tsx`, `RolloutDialog.tsx`).
- The HTTP API: `apps/erp/app/routes/api+/methods+/`.

## Domain terms

- Root — the method a commit belongs to: a `makeMethod`, a `quoteMakeMethod` or a `jobMakeMethod`. Its `revision` counts its commits. A quote or job tree commits on its top method.
- Lineage — `lineageId`, an opaque id (`lin_…`) a row keeps through every copy and version. History, diffs and upgrades pair rows on it, never on row ids.
- Changeset — a list of `create`, `update`, `move` and `delete` changes, each naming a row by lineage.
- Commit — one `methodRevision` row: who, when, a message, a source (`Editor`, `API`, `Sync`, `Copy`, `Upgrade`, `Change Notice`) and the field changes.
- Snapshot — a released version's rows as content, with a hash. A job or quote copied from it names it in `sourceSnapshotId`.

## Locks and isolation

- READ COMMITTED. The order for every writer of method rows: the root (the conditional `UPDATE … SET revision = revision + 1 WHERE revision = base`), then the parent `FOR SHARE` (item version, quote or job status), then the touched rows `FOR UPDATE` by id.
- No row from the conditional update is a conflict: the response names the later commits and the fields that overlap. The editor rebases on them.
- An idempotency key read again after a conflict returns the first commit, so a retry never commits twice.

## Never

- Write a method table outside `commitMethodChange` or a function that calls `stampMethodRevision`. Execution writes (status, quantities, issue) carry `// execution-state write`. The check `method-writes-through-commit` fails anything else.
- Pair rows of two versions or of a job and its version by row id. Use the lineage.
