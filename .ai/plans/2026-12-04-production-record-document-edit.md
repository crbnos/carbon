# Production Record: Edit document — implementation plan

**Spec:** .ai/specs/2026-12-04-production-record-document-edit.md
**Research:** .context/research-document-edit.md (local codebase survey)
**Closest sibling:** the job traveler, a block-driven template document with its own registry (`packages/documents/src/pdf/blocks/jobTraveler/`, `renderJobTravelerPdf` in `apps/erp/app/modules/production/production.pdf.tsx`, the `jobTraveler` arm of `renderDocumentWithEdit`).
**Branch:** feat/production-record

> **Changed 2026-12-04: always editable, one edit per job.** The user reversed the per-version rule. A Production Record edit belongs to the job (`documentId` = `job.id`) and is never locked. The live record and every version print the company template with it. Confirm stores no template, a correction copies nothing, and `productionRecord` has no `notes` or `printedTemplate` column. The tasks below that lock, freeze, copy or store notes are history: the spec's "Changed 2026-12-04" section is the current design.

> **Heavy commands.** A subagent never runs the `erp` typecheck, `pnpm run generate:mcp`, or raw `tsc` in `apps/erp`. Only the main agent runs them, once, in Task 16. A subagent may run the `@carbon/documents` and `@carbon/database` typechecks and any `vitest` run.
>
> **Values never change.** Every record value prints from code. A catalog text holds only words: a label, a heading, a column name or a notice. Read the first "Autonomous (plan)" decision in the spec before Task 6.
>
> **Commits.** Do not commit unless the user asks.

## Progress

- [x] Task 1: Add `notes` to the version table and remove the two heading settings in the branch migration
- [x] Task 2: Widen the `documentEdit` document type CHECK in a new migration
- [x] Task 3: Reset the local database, regenerate the types, typecheck `@carbon/database`
- [x] Task 4: Let production readers read a production record's edit (authz rule and its generated migration)
- [x] Task 5: Add the seven block types, the template type, its default template and its catalog entry
- [x] Task 6: Add the text catalog and the locked merge fields
- [x] Task 7: Build the block registry and rewrite `ProductionRecordPDF` as a template document
- [x] Task 8: Register the sample in `DOCUMENT_PDFS` and prove it with the document tests
- [x] Task 9: Register `productionRecord` as an edit type with its `"{job} v{version}"` label
- [x] Task 10: Extract `renderProductionRecordPdf` and add the `renderDocumentWithEdit` arm
- [x] Task 11: Copy the edit and the notes to a correction in `reviewProductionRecordVersion`
- [x] Task 12: Remove the title and subtitle from Settings → Production
- [x] Task 13: Add "Edit document" to the record page's Download menu
- [x] Task 14: Add the integration test and the authz SQL cases
- [x] Task 15: Update the docs, the guides and the translations
- [x] Task 16: Final verification (main agent only)
- [x] Task 17: Browser verification
- [x] Task 18: Review fixes: Confirm freezes the printed template; the server refuses hiding a block that must print

## Dependencies

| Task | Needs | Can run beside |
|---|---|---|
| 1, 2 | none | each other, 5 |
| 3 | 1, 2 | 5, 6, 7 |
| 4 | 3 | 5–8 |
| 5 | none | 1–4 |
| 6 | 5 | 1–4 |
| 7 | 6 | 1–4 |
| 8 | 7 | 4 |
| 9 | 5 | 6–8 |
| 10 | 3, 7, 9 | 12, 13 |
| 11 | 3, 10 (same file, `production.service.ts`) | 12, 13 |
| 12 | 3 | 10, 11, 13 |
| 13 | 9 | 10, 11, 12 |
| 14 | 4, 9, 11 | 15 |
| 15 | 1–14 | 14 |
| 16 | 1–15 | none |
| 17 | 16 | none |

Two independent tracks start in parallel: the database track (1 → 2 → 3 → 4) and the document track (5 → 6 → 7 → 8). The `@carbon/documents` typecheck fails between Task 5 and Task 8, because four `Record<DocumentTemplateType, …>` maps fill in one task at a time. Each of those tasks has its own Verify command.

---

## Task 1: Add `notes` to the version table and remove the two heading settings in the branch migration

**Depends on:** none
**Files:**

- Modify: `packages/database/supabase/migrations/20261204060000_production-record.sql` — add one column, delete one statement.

**Steps:**

1. Run `git log --oneline origin/main -- packages/database/supabase/migrations/20261204060000_production-record.sql`.
2. If it prints a commit, STOP and report: the migration is on main and must not change.
3. In the `CREATE TABLE IF NOT EXISTS "productionRecord"` column list, after `"correctionReason" TEXT,`, insert these two lines:

```sql
  -- The notes its PDF prints. Edit document writes them while the version is Reviewed.
  "notes" JSONB,
```

4. Delete this whole statement and its comment line:

```sql
-- Presentation only: read at print time, never in the snapshot.
ALTER TABLE "companySettings"
  ADD COLUMN IF NOT EXISTS "productionRecordTitle" TEXT,
  ADD COLUMN IF NOT EXISTS "productionRecordSubtitle" TEXT;
```

5. Leave every other statement as it is.

**Verify:**

```bash
f=packages/database/supabase/migrations/20261204060000_production-record.sql
grep -c '"notes" JSONB' "$f"; grep -c 'productionRecordTitle\|productionRecordSubtitle' "$f"
# Expected: 1, then 0
```

**Out of scope:** the `trackedActivity` backfill and the indexes in the same file. The demo dataset seed (`seedProductionRecord` in `packages/database/src/datasets/tiers/06-production.ts`) needs no change: it never names the removed columns, and `notes` is nullable.

---

## Task 2: Widen the `documentEdit` document type CHECK in a new migration

**Depends on:** none
**Files:**

- Create: `packages/database/supabase/migrations/<timestamp>_production-record-document-edit.sql` (the command picks the timestamp)
- Copy from (precedent): the CHECK in `packages/database/supabase/migrations/20261104144659_document-edit.sql`. It is the only migration that defines `documentEdit_documentType_check`.

**Steps:**

1. Run `pnpm db:migrate:new production-record-document-edit`.
2. Write this SQL into the new file, in full:

```sql
-- A Production Record version can carry its own edit of how its PDF prints.
-- documentEdit has no foreign key, so this CHECK names every document type.
SET lock_timeout = '5s';

ALTER TABLE "documentEdit" DROP CONSTRAINT IF EXISTS "documentEdit_documentType_check";
ALTER TABLE "documentEdit" ADD CONSTRAINT "documentEdit_documentType_check" CHECK ("documentType" IN (
  'purchaseOrder', 'purchaseReturnOrder', 'purchasingRfq', 'quote',
  'salesOrder', 'salesReturnOrder', 'salesInvoice', 'packingSlip',
  'stockTransfer', 'jobTraveler', 'issue', 'productionRecord'
));

RESET lock_timeout;
```

3. Do not add a `delete_document_edit` trigger. A version is deleted only by its company's cascade, and `documentEdit` cascades on the company already.

**Verify:**

```bash
grep -c "'productionRecord'" packages/database/supabase/migrations/*_production-record-document-edit.sql
# Expected: 1
```

**Out of scope:** policies (Task 4 generates them), the original `20261104144659_document-edit.sql`.

---

## Task 3: Reset the local database, regenerate the types, typecheck `@carbon/database`

**Depends on:** 1, 2
**Files:**

- Modify (generated): `packages/database/src/types.ts`, `packages/database/src/swagger-docs-schema.ts`

**Steps:**

1. Warning: the next command wipes this worktree's local database. The spec allows it ("Local databases get rebuilt").
2. Run `CARBON_DEV_YES=1 packages/dev/bin/crbn reset`.
3. Run `pnpm db:migrate`.
4. Run `pnpm run generate:types`.
5. Run `pnpm exec turbo run typecheck --filter=@carbon/database`.
6. If `crbn reset` cannot run in this environment, STOP and ask the user to run it. Do not improvise another reset.

**Verify:**

```bash
grep -c "productionRecordTitle" packages/database/src/types.ts
pnpm exec oxnode scripts/run-local-accounting-check.ts psql -X -At -c "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'documentEdit_documentType_check'"
pnpm exec oxnode scripts/run-local-accounting-check.ts psql -X -At -c "SELECT data_type FROM information_schema.columns WHERE table_name = 'productionRecord' AND column_name = 'notes'"
pnpm exec turbo run typecheck --filter=@carbon/database
# Expected: 0; a CHECK definition that contains 'productionRecord'; jsonb; the typecheck passes
```

**Out of scope:** the demo seed (Task 16 runs it).

**Autonomous (execute):** `crbn reset` wiped the stack, then its `up` stopped: the portless proxy needs sudo in a terminal. The executor ran `crbn up --no-apps --no-portless` to boot the services and apply the migrations. Then it ran the steps above and the demo seed (the user asked for it). Run `crbn up` in a terminal to start the apps again. Rung 2 (`crbn up --help`).

---

