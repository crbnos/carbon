# Invoicing Module

Five document families plus the AR/AP subledger: **sales invoices**, **purchase invoices**,
**memos** (credit/debit), **payments** (AR receipts, AP disbursements, employee reimbursement
payouts), **charges** (card transactions), and **reimbursements** — with settlement/
application, aging, tie-out, and the receivables/payables workbenches on top.

One of the largest modules in the app: one `invoicing.service.ts` and one
`invoicing.models.ts`, per the one-service-per-module rule. There is no barrel: import from
the file that defines a thing. `invoicing.server.ts` holds the module's operations (see
Operations below). `invoicing.service.ts` is server-only and holds the building blocks,
including the deposit and payment-seeding helpers the payment loaders read
(`getDepositDocuments`, `seedPaymentApplications`) and Stripe Connect customer resolution
(`resolveStripeCustomer`, with the pure `stripe-customer.mapper.ts`). The posting bodies
`postSalesInvoice`, `postPurchaseInvoice`, `postPayment` and `postMemo` are building blocks
there too. `project-charges.ts` (plain, server-only) is the purchase invoice's project side:
`loadInvoiceProjectCharges` says which lines debit a project account and which PO lines
their receipt already charged to a project (the invoice then writes only the price
variance).

`invoicing.reports.ts` holds pure report helpers (`agingCsvTable`,
`daysPastDue`); the aging CSV and Excel routes use its export helper.
`ui/SalesInvoice/` has no `index.ts` and is NOT
in `ui/index.ts`; `x+/sales-invoice+/` deep-imports it. Every other `ui/` folder (`Charge`,
`Dashboard`, `Memo`, `Payment`, `PurchaseInvoice`, `Reimbursement`, `Workbench`) is barrel-exported.

## Key Domain Concepts

- **Force delete (Admin override): invoices, receipts, payments.** This is the purchase order force delete (`purchasing/AGENTS.md`) for purchase invoices, sales invoices, receipts and payments. It is an emergency override for when a user error has broken the normal process: it cleans up what holds the document instead of refusing.
  - **Storage:** one table, `forceDeleteRequest` (`documentType`, `documentId` with no FK, `documentReadableId`, `documentStatus`; `serviceOnly()`). The `approvalRequest` type is `documentForceDelete`, in `adminApprovedDocumentTypes`.
  - **Operations:** `requestDocumentForceDelete`, `decideDocumentForceDelete` and `cancelDocumentForceDelete` (`invoicing.server.ts`). Permission is keyed by `documentType`. The route is `force-delete+/$documentType.$documentId.tsx`; the UI is `components/ForceDelete/DocumentForceDelete.tsx`, and the loaders spread `getDocumentForceDeleteData`.
  - **Claiming:** approving first claims the request (status `Approving`, `claimForceDeleteRequest`), so a cancel or reject cannot run while committed steps run. A refusal or failure releases the claim back to Pending; a claim left for ten minutes can be taken again.
  - **Step 1, each part committing on its own:**
    - `unapplyForceDeleteSettlements` unapplies what is applied to the document: an invoice's payments and memos, or the other payments a payment funds or refunds. A Posted payment's journal is built again (`rebuildPaymentJournal`) with and without the settlements; `paymentJournalDifference` is posted today, and the payment keeps the cash as unapplied credit.
    - `reverseRecognizedRevenue` reverses a sales invoice's Posted revenue schedule rows.
    - The document's own void runs (`voidForceDeleteDocument`).
    - The payment void reverses every `journalLine` of the payment, unapply journals included.
  - **Step 2, one transaction:** if the void refused, `reverseDocumentByJournal` runs:
    1. It negates every journal carrying the document's lines, and an invoice's tax-ledger rows with them (`negateDocumentTaxLedger`, as a void does). Before the cutover there are none to negate: an invoice writes its open amount off, and a payment negates its rebuilt posting.
    2. It moves the stock back by adjustment, even negative, with its inspections cancelled under `withInspectionRelease`, and adds the original value back from its cost ledger.
    3. It restores PO received and invoiced quantities, and moves a capitalized asset's CIP value back.
    4. It marks the document Voided.

    Then `deleteForceDeleteDocument` sets `app.force_delete` (the invoice delete guards and `prevent_invalid_deposit_refund` return early on it) and deletes the document.
  - **Refused only** while the document is being posted.
  - **Notifications:** the `documentId` is `<documentType>:<documentId>:<requestId>`.
