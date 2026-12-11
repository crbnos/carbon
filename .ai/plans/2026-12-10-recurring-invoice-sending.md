# Recurring invoices that are right on their own, and sends you can trust — implementation plan

**Spec:** .ai/specs/2026-12-10-recurring-invoice-sending.md
**Research:** .context/research/invoice-send.md, .context/research/invoice-email.md (local, not committed)
**Closest sibling:** sales invoice (send, email, header); production record (`documentEdit` type, commit `904f432969`)
**Branch:** fix/rental-invoice-sending

## Progress

- [x] Task 1: Add the `sendQueuedAt` column and its view column
- [x] Task 2: Apply migration 1 and regenerate types and generated files
- [x] Task 3: Let the email path take a chosen contact and CC, and end the send queue
- [x] Task 4: Add the `sales-invoice-email` job
- [x] Task 5: Queue the email from Post with Email and from `sendSalesInvoice`
- [x] Task 6: Decide an invoice's state in one pure function
- [x] Task 7: Show Sending…, Emailed and Not sent in the invoice header
- [x] Task 8: Let the Send route take a contact and CC
- [x] Task 9: Add the Send dialog and offer Send on every posted, unsent invoice
- [x] Task 10: Make the Post dialog's Send Via not clearable
- [x] Task 11: Compute the email summary from the printed values
- [x] Task 12: Rewrite the invoice email as the summary card
- [x] Task 13: Show the invoice state on each billing period
- [x] Task 14: Add `rentalAgreementInvoice` to the `documentEdit` CHECK and add its cleanup trigger
- [x] Task 15: Apply migration 14 and regenerate types
- [x] Task 16: Let Rental Agreements View read the agreement's edit
- [x] Task 17: Map each edit type to its template type
- [x] Task 18: Register the agreement edit record in the ERP
- [x] Task 19: Rewrite the agreement's wording onto an invoice's rent lines
- [x] Task 20: Print the editor's sample invoice and the Next Invoice preview with the agreement edit
- [x] Task 21: Copy the agreement edit onto each drafted invoice
- [x] Task 22: Add "Edit invoice document" to the agreement header
- [x] Task 23: Update the guides, the product docs and the specs
- [x] Task 24: Extract and translate the UI strings
- [x] Task 25: Run the full checks (main agent only)
- [x] Task 26: Verify every acceptance criterion in the browser

## Dependencies

- Order of the fixes: 5 (Tasks 1–7), 4 (Tasks 8–10), 3 (Tasks 11–12), 1 (Task 13), 2 (Tasks 14–22). Then docs, strings, checks and browser verification (Tasks 23–26).
- Task 2 needs Task 1. Task 3 needs Task 2 (types). Task 4 needs Task 3. Task 5 needs Tasks 2 and 4.
- Task 6 needs Task 2. Task 7 needs Task 6. Task 8 needs Task 5. Task 9 needs Tasks 7 and 8.
- Task 12 needs Tasks 5 and 11: after Task 5 only the job renders `SalesInvoiceEmail`.
- Task 13 needs Tasks 2, 6 and 7 (the badge component).
- Task 15 needs Task 14. Task 16 needs Task 15. Task 18 needs Tasks 15 and 17.
- Tasks 20 and 21 need Tasks 18 and 19. Task 22 needs Task 18.
- Task 23 needs Tasks 1–22. Task 24 needs Tasks 7, 9, 13 and 22. Task 25 needs Tasks 1–24. Task 26 needs Task 25.
- Independent: Tasks 10, 11, 17 and 19 need no other task. `/execute` may run them as parallel subagents.
- Task 6 is independent of Tasks 3–5.

## Rules for every task

- Read `.claude/rules/write-time-checklist.md` and its `-server` and `-ui` parts before each file.
- Write the SPDX header of each new file with `pnpm --filter @carbon/checks license-headers -- <path>`.
- A subagent never runs the `erp` typecheck, `tsc`, `tsrs` or the `@carbon/tests` typecheck. Only the main agent runs them, once, in Task 25.
- A subagent may run the scoped typecheck of a package: `pnpm exec turbo run typecheck --filter=<pkg>` for `@carbon/database`, `@carbon/documents`, `@carbon/lib`, `@carbon/jobs`.
- Run integration tests from the repository root with `pnpm --filter @carbon/tests integration <path under tests/>`. The script is `crbn test --integration --` (`tests/package.json`).
- If `pnpm --filter @carbon/tests integration` cannot resolve the path, STOP and report — do not improvise.
- Never commit without the user's permission.
- Write no customer name, ticket, Slack or Linear reference in code, tests, commits or docs.

---

## Task 1: Add the `sendQueuedAt` column and its view column

**Depends on:** none
**Files:**

- Create: `packages/database/supabase/migrations/<timestamp>_sales-invoice-send-queued.sql` (made by the command in step 1)
- Copy from (precedent): `packages/database/supabase/migrations/20261202123103_invoice-overdue-on-the-company-day.sql` (the newest `salesInvoices` view, lines 13–180)

**Steps:**

1. Run `pnpm db:migrate:new sales-invoice-send-queued`.
2. Write this header and column into the new file:

```sql
-- When a person or a run starts an invoice email, the invoice shows "Sending…"
-- until the mail server accepts or refuses it. The invoice email job clears
-- sendQueuedAt when the send ends, either way (sentAt or sendError).
SET lock_timeout = '5s';

ALTER TABLE "salesInvoice" ADD COLUMN IF NOT EXISTS "sendQueuedAt" TIMESTAMPTZ;

RESET lock_timeout;

-- Forked from 20261202123103_invoice-overdue-on-the-company-day.sql, the newest
-- definition of "salesInvoices". The one change: the last column,
-- "sendQueuedAt". CREATE OR REPLACE, not DROP: a column added at the end keeps
-- the row type that searchSalesInvoices (20261102105641_deep-list-search.sql)
-- returns.
```

3. Copy lines 13–180 of `20261202123103_invoice-overdue-on-the-company-day.sql` below the header, unchanged. They are the whole `CREATE OR REPLACE VIEW "salesInvoices" WITH(SECURITY_INVOKER=true) AS …;` statement.
4. In the copied statement, add one line after `  , ic."name" AS "invoiceCustomerName"`:

```sql
  , si."sendQueuedAt"
```

5. Do not copy the `"purchaseInvoices"` statement (line 182 onward).
6. Do not change `needsReview`. A queued send clears `sendError` (Task 5), so a queued invoice leaves Needs Review.

**Verify:**

```bash
git fetch origin main && pnpm --filter @carbon/checks migration-order
# Expected: exit 0, no migration reported out of order
grep -c 'si."sendQueuedAt"' packages/database/supabase/migrations/*_sales-invoice-send-queued.sql
# Expected: 1
grep -c 'WITH(SECURITY_INVOKER=true)' packages/database/supabase/migrations/*_sales-invoice-send-queued.sql
# Expected: 1
```

**Out of scope:** the `purchaseInvoices` view; `SALES_INVOICE_LIST_COLUMNS` (`invoicing.service.ts:425`): no list shows the new column; `ID_REF_COLUMNS` (the column holds no id).

## Task 2: Apply migration 1 and regenerate types and generated files

**Depends on:** Task 1
**Files:**

- Modify (generated): `packages/database/src/types.ts`, `packages/database/src/swagger-docs-schema.ts`, `packages/ee/src/workflows/catalog/events.generated.ts`, `packages/ee/src/workflows/catalog/labels.generated.ts`, `packages/jobs/manifests/schema.json`

**Steps:**

1. Run `pnpm db:migrate`. It applies the migration and regenerates the types and swagger.
2. If `pnpm db:migrate` fails on `searchSalesInvoices` or the view's row type, STOP and report — do not improvise.
3. Run `pnpm run generate:types`.
4. Run `pnpm exec turbo run typecheck --filter=@carbon/database`.
5. Run `pnpm run generate:workflow-catalog`.
6. Run `pnpm db:check:backups --stage`. It rewrites `packages/jobs/manifests/schema.json`.
7. Run `pnpm db:check:datasets`.

**Verify:**

```bash
grep -c "sendQueuedAt" packages/database/src/types.ts
# Expected: 5 or more (salesInvoice Row, Insert, Update; salesInvoices view; searchSalesInvoices)
pnpm exec turbo run typecheck --filter=@carbon/database
# Expected: "Tasks:    1 successful"
pnpm db:check:datasets
# Expected: exit 0
```

**Out of scope:** hand edits of any generated file.

## Task 3: Let the email path take a chosen contact and CC, and end the send queue

**Depends on:** Task 2
**Files:**

- Modify: `packages/jobs/src/invoicing/automate-invoice.ts` — `invoiceEmailCc` (409-432), `stampSendError` (445-464), `fileInvoicePdf` (551-645), `emailPostedInvoice` (707-716), `emailLockedInvoice` (719-875)
- Modify: `packages/jobs/src/invoicing/automate-invoice.test.ts` — `describe("invoiceEmailCc")` (line 11)
- Modify: `tests/integration/invoicing/automate-invoice.test.ts` — the `email()` helper (723-733), `invoiceOf` (255-260), 2 new tests
- Modify: `packages/database/src/sales-invoice-send.ts` — the doc comment at 39-43

**Steps:**

1. Write the unit tests first, in `describe("invoiceEmailCc")`:
   - "a chosen CC replaces the customer's and the company's default CC and the receivables mailbox"
   - "a chosen CC never repeats the recipient, and drops duplicates in any case"