## Task 4: Let production readers read a production record's edit (authz rule and its generated migration)

**Depends on:** 3
**Files:**

- Modify: `packages/database/src/authz/manifest.ts` — `documentEditReader`
- Create (generated): `packages/database/supabase/migrations/<timestamp>_production-record-document-edit-reads.sql`
- Copy from (precedent): the `issue` branch of `documentEditReader` in the same file.

**Steps:**

1. In `documentEditReader`, after the `issue` branch, add this branch:

```ts
  and(
    where<"documentEdit">((eb) => eb("documentType", "=", "productionRecord")),
    inCompany("companyId", anyPageOf("production"))
  )
```

2. Run `pnpm db:migrate`. It runs `authz sync` last.
3. Run `pnpm --filter @carbon/database authz migration production-record-document-edit-reads`.
4. Do not edit the generated file.

**Verify:**

```bash
pnpm --filter @carbon/database authz check; echo "exit $?"
pnpm --filter @carbon/database exec vitest run src/authz
grep -c "productionRecord" packages/database/supabase/migrations/*_production-record-document-edit-reads.sql
# Expected: "exit 0"; every authz test passes; 1 or more
```

**Autonomous (execute):** `authz check` as `postgres` fails with "permission denied for schema util". The executor ran it as `supabase_admin`, as `crbn migrate` does (`packages/dev/src/services/migrations.ts`): `SUPABASE_DB_URL=postgresql://supabase_admin:postgres@127.0.0.1:54322/<db> pnpm --filter @carbon/database authz check`. Rung 2.

**Out of scope:** `ci/checks/src/conformance/authz/base-table-modules.json`. It is frozen ("never regenerate or edit it"). Writes to `documentEdit` stay closed.

---

## Task 5: Add the seven block types, the template type, its default template and its catalog entry

**Depends on:** none
**Files:**

- Modify: `packages/documents/src/template/schema.ts` — block schemas, `blockSchema`, `documentTemplateTypeSchema`
- Modify: `packages/documents/src/template/defaults.ts` — `BLOCK_META`, a block-list builder, `DEFAULT_TEMPLATES`, `DOCUMENT_CATALOG`
- Modify: `packages/documents/src/pdf/blocks/trackingLabel/registry.tsx` — seven `() => null` entries
- Copy from (precedent): `jobDetailsBlock`, `jobTravelerBlocks()` and the `jobTraveler` entries in the same files.

**Steps:**

1. In `schema.ts`, after `const reviewersBlock = builtInBlock("reviewers");`, add:

```ts
/** Production Record built-ins: one per part of the record, data-bound. */
const recordIdentificationBlock = builtInBlock("recordIdentification");
const recordMaterialsBlock = builtInBlock("recordMaterials");
const recordStepsBlock = builtInBlock("recordSteps");
const recordScrapBlock = builtInBlock("recordScrap");
const recordOutputBlock = builtInBlock("recordOutput");
const recordPurchasesBlock = builtInBlock("recordPurchases");
const recordSignOffBlock = builtInBlock("recordSignOff");
```

2. Add the seven consts to the `blockSchema` union, after `reviewersBlock`.
3. Add `"productionRecord"` to `documentTemplateTypeSchema`, after `"jobTraveler"`.
4. In `defaults.ts`, add these `BLOCK_META` entries after `reviewers`. Each has `isBuiltIn: true`, `removable: false`, `addable: false`:

| Key | `label` | `hideable` |
|---|---|---|
| `recordIdentification` | `"Identification"` | `false` |
| `recordMaterials` | `"Materials"` | `true` |
| `recordSteps` | `"Steps"` | `true` |
| `recordScrap` | `"Scrap"` | `true` |
| `recordOutput` | `"Output"` | `true` |
| `recordPurchases` | `"Material Purchases"` | `true` |
| `recordSignOff` | `"Sign-off"` | `false` |

5. After `jobTravelerBlocks()`, add this builder:

```ts
/** Production Record: letterhead, identification, the five tables, notes, sign-off. */
function productionRecordBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "recordIdentification", type: "recordIdentification", visible: true },
    { id: "recordMaterials", type: "recordMaterials", visible: true },
    { id: "recordSteps", type: "recordSteps", visible: true },
    { id: "recordScrap", type: "recordScrap", visible: true },
    { id: "recordOutput", type: "recordOutput", visible: true },
    { id: "recordPurchases", type: "recordPurchases", visible: true },
    { id: "notes", type: "notes", visible: true },
    { id: "recordSignOff", type: "recordSignOff", visible: true }
  ];
}
```

6. Add a `productionRecord` entry to `DEFAULT_TEMPLATES` after `jobTraveler`. Copy the `jobTraveler` entry. Set `documentType: "productionRecord"` and `blocks: productionRecordBlocks()`.
7. Add this entry to `DOCUMENT_CATALOG` after the `jobTraveler` entry. It has no `themeColors`: the palette is fixed, like the traveler's.

```ts
  {
    type: "productionRecord",
    label: "Production Record",
    group: "Production",
    supported: true
  },
```

8. In `trackingLabel/registry.tsx`, after `approval: () => null,`, add `() => null` for each of the seven new block types.

**Verify:**

```bash
pnpm --filter @carbon/documents exec vitest run src/template/template.test.ts
# Expected: every test passes, "accepts the default template unchanged" included
```

**Out of scope:** the 13 other document registries. They are `Partial` and list no foreign block type. `BLOCK_ICON` in `apps/erp/app/components/DocumentTemplateEditor/BlockList.tsx` is `Partial` and falls back. `REGISTRATION_LINE_DOCUMENT_TYPES` stays as it is.

---

## Task 6: Add the text catalog and the locked merge fields

**Depends on:** 5
**Files:**

- Create: `packages/documents/src/template/texts/productionRecord.ts`
- Modify: `packages/documents/src/template/texts/index.ts` — import, `export *`, `TEXT_CATALOG` entry
- Modify: `packages/documents/src/template/mergeFields.ts` — `PRODUCTION_RECORD_MERGE_FIELDS`, `MERGE_FIELDS` entry
- Modify: `apps/erp/app/components/DocumentTemplateEditor/mergeFieldNames.ts` — nine names
- Copy from (precedent): `packages/documents/src/template/texts/jobTraveler.ts`, `JOB_TRAVELER_MERGE_FIELDS`.

**Steps:**

1. Run `pnpm --filter @carbon/checks license-headers` after you create the file, so it gets its SPDX header.
2. Write `texts/productionRecord.ts`. Every text holds words only; no cell text and no `row`. A table's first column is a `text` kind (its main column, never hidden). The other columns are `column` kind. Each column key is the `ProductionRecordColumnKey` the column prints.

```ts
import { FOOTER_TEXTS } from "./shared";
import type { DocumentTextCatalog } from "./types";

export const productionRecordTexts = {
  document: [
    { key: "title", kind: "heading", default: "Production Record" },
    ...FOOTER_TEXTS
  ],
  recordIdentification: [
    { key: "company", kind: "text", default: "Company" },
    { key: "address", kind: "text", default: "Address" },
    { key: "taxId", kind: "text", default: "Tax ID" },
    { key: "vatNumber", kind: "text", default: "VAT Number" },
    { key: "job", kind: "text", default: "Job" },
    { key: "item", kind: "text", default: "Item" },
    { key: "quantity", kind: "text", default: "Quantity" },
    { key: "location", kind: "text", default: "Location" },
    { key: "startDate", kind: "text", default: "Start Date" },
    { key: "endDate", kind: "text", default: "End Date" },
    { key: "duration", kind: "text", default: "Duration" },
    // The unit after the duration's number, which prints from the record.
    { key: "day", kind: "text", default: "day" },
    { key: "days", kind: "text", default: "days" },
    { key: "correctionReason", kind: "heading", default: "Correction reason" },
    {
      key: "supersededNotice",
      kind: "text",
      default: "Superseded by version {record.supersededBy} on {record.supersededDate}"
    },
    // A Superseded version whose replacement is not known.
    { key: "supersededNoticeUndated", kind: "text", default: "Superseded" }
  ],
  recordMaterials: [
    { key: "heading", kind: "heading", default: "Materials" },
    { key: "item", kind: "text", default: "Item" },
    { key: "description", kind: "column", default: "Description" },
    { key: "batch", kind: "column", default: "Batch or Serial" },
    { key: "quantity", kind: "column", default: "Quantity" },
    { key: "unit", kind: "column", default: "Unit" },
    { key: "step", kind: "column", default: "Step" },
    { key: "nothing", kind: "text", default: "Nothing recorded." }
  ],
  recordSteps: [
    { key: "heading", kind: "heading", default: "Steps" },
    { key: "step", kind: "text", default: "Step" },
    { key: "date", kind: "column", default: "First Date" },
    { key: "people", kind: "column", default: "People" },
    { key: "equipment", kind: "column", default: "Equipment" },
    { key: "materials", kind: "column", default: "Materials" },
    { key: "nothing", kind: "text", default: "Nothing recorded." }
  ],
  recordScrap: [
    { key: "heading", kind: "heading", default: "Scrap" },
    { key: "item", kind: "text", default: "Item" },
    { key: "description", kind: "column", default: "Description" },
    { key: "batch", kind: "column", default: "Batch or Serial" },
    { key: "quantity", kind: "column", default: "Quantity" },
    { key: "unit", kind: "column", default: "Unit" },
    { key: "reason", kind: "column", default: "Reason" },
    { key: "step", kind: "column", default: "Step" },
    { key: "date", kind: "column", default: "Date" },
    { key: "nothing", kind: "text", default: "Nothing recorded." }
  ],
  recordOutput: [
    { key: "heading", kind: "heading", default: "Output" },
    { key: "item", kind: "text", default: "Item" },
    { key: "description", kind: "column", default: "Description" },
    { key: "batch", kind: "column", default: "Batch or Serial" },
    { key: "quantity", kind: "column", default: "Quantity" },
    { key: "unit", kind: "column", default: "Unit" },
    { key: "storageUnit", kind: "column", default: "Storage Unit" },
    { key: "date", kind: "column", default: "Date" },
    { key: "nothing", kind: "text", default: "Nothing recorded." }
  ],
  recordPurchases: [
    { key: "heading", kind: "heading", default: "Material Purchases" },
    { key: "item", kind: "text", default: "Item" },
    { key: "description", kind: "column", default: "Description" },
    { key: "batch", kind: "column", default: "Batch or Serial" },
    { key: "receipt", kind: "column", default: "Receipt" },
    { key: "purchaseOrder", kind: "column", default: "Purchase Order" },
    { key: "nothing", kind: "text", default: "Nothing recorded." }
  ],
  notes: [{ key: "notes", kind: "heading", default: "Notes" }],
  recordSignOff: [
    { key: "reviewedBy", kind: "heading", default: "Reviewed by" },
    { key: "confirmedBy", kind: "heading", default: "Confirmed by" }
  ]
} as const satisfies DocumentTextCatalog;
```

