# Resources Module

Locations, work centers, processes, abilities, partners, contractors,
maintenance dispatches and schedules, failure modes, training and suggestions.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the module. List them before you change
anything:

```bash
# Database tests: run on every pull request
cd e2e && pnpm exec vitest list database/resources
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/resources
```

- Browser flows: none for this module. Browser tests are run by hand, not in
  CI, so a rule proven only there can break unseen.
- A dispatch's spare-part stock draw is tested with inventory:
  `e2e/database/inventory/issue/maintenance-dispatch-draw.test.ts`.
- How work center hours, shifts and maintenance downtime bound the schedule:
  `packages/planning/src/scheduling/machine-availability.test.ts`.

Write a title as the rule ("a timecard is refused on a Completed dispatch"),
never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A work center is not deleted while anything references it
  (`deleteWorkCenter`, `workCenterReferenceChecks`).
- An internal training that is not Active takes no completion
  (`recordTrainingCompletion`).
- Removing a completion deletes its certificate file and keeps the granted
  ability (`uncompleteTrainingAssignment`).
- Every change to who is qualified tells the scheduler (`addEmployeeAbility`,
  `updateEmployeeAbility`, `removeEmployeeAbility`, `deactivateAbility`).
- A blank expiry comes from the ability's recertification period
  (`resolveEmployeeAbilityExpiresAt`).
- A contractor's abilities are replaced only when the caller sends them
  (`upsertContractor`).
- Saving a maintenance schedule generates its dispatches at once
  (`createMaintenanceSchedule`, `updateMaintenanceSchedule`).
- A part is taken off a dispatch only while the dispatch is open
  (`unissueMaintenancePart`).

## Where to start reading

- Hard deletes and their reference lists: `deleteWorkCenter`, `deleteProcess`.
- A process and the ability that gates it: `ensureProcessAbility`.
- Every training completion, quiz or manager: `recordTrainingCompletion`.
- A dispatch's status and the labor it posts: `setMaintenanceDispatchStatus`.
- Spare parts and their stock: `issueMaintenancePart`.
- A location save and the re-plan it triggers: `updateLocation`.

## Domain terms

- **Process** — a type of work (milling, welding). An operation names a
  process; `workCenterProcess` says which work centers can do it.
- **Ability** — a person's qualification for one process. It has no name of
  its own: the `abilities` view shows the process's name. It is created only
  from a process.
- **Qualified** — an `employeeAbility` row exists and has not expired. The
  expiry day itself counts as expired. There is no other flag.
- **Operating hours** — a work center runs always (`alwaysOn`), else on its
  `workCenterShift` shifts, else on every shift of its location. See
  `packages/planning/docs/scheduling-data-structures.md`.
- **Offline** — an open dispatch with `takesWorkCenterOffline` removes its
  window from the work center's schedule until it closes.
- **Batchable** — a process several jobs can run at once. `batchRules` holds
  only the levels that differ from the defaults (`resolveBatchRules`); only
  "must" blocks a batch.
- **Locked dispatch** — Completed or Cancelled. It takes no timecard, part,
  comment or field change.
- **External training** — a `trainingAssignment` with a `name` and no
  `trainingId`. It is one-time and has no employee page.
- **Training content** — written text, one PDF (`guidePath`) or one video
  (`videoUrl`). Never two.
- **Partner, contractor** — reference data. The scheduler books neither.

## Never

- Delete a work center or process with a bare `.delete()`. Several foreign
  keys cascade; use `deleteWorkCenter` and `deleteProcess`, or deactivate.
- Add a table that references a work center or process without adding it to
  `workCenterReferenceChecks` or `processReferenceChecks`.
- Write a dispatch's timecards or parts outside the operations in
  `apps/erp/app/modules/resources/resources.server.ts`. They move the stock
  and post the labor.
- Record a training completion with anything but `recordTrainingCompletion`.
- Give an ability a name or create one without a process.

## How it connects

- **production** — operations run on work centers and name processes; a
  change here tells the scheduler through `notifyScheduleInputsChanged`.
- **mes** — an operator without the process's ability is warned or blocked
  (`abilityBlockRefusal`).
- **inventory** — issuing a spare part moves stock; storage units belong to
  locations.
- **accounting** — a dispatch's timecards post labor.
- **people** — shifts belong to locations; employees hold abilities.
- **items** — an item's empty planning time fence inherits its location's
  (`getLocationPlanningTimeFenceDays`).

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Scheduling inputs: `packages/planning/docs/scheduling-data-structures.md`
- Ability enforcement: `.ai/specs/2026-10-22-mes-ability-enforcement.md`
- Maintenance downtime:
  `.ai/specs/2026-08-17-scheduled-maintenance-duration-downtime.md`
- Training guides and certificates:
  `.ai/specs/2026-10-14-training-pdf-guides-and-external-certificates.md`
