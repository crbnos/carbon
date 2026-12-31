# Customer & Supplier Database Schema

The tables behind customers, suppliers, their contacts, locations, payment and shipping terms, and the `customers` and `suppliers` views.

The columns are in `packages/database/src/types.ts`; the newest migration wins.

## The rules are the test titles

```bash
cd tests && pnpm exec vitest list integration/purchasing/supplier-stages
cd tests && pnpm exec vitest list integration/sales/sales-guards integration/purchasing/purchasing-guards
# The update operations: what each refuses, clears and keeps
cd tests && pnpm exec vitest list integration/sales/party-defaults-refusals integration/sales/party-update-clears integration/sales/contact-update integration/sales/location-address-update integration/purchasing/party-location-contact-update
```

- The readable id's sequence: `tests/integration/sql/document-sequence.test.sql`.
- The policies: `tests/integration/sql/authz-pieces.test.sql`.

Few tests cover these tables directly. Write a title as the rule ("deleting a stage clears it and leaves the supplier status"), never as the mechanism.

## Rules no test proves yet

- When the last `customerContact` or `supplierContact` row of a contact goes (a delete, a cascade, or a move to another contact), the contact is deleted (`sync_delete_unlinked_contact`). It does nothing while `app.sync_in_progress` is set.
- A new customer or supplier gets its payment and shipping rows and its org group (`sync_create_customer_entries`, `sync_create_supplier_entries`, `sync_create_customer_org_group`, `sync_create_supplier_org_group`).
- A blank `readableId` is filled from the sequence. An explicit one in the sequence's format moves the counter past it (`sync_advance_document_sequence`).
- A change to a linked contact or address bumps the parent's `updatedAt` (`sync_contact_to_parent`, `sync_address_to_parent`).
- A contact and its link are written in one transaction, after checking the party and the location belong to the company (`insertCustomerContact`, `insertSupplierContact`).

## Where to start reading

- The columns: `customer`, `supplier`, `contact`, `address` in `packages/database/src/types.ts`.
- What fires on each table: `packages/database/src/event-system/attachments.ts`.
- The policies: `packages/database/src/authz/manifest.ts`.
- The views: the newest migration that creates `customers` or `suppliers`.

## Domain terms

- The two families mirror each other — `customer*` tables belong to sales, `supplier*` to purchasing. Each has a type, contacts, locations, a payment row and a shipping row (one per party, keyed by its id), and portal accounts.
- Status is not symmetric — a customer points at the `customerStatus` table (`customerStatusId`). A supplier has an enum column, `supplierStatus` (`supplierStatusType`). There is no supplier status table.
- Supplier stage — `supplierStageId`, an onboarding label for employees. It gates nothing and is separate from the status.
- Default contact — `customer.salesContactId`, `supplier.purchasingContactId`. The invoice contact is on the payment row.
- Contact — shared by both families. `isCustomer` says which side; it is set on insert. A contact has no address: addresses live in `address`, linked through a location. Paperless Parts reuses a contact found by email, so one contact can link to several customers.
- Location — a `customerLocation` or `supplierLocation` row joining the party to an `address`. An address is inserted first, then the location. An import can link one address row to several locations; editing one gives it its own copy of the address (`writeLocationAddress`), but deleting one deletes the address and, by cascade, the others. An address update stamps `updatedAt` on every party whose location holds the row (`sync_address_to_parent`); accounting syncs learn of address edits only from that stamp, so an edit is always an update of the row, never an insert carrying the new values.
- Invoice-to and ship-to party — the payment and shipping rows' `invoice*Id` and `shipping*Id`; empty means the customer or supplier itself. Their location and contact must be that party's (`updatePartyDefaults`).
- Phone and fax — the views take them from the primary contact. The `phone` and `fax` columns on the party tables are not the display source.
- External id — not a column. Read `externalIntegrationMapping`, or the `externalId` the views compute from it.
- `countryCode` — `address.countryCode` references `country`, whose key is the ISO alpha-2 code.

## Never

- Add an `invoicingContactId` column to `customer` or `supplier`.
- Assume `contact.email` is required or unique. It is neither.
- Read the party's `phone` or `fax` column for display. Use the view.
- Insert a contact without its link. Use `insertCustomerContact` or `insertSupplierContact`.

## How it connects

- sales, purchasing — own the operations on each family.
- invoicing — the payment row's invoice party, location and contact.
- integrations — external ids live in `externalIntegrationMapping`.
- customer and supplier portals — `customerAccount`, `supplierAccount`; a customer portal user reads its own customer through the policy.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- `apps/erp/app/modules/sales/AGENTS.md`, `apps/erp/app/modules/purchasing/AGENTS.md`
- `.claude/rules/conventions-database.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/customer-supplier-database-schema.md`, which loads for those files and points here.