3. In `texts/index.ts`, import `productionRecordTexts`, add `export * from "./productionRecord";`, and add `productionRecord: productionRecordTexts` to `TEXT_CATALOG`.
4. In `mergeFields.ts`, after `JOB_TRAVELER_MERGE_FIELDS`, add this list. Every field is `locked`. **Autonomous (execute):** the list has no `job.quantity`. `validate.test.ts` makes a `*quantity` field a figure, and a default text must print each figure.

```ts
// The record is evidence: no document can give one of its values another value.
const PRODUCTION_RECORD_MERGE_FIELDS = [
  locked("job.number", "Job Number", "Job"),
  locked("job.item", "Item", "Job"),
  locked("job.location", "Location", "Job"),
  locked("job.startDate", "Start Date", "Job"),
  locked("job.endDate", "End Date", "Job"),
  locked("record.version", "Version", "Production Record"),
  locked("record.reviewedBy", "Reviewed By", "Production Record"),
  locked("record.reviewedDate", "Review Date", "Production Record"),
  locked("record.confirmedBy", "Confirmed By", "Production Record"),
  locked("record.confirmedDate", "Confirmation Date", "Production Record"),
  locked("record.supersededBy", "Superseded By Version", "Production Record"),
  locked("record.supersededDate", "Superseded Date", "Production Record"),
  locked("company.name", "Company Name", "Company")
] as const satisfies readonly MergeField[];
```

5. Add `productionRecord: PRODUCTION_RECORD_MERGE_FIELDS` to `MERGE_FIELDS`. Add no `LINE_MERGE_FIELDS` entry.
6. In `mergeFieldNames.ts`, add these entries in alphabetical order. The file has the others already.

```ts
  "Confirmation Date": msg`Confirmation Date`,
  "Confirmed By": msg`Confirmed By`,
  "End Date": msg`End Date`,
  "Production Record": msg`Production Record`,
  "Review Date": msg`Review Date`,
  "Reviewed By": msg`Reviewed By`,
  "Superseded By Version": msg`Superseded By Version`,
  "Superseded Date": msg`Superseded Date`,
  Version: msg`Version`,
```

**Verify:**

```bash
pnpm --filter @carbon/documents exec vitest run src/template
pnpm --filter erp exec vitest run app/components/DocumentTemplateEditor/mergeFieldNames.test.ts
# Expected: every test passes in both runs
```

**Out of scope:** the database labels in `packages/database/src/production-record/sections.ts`. The page and the CSV keep them.

---

## Task 7: Build the block registry and rewrite `ProductionRecordPDF` as a template document

**Depends on:** 6
**Files:**

- Create: `packages/documents/src/pdf/blocks/productionRecord/types.ts`
- Create: `packages/documents/src/pdf/blocks/productionRecord/vars.ts`
- Create: `packages/documents/src/pdf/blocks/productionRecord/layout.ts`
- Create: `packages/documents/src/pdf/blocks/productionRecord/HeaderBlock.tsx`
- Create: `packages/documents/src/pdf/blocks/productionRecord/IdentificationBlock.tsx`
- Create: `packages/documents/src/pdf/blocks/productionRecord/RecordTableBlock.tsx`
- Create: `packages/documents/src/pdf/blocks/productionRecord/NotesBlock.tsx`
- Create: `packages/documents/src/pdf/blocks/productionRecord/SignOffBlock.tsx`
- Create: `packages/documents/src/pdf/blocks/productionRecord/registry.tsx`
- Create: `packages/documents/src/pdf/blocks/productionRecord/index.ts`
- Move: `packages/documents/src/pdf/ProductionRecordPDF.test.ts` → `packages/documents/src/pdf/blocks/productionRecord/layout.test.ts`
- Modify (rewrite): `packages/documents/src/pdf/ProductionRecordPDF.tsx`
- Modify: `packages/documents/src/pdf/index.ts` — the type exports
- Copy from (precedent): `packages/documents/src/pdf/blocks/jobTraveler/{registry.tsx,HeaderBlock.tsx,NotesBlock.tsx,types.ts,vars.ts,index.ts}` and `packages/documents/src/pdf/JobTravelerPDF.tsx` (`resolveTemplate` → `documentValues` → `documentChrome` → `DocumentPage`).

**Steps:**

1. Create every new file. Then run `pnpm --filter @carbon/checks license-headers`.
2. Move the layout code into `layout.ts`, without changes: `TABLE_WIDTH`, `CELL_GAP`, `UNBREAKABLE_CELL_CHARS`, `BODY_SIZE`, `HEADER_SIZE`, `SHORT_ID`, `textWidth`, `narrowestWidth`, the types `ProductionRecordPdfColumn`, `ProductionRecordPdfTable`, `ProductionRecordColumnLayout`, and `productionRecordColumnLayout`. Export `CELL_GAP` and `UNBREAKABLE_CELL_CHARS` too; the table block uses them.
3. Run `git mv packages/documents/src/pdf/ProductionRecordPDF.test.ts packages/documents/src/pdf/blocks/productionRecord/layout.test.ts`.
4. In `layout.test.ts`, change the import path from `"./ProductionRecordPDF"` to `"./layout"`. Change nothing else.
5. Write `types.ts`:

```ts
import type { JSONContent } from "@carbon/react";
import type {
  DocumentBlock,
  DocumentTheme,
  DocumentValues,
  HeaderOptions,
  ResolvedSection
} from "../../../template";
import type { Company } from "../../../types";
import type { ProductionRecordPdfColumn } from "./layout";

export type ProductionRecordTableKey =
  | "materials"
  | "steps"
  | "scrap"
  | "output"
  | "purchases";

/** The table each table block prints. */
export const PRODUCTION_RECORD_TABLE_BLOCKS = {
  recordMaterials: "materials",
  recordSteps: "steps",
  recordScrap: "scrap",
  recordOutput: "output",
  recordPurchases: "purchases"
} as const satisfies Record<string, ProductionRecordTableKey>;

export type ProductionRecordTableBlockType =
  keyof typeof PRODUCTION_RECORD_TABLE_BLOCKS;

/** A column before its label: the label is the block's catalog text named `key`. */
export interface ProductionRecordPrintColumn
  extends Omit<ProductionRecordPdfColumn, "label"> {
  key: string;
}

export interface ProductionRecordPrintTable {
  columns: ProductionRecordPrintColumn[];
  /** One formatted value per column. */
  rows: string[][];
}

/** The record's own values, formatted. An empty string prints "—". */
export interface ProductionRecordIdentification {
  company: string;
  address: string;
  taxId: string;
  vatNumber: string;
  job: string;
  item: string;
  quantity: string;
  location: string;
  startDate: string;
  endDate: string;
  durationDays: number | null;
}

/** The version that replaced a Superseded one and the day it was confirmed; nulls when it is not known. */
export type ProductionRecordSuperseded =
  | { version: number; date: string }
  | { version: null; date: null };

export interface ProductionRecordSignature {
  name: string;
  date: string;
}

/** What the renderer gives the PDF: every value already formatted. */
export interface ProductionRecordPrint {
  /** The footer's id line: job, version and state, from locked values. */
  footerDocumentId: string;
  /** Null for the live record. */
  version: number | null;
  identification: ProductionRecordIdentification;
  customFields: { name: string; value: string }[];
  correctionReason: string | null;
  superseded: ProductionRecordSuperseded | null;
  tables: Record<ProductionRecordTableKey, ProductionRecordPrintTable>;
  signOff: {
    reviewed: ProductionRecordSignature;
    confirmed: ProductionRecordSignature;
  };
  notes?: JSONContent | null;
}

/** Everything a Production Record block reads. */
export interface ProductionRecordPdfData
  extends Omit<ProductionRecordPrint, "footerDocumentId"> {
  documentTitle: string;
  company: Company;
  locale?: string;
  /** Per visible table block id, its number among the visible tables. */
  sectionNumbers: Record<string, number>;
  theme: DocumentTheme;
  sections: Record<string, ResolvedSection>;
  vars: Record<string, string>;
  values: DocumentValues;
  headerOptions: HeaderOptions;
}

export type BlockRenderer = (args: {
  block: DocumentBlock;
  data: ProductionRecordPdfData;
}) => JSX.Element | null;
```

