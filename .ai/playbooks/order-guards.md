# Order guards (closed job, journal reversal, settled invoice void, timesheet cell)

Last tested: 2026-11-27
Routes: /x/sales-invoice/:id, /x/journal-entry/:id/details, /x/job/:id/details, /x/timesheet

## Prerequisites
- `crbn up` (the API stack must be up, not only the shared Postgres), signed in with /auth.
- The dev dataset company ("Carbon Development") has: a Paid, a Partially Paid and a
  Credit Note Issued (memo-settled) sales invoice, unpaid Overdue invoices, Manual posted
  journal entries (JE-SEED-*), Ready and In Progress jobs, and Draft timesheet entries for
  the test user. Read ids from the worktree database (`SUPABASE_DB_URL` in `.env.local`).
- No job starts Closed or Cancelled: make one. Complete an In Progress job in the UI, then
  POST `status=Closed` to `/x/job/:id/status.data`; POST `status=Cancelled` for a Ready one.

## Steps
### 1. Settled invoice void
- UI: invoice page → "Actions for AR…" menu → Void → "Void Invoice" in the dialog.
  A Paid invoice shows the toast "Cannot void a sales invoice with payments or credits
  applied. Reverse them first." and keeps its status.
- The other cases go faster as `fetch(POST /x/sales-invoice/:id/void.data, empty FormData)`
  from the signed-in page: Partially Paid and memo-settled → the same refusal; Voided →
  "Sales invoice is already voided"; Draft → "Can only void posted invoices"; unpaid
  Overdue → voids (status Voided).
### 2. Journal reversal
- `Promise.all` of two POSTs to `/x/journal-entry/:id/reverse.data` on one Posted Manual
  entry. Both answer a 202 redirect (a refusal is a flash on the same redirect), so verify
  in the database: `select count(*) from journal where "reversalOfId" = :id` is 1.
### 3. Closed / Cancelled job
- On the Closed job page the Complete button is still offered: click it, fill quantity,
  `requestSubmit` the "Complete Job" button → toast "Job J… is Closed, so it cannot be
  completed". Direct POST to `/x/job/:id/complete.data` with `quantityComplete` gives the
  same for Closed and Cancelled. Check `job.quantityComplete` and the `itemLedger` count
  are unchanged.
### 4. Timesheet cell
- `Promise.all` of three POSTs to `/x/timesheet/update.data` (entryDate, projectId,
  projectElementId, laborCategoryId, hours) on an empty cell → one `timesheetEntry`, the
  same `entryId` in all three answers. Two different labor categories at once → two
  entries. hours=0 deletes the Draft entry.

## Selector Notes
- Invoice Void is in the header menu "Actions for <invoiceId>", not a header button.
- Complete Job dialog: textbox "Quantity Completed"; fill then Tab to commit.

## Common Failures
- Database tests and fetches failing with ECONNREFUSED: the worktree's API stack is down;
  run `crbn up --no-apps`.
- Dataset invoices store "Paid" / "Partially Paid" on the row itself. Voiding their payment
  does not clear it, so the invoice void stays refused after the payment is voided.
