# Document template customizer

The block template engine in `@carbon/documents` that drives every page document PDF and the tracking label, the company's template editor, and the edits one record's document can carry (`documentEdit`).

## The rules are the test titles

```bash
# Resolve, merge, texts, figures, values, one document's edits
cd packages/documents && pnpm exec vitest list src/template
# The editor: preview clicks (real pdf.js), value targets, merge field names
cd apps/erp && pnpm exec vitest list app/components/DocumentTemplateEditor
cd apps/erp && pnpm exec vitest list app/modules/settings/settings.utils.document-edit
# Saving an edit: the lock, a quote revision's copy
cd tests && pnpm exec vitest list integration/platform/document-edit
```

- Who may read an edit, and that no role can write one or a template: `tests/integration/sql/document-edit-authz.test.sql`.
- A production record's edit: one per job, saved on any status and after Confirm, printed by every version, deleted with the job: `tests/integration/production/production-record-document-edit.test.ts`.
- A service job's estimate edit: printed over the company template, deleted with the job: `tests/integration/service/service-job-estimate-document-edit.test.ts`.
- A rental agreement's invoice edit: the sample invoice, the copy onto each drafted invoice (every saved row value on each rent line, a user's Line Details kept, charge lines unchanged, no saved Issue Date or Due Date), a later change leaving drafted invoices as they were, deleted with the agreement: `tests/integration/sales/rental-agreement-invoice-edit.test.ts`.
- Every word each sample document prints: `packages/documents/src/pdf/preview-documents.test.ts` (snapshots).
- The tracking label in ZPL: `packages/documents/src/zpl/productLabelZPL.test.ts`.

## Rules no test proves yet

- Italic prints only when the font has an italic face (`fontHasItalic`); asking react-pdf for a missing one fails the document.
- The Terms block prints its own content when it has some, else the company's terms setting (`resolveTerms`).
- The approval block prints nothing while the order is unapproved, and its signature comes from the approval's recorded file (`getPurchaseOrderApproval`).
- The document preview route and the values route call `requireDocumentEditRecord` (`document-edit.pdf.tsx`). It needs Edit on the record's module (`documentEditPermissions`). It answers 404 for a record of another company.
- A template preview on a picked record needs `settings.documentTemplates: Edit` and the record's own Edit permission (`templatePreviewProps`).
- A save that changed the notes reloads the page, because each record page's Notes box keeps its own copy.
- A conversion starts with no edits; only a quote revision copies them (`copyDocumentEdit`). A rental agreement's drafted invoice is not a conversion: see How it connects → sales.

## Where to start reading

- A template as stored → as printed: `toDocumentTemplate` (the one cast of the JSON columns), then `resolveTemplate` (`packages/documents/src/template/`).
- A block's words: `makeText` and the document's catalog in `template/texts/`; the guard: `validateTemplateText`.
- One record's edits: `getPrintedDocument` (`@carbon/lib/document-edit.server`), `applyDocumentEdit`, `diffDocumentEdit`, `saveDocumentEditRow`.
- Dates and numbers: `formatDocumentDate`, `formatDocumentQuantity`, `numberLocale` (`packages/documents/src/utils/formats.ts`); the company's setting: `getCompanyFormats` (`@carbon/lib/document-edit.server`).
- One definition per document type: `DOCUMENT_DEFINITIONS`, `documentDefinition` and `mapDocumentDefinitions` (`packages/documents/src/template/documents.ts`). Its flags `printsOnLabelStock` and `printsSupplierPartIds` drive the label and purchase order checks.
- The records an edit type reads, client-safe: `DOCUMENT_EDIT_RECORDS` (`apps/erp/app/modules/settings/settings.utils.ts`). The server printers: `DOCUMENT_EDIT_PRINTERS` (`apps/erp/app/modules/settings/document-edit.pdf.tsx`).
- Changed values: `documentValues` (`template/values.ts`), `isEditableValue`.
- The editor: `apps/erp/app/components/DocumentTemplateEditor/`; preview clicks: `resolveClick`, `findPrintedText`, `fillPrintedTexts`.
- The routes: `apps/erp/app/routes/x+/templates+/`, and `apps/erp/app/routes/api+/document-edit.$type.$id*.ts`.

## Domain terms

