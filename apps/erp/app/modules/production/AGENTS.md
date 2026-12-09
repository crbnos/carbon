# Production Module

## Rules no test proves yet

- Batch completion has two phases and can be run again: a failure in the second phase leaves the batch Completing, and the same payload finishes it with no second issue or posting (`completeBatch`).
- One member job with a problem refuses the whole batch release before anything changes (`releaseBatchMemberJobs`).
- A failed picking list never undoes a release: the job stays Ready, its notes get a paragraph and the result a warning (`createReleasePickingList`, `appendJobNoteParagraph`).
- A step's motion save and its Reset are each one UPDATE, so neither loses `plannedMotion` (`updateAssemblyStepMotion`).

## Domain terms

- Planned, not Draft, is supply. MRP counts a Planned job. The scheduler places only Ready, In Progress and Paused jobs (`activeJobStatuses`).
- Operation batch — several job operations in one run on a batchable process (`jobOperationBatchStatus`; Active is shown as "Released"). Each member stays its own job's operation, and time is split by `operationQuantity`. It is not a batch (lot) number.
- Need-by and projection — `jobOperation.dueDate` is the date the operation is needed by. `startDate` and `projectedCompletionAt` are where the scheduler placed it. A person pins only the need-by (`setJobOperationDueDate`).
- Completed quantity is cumulative. `complete_job_to_inventory` takes the job's total completed so far, not this completion's part.
- WIP of a job — SQL `job_wip_balance`: the job's own WIP lines plus the receipts of its outside processing purchase order lines.

## Never

- Write an operation's `startDate` or `projectedCompletionAt`. Call `notifyScheduleInputsChanged` after a change the schedule depends on.
- Edit a job without the `isJobLocked` check.
- Sum a job's WIP by `documentId` alone. Read `job_wip_balance`.
- Add a maintenance write here. Maintenance writes are operations of the resources module; this module only reads dispatches.
