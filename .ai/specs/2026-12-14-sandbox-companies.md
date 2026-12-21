# Sandbox companies

> Status: in-progress
> Author: Sid
> Date: 2026-12-14

## TLDR

Only Carbon staff can mark a company as a sandbox. A sandbox behaves like a live
company: jobs run, invoices post and integrations sync. The difference is that
nothing it sends reaches an outside address. Every company email and workflow
email passes one gate. In a sandbox, the gate delivers only to the company's
employees and to its allowlist, and it records what it removed. A sandbox never
sends through Stripe. A CI check makes the gate the only way out. Part 1, in the
same change: on cloud, a company without an Email integration stops sending
documents through Carbon's shared mail.

## Overview diagram

```mermaid
flowchart LR
    A["Quote / order / invoice / PO / RFQ email"] --> G
    B["Recurring billing: Post and Email"] --> G
    D["Workflow: Gmail send email"] --> G
    C["Stripe invoice send"] --> S{"sandbox?"}:::new
    S -- "yes" --> X["Refused: Sandbox, Stripe send blocked"]:::new
    S -- "no" --> ST["Stripe emails the customer"]
    G{"outbound gate"}:::new
    G -- "live company" --> OUT["Recipients as addressed"]
    G -- "sandbox" --> F["Keep employees + allowlist"]:::new
    F -- "someone left" --> OUT2["Delivered to them only"]
    F -- "nobody left" --> N["Recorded: Sandbox, not sent"]:::new
    classDef new stroke-dasharray:4 3
```

## Problem Statement

Customers keep a second company to try things before they do them for real.
They call it their sandbox. Carbon has no such concept: the second company is an
ordinary tenant. A customer can restore a backup of the live company into it.
The sandbox then holds real customers, real contact emails and live recurring
billing. The daily billing job drafts, posts and emails real invoices to real
customers from the sandbox.

Two defects make this possible:

1. **The no-integration fallback.** On cloud (multi-tenant), the app does not
   offer Email to a company without an active Email integration
   (`withEmailDelivery`, `SERVER_MAIL_CONFIGURED = SINGLE_TENANT && SMTP_HOST`).
   The backend does not apply the same rule. `companyMailRoute` returns `shared`
   for any company without an active integration. `sendCompanyEmail` then sends
   the document through Carbon's shared mail. Invoice automation (default
   `Post and Email`) never passes through the UI, so it is the path that leaks.
   The comment on `SERVER_MAIL_CONFIGURED` states the intended rule. No code
   enforces it.
2. **No sandbox concept.** A copy of live data emails live customers, even when
   the sandbox has its own Email integration. Customers expect a sandbox to be
   safe by default, whatever they copy into it.

Customer documents on Carbon's shared mail also cost us. We cannot measure or
bill those sends per company. A customer's spam complaints also hurt the sender
reputation that our sign-in emails need.

## Goals

- In a sandbox, nothing reaches an address that the company did not allow. No
  setting, restore or code path can change that.
- People still see the whole process. Documents post, PDFs render, and the gate
  delivers emails to the company's employees.
- Integrations that the customer connects keep working: Xero, QuickBooks, Slack,
  Onshape and workflow webhooks. Testing them is a main reason to have a sandbox.

## Non-goals

- A self-serve "Create a sandbox from this company" action. See Follow-ups.
- Stopping jobs, posting or accounting sync in a sandbox.
- Policing links that a person copies and sends from their own mail client.

## Proposed Solution

### Part 1 — No shared mail for documents on cloud (all companies)

`companyMailRoute(integration, serverMailConfigured, { document })` gets a new
route, `none`. A document resolves to `none` when the company has no active
integration and the server has no server mail. For `none`, `sendCompanyEmail`
returns `{ data: null, error: null }`. Its callers already treat that result as
"no transport". Invoice automation stamps `INVOICE_SEND_NOT_CONFIGURED`, and the
invoice shows in Needs Review.

Invites, sign-in codes and notifications stay on Carbon's shared mail. Change the
test that asserts `companyMailRoute(null, false)` returns `shared`: for a
document, it must return `none`.

What a person sees when a document cannot be emailed:

| Where | What they see |
|---|---|
| An operation that emails a document, from the app, the API or MCP | `refuseWithoutEmailDelivery` refuses it before anything is finalized or posted: "Email isn't set up for this company, so this can't be emailed. Send it without email, or set up Email in Settings → Integrations." |
| Invoice page, after invoice automation | **Not sent**, with a **Set up Email** link beside it. The reason (`INVOICE_SEND_NOT_CONFIGURED`, `@carbon/utils/invoice-send`) says what to do. |
| Daily billing digest | "… need review. 2 not emailed: Email isn't set up (Settings → Integrations)". |
| Settings → Invoicing | A warning box with **Set up Email** when `Post and Email` is picked without Email. |

The 10 operations that check: `postSalesInvoice`, `sendSalesInvoice`,
`finalizeAndSendQuote`, `convertQuote`, `confirmSalesOrder`,
`sendServiceJobEstimate`, `finalizePurchasingRfqAndNotify`,
`sendSupplierQuoteToSupplier`, `finalizePurchaseOrderAndNotify` and
`decidePurchaseOrderApproval` (an approval only: a rejection emails nobody).
`sendSalesInvoice` checks the way the invoice goes out: Stripe in a sandbox is
refused with `STRIPE_SEND_SANDBOX_BLOCKED`, as `postSalesInvoice` refuses it.
A digital quote that the customer accepts is not refused: no person sent it.
Its order is not emailed, and the sales person (else the digital quote group)
gets a `SalesOrderNotEmailed` notification to send it themselves.

### Part 2 — Sandbox companies

**The flag and the allowlist.** Both go on `company`:
`company.isSandbox` and `company.sandboxRecipients`. The reason: the `company`
row is structural, and a backup never carries it (`STRUCTURAL_TABLES`).

- A restore of live data into a sandbox cannot clear the flag.
- A restore of a sandbox backup into a live company cannot set the flag.
- A restore does not erase the allowlist. `companySettings` travels with a
  backup, so an allowlist there would reset on every restore.

**Employees.** The gate keeps an address when it belongs to an employee of the
company. An employee is one of 2 things:

1. A `userToCompany` row with `role = 'employee'` for the company.
2. An `invite` row with `role = 'employee'`, no `acceptedAt` and no `revokedAt`.

`userToCompany.role` also holds `customer` and `supplier` portal users. Those are
outside addresses, and the gate removes them. The `invite` case lets a sandbox
invite a new employee: the invite email leaves before the membership exists.

**The gate.** Two functions in `packages/jobs/src/email/outbound.ts`:

```ts
// Pure. No I/O, so it needs no mocks to test.
keepSandboxRecipients(
  recipients: { to: string[]; cc: string[]; bcc: string[] },
  policy: { employeeEmails: Set<string>; allowlist: string[] }
) → { kept: { to; cc; bcc }; removed: string[] }

// One read: the flag, the allowlist, and which of these addresses are employees.
readOutboundPolicy(serviceClient, companyId, addresses: string[])
  → { isSandbox: boolean; allowlist: string[]; employeeEmails: Set<string> }
```

- For a live company, the gate returns the recipients unchanged.
- An allowlist entry is an exact address or `@domain`. The match ignores case.
- A recipient is kept only when it is one bare address. A list ("a, b") or a
  display name ("Name <a>") is removed even on an allowed domain: the
  transport splits it into the addresses inside.
- If `kept.to` is empty and `kept.cc` is not, the gate moves `cc` to `to`;
  else, if only `bcc` is left, it moves `bcc` to `to`.
- `sendCompanyEmail` already reads the `company` row for its name. Add
  `isSandbox` and `sandboxRecipients` to that select. No new round trip.
- **Fail closed means throw.** If the read fails, `sendCompanyEmail` throws, as it
  does today, and the Inngest step retries. The gate never guesses the flag.

**Exits.** The gate runs at every exit to an outside address:

| Exit | Where the gate runs | Sandbox behaviour |
|---|---|---|
| Company email: shared mail, own SMTP/Resend, Gmail | `sendCompanyEmail` in `packages/jobs/src/email/company-email.ts`, before it picks a transport | Filter to/cc/bcc. Add `[Sandbox]` to the subject. Send to the addresses left. If none are left, do not send. |
| Stripe invoice send | `sendPostedSalesInvoiceViaStripe` in `packages/stripe/src/send-sales-invoice.server.ts` | Refuse before any Stripe call. The job stamps `sendError`; the ERP Post shows the reason. |
| Workflow Gmail action (`gmail_send_email`) | `runIntegrationAction` in `packages/jobs/src/workflows/actions/integration.ts` | Filter the recipient props the same way. |

Notes on the exits:

- The gate covers all mail through `sendCompanyEmail`, not only `document: true`.
  A new caller that forgets the `document` flag is still gated.