2. Write the integration tests first, in `tests/integration/invoicing/automate-invoice.test.ts`:
   - "an email to a chosen contact and CC goes to both, files no PDF, and ends the send queue". Seed a second contact `chosen@buyer.com` for the customer, as the stored contact is seeded (about lines 210-225). Set `sendQueuedAt` on the posted invoice. Call `email()` with `recipient: { customerContactId, cc: ["cc@buyer.com"] }` and `file: false`. Assert `smtp.received` recipients are `[["chosen@buyer.com", "cc@buyer.com"]]`. Assert `invoiceOf(f)` matches `{ sentAt: expect.anything(), sentTo: "chosen@buyer.com, cc@buyer.com", sendError: null, sendQueuedAt: null }`. Assert `documentsOf(f)` has length 0.
   - "mail the server refuses ends the send queue and says it on the invoice". Set `sendQueuedAt`, set `smtp.refusal = "550 mailbox unavailable"`, call `email()`. Assert `sendError` contains `550 mailbox unavailable` and `sendQueuedAt` is null.
3. Add `sendQueuedAt` to the `invoiceOf` select.
4. Extend the `email()` helper with optional `recipient` and `file` arguments that it passes to `emailPostedInvoice`.
5. Run both test files. Expected: the new tests fail.
6. Add `chosen?: string[] | null` to the `invoiceEmailCc` args. When `chosen` is set, start from `chosen` only. Skip the defaults and `receivablesEmail`. Keep the trim, the case-insensitive dedupe and the rule that drops `to`.
7. Change `stampSendError` to write `{ sendError, sendQueuedAt: null }`.
8. Change the success stamp in `emailLockedInvoice` to write `{ sentAt: datetime.timestamp(), sentTo, sendError: null, sendQueuedAt: null }`.
9. Split `fileInvoicePdf`. Move the load and render (`loadSalesInvoiceDocument`, `renderSalesInvoicePdf`) into `async function renderInvoicePdf(args: { client: Client; companyId: string; companyGroupId: string; invoiceId: string }): Promise<{ document: SalesInvoiceDocument; pdf: Buffer }>`. `fileInvoicePdf` calls it, then uploads and records as now.
10. Change the signature:

```ts
export async function emailPostedInvoice(args: {
  client: Client;
  db: Kysely<KyselyDatabase>;
  companyId: string;
  invoiceId: string;
  /** The person's choice; absent = the invoice's stored contact and the default CC. */
  recipient?: { customerContactId: string; cc: string[] };
  /** False when the invoice's post already filed its PDF. Default true. */
  file?: boolean;
}): Promise<EmailOutcome>
```

11. Pass `recipient` and `file` through to `emailLockedInvoice`.
12. In `emailLockedInvoice`, read the contact `args.recipient?.customerContactId ?? invoice.data.invoiceCustomerContactId`. Keep the `companyId` scope on the read.
13. Pass `chosen: args.recipient?.cc ?? null` to `invoiceEmailCc`.
14. If `args.file === false`, call `renderInvoicePdf`. Otherwise call `fileInvoicePdf`.
15. Update the TSDoc of `emailPostedInvoice` for `recipient`, `file` and the cleared `sendQueuedAt`.
16. Reword the comment at `sales-invoice-send.ts:39-43`. Say that a sender stamps `sendQueuedAt` before the job takes the lock, and the job clears it.

**Verify:**

```bash
cd packages/jobs && pnpm exec vitest run src/invoicing/automate-invoice.test.ts
# Expected: all tests pass, including the 2 new invoiceEmailCc cases
pnpm --filter @carbon/tests integration integration/invoicing/automate-invoice.test.ts
# Expected: all tests pass, including the 2 new tests
pnpm exec turbo run typecheck --filter=@carbon/jobs
# Expected: "Tasks:    1 successful"
```

**Out of scope:** `sendLockedInvoiceViaStripe` and every Stripe path; `invoice-automate.ts`; `scheduled/recurring-billing.ts` (it keeps the default recipient and filing).

## Task 4: Add the `sales-invoice-email` job

**Depends on:** Task 3
**Files:**

- Create: `packages/jobs/src/inngest/functions/tasks/sales-invoice-email.ts`
- Modify: `packages/lib/src/events.ts` — a new `Events` key beside `"carbon/invoice.automate"` (1186-1200)
- Modify: `packages/lib/src/trigger.ts` — `taskToEvent` (13-65)
- Modify: `packages/jobs/src/inngest/functions/tasks/index.ts` — export (beside line 21)
- Modify: `packages/jobs/src/inngest/index.ts` — import (beside 132) and the `functions` array (beside 190)
- Copy from (precedent): `packages/jobs/src/inngest/functions/tasks/invoice-automate.ts`; `onFailure` in `packages/jobs/src/inngest/functions/tasks/assembly-plan.ts:46-55`

**Steps:**

1. Add to `Events` in `events.ts`:

```ts
"carbon/sales-invoice.email": {
  data: {
    companyId: string;
    invoiceId: string;
    /** The contact the person chose, not the invoice's stored contact. */
    customerContactId: string;
    /** Exactly the CC the person chose. */
    cc: string[];
  };
};
```

2. Add `"sales-invoice-email": "carbon/sales-invoice.email",` to `taskToEvent` in `trigger.ts`.
3. Run `pnpm --filter @carbon/checks license-headers -- packages/jobs/src/inngest/functions/tasks/sales-invoice-email.ts` after you create the file.
4. Write the function:

```ts
/**
 * Emails a posted invoice to the contact and CC a person chose (Post with
 * Email, or the invoice's Send). Stamps sent only after the mail server
 * accepts. The post already filed the PDF, so this files none.
 */
export const salesInvoiceEmailFunction = inngest.createFunction(
  {
    id: "sales-invoice-email",
    retries: 2,
    concurrency: { key: "event.data.invoiceId", limit: 1 },
    onFailure: async ({ event }) => {
      const { companyId, invoiceId } = event.data.event.data;
      // Every retry failed before a stamp: say so, or it reads "Sending…" forever.
    }
  },
  { event: "carbon/sales-invoice.email" },
  async ({ event, step }) => {
    const { companyId, invoiceId, customerContactId, cc } = event.data;
    const emailed = await step.run("email", () =>
      emailPostedInvoice({
        client: getCarbonServiceRole(),
        db: getJobDatabaseClient(),
        companyId,
        invoiceId,
        recipient: { customerContactId, cc },
        file: false
      })
    );
    return { emailed };
  }
);
```

5. In `onFailure`, update `salesInvoice` with `{ sendError: "Failed to send email", sendQueuedAt: null }`. Scope it by `id`, `companyId` and `sentAt IS NULL`. Read and log the `{ error }`.
6. Export it from `tasks/index.ts`.
7. Import it in `inngest/index.ts` and add it to `functions`.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=@carbon/jobs --filter=@carbon/lib
# Expected: "Tasks:    2 successful"
grep -n "salesInvoiceEmailFunction" packages/jobs/src/inngest/index.ts
# Expected: 2 lines (import and array entry)
```

**Out of scope:** `invoice-automate.ts` and its `resend` path; the `send-email` function.

## Task 5: Queue the email from Post with Email and from `sendSalesInvoice`

**Depends on:** Tasks 2, 4
**Files:**

- Modify: `apps/erp/app/modules/invoicing/invoicing.service.ts` — a new `queueSalesInvoiceEmail`; the Email branch of `fileAndSendPostedSalesInvoice` (7278-7347); `stampSendError` in it (7160-7174); unused imports
- Modify: `apps/erp/app/modules/invoicing/invoicing.server.ts` — `sendSalesInvoice` (599-645)
- Modify: `tests/integration/invoicing/invoice-post-operations.test.ts` — 4 new tests

**Steps:**

1. Write the tests first, in `invoice-post-operations.test.ts`. Seed a `contact` with an email and a `customerContact` for the invoice's customer, as `automate-invoice.test.ts` does (about lines 210-225).
   - "an Email post queues the send: the invoice reads Sending, not Emailed, and the email job gets the chosen contact and CC". Post with `notification: "Email"`, the contact and `cc: ["cc@buyer.com"]`. Assert the row has `sentAt: null`, `sendError: null` and a `sendQueuedAt` string. Assert `receivedEvents({ invoiceId, companyId })` holds one `carbon/sales-invoice.email` event with that contact and CC.
   - "a send the job runner refuses reads Not sent". Wrap the post in `refusingEvents({ invoiceId }, …)`. Assert `sendError` is `"Failed to send email"` and `sendQueuedAt` is null.
   - "a posted invoice never sent is sent to the chosen contact and CC". Post with `notification: "None"`, then call `sendSalesInvoice` with the contact and CC. Assert the event and `sendQueuedAt`.
   - "an invoice already emailed is refused a second send". Stamp `sentAt` with `seed`. Assert `sendSalesInvoice` returns a `rule` error.
2. Keep the test "a send that fails after the post keeps the invoice posted, stamps the error and warns" (line 245) as it is. The contact check stays before the queue.
3. Run the file. Expected: the 4 new tests fail.
4. Add the building block to `invoicing.service.ts`:

```ts
/**
 * Hands a posted invoice's email to the `sales-invoice-email` job and stamps
 * `sendQueuedAt`, so the invoice reads "Sending…" until the mail server answers.
 * Returns a warning for the person, or null when queued.
 */
