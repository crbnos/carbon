# Service Module

Service jobs (work on a customer's unit, at the depot or on site), customer assets (the installed base) and the dispatch grid.

## The rules are the test titles

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/service
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/service
```

- Browser flows: `tests/e2e/service/`; what a test can make and do: `tests/e2e/records/service/`. They run in CI only on demand (a `/e2e` comment), not on every pull request, so a rule proven only there can break unseen.
- Parts are tested with inventory: `tests/integration/inventory/issue/service-job.test.ts`, `tests/integration/inventory/issue/service-job-draw.test.ts`.
- The RMA flow, in and out: `tests/integration/inventory/post-receipt/service-return.test.ts`, `tests/integration/inventory/post-shipment/service-return.test.ts`.
- The job's invoice and its revenue: `tests/integration/invoicing/create-service-invoice.test.ts`, `tests/integration/invoicing/post-sales-invoice/service-job-posting.test.ts`, `tests/integration/accounting/propose-revenue-recognition-run-service-job-revenue.test.ts`.
- Rules shared with the MES: `packages/utils/src/service-job.test.ts`, `tests/integration/mes/service-company-scope.test.ts`.

## Rules no test proves yet

- A Completed, Invoiced or Cancelled job takes no time, part, charge, estimate line or assignment (`editableServiceJob`).
- Start, Hold, Resume and Cancel each move a job only from their own statuses, and Cancel only with no time and no parts (`setServiceJobStatus`, `SERVICE_JOB_STATUS_TRANSITIONS`).
- An estimate line is not saved while the estimate is Sent or Accepted (`upsertServiceJobEstimateLine`).
- Only a Sent estimate is answered; Accepted moves the job to In Progress (`recordServiceJobEstimateResponse`).
- A moved assignment merges with the same job, person and day (`moveServiceJobAssignment`).
- Stopping a clock posts its time (`stopServiceJobClock`).
- An asset field left out of a save keeps its value (`upsertCustomerAsset`).

## Where to start reading

- Complete, reopen and coverage changes, and what each posts: `postServiceJob` (`service.service.ts`).
- The cost of every time entry: `reconcileServiceJobTime` (`service.service.ts`).
- The lock every write checks first: `editableServiceJob` (`service.service.ts`).
- What a job's invoice bills: `planServiceJobInvoiceLines` (`service.service.ts`), `createServiceInvoice` (`service.server.ts`).
- Jobs made by an RMA receipt: `createServiceJobsForReturn` (`apps/erp/app/modules/inventory/inventory.service.ts`).
- Status rules shared with the MES: `packages/utils/src/service-job.ts`.

## Domain terms

- Service job — work on one customer's unit. Not a production job, and not a Service item: `path.to.service` and `apps/erp/app/routes/x+/service+/` are the item page.
- Coverage — who bears the cost: Billable, Warranty or Contract, one per job. Warranty cost posts to the warranty expense account; the others post to Cost of Service (`coverageAccountRole`).
- Labor rates — two company rates per hour. The cost rate is stored on a time entry when it first posts and never moves. The bill rate is copied onto the job when it is created.
- Labor line — an estimate or invoice line with no item. Its quantity is hours. No Service item stands for labor.
- Estimate — optional, and on the job itself; there is no sales quote.
- Charge — a Service item at a price on the job, optionally linked to the reimbursement or supplier invoice line that paid its cost.
- Part — an item issued to the job from stock.
- Customer asset — one shipped serial at a customer. A shipment creates it, or `registerCustomerAsset` does.
- Customer assets list — the `customerAssets` view: every customer asset (`assetType` Sale) plus each rental unit On Rent (Rental). A rented unit stays a company fixed asset; its row opens the rental agreement. A service job on it links `rentalAgreementLineId` (On Rent, the agreement's customer), never beside `customerAssetId`; the pickers read the view as the system, so no rental access is needed.
- Service time — never enters timesheet submit, approval or DCAA.

## Never

- Insert a Part line or a journal directly. Use `issueServiceJobPart` and `unissueServiceJobPart`.
- Set a job Completed or Invoiced, or change its coverage, with a plain update. Use `completeServiceJob`, `createServiceInvoice` and `setServiceJobCoverage`.
- Write `serviceJobTime` without `reconcileServiceJobTime` in the same transaction or `postServiceJobTime` after it.
- Write `laborBillRate` outside `updateServiceJobLaborBillRate`.
- Name a new path helper anything but `serviceJob*`, `serviceSchedule*` or `customerAsset*`.

## How it connects

- inventory — an RMA receipt creates jobs and a shipment sends units back (`createServiceJobsForReturn`, `shipServiceUnits`); issuing a part moves stock.
- sales — a job from an RMA line moves the RMA on (`refreshSalesReturnOrderStatus`).
- invoicing — a job's invoice lines post revenue only, with no stock relief (`planServiceJobRevenue`).
- accounting — the Revenue Recognition run accrues a Billable job's earned revenue (`synthesizeServiceJobRevenue`).
- settings — the two labor rates (`updateServiceSettings`).
- mes — technicians clock time and issue parts on the shop floor through `post-service-job`; projects — My Time shows the service rows.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Statuses, postings, RMA flow, MES, the grid: `apps/erp/app/modules/service/docs/service-jobs.md`
- `.ai/specs/implemented/2026-10-22-service-jobs-and-returns.md`
- `.ai/specs/implemented/2026-10-31-service-labor-rates-and-time-posting.md`

## Feature guides

- `apps/erp/app/modules/service/docs/service-jobs.md`: Service Jobs and Customer Returns
