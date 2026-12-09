# People Module

Employees' jobs, departments, shifts, holidays, timecards (clock in and out), contacts and employee attributes. Identity and permissions are the `users` module.

## The rules are the test titles

- Most of `tests/integration/people/` tests timesheets. Their code is the projects module's (`saveTimesheetEntry`, `submitTimesheetWeek`), not this one's.

## Rules no test proves yet

- A holiday save or delete re-plans the company (`createHoliday`, `updateHoliday`, `deleteHoliday`).
- A new or deleted shift re-plans the work centers that run it (`createShift`, `deleteShift`).
- Deleting a shift, an attribute or an attribute category sets it inactive and keeps the row (`deleteShift`, `deleteAttribute`, `deleteAttributeCategory`).
- A job save refuses a location, shift, department or manager of another company, and keeps `employeeShift` in step (`updatePersonJob`, `updateEmployeeJob`).
- A person already clocked in is not clocked in again (`clockInPerson`, `clockInSelf`).

## Domain terms

- Job — in `employeeJob` it is a role in the company. It is not a production `job`.
- Holiday — a day the company does not work. The scheduler closes every work center that is not `alwaysOn` and treats every person as absent.
- Timecard — attendance: `timeCardEntry` rows from clocking in and out. A timesheet is hours charged to a project or job, and belongs to projects.

## Never

- Write a person's job outside `updatePersonJob`: it also reschedules.
- Hard-delete a shift, an attribute or an attribute category.
- Write `userPermission` from here. Permissions come from the employee type, in the `users` module.