export async function queueSalesInvoiceEmail(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    invoiceId: string;
    customerContactId: string;
    cc: string[];
  }
): Promise<string | null>
```

5. In its body, do these steps in order:
   1. Update `salesInvoice` with `{ sendQueuedAt: datetime.timestamp(), sendError: null }`. Scope it by `id`, `companyId` and `.is("sentAt", null)`. End with `.select("id")`.
   2. If the update errors, log it and return `"Failed to send email"`.
   3. If no row returns, return `"This invoice has already been sent"`.
   4. Call `trigger("sales-invoice-email", { companyId, invoiceId, customerContactId, cc })` in a `try`.
   5. If it throws, update the row with `{ sendQueuedAt: null, sendError: "Failed to send email" }`, log, and return `"Failed to send email"`.
   6. Return null.
6. In the Email branch of `fileAndSendPostedSalesInvoice`, keep the contact read and the `isEmailableContact` check.
7. Delete from that branch: the seller read, the `SalesInvoiceEmail` render, the signed URL, `trigger("send-email", …)` and `stampSent`.
8. Call `queueSalesInvoiceEmail(serviceRole, { companyId, invoiceId, customerContactId: args.customerContact, cc: args.cc ?? [] })`. Return its warning.
9. Keep the PDF filing above the branch for every mode. The job files none (`file: false`), so the invoice keeps one PDF.
10. Change this file's `stampSendError` to write `{ sendError, sendQueuedAt: null }`.
11. Remove the imports the branch no longer uses (`SalesInvoiceEmail`, `render`, `EMAIL_ATTACHMENT_URL_SECONDS`, `getUser` if unused). Run oxlint to find them.
12. Change `sendSalesInvoice` in `invoicing.server.ts`:
    - Input: `z.object({ invoiceId: z.string(), customerContact: z.string().optional(), cc: z.array(z.string()).optional() })`.
    - Keep the posted, Voided and `sentAt` checks.
    - If `customerContact` is set and `customerContactHasEmail(ctx.asSystem.supabase, customerContact, companyId)` is false, return `ctx.error("rule", "The contact has no email address")`.
    - If `customerContact` is set, call `service.queueSalesInvoiceEmail(ctx.asSystem.supabase, { companyId, invoiceId, customerContactId: customerContact, cc: cc ?? [] })`. A warning returns `ctx.error("rule", warning)`.
    - If `customerContact` is absent, keep `trigger("invoice-automate", { companyId, invoiceId, resend: true })`. API callers that send only `invoiceId` keep their behavior, Stripe included.
    - Rewrite the TSDoc: summary "Send a posted sales invoice that was not sent, or whose send failed". Add `@param customerContact` and `@param cc`. Keep `@mcp`.
13. If `customerContactHasEmail` is not importable from `~/modules/sales/sales.service` into `invoicing.server.ts`, STOP and report — do not improvise.

**Verify:**

```bash
pnpm --filter @carbon/tests integration integration/invoicing/invoice-post-operations.test.ts
# Expected: all tests pass, including the 4 new ones
pnpm run generate:mcp
# Expected: exit 0; the invoicing_sendSalesInvoice tool lists customerContact and cc
pnpm run lint
# Expected: no new error in invoicing.service.ts or invoicing.server.ts
```

**Out of scope:** the Stripe branch (7349-7389); `preflightStripeSend`; the `send-email` function and its other callers.

## Task 6: Decide an invoice's state in one pure function

**Depends on:** Task 2
**Files:**

- Modify: `apps/erp/app/modules/invoicing/invoicing.utils.ts`
- Modify: `apps/erp/app/modules/invoicing/invoicing.utils.test.ts`

**Steps:**

1. Write the tests first, with one fixture builder `invoice({ ...overrides })`. The base is `{ status: "Submitted", postingDate: "2026-12-01", automationHoldReason: null, sentAt: null, sentTo: null, sendError: null, sendQueuedAt: null }`.
2. Cover these rules, one `it` each:

| Input | `salesInvoiceState` | `salesInvoiceSendState` | `canSendSalesInvoice` |
|---|---|---|---|
| `status: "Draft"`, `postingDate: null` | Draft | null | false |
| Draft with `automationHoldReason` | Needs Review | null | false |
| `status: "Voided"` with `sentAt` | Voided | null | false |
| posted, nothing else | Posted | Unsent | true |
| posted, `sendQueuedAt` | Sending | Sending | false |
| posted, `sendError` | Not sent | Not sent | true |
| posted, `sentAt` | Emailed | Emailed | false |
| posted, `sentAt`, `sentTo: "Stripe"` | Sent via Stripe | Sent via Stripe | false |
| posted, `sentAt` and `sendError` and `sendQueuedAt` | Emailed | Emailed | false |
| posted, `sendQueuedAt` and `sendError` | Sending | Sending | false |
| `status: "Paid"`, `sentAt` | Emailed | Emailed | false |

3. Run the test file. Expected: it fails.
4. Add to `invoicing.utils.ts`:

```ts
/** The columns that say whether an invoice went out. */
export type SalesInvoiceSendFields = {
  status: string | null;
  postingDate: string | null;
  automationHoldReason: string | null;
  sentAt: string | null;
  sentTo: string | null;
  sendError: string | null;
  sendQueuedAt: string | null;
};

export type SalesInvoiceSendState =
  | "Emailed" | "Sent via Stripe" | "Sending" | "Not sent" | "Unsent";

/** How a posted invoice's send stands; null before the post and once voided. */
export function salesInvoiceSendState(invoice: SalesInvoiceSendFields): SalesInvoiceSendState | null;

export type SalesInvoiceState =
  | "Draft" | "Needs Review" | "Posted" | "Voided"
  | Exclude<SalesInvoiceSendState, "Unsent">;

/** The one label a billing period shows for its invoice. */
export function salesInvoiceState(invoice: SalesInvoiceSendFields): SalesInvoiceState;

/** A posted invoice not yet emailed and not sending can be sent. */
export function canSendSalesInvoice(invoice: SalesInvoiceSendFields): boolean;
```

5. Implement the precedence: Voided, then not posted (Needs Review when Draft with a hold, else Draft), then `sentAt`, then `sendQueuedAt`, then `sendError`, then Unsent (shown as Posted).
6. "Posted" means `postingDate !== null`, as the header reads it today (`SalesInvoiceHeader.tsx:150`).

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/invoicing/invoicing.utils.test.ts
# Expected: all tests pass, the 11 new cases included
```

**Out of scope:** the `needsReview` view column; `SalesInvoicesTable.tsx`.

## Task 7: Show Sending…, Emailed and Not sent in the invoice header

**Depends on:** Task 6
**Files:**

- Create: `apps/erp/app/modules/invoicing/ui/SalesInvoice/SalesInvoiceStateBadge.tsx`
- Modify: `apps/erp/app/modules/invoicing/ui/SalesInvoice/SalesInvoiceHeader.tsx` — 159-168 and the badges at 351-365
- Copy from (precedent): `apps/erp/app/modules/invoicing/ui/SalesInvoice/SalesInvoiceStatus.tsx`; the badge block `SalesInvoiceHeader.tsx:343-365`

**Steps:**

1. Create the component and write its SPDX header with the license-headers command.
2. Write `SalesInvoiceStateBadge({ state, tooltip }: { state: SalesInvoiceState; tooltip?: string | null })`. It renders `Status` from `@carbon/react`.
3. Map each state to one color and one `<Trans>` label in a `switch`:

| State | Color | Label |
|---|---|---|
| Draft | gray | Draft |
| Needs Review | orange | Needs Review |
| Posted | blue | Posted |
| Sending | yellow | Sending… |
| Emailed | green | Emailed |
| Sent via Stripe | green | Sent via Stripe |
| Not sent | red | Not sent |
| Voided | red | Voided |

4. In the header, replace `showEmailed`, `sentViaStripe` and `showNotSent` with `const sendState = salesInvoiceSendState(salesInvoice)`.
5. Render `SalesInvoiceStateBadge` when `sendState` is set and is not `"Unsent"`.
6. Keep the tooltips: Emailed `` t`To ${sentTo} on ${sentDate}` ``, Sent via Stripe `` t`On ${sentDate}` ``, Not sent `salesInvoice.sendError`. Sending has none.
7. Keep the invoice status badge (`SalesInvoiceStatus`), the Needs Review hold badge and the Stripe link as they are.
8. Change the Send button's gate from `showNotSent` to `sendState === "Not sent"`. Task 9 replaces it.

**Verify:**

```bash
grep -n "showNotSent\|showEmailed" apps/erp/app/modules/invoicing/ui/SalesInvoice/SalesInvoiceHeader.tsx
# Expected: no output
pnpm run lint
# Expected: no new error in the two files
```

**Out of scope:** the invoice list (`SalesInvoicesTable.tsx`); the Post button.

## Task 8: Let the Send route take a contact and CC

**Depends on:** Task 5
**Files:**

- Modify: `apps/erp/app/modules/invoicing/invoicing.models.ts` — a new validator below `salesInvoicePostValidator` (305-352)
- Modify: `apps/erp/app/routes/x+/sales-invoice+/$invoiceId.send.tsx`
- Copy from (precedent): `apps/erp/app/routes/x+/sales-invoice+/$invoiceId.post.tsx:11-26`

**Steps:**

1. Add the validator:

```ts
/** The invoice's Send dialog: the contact to email and who else gets a copy. */
export const salesInvoiceSendValidator = z.object({
  customerContact: zfd.text(z.string({ error: "Customer contact is required" })),
  cc: z.array(z.string()).optional()
});
```

2. Change the action to `validator(salesInvoiceSendValidator).request(args, { params: ["invoiceId"] })`.
3. Return `input.invalid` when it is set.
4. Call `api.invoicing.sendSalesInvoice({ invoiceId: input.params.invoiceId, customerContact: input.data.customerContact, cc: input.data.cc })`.
5. Rewrite the action's TSDoc: "Sends a posted invoice to the contact and CC chosen in the Send dialog."

**Verify:**

```bash
grep -n "salesInvoiceSendValidator" apps/erp/app/routes/x+/sales-invoice+/\$invoiceId.send.tsx apps/erp/app/modules/invoicing/invoicing.models.ts
# Expected: 2 or more lines (import and use, definition)
```