- The ERP's Post and invoice automation both call `sendPostedSalesInvoiceViaStripe`.
  The check reads `company.isSandbox` there, so both paths refuse a sandbox.
- Carbon has one Stripe platform key, so production sends are always live. A
  sandbox therefore refuses every Stripe send. There is no test-mode path.
- The workflow allowlist (`packages/jobs/src/workflows/integrations/allowlist.ts`)
  already holds a reviewed decision per prop. `recipientProps` names the Gmail
  recipient props (`receiver`, `cc`, `bcc`) and a calendar event's `attendees`.
  `runIntegrationAction` filters them. If nobody is left, a Gmail step fails with
  "Sandbox: not sent"; a calendar event is still created, with no guests.
- The other `sendEmail` callers send sign-in codes, onboarding, the changelog and
  the weekly digest. They email Carbon users only, so the gate does not cover
  them.

**What a filtered send leaves behind.** The person must see what happened.

`sendCompanyEmail` returns 2 new fields: `deliveredTo` and `removed`. Today the
invoice code writes `sentTo` from the addresses it asked for. It must write
`sentTo` from `deliveredTo`.

| Result | `sentAt` | `sentTo` | `sendError` |
|---|---|---|---|
| Delivered, nothing removed | set | `a, b` | null |
| Delivered to employees, outside removed | set | `a (Sandbox: removed c)` | null |
| Nobody left | null | null | `Sandbox: not sent. Removed c` |
| Stripe send in a sandbox | null | null | `Sandbox: Stripe send blocked` |

- The invoice page and Needs Review already show `sentTo` and `sendError`.
- A person's Post with Email in the ERP queues the email. In a sandbox, it adds
  "(Sandbox: sent only to your team and allowlist)" to `sentTo`.
- The gate logs every filtered send for Axiom: `companyId`, kept count and
  removed count. The log holds no addresses.

**The allowlist.** `company.sandboxRecipients TEXT[]` holds exact addresses and
`@domain` entries. It starts empty. Company admins edit it in
Settings → Company. The field shows only in a sandbox. The existing `UPDATE`
policy on `company` (`settings.company_update`) already limits who can write it.

**Who sets the flag.** Only Carbon staff set or clear the flag. A company admin
cannot change it.

1. Settings → Company shows a "Sandbox" switch only when
   `isInternalEmail(user.email)`.
2. The route action checks `isInternalEmail` again on the server.
3. The action writes `isSandbox` with the service role.
4. A `BEFORE UPDATE` trigger on `company` (`guard_company_sandbox_flag`) rejects
   a change to `isSandbox` when the request role is `anon` or `authenticated`.
   RLS cannot do this: a policy limits rows, not columns. It copies
   `guard_company_settings_console_enabled`.
5. `recordSandboxChange` logs who changed the flag, and from what to what. The
   audit log has no company entity, so the server log keeps the record.

A staff member sees the switch only in a company they belong to. For other
companies, staff set the flag with SQL.

**Visible state.**

- Every page of a sandbox company shows a "Sandbox" badge in the top bar. The
  badge stays in view while a send modal is open, so the modals get no note of
  their own.
- The app shell reads the company through the `companies` view. A view freezes
  its columns, so `20261214182924_sandbox-companies-view.sql` recreates it.
- Every email from a sandbox has `[Sandbox]` at the start of its subject. A
  person can then tell a sandbox copy from a live copy.

**The gate is the only way out.** A new `@carbon/checks` rule enforces 3 limits:

1. Only `@carbon/lib`'s mail files import `nodemailer` or `resend`. The SMTP
   check in `packages/ee/src/email/hooks.server.ts` imports it to verify
   credentials and sends nothing.
2. Only `company-email.ts` calls `deliverEmail`, `createSmtpTransport` and
   `sendViaGmail`. Only 4 system-mail files import `sendEmail`.
3. Only `packages/stripe/src/connect.server.ts` calls `stripe.invoices.send*`.
   Only `send-sales-invoice.server.ts` calls `createAndSendConnectInvoice`.

The lint rule is `carbon/outbound-mail-through-gate`
(`ci/checks/src/oxlint/rules/outbound-mail-through-gate.ts`).

If a new code path emails a customer without the gate, CI fails.

### Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Where the flag lives | `company.isSandbox` | A backup never restores the `company` row, so a copy of live data cannot turn a sandbox live. An admin can switch off an Email-integration "test mode", and it does not cover Stripe or workflows. |
| Where the allowlist lives | `company.sandboxRecipients` | On `companySettings`, every restore would erase it. |
| Who counts as inside | Employees and pending employee invites | `userToCompany` also holds customer and supplier portal users. They are outside addresses. |
| Gate scope | All mail through `sendCompanyEmail` | `document` is an opt-in flag. A gate on it fails open when a caller forgets it. |
| Block or redirect | Deliver to employees and the allowlist; remove the rest | Customers use the sandbox to see the process. A silent drop shows them nothing. |
| Per-document "send anyway" | Not offered | It is the exact hole that caused the incident: one click on a restored invoice. The live company sends to real customers. |
| Stripe | Refuse every send | Stripe emails the customer itself, and Carbon has no test-mode key in production. |
| Accounting sync, Slack, workflow webhooks | Not gated | The customer connects them and chooses the target. Testing them is why sandboxes exist. |
| Failure to read the flag | Throw and retry | A guess in either direction is wrong: it sends a sandbox email, or it marks a live invoice "Sandbox: not sent". |
| Column protection | Trigger, not RLS | RLS limits rows. `settings.company_update` lets an admin write any `company` column. |
| Enforcement | Gate plus a CI check on imports and call sites | A flag protects only the paths that read it. The check covers the paths that do not exist yet. |

## Data Model Changes

```sql
ALTER TABLE "company"
  ADD COLUMN "isSandbox" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN "sandboxRecipients" TEXT[] NOT NULL DEFAULT '{}';

-- guard_company_sandbox_flag: BEFORE UPDATE on "company". It raises
-- insufficient_privilege when "isSandbox" changes and
-- current_setting('role', true) is 'anon' or 'authenticated'.
```

The migrations are `20261214181627_sandbox-companies.sql` (columns and trigger)
and `20261214182924_sandbox-companies-view.sql` (the `companies` view).

- `company` is production-critical. The change adds 2 columns with defaults and
  needs no backfill.
- Run `pnpm run generate:types` after the migration.
- Run `pnpm db:check:backups`. `company` is not in the backup catalog, so the
  baseline must not change.

## API / Service Changes

- `companyMailRoute` takes `document` and gets the route `none` (Part 1).
- New `getCompanySandbox` in `@carbon/database/sandbox`: the one read of the
  flag and the allowlist. Email, Stripe, the ERP invoice stamp and both
  settings operations call it. Its flag is `enabled`, so a raw column read
  stands out. The `carbon/sandbox-read-through-helper` lint rule refuses any other select
  of the 2 columns (string or Kysely array), and in server code any
  `.isSandbox` or `.sandboxRecipients` field read, so a later exit (an
  accounting connect, a workflow webhook) reads the rule the same way.
- New `keepSandboxRecipients`, `filterOutbound` and `sandboxSendRecord` in
  `packages/jobs/src/email/outbound.ts`.
- `sendCompanyEmail` calls the gate and returns `deliveredTo` and `removed`.
- `emailLockedInvoice` writes `sentTo` from `deliveredTo`.
- `sendPostedSalesInvoiceViaStripe` refuses a sandbox.
- `runIntegrationAction` filters the props that `recipientProps` names.
- `updateSandboxRecipients` (Settings → Company, `settings.company` Edit) writes
  the allowlist, for a sandbox only.
- `updateCompanySandbox` sets `isSandbox`: `refuseUnlessCarbonStaff`, then a
  service-role write, then `recordSandboxChange`.
- Settings → Invoicing says "Email is not set up" when `Post and Email` is
  picked without the Email integration (Part 1).

## Edge cases

| Case | Result |
|---|---|
| Restore into a sandbox | The flag and the allowlist both stay. Safe. |
| Restore of a sandbox backup into a live company | The flag and the allowlist do not travel. Safe. |
| An email with only outside recipients | The gate sends nothing and records the removed addresses. |
| Mixed recipients (an RFQ email copies the sender) | The sender gets the email. The gate removes the supplier and lists the address. |
| A customer portal user gets a document | The gate removes the address: the role is `customer`, not `employee`. |
| A new employee invite in a sandbox | The gate keeps the address: a pending `invite` row exists. |
| A customer or supplier portal invite in a sandbox | The gate removes the address. Add it to the allowlist to test the portal. |
| Recurring billing in a sandbox | The job keeps drafting and posting. The gate filters only the email. |
| Staff turn the flag off | Nothing sends by itself. A posted invoice with `sendError` goes out only when a person clicks Send. |
| A restored workflow with a webhook step | The step calls its address. The gate does not cover webhooks. |

