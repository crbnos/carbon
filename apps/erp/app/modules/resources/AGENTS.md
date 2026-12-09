# Resources Module

## Rules no test proves yet

- A work center is not deleted while anything references it (`deleteWorkCenter`, `workCenterReferenceChecks`).
- An internal training that is not Active takes no completion (`recordTrainingCompletion`).
- Removing a completion deletes its certificate file and keeps the granted ability (`uncompleteTrainingAssignment`).
- Every change to who is qualified tells the scheduler (`addEmployeeAbility`, `updateEmployeeAbility`, `removeEmployeeAbility`, `deactivateAbility`).

## Domain terms

- Ability — a person's qualification for one process. It has no name of its own: the `abilities` view shows the process's name. It is created only from a process.
- Qualified — an `employeeAbility` row exists and has not expired. The expiry day itself counts as expired. There is no other flag.
- Batchable — a process several jobs can run at once. `batchRules` holds only the levels that differ from the defaults (`resolveBatchRules`); only "must" blocks a batch.
- Training content — written text, one PDF (`guidePath`) or one video (`videoUrl`). Never two.
- Partner, contractor — reference data. The scheduler books neither.

## Never

- Delete a work center or process with a bare `.delete()`. Several foreign keys cascade; use `deleteWorkCenter` and `deleteProcess`, or deactivate.
- Add a table that references a work center or process without adding it to `workCenterReferenceChecks` or `processReferenceChecks`.
- Write a dispatch's timecards or parts outside the operations in `apps/erp/app/modules/resources/resources.server.ts`. They move the stock and post the labor.
- Record a training completion with anything but `recordTrainingCompletion`.
- Give an ability a name or create one without a process.

## How it connects

- mes — an operator without the process's ability is warned or blocked (`abilityBlockRefusal`).