**Out of scope:** `salesInvoicePostValidator` (the post's MCP and API contract stays as it is).

## Task 9: Add the Send dialog and offer Send on every posted, unsent invoice

**Depends on:** Tasks 7, 8
**Files:**

- Create: `apps/erp/app/modules/invoicing/ui/SalesInvoice/SalesInvoiceSendModal.tsx`
- Modify: `apps/erp/app/modules/invoicing/ui/SalesInvoice/SalesInvoiceHeader.tsx` — the Send button (479-502), the `sendFetcher` (156-158), the modal render beside `SalesInvoicePostModal` (580-592)
- Copy from (precedent): `apps/erp/app/modules/invoicing/ui/SalesInvoice/SalesInvoicePostModal.tsx` — `CustomerContact` (682-696), `EmailRecipients` CC (723-730), `canEmail` (492-494), Submit (738-748); dialog shell and body: `apps/erp/app/components/Modals/ConfirmDelete/ConfirmDelete.tsx`

**Steps:**

1. Create the file and write its SPDX header with the license-headers command.
2. Write a thin shell `SalesInvoiceSendModal({ open, onClose, invoiceId, customerId, customerContactId, defaultCc })`. Keep hooks in a body component inside `ModalContent`.
3. In the body, use `useAction<typeof action>` (`@carbon/query`) on the send route. On success, toast `` t`Sending invoice` `` and call `onClose`.
4. Render `ValidatedForm` with `validator={salesInvoiceSendValidator}`, `method="post"`, `action={path.to.salesInvoiceSend(invoiceId)}` and the action's fetcher.
5. Set `defaultValues={{ customerContact: customerContactId ?? undefined, cc: defaultCc }}`.
6. Render `CustomerContact name="customerContact"` with `customer={customerId ?? undefined}`, `warnIfNoEmail` and `onMissingEmailChange`.
7. Render `EmailRecipients name="cc" label={t\`CC\`} type="employee" customerId={customerId ?? undefined}`.
8. Disable `Submit` while the fetcher is busy or the contact has no email. Label it `<Trans>Send</Trans>`. Title the modal `<Trans>Send invoice</Trans>`.
9. In the header, add `const sendDisclosure = useDisclosure()`.
10. Read `canEmail` as `SalesInvoicePostModal.tsx:492-494` does.
11. Show the Send button when `canSendSalesInvoice(salesInvoice) && canEmail`. Its click opens the dialog. Keep the `invoicing.salesInvoices: Edit` disable.
12. Delete the header's `sendFetcher`. The dialog owns the submit.
13. Render `<SalesInvoiceSendModal open={sendDisclosure.isOpen} onClose={sendDisclosure.onClose} … />` always, beside `SalesInvoicePostModal`. Pass the same `customerId`, `customerContactId` and `defaultCc` props.
14. Add no test id: no browser test uses one yet (`unused-test-id`).

**Verify:**

```bash
pnpm run lint
# Expected: no new error; no-unmounting-dialog and no-unguarded-submit stay clean
pnpm --filter @carbon/checks license-headers --check
# Expected: exit 0
```

**Out of scope:** a Stripe choice in the dialog; the Post dialog.

## Task 10: Make the Post dialog's Send Via not clearable

**Depends on:** none
**Files:**

- Modify: `apps/erp/app/modules/invoicing/ui/SalesInvoice/SalesInvoicePostModal.tsx` — the Send Via `SelectControlled` (648-680)

**Steps:**

1. Add `isOptional={false}` to the `SelectControlled name="notification"`. The prop exists (`packages/form/src/components/SelectControlled.tsx:28, 51`) and turns off `isClearable` (line 99).
2. Keep `notification: z.enum([...]).optional()` in the validator. The post's MCP and API contract stays as it is.
3. If `SelectControlled` has no `isOptional` prop, STOP and report — do not improvise.

**Verify:**

```bash
grep -n "isOptional={false}" apps/erp/app/modules/invoicing/ui/SalesInvoice/SalesInvoicePostModal.tsx
# Expected: 1 line, inside the Send Via select
```

**Out of scope:** `salesInvoicePostValidator`; the `SelectControlled` component.

## Task 11: Compute the email summary from the printed values

**Depends on:** none
**Files:**

- Create: `packages/documents/src/pdf/salesInvoiceSummary.ts`
- Create: `packages/documents/src/pdf/salesInvoiceSummary.test.ts`
- Modify: `packages/documents/src/pdf/SalesInvoicePDF.tsx` — the vars build (84-110)
- Modify: `packages/documents/src/pdf/index.ts` — export the new function and type
- Copy from (precedent): `buildSalesInvoiceVars` (`packages/documents/src/pdf/blocks/vars.ts:32-149`); `documentValues` (`packages/documents/src/template/values.ts:37-54`)

**Steps:**

1. Create both files and write their SPDX headers with the license-headers command.
2. Write the tests first. Start from `SAMPLE_SALES_INVOICE` (`packages/documents/src/pdf/samples.ts`), locale `en-US`.
   - "sums 2 lines of 650.00 at 20% tax to a subtotal of 1,300.00, tax 260.00 and total 1,560.00". Replace the lines with 2 lines of quantity 1 at 650.00, `taxPercent: 0.2`, no discount, no add-ons, no shipping. Worked example: 2 × 650.00 = 1,300.00; 1,300.00 × 0.2 = 260.00; 1,300.00 + 260.00 = 1,560.00. Assert `toEqual` on the money fields, with `discount`, `addOns` and `shipping` as `""`.
   - "prints the due date a document edit changed". Pass a `template` whose `settings.valueEdits.document` is `{ "invoice.dateDue": "Jan 15, 2027" }`. Assert `dateDue` is `"Jan 15, 2027"`.
3. Run `cd packages/documents && pnpm exec vitest run src/pdf/salesInvoiceSummary.test.ts`. Expected: it fails.
4. Write the module:

```ts
/** What the invoice email shows: the same strings the PDF prints, after its edits. */
export type SalesInvoiceEmailSummary = {
  invoiceNumber: string;
  dateIssued: string;
  dateDue: string;
  paymentTerms: string;
  subtotal: string;
  discount: string;
  addOns: string;
  shipping: string;
  tax: string;
  total: string;
};

/** The input of `buildSalesInvoiceVars`, as the PDF derives it from its props. */
export function salesInvoiceVarsInput(props: SalesInvoiceVarsProps): Parameters<typeof buildSalesInvoiceVars>[0];

/** The email's label/value values: the PDF's document vars with its value edits applied. */
export function salesInvoiceEmailSummary(props: SalesInvoiceVarsProps): SalesInvoiceEmailSummary;
```

5. Type `SalesInvoiceVarsProps` as the props `SalesInvoicePDF` takes, picked to the fields the vars read. Include `template`, `locale` and `currencyDecimals`.
6. In `salesInvoiceVarsInput`, derive `currencyCode` and `numberFormatter` exactly as `SalesInvoicePDF.tsx:84-85` does.
7. In `salesInvoiceEmailSummary`, call `documentValues(resolveTemplate("salesInvoice", props.template).settings.valueEdits).document(buildSalesInvoiceVars(salesInvoiceVarsInput(props)))`. Map `invoice.number`, `invoice.dateIssued`, `invoice.dateDue`, `invoice.paymentTerms`, `invoice.subtotal`, `invoice.discount`, `invoice.addOns`, `invoice.shipping`, `invoice.tax` and `invoice.total`.
8. Change `SalesInvoicePDF.tsx` to build its vars with `buildSalesInvoiceVars(salesInvoiceVarsInput(props))`. One input build then serves the PDF and the email.
9. Export `salesInvoiceEmailSummary` and the type `SalesInvoiceEmailSummary` from `packages/documents/src/pdf/index.ts`.

**Verify:**

```bash
cd packages/documents && pnpm exec vitest run src/pdf/salesInvoiceSummary.test.ts src/pdf/preview-documents.test.ts
# Expected: all tests pass; no snapshot changes (the PDF prints the same words)
pnpm exec turbo run typecheck --filter=@carbon/documents
# Expected: "Tasks:    1 successful"
```

**Out of scope:** `buildSalesInvoiceVars` itself; the PDF's line table; the sales order and purchase order emails.

## Task 12: Rewrite the invoice email as the summary card

**Depends on:** Tasks 5, 11
**Files:**

- Modify: `packages/documents/src/email/SalesInvoiceEmail.tsx` — the whole template
- Modify: `packages/documents/src/email/previews/SalesInvoiceEmail.tsx` — the fixture
- Modify: `packages/lib/src/sales-invoice-document.server.tsx` — the `SalesInvoiceDocument.email` type (40-45) and the `email` build (359-367)
- Copy from (precedent): `packages/documents/src/email/ServiceJobEstimateEmail.tsx` and its preview `packages/documents/src/email/previews/ServiceJobEstimateEmail.tsx`; rule `.claude/rules/email-design.md`

**Steps:**

1. Change the props to `interface SalesInvoiceEmailProps extends Email { summary: SalesInvoiceEmailSummary }`. `Email` keeps `company`, `recipient`, `sender` and `locale`.
2. Copy the card from `ServiceJobEstimateEmail.tsx`: `EmailThemeProvider` with a `Preview` and `notificationStyles`, the `nf-body` body, the 560px `nf-card`, `<Logo />`, the eyebrow and the heading.
3. Set the `Preview` to "Invoice {number} from {company}". Set the eyebrow to "Invoice" and the heading to "Invoice {number}".
4. Greet "Hi {recipient.firstName}," only when the recipient has a first name.
5. Write one sentence: "Invoice {number} from {company} is attached. Reply to this email with any question."
6. Put the label/value rows in the `nf-callout` box, in this order: Invoice, Invoice Date, Due Date, Payment Terms, Subtotal, Discount, Add-ons, Shipping, Tax, Total.
7. Leave out each row whose value is `""`. With no discount, add-ons, shipping or tax, the card shows Subtotal and Total only.
8. Use a single column of rows. Use no line table and no `DocumentCard`.
9. Do not set an inline `backgroundColor` on the callout (`email-design.md:37`). The precedent does: do not copy that part.
10. Add no `Button` and no fallback link. The Email path has no customer URL. Say why in the TSDoc, as `ServiceJobEstimateEmail.tsx:27-30` does.
11. Sign with `sender.firstName` (the company name the job passes).
12. In `sales-invoice-document.server.tsx`, set `email: { company: emailCompany, summary: salesInvoiceEmailSummary(pdfProps) }`. Import it from `@carbon/documents/pdf`.
13. Change the `email` type to `Omit<SalesInvoiceEmailProps, "recipient" | "sender" | "locale">` of the new props.
14. Leave `packages/jobs/src/invoicing/automate-invoice.ts` as it is. It spreads `document.email` and renders `html` and `text` from the same template.
15. Rewrite the preview fixture with sample strings: "Acme Manufacturing", "INV-000123", subtotal "1,300.00", tax "260.00", total "1,560.00", recipient "John".

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=@carbon/documents --filter=@carbon/lib --filter=@carbon/jobs
# Expected: "Tasks:    3 successful"
cd packages/documents && pnpm exec vitest run src/email
# Expected: the auth and theme tests pass
grep -n "getLineTotal\|DocumentCard" packages/documents/src/email/SalesInvoiceEmail.tsx
# Expected: no output
```

**Out of scope:** `SalesOrderEmail`, `PurchaseOrderEmail`, `QuoteEmail` (follow-ups); the PDF.

## Task 13: Show the invoice state on each billing period

**Depends on:** Tasks 2, 6, 7
**Files:**

- Modify: `apps/erp/app/routes/x+/rental-agreement+/$id.tsx` — the invoice line select (118-127) and the `invoiceLinks` build (174-182)
- Modify: `apps/erp/app/modules/sales/ui/Rentals/types.ts` — `RentalInvoiceLinks` (54-62)
- Modify: `apps/erp/app/modules/sales/ui/Rentals/RentalBillingPeriods.tsx` — the Billed On cell (145-181)
- Copy from (precedent): the badge use in `SalesInvoiceHeader.tsx` after Task 7

**Steps:**

1. Widen the embed to `salesInvoice!salesInvoiceLine_invoiceId_fkey(id, invoiceId, status, postingDate, automationHoldReason, sentAt, sentTo, sendError, sendQueuedAt)`.
2. Add `postingDate`, `sentAt`, `sentTo`, `sendError` and `sendQueuedAt` (each `string | null`) to `RentalInvoiceLinks`.
3. Copy the 5 fields in the `invoiceLinks` build.
4. In the Billed On cell, beside the invoice number, render `<SalesInvoiceStateBadge state={salesInvoiceState(invoice)} tooltip={…} />`.
5. Set the tooltip: the hold reason for Needs Review, `sendError` for Not sent, none otherwise.
6. Delete the cell's own Draft-and-hold "Needs Review" `Badge`. The state now covers it.
7. Keep the period's own status column ("Invoiced") as it is.
8. Keep the memo branch (169-178) as it is.

**Verify:**

```bash
grep -n "sendQueuedAt" apps/erp/app/routes/x+/rental-agreement+/\$id.tsx apps/erp/app/modules/sales/ui/Rentals/types.ts
# Expected: 3 or more lines
pnpm run lint
# Expected: no new error in the 3 files
```

**Out of scope:** `RentalAgreementCharges.tsx` and `ContractInvoices.tsx` (they keep their own badge).

## Task 14: Add `rentalAgreementInvoice` to the `documentEdit` CHECK and add its cleanup trigger

**Depends on:** none (run it after Task 13, in the fix order)
**Files:**

- Create: `packages/database/supabase/migrations/<timestamp>_rental-agreement-invoice-document-edit.sql` (made by the command in step 1)
- Copy from (precedent): `packages/database/supabase/migrations/20261204063604_production-record-document-edit.sql`

**Steps:**

1. Run `pnpm db:migrate:new rental-agreement-invoice-document-edit`.
2. Write this SQL:

```sql
-- A rental agreement can carry one edit of how the invoices it drafts print.
-- documentEdit has no foreign key, so this CHECK names every document type.
SET lock_timeout = '5s';

ALTER TABLE "documentEdit" DROP CONSTRAINT IF EXISTS "documentEdit_documentType_check";
ALTER TABLE "documentEdit" ADD CONSTRAINT "documentEdit_documentType_check" CHECK ("documentType" IN (
  'purchaseOrder', 'purchaseReturnOrder', 'purchasingRfq', 'quote',
  'salesOrder', 'salesReturnOrder', 'salesInvoice', 'packingSlip',
  'stockTransfer', 'jobTraveler', 'issue', 'productionRecord',
  'rentalAgreementInvoice'
));

-- The edit goes with its agreement. Its own trigger name keeps
-- "delete_document_edit" to one trigger per printed record's table.
DROP TRIGGER IF EXISTS "delete_rental_agreement_invoice_document_edit" ON "rentalAgreement";
CREATE TRIGGER "delete_rental_agreement_invoice_document_edit" AFTER DELETE ON "rentalAgreement"
  FOR EACH ROW EXECUTE FUNCTION public.delete_document_edit('rentalAgreementInvoice');

RESET lock_timeout;
```

3. If a migration newer than `20261204063604` redefines `documentEdit_documentType_check`, STOP and report — do not improvise. Check with `grep -ln documentEdit_documentType_check packages/database/supabase/migrations/*.sql`.

**Verify:**

```bash
git fetch origin main && pnpm --filter @carbon/checks migration-order
# Expected: exit 0
grep -c "'rentalAgreementInvoice'" packages/database/supabase/migrations/*_rental-agreement-invoice-document-edit.sql
# Expected: 2
```

**Out of scope:** the `delete_document_edit` function; the 11 existing triggers.

## Task 15: Apply migration 14 and regenerate types

**Depends on:** Task 14
**Files:**

- Modify (generated): `packages/database/src/types.ts`, `packages/database/src/swagger-docs-schema.ts`

**Steps:**

1. Run `pnpm db:migrate`.
2. Run `pnpm run generate:types`.
3. Run `pnpm exec turbo run typecheck --filter=@carbon/database`.
4. Run `pnpm db:check:datasets`.
5. Run `pnpm db:check:backups`.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=@carbon/database
# Expected: "Tasks:    1 successful"
pnpm db:check:backups
# Expected: exit 0
```

**Out of scope:** `ID_REF_COLUMNS`: `documentEdit.documentId` is listed (`packages/jobs/src/backups/id-refs.ts:55`), and a restore rewrites row keys for every type (`rewriteDocumentEditRowKeys`).

## Task 16: Let Rental Agreements View read the agreement's edit

**Depends on:** Task 15
**Files:**

- Modify: `packages/database/src/authz/manifest.ts` — `documentEditReader` (105-149)
- Create: `packages/database/supabase/migrations/<timestamp>_rental-agreement-invoice-document-edit-reads.sql` (generated)
- Modify: `tests/integration/sql/document-edit-authz.test.sql`
- Copy from (precedent): the `productionRecord` branch (`manifest.ts:144-147`); the page key reader `inCompany("companyId", "settings.apiKeys_view")` (`manifest.ts:169`)

**Steps:**

1. Write the SQL test first, in `document-edit-authz.test.sql`:
   1. Declare 2 users: `rentals` and `quotes`.
   2. Insert their `user` and `userToCompany` rows for `company_a`.
   3. Insert page grants: `(company_a, rentals, 'Sales', 'sales.rentalAgreements', 'View', 'system')` and `(company_a, quotes, 'Sales', 'sales.quotes', 'View', 'system')` into `permission ("companyId", "userId", module, page, level, "createdBy")`.
   4. Insert the fixture row `(company_a, 'rentalAgreementInvoice', 'agreement', 'system')`.
   5. Assert `rentals` reads 1 `rentalAgreementInvoice` edit.
   6. Assert `quotes` reads 0 `rentalAgreementInvoice` edits.
   7. Assert `invoicing` reads 0 `rentalAgreementInvoice` edits.
   8. Assert `sales` (Sales module at Edit) reads 1 `rentalAgreementInvoice` edit.
2. Keep the `n <> 11` trigger count (lines 103-107) as it is. The new trigger has its own name.
3. Add the branch to `documentEditReader`:

```ts
  and(
    where<"documentEdit">((eb) =>
      eb("documentType", "=", "rentalAgreementInvoice")
    ),
    inCompany("companyId", "sales.rentalAgreements_view")
  )
```

4. If `"sales.rentalAgreements_view"` is not a valid `PermissionKey`, STOP and report — do not improvise.
5. Run `pnpm db:migrate`. It runs `authz sync` last.
6. Run `pnpm --filter @carbon/database authz migration rental-agreement-invoice-document-edit-reads`.
7. Do not edit the generated migration.

**Verify:**

```bash
pnpm exec oxnode scripts/run-local-accounting-check.ts psql -X -v ON_ERROR_STOP=1 -f tests/integration/sql/document-edit-authz.test.sql
# Expected: exit 0, no RAISE EXCEPTION
cd packages/database && pnpm exec vitest run src/authz/migration.test.ts src/authz/rules.test.ts
# Expected: all tests pass
```

**Out of scope:** write policies (no role writes `documentEdit`); other readers.

## Task 17: Map each edit type to its template type

**Depends on:** none
**Files:**

- Modify: `packages/documents/src/template/edit.ts` — `DOCUMENT_EDIT_TYPES` (105-118), a new map and function, `editToPrint` (514-545)
- Modify: `packages/documents/src/template/edit.test.ts` — the `it.each` at 109-131, a new `describe`
- Modify: `packages/lib/src/document-edit.server.ts` — `getDocumentEdit` (29-58), `getCompanyTemplate` (61-82)

**Steps:**

1. Write the tests first, in `edit.test.ts`:
   - `describe("documentEditTemplateType")`: "prints a rental agreement's invoice edit with the sales invoice template" (expects `"salesInvoice"`).
   - `it.each` over every other edit type: "prints a %s edit with its own template".
2. Change the `it.each` at 109: filter out `"rentalAgreementInvoice"` too. Call `resolveTemplate(documentEditTemplateType(type), null)`.
3. Run `cd packages/documents && pnpm exec vitest run src/template/edit.test.ts`. Expected: it fails.
4. Add `"rentalAgreementInvoice"` to the end of `DOCUMENT_EDIT_TYPES`. Drop `satisfies readonly DocumentTemplateType[]`.
5. Add the map and the function:

```ts
/** The template each edit prints with. A rental agreement's edit prints its invoices. */
const DOCUMENT_EDIT_TEMPLATE_TYPES: Record<DocumentEditType, DocumentTemplateType> = {
  purchaseOrder: "purchaseOrder",
  purchaseReturnOrder: "purchaseReturnOrder",
  purchasingRfq: "purchasingRfq",
  quote: "quote",
  salesOrder: "salesOrder",
  salesReturnOrder: "salesReturnOrder",
  salesInvoice: "salesInvoice",
  packingSlip: "packingSlip",
  stockTransfer: "stockTransfer",
  jobTraveler: "jobTraveler",
  issue: "issue",
  productionRecord: "productionRecord",
  rentalAgreementInvoice: "salesInvoice"
};

/** The template type an edit type prints with. */
export function documentEditTemplateType(type: DocumentEditType): DocumentTemplateType {
  return DOCUMENT_EDIT_TEMPLATE_TYPES[type];
}
```

6. In `editToPrint`, pass `documentEditTemplateType(documentType)` to `diffDocumentEdit` and `validateDocumentEdit`.
7. In `getDocumentEdit`, call `withoutLockedValues(documentEditTemplateType(args.documentType), parsed.data)`. Keep the read by the edit type.
8. In `getCompanyTemplate`, set `const templateType = documentEditTemplateType(args.documentType)`. Use it in `.eq("documentType", …)`, `toDocumentTemplate` and `resolveTemplate`.
9. Leave `getPrintedTemplate` as it is. It reads the edit by the edit type and the template through `getCompanyTemplate`.

**Verify:**

```bash
cd packages/documents && pnpm exec vitest run src/template
# Expected: all tests pass
pnpm exec turbo run typecheck --filter=@carbon/documents --filter=@carbon/lib
# Expected: "Tasks:    2 successful"
```

**Out of scope:** `documentTemplateTypeSchema` (no new template type); `DEFAULT_TEMPLATES`; merge fields.

## Task 18: Register the agreement edit record in the ERP

**Depends on:** Tasks 15, 17
**Files:**

- Modify: `packages/database/src/lifecycle/rentalAgreement.ts` — add `sets`
- Modify: `apps/erp/app/modules/sales/sales.models.ts` — `isRentalAgreementLocked`
- Modify: `apps/erp/app/modules/settings/settings.utils.ts` — the `table` union (47-58), `DOCUMENT_EDIT_RECORDS` (88-197)
- Modify: `apps/erp/app/modules/settings/settings.server.ts` — `getDocumentEditor` (2077-2155), `saveDocumentEdit` (2164-2237)
- Modify: `apps/erp/app/components/DocumentEditModalContent.tsx` — line 109
- Modify: `apps/erp/app/modules/settings/settings.utils.document-edit.test.ts`
- Copy from (precedent): `sets.locked` in `packages/database/src/lifecycle/salesInvoice.ts:45`; `isSalesInvoiceLocked` (`apps/erp/app/modules/invoicing/invoicing.models.ts:95-99`)

**Steps:**

1. Write the tests first, in `settings.utils.document-edit.test.ts`:
   - Add `rentalAgreementInvoice: { "sales.rentalAgreements": "Edit" }` to the expected map of "asks Edit on the page that owns each document's record".
   - Add "locks a rental agreement's invoice edit once the agreement is Closed or Cancelled": `isLocked` is false for Draft and Active, true for Closed and Cancelled.
2. Run `cd apps/erp && pnpm exec vitest run app/modules/settings/settings.utils.document-edit.test.ts`. Expected: it fails.
3. Add `sets: { locked: ["Closed", "Cancelled"] }` to `rentalAgreementStatus`.
4. Add to `sales.models.ts`:

```ts
/** A Closed or Cancelled agreement's invoice edit is read-only. */
export function isRentalAgreementLocked(status: string | null | undefined): boolean {
  return rentalAgreementStatus.is("locked", status);
}
```

5. Add `"rentalAgreement"` to the `DocumentEditRecord.table` union.
6. Add the entry:

```ts
  // One edit per agreement: every invoice it drafts afterwards starts from it.
  // The agreement's notes are internal text, so its edit has no Notes column.
  rentalAgreementInvoice: {
    table: "rentalAgreement",
    readableId: "rentalAgreementId",
    isLocked: isRentalAgreementLocked,
    notesColumn: null
  }
```

7. In `getDocumentEditor`, set `const templateType = documentEditTemplateType(documentType)`.
8. Use `templateType` for `DOCUMENT_TERMS_FIELD[…]`, `getCustomFieldsSchemas({ table: … })` and `customFieldNames(…, …)`.
9. In `saveDocumentEdit`, pass `documentEditTemplateType(documentType)` to `diffDocumentEdit` and `validateDocumentEdit`.
10. In `DocumentEditModalContent.tsx`, pass `documentType={documentEditTemplateType(documentType)}` to `DocumentTemplateProvider`.
11. Keep the casts `record.table as "purchaseOrder"` in `settings.service.ts` (10412, 10503, 10548). `rentalAgreement` has `status` and `rentalAgreementId`.
12. If `pageOfTable("rentalAgreement")` is not `"sales.rentalAgreements"`, STOP and report — do not improvise.
13. The `renderDocumentWithEdit` switch has no `rentalAgreementInvoice` case yet. Task 20 adds it.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/settings/settings.utils.document-edit.test.ts
# Expected: all tests pass
cd packages/database && pnpm exec vitest run src/lifecycle/lifecycle.test.ts
# Expected: all tests pass
```

**Out of scope:** `buildPreviewProps` and `LIST_CONFIG` (the Settings template preview).

## Task 19: Rewrite the agreement's wording onto an invoice's rent lines

**Depends on:** none
**Files:**

- Modify: `apps/erp/app/modules/sales/sales.utils.ts`
- Modify: `apps/erp/app/modules/sales/sales.utils.test.ts`

**Steps:**

1. Write the tests first, `describe("rentalInvoiceValueEdits")`, with one fixture builder:
   - "puts Unit A's wording on each of its rent lines, with each line's own period below". 2 rent lines of unit A, descriptions "Nov 1, 2026 – Nov 30, 2026 · 30 days · Month rate — Unit A SN-1001" and "Dec 1, 2026 – Dec 31, 2026 · 31 days · Month rate — Unit A SN-1001". Saved row `line:unitA` is `{ "line.description": "Monthly rental, includes servicing" }`. Expect `rows` `line:<id1>` = `{ "line.description": "Monthly rental, includes servicing", "line.details": "Nov 1, 2026 – …" }` and the same for `line:<id2>` with its December text.
   - "gives a unit with no saved wording nothing".
   - "gives a charge line nothing, even on a unit with wording" (`rentalLineType: "Charge"`).
   - "keeps the document's own values as they are".
   - "writes no rows when the agreement has no value edits".
2. Run `cd apps/erp && pnpm exec vitest run app/modules/sales/sales.utils.test.ts`. Expected: it fails.
3. Add:

```ts
/** One drafted invoice line, as the agreement's edit needs it. */
export type RentalInvoiceEditLine = {
  /** The invoice line's id: the key of its row in the invoice's edit. */
  id: string;
  rentalAgreementLineId: string | null;
  rentalLineType: Database["public"]["Enums"]["rentalInvoiceLineType"] | null;
  /** Carbon's text for the line: a rent line's period. */
  description: string;
};

/**
 * The agreement edit's values as one drafted invoice prints them: a rent line
 * of a unit with saved wording prints the wording, its period below.
 */
export function rentalInvoiceValueEdits(
  edits: ValueEdits | undefined,
  lines: RentalInvoiceEditLine[]
): ValueEdits
```

4. Import `ValueEdits` as a type from `@carbon/documents/template`.
5. Rules: copy `edits.document` as it is.
6. For each line with `rentalLineType === "Rent"`, read `edits.rows["line:" + rentalAgreementLineId]`.
7. If that row has a `"line.description"` key, write `rows["line:" + id] = { ...savedRow, "line.details": description }`.
8. Write no row for any other line.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/sales/sales.utils.test.ts
# Expected: all tests pass, the 5 new cases included
```

**Out of scope:** `rewriteValueEditRowKeys` (it maps one id to one id; a unit maps to many lines).

## Task 20: Print the editor's sample invoice and the Next Invoice preview with the agreement edit

**Depends on:** Tasks 18, 19
**Files:**

- Modify: `packages/lib/src/sales-invoice-document.server.tsx` — `loadUnsavedSalesInvoiceDocument` (406-633)
- Modify: `apps/erp/app/modules/sales/sales.service.ts` — a new `getRentalAgreementSampleInvoiceLines`, beside `pendingRentalPeriods` (17305-17341)
- Modify: `apps/erp/app/modules/sales/sales.pdf.tsx` — a new `renderRentalInvoicePreviewPdf`
- Modify: `apps/erp/app/routes/file+/rental-agreement+/$id.next-invoice[.]pdf.tsx`
- Modify: `apps/erp/app/modules/settings/document-edit.pdf.tsx` — a new case in `renderDocumentWithEdit` (128-274)
- Create: `tests/integration/sales/rental-agreement-invoice-edit.test.ts`
- Copy from (precedent): the next-invoice route's body (22-103); the `productionRecord` case (`document-edit.pdf.tsx:255-272`)

**Steps:**

1. Create the test file and write its SPDX header with the license-headers command.
2. Write the test first: "the sample invoice has one rent line per unit, keyed by the unit, with its next period". Use `createRental(db, { units: 2, endDate: "2026-12-31" })`. Assert 2 lines, ids `lineIds[0]` and `lineIds[1]`, each with its unit's earliest Pending period text.
3. Run `pnpm --filter @carbon/tests integration integration/sales/rental-agreement-invoice-edit.test.ts`. Expected: it fails.
4. Add `edit?: DocumentEdit | null` to the args of `loadUnsavedSalesInvoiceDocument`. Apply it with `applyDocumentEdit(template, args.edit ?? null)` after `getCompanyTemplate`. Update its TSDoc.
5. Add to `sales.service.ts`:

```ts
/**
 * The sample invoice the agreement's Edit invoice document shows: one rent
 * line per unit, keyed by the unit, priced and worded from its next Pending
 * period. A unit with no Pending period (a Draft agreement) shows its name at 0.
 */
export async function getRentalAgreementSampleInvoiceLines(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; rentalAgreementId: string }
): Promise<{
  asOf: string | null;
  lines: { id: string; description: string; unitPrice: number; taxPercent: number; taxCodeId: string | null }[];
}>
```

6. In its body:
   1. Read the agreement's `billingCycle`, `taxPercent`, `taxCodeId` and `exchangeRate`, scoped by `id` and `companyId`.
   2. Read every `rentalAgreementLine` of the agreement with its `fixedAsset` name and serial number.
   3. Read `pendingRentalPeriods(db, companyId, rentalAgreementId)` once. Drop adjustments.
   4. For each line, take its earliest period. Describe it with `rentLineDescription({ ...period, cycle: billingCycle })`. Price it with `toBaseAmount(period.amount, exchangeRate)`.
   5. With no period, describe the line by its unit name (asset name, then serial) at 0.
   6. Set `asOf` to the earliest period start, or null.
7. Add to `sales.pdf.tsx`:

```ts
/** A rental invoice that is not drafted yet, printed with the given edit. */
export async function renderRentalInvoicePreviewPdf(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    companyGroupId: string;
    locale: string;
    rentalAgreementId: string;
    asOf: string;
    lines: { id: string; description: string; unitPrice: number; taxPercent: number; taxCodeId: string | null }[];
    edit: DocumentEdit | null;
    valueCollector?: ValueCollector;
  }
): Promise<{ body: Uint8Array; fileName: string }>
```

8. Move the next-invoice route's body into it: the agreement read, `computeInvoiceDateDue`, the exchange rate and the `UnsavedSalesInvoice` build. Compute the totals with `rentalInvoiceTotals(lines)`. Lines print as `invoiceLineType: "Rental"`.
9. Call `loadUnsavedSalesInvoiceDocument({ …, edit })`, then `renderSalesInvoicePdf({ ...pdfProps, valueCollector })`.
10. Change the next-invoice route:
    1. Keep its `authorize`, the agreement check and `getRentalNextInvoice`.
    2. Give the lines ids `preview-1`, `preview-2` and so on.
    3. Read `getDocumentEdit(client, { companyId, documentType: "rentalAgreementInvoice", documentId: id })`.
    4. If an edit exists, replace its `settings.valueEdits` with `rentalInvoiceValueEdits(edit.settings.valueEdits, lines)`. Pass each line's `id`, `rentalAgreementLineId`, `rentalLineType` and `description`.
    5. Call `renderRentalInvoicePreviewPdf` and return the PDF as now.
11. Add the case to `renderDocumentWithEdit`:
    1. `case "rentalAgreementInvoice"`: read `getRentalAgreementSampleInvoiceLines(getDatabaseClient(), { companyId, rentalAgreementId: id })`.
    2. Use `asOf ?? datetime.today(await getCompanyTimeZone(client, companyId)).toString()`.
    3. Call `renderRentalInvoicePreviewPdf` with the editor's `edit` and `valueCollector`.
    4. Return `pdfResponse(...)`.
12. The sample keys rows by `rentalAgreementLineId`, so a save writes `line:<rentalAgreementLineId>`.
13. If `getDatabaseClient` is not importable in `document-edit.pdf.tsx`, STOP and report — do not improvise.

**Verify:**

```bash
pnpm --filter @carbon/tests integration integration/sales/rental-agreement-invoice-edit.test.ts integration/sales/create-rental-invoices.test.ts
# Expected: all tests pass, "the Next Invoice preview is what the run drafts, and writes nothing" included
pnpm exec turbo run typecheck --filter=@carbon/lib
# Expected: "Tasks:    1 successful"
```

**Out of scope:** charge lines on the sample; editing an invoice already drafted.

## Task 21: Copy the agreement edit onto each drafted invoice

**Depends on:** Tasks 18, 19, 20
**Files:**

- Modify: `apps/erp/app/modules/settings/settings.service.ts` — a new `copyRentalAgreementInvoiceEdit` below `copyDocumentEdit` (10585-10630)
- Modify: `apps/erp/app/modules/sales/sales.service.ts` — `insertRentalInvoice` (18197-18318)
- Modify: `tests/integration/sales/rental-agreement-invoice-edit.test.ts`
- Copy from (precedent): `copyDocumentEdit` and its caller `production.service.ts:25191-25201`; the delete test `tests/integration/production/production-record-document-edit.test.ts:197-212`

**Steps:**

1. Write the tests first. Save the agreement edit by an insert of `documentEdit` (`documentType: "rentalAgreementInvoice"`, `documentId: agreementId`, `settings.valueEdits.rows["line:" + lineIds[0]] = { "line.description": "Monthly rental, includes servicing" }`).
   - "the daily run drafts an invoice whose Unit A rent line prints the agreement's wording with its period below, and Unit B prints Carbon's text". Use `createRental(db, { units: 2 })` and `createRentalInvoices`. Read the invoice's `salesInvoice` edit. Assert the Unit A row and no Unit B row.
   - "an early invoice of 3 periods puts the wording on each of Unit A's rent lines, each with its own period". Use `endDate: "2026-12-31"` and `draftEarlyRentalInvoice`, as `rental-invoice-early.test.ts` does.
   - "a charge line keeps Carbon's text". Use the `charges` option.
   - "an agreement with no edit drafts an invoice with no edit".
   - "changing the agreement's edit leaves an invoice already drafted as it was". Draft, update the agreement edit, then assert the invoice edit is unchanged.
   - "deleting the agreement deletes its invoice edit". Insert a Draft agreement with no lines, as `createRental` inserts its agreement row (`tests/helpers/rental.ts`). Save an edit. Delete the agreement by `id` and `companyId`. Assert no `rentalAgreementInvoice` edit remains.
2. If a foreign key blocks the delete, STOP and report — do not improvise.
3. Run the file. Expected: the new tests fail.
4. Add to `settings.service.ts`:

```ts
/**
 * Give an invoice the agreement drafted the agreement's invoice edit. Nothing
 * happens when the agreement has none.
 */
