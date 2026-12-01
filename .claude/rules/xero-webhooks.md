---
description: Inbound Xero webhook endpoint — signature/intent verification and how events queue the accounting sync job
paths:
  - "apps/erp/app/routes/api+/webhook.xero.ts"
  - "packages/ee/src/accounting/core/service.ts"
  - "packages/ee/src/accounting/providers/xero/**"
---

# Xero Webhooks

The inbound Xero webhook: how a delivery is verified, which company it belongs
to, and how its events queue the accounting sync.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# Database tests: run on every pull request (the Xero block of the file)
cd e2e && pnpm exec vitest list database/integrations/webhooks
# Unit test beside the route
cd apps/erp && pnpm exec vitest list app/routes/api+/webhook.xero
```

Write a title as the rule ("refuses a tenant id that is only a company's id"),
never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- An empty body or `{}` is Xero's intent-to-receive check and answers 200 with
  an empty body.
- A bad signature, bad JSON or a bad shape all answer 401, not 400.
- A Contact flagged both customer and supplier queues two entities, `customer`
  and `vendor`. A Contact with neither flag is skipped.
- An event category other than `CONTACT` or `INVOICE` is logged and skipped,
  and the delivery still succeeds.
- A tenant whose accounting sync is turned off is skipped before any Xero call
  (`isAccountingSyncEnabled`).

## Where to start reading

- The route: `action` in `apps/erp/app/routes/api+/webhook.xero.ts`.
- The signature: `verifySignature` in the same file.
- Which company a tenant is: `getAccountingIntegration`, then
  `getStoredTenantId`.
- The job it queues: `packages/jobs/src/inngest/functions/integrations/sync-external-accounting.ts`.

## Domain terms

- **Signature** — `x-xero-signature` is the base64 HMAC-SHA256 of the raw body,
  keyed by `XERO_WEBHOOK_SECRET`. Hash the raw text, never re-serialized JSON.
- **Fail closed** — with `XERO_WEBHOOK_SECRET` unset every delivery is 401.
  The variable stays optional so an instance without Xero still boots.
- **Tenant binding** — `getAccountingIntegration` matches a company id OR a
  stored tenant id. The route trusts the row only when its own stored tenant
  equals the event's `tenantId`.
- **Thin events** — an event carries only a category, a type and a
  `resourceId`. The route calls Xero back (`GET /Contacts/{id}`,
  `GET /Invoices/{id}`) to learn the Carbon entity type, so a slow Xero slows
  the answer.
- **`ACCREC` and `ACCPAY`** — an `ACCREC` invoice is a sales `invoice`; an
  `ACCPAY` invoice is a purchase `bill`.
- **No payment webhook** — Xero sends none. Paying an invoice fires an Invoice
  update, so the route also queues one `payment` pull per payment on the
  invoice. The accounting pull sweep stays the guarantee.
- **`trigger`** — an Inngest event send (`carbon/sync-external-accounting`),
  one per tenant, with `syncType: "webhook"`.

## Never

- Read the body as JSON before verifying the signature.
- Trust the integration row `getAccountingIntegration` returns without the
  tenant re-check.
- Answer non-2xx for an event category Carbon does not read. Xero would count it
  as a failed delivery.

## How it connects

- **Accounting sync** — the queued job runs the syncers; see
  `.claude/rules/accounting-sync-handlers.md`.
- **Contacts** — what a Contact pull writes: `.claude/rules/xero-api-contact-structure.md`.
- **env** — `XERO_WEBHOOK_SECRET` is declared in `packages/env/src/schema.ts`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- Sync engine: `.claude/rules/accounting-sync-handlers.md`
- The package: `packages/ee/AGENTS.md`