- **Changing a posted line's GL account** (`.ai/specs/2026-11-14-invoice-line-gl-reclass.md`) — `changeSalesInvoiceLineAccount` / `changePurchaseInvoiceLineAccount` (`update: ["invoicing", "accounting"]`, no approval) call `changeInvoiceLineAccount` (`invoicing.service.ts`), one Kysely transaction:
  - Eligible: a sales line whose revenue posted to the Sales account (`postingLineRevenue(line).book === "sales"`), a purchase **G/L Account** line not charged to a project (a `projectLedger` row with `documentLineId` = the line refuses). The new account is an active, non-group account of the group: Revenue (sales), or one of `purchaseLineAccountClasses` (Asset, Liability, Equity, Expense; purchase). The change journal signs each leg by its own account's class.
  - Finding the amount: no journal line names its invoice line, so `locateInvoiceLinePosition` tries the accounts the amount may be on (the line's `accountId`, then for a sales line the posting's "Sales Account" legs) and `findInvoiceLinePosition` matches the line's group (`journalLineReference`) on each: the quantity, the order line reference, the dimensions and the amount the posting computed, keeping only a group still holding that amount there. A sole group is checked like several. No match refuses the change (`missing`), and two or more matches refuse it too (`ambiguous`): it never moves a group it cannot prove is the line's.
  - The journal: `sourceType` the invoice's own, description `Account change <Sales|Purchase> Invoice <id>`, dated on the original posting's date in its period, which must be Open (`lineAccountChangePeriodRefusal` names a Locked or Closed one). Two lines prefixed `Account change: ` (`LINE_ACCOUNT_CHANGE_PREFIX`), copying the original line's document keys and dimensions, so a void reverses them and the role readers ignore them. Then the line's `accountId` is set. Both invoice voids lock the invoice `FOR UPDATE` inside their transaction and read the journal they reverse after it, the lock the change takes before it adds lines: a void reverses a change that committed first, and waits for one in flight. Under that lock each void also re-reads the invoice's status and refuses a Voided one ("Sales invoice is already voided" / "Purchase invoice is already voided"), so a retry, a second tab or an API call cannot reverse it twice.
  - Refused before the cutover date (`LINE_ACCOUNT_CHANGE_BEFORE_CUTOVER_ERROR`), for a Draft, Pending or Voided invoice, when an `intercompanyEliminationLine` reads the group, and for a new account another leg of the group already holds an amount on, such as the line's shipping account (`lineAccountChangeTargetRefusal`, naming the account): the group would hold both there and no later read could find the line's share. The UI is `ui/InvoiceLineAccount/ChangeInvoiceLineAccount.tsx` in both line forms' header `CardAction`; the routes are `$invoiceId.$lineId.account.tsx`.
  - The dialog shows the account the amount is on now: `getSalesInvoiceLinePostedAccount` / `getPurchaseInvoiceLinePostedAccount` (`view: ["invoicing", "accounting"]`, not `@mcp`) call `getInvoiceLinePostedAccount`, which runs the change's own match and refusals (`readInvoiceLinePosition`). Read when the dialog opens, from `api+/{sales,purchase}-invoice.$invoiceId.$lineId.account.ts`. Never `salesInvoiceLine.accountId`: sales posting does not read it, and convert copies the order line's account into it.
  - A synced invoice keeps its original account in the accounting provider.
