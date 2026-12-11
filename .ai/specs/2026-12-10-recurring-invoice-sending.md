# Recurring invoices that are right on their own, and sends you can trust

Status: Approved, implemented

## TL;DR

- A rental period's invoice shows its real state (Draft, Posted, Sending…, Emailed, Not sent), not only "Invoiced".
- Carbon marks an invoice Emailed only once the mail server accepts it; a failed send shows "Not sent", and "Sending…" shows in between.
- A posted invoice that was never emailed gets a Send action (contact + CC dialog).
- The invoice email becomes a summary card (number, dates, terms, subtotal, tax, total) with the PDF attached, so it cannot disagree with the PDF.
- A rental agreement gets "Edit invoice document": edit once, and every invoice the agreement drafts afterwards starts from that edit.
- Unchanged: the PDF renderer, the invoice status machine, quote / sales order / purchase order emails.

## Problem

A company billing rentals monthly needs each month's invoice to go out right without a person touching it. Today:

1. A billing period reads "Invoiced" while its invoice is still a Draft, so nobody can tell which invoices went out.
2. A person can set customer-facing line wording only with Edit document, on each invoice, every month. An agreement on Post and Email never gives that chance: its invoice posts and sends when drafted.
3. The invoice email body prints its own line table: it ignores Edit document, labels a tax-inclusive amount "Subtotal", and is unreadable on a phone.
4. Carbon cannot email a posted invoice that was posted with Send Via None. A person can also clear the Post dialog's Send Via, and the post then fails validation.
5. Post with Email stamps the invoice sent when the email is only queued. A failed send still reads "Emailed".

## Goals

- This work fixes every case above: for every sales invoice (cases 3–5) and for rental agreements (cases 1–2).
- One send path decides "sent": the one that stamps after the mail server accepts.

## Non-goals