6. Write `vars.ts`. It fills every token of `PRODUCTION_RECORD_MERGE_FIELDS`:

```ts
import type { MergeToken } from "../../../template";
import type { ProductionRecordPrint } from "./types";

/** Merge-field variables for the Production Record: the titles and the superseded notice print them. */
export function buildProductionRecordVars(
  data: Pick<
    ProductionRecordPrint,
    "version" | "identification" | "signOff" | "superseded"
  >
): Record<MergeToken<"productionRecord">, string> {
  const { identification: id, signOff, superseded } = data;
  return {
    "job.number": id.job,
    "job.item": id.item,
    "job.location": id.location,
    "job.startDate": id.startDate,
    "job.endDate": id.endDate,
    "record.version": data.version === null ? "" : String(data.version),
    "record.reviewedBy": signOff.reviewed.name,
    "record.reviewedDate": signOff.reviewed.date,
    "record.confirmedBy": signOff.confirmed.name,
    "record.confirmedDate": signOff.confirmed.date,
    "record.supersededBy":
      superseded?.version == null ? "" : String(superseded.version),
    "record.supersededDate": superseded?.date ?? "",
    "company.name": id.company
  };
}
```

7. Write `HeaderBlock.tsx`. Copy `blocks/jobTraveler/HeaderBlock.tsx`, without its `mb-6` wrapper (**Autonomous (execute):** keep today's spacing). Render `<Header company={data.company} title={data.documentTitle} locale={data.locale} options={data.headerOptions} />`. Pass no `documentId`, `documentSubId` or `date`.
8. Write `IdentificationBlock.tsx` as `({ block, data }) => JSX.Element`. Move the JSX of `RecordBody` from the old `ProductionRecordPDF.tsx` for the notice, the rows and the correction reason box. Keep its `useTw()` classes. Read every word with `const t = makeText(productionRecordTexts.recordIdentification, block, data.vars)`:
   1. If `data.superseded` is set, print `t("supersededNotice")` when `data.superseded.version !== null`, else `t("supersededNoticeUndated")`, in the bold bordered box.
   2. Build the rows in this order: `company`, `address`, `taxId`, `vatNumber`, `job`, `item`, `quantity`, `location`, `startDate`, `endDate`, `duration`. Each row is `{ label: t(key), value }`.
   3. Skip `address`, `taxId` and `vatNumber` when the value is empty after `trim()`. Print `"—"` for any other empty value.
   4. Set the `duration` value to `""` when `durationDays` is null. Otherwise use `` `${durationDays} ${durationDays === 1 ? t("day") : t("days")}` ``.
   5. After the rows, print one row per `data.customFields` entry: its `name` as the label and its `value`.
   6. If `data.correctionReason` is set, print the box with `t("correctionReason")` as its heading.
   7. Keep `hyphenationCallback={breakLongItemWord}` on values, as now.
9. Write `RecordTableBlock.tsx` as `({ block, data }) => JSX.Element | null`. Move `RecordTable` from the old file, unchanged except for the "Nothing recorded." literal:
   1. Return null unless `block.type` is a key of `PRODUCTION_RECORD_TABLE_BLOCKS`.
   2. Read the table: `data.tables[PRODUCTION_RECORD_TABLE_BLOCKS[block.type]]`.
   3. Read the words: `makeText(productionRecordTexts[block.type] as readonly TextEntry[], block, data.vars)`.
   4. Keep the columns `t.shows(column.key)` is true for, with their original index.
   5. Build a `ProductionRecordPdfTable`: `title` is `` `${data.sectionNumbers[block.id]}. ${t("heading")}` ``, each column's `label` is `t(column.key)`, each row keeps only the kept columns' cells.
   6. Pass `t("nothing")` to `RecordTable` and print it where it printed "Nothing recorded.".
   7. Read `productionRecordColumnLayout`, `CELL_GAP` and `UNBREAKABLE_CELL_CHARS` from `./layout`.
10. Write `NotesBlock.tsx`. Copy `blocks/jobTraveler/NotesBlock.tsx`. Use `printedNotes(block, data.notes)`, `makeText(productionRecordTexts.notes, block, data.vars)` and `t("notes")` as the heading. Style with `useTw()`, not the traveler's `tw`. **Autonomous (execute):** print the heading as a table title (`pt-4`, `minPresenceAhead`), then `<Note content={notes} />`. With the `Note` title, the heading stayed alone at the foot of page 1.
11. Write `SignOffBlock.tsx`. Move the signature row from `RecordBody`, unchanged in layout (`wrap={false}`, two 240px boxes). The headings are `t("reviewedBy")` and `t("confirmedBy")` from `productionRecordTexts.recordSignOff`. Under each line print `[signature.name.trim(), signature.date].filter(Boolean).join(" · ")` from `data.signOff.reviewed` and `data.signOff.confirmed`.
12. Write `registry.tsx`:

```ts
/** Block-type → renderer for the Production Record. Extension blocks are shared. */
export const productionRecordBlockRegistry: Partial<
  Record<DocumentBlockType, BlockRenderer>
> = {
  ...extensionBlocks,
  header: ({ data }) => <HeaderBlock data={data} />,
  recordIdentification: ({ block, data }) => (
    <IdentificationBlock block={block} data={data} />
  ),
  recordMaterials: ({ block, data }) => (
    <RecordTableBlock block={block} data={data} />
  ),
  recordSteps: ({ block, data }) => <RecordTableBlock block={block} data={data} />,
  recordScrap: ({ block, data }) => <RecordTableBlock block={block} data={data} />,
  recordOutput: ({ block, data }) => <RecordTableBlock block={block} data={data} />,
  recordPurchases: ({ block, data }) => (
    <RecordTableBlock block={block} data={data} />
  ),
  notes: ({ block, data }) => <NotesBlock block={block} data={data} />,
  recordSignOff: ({ block, data }) => <SignOffBlock block={block} data={data} />
};
```

13. Write `index.ts`. Export `productionRecordBlockRegistry`, `buildProductionRecordVars`, `PRODUCTION_RECORD_TABLE_BLOCKS`, and the types `ProductionRecordPrint`, `ProductionRecordPrintColumn`, `ProductionRecordPrintTable`, `ProductionRecordTableKey`, `ProductionRecordIdentification`, `ProductionRecordSuperseded`, `ProductionRecordSignature`, `ProductionRecordPdfData`.
14. Rewrite `ProductionRecordPDF.tsx` to this driver. Keep its SPDX header.

```tsx
import type { DocumentTemplate, ResolvedSection, ValueCollector } from "../template";
import { documentValues, productionRecordTexts, resolveTemplate } from "../template";
import type { PDF } from "../types";
import { documentChrome } from "./blocks/documentChrome";
import { DocumentPage } from "./blocks/DocumentPage";
import {
  buildProductionRecordVars,
  PRODUCTION_RECORD_TABLE_BLOCKS,
  type ProductionRecordPdfData,
  type ProductionRecordPrint,
  productionRecordBlockRegistry
} from "./blocks/productionRecord";

export interface ProductionRecordPDFProps extends PDF, ProductionRecordPrint {
  template?: DocumentTemplate | null;
  sections?: Record<string, ResolvedSection>;
  valueCollector?: ValueCollector;
}

// The renderer formats every value; the template holds only the words around them.
const ProductionRecordPDF = ({
  company,
  locale,
  meta,
  template,
  sections = {},
  valueCollector,
  footerDocumentId,
  ...print
}: ProductionRecordPDFProps) => {
  const resolved = resolveTemplate("productionRecord", template ?? null);
  const values = documentValues(resolved.settings.valueEdits, valueCollector);
  const vars = values.document(buildProductionRecordVars(print));
  const chrome = documentChrome({
    texts: productionRecordTexts.document,
    template: resolved,
    vars,
    sections
  });
  // A hidden section leaves no gap in the numbers.
  const sectionNumbers = Object.fromEntries(
    chrome.visibleBlocks
      .filter((block) => Object.hasOwn(PRODUCTION_RECORD_TABLE_BLOCKS, block.type))
      .map((block, index) => [block.id, index + 1])
  );
  const data: ProductionRecordPdfData = {
    ...print,
    documentTitle: chrome.documentTitle,
    company,
    locale,
    sectionNumbers,
    theme: resolved.theme,
    sections,
    vars,
    values,
    headerOptions: chrome.headerOptions
  };
  return (
    <DocumentPage
      chrome={chrome}
      template={resolved}
      meta={meta}
      keywords="production record"
      footerDocumentId={footerDocumentId}
      registry={productionRecordBlockRegistry}
      data={data}
    />
  );
};

export default ProductionRecordPDF;
```

15. In `pdf/index.ts`, replace the `ProductionRecordPdfColumn`, `ProductionRecordPdfTable` and `ProductionRecordSignature` type imports and exports. Export these types from `./blocks/productionRecord` instead: `ProductionRecordPrint`, `ProductionRecordPrintColumn`, `ProductionRecordPrintTable`, `ProductionRecordTableKey`, `ProductionRecordIdentification`, `ProductionRecordSuperseded`, `ProductionRecordSignature`. Keep the `ProductionRecordPDF` export.

**Verify:**

```bash
pnpm --filter @carbon/documents exec vitest run src/pdf/blocks/productionRecord
pnpm exec turbo run typecheck --filter=@carbon/documents 2>&1 | grep "error TS"
# Expected: the 4 layout tests pass (**Autonomous (execute):** the moved file has 4); the only type error is in src/pdf/preview-documents.tsx, for the missing "productionRecord" key of DOCUMENT_PDFS
```

**Out of scope:** `apps/erp/app/routes/file+/job+/$jobId.record[.]pdf.tsx` (Task 10 rewrites it; it fails to typecheck until then). `customField` blocks: no custom field table exists for this document.

---

## Task 8: Register the sample in `DOCUMENT_PDFS` and prove it with the document tests

**Depends on:** 7
**Files:**

- Create: `packages/documents/src/pdf/productionRecord.samples.ts`
- Modify: `packages/documents/src/pdf/preview-documents.tsx` — the `productionRecord` entry
- Modify: `packages/documents/src/pdf/preview-documents.test.ts` — `everyTable.productionRecord`, the value test's document list
- Modify: `packages/documents/src/template/edit.test.ts` — two tests
- Modify (generated): `packages/documents/src/pdf/__snapshots__/preview-documents.test.ts.snap`
- Copy from (precedent): `packages/documents/src/pdf/jobTraveler.samples.ts` and the `jobTraveler` entries in the same two files.

**Steps:**

1. Create `productionRecord.samples.ts` and run `pnpm --filter @carbon/checks license-headers`.
2. Export `SAMPLE_PRODUCTION_RECORD` with `company` copied from `SAMPLE_JOB_TRAVELER.company`. Use made-up demo values only. Give it every field of `ProductionRecordPrint`:
   1. `footerDocumentId: "JOB-002310 · v2 · Not confirmed ·"`, `version: 2`.
   2. `identification`: every string set, `durationDays: 12`.
   3. `customFields`: one entry, `{ name: "Inspection Plan", value: "IP-7" }`.
   4. `correctionReason`: one sentence.
   5. `superseded: null`.
   6. `tables`: two rows in each of the five tables. Use the column keys of `productionRecordSections` in `packages/database/src/production-record/sections.ts`, in its order. Give each column the `size`, `align` and `holdsIds` that `COLUMN_SIZES` and the format rules in the old route give it.
   7. `signOff.reviewed`: a name and a date. `signOff.confirmed`: `{ name: "", date: "" }`.
   8. `notes`: a `doc` with one paragraph of text.
3. Add `productionRecord: { Component: ProductionRecordPDF, sample: SAMPLE_PRODUCTION_RECORD }` to `DOCUMENT_PDFS`.
4. In `preview-documents.test.ts`, add this to `everyTable`. The first variant prints the five "Nothing recorded." texts, the dated notice and "day". The second prints the undated notice.

```ts
    // Empty tables, a one-day job and a Superseded version print words the
    // sample leaves out; an unknown replacement prints the short notice.
    productionRecord: (sample) => [
      {
        superseded: { version: 3, date: "2026-12-01" },
        identification: { ...sample.identification, durationDays: 1 },
        tables: Object.fromEntries(
          Object.entries(sample.tables).map(([key, table]: [string, any]) => [
            key,
            { ...table, rows: [] }
          ])
        )
      },
      { superseded: { version: null, date: null } }
    ],
```

5. Above the test "prints the %s values one document changed, in every table", add this list, and run that test over it instead of `pageDocuments`:

```ts
  // The production record prints every value from code: it has none to change.
  const valueDocuments = pageDocuments.filter((documentType) =>
    allMergeFields(documentType).some(isEditableValue)
  );
```

6. In `edit.test.ts`, inside `describe("validateDocumentEdit", …)`, add a test titled "refuses a value edit on a production record". Use `resolveTemplate("productionRecord", null)` and the edit `{ blocks: {}, settings: { valueEdits: { document: { "job.number": "JOB-9" } } } }`. Assert `toMatchObject([{ code: "valueLocked" }])`.
7. Add a test titled "offers a production record no value to change". Import `allMergeFields` from `./mergeFields` and `isEditableValue` from `./merge`. Assert `allMergeFields("productionRecord").filter(isEditableValue)` equals `[]`.
8. Run the document tests once. Vitest writes the new snapshots.
9. Open the snapshot file. Check that `prints every text of the productionRecord catalog it reaches` holds `[]`.
10. If that list is not empty, fix the sample or the variants until it is. Do not edit the snapshot by hand.

**Verify:**

```bash
pnpm --filter @carbon/documents test
pnpm --filter @carbon/documents test
pnpm exec turbo run typecheck --filter=@carbon/documents
pnpm --filter erp exec vitest run app/components/DocumentTemplateEditor
# Expected: both document runs pass, the second with no written or obsolete snapshot; the typecheck passes; every editor test passes
```

If `previewClick.pdf.test.ts` reports `"none"` for a run of the `productionRecord` sample, STOP and report the run's text. Do not improvise.

**Out of scope:** the snapshots of other documents. If one changes, STOP and report.

---

## Task 9: Register `productionRecord` as an edit type with its `"{job} v{version}"` label

**Depends on:** 5
**Files:**

- Modify: `packages/documents/src/template/edit.ts` — `DOCUMENT_EDIT_TYPES`
- Modify: `apps/erp/app/modules/settings/settings.utils.ts` — `DocumentEditRecord`, `DOCUMENT_EDIT_RECORDS`
- Modify: `apps/erp/app/modules/settings/settings.service.ts` — `getDocumentEditRecord`
- Modify: `apps/erp/app/modules/settings/settings.utils.document-edit.test.ts`
- Copy from (precedent): the `jobTraveler` entry of `DOCUMENT_EDIT_RECORDS`.

**Steps:**

1. Add `"productionRecord"` to `DOCUMENT_EDIT_TYPES`, after `"issue"`.
2. In `DocumentEditRecord`, add `| "productionRecord"` to the `table` union.
3. In `DocumentEditRecord`, after `readableId`, add this optional field:

```ts
  /**
   * The editor's label when `readableId` alone does not name the record: the
   * extra columns to select, and how they print. Absent: `readableId` prints.
   */
  label?: {
    select: string;
    format: (row: Record<string, unknown>) => string;
  };
```

4. Add this entry to `DOCUMENT_EDIT_RECORDS`, after `issue`:

```ts
  // One saved version: editable while Reviewed, frozen from Confirm on.
  productionRecord: {
    table: "productionRecord",
    readableId: "version",
    label: {
      select: "job(jobId)",
      format: (row) =>
        `${(row.job as { jobId?: string | null } | null)?.jobId ?? ""} v${String(row.version ?? "")}`.trim()
    },
    isLocked: (status) => status !== "Reviewed",
    notesColumn: "notes"
  }
```

5. In `getDocumentEditRecord`, add `record.label?.select` to the list of selected columns.
6. In the same function, set `label` to `record.label ? record.label.format(row) : String(row[record.readableId] ?? documentId)`.
7. In the test, add `productionRecord: { "production.jobs": "Edit" }` to the expected map.
8. Add a second test to the same file, titled "labels a production record version with its job and number". Assert `DOCUMENT_EDIT_RECORDS.productionRecord.label?.format({ version: 2, job: { jobId: "JOB-002310" } })` equals `"JOB-002310 v2"`.
9. Add one more assertion in that test: `isLocked("Reviewed")` is false, and `isLocked` of `"Confirmed"` and `"Superseded"` is true.

**Verify:**

```bash
pnpm --filter erp exec vitest run app/modules/settings/settings.utils.document-edit.test.ts
pnpm --filter @carbon/documents exec vitest run src/template
# Expected: every test passes in both runs
```

**Out of scope:** `DOCUMENT_TERMS_FIELD` (the record has no Terms block). `getDocumentTemplateConfig` in `settings.server.ts`: its enum serves the label routes only, so it stays as it is. `saveDocumentEditRow` needs no change: it locks `productionRecord` with `FOR UPDATE` and writes `notes`, `updatedBy` and `updatedAt`, which the table has.

---

## Task 10: Extract `renderProductionRecordPdf` and add the `renderDocumentWithEdit` arm

**Depends on:** 3, 7, 9
**Files:**

- Modify: `apps/erp/app/modules/production/production.pdf.tsx` — add `renderProductionRecordPdf`
- Modify: `apps/erp/app/modules/production/production.service.ts` — add `getProductionRecordPrintSource`
- Modify (rewrite): `apps/erp/app/routes/file+/job+/$jobId.record[.]pdf.tsx`
- Modify: `apps/erp/app/modules/settings/document-edit.pdf.tsx` — the `productionRecord` arm
- Copy from (precedent): `renderJobTravelerPdf` in `production.pdf.tsx`, and its `jobTraveler` arm in `document-edit.pdf.tsx`.

**Steps:**

1. In `production.service.ts`, after `getProductionRecordPurchaseLinks`, add this building block:

```ts
/** A saved version and what its PDF prints, by the version's row id; null when it is not the company's. */
export async function getProductionRecordPrintSource(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  recordId: string
) {
  const row = await db
    .selectFrom("productionRecord")
    .select(["jobId"])
    .where("id", "=", recordId)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (!row) return null;
  const [job, versions, record] = await Promise.all([
    getProductionRecordJob(db, companyId, row.jobId),
    getProductionRecordVersions(db, companyId, row.jobId),
    getProductionRecordSnapshot(db, companyId, recordId)
  ]);
  const selected = versions.find((version) => version.id === recordId);
  if (!job || !selected || !record) return null;
  return {
    jobReadableId: job.jobId,
    record,
    selected,
    supersededBy: supersedingVersion(versions, selected)
  };
}
```

2. In `production.pdf.tsx`, add the type and the function below. Move the formatting from the route into it: `COLUMN_SIZES` (rename to `PRODUCTION_RECORD_COLUMN_SIZES`), `day`, `text`, the sections, the signatures, the footer id and the file version.

```tsx
/** What the production record PDF prints from: a saved version, or the live record (`selected` null). */
export type ProductionRecordPrintSource = Pick<
  ProductionRecordPageData,
  "jobReadableId" | "record" | "selected" | "supersededBy"
>;

const PRODUCTION_RECORD_TABLES: Record<
  ProductionRecordSection["csvSection"],
  ProductionRecordTableKey
> = {
  Materials: "materials",
  Steps: "steps",
  Scrap: "scrap",
  Output: "output",
  Purchases: "purchases"
};

/**
 * A job's production record PDF. The file route and the Edit document preview
 * both print through here. A saved version prints the company template with
 * its own edit; the live record prints the company template.
 */
export async function renderProductionRecordPdf(
  client: SupabaseClient<Database>,
  {
    companyId,
    source,
    locale,
    edit,
    valueCollector
  }: {
    companyId: string;
    source: ProductionRecordPrintSource;
    locale: string;
    /** Draft edits to preview; omitted, the saved ones are read. */
    edit?: DocumentEdit | null;
    valueCollector?: ValueCollector;
  }
): Promise<{ body: Buffer; fileName: string }>
```

3. In its body, read these four in one `Promise.all`:
   1. `getCompany(client, companyId)`.
   2. `getCompanyTimeZone(client, companyId)` from `~/modules/shared/shared.service`.
   3. If `selected`: `getPrintedTemplate(client, { companyId, documentType: "productionRecord", documentId: selected.id }, edit)`. Else: `getCompanyTemplate(client, { companyId, documentType: "productionRecord" })`. Both come from `@carbon/lib/document-edit.server`.
   4. If `selected`: `client.from("productionRecord").select("notes").eq("id", selected.id).eq("companyId", companyId).maybeSingle()`. Else: `null`.
4. If the company or the notes read has an error, call `logger.error("Failed to load the production record PDF", { companyId, jobReadableId, error })` and throw `new Error("The production record could not be printed")`.
5. Read the sections with `resolveSections(client, companyId, collectSectionIds(template))`.
6. Call `await ensureFont(template.settings.fontFamily)`.
7. Build `identification` from `record.company` and `record.job`:

| Field | Value |
|---|---|
| `company` | `record.company.name` |
| `address` | `record.company.address.join(", ")` |
| `taxId`, `vatNumber` | the company field, or `""` |
| `job` | `record.job.jobId` |
| `item` | `[job.item, job.itemName].filter(Boolean).join(" ")` |
| `quantity` | `` `${formatQuantity(job.quantity, locale)} ${job.unit ?? ""}`.trim() `` |
| `location`, `startDate`, `endDate` | the job field, or `""` |
| `durationDays` | `job.durationDays` |

8. Build `customFields` from `record.job.customFields`.
9. Build `tables` from `productionRecordSections(record)`. Key each section by `PRODUCTION_RECORD_TABLES[section.csvSection]`. Each column is `{ key: column.key, size: PRODUCTION_RECORD_COLUMN_SIZES[column.key], align: column.format === "quantity" ? "right" : "left", holdsIds: column.format === "id" }`. Each cell is `text(column.format, cells[i] ?? null)`.
10. Build `signOff` as `{ name: selected?.reviewedByName ?? "", date: day(selected?.reviewedAt) }`, and the same for `confirmed`.
11. Set `superseded` to null unless `selected?.status === "Superseded"`. Then set it to `{ version: supersededBy.version, date: day(supersededBy.confirmedAt) }`, or `{ version: null, date: null }` without `supersededBy`.
12. Keep the footer id string exactly as the route builds it now.
13. Render with `renderToStream(<ProductionRecordPDF company={company.data as any} locale={locale} template={template} sections={sections} valueCollector={valueCollector} … />)`. Collect the buffer as `renderJobTravelerPdf` does.
14. Return `{ body, fileName: \`${jobReadableId} production record ${fileVersion}.pdf\` }`, with `fileVersion` as the route sets it now.
15. Rewrite the route loader to this shape. Delete everything the renderer now owns.

```tsx
export async function loader(args: LoaderFunctionArgs) {
  const {
    data,
    auth: { client, companyId }
  } = await getProductionRecordDownload(args, "PDF");
  const { locale } = getPreferenceHeaders(args.request);
  const { body, fileName } = await renderProductionRecordPdf(client, {
    companyId,
    source: data,
    locale
  });
  return new Response(new Uint8Array(body), {
    status: 200,
    headers: new Headers({
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${fileName}"`
    })
  });
}
```

16. In `renderDocumentWithEdit`, add this arm after `issue`. Import `getDatabaseClient` from `~/services/database.server`, `getProductionRecordPrintSource` from `~/modules/production/production.service`, and `renderProductionRecordPdf` from `~/modules/production/production.pdf`.

```ts
    case "productionRecord": {
      // `documentId` is the version's row id; the caller's company scopes the read.
      const source = await getProductionRecordPrintSource(
        getDatabaseClient(),
        companyId,
        id
      );
      if (!source) throw new Response("Document not found", { status: 404 });
      return pdfResponse(
        await renderProductionRecordPdf(client, {
          companyId,
          source,
          locale,
          edit,
          valueCollector
        })
      );
    }
