# Service Module

## Rules no test proves yet

- A Completed, Invoiced or Cancelled job takes no time, part, charge, estimate line or assignment (`editableServiceJob`).
- An estimate line is not saved while the estimate is Sent or Accepted (`upsertServiceJobEstimateLine`).
- Only a Sent estimate is answered; Accepted moves the job to In Progress (`recordServiceJobEstimateResponse`).
- A moved assignment merges with the same job, person and day (`moveServiceJobAssignment`).

## Domain terms

- Service job — work on one customer's unit. Not a production job, and not a Service item: `path.to.service` and `apps/erp/app/routes/x+/service+/` are the item page.
- Coverage — who bears the cost: Billable, Warranty or Contract, one per job. Warranty cost posts to the warranty expense account; the others post to Cost of Service (`coverageAccountRole`).
- Labor rates — two company rates per hour. The cost rate is stored on a time entry when it first posts and never moves. The bill rate is copied onto the job when it is created.
- Labor line — an estimate or invoice line with no item. Its quantity is hours. No Service item stands for labor.
- Customer assets list — the `customerAssets` view: every customer asset (`assetType` Sale) plus each rental unit On Rent (Rental). A rented unit stays a company fixed asset; its row opens the rental agreement and takes no service job.
- Service time — never enters timesheet submit, approval or DCAA.

## Never

- Insert a Part line or a journal directly. Use `issueServiceJobPart` and `unissueServiceJobPart`.
- Write `serviceJobTime` without `reconcileServiceJobTime` in the same transaction or `postServiceJobTime` after it.
- Write `laborBillRate` outside `updateServiceJobLaborBillRate`.
- Name a new path helper anything but `serviceJob*`, `serviceSchedule*` or `customerAsset*`.

## Feature guides

- `apps/erp/app/modules/service/docs/service-jobs.md`: Service Jobs and Customer Returns