- **Adjusting a purchase invoice for rounding** — `adjustPurchaseInvoiceRounding` (Edit on Purchase Invoices, `@mcp`; the header menu's "Adjust for Rounding") brings the total to the amount the supplier charged with one G/L line described `Rounding` (`ROUNDING_LINE_DESCRIPTION`) on `accountDefault.roundingAccount`, capped at 100 minor units (`purchaseInvoiceRoundingAmount`). Other lines, inventory lines included, keep their prices. The same total again changes nothing; the other lines' own total removes the line.
  - On a posted invoice (any status but Draft, Pending or Voided) it also needs `update: accounting` (`ctx.can`) and posts the change in base currency as one journal (`postPurchaseInvoiceRoundingJournal`): `sourceType` `Purchase Invoice`, description `Rounding Purchase Invoice <id>`, dated on the invoice's posting date in its period, which must be Open (`lineAccountChangePeriodRefusal`). Two lines (`buildRoundingJournalLines`): a debit to the rounding account signed by its class, and a credit described `Accounts Payable` on the invoice's own payable account and role, both with `documentType` `Invoice` and the invoice's keys and dimensions, so balances, payments and the role readers count it and a void reverses it. Refused before the cutover (`ROUNDING_BEFORE_CUTOVER_ERROR`) and for a lower total than is already settled.
  - Why it exists: a Ramp card charge a cent off the bill. Ramp keeps the bill Carbon pushed (create-once), so the accountant also edits the bill in Ramp; the synced card payment then settles the adjusted invoice. A synced payment over the open balance is refused with a message pointing here (`upsertLocalPaymentDraft`, `@carbon/ee`). A bill already synced to an accounting provider keeps its original total there.
- **Posting a pre-cutover purchase invoice to the GL** — `postPurchaseInvoiceToLedger` (`"invoicing.purchaseInvoices": "Edit"` and `ctx.can({ "accounting.journalEntries": "Edit" })`, `@mcp`; the header menu's "Post to GL", `$invoiceId.post-to-ledger.tsx`) and `previewPurchaseInvoiceLedgerPosting` (`"invoicing.purchaseInvoices": "View"`, `@mcp read`; the dialog reads it through `api+/purchase-invoice.$invoiceId.ledger-preview.ts`). For an Open invoice posted before the cutover with nothing applied, not in `accountingCutoverIgnoredInvoice`, with an amount, and with no payable control line (`purchaseInvoiceLedgerGap`: the `readTargetControlLines` test the payment poster refuses on, so a second run is refused). One plan (`planPurchaseInvoiceLedgerPosting`) feeds both: it builds `BuildPurchaseInvoicePostingLinesInput` for the posted invoice and runs `buildPurchaseInvoicePostingLines`. The PO line is shown as it stood before this invoice (`quantityInvoiced` = what earlier posted invoices invoiced, by posting date); receipts on or after the cutover come from their Posted receipt journals (`receipt:<poLineId>`), receipts before it (Superseded journals) and a line no receipt brought in from the item's opening cost layers (`documentId` null, `postingDate` = the cutover), less what earlier such postings wrote up on them. The opening layers' value for the units cleared is cleared against the offset account (`openingOffsetAccountId`, else `accountDefault.migrationClearingAccount`) instead of GR/IR; a fixed asset's variance debits its class's asset account instead of PPV. One journal (`sourceType` `Purchase Invoice`, description `Purchase Invoice <id> (posted after cutover)`, dated `postingDate`, on or after the cutover in an Open period), plus the adjustment `costLedger` rows, `applyAverageCostChanges` and the assets' `acquisitionCost` (a Draft unreceived asset goes Active). It writes no receipt, item ledger, PO or invoice row. Refused for tax codes, leases, project charges, outside processing, planning groups, direct item lines, two lines on one PO line, a CIP asset, an asset received before the cutover, an intercompany supplier, and an opening GR/IR line still open for the PO line. Pinned by `e2e/database/accounting/activate-accounting/post-invoice-to-ledger.test.ts`.
- **Posted purchase invoice lines are locked in the service functions** — `createPurchaseInvoiceLine`, `updatePurchaseInvoiceLine` and `mapPurchaseInvoiceLines` write through `insertDraftPurchaseInvoiceLine` / `updateDraftPurchaseInvoiceLine` / `mapDraftPurchaseInvoiceLines` (Kysely, service role), which run the write in one transaction holding the invoice's row `FOR SHARE` and refuse (`rule`, `POSTED_PURCHASE_INVOICE_LINES_ERROR`) unless it is a Draft. The post claims the invoice (Draft → Pending, an UPDATE) before it reads the lines, so the claim waits for a write in flight and a write after the claim is refused: a status check outside the write's transaction let a line land after the post read them. `FOR SHARE`, not `FOR KEY SHARE`, which a status UPDATE does not wait on. The update is conditional on the line's `invoiceId`. The routes' `requireUnlocked` is only the page's early answer: the API and MCP call the operation, and a price written to a posted line writes no journal. Pinned by `e2e/database/invoicing/purchase-invoice-line-lock.test.ts` (with a claim held open on another connection).
- **Invoice status** — `salesInvoiceStatusType` / `purchaseInvoiceStatusType`;
  `is{Sales,Purchase}InvoiceLocked` = not Draft. **`Partially Paid` and `Overdue` are DERIVED**
  in the `salesInvoices`/`purchaseInvoices` views from `invoiceSettlement`. There is no
  manual status change: Mark as Paid / Mark as Unpaid, their `$invoiceId.status.tsx` routes
  and `update{Sales,Purchase}InvoiceStatus` are gone, so in Carbon a payment (through
  `invoiceSettlement`) is the only way an invoice becomes paid. An accounting-provider pull
  still writes the base status: the Xero and QuickBooks Online invoice and bill syncers
  (`packages/ee/src/accounting/providers/{xero,quickbooks-online}/entities/{invoice,bill}.ts`,
  `upsertLocal`) set `Paid` or `Partially Paid` from the remote document (Xero: `PAID` gives
  `Paid`, and a bill with `AmountPaid` and `AmountDue` gives `Partially Paid`; QBO: `Balance`
  against `TotalAmt`), and the bill syncers also set `datePaid`.
  The `salesInvoices` / `purchaseInvoices` views show a base `Paid` as `Paid` with a zero
  `balance`, whatever the settlements say.
- **Due date** — `computeInvoiceDateDue` anchors `paymentTerm.daysDue` by `calculationMethod`
  (`Net` / `End of Month` / `Day of Month`, clamped). A missing term falls back to
  `DEFAULT_PAYMENT_TERM` (Net 30); a term *query failure* throws so the caller aborts instead
  of persisting a stale `dateDue`. The date math is `calculateDueDate` (`@carbon/utils`).
- **Memo** — ONE `memo` table, and `direction` (`Credit`/`Debit`) is **orthogonal to party**:
  all four combinations are legal (`memoDirection` carries both values; the table's only party
  constraint is customer-XOR-supplier). `credit-memos.tsx` / `supplier-credits.tsx` filter on
  the PARTY (`getMemos({ party })`) and offer direction as a separate filter;
  `vendor-credits.tsx` redirects old links. The readable id comes from the `creditMemo` or
  `debitMemo` sequence chosen by **direction**, not party.
- **Memo tax** — `memo.amount` is the GROSS (what moves AR/AP); `memo.taxCodeId` and
  `memo.taxAmount` hold the tax inside it. `MemoForm` posts **Net Amount** + **Tax Code**
  (Tax and Gross are read-only). `upsertMemo` recomputes the tax server-side from the code's
  rate on `memoDate` (`memoTaxAmounts` → `memoAmounts`, `@carbon/utils`) and refuses a code
  with no net ("A tax code needs a net amount"). Stored tax is never dropped silently
  (`resolveMemoTaxAmounts`, `invoicing.utils.ts`, shared with `MemoForm`): an UPDATE that
  keeps the code (both null counts) of a memo with tax keeps the stored rate
  (`deriveRate(taxAmount, amount − taxAmount)`, applied with `applyRate`; an unchanged net
  keeps the tax exactly) — a codeless RMA / return credit with a bare percent, or a coded
  memo whose source line overrode the percent; a changed code takes the new code's rate;
  a gross-only update of a memo with tax or a code is refused ("This memo carries tax;
  send netAmount"). Never trust a client tax amount, and never
  infer tax from a gross. Posting is `post-memo` `planMemoTax`: a customer memo moves ALL its
  tax through Tax Received; a supplier memo moves only the recoverable share through Tax
  Paid and leaves the rest in the reason leg; a codeless supplier memo moves none (its tax
  was cost). The memo tax leg always posts to the default tax account, not a component's
  override. Credits made from a source (RMA `sales.service.ts`, purchase return
  `purchasing.service.ts`, rental early return `create-rental-invoices`, contract
  cancellation `post-customer-contract`) group their lines with `groupByTaxRate`: one memo
  per (code, rate).
- **Invoice tax** — invoice lines carry `taxCodeId` + `taxPercent` (resolver: accounting
  AGENTS → Tax). Sales invoice line operations decide them with `resolveSalesLineTax`
  (sales AGENTS → Line tax), purchase invoice line operations with `resolvePurchaseLineTax`
  (purchasing AGENTS → Line tax; a Reverse Charge line refuses a supplier tax amount); the PI
  line routes call the operations. `recalculateSalesInvoiceTaxes` (route
  `x+/sales-invoice+/$invoiceId.recalculate-taxes.tsx`) re-applies the decision to a Draft
  invoice's lines, leaving rental and contract lines alone. Service job invoices
  (`createServiceInvoice`, `service.service.ts`) take the job's ship-to's or customer's code
  on the invoice date (`serviceInvoiceLineTaxes`).
  `post-sales-invoice` / `post-purchase-invoice` write the `taxLedger` rows in
  the journal's transaction, and their voids write the negated rows. The sales invoice PDF's
  tax summary, invoice messages and "Seller Tax ID" are read by `loadTaxSummary`
  (`packages/lib/src/sales-invoice-tax-summary.server.ts`, pure helpers in
  `packages/documents/src/utils/tax-summary.ts`). Its reads take a required service-role
  `taxClient`, every one filtered by `companyId`: the tax tables' RLS needs accounting, sales
  or purchasing view, and an invoicing-only reader must print the same tax as the emailed
  copy. A route passes it only after its own permission check and after the caller's client
  has read the invoice.
- **Payment — THREE payee kinds.** `paymentValidator` requires exactly one of `customerId` /
  `supplierId` / `employeeId` (mirroring the DB `payment_party_check`). An `employeeId` payment
  is a **reimbursement payout**: always `Disbursement`, never AR, never a refund. In
  `replaceInvoiceSettlements` the `isReimbursement` arm targets `targetReimbursementId` ONLY and
  refuses any discount, write-off, invoice/memo target, or cash-in direction; `isRefund` is
  `!isReimbursement && cashIn !== isAR`, so a three-way party can't be misread as a refund.
  `totalAmount` may be 0 — a payment can be a pure credit application.
- **`invoiceSettlement`** — source is exactly one of `paymentId`/`memoId`; target exactly one of
  FIVE (`targetSalesInvoiceId`, `targetPurchaseInvoiceId`, `targetMemoId`,
  `targetReimbursementId`, `targetPaymentId`). `targetPaymentId` links an advance refund
  to its original payment; the managed `prevent_invalid_deposit_refund` interceptor
  validates its party, currency, document scope and effective funding under source locks. **`appliedAmount`, `discountAmount` and `writeOffAmount` are
  company BASE currency; `sourceAmount` is the exact principal in the funding source's DOCUMENT
  currency** (per the `COMMENT ON COLUMN` statements in
  `20260908021155_accounting_posting_corrections.sql`) — getting that pair backwards is a live
  money bug. `fxGainLossAmount` is GENERATED
  (`appliedAmount * (sourceExchangeRate - targetExchangeRate)`); never write it.
- **Charge** — renamed from `cardTransaction` by `20260922195151` (tables, enums, triggers, RLS,
  sequence, and the `Card Transaction` journal-source label). Ramp-fed and **read-only in the
  ERP**: list, drawer, void (`charges{,.$id,.$id.void}.tsx`). No `chargeValidator` and no
  create/edit route — `post-charge` is invoked by
  `packages/jobs/.../integrations/ramp-sync-card.ts`; only the void goes through the ERP. The
  nav entry is NOT gated on a spend integration being connected.
- **Reimbursement** — first-class as of `20260923231244`: `reimbursement` / `reimbursementLine` /
  `reimbursementLineDimension`, Draft → Posted → Voided. **Imported from a spend tool, never
  hand-created** — `reimbursementUpdateValidator` has no create counterpart, and
  `check_reimbursement_draft_mutation` refuses a non-Draft INSERT, a non-Draft DELETE, and any
  content change during the Draft→Posted flip. `ReimbursementEditForm` shows `currencyCode` and
  `exchangeRate` **read-only on purpose**: they are the source transaction's facts, a
  reimbursement has no `*.exchange-rate` route, and re-denominating an imported expense is not a
  workflow. `linesBalanceHeader` (`invoicing.service.ts`; EPSILON — matching the server
  function's `requireLineSum`, NOT its 0.01 journal tolerance) is the only pre-posting guard
  against posting an unbalanced reimbursement; `postReimbursement` and
  `saveAndPostReimbursement` both check it.
- **Party-contact gate** — `checkPartyContactRequirement`
  (`@carbon/lib/party-contact.server`) runs in BOTH invoice post operations
  (`postSalesInvoice`, `postPurchaseInvoice`). Their own party read is
  `companyId`-scoped and **fails CLOSED**: an error or a missing row refuses the
  post, because the helper returns `null` for a party with no id — so an unchecked read was the
  gate's own bypass. The helper's own internal reads fail OPEN, per-read, and log every
  degradation.

## Safety

### Always
- MUST pass the Kysely client in as `db`, never build it in `invoicing.service.ts`
  (`no-db-client-in-service`): an operation passes
  `ctx.asSystem.pg`, a route `getDatabaseClient()` from `~/services/database.server`.
  `replaceInvoiceSettlements`, `applyCreditsToInvoices`, `upsertReimbursementLines` and both
  `update*InvoiceLineOrder` take `db: Kysely<KyselyDatabase>`.
- MUST re-assert Draft status inside every Kysely transaction with `forUpdate()` — Kysely
  bypasses RLS; `replaceInvoiceSettlements` and `upsertReimbursementLines` both do.
- MUST write `appliedAmount` in base currency and `sourceAmount` in the source document's
  currency, converting with `toBaseAmount` / `toDocumentAmount` (`@carbon/utils`).
- MUST recompute a balance or variance SERVER-side before acting on it —
  `payReimbursement` re-reads `getOpenReimbursementsForEmployee`;
  `adjustReceivables` / `adjustPayables` re-run the tie-out instead of trusting the form.
- MUST resolve currency decimals from data (`getPaymentCurrencyConfiguration` →
  `requireCurrencyDecimals`), never a literal scale.

### Ask First
- Changing the settlement columns or their XOR checks — `invoiceSettlement` is the only
  ledger of what has been paid, and the aging/tie-out RPCs read it directly.
- Adding a create path for a charge or a reimbursement — both are import-only by design and
  the DB draft-mutation triggers enforce it.
- Relaxing either invoice-post party-contact gate, or the `salesInvoicePostValidator` Stripe
  refinements — they are what make the customer-confirmation step structurally mandatory
  before a customer is created on a merchant's Stripe account.

### Never
- Derive `memo.direction` from the party. `MemoForm` did exactly that and force-submitted it
  with `<Hidden value>` (which prefers `value` over `defaultValue`), overwriting the stored
  direction on every save and making customer-Debit / supplier-Credit memos unauthorable.
  `invoicing.models.test.ts` → `describe("memoValidator")` pins the contract.
- Set `Partially Paid` or `Overdue` directly — they are view-derived from settlements.
- Give an employee payment a discount, a write-off, an invoice/memo target, or a Receipt
  direction — `replaceInvoiceSettlements` throws on each.
- Edit a posted document. `isMemoLocked` / `isPaymentLocked` / `isReimbursementLocked` are all
  "anything but Draft"; posting and voiding go through the `post-sales-invoice`,
  `post-purchase-invoice`, `post-memo`, `post-payment`, `post-charge`, `post-reimbursement`
  postings — never a direct status write.
- Delete a purchase invoice, or one of its lines, with a plain delete when it may carry Lease
  lines: `leasePayment.purchaseInvoiceLineId` has no FK, so the payment row stays Invoiced and
  is never billed again. `deleteDraftPurchaseInvoice` / `deleteDraftPurchaseInvoiceLine` call
  `deletePurchaseInvoiceReleasingLeases` / `deletePurchaseInvoiceLineReleasingLeases`
  (`~/modules/purchasing/purchasing.service`), which return the rows to Pending in the same
  transaction; no plain delete is published. The sales invoice deletes work the same way with
  `deleteSalesInvoice(Line)ReleasingRentals` (`~/modules/sales/sales.service`).

## Validation Commands

Sales and Purchase Invoice lists offer direct server CSV and Excel downloads
from `x+/invoicing+/invoice-export.server.ts` and four thin file routes. The
table sends its active filters, sorts, and saved-view export columns; the
server reads the list registry page by page and applies its name/GL-code
enrichment. Purchase exports also resolve Supplier and Invoice Supplier names
in a company-scoped batch per page. These downloads bypass the generic
background CSV job.

```bash
pnpm --filter erp exec vitest run app/modules/invoicing   # scoped
pnpm exec turbo run typecheck --filter=erp
pnpm --filter erp test                                    # the whole app's vitest suite
```

## Key Data Model

| Table / View | Purpose |
|---|---|
| `salesInvoice` / `salesInvoices` (view) | AR header; view derives `balance`, `invoiceTotal`, `Partially Paid`/`Overdue`, `paymentTermName`. Invoice automation columns: `automationHoldReason` (a Draft a person must review before automation posts it), `sentAt` / `sentTo` / `sendError` (the post operation stamps `sentAt` when the email is QUEUED, or `sentTo: "Stripe"` once the Stripe send succeeds, and `sendError` when anything after the post — the PDF, the contact, the email or the Stripe send — fails; the automation stamps when it is SENT, and a sent stamp that fails to write becomes a `sendError` rather than a clean send). The header shows "Emailed", or "Sent via Stripe" when `sentTo` is `Stripe`. The view's `needsReview` = held Draft, or posted with `sendError` and no `sentAt` — the Sales Invoices list shows an orange "Needs Review" badge beside the status (tooltip: the hold reason or send error) and filters on the hidden `needsReview` column (`?filter=needsReview:eq:true`, the link the digest notification uses). There is no sidebar entry for it. A posted invoice that failed to send has a Send action (`sendSalesInvoice`, fires `carbon/invoice.automate` with `resend: true`: the job sends through Stripe when the invoice's source mode is `Post and Send via Stripe`, otherwise by email — including a manually posted invoice with no recurring source). The posted PDF is stored under `{companyId}/opportunity/{opportunityId}/`, or `{companyId}/sales-invoice/{invoiceId}/` when the invoice has no opportunity; it is rendered by `@carbon/lib/sales-invoice-document.server` (shared with the PDF route and the automation job) |
| `salesInvoiceLine` / `salesInvoiceLines` / `salesInvoiceLocations` (views) | AR lines (`salesInvoiceLineType` includes `Fixed Asset`). **Line discount** (migration `20261006221401`): `discountPercent` is a FRACTION 0–1 (CHECK, default 0) with generated `netUnitPrice` / `convertedNetUnitPrice`; it discounts the merchandise (`quantity × unitPrice`) only — add-ons and shipping never — and tax is charged on the discounted merchandise. `unitPrice` stays the LIST price. Every amount path applies it: the `salesInvoices` view totals, `calculateSalesPostingAmounts` (`@carbon/database`, `sales-posting-amounts.ts`), the PDF / email (`@carbon/documents` `utils/sales-invoice.ts`), `SalesInvoiceSummary`, Stripe (`toStripeInvoiceLines`) and the accounting providers (`sales-document-components.ts`). The form field "Discount (%)" posts percent POINTS; `createSalesInvoiceLine` / `updateSalesInvoiceLine` divide by 100 (`salesInvoiceLineValidator` accepts 0–100), for the API too. `upsertSalesInvoiceLine` writes the value as given and is not published. Contract provenance: `customerContractId` / `customerContractLineId` / `customerContractInvoiceLineId` and `projectId` (written as the Project dimension on the line's revenue legs); `salesInvoice.customerContractId` and `memo.customerContractId` likewise. With these FKs, inferring a bare `salesInvoice(...)` embed from `salesInvoiceLine` exceeds TypeScript's instantiation depth (TS2589): name the FK, `salesInvoice!salesInvoiceLine_invoiceId_fkey(...)`. The view's `customerPartId` / `customerPartRevision` are the order line's copy, else the live `customerPartToItem` |
| `salesInvoiceShipment` | Per-invoice shipping method/term/cost + incoterm, and the customer ship-to `customerLocationId` ("Ship To" on `SalesInvoiceShipmentForm`; copied from the order / contract / rental agreement when one drafts the invoice; sales rules evaluate standalone lines against it, never the bill-to — see sales `AGENTS.md` "Invoice ship-to") |
| `purchaseInvoice` / `purchaseInvoices` (view) | AP header; view derives `balance`, `orderTotal`, the derived statuses |
| `purchaseInvoiceLine` / `purchaseInvoiceLines` (view) | AP lines (`invoiceLineType`, enum `payableLineType`, includes `G/L Account` and `Lease`). A **Lease** line (migrations `20261011163133` / `20261011202305`) has no item, account or asset: `leaseId` names the lessee lease (CHECK `purchaseInvoiceLine_lease_check`: type `Lease` iff `leaseId` set) and `leasePaymentId` the `leasePayment` row it bills when `createLeaseInvoices` (`purchasing.service.ts`, ported from the `create-lease-invoices` server function) drafted it (one line per leased asset's row, described with the asset; `upsertPurchaseInvoiceLine` never takes `leasePaymentId` from a caller). The view adds `leaseReadableId` / `leaseName`. `purchaseInvoiceLineValidator` requires `leaseId` and a description on a Lease line; `PurchaseInvoiceLineForm` has a **Lease** tab listing the supplier's Active / Expired / Terminated / Purchased leases, and locks the lease and amount of a drafted line. Posting (`postPurchaseInvoice`; the account and checks in `resolveLeasePostingLine`, shared with the cutover's legacy backfill; the lines in `kind: "lease"`; all in `invoicing.service.ts`): by the classification of the row's asset (`leaseLine`), a capitalized (Operating / Finance) asset's line debits `leaseLiabilityAccount` with its NOMINAL amount (`nominalBaseCost`, quantity × base unit price), which must equal the row's amount (`equals`), and its tax, line shipping and share of the header freight to `operatingLeaseExpenseAccount`; a Short-Term asset's line debits `operatingLeaseExpenseAccount` in full; a line without a payment row debits `variableLeaseExpenseAccount` in full; AP is credited the whole total. Refused for a lease that is not billable (`BILLABLE_LEASE_STATUSES`: a Draft or Cancelled lease), a payment row of another lease, a row whose `purchaseInvoiceLineId` is not this line (billed by another line), or with a project. VOID returns the billed rows to Pending and stamps `voidedPurchaseInvoiceId`. See purchasing AGENTS → Leases |
| `purchaseInvoiceDelivery` | AP delivery terms |
| `memo` | Credit/debit memos; customer XOR supplier, `direction` orthogonal to party |
| `payment` | Receipts, disbursements, employee payouts (three-way `payment_party_check`) |
| `invoiceSettlement` | Applications: one source × one of five targets; base-currency reliefs + generated `fxGainLossAmount` |
| `charge` / `chargeLine` | Card charges (`chargeType`: Charge/Credit/Payment/Cashback/Repayment) |
| `reimbursement` / `reimbursementLine` / `reimbursementLineDimension` | Employee expense payable, coding lines, dimension tags |
| `paymentTerm`, `currency`, `company` | Due-date, decimals, and base-currency resolution |

RPCs: `get_ar_aging`, `get_ap_aging`, `get_ar_tie_out`, `get_ap_tie_out`,
`get_ar_open_by_customer`, `get_ap_open_by_supplier`, `get_next_sequence`.

## Validators → routes

| Validator | Used by |
|---|---|
| `salesInvoiceValidator` | `x+/sales-invoice+/{new,$invoiceId.details}.tsx` |
| `salesInvoiceLineValidator` / `salesInvoiceShipmentValidator` | `$invoiceId.new`, `$invoiceId.$lineId.details`, `$invoiceId.shipment` |
| `salesInvoicePostValidator` (+ `stripeCustomerActions`) | `x+/sales-invoice+/$invoiceId.post.tsx` |
| `purchaseInvoiceValidator` | `x+/purchase-invoice+/{new,$invoiceId.details}.tsx` |
| `purchaseInvoiceLineValidator` / `purchaseInvoiceDeliveryValidator` | `$invoiceId.new`, `$invoiceId.$lineId.details`, `$invoiceId.delivery` |
| `memoValidator` | `x+/credits+/{new,$memoId}.tsx` |
| `paymentValidator` | `x+/payments+/{new,$paymentId}.tsx` |
| `invoiceSettlementValidator` (+ `invoiceSettlementBase` for `.omit()`) | `x+/payments+/$paymentId.applications.set.tsx` |
| `reimbursementUpdateValidator` / `reimbursementLinesValidator` | `x+/reimbursements+/$reimbursementId.edit.tsx` |
| `reimbursementPaymentValidator` | `$reimbursementId.pay.tsx` — 1:1 with Rillet's `POST /reimbursements/{id}/payments` |

Charges have no validator; `x+/{sales,purchase}-invoice+/update.tsx` are bulk-field routes
guarded by `requireUnlockedBulk`, not validators.

## Key Service Functions

- `getPurchaseInvoices` / `getSalesInvoices` — the list reads. A search reads the list through the SQL function `search<List>(company_id, terms)` in place of the view (`searchTerms`, `~/utils/search`), so every word must occur in the document or its lines, case, spaces and punctuation ignored. The function finds the matching ids from the company's headers and lines in one pass; a filter on a per-row text took about 700 ms at 1,800 orders. A search on the table on screen also reads `searchLines` (`withSearchLines`: only with `forScreen` and a search word; an export, a bulk action and the API never do), so the rows with a matching line open to those lines. Every row can be opened, collapsed by default; without a search it loads its lines on open from `api+/document-lines.$list.$id.ts` (`useLineItemRows`, `~/components/LineItemRows`). Each line and party lookup in the SQL functions also matches the document's `companyId`, because these list routes read with `bypassRls`. `searchLines` is a computed field of the list view and `search<List>` matches the same line values (migration `*_deep-list-search.sql`), so a row matched on a line value always has a line to show; `select=*` never reads `searchLines`. The supplier and customer names come through a LEFT JOIN, so an invoicing-only user still sees every invoice.
- `getSalesInvoiceCustomerNames` — batched invoice-scoped names for the sales-invoice list and CSV; the RPC requires `invoicing_view` without granting customer-table access. The view's appended name columns remain in the `getSalesInvoices` response for API callers; the list overwrites them with the authorized RPC values so invoice-only users receive names without customer-table access.
- `getInvoiceLineGlCodes` — batched, company-scoped line account numbers for both invoice lists and CSV exports. Ordinary sales lines without an assigned account use `accountDefault.salesAccount`; specialized sales lines and unassigned purchase lines add no code. These are line coding values, not a list of every posted journal account.
- `insertSalesInvoice` / `insertPurchaseInvoice` — allocate the sequence via
  `get_next_sequence`, mint the `opportunity`, copy party payment/shipping defaults. Use these,
  not a bare INSERT.
- `createSalesInvoiceFromSalesOrder` / `createSalesInvoiceFromShipment` /
  `createPurchaseInvoiceFromPurchaseOrder` — all three call `convertDocument` (`shared.service.ts`, ported from the `convert` server function).
- `computeInvoiceDateDue` / `computeEarlyPaymentDiscounts` — terms math (the due date itself is
  `calculateDueDate` / `DEFAULT_PAYMENT_TERM` from `@carbon/utils`, shared with invoice posting);
  discounts batch-load their terms in one query, never per invoice.
- `getDepositDocuments` pages rental agreements and customer contracts with stable id tie-breakers.
  Supplier refund currencies come from `get_supplier_prepayment_refund_currencies`, a caller-RLS
  SQL aggregate returning one row per referenced purchase order, including exhausted saved links.
- `postPaymentTransaction` locks company settings, a linked purchase order, the payment,
  then funding sources; it rechecks the order reference after locking the payment.
  Activation takes the same settings-first order. Journal, normalized settlements and payment
  status commit together. `rebuildPaymentJournals` alone opts historical customer refunds into
  legacy reconstruction; new refunds must allocate original advances. Funding readers, draft
  allocation and posting also reserve historical customer refunds that have no source applications:
  oldest eligible original advances first, only when their original account and carrying value
  match the refund's unchanged journal. Incompatible history refuses with a reconciliation message.
  Voided history is ignored; attributed modern refunds are not counted twice. The database
  interceptor protects historical document principal and original-account carrying capacity too.
- `replaceInvoiceSettlements` (Kysely) — replace-all for a Draft payment's applications; owns
  the AR / AP / refund / reimbursement arm rules and the balance ceilings.
- `applyCreditsToInvoices` (Kysely) — additive memo-sourced settlements, GL-neutral (the memos
  already posted their own journals); v1 requires equal source and target rates.
- `getAvailableCreditsForParty` / `getCompanyHasOpenCredits` / `getStagedCreditsForPayment` /
  `getAvailableOnAccountCredit(Sources)` — the credits half of the payment composer.
- `getInvoiceSettlementsForInvoice` / `getMemoApplications` — application history, fully paged.
- `getOpenSalesInvoicesForCustomer` / `getOpenPurchaseInvoicesForSupplier` /
  `getOpenReimbursementsForEmployee` — payable targets, one per payee kind.
- `getArAging` / `getApAging` / `getArTieOut` / `getApTieOut` / `getArOpenByCustomer` /
  `getApOpenBySupplier` / `getAgingUnappliedPayments` — drive `x+/reports+/{ar,ap}-aging.tsx`,
  `x+/invoicing+/{receivables,payables}.tsx` (`ARAPWorkbench`), `_index.tsx`
  (`InvoicingDashboard`) and the CSV/Excel aging downloads.
  `getApOpenBySupplier` also returns `supplierReference` (the supplier's own
  invoice number, shown as "Supplier Invoice Number"); it is NULL on memo rows
  even though the generated type says `string`. Both open-document RPCs return
  `transactionDate` (invoice issued date, falling back to posting date; memo
  date) and signed `originalInBase` for the aging detail rows and CSV. The
  workbench and CSV compute days past due from `dateDue` and the selected
  `asOfDate`; memos have no due date. The final bucket is labeled from the day
  after `bucket3` (for example, `91+` for a 90-day cutoff).
- `getAgingParams(client, companyId, request)` — the one parser of the aging
  query params (`asOfDate`, `agingMethod`, `bucketDays`) for the report,
  workbench and export routes.
  The page loaders keep their own permission (`invoicing` for the workbenches,
  `accounting` + employee for the reports); the CSV and Excel routes share
  `x+/reports+/aging.server.ts`, which admits a viewer of either module because
  the download holds exactly what either page shows. The invoicing workbench passes
  the CSV route URL to the Table's download control; the aging report pages offer
  CSV and Excel in one Export menu. Each export row is an open document or
  unapplied payment with its counterparty repeated; the Excel
  download uses the same rows and adds formulas for document and grand totals.
  The report pages keep document-only columns in an expanded table with its own
  header. Exports include open documents even when their counterparty's net
  aging row is zero, and translate headings from the request locale. The aging,
  open-document, and payment reads return query
  builders: the export routes page them with `fetchAllRecords` and stable unique
  ordering. After the export permission check, they batch party-name lookups
  with `fetchAllByIds` through a service-role client, scoped to `companyId`;
  customer and supplier RLS otherwise require sales or purchasing permission.
- `updateReimbursement` (Draft-scoped UPDATE) / `upsertReimbursementLines` (Kysely,
  delete-then-reinsert; bind dimensions by `sequence`, never by returned row order) /
  `getPaymentCurrencyConfiguration` (base currency + `currency.decimalPlaces`; throws when the
  currency is not configured for the company group).

## Operations (`invoicing.server.ts`)

Every route action that composes writes calls one `defineServiceFn` operation through
`authorize(request)` (`api.invoicing.postSalesInvoice(input)`); the API and MCP publish the ones
tagged `@mcp` (all below except the two `*LinePostedAccount` reads) as `invoicing_<name>`:

- Sales invoices: `updateSalesInvoiceField`, `postSalesInvoice`, `voidSalesInvoice`,
  `sendSalesInvoice`, `deleteDraftSalesInvoice`; `createSalesInvoiceLine` /
  `updateSalesInvoiceLine` / `deleteDraftSalesInvoiceLine` /
  `changeSalesInvoiceLineAccount` / `getSalesInvoiceLinePostedAccount`
- Purchase invoices: `createPurchaseInvoice`, `updatePurchaseInvoiceField`,
  `postPurchaseInvoice`, `voidPurchaseInvoice`, `deleteDraftPurchaseInvoice`,
  `mapPurchaseInvoiceLines`; `deleteDraftPurchaseInvoiceLine`
- Purchase invoice lines: `createPurchaseInvoiceLine` / `updatePurchaseInvoiceLine` /
  `changePurchaseInvoiceLineAccount` / `getPurchaseInvoiceLinePostedAccount`
- Payments: `createPayment`, `postPayment`, `voidPayment`
- Memos: `postMemo`, `voidMemo`, `deleteDraftMemo`
- Charges: `voidCharge`
- `adjustReceivables`, `adjustPayables` (`create: accounting`)
- Reimbursements: `saveReimbursement`, `saveAndPostReimbursement`, `postReimbursement`,
  `voidReimbursement`, `payReimbursement`

How they behave:

- `postSalesInvoice` runs, in order: the party-contact gate, the sales-rule gate (blocked
  returns `{ violations, ruleNames }` as data, which the route returns to
  `useRuleViolations`), the Stripe customer preflight, the Draft→Pending claim, then
  `post-sales-invoice`. A failed post puts the claim back to Draft. After the post, the PDF,
  the email or the Stripe send never undo it: a failure stamps `sendError` and returns
  `warning`.
- `postPurchaseInvoice` claims Draft or Pending, posts, then updates purchase prices when the
  company does so on invoice post. A failed post or price update sets the invoice back to
  Draft (after the post has committed, for the price update: a known gap).
- The posting and voiding operations return the posting's own refusal message.
- Project charge numbers: `createPurchaseInvoiceLine` / `updatePurchaseInvoiceLine` check
  the line's `projectId` / `projectElementId` with `chargeNumberError`, and
  `saveReimbursement` (so also `saveAndPostReimbursement`) checks every line with
  `chargeNumbersError` first (`projects.service.ts`); a bad one is a `validation` refusal.
- Contract financing: `createPayment` takes an optional `financingRequestId` and, for a
  contract deposit (`customerContractId`), links the financing request to the payment;
  `postPayment` marks the payment's financing requests Paid after a successful post. A
  failure of either is logged and the payment kept.
- A failure after the main write (seeding a payment's applications, applying or posting a
  reimbursement payout, the lines of an adjusting entry) keeps the write and returns
  `warning`.
- The `*Field` operations require Edit on Sales Invoices or Purchase Invoices: the
  properties panels enable their fields on it, and the tables' RLS asks for it.
  An id they write (customer, supplier, contact, location, payment term) must name a row
  of the company, checked with the service role before any write
  (`INVOICE_FIELD_REFERENCES` and `partyCurrency`, `invoicing.service.ts`): most of
  these foreign keys name the id alone. A new sales invoice customer is checked before
  its ship-to is cleared.
- The issue date cannot be cleared, as in the panels. The due date a new issue date or
  payment term recomputes reads the term with the service role: `paymentTerm` is read
  by accounting, sales and purchasing pages, not invoicing's, and a term the caller
  cannot see would fall back to Net 30. With no issue date the due date is kept.
- Both operations run `updateInvoiceField` (`invoicing.service.ts`); only the sales
  `customerId` branch stays in its operation. A new sales invoice customer and the
  ship-to it clears are one Kysely transaction (`changeSalesInvoiceCustomer`), and only
  an invoice whose customer changes loses its ship-to.
- Every other field a posted invoice no longer takes (all but the issue, due and paid
  dates; the invoice customer and invoice supplier included) is written by
  `writeDraftInvoices`. Both writers lock the invoices `FOR UPDATE` and check they are
  still Draft (`lockDraftInvoices`), so a post that claims an invoice first keeps the
  invoice it posts. There is no Draft check before that lock.

## Related Modules

- **accounting** — postings write `journal`/`journalLine`;
  `accountDefault.employeeReimbursementsPayableAccount` is the reimbursement control account;
  `adjustReceivables` / `adjustPayables` seed a Draft journal via `saveJournalEntryWithLines`.
- **sales** / **purchasing** — invoices convert from sales orders, shipments and POs; sales
  rules gate the sales-invoice post; `getCustomerPayment`/`getCustomerShipping` (and the
  supplier equivalents) seed invoice headers.
- **settings** — `getNextSequence`, `getCompanySettings` (`accountingCutoverDate`, read through
  `hasAccountingCutover` from `~/modules/accounting/accounting.utils`: before the cutover the receivables / payables
  workbenches and the invoicing dashboard skip the GL tie-out, and the adjust operations refuse),
  `party-contact` (a re-export of `@carbon/lib/party-contact`; the post gate reads
  `@carbon/lib/party-contact.server`).
- **shared** — `getCompanyTimeZone` and `refuseUnlessOwned` (`shared.service.ts`);
  `incoterms`/`itemType`/`methodType` from `shared.models`.

## Rules References

- `.claude/rules/numeric-precision.md` — the two storage scales, `applyRate`/`round`,
  `toBaseAmount`/`toDocumentAmount`, and why `appliedAmount` vs `sourceAmount` matters
- `.claude/rules/accounting-sync-handlers.md` — how posted invoices, memos, payments, charges
  and reimbursements reach Xero / QuickBooks / Rillet
- `.claude/rules/ramp-integration.md` — where `charge` and `reimbursement` rows come from
- `.claude/rules/conventions-forms.md` — `ValidatedForm` + zod + route-action shape
- `.claude/rules/module-files.md` — the `post-*` postings these routes call (building blocks in `invoicing.service.ts`)