- Template — one per company and document type (`documentTemplate`): ordered blocks, theme, settings, header and footer section ids (soft references; a deleted section is skipped).
- Section — a reusable rich-text header, footer or body (`documentSection`). Editing a built-in one forks it into a row.
- Catalog text — every printed heading, label, column header and fixed sentence. Only changed texts are stored, so a default changed in code reaches every template that never edited it. An empty string prints nothing.
- Values are variables — a value prints from a text (`Date: {order.date}`), not from code. Images, QR codes, barcodes, signatures, rich text, custom field blocks, the tax label, the footer id and registration line stay code. The Production Record prints every value from code, because it is evidence: its texts hold only the words around them.
- Figure — money or a quantity (`amount: true` in `mergeFields.ts`). A text may not drop one or put a number or sign beside one. Fixed values (numbers, revisions, units, serials) cannot be retyped by one document either.
- Document edit — only one record's changes (`documentEdit`, one row per record). Words it did not change keep following the template. A locked record prints its saved edit and ignores a posted draft. An edit cannot hide a block that `BLOCK_META` marks not hideable: the save refuses it (`validateDocumentEdit`). `settings.added` holds the sections only this document has, whole; `settings.order` holds every block id in print order; `settings.headerOptions` holds the header parts. The `documentEdit` columns have no comment: `documentEditSchema` is where these keys are defined. The save refuses an added built-in block and an order with an unknown or repeated id (`validateDocumentEdit`).
- Edit type — what a `documentEdit` row edits (`DOCUMENT_EDIT_TYPES`). Each edit type prints with the template `documentEditTemplateType` names. A rental agreement's edit (`rentalAgreementInvoice`) prints with the sales invoice template. An edit type can lock more values than its template (`editLockedTokens`): the agreement's edit cannot change the Issue Date or the Due Date, because each drafted invoice has its own. The editor does not offer them, the save refuses them, and a read drops them.
- Formats — the language, date format and number format a document prints with (`DocumentFormats`). Each follows the level above until a level sets its own: `companySettings`, then the template's `settings.formats`, then the document edit's. Only a level's own choices are stored. `language` writes month names; the words come from the template.
- Own fields — the blocks one document may rewrite freely (`OWN_EDIT_FIELDS`: Terms (`content`), Rich Text, Key Value, Field, Custom Field), numbers included.
- Part number display — `partNumberDisplay` on a draft edit sets how each line prints its part number. `documentEdit` has no column for it. A save writes it to the document's lines.
- Label size — not in the template: a print-time choice (`labelSizes`).
- Item custom field variable — `{line.custom.<id>}` in a packing slip `line` row, `{item.custom.<id>}` anywhere on the tracking label, keyed by field id across the five item type tables. `itemCustomFieldToken` is the one placement rule: the menu and the label and packing slip variables build tokens with it, and `validateTemplateText` reads one back with `itemCustomFieldId` (ids are `id()` base58, with capitals). The validator also refuses an id the company does not offer, so a template that still holds a deleted field cannot be saved until that token is removed; it prints blank there meanwhile. `DOCUMENT_CUSTOM_FIELD_TABLES` (`apps/erp/app/modules/settings/settings.utils.ts`) names the tables a document's header block and rows offer. The values come formatted from `@carbon/lib/item-print-facts.server`.
- Expiry — the packing slip prints `{line.expirationDate}` under each batch with an expiry (`serialBatchExpiryCell`), in the document's date format. The label's `{label.expirationDate}` prints `YYYY-MM-DD`: labels have no locale.
- Dangerous goods — the packing slip prints `{line.dangerousGoods}` under the description (`dangerousGoodsCell`). It always wraps. `{shipment.emergencyPhone}` prints only with one.

## Never

- Format a printed date or number with the viewer's browser locale, or with a literal one: take the `formats` the document was given.
- Add a language to `DOCUMENT_LANGUAGES` whose letters a bundled font cannot draw (`fonts.test.ts`), or a date or number format without the `companySettings` CHECK that lists it.
- Print a fixed string from a block as a literal: put it in the block's catalog.
- Read a template's JSON columns without `toDocumentTemplate`.
- Add a block type without: its renderer in the `registry.tsx` of each document that prints it (a page document's registry is `Partial`), the key in the tracking label's registry (a full `Record`: `() => null` where unused), a `BLOCK_META` entry, and a `DEFAULT_TEMPLATES` entry for a built-in one. This is adding a block type; ask first.
- Add a merge field name without its entry in `MERGE_FIELD_NAMES`: the package renders outside the apps, where Lingui macros do not run.
- Add a table to a document without wrapping its rows in `data.values.row(…)`: its values could not be changed per document. Except the Production Record, whose values no document may change.
- Add a `{variable}` to an existing catalog key's default while stored `documentTemplate`/`documentEdit` texts may hold that key: migrate them too, or they print no value.

## How it connects

- settings — `saveDocumentTemplate`, `saveDocumentEdit`, `getDocumentEditor` (`settings.server.ts`); the server saves both tables as the system after it validates.
- file routes — every page document's renderer applies the edit, so the PDF, the PDF saved at send time and the email attachment print the same words (`.claude/rules/pdf-generation-patterns.md`).
- printing — the queued `trackingLabel` uses the company template (`documentTypePrinters`, `packages/printing/docs/printing-system.md`).
- sales — a quote revision copies the edit in the transaction that makes it (`copyDocumentEdit`, whose `mapValueEdits` rewrites its row keys with `rewriteValueEditRowKeys`), as a company restore does.
- sales — a rental agreement has one invoice edit (`documentId` is the agreement's id). Each invoice the agreement drafts gets a copy in the drafting transaction (`copyDocumentEdit`, whose `mapValueEdits` is `rentalInvoiceValueEdits`). Each unit row goes, with every saved value, to each rent line of that unit (`rentalInvoiceValueEdits`). Changed wording prints the line's period below it, unless the row sets its own Line Details. The copy drops the Issue Date and the Due Date. The Next Invoice preview and the editor's sample print with the same mapping (`renderRentalInvoicePreviewPdf`).
- production — a job has one production record edit (`documentId` is the job's id), never locked. The live record and every version print the company template with it (`renderProductionRecordPdf`).
- MES — reads templates through `apps/mes/app/services/inventory.service.ts`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/documents
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- The package: `packages/documents/AGENTS.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/document-template-customizer.md`, which loads for those files and points here.