export async function copyRentalAgreementInvoiceEdit(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    rentalAgreementId: string;
    invoiceId: string;
    userId: string;
    lines: RentalInvoiceEditLine[];
  }
)
```

5. In its body:
   1. Read `blocks` and `settings` of the `rentalAgreementInvoice` edit by `companyId` and `documentId`.
   2. Return when there is no row.
   3. Insert a `salesInvoice` edit for `invoiceId` with `blocks` as they are.
   4. Write `settings` with `valueEdits: rentalInvoiceValueEdits(settings.valueEdits, args.lines)`.
   5. End with `onConflict(["companyId", "documentType", "documentId"]).doNothing()`, as `copyDocumentEdit` does.
6. In `insertRentalInvoice`, change the `salesInvoiceLine` insert to `.returning(["id", "rentalAgreementLineId", "rentalLineType", "description"])`.
7. After the charge stamp and before `return invoice.id`, call `copyRentalAgreementInvoiceEdit(trx, { companyId, rentalAgreementId: agreement.id, invoiceId: invoice.id, userId, lines })`. It runs in the same transaction, before any post, PDF or email.
8. Import it from `~/modules/settings/settings.service`, as `production.service.ts:238` imports `copyDocumentEdit`.

**Verify:**

```bash
pnpm --filter @carbon/tests integration integration/sales/rental-agreement-invoice-edit.test.ts integration/sales/rental-invoice-early.test.ts integration/sales/create-rental-invoices.test.ts integration/sales/create-rental-invoices-monthly-cycle.test.ts
# Expected: all tests pass
```

**Out of scope:** `copyDocumentEdit` and the quote revision; credit memos.

## Task 22: Add "Edit invoice document" to the agreement header

**Depends on:** Task 18
**Files:**

- Modify: `apps/erp/app/components/DocumentEditModal.tsx` — `EditDocumentMenuItem` (54-61)
- Modify: `apps/erp/app/modules/sales/ui/Rentals/RentalAgreementHeader.tsx` — the overflow menu (215-237)
- Copy from (precedent): `SalesInvoiceHeader.tsx` — `useDocumentEditModal` (line 77), `EditDocumentMenuItem` (514-541), `{documentEdit.modal}` (line 623)

**Steps:**

1. Give `EditDocumentMenuItem` an optional `children?: ReactNode` label. It renders `children ?? <Trans>Edit document</Trans>`. Every current caller keeps its label.
2. In the agreement header, add `const invoiceEdit = useDocumentEditModal("rentalAgreementInvoice", <the agreement id>)`.
3. In the `LuEllipsisVertical` menu, above "Delete Agreement", render the item when `invoiceEdit.canEdit`:

```tsx
<EditDocumentMenuItem onSelect={invoiceEdit.openEditor}>
  <Trans>Edit invoice document</Trans>