```

**Verify:**

```bash
pnpm exec oxlint apps/erp/app/modules/production/production.pdf.tsx "apps/erp/app/routes/file+/job+/\$jobId.record[.]pdf.tsx" apps/erp/app/modules/settings/document-edit.pdf.tsx
grep -c "productionRecordTitle\|renderToStream" "apps/erp/app/routes/file+/job+/\$jobId.record[.]pdf.tsx"
# Expected: oxlint reports 0 errors; 0
```

The `erp` typecheck for this task runs in Task 16.

**Out of scope:** the CSV and JSON routes. The output of `getProductionRecord`. `getProductionRecordDownload` stays as it is.

---

## Task 11: Copy the edit and the notes to a correction in `reviewProductionRecordVersion`

**Depends on:** 3, 10
**Files:**

- Modify: `packages/database/src/production-record-reads.ts` — `insertProductionRecordVersion`
- Modify: `apps/erp/app/modules/production/production.service.ts` — `reviewProductionRecordVersion`
- Modify: `apps/erp/app/modules/production/production.server.ts` — the TSDoc of `reviewProductionRecord`
- Copy from (precedent): the `copyDocumentEdit` call for a quote revision in `production.service.ts` (search `documentType: "quote"`).

**Steps:**

1. In `insertProductionRecordVersion`, add `notes?: unknown;` to the `row` type.
2. In the same function, destructure `notes` with `live`, and insert `notes: notes == null ? null : toJson(notes)` beside the other columns.
3. In `reviewProductionRecordVersion`, add `"notes"` to the select of the `versions` query.
4. In the insert call of the same function, pass `notes: confirmed?.notes ?? null`.
5. After the insert, add:

```ts
  // A correction starts from the edit of the version it corrects.
  if (confirmed) {
    await copyDocumentEdit(db, {
      companyId,
      documentType: "productionRecord",
      fromId: confirmed.id,
      toId: inserted.id,
      userId,
      rowIds: new Map()
    });
  }
