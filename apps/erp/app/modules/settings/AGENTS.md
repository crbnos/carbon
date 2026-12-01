# Settings Module

The company and its subsidiaries, the `companySettings` row, document
templates and sections, sequences, custom fields, integrations, API keys,
printing, audit logs, billing and backups. Every other module reads from here.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the module. List them before you change
anything:

```bash
# Database tests: run on every pull request
cd e2e && pnpm exec vitest list database/settings
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/settings
```

- Browser flows: none for this module. Browser tests are run by hand, not in
  CI, so a rule proven only there can break unseen.
- The database guards of a base-currency change and of document edits:
  `e2e/database/sql/base-currency-change.test.sql`,
  `e2e/database/sql/document-edit-authz.test.sql`.
- What a backup covers and what a purge removes:
  `e2e/database/platform/backup-scope.test.ts`,
  `e2e/database/platform/purge-company.test.ts`.

Write a title as the rule ("a settings page writes only the fields sent"),
never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A location's inspection and rejected storage units must be active units at
  that location (`updateQualitySettings`).
- A controlled environment cannot turn audit logging off
  (`disableCompanyAuditLog`).
- Editing a built-in section saves the company's own copy under the same id
  (`upsertDocumentSection`, `isBuiltInSectionId`).
- A company has one template per document type (`upsertDocumentTemplate`).
- Deactivating an integration runs its uninstall step and drops its cached
  health (`deactivateCompanyIntegration`).
- Marking an integration installed never overwrites its stored settings
  (`markIntegrationInstalled`).
- Clearing an item group's planning owner deletes the row
  (`upsertItemPostingGroupResponsibility`).
- Writing the missing journals needs Edit on settings and on journal entries
  (`writeMissingJournals`).

## Where to start reading

- Every settings page's save: `saveCompanySettings`, under one
  update operation per page (`updatePlanningSettings`, `updateSalesSettings`).
- A base-currency change: `getBaseCurrencyChange`,
  `updateCompanyWithBaseCurrencyChange`.
- A new company and what it is seeded with: `createCompany`, `seedCompany`.
- Custom field values on any record: `setRecordCustomFields`.
- A template preview from a real record: `buildPreviewProps`.
- Backups: `exportCompanyBackup`, `startCompanyRestore`.

## Domain terms

- **Company settings** — one `companySettings` row per company. Its `id` is
  the company id. It has no `companyId` column.
- **Company group** — companies that share a `companyGroupId`: a parent and
  its subsidiaries. `account` and `currency` belong to the group.
- **Sequence** — the numbering behind a readable id. `getNextSequence`
  consumes a number. `getCurrentSequence` only previews the next one.
- **Document section** — reusable header, body or footer text. Built-in
  sections live in code; a stored row with the same id replaces one. A
  template points at its sections with no foreign key, so a deleted section
  is skipped at render.
- **Preview record** — a document type previews a real record only when it is
  in `LIST_CONFIG` and `buildPreviewProps` has an arm for it. Others show
  sample data.
- **API key** — only `keyHash` and `keyPreview` are stored. The raw key is
  returned once, on create.
- **Owner** — the user who owns the company group. Billing and the ownership
  transfer need the owner, on top of the page permission.
- **Responsible employee** — who owns an MRP action. The ladder is item, item
  group at a location, location, company default.
- **Logo** — `company` stores a storage path, not a URL. Readers add the
  prefix.
- **Withheld integration** — an internal-only integration a customer cannot
  install yet.

## Never

- Write a whole `companySettings` row. A page writes only the fields sent.
- Issue a document number with `getCurrentSequence`.
- Store or log a raw API key.
- Write an integration or a custom field definition without clearing its
  cache (`clearCompanyIntegrationCache`, `clearCustomFieldsCache`).
- Change `company.baseCurrencyCode` outside
  `updateCompanyWithBaseCurrencyChange`. The database refuses it.
- Redirect a flag-, plan- or environment-gated page to its own module root when it is off: `moduleIndexLoader` can
  send the person back. Use `path.to.authenticatedRoot`.

## How it connects

- **shared** — approval rules and custom field schemas are read there; their
  screens are in `apps/erp/app/modules/settings/ui/`.
- **accounting** — the accounting page writes two default accounts and the lease
  policy; the cutover is the accounting module's.
- **resources** — a location's staffing rule, planning owner and goods-in
  storage units are saved from settings pages, on the location's own row.
- **production** — a staffing change re-plans the location.
- **users** — employee types and their permissions; console mode writes the
  Console Operator type through `@carbon/ee`.
- **every document module** — reads `getCompanySettings` and
  `getNextSequence`, and supplies the readers `buildPreviewProps` calls.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Templates and sections: `packages/documents/docs/document-template-customizer.md`
- Backups: `packages/jobs/src/backups/AGENTS.md`
- Printing: `packages/printing/docs/printing-system.md`
- Audit log: `.claude/rules/audit-log-system.md`
- Base currency: `.ai/specs/2026-11-21-base-currency-change.md`