</EditDocumentMenuItem>
```

4. Render `{invoiceEdit.modal}` once in the header.
5. The header has no Next Invoice preview: "Preview PDF" is in `RentalNextInvoice.tsx`, on Active agreements only. The overflow menu shows on every status, so a Draft agreement can be edited too.

**Verify:**

```bash
grep -n "rentalAgreementInvoice" apps/erp/app/modules/sales/ui/Rentals/RentalAgreementHeader.tsx
# Expected: 1 line
pnpm run lint
# Expected: no new error in the 2 files
```

**Out of scope:** `RentalNextInvoice.tsx`; the sales invoice header's menu.

## Task 23: Update the guides, the product docs and the specs

**Depends on:** Tasks 1–22
**Files:**

- Modify: `apps/erp/app/modules/invoicing/AGENTS.md`
- Modify: `apps/erp/app/modules/sales/AGENTS.md`
- Modify: `apps/erp/app/modules/settings/AGENTS.md`
- Modify: `packages/jobs/AGENTS.md`
- Modify: `packages/documents/AGENTS.md`
- Modify: `packages/documents/docs/document-template-customizer.md`
- Modify: `docs/content/docs/reference/rental-agreements.mdx` — "## Invoicing" (139) and "### Next invoice" (179-183)
- Modify: `docs/content/docs/reference/invoices.mdx` — a new section after "## Posting" (62)
- Modify: `docs/content/docs/reference/document-templates.mdx` — "## Editing one document" (27-43)
- Modify: `.ai/specs/2026-11-20-rental-next-invoice-preview.md` — the non-goal at line 53
- Modify: `.ai/specs/2026-12-10-recurring-invoice-sending.md` — Status and Changelog
- Copy from (precedent): the doc lines commit `904f432969` added to `document-template-customizer.md` and `docs/content/docs/reference/document-templates.mdx`

**Steps:**

1. Load the `carbon-docs` skill before you edit `docs/content/`. Ground each claim in the code.
2. In `invoicing/AGENTS.md`, add a Domain term "Send state". Say: `sentAt` is Emailed, `sendQueuedAt` is Sending…, `sendError` is Not sent; `salesInvoiceSendState` decides it.
3. In `invoicing/AGENTS.md`, add to "Where to start reading": "A send: `queueSalesInvoiceEmail` (`invoicing.service.ts`), then `emailPostedInvoice` (`packages/jobs/src/invoicing/automate-invoice.ts`)".
4. In `sales/AGENTS.md`, add to "Where to start reading": "How a drafted rental invoice prints: `copyRentalAgreementInvoiceEdit` (`settings.service.ts`), called from `insertRentalInvoice`".
5. In `settings/AGENTS.md`, name the new record type in "Domain terms" or "How it connects": a rental agreement's invoice edit prints with the sales invoice template.
6. In `packages/jobs/AGENTS.md`, add the `sales-invoice-email` function to the "Unattended invoicing" bullet.
7. In `packages/documents/AGENTS.md`, name `salesInvoiceEmailSummary`: the invoice email shows the PDF's own values.
8. In `document-template-customizer.md`:
   - Add `tests/integration/sales/rental-agreement-invoice-edit.test.ts` to the test list.
   - Add to "How it connects → sales": an agreement's edit is copied onto each invoice it drafts, one unit row to each rent line (`rentalInvoiceValueEdits`).
   - Add to "Domain terms": an edit type prints with the template `documentEditTemplateType` names.
9. In `rental-agreements.mdx`, describe the state badge on each billing period, "Edit invoice document" and the preview that applies it.
10. In `invoices.mdx`, add "## Sending": Sending…, Emailed and Not sent, the Send dialog, and the summary card with the PDF attached.
11. In `document-templates.mdx`, add rental agreements to "Editing one document".
12. In the 2026-11-20 spec, end the non-goal at line 53 with: "Superseded by `.ai/specs/2026-12-10-recurring-invoice-sending.md`."
13. In this spec, set Status to "Approved, implemented". Add a Changelog line for each deviation:
    - "Edit invoice document" sits in the header's overflow menu.
    - The email adds Discount, Add-ons and Shipping rows when the PDF prints them.
    - The state list adds "Sent via Stripe".
    - The agreement edit carries no Notes text: the agreement has no customer notes.
14. Do the STE-80 review pass (`.claude/rules/writing-ste.md`) on both spec files.

**Verify:**

```bash
pnpm --filter docs build 2>&1 | tail -5
# Expected: the build ends without error
grep -n "sendQueuedAt\|salesInvoiceSendState" apps/erp/app/modules/invoicing/AGENTS.md
# Expected: 1 or more lines
```

**Out of scope:** the changelog entry (a separate step with the `changelog-entry` skill, on the user's request).

## Task 24: Extract and translate the UI strings

**Depends on:** Tasks 7, 9, 13, 22
**Files:**

- Modify: `packages/locale/locales/*/erp.po`

**Steps:**

1. Run `pnpm lingui:extract`.
2. Run `git diff --stat packages/locale`. Keep only the changes for the new strings: "Sending…", "Posted", "Send invoice", "Sending invoice", "Edit invoice document", and the badge labels.
3. If the extract changes more than 200 lines that are not these strings, STOP and report — do not improvise.
4. Fill the other locales with the `translate` skill.

**Verify:**

```bash
grep -c 'msgid "Edit invoice document"' packages/locale/locales/en/erp.po
# Expected: 1
```

**Out of scope:** strings in `@carbon/documents` emails (Lingui does not run there).

## Task 25: Run the full checks (main agent only)

**Depends on:** Tasks 1–24
**Files:** none

**Steps:**

1. Run `pnpm --filter @carbon/checks license-headers --check`.
2. Run `pnpm run lint`.
3. Run `pnpm run format`.
4. Run the unit tests of each touched package: `pnpm --filter @carbon/documents test`, `pnpm --filter @carbon/jobs test`, `pnpm --filter @carbon/database test`, `pnpm --filter erp test`.
5. Run `pnpm exec turbo run typecheck --filter=erp` once. Only the main agent runs it.
6. Run `pnpm exec turbo run typecheck --filter=@carbon/tests`. Only the main agent runs it.
7. Run `pnpm run generate:mcp`.
8. Run `pnpm run check:workflow-catalog`.
9. Run `pnpm --filter @carbon/checks clobbers`.
10. Run the integration folders: `pnpm --filter @carbon/tests integration integration/invoicing integration/sales`.
11. Run the SQL test of Task 16 again.
12. Run `pnpm --filter @carbon/tests e2e --changed-since origin/main`.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
# Expected: "Tasks:    1 successful"
pnpm --filter @carbon/tests integration integration/invoicing integration/sales
# Expected: 0 failed
```

**Out of scope:** a whole-repo typecheck (it runs out of memory).

## Task 26: Verify every acceptance criterion in the browser

**Depends on:** Task 25
**Files:** none

**Steps:**

1. Ask the user's permission to drive the browser.
2. Load the `auth` skill, then the `test` skill. Set `AGENT_BROWSER_SESSION` to a name of this branch.
3. Reload the invoice page to see each state change: the header does not poll.
4. Check each row and record the result:

| AC | Check |
|---|---|
| 1 | A Draft-only agreement: each billed period shows "Draft". Post with Email: it shows "Sending…", then "Emailed". |
| 2 | Set the company SMTP to a port that refuses. Post with Email: "Not sent" and a Send action, never "Emailed". |
| 3 | Post with Send Via None: Send shows. Send to a contact with one CC: both get the email, the header reads "Emailed". |
| 4 | Open the Post dialog: Send Via has no clear button. |
| 5 | 2 lines at 650.00 and 20% tax: the email reads Subtotal 1,300.00, Tax 260.00, Total 1,560.00, PDF attached, no line table. Open `pnpm --filter @carbon/documents email:previews` at 390px wide. |
| 6 | Change the due date with Edit document, then send: the email shows that due date. |
| 7 | 2 units: "Edit invoice document" sets Unit A to "Monthly rental, includes servicing". The next daily run drafts Unit A with the wording and its period below; Unit B prints Carbon's text. |
| 8 | The same agreement on Post and Email: the emailed PDF prints the wording. |
| 9 | An early invoice of 3 periods: all 3 Unit A lines print the wording, each with its own period. |
| 10 | Change the agreement edit: an invoice already drafted is unchanged. |
| 11 | Delete the agreement: its edit is gone. A user without Rental Agreements View cannot read it (Task 16 test). |

5. If any row fails, STOP and report it with the steps — do not improvise.
6. List every flow you did not test in the report.

**Verify:**

```bash
# Expected: each of the 11 rows records "pass", with a screenshot path or the test name that proves it
```

**Out of scope:** bounce and open tracking; quote, sales order and purchase order emails.
