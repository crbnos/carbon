# Bugfix run: Slack integration queries a table that does not exist

- Date: 2026-12-04
- Mode: fully-autonomous
- Request: Slack integration queries a table that does not exist (`packages/ee/src/slack/lib/service.ts:503` and `:769` read `nonConformanceInvestigationTask`).
- Phase plan: root-cause [run] · instrument [skip: cause proven by the schema and the typecheck] · fix [run] · test [skip: server-side Slack sync, no page to see; the typecheck is the red→green proof] · commit [skip: not asked; offer]

## Decisions

- instrument: skip. Migration `20251120214020_action-investigation-merge.sql` copies every investigation task into `nonConformanceActionTask` with the same id and drops the table, so the cause needs no runtime evidence.
- scope: fix every task type the Slack sync maps to the wrong table, not only `investigation`. `setIssueTaskStatus` takes `investigation | action | approval | review`; `updateIssueTaskStatus` writes them to action, action, approval and reviewer tables. The Slack sync read investigation from the dropped table, review from the approval table, and had no branch for approval (hidden by a `@ts-expect-error`).

## Phase log

- root-cause (HIGH): the 2025-11-20 merge of investigation tasks into action tasks left the Slack sync's own task-type → table mapping behind. `(client as any)` hid the dropped table from the typecheck.

- fix (red): with the `as any` casts removed, `@carbon/ee` typecheck fails: `service.ts(503,21): error TS2769: No overload matches this call` on `.from("nonConformanceInvestigationTask")`, same at 769.
- fix: one `issueTaskTable` map in the Slack service (investigation and action → `nonConformanceActionTask`, approval → `nonConformanceApprovalTask`, review → `nonConformanceReviewer`), used by both reads; casts removed; review gets a task name and a message label; the event's `type` is typed, so the `@ts-expect-error` goes. Dead `nonConformanceInvestigationTask` names removed from the issue UI and `assignmentEvent`.

- fix (green): typecheck passes for `@carbon/ee`, `@carbon/lib`, `@carbon/jobs` and `erp`; oxfmt and oxlint clean on the changed files (one existing warning at `shared.service.ts:3574`, not touched). No unit tests cover `src/slack` or `src/notifications`.

## Outcome

- READY, not committed (commit not asked).
