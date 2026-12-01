# Issue sync (Linear and Jira)

The engine that keeps a Carbon **synced record** and one Linear or Jira issue in
step, both ways. The tracker clients and webhooks have their own rules (see
Design records).

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the engine. List them before you change
anything:

```bash
# Unit tests beside the engine
cd packages/ee && pnpm exec vitest list src/issue-sync
# The subscriptions and the signed webhooks, against a real database
cd e2e && pnpm exec vitest list database/integrations/issue-sync-subscriptions database/integrations/webhooks
```

- The state group and completion helpers the engine calls are tested in
  `packages/database/src/project-plan-states.test.ts`.

Write a title as the rule ("never bounces a write back to the side it came
from"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A push skips the links of a tracker that is not installed and active
  (`pushRecords`).
- One issue drives one record: linking an issue already linked to another
  record is refused (`issueLinkedElsewhere`).
- A deleted issue deletes its link and keeps the record (`unlinkDeletedIssue`).
- A deleted record deletes its links and never deletes an issue (`deleteLinks`).
- When Jira refuses a combined update, the push sends each field alone
  (`pushToJira`).
- A dataset apply or a restore pushes nothing: `dispatch_event_batch` skips
  `ISSUE_SYNC` while `app.sync_in_progress` is set.
- A link on a Closed project is refused (`projectElementLinkRefusal`).

## Where to start reading

- What can sync, and which fields: `syncedEntities`
  (`packages/ee/src/issue-sync/entities.ts`).
- Outbound: `pushRecords`; the jobs that call it: `issueSyncPushFunction`.
- Inbound: `applyIssue`, then `lockedFields`.
- Linking: `linkExistingIssue`, `linkNewIssue`.
- The listener on each synced table: `ensureIssueSyncSubscriptions`.

## Domain terms

- **Link** — one `externalIntegrationMapping` row: the issue id as
  `externalId`, the issue as the dialogs show it as `metadata`, plus a `sync`
  key (`LinkSyncSchema`).
- **Snapshot** — the `values` key of `sync`: per field, the Carbon value and the
  tracker value the last sync agreed on. A description is stored as a hash.
- **Echo guard** — each side acts only on a field that differs from its half of
  the snapshot, then writes both halves. So the event its own write raises does
  nothing.
- **First sync** — a link with no snapshot. An empty value never overwrites a
  real one.
- **Refusal** — the `refused` key of `sync`: the last inbound change a lock
  refused. Carbon keeps its value and does not push it back; the dialog shows
  "Not applied".
- **Element status** — a project element syncs its state's group, never the
  company's own state.

## Never

- Delete and re-insert a link. It drops the snapshot. `writeLinks` upserts.
- Push to a tracker from a route. Every write reaches the tracker through the
  `ISSUE_SYNC` event; a link route sends `issue-sync-push` so the push runs
  under the company's `ISSUE_SYNC_CONCURRENCY` key.
- Write a link with the user's client. The table has no UPDATE or DELETE
  policy; use the service role.
- Trust a webhook payload's fields. Read the issue from the tracker.

## How it connects

- **event system** — the `ISSUE_SYNC` handler type and the
  `${tracker}-issue-sync` subscriptions; see `.claude/rules/event-system.md`.
- **jobs** — `issueSyncFunction` fans a batch out per company; the Linear and
  Jira webhook jobs call `applyIssue` or `unlinkDeletedIssue`.
- **quality, items** — action tasks of an NCR and of a change notice. A task
  on a Done or Cancelled change notice refuses inbound changes.
- **projects** — elements. A locked plan refuses an inbound title and
  description; a Closed project refuses every field.
- **shared module** — the link operations and `getRecordIssueLinks`
  (`apps/erp/app/modules/shared/shared.service.ts`).

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- `.ai/specs/2026-10-17-issue-tracker-sync.md`
- Tracker clients and webhooks: `packages/ee/src/linear/AGENTS.md`,
  `packages/ee/src/jira/AGENTS.md`

## Code outside this folder

Nothing loads this guide for these files.

- `packages/jobs/src/inngest/functions/events/issue-sync.ts`
- `packages/jobs/src/inngest/functions/integrations/linear.ts`
- `packages/jobs/src/inngest/functions/integrations/jira.ts`
- `apps/erp/app/routes/api+/integrations.linear.*.ts`
- `apps/erp/app/routes/api+/integrations.jira.*.ts`
- `apps/erp/app/components/ActionTasks/Linear/**`
- `apps/erp/app/components/ActionTasks/Jira/**`