- Quote, sales order and purchase order emails (the sales order email's "Subtotal" has the same bug: follow-up).
- Charge lines' wording on the agreement: a charge line prints Carbon's text until a person edits it on its invoice.
- Delivery tracking past the mail server (bounces, opens).
- Editing an already drafted invoice from the agreement: agreement changes apply to invoices drafted afterwards.

## Design

### 1. Billing period status

- `RentalBillingPeriods` loads each period's invoice `status`, `sentAt`, `sendError`, `sendQueuedAt`, `automationHoldReason`.
- The period keeps its "Invoiced" status. Beside the invoice number it shows the invoice's state with the badge the invoice header uses.
- One shared function (`salesInvoiceState`) decides the label: Draft, Needs Review, Posted, Sending…, Emailed, Sent via Stripe, Not sent or Voided.

### 2. Agreement-level invoice edit

Data:
- A new `documentEdit.documentType` value, `rentalAgreementInvoice`, keyed by the agreement id. It prints with the company's `salesInvoice` template.
- `documentEditTemplateType` maps each edit type to its template type (`rentalAgreementInvoice` → `salesInvoice`). `getPrintedTemplate` and the editor read the template through it.
- Add the type the way `productionRecord` was added, in 5 places:
  1. The CHECK migration.
  2. Its own cleanup trigger on `rentalAgreement`.
  3. The authz manifest entry (read with `sales.rentalAgreements` View) and its generated reads migration.
  4. `DOCUMENT_EDIT_TYPES`.
  5. `DOCUMENT_EDIT_RECORDS`: table `rentalAgreement`, locked when Closed or Cancelled, saved with `sales.rentalAgreements` Edit.
- Row keys are `line:<rentalAgreementLineId>`: one per rented unit, stable across months.

Editing:
- The agreement header's overflow menu gets "Edit invoice document". It opens the existing Edit document modal.
- Its preview is a sample invoice: one rent line per unit on the agreement (id = the unit's `rentalAgreementLineId`), using the unit's next period. Charge lines are not on the sample.
- The Next Invoice preview PDF applies the agreement's edit, so it shows what the run will draft.

Copying onto a drafted invoice (`insertRentalInvoice`, in the same transaction, before any post, PDF or email):
- The copy keeps the document-wide parts as they are: headings, sections, order, header options and document values. The agreement edit has no notes.
- For each new Rent line whose unit has saved wording: `line.description` = the wording, `line.details` = Carbon's generated period text ("Nov 1, 2026 – Nov 30, 2026 · 30 days · Month rate — Unit A SN-1001"). Every Rent line of that unit gets it.
- Charge lines and units with no saved wording get nothing: Carbon's text.
- If the agreement has no edit, the copy writes nothing.
- Covers the daily run, Sell to Customer's run and early invoices (all go through `insertRentalInvoice`).
- The invoice's own Edit document still works on top while it is a Draft.

### 3. Invoice email: a summary card

- `SalesInvoiceEmail` follows `.claude/rules/email-design.md`: greeting, one sentence, label/value rows and the PDF attached. It has no line table.
- The rows are Invoice, Invoice Date, Due Date, Payment Terms, Subtotal, Tax and Total. Discount, Add-ons and Shipping show when the PDF prints them.
- Subtotal is before tax. Tax is its own row, and the card omits it when no line has tax. Total is subtotal + tax.
- `salesInvoiceEmailSummary` reads each value from the PDF's document vars.
- Document-level values the PDF prints (due date, payment terms) come from the same edited template, so an edited due date matches.
- Readable at 390px (single column of rows).

### 4. Send a posted invoice later

- The invoice header offers "Send" when the invoice is posted (locked, not Voided), not yet emailed and not sending. It also stays for "Not sent".
- "Send" needs the Email integration.
- It opens a small dialog: contact (pre-filled with the invoice contact) and CC, the same fields as the Post dialog.
- `sendSalesInvoice` takes the contact and CC and sends through the send path below.
- A person can no longer clear the Post dialog's Send Via select.

### 5. Emailed means delivered to the mail server

- Post with Email no longer triggers `send-email` and stamps sent. It sets `sendQueuedAt` and starts the invoice email job with the chosen contact and CC.
- That job (`sales-invoice-email`) uses the existing `emailPostedInvoice` path, extended to take the contact and CC.
- `emailPostedInvoice` stamps `sentAt`/`sentTo` after the mail server accepts. It writes `sendError` on failure. It clears `sendQueuedAt` either way.
- If every retry fails, the job's failure handler writes `sendError` and clears `sendQueuedAt`.
- New nullable column `salesInvoice.sendQueuedAt`. `salesInvoiceSendState` reads the columns in this order:
  1. `sentAt` → Emailed, or Sent via Stripe when `sentTo` is `Stripe`.
  2. `sendQueuedAt` → Sending….
  3. `sendError` → Not sent, with the Send action.
- Stripe sending is unchanged.

## Design decisions

| Decision | Choice | Why |
|---|---|---|
| Email shape | Summary card, PDF attached | House email rule; the PDF is the single rendering, so they cannot disagree |
| Email scope | Sales invoice only | Keep the branch to the problem; others are follow-ups |
| "Sent" source | Stamp after the mail server accepts (`emailPostedInvoice`) | Already used by Send and recurring billing |
| In-between state | New `sendQueuedAt` column, "Sending…" | Without it a queued send and a never-sent invoice look the same |
| Send later | Dialog with contact + CC | Same choice the Post dialog gives |
| Agreement edit storage | New `documentEdit` type `rentalAgreementInvoice` | Reuses the edit editor, validation, authz and copy (`copyDocumentEdit` precedent) |
| Line key on the agreement | `rentalAgreementLineId` | Stable per unit across months |
| Wording and dates | Wording as name, period text below | Each month still shows its own dates |
| Unit with several rent lines | Every rent line gets the wording | Same unit, same wording |
| Charge lines | Carbon's text | Not asked; YAGNI |
| Period status | Keep "Invoiced", add invoice state badge | Period is invoiced; the badge answers "has it gone out" |

## Acceptance criteria

1. A Draft-only agreement's drafted invoice shows "Draft" beside its number on every period; after posting with Email it shows "Sending…", then "Emailed".
2. Post with Email through a mail server that refuses the connection: the invoice shows "Not sent" and a Send action, never "Emailed".
3. Post with Send Via None: the header offers Send; sending to a chosen contact with one CC emails both and the invoice reads Emailed.
4. The Post dialog's Send Via has no clear button.
5. An invoice with 2 lines at 650.00 and 20% tax emails a card: Subtotal 1,300.00, Tax 260.00, Total 1,560.00. The email attaches the PDF. The card has no line table and fits a 390px screen.
6. An invoice whose due date was changed with Edit document emails that due date.
7. On an agreement with 2 units, "Edit invoice document" sets Unit A's line to "Monthly rental, includes servicing". The next daily run drafts an invoice whose Unit A line prints that wording with its period below; Unit B prints Carbon's text.
8. The same agreement on Post and Email: the posted, emailed PDF prints the wording, with no hand edit.
9. An early invoice of 3 periods prints the wording on all 3 of Unit A's lines, each with its own period.
10. Changing the agreement's edit does not change invoices already drafted.
11. Deleting the agreement deletes its edit; a user without Rental Agreements View cannot read it.

## Open questions

- [x] Email shape — **Answer:** summary card, PDF attached.
- [x] Other document emails — **Answer:** invoice only.
- [x] Send later — **Answer:** small dialog with contact and CC.
- [x] While sending — **Answer:** show "Sending…".
- [x] Period dates with saved wording — **Answer:** wording as name, period text below.
- [x] Unit with several rent lines — **Answer:** every rent line.

## Research

- `.context/research/invoice-send.md`, `.context/research/invoice-email.md` (local, not committed).
- Supersedes the non-goal "editing the template from the preview" in `.ai/specs/2026-11-20-rental-next-invoice-preview.md`.

## Changelog

- 2026-12-10: written.
- 2026-12-10: implemented. Deviations from the design:
  - "Edit invoice document" sits in the header's overflow menu.
  - The email adds Discount, Add-ons and Shipping rows when the PDF prints them.
  - The state list adds "Sent via Stripe".
  - The agreement edit carries no Notes text: the agreement has no customer notes.
- 2026-12-10: review fixes.
  - The invoice email labels each money row with the currency, as the PDF does: "Total (EUR)".
  - A drafted invoice copies every value saved on a unit's row, not only the wording.
  - The period prints under changed wording only. A Line Details the user sets prints in its place.
  - The editor's sample, the Next Invoice preview and the copy use one mapping.
  - The agreement edit cannot change the Issue Date or the Due Date. Each invoice prints its own.
