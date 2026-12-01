# Production scheduling

How the finite scheduler places job operations on work centers and people,
what makes it run again, and what the boards read.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# The engine: placement, calendars, need-by, batches, what-ifs
cd packages/planning && pnpm exec vitest list src/scheduling
# Which stations a shift change re-plans
cd packages/jobs && pnpm exec vitest list shift-work-centers
# The boards, the Forecast and the capacity views
cd apps/erp && pnpm exec vitest list ui/Schedule capacity-buckets production/forecast schedule-moves
# Database: the location write, the board moves
cd e2e && pnpm exec vitest list database/planning/persist-location database/production/job-operations
```

- `packages/planning/src/scheduling/determinism.test.ts` pins that need-by
  targets never move a placement.
- The board read leaves out Outside Processing:
  `e2e/database/sql/outside-processing-off-the-floor.test.sql`.
- No browser test covers the boards or the Forecast.

Write a title as the rule ("a holiday closes a shift-based work center"),
never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A job that turns Cancelled, Completed or Closed loses its live
  reservations (SQL `delete_capacity_reservations_on_terminal_job`).
- A Released batch that completes or goes back to Planned loses its
  reservation (SQL `delete_capacity_reservations_on_batch_exit`).
- A change stamps only the jobs it can move; `location` and `reorder` stamp
  the whole company (`markScheduleStaleFunction`).
- A wave re-plans each location with stale jobs once, after 30 seconds of
  quiet (`scheduleReplanWaveFunction`).
- A newly late job is in one digest to its assignee; a job with no assignee
  notifies nobody (`scheduleReplanWaveFunction`).
- The nightly run stamps every job with an open operation that starts before
  today (`nightlyReplanFunction`).
- A location write takes `lockLocationSchedule` before any per-job lock.
- A holiday change re-plans the company (`createHoliday`, `updateHoliday`,
  `deleteHoliday`).

## Where to start reading

- One job's steps, load to writes: `SchedulingEngine`.
- Where and when an operation lands: `WorkCenterSelector`.
- The hours a station and a person can work: `buildFiniteContext`,
  `resolveWorkCenterWindows`.
- Released batches, placed before the jobs: `placeReleasedBatches`.
- The one write per location: `persistLocationWrites`.
- What starts a run: `notifyScheduleInputsChanged`.

## Domain terms

- **Forward only** — every operation is placed forward from now, as soon as
  it can run. The projected finish is the lateness verdict. Need-by targets
  (`computeNeedByDates`) are outputs and never constrain placement.
- **Committed due date** — only a Hard or Soft Deadline job has one
  (`committedDueDate`). A date left on an ASAP or No Deadline job is ignored.
- **Operating hours** — per work center: `alwaysOn` (lights-out, 24×7), else
  its `workCenterShift` rows, else its location's shifts, else Monday to
  Friday 08:00–16:00 (`STOCK_WEEK_SHIFTS`). Open maintenance dispatches with
  `takesWorkCenterOffline` come off, and so do company holidays, except on a
  lights-out station.
- **Capacity 1** — a work center runs one operation at a time.
- **Sticky** — only a started operation stays on its work center
  (`isOperationStarted`). Any other goes where it finishes first among its
  process's work centers, so a card moved on the operations board can move
  back on the next run.
- **Placeholder** — `capacityReservation.isPlaceholder`: the marker of an
  operation that could not be placed, so the Forecast shows it. It holds no
  capacity.
- **Floater** — a qualified person with no manning board assignment in the
  horizon. Only a floater fills in at a station with no one assigned. With
  `location.requiresStaffing` on, nobody fills in, and only lights-out
  stations run unmanned.
- **Priority** — `jobOperation.priority` is the dispatch number per work
  center, from the placed start. `job.priority` is a separate rank set at job
  creation (`calculateJobPriority`).
- **`order` and `operationOrder`** — `order` is the position in the routing;
  `operationOrder` is After Previous or With Previous. The board read returns
  them as `operationOrder` and `operationOrderType`.
- **Released batch** — one reservation for the whole batch, tagged
  `jobOperationBatchId`; its members get none. A Planned batch's members are
  placed one by one.

## Never

- Make a placement wait for `jobOperation.dueDate`.
- Reuse one finite context across what-if simulations. The selector changes
  its reservations; clone it (`cloneFiniteContext`).
- Count a placeholder reservation as booked capacity.
- Show an operation's need-by as its deadline. The deadline is the job's
  (`jobDueDate`).

## How it connects

- **@carbon/planning** — the engine; its guide has the entry points.
- **production** — the boards (`apps/erp/app/routes/x+/priority+/`), the
  Forecast and the People page; `releaseJobs` runs the location's schedule.
- **@carbon/jobs** — the stamp and the wave
  (`packages/jobs/src/inngest/functions/scheduled/schedule-inputs-changed.ts`)
  and the nightly run.
- **resources** — work centers, processes and maintenance outages.
- **people** — shifts, holidays, abilities and absences.
- **inventory** — a Make kanban scan releases a job and runs the schedule
  (`scanKanban`).
- **sales** — the quote lead time (`runQuoteLeadTimeWhatIf`).
- **MES** — reads `get_active_job_operations_by_location`; it never schedules.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/planning
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- The package: `packages/planning/AGENTS.md`
- Need-by and projection: `apps/erp/app/modules/production/AGENTS.md`
- Finite scheduling:
  `.ai/specs/implemented/2026-08-12-forecast-first-finite-scheduling.md`
- In-process engine: `.ai/specs/2026-08-19-schedule-in-process-node.md`
- Batches: `.ai/specs/2026-08-21-job-operation-batching.md`
- Quote lead time: `.ai/specs/2026-09-22-quote-lead-time-prediction.md`

## Code outside this folder

Nothing loads this guide for these files.

- `apps/erp/app/routes/x+/priority+/**`
- `apps/mes/app/routes/x+/operations.tsx`
- `packages/database/supabase/migrations/*schedul*.sql`
