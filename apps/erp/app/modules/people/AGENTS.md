# People Module

Employees' jobs, departments, shifts, holidays, timecards (clock in and out),
contacts and employee attributes. Identity and permissions are the `users`
module.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the module. List them before you change
anything:

```bash
# Database tests: run on every pull request
cd e2e && pnpm exec vitest list database/people
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/people
```

- Browser flows: none for this module. Browser tests are run by hand, not in
  CI, so a rule proven only there can break unseen.
- Most of `e2e/database/people/` tests timesheets. Their code is the projects
  module's (`saveTimesheetEntry`, `submitTimesheetWeek`), not this one's.
- How shifts become a person's hours, and how a holiday closes work centers:
  `packages/planning/src/scheduling/people-utils.test.ts`,
  `packages/planning/src/scheduling/machine-availability.test.ts`.
- What deactivating a user does to their job: `e2e/database/users/deactivate-user.test.ts`.

Write a title as the rule ("a shift of another company is not found"), never
as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A holiday save or delete re-plans the company (`createHoliday`,
  `updateHoliday`, `deleteHoliday`).
- A new or deleted shift re-plans the work centers that run it (`createShift`,
  `deleteShift`).
- Deleting a shift, an attribute or an attribute category sets it inactive and
  keeps the row (`deleteShift`, `deleteAttribute`, `deleteAttributeCategory`).
- A job save refuses a location, shift, department or manager of another
  company, and keeps `employeeShift` in step (`updatePersonJob`,
  `updateEmployeeJob`).
- A person already clocked in is not clocked in again (`clockInPerson`,
  `clockInSelf`).

## Where to start reading

- A person's job and the reschedule it triggers: `updatePersonJob`.
- Shifts and the scheduler: `updateShift`.
- Clocking in and out: `clockIn`, `clockOut`, and how a refusal is told from a
  database error, `timeCardError`.
- Weekly hours: `getWeeklyHoursForEmployees`.
- The people directory with its attributes: `getPeople`.

## Domain terms

- **User, employee, employee job** — `user` is the global identity.
  `employee` is that user in one company. `employeeJob` is the person's
  placement: title, location, department, shift, manager. See
  `.claude/rules/user-employee-job-relationships.md`.
- **Job** — in `employeeJob` it is a role in the company. It is not a
  production `job`.
- **Title and role** — `employeeJob.title` is free text. `userToCompany.role`
  says whether the user is an employee, customer or supplier.
- **Shift** — a schedule at one location: start and end times and a flag per
  weekday. `employeeShift` is each person's standing shift.
- **Holiday** — a day the company does not work. The scheduler closes every
  work center that is not `alwaysOn` and treats every person as absent.
- **Timecard** — attendance: `timeCardEntry` rows from clocking in and out. A
  timesheet is hours charged to a project or job, and belongs to projects.
- **Attribute** — a custom field on an employee: category, attribute, then a
  value per user in `userAttributeValue`.
- **Contact** — a person at a customer or supplier. Not an employee.

## Never

- Read or write `employeeJob` without both `id` and `companyId`.
- Write a person's job outside `updatePersonJob`: it also reschedules.
- Hard-delete a shift, an attribute or an attribute category.
- Write `userPermission` from here. Permissions come from the employee type,
  in the `users` module.

## How it connects

- **production** — shift, holiday and job changes tell the scheduler through
  `notifyScheduleInputsChanged`.
- **resources** — a shift belongs to a location; a work center runs on shifts;
  employees hold abilities.
- **projects** — timesheets, and the timecard check a DCAA week is submitted
  against.
- **users** — identity, employee types and permissions.
- **sales, purchasing** — contacts belong to customers and suppliers.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- `.claude/rules/user-employee-job-relationships.md`
- Scheduling inputs: `packages/planning/docs/scheduling-data-structures.md`