Known limit: a backup carries workflows, and a restored workflow stays published
(`publishedVersionId`). Its webhook step
(`packages/jobs/src/workflows/actions/webhook.ts`) needs no connection. A copy of
a live workflow can therefore call the live address from the sandbox. Tell the
customer to check the workflows in a sandbox after a restore.
<!-- UNVERIFIED: no test or trace shows a restored workflow running. -->

## Testing

- Part 1: a `companyMailRoute` unit test. A document with no integration and no
  server mail returns `none`. Invoice automation stamps "not configured".
- `keepSandboxRecipients` unit tests:
  1. It keeps an employee, an exact allowlist entry and an `@domain` entry.
  2. It removes a customer portal user and an unknown address.
  3. It moves `cc` to `to` when `to` is empty.
  4. The match ignores case.
- `tests/integration/platform/sandbox-mail.test.ts`: `filterOutbound` keeps an
  employee, a pending employee invite and an allowlist address, and removes a
  customer and a portal user. A live company passes unchanged. `sendCompanyEmail`
  sends nothing when every recipient is outside the sandbox.
- `tests/integration/sql/rpc-privileges.test.sql`: an `authenticated` update of
  `isSandbox` raises, the allowlist stays writable, and the server can change
  the flag.
- Not covered by a test: the Stripe refusal and the workflow Gmail filter. Both
  call `filterOutbound` or read `isSandbox` in one line.
- A restore test: restore a live backup into a sandbox. `isSandbox` stays true
  and `sandboxRecipients` does not change. The test fails if someone removes
  `company` from `CATALOG_EXCLUDED_TABLES`.
- `@carbon/checks`: the rule fails on a fixture that imports `nodemailer` from an
  ungated file.

## Rollout

1. Ship Part 1 and Part 2 in one pull request. Before the release, tell the
   owners of the 4 cloud companies that sent documents through the fallback in
   the last 30 days: 1 by invoice automation, 3 by `finalizeAndSendQuote` over
   MCP.
2. Set `isSandbox` for the sandbox in the incident.
3. Review the 39 US and EU companies whose names suggest a sandbox, test, demo or
   training company. Do this with their owners. Never set the flag from a name
   alone.

## Observability

- The gate logs every filtered send: `companyId`, exit, kept count and removed
  count.
- Axiom shows sandbox blocks per day. A sudden rise means someone uses a sandbox
  for live work.

## Open Questions

None.

## Resolved

- Who sets `isSandbox`: Carbon staff only (2026-12-14). Company admins cannot set
  or clear it.
- The allowlist starts empty (2026-12-14). Employees already pass the gate. A
  domain added by default can match outside addresses.
- Workflow webhook steps stay on in a sandbox (2026-12-14). The customer chose
  the address. See the known limit in Edge cases.
- A restore does not offer "Make this a sandbox" in this version (2026-12-14).
  Staff set the flag in Settings → Company after the restore.

## Follow-ups

- A self-serve "Create sandbox from this company" action: new company, restore
  and flag in one step. It includes the "Make this a sandbox" choice on a restore.
- A warning when 2 companies push to the same accounting organisation.

## Changelog

- 2026-12-14: draft.
- 2026-12-14: design review against the code. 9 corrections:
  1. "Own users" became employees and pending employee invites.
  2. The allowlist moved from `companySettings` to `company`.
  3. A trigger protects `isSandbox`; RLS cannot.
  4. A failed flag read throws; the gate no longer guesses.
  5. The Stripe check moved to `@carbon/jobs`, and a sandbox refuses every send.
  6. `sendCompanyEmail` returns `deliveredTo`; the invoice writes `sentTo` from it.
  7. The gate covers all company mail, not only documents.
  8. The CI check also limits `nodemailer` and `resend` imports.
  9. The flag change is recorded; the audit log did not cover it.
- 2026-12-14: built in one phase. Changes from the draft:
  1. The Stripe check is in `sendPostedSalesInvoiceViaStripe`: the ERP's Post
     also sends through it, so a check in the job alone missed that path.
  2. The `companies` view is recreated, so the app shell sees the new columns.
  3. The top bar badge replaces a note in each of the 7 send modals.
  4. The server log records each flag change; the audit log has no company entity.
- 2026-12-15: one read of the sandbox rule (`getCompanySandbox`) and a check
  that refuses other selects, so phase 2 (sandboxes cloned from production)
  adds its checks in one place.
