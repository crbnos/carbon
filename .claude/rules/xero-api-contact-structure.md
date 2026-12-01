---
description: Xero Contact data structure and how Carbon maps customer/supplier <-> Xero Contact
paths:
  - packages/ee/src/accounting/providers/xero/entities/contact.ts
  - packages/ee/src/accounting/providers/xero/models.ts
  - packages/ee/src/accounting/providers/xero/provider.ts
  - packages/ee/src/accounting/core/models.ts
---

# Xero Contacts

How a Carbon customer or supplier syncs to one Xero Contact, and how Carbon
talks to the Xero API.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# Unit tests of the Xero provider and its syncers
cd packages/ee && pnpm exec vitest list src/accounting/providers/xero
```

- The contact rules in that list are the provider's counterpart and
  enumeration tests in `provider.test.ts`, and the employee Contact tests.
  `ContactSyncer` itself has no test.

Write a title as the rule ("a name cannot break the query"), never as the
mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- Phones map by `PhoneType`, never by position: `DEFAULT` is the work phone,
  `MOBILE` the mobile, `FAX` the fax, `DDI` the home phone (`ContactSyncer`).
- `Website` and the whole `Addresses` array sync both ways.
- A Contact that is both customer and supplier has two mapping rows, one per
  `entityType`; `getRemoteId` and `getLocalId` check both.
- A local upsert with no first name uses the Contact's `Name`.
- A local fetch takes the contact with an email first (`contactsWithEmailFirst`)
  and falls back to the party's own phone for the work phone.
- A 401 refreshes the token once and retries the request once
  (`XeroProvider.request`).

## Where to start reading

- The mapping both ways and the local writes: `ContactSyncer`.
- The wire shape: `Xero.ContactSchema` in `models.ts`.
- Name match before create: `resolveOrCreateRemoteCounterpart`.
- Master-data import: `listRemoteEntityIds`.
- Every request, headers and token refresh: `XeroProvider.request`.

## Domain terms

- **One Contact, two Carbon records** — Xero has no customer or supplier
  object. `IsCustomer` and `IsSupplier` flags on one Contact back both.
- **`UpdatedDateUTC`** — a .NET date string like `/Date(1234567890000+0000)/`,
  not ISO. Read it with `parseDotnetDate`.
- **`PhoneType`** — `DDI`, `DEFAULT`, `FAX`, `MOBILE` only. There is no `WORK`
  or `HOME`.
- **`ContactStatus`** — modeled as `"ACTIVE"` only. Carbon derives no active
  flag from it.
- **Unique names** — Xero refuses two active Contacts with one `Name`. So an
  exact name match is an identity. Two matches (an archived twin) are
  ambiguous, and Carbon creates rather than guesses.
- **The `where` filter** — Xero filters with a query string such as
  `Name=="Acme"`. Quote and percent-encode the value (`findRemoteCandidates`).
- **Pages** — Xero returns 100 Contacts per page. A short page is the last one;
  running out of pages proves nothing.
- **Tenant** — every call sends the `xero-tenant-id` header beside the bearer
  token.
- **Scopes** — granular (`packages/ee/src/xero/config.tsx`). Xero retired the
  broad `accounting.transactions` scope for new apps. A tenant connected before
  `accounting.reports.trialbalance.read` was added gets 401 or 403 on the trial
  balance and must reconnect.

## Never

- Read `Phones[0]` or `Addresses[0]` as "the" phone or address.
- Parse `UpdatedDateUTC` as an ISO date.
- Import customers through an `IsCustomer==true OR IsSupplier==true` filter.
  Filter each kind on its own.
- Add an external-id column to `customer` or `supplier`. Link through
  `createMappingService`.

## How it connects

- **Sync engine** — `ContactSyncer` extends `BaseEntitySyncer`; see
  `.claude/rules/accounting-sync-handlers.md`.
- **sales, purchasing** — writes `customer`, `supplier`, their tax rows, and
  the `contact` linked through `customerContact` or `supplierContact`.
- **Webhooks** — a Contact event queues a customer or vendor pull; see
  `.claude/rules/xero-webhooks.md`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- Sync engine: `.claude/rules/accounting-sync-handlers.md`
- The package: `packages/ee/AGENTS.md`
