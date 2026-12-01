---
description: Stripe billing, plans, and edition/plan gating for Carbon Cloud
paths:
  - packages/stripe/**
  - packages/ee/src/plan*.ts
  - packages/database/supabase/migrations/*billing*.sql
  - apps/erp/app/routes/api+/webhook.stripe.ts
  - packages/jobs/src/inngest/functions/scheduled/weekly.ts
  - packages/jobs/src/inngest/functions/scheduled/inactive-companies.ts
  - packages/jobs/src/inngest/functions/scheduled/purge-company.ts
---

# Billing System

Carbon Cloud's own subscription billing: plans, the Stripe sync, who may manage
billing, the plan and edition gates, and the deletion of companies that stopped
paying. Stripe Connect (a company billing its own customers) is in
`packages/stripe/AGENTS.md`.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# What a plan grants, the early-access lists
cd packages/ee && pnpm exec vitest list src/plan
# Who owns the company and may hand it on
cd packages/database && pnpm exec vitest list src/access/owner
# Which companies are inactive, warned, due, purged
cd packages/jobs && pnpm exec vitest list src/inngest/functions/scheduled/inactive-companies
cd packages/jobs && pnpm exec vitest list src/inngest/functions/scheduled/purge-inactive-companies
cd packages/jobs && pnpm exec vitest list src/inngest/functions/scheduled/purge-company
# The ownership transfer and the purge, against a real database
cd e2e && pnpm exec vitest list database/settings/transfer-company-ownership database/platform/purge-company
```

The Stripe sync itself has no test (see `packages/stripe/AGENTS.md`).

Write a title as the rule ("keeps a planless company whose group has a paying
company"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- **Gating is a no-op off Cloud.** `companyHasPlan`, `requirePlan` and
  `getPlan` pass every self-hosted edition and every bypass-listed company.
- `companyHasFeature` and `requireFeature` are the same, except that the
  Community edition always fails them.
- A plan read is cached in Redis for 5 minutes (`getCompanyPlanId`).
  `syncStripeDataToKV` clears the key when it writes. Any other change, such
  as a hand-edited plan row or a group owner change, takes up to 5 minutes, or
  `DEL companyPlan:<companyId>` in Redis.
- The client's plan (`getPlan`, read by `apps/erp/app/routes/x+/_layout.tsx`)
  comes from the same `companyPlan` mirror as the server gates, so the UI and
  the API agree.
- Right before a purge, the company, its group's plan rows, the bypass lists,
  the group owner and the warning are read again in the purge's transaction.
  A plan bought or an owner changed after the warning stops the delete
  (`isStillDueForDeletion`).
- A seat count leaves out `@carbon.ms` users
  (`updateSubscriptionQuantityForCompany`).

## Where to start reading

- A Stripe event: `processStripeEvent`, then `syncStripeDataToKV`
  (`packages/stripe/src/stripe.server.ts`).
- What each feature needs: `FEATURE_PLANS` (`packages/ee/src/plan.ts`).
- The server gates: `packages/ee/src/plan.server.ts`.
- The owner check: `requireCompanyOwner` (`@carbon/auth/company.server`).
- The weekly cleanup: `weeklyFunction`
  (`packages/jobs/src/inngest/functions/scheduled/weekly.ts`), then
  `purgeCompany`.

## Domain terms

- **Edition** — `CARBON_EDITION`: cloud, enterprise, community or test.
  Billing exists only on Cloud.
- **Plan** — a `plan` row keyed by a natural id (`STARTER`, `BUSINESS`,
  `PARTNER-300`). Compare after `normalizePlanId`, which folds every partner
  tier into `Plan.Partner`.
- **`companyPlan`** — the subscription, one row per paying company, `id` equal
  to the company id. Only the Stripe checkout and sync write it. There is no
  subscription table.
- **Bypass** — `STRIPE_BYPASS_COMPANY_IDS` and `STRIPE_BYPASS_USER_IDS`. A
  bypassed company passes every gate and gets a synthetic Partner
  subscription with no Stripe call.
- **Owner** — the company group's `ownerId`. Only the owner manages billing;
  Settings → Billing at Edit is needed as well, never instead. An API key or a
  job is never the owner. Stripe webhooks and the seat sync are not user calls
  and check no owner.
- **Inactive** — a company with no plan row, in a group where no company has
  one, more than 7 days old, and not protected. The group is the unit: a
  paying customer's second company has no row of its own.
- **Protected** — a bypassed company, or a group whose owner is bypassed or has
  an internal email (`isCarbonOwnedCompany`).
- **Canceled** — the customer cancelled at period end and the period is still
  paid. It is not inactive. The plan row goes when the subscription ends.
- **Warned first** — the weekly job emails the group owner
  (`CompanyDeletionWarningEmail`) and deletes on or after the date it named. A
  company with no group owner is never warned, so never deleted.
- **Manual purge** — `purge-inactive-companies`, run only by Invoke in the
  Inngest dashboard on Cloud. It deletes without a warning. It is a dry run
  unless the payload says `{ "dryRun": false }`.

## Never

- Write `companyPlan` subscription state outside `syncStripeDataToKV`.
- Use `companyHasPlan` or `requirePlan` for a feature Community must not have
  (role authoring, console mode). Off Cloud they pass. Use `companyHasFeature`
  or `requireFeature`.
- Add an update policy to `companyGroup`. Ownership changes go through
  `setCompanyGroupOwner` as the system.
- Delete a company's storage inside the purge transaction. Storage waits on
  the open transaction until it times out; `removeCompanyFiles` runs first.
- Test plan logic off Cloud. Set `CARBON_EDITION=cloud` and use a company that
  is not bypassed.

## How it connects

- **@carbon/stripe** — the Stripe client, the webhook handler and the sync.
- **@carbon/auth** — `getCompanyPlanId` (also read by the API-key gate in
  `requirePermissions`), the owner checks.
- **settings** — the Billing page, `transferCompanyOwnership`, and
  `canManageBackups` (staff, or the `BACKUPS` feature).
- **MCP** — the `MCP` feature gates `POST /api/mcp` with `companyHasFeature`.
- **backups** — the purge wipes tables in replica mode, as a restore does;
  without that permission (`canSetReplicationRole`) it falls back to a plain
  cascade, which fails for a company that ever posted.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
pnpm exec turbo run typecheck --filter=@carbon/jobs
```

## Design records

- `.ai/specs/2026-08-19-licensing-entitlement-system.md`
- `.claude/rules/commercial-licensing.md`
- `packages/stripe/AGENTS.md`, `packages/ee/AGENTS.md`