```

6. Leave the re-review branch (`if (reviewed)`) as it is. It updates the same row, so its edit and notes stay.
7. In the `@remarks` of `reviewProductionRecord`, add one sentence: "A correction starts with the edit and the notes of the version it corrects; a second Review of a Reviewed version keeps them."

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=@carbon/database
grep -n 'documentType: "productionRecord"' apps/erp/app/modules/production/production.service.ts
# Expected: the typecheck passes; one line inside reviewProductionRecordVersion
```

Task 14 proves the behavior against the database.

**Out of scope:** `confirmProductionRecordVersion` (its row lock already freezes the edit). The demo seed.

---

## Task 12: Remove the title and subtitle from Settings → Production

**Depends on:** 3
**Files:**

- Modify: `apps/erp/app/modules/settings/settings.models.ts` — delete `productionRecordHeadingValidator`
- Modify: `apps/erp/app/modules/settings/settings.server.ts` — `updateProductionSettings` input
- Modify: `apps/erp/app/routes/x+/settings+/production.tsx` — the form branch, the toast and the card

**Steps:**

1. In `settings.models.ts`, delete `productionRecordHeadingValidator` and its comment.
2. In `updateProductionSettings`, delete the `productionRecordTitle` and `productionRecordSubtitle` input fields.
3. In `production.tsx`, delete `productionRecordHeadingValidator` from the import.
4. Delete the `productionRecordHeadingValidator` branch of `productionSettingsForm`.
5. Delete the `if` that returns `` t`Production Record heading updated` ``.
6. Delete the whole `<Card>` whose `ValidatedForm` uses `productionRecordHeadingValidator`.
7. Run `grep -n "<Input\|<TextArea" "apps/erp/app/routes/x+/settings+/production.tsx"`.
8. If a name has no use left, delete it from the `~/components/Form` import.

