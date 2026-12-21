# Settings Module

The company and its subsidiaries, the `companySettings` row, document templates and sections, sequences, custom fields, integrations, API keys, printing, audit logs, billing and backups. Every other module reads from here.

## The rules are the test titles

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/settings
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/settings
```

- Browser flows: `tests/e2e/settings/`; what a test can make and do: `tests/e2e/records/settings/`. They run in CI only on demand (a `/e2e` comment), not on every pull request, so a rule proven only there can break unseen.
- The database guards of a base-currency change and of document edits: `tests/integration/sql/base-currency-change.test.sql`, `tests/integration/sql/document-edit-authz.test.sql`.
- Creating again a record deleted in QuickBooks (`recreateSyncedRecord`): `tests/integration/integrations/accounting-sync/recreate-record.ee.test.ts`.
- What a backup covers and what a purge removes: `tests/integration/platform/backup-scope.test.ts`, `tests/integration/platform/purge-company.test.ts`.

## Rules no test proves yet

- A location's inspection and rejected storage units must be active units at that location (`updateQualitySettings`).
- A controlled environment cannot turn audit logging off (`disableCompanyAuditLog`).
- Editing a built-in section saves the company's own copy under the same id (`upsertDocumentSection`, `isBuiltInSectionId`).
- A company has one template per document type (`upsertDocumentTemplate`).
- Deactivating an integration runs its uninstall step and drops its cached health (`deactivateCompanyIntegration`).
- Marking an integration installed never overwrites its stored settings (`markIntegrationInstalled`).
- An accounting integration's sync switch stays off while it is connected to another ledger company than its links were made in, or to a ledger in another home currency (`setIntegrationSyncEnabled`, `syncSwitchBlockers`).
- Clearing an item group's planning owner deletes the row (`upsertItemPostingGroupResponsibility`).
- Writing the missing journals needs Edit on settings and on journal entries (`writeMissingJournals`).

## Where to start reading

- Every settings page's save: `saveCompanySettings` (`settings.service.ts`), under one update operation per page (`updatePlanningSettings` (`settings.server.ts`), `updateSalesSettings` (`settings.server.ts`)).
- A base-currency change: `getBaseCurrencyChange` (`settings.server.ts`), `updateCompanyWithBaseCurrencyChange` (`settings.service.ts`).
- A planning week start change: `setPlanningWeekStartDay` (`settings.service.ts`), in `updatePlanningSettings`'s transaction. It moves the demand projections, the open and dismissed planning actions and the Firm planned orders to the new weeks and deletes MRP's actuals on the old ones; MRP then runs.
- A new company and what it is seeded with: `createCompany` (`settings.server.ts`), `seedCompany` (`settings.service.ts`).
- Custom field values on any record: `setRecordCustomFields` (`settings.server.ts`).
- The language and formats documents print with: `updateCompanyFormats` (`settings.server.ts`), read by `getCompanyFormats` (`@carbon/lib/document-edit.server`).
- A template preview from a real record: `buildPreviewProps` (`document-edit.pdf.tsx`), which reads the type's `preview` in `DOCUMENT_EDIT_PRINTERS`.
- Backups: `exportCompanyBackup`, `startCompanyRestore` (`settings.service.ts`).
- An accounting integration's sync switch: the drawer reads `getAccountingSyncState` (`settings.service.ts`); `setIntegrationSyncEnabled` (`settings.server.ts`) refuses on the same building blocks, plus a live read of the ledger profile.

## Domain terms

- Company settings — one `companySettings` row per company. Its `id` is the company id. It has no `companyId` column.
- Company group — companies that share a `companyGroupId`: a parent and its subsidiaries. `account` and `currency` belong to the group.
- Sequence — the numbering behind a readable id. `getNextSequence` consumes a number. `getCurrentSequence` only previews the next one.
- Document section — reusable header, body or footer text. Built-in sections live in code; a stored row with the same id replaces one. A template points at its sections with no foreign key, so a deleted section is skipped at render.
- Preview record — a document type previews a real record only when its entry in `DOCUMENT_EDIT_PRINTERS` (`document-edit.pdf.tsx`) has a `preview`. Others show sample data.
- API key — only `keyHash` and `keyPreview` are stored. The raw key is returned once, on create.
- Owner — the user who owns the company group. Billing and the ownership transfer need the owner, on top of the page permission.
- Responsible employee — who owns an MRP action. The ladder is item, item group at a location, location, company default.
- Logo — `company` stores a storage path, not a URL. Readers add the prefix.
- Sandbox — a company with `company.isSandbox`. Its mail reaches only its employees and `company.sandboxRecipients` (`filterOutbound` in `@carbon/jobs`). Both columns are on `company` because a backup never restores that row.
- Withheld integration — an internal-only integration a customer cannot install yet.

## Never

- Write a whole `companySettings` row. A page writes only the fields sent.
- Issue a document number with `getCurrentSequence`.
- Store or log a raw API key.
- Write an integration or a custom field definition without clearing its cache (`clearCompanyIntegrationCache`, `clearCustomFieldsCache`).
- Change `company.baseCurrencyCode` outside `updateCompanyWithBaseCurrencyChange`. The database refuses it.
- Change `company.isSandbox` outside `updateCompanySandbox`. Only Carbon staff may call it, and the `guard_company_sandbox_flag` trigger refuses the API roles.
- Redirect a flag-, plan- or environment-gated page to its own module root when it is off: `moduleIndexLoader` can send the person back. Use `path.to.authenticatedRoot`.

## How it connects

- shared — approval rules and custom field schemas are read there; their screens are in `apps/erp/app/modules/settings/ui/`.
- accounting — the accounting page writes two default accounts and the lease policy; the cutover is the accounting module's.
- resources — a location's staffing rule, planning owner and goods-in storage units are saved from settings pages, on the location's own row.
- production — a staffing change re-plans the location.
- sales — a rental agreement's invoice edit (document edit type `rentalAgreementInvoice`, in `DOCUMENT_EDIT_RECORDS`) prints with the sales invoice template. `copyDocumentEdit` copies it onto each invoice the agreement drafts, its values mapped by `rentalInvoiceValueEdits`.
- users — employee types and their permissions; console mode writes the Console Operator type through `@carbon/ee`.
- every document module — reads `getCompanySettings` and `getNextSequence`, and supplies the readers `DOCUMENT_EDIT_PRINTERS` calls.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Templates and sections: `packages/documents/docs/document-template-customizer.md`
- Backups: `packages/jobs/src/backups/AGENTS.md`
- Printing: `packages/printing/docs/printing-system.md`
- Audit log: `.claude/rules/audit-log-system.md`
- Base currency: `.ai/specs/implemented/2026-11-21-base-currency-change.md`
