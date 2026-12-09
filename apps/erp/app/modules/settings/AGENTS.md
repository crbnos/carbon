# Settings Module

## Rules no test proves yet

- A location's inspection and rejected storage units must be active units at that location (`updateQualitySettings`).
- A controlled environment cannot turn audit logging off (`disableCompanyAuditLog`).
- A company has one template per document type (`upsertDocumentTemplate`).
- Deactivating an integration runs its uninstall step and drops its cached health (`deactivateCompanyIntegration`).

## Domain terms

- Company settings — one `companySettings` row per company. Its `id` is the company id. It has no `companyId` column.
- Company group — companies that share a `companyGroupId`: a parent and its subsidiaries. `account` and `currency` belong to the group.
- Sequence — the numbering behind a readable id. `getNextSequence` consumes a number. `getCurrentSequence` only previews the next one.
- Document section — reusable header, body or footer text. Built-in sections live in code; a stored row with the same id replaces one. A template points at its sections with no foreign key, so a deleted section is skipped at render.
- Owner — the user who owns the company group. Billing and the ownership transfer need the owner, on top of the page permission.
- Responsible employee — who owns an MRP action. The ladder is item, item group at a location, location, company default.

## Never

- Write a whole `companySettings` row. A page writes only the fields sent.
- Issue a document number with `getCurrentSequence`.
- Store or log a raw API key.
- Write an integration or a custom field definition without clearing its cache (`clearCompanyIntegrationCache`, `clearCustomFieldsCache`).
- Redirect a flag-, plan- or environment-gated page to its own module root when it is off: `moduleIndexLoader` can send the person back. Use `path.to.authenticatedRoot`.

## How it connects

- resources — a location's staffing rule, planning owner and goods-in storage units are saved from settings pages, on the location's own row.