**Verify:**

```bash
git grep -n "productionRecordTitle\|productionRecordSubtitle\|productionRecordHeading" -- apps packages/documents tests
pnpm exec oxlint "apps/erp/app/routes/x+/settings+/production.tsx" apps/erp/app/modules/settings/settings.models.ts
# Expected: no output from git grep; oxlint reports 0 errors
```

**Out of scope:** `packages/jobs/manifests/schema.json` (the pre-commit hook and `pnpm db:check:backups` regenerate it, in Task 16). The `.po` files (Task 15).

---

## Task 13: Add "Edit document" to the record page's Download menu

**Depends on:** 9
**Files:**

- Modify: `apps/erp/app/modules/production/ui/Jobs/ProductionRecordView.tsx`
- Copy from (precedent): `apps/erp/app/modules/invoicing/ui/SalesInvoice/SalesInvoiceHeader.tsx` (`useDocumentEditModal`, `EditDocumentMenuItem`, `{documentEdit.modal}`).

**Steps:**

1. Import `EditDocumentMenuItem` and `useDocumentEditModal` from `~/components/DocumentEditModal`.
2. After `const { record: shown, selected, versions, supersededBy } = data;`, add `const documentEdit = useDocumentEditModal("productionRecord", selected?.id);`. **Autonomous (execute):** the plan said after `confirmModal`, but `selected` is declared after it.
3. In the Download `DropdownMenuContent`, after the PDF `DropdownMenuItem`, add:

```tsx
                {documentEdit.canEdit && (
                  <EditDocumentMenuItem onSelect={documentEdit.openEditor} />
                )}
```

4. After `<ProductionRecordConfirmModal … />`, add `{documentEdit.modal}`. A dropdown unmounts its items, so the modal renders outside the menu.
5. Do not add a status check. The live record has no `selected`, so `canEdit` is false. A Confirmed or Superseded version opens read-only, because `isLocked` says so.

**Verify:**

```bash
pnpm exec oxlint apps/erp/app/modules/production/ui/Jobs/ProductionRecordView.tsx
grep -c 'useDocumentEditModal("productionRecord", selected?.id)' apps/erp/app/modules/production/ui/Jobs/ProductionRecordView.tsx
# Expected: 0 errors; 1
```

**Out of scope:** the job header's "Edit document" (it edits the job traveler). New UI strings: "Edit document" exists already.

---

## Task 14: Add the integration test and the authz SQL cases

**Depends on:** 4, 9, 11
**Files:**

- Create: `tests/integration/production/production-record-document-edit.test.ts`
- Modify: `tests/integration/sql/document-edit-authz.test.sql`
- Copy from (precedent): `tests/integration/production/production-record-confirm-concurrency.test.ts` (`contextOn`, `completedJob`, `reviewOn`, `confirmArgs`, `versionsOf`) and `tests/integration/platform/document-edit.test.ts`.

**Steps:**

1. Create the test file and run `pnpm --filter @carbon/checks license-headers`. **Autonomous (execute):** the script lists tracked files only. Run `git add -N <file>` first, then `git reset -- <file>` after it.
2. Copy `contextOn`, `completedJob`, the review helper and the confirm arguments from the precedent. Use `timeZone: "UTC"` and a fixed `NOW`.
3. Define `NOTES` as a `doc` with one paragraph, and `EDIT` as `{ blocks: { recordScrap: { visible: false }, recordMaterials: { text: { heading: "Parts used" }, hide: ["unit"] } }, settings: {} }`.
4. Write a test titled "a Reviewed version saves its edit and notes, and a Confirmed one refuses and keeps them":
   1. Review a completed job. Read version 1.
   2. Call `saveDocumentEditRow(db, { companyId, documentType: "productionRecord", documentId: v1.id, edit: EDIT, notes: NOTES, userId: USER })`. Expect `"saved"`.
   3. Confirm version 1 with `confirmProductionRecordVersion`. Expect no error.
   4. Save again with another heading and other notes. Expect `"locked"`.
   5. Read the `documentEdit` row and the version's `notes`. Expect `blocks` to equal `EDIT.blocks` and `notes` to equal `NOTES`.
5. Write a test titled "a correction starts from the edit and notes of the version it corrects":
   1. Review, save `EDIT` and `NOTES`, confirm version 1.
   2. Review again with the correction reason `"Wrong lot recorded"`.
   3. Read version 2. Expect its `notes` to equal `NOTES`.
   4. Read the `documentEdit` row whose `documentId` is version 2's id. Expect its `blocks` to equal `EDIT.blocks`.
6. Write a test titled "a second Review of a Reviewed version keeps its edit and notes":
   1. Review, save `EDIT` and `NOTES`, review again with no reason.
   2. Expect one version only, with the same id.
   3. Expect its `notes` and its `documentEdit` row unchanged.
7. In `document-edit-authz.test.sql`, add a user `production text := gen_random_uuid()::text; -- production rights only`.
8. Insert that user into `"user"` and `"userToCompany"` (company A, `'employee'`), with `(company_a, production, 'Production', 'View', 'system')` in `permission`.
9. Add `(company_a, 'productionRecord', 'record', 'system')` to the first `"documentEdit"` insert.
10. Add these checks before the "Nobody writes through the API" block. Each raises an exception on a wrong count:
    1. As `production`: one row of type `'productionRecord'`, zero rows of type `'salesInvoice'`.
    2. As `invoicing`: zero rows of type `'productionRecord'`.
11. Keep the plain employee's check at 1 and the trigger count at 11. A production record has no cleanup trigger.

**Verify:**

```bash
crbn test --integration -- integration/production/production-record-document-edit.test.ts integration/platform/document-edit.test.ts
pnpm exec oxnode scripts/run-local-accounting-check.ts psql -X -v ON_ERROR_STOP=1 -f tests/integration/sql/document-edit-authz.test.sql
# Expected: every test passes; the psql run ends with "NOTICE:  document-edit-authz: all checks passed"
```

If `crbn` is not on the PATH, use `packages/dev/bin/crbn`.

**Autonomous (execute):** Vitest runs from `tests/`, so a `tests/…` filter finds no file and the run passes with "0 tests". The paths above start at `integration/`. On OrbStack, set `DOCKER_HOST=unix://$HOME/.orbstack/run/docker.sock`: testcontainers does not read the Docker context.

**Out of scope:** an e2e test. The two-connection save-versus-Confirm race: both take the same row lock (`saveDocumentEditRow`, `confirmProductionRecordVersion`), which existing tests cover.

---

## Task 15: Update the docs, the guides and the translations

**Depends on:** 1–14
**Files:**

- Modify: `docs/content/docs/reference/production-record.mdx`
- Modify: `docs/content/docs/reference/document-templates.mdx`
- Modify: `packages/documents/docs/document-template-customizer.md`
- Modify: `packages/documents/AGENTS.md`
- Modify: `apps/erp/app/modules/production/AGENTS.md`
- Modify: `packages/locale/locales/*/erp.po`

**Steps:**

1. Load the `carbon-docs` skill. Ground every sentence in the code from Tasks 1–14.
2. In `production-record.mdx`, replace the paragraph that starts "The PDF heading is the title and subtitle set in Settings → Production". Say that the PDF prints from the Production Record template in Settings → Document Templates, and that its title is a text of that template.
3. In the same page, add a section "Edit document" with 5 facts:
   1. A saved version's Download menu has Edit document.
   2. It changes words, hides columns and sections, and holds notes.
   3. Values print as recorded and cannot change.
   4. The edit can change while the version is Reviewed and freezes at Confirm.
   5. A correction starts from the edit and the notes of the version it corrects. The live record has no edit.
4. In the `<AgentContext>` of the same page, replace the sentence about `companySettings.productionRecordTitle`. Name the `productionRecord` template type, the `productionRecord."notes"` column, and the `documentEdit` row keyed by the version id.
5. In `document-templates.mdx`, add "production records" to the list of printed documents. In "Editing one document", add one paragraph: on a production record, no value can change, and a confirmed version opens read-only.
6. In `document-template-customizer.md`:
   1. Under "Values are variables", add: the Production Record prints every value from code, because it is evidence.
   2. Under "Rules no test proves yet", change the `copyDocumentEdit` line: a quote revision and a production record correction copy the edit.
   3. Add `tests/integration/production/production-record-document-edit.test.ts` to the test list.
   4. Under "Never", after the `data.values.row(…)` line, add: except the Production Record, whose values no document may change.
7. In `packages/documents/AGENTS.md`, extend the "Variable" term: the Production Record's values are an exception too.
8. In `apps/erp/app/modules/production/AGENTS.md`, extend the Production Record line: its PDF is `renderProductionRecordPdf` (`production.pdf.tsx`), a `productionRecord` template document with Edit document per saved version.
9. Run `pnpm lingui:extract`.
10. Run the `translate` skill for the new merge field names.
11. If extract changes `.po` lines that no change of this plan caused, revert those lines.

**Autonomous (execute):** the 4 new merge field names (Confirmation Date, Review Date, Superseded By Version, Superseded Date) were translated directly for the 12 locales, reusing each locale's existing "Version", "Reviewed By" and "Superseded" words, instead of a Haiku fan-out for 48 short strings. Extract ran once; a script then kept the original catalog blocks, added only the 4 new entries and dropped the 4 msgids Task 12 removed, and `lingui:clean` stripped the origin lines. A second extract on a copy reported Missing 0 in every locale.

**Autonomous (execute):** the docs say a line under the title is a Rich Text block under the Header block (the template has no subtitle text), the PDF row names the version's notes, and the customizer guide's "How it connects" names the correction copy (`reviewProductionRecordVersion`).

**Verify:**

```bash
pnpm --filter @carbon/content test
git grep -n "productionRecordTitle\|productionRecordSubtitle" -- docs packages/documents apps/erp/app/modules
git diff --stat -- packages/locale/locales
# Expected: the content tests pass; no output from git grep; only erp.po files change
```

**Out of scope:** a changelog entry. `.ai/specs/2026-11-26-production-record.md` and its plan (they record the earlier design).

---

## Task 16: Final verification (main agent only)

**Depends on:** 1–15
**Files:** none (generated files only: `packages/jobs/manifests/schema.json`, the MCP manifest digest)

**Steps:**

1. Warning: only the main agent runs this task. No subagent may run step 2 or step 3.
2. Run `pnpm exec turbo run typecheck --filter=erp`. Run it once.
3. Run `pnpm run generate:mcp`.
4. Run `pnpm exec turbo run typecheck --filter=@carbon/documents --filter=@carbon/database`.
5. Run `pnpm --filter @carbon/documents test`.
6. Run `pnpm --filter @carbon/database exec vitest run src/authz`.
7. Run `pnpm --filter erp exec vitest run app/modules/settings app/components/DocumentTemplateEditor app/modules/production`.
8. Run `pnpm run lint`.
9. Run `pnpm db:migrate`.
10. Run `pnpm db:check:datasets`.
11. Run `pnpm db:check:backups`. It regenerates `packages/jobs/manifests/schema.json` without the two removed columns.
12. Run `pnpm run db:seed:dev -- --email test@carbon.ms --dataset satellite`.
13. If any step fails, fix the cause in the task that owns the file. Then run this task again from step 2.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
pnpm run generate:mcp
pnpm db:check:datasets
git grep -c "productionRecordTitle" -- packages/jobs/manifests/schema.json
# Expected: the typecheck passes; generate:mcp ends without an error; the dataset check passes; 0 (or "no match")
```

**Out of scope:** the e2e suite. Run `pnpm --filter @carbon/tests e2e production/` before a PR, and put its result in the PR's Evidence.

---

## Task 17: Browser verification

**Depends on:** 16
**Files:** none

**Steps:**

1. Ask the user for permission to drive the browser. If they decline, skip this task and report it as not verified.
2. Load the `auth` skill, then the `test` skill. Set `AGENT_BROWSER_SESSION` to a name of your own.
3. Open the seeded Confirmed record's job at `/x/job/<jobId>/record`. Click Review with a correction reason.
4. Check acceptance criterion 1: in Download → Edit document, the title reads "Editing <job> v2 only". Rename the Materials heading, hide the Scrap section and the Unit column, add a note, then Save. Download the PDF and see all four changes.
5. Check criterion 2: change a word, click Download in the editor without Save, and see the draft in the PDF.
6. Check criterion 3: Confirm version 2. Open Edit document: it shows no Save and no Reset.
7. Check criterion 4: Review again with a reason. Version 3's editor opens with version 2's edit and notes.
8. Check criterion 5: select the live record. The Download menu has no Edit document.
9. Check criteria 7 and 8: Settings → Document Templates lists Production Record. Settings → Production has no title or subtitle fields.

**Verify:**

```bash
# Browser check; record each criterion as pass or fail in the hand-off message.
# Expected: criteria 1, 2, 3, 4, 5, 7 and 8 pass
```

**Out of scope:** criterion 6 and criterion 9 (Tasks 8, 14 and 16 prove them).

---

## Task 18: Review fixes: Confirm freezes the printed template; the server refuses hiding a block that must print

**Depends on:** 1–17
**Source:** `.ai/plans/2026-12-04-production-record-document-edit-review.md`, Blockers 1 and 2.
**Files:**

- Modify: `packages/database/supabase/migrations/20261204060000_production-record.sql` — add `"printedTemplate" JSONB`
- Modify (generated): `packages/database/src/types.ts`, `packages/database/src/swagger-docs-schema.ts`
- Modify: `packages/lib/src/document-edit.server.ts` — `getPrintedTemplateIn`, a Kysely read that joins the caller's transaction
- Modify: `apps/erp/app/modules/production/production.service.ts` — `confirmProductionRecordVersion`, `getProductionRecordTemplate`
- Modify: `apps/erp/app/modules/production/production.pdf.tsx` — `renderProductionRecordPdf`
- Modify: `packages/documents/src/template/edit.ts` — `validateDocumentEdit`
- Modify: `packages/documents/src/template/edit.test.ts`, `tests/integration/production/production-record-document-edit.test.ts`
- Modify: `docs/content/docs/reference/production-record.mdx`, `packages/documents/docs/document-template-customizer.md`

**Steps:**

1. Add `"printedTemplate" JSONB` after `"notes"` in the branch migration.
2. Reset the local database as in Task 3. Run `pnpm run generate:types`.
3. Reseed with `pnpm run db:seed:dev -- --email test@carbon.ms --dataset satellite`.
4. Add `getPrintedTemplateIn(db, args)`: it reads `documentTemplate` and `documentEdit` through Kysely.
5. In `confirmProductionRecordVersion`, read that template after the row lock.
6. Set `printedTemplate` in the UPDATE that sets Confirmed.
7. Add `getProductionRecordTemplate(client, args)`. It returns the stored template when the version has one, else the company template with the edit.
8. Make `renderProductionRecordPdf` read its template and notes through it.
9. In `validateDocumentEdit`, add a `notHideable` problem for `visible: false` on a block that `BLOCK_META` marks not hideable.
10. Add a unit test for step 9 and an integration test for steps 5–8.
11. Update the docs lines that describe a Confirmed PDF.

**Verify:**

```bash
pnpm --filter @carbon/documents exec vitest run src/template/edit.test.ts
crbn test --integration -- integration/production/production-record-document-edit.test.ts
pnpm exec turbo run typecheck --filter=@carbon/database --filter=@carbon/documents --filter=@carbon/lib
pnpm db:check:datasets
# Expected: every test passes; the typechecks pass; the dataset check passes
```

**Out of scope:** the `erp` typecheck and `generate:mcp` (the main agent runs them). The code-judo items of the review.
