# Production Record: where the data lives and what to copy

Research for `.ai/specs/2026-11-26-production-record.md`. Part A maps each record field to its source. Part B lists the code to copy.

## Part A: data sources

Column lists cite the generated types `packages/database/src/types.ts` (abbrev. **T**), which reflect the newest migration state. Abbrevs: **PS** = `apps/erp/app/modules/production/production.service.ts`, **IS** = `apps/erp/app/modules/inventory/inventory.service.ts`, **MIG** = `packages/database/supabase/migrations/`.

## 1. Company

| Field | Source | Evidence |
|---|---|---|
| name | `company.name` | T:7831 |
| address | `company.addressLine1/addressLine2/city/stateProvince/postalCode/countryCode` | T:7809-7813, 7833-7838 |
| tax id | `company.taxId` | T:7840; MIG `20230123004116_users-and-companies.sql:22` |
| VAT | `company.vatNumber` | T:7843; MIG `20260304112615_purchasing-info.sql:4` |
| registration no. / EORI | `company.registrationNumber`, `company.eori` | T:7835, 7820; MIG `20260727105000_registration-number.sql:4-5`, `20260512000000_company-eori-and-watermark.sql:2` |
| logo | `company.logoLight/logoDark` (getCompany adds the public URL) | settings.service.ts:530-547 |
| settings | `companySettings` has no tax fields (only `useMetric`, traveler flags, etc.) | T:8459-8563 |

Reader: `getCompany(client, companyId)` and `getCompanySettings` in `apps/erp/app/modules/settings/settings.service.ts:516`, `:573`.
Location address (the job's site) is on `location.addressLine1..postalCode`, plus `latitude/longitude` (T:7595-7609).

## 2. Job

| Field | Source | Evidence |
|---|---|---|
| readable id | `job.jobId` (internal key `job.id`) | T:31395, 31393 |
| item | `job.itemId` -> `item.readableIdWithRevision`, `item.name`. The `jobs` view already has `itemReadableIdWithRevision`, `name`, `itemTrackingType`, `jobMakeMethodId` | T:31394; view `MIG/20261006220401_fleet-bridge.sql:216-238` |
| start date | `job.startDate` (planned), `job.releasedDate` | T:31419, 31412 |
| end / completed | `job.dueDate`, `job.completedDate`. `completedDate` is set to `NOW()` by `util.receive_job_output` and cleared on reopen | T:31389, 31380; `MIG/20261124175814_mixed-completion-receipts.sql:371-373`; PS:4110-4132 |
| status values | enum `jobStatus`: Draft, Ready, In Progress, Paused, Completed, Cancelled, Overdue, Due Today, Planned, Closed | T:114397-114407 |
| quantity | `job.quantity`, `quantityComplete`, `quantityReceivedToInventory`, `scrapQuantity`, `productionQuantity`, `unitOfMeasureCode` | T:31405-31407, 31417, 31401, 31423 |
| location | `job.locationId` -> `location`; target bin `job.storageUnitId` | T:31396, 31421 |
| tags / notes / customFields | `job.tags`, `job.notes` (JSON), `job.customFields` | T:31422, 31398, 31387 |

Reader: `getJob(client, id)` reads the `jobs` view (PS:1436). Note: the `jobs` view does `j.*` at creation, so `job` columns added later are not in it (PS:1441-1444 says so for the project columns).

## 3. Field steps = job operations

| Field | Source | Evidence |
|---|---|---|
| description | `jobOperation.description` | T:33140 |
| process name | `jobOperation.processId` -> `process.name` | T:33166; T:52710 |
| order | `jobOperation.order` (number), `operationOrder` enum `After Previous / With Previous` | T:33162, 33157; T:114543 |
| planned dates | `jobOperation.startDate`, `dueDate`; status enum `jobOperationStatus` (Canceled, Done, In Progress, Paused, Ready, Todo, Waiting) | T:33175, 33141; T:114389-114396 |
| planned work center | `jobOperation.workCenterId` | T:33181 |
| op quantities | `jobOperation.quantityComplete`, `quantityScrapped`, `quantityReworked` | T:33168-33170 |
| which make method | `jobOperation.jobMakeMethodId` (root vs sub-assembly) | T:33146 |
| actual dates worked | `productionEvent.startTime`, `endTime`, `duration`, `type` (enum Setup / Labor / Machine) | T:52866-52874; T:114665 |
| who | `productionEvent.employeeId` -> `user.id` (FK `productionEvent_employeeId_fkey` -> `user`) -> `user.fullName` / `firstName` / `lastName` | T:52866; T:53001-53005; T:87209 |
| equipment | `productionEvent.workCenterId` -> `workCenter.name` | T:52877; T:88660 |
| event notes | `productionEvent.notes` | T:52871 |
| tools | `jobOperationTool.operationId` (not `jobOperationId`), `toolId` -> `item` (FK), `quantity` | T:34736-34738; T:34857-34867 |

Readers:
- `getProductionEventsByJob(client, jobId)`: reads id, jobOperationId, type, startTime, endTime, employeeId through `jobOperation!inner(jobId)`. It does **not** select `workCenterId` (PS:1693-1703).
- `getProductionEventsByOperations(client, opIds)`: `*` plus the operation description, ordered by startTime (PS:2864-2876).
- `getProductionDataByOperations(client, opIds)`: quantities, events and `jobOperationNote` in one call (PS:3026-3053).
- `getJobOperationsList` (id, description, order) (PS:2459-2467); `getJobOperations` (PS:2363).
- `getJobOperationsByMethodId(s)`: each op with `jobOperationTool(*)`, parameters and steps (PS:2470-2503).

## 4. Materials per step

**Planned / issued (jobMaterial):** `jobMaterial.jobOperationId` (nullable), `itemId`, `description`, `quantity` (per unit), `estimatedQuantity`, `quantityIssued`, `unitOfMeasureCode`, `methodType`, `requiresBatchTracking/SerialTracking`, `jobMakeMethodId` (T:32569-32600).
Readers: `getJobMaterialsByMethodId` (PS:2321-2341); `getJobMaterialsWithQuantityOnHand` (PS:1788); the traveler's own select (production.pdf.tsx:193-197).

**Actual batch / serial consumed (tracked).** Written by `consumeTrackedEntitiesIntoOperation` (IS:30359):
- `trackedActivity`: `type = 'Consume'`, `sourceDocument = 'Job Material'`, `sourceDocumentId = jobMaterial.id`, `attributes` = `{Job: job.id, "Job Make Method", "Job Material": jobMaterial.id, Employee}` (IS:30700-30724).
- `trackedActivityOutput`: the job's output entity (IS:30726-30735).
- `trackedActivityInput`: (`trackedEntityId` = the consumed lot, or the split child on a partial draw, `quantity`) (IS:30881-30887, 30908-30913).
- The consumed entity is set to `status = 'Consumed'` (IS:30871-30878).
- `itemLedger` row: `entryType 'Consumption'`, `documentType 'Job Consumption'`, `documentId = job.id`, `trackedEntityId`, `storageUnitId`, `quantity < 0`. It has **no `documentLineId`** (IS:30889-30904). It is skipped for Make-to-Order materials (IS:30889).
- A give-back writes `trackedActivity.type = 'Unconsume'`, which reverses inputs and outputs. Existing net readers subtract it (IS:30309-30340; `apps/mes/app/services/traveler.server.ts:137-260`).

Query path, jobId (readable) -> lots:
`job` (jobId -> id) -> `trackedActivity` where `type='Consume'` and `attributes->>'Job' = job.id` -> `trackedActivityInput(trackedEntityId, quantity)` -> `trackedEntity(readableId, itemId, sourceDocumentReadableId, attributes)` -> `item(readableIdWithRevision, name, unitOfMeasureCode)`. For the operation: `attributes->>'Job Material'` -> `jobMaterial.jobOperationId` -> `jobOperation`. Subtract the `Unconsume` activities with the same `Job Material`.
UoM: the lot's quantity is in the item's unit. `jobMaterial.unitOfMeasureCode` is on the material row (T:32597).
An existing seed read by `attributes->>Job`: `fetchJobScopedLineage` (IS:10508-10527).

**Untracked material issued per job.** `itemLedger` rows with `documentType='Job Consumption'`, `documentId = job.id`, `documentLineId = jobOperationId`, `itemId`, `quantity` (negative), `storageUnitId`, `trackedEntityId` NULL:
- backflush `issueJobOperationMaterials`: untracked materials only (IS:28545-28546), rows at IS:28785-28798, 28829-28842, 28873-28886.
- manual `partToOperation` issue (`documentLineId: id` = operation id) (IS:33262-33270, 33337-33345, 33425-33433).
- Also `jobMaterial.quantityIssued` is incremented (IS:28891-28899).
- The record does not group these rows by `documentLineId`: an issue and its return can carry different values. It nets the Job Consumption rows per item over the whole job (`production-record-reads.ts`). A Non-Inventory item books no ledger row, so the record uses `jobMaterial.quantityIssued` for it.
- **Caveat:** `itemLedger` can be read only with the inventory or accounting view permission. Production readers use Kysely for this reason (PS:3536-3540).
- Column list: T:29240-29267.

## 5. Scrap

- **Operation scrap:** `productionQuantity` with `type='Scrap'` (enum Rework / Scrap / Production), `quantity`, `scrapReasonId` -> `scrapReason.name`, `jobOperationId`, `notes`, `createdAt/By` (T:53115-53131; T:114666; T:75404-75410). Readers: `getProductionQuantities(client, opIds)` (PS:2999-3023). It does not embed `scrapReason`; the quantities route loads `getScrapReasons` separately (`apps/erp/app/routes/x+/job+/$jobId.quantities.tsx:63-70`).
- **`jobMaterialScrap`** (`MIG/20261117120000_job-material-scrap.sql:1-41`): one row per **material part** that an operator scraps at an operation (loose or in a kit), replaced from the shelf. Columns: `jobMaterialId`, `jobOperationId` (soft refs), `itemId`, `trackedEntityId` (the scrapped lot or serial), `quantity`, `scrapReasonId` (NOT NULL), `replacement` enum `Shelf | Water Spider`, `materialRequestId`, `notes`, `idempotencyKey`, `createdBy/At`. The stock movement is `itemLedger.documentType='Scrap'`, `documentLineId = jobMaterialScrap.id` (migration comment lines 1-5). The only writer is the `scrapJobPart` case (IS:33545, insert IS:33659-33687). No UI reader found.

## 6. Output

- **Output lot:** created when the job is inserted by the `sync_insert_job_make_method` interceptor. It is a `trackedEntity` with `status 'Reserved'`, `sourceDocument 'Item'`, `attributes {Job: job.id, "Job Make Method": jmm.id}`, and **no readableId at insert** (`MIG/20261004194527_event-attachments.sql:1052-1087`). I did not verify where its batch number (`readableId`) is assigned later.
- Readers: `getTrackedEntityByJobId` (root make method -> live entity with no split pointers) (PS:3300-3332); `getTrackedEntitiesByJobId` (PS:3335-3366); `getJobTrackedEntitiesPreview` (PS:3369).
- **Receipt to stock:** `util.receive_job_output` (`MIG/20261124175814_mixed-completion-receipts.sql:4`, called by `complete_job_to_inventory`, `MIG/20261124083714_unit-hold-job-receipt.sql:14`):
  - finds the batch lot by `attributes->>'Job Make Method'`, status not Consumed, and follows Merge activities if needed (lines 621-662);
  - writes `itemLedger` with `entryType 'Assembly Output'`, `documentType 'Job Receipt'`, `documentId = job.id`, `trackedEntityId`, `storageUnitId = p_storage_unit_id`, `quantity`, `locationId` (batch: 671-680; untracked: 933-940);
  - sets `job.status='Completed'`, `completedDate=NOW()`, `quantityComplete` (371-376).
- So: completed qty = `job.quantityComplete`. Storage unit = `itemLedger(documentType='Job Receipt', documentId=job.id).storageUnitId` -> `storageUnit.name` (T:79390). Date = `job.completedDate` or the ledger's `postingDate/createdAt`.
- Existing reader: `getJobReceiptSnapshot(db, jobId, companyId)` joins the Job Receipt ledger rows (PS:3544-3560).

## 7. Purchase trail (tracked lots)

- A receipt lot is created by RPC `update_receipt_line_batch_tracking`. It sets `attributes = {"Receipt Line": receiptLine.id, Receipt: receipt.id, Supplier?}` and `readableId = batch number`, with `sourceDocument='Item'` (`MIG/20260923220000_receipt-batch-tracking-settle-status.sql:18, 66-73, 96-120`). Attribute keys are typed in `packages/utils/src/types.ts:52-80`.
- A partial-draw split child copies the parent's `attributes` and `readableId`, and adds `"Split From Entity ID"` (`buildBatchSplitRecords`, `packages/database/src/batch-split.ts`). So a consumed child still has `Receipt` and `Receipt Line`. Merged lots carry `"Merged From Entity IDs"` (types.ts:75); I did not trace merges further.
- `receipt.id` -> `receipt.receiptId` (readable), `sourceDocument` (enum, includes `'Purchase Order'`), `sourceDocumentId` (= `purchaseOrder.id`), `sourceDocumentReadableId`, `supplierId`, `postingDate` (T:67241-67249; T:114817-114828).
- `purchaseOrder.purchaseOrderId` is the readable PO number (T:59630). `receiptLine.lineId`, `receivedQuantity`, `unitOfMeasure`, `unitPrice` (T:67695-67706). I did not confirm that `lineId` = purchaseOrderLine id.
- Posting also writes `trackedActivity type 'Receive'` with `attributes {"Purchase Order": receipt.sourceDocumentId, Receipt, Employee}` and outputs the lots (IS:17933-17980).
- **Untracked materials:** no persisted link to a receipt was found. Consumption `itemLedger` rows carry only job and operation. FIFO cost relief computes `layersConsumed` in memory only (`packages/database/src/cost-relief.ts:115-171`; the only readers are shared.service.ts:16542 and IS:17534). `costLedger.appliesToCostLedgerId` is for invoice adjustments, not consumption (IS:16962).

## 8. Loaders to reuse

| Loader | Path | What it gives |
|---|---|---|
| Job layout | `apps/erp/app/routes/x+/job+/$jobId.tsx:104-175` | job, project charge, op list, receipt holds, tracked entity preview, method tree |
| Job details | `apps/erp/app/routes/x+/job+/$jobId.details.tsx:60-144` | root make method, materials and ops by method, PO lines, `getProductionDataByOperations` |
| Events page | `apps/erp/app/routes/x+/job+/$jobId.events.tsx:27-71` | ops list -> `getProductionEvents` + work centers |
| Quantities page | `apps/erp/app/routes/x+/job+/$jobId.quantities.tsx:26-70` | `getProductionQuantities` + scrap reasons |
| Materials page | `apps/erp/app/routes/x+/job+/$jobId.materials.tsx:24-124` | materials with on-hand, picks |
| Operations page | `apps/erp/app/routes/x+/job+/$jobId.operations.tsx:26-48` | `getJobOperations` |
| Job Traveler PDF | `apps/erp/app/routes/file+/job+/$jobId.traveler[.]pdf.tsx` -> `renderJobTravelerPdf` in `apps/erp/app/modules/production/production.pdf.tsx:62-210` | company + settings, method tree, ops by method ids (with tools), materials, output batch number; PDF component `packages/documents/src/pdf/JobTravelerPDF.tsx` |
| Job lineage graph | `apps/erp/app/routes/x+/traceability+/graph.tsx:99,133` -> `fetchJobScopedLineage` (IS:10508) | all entities and activities with `attributes->>Job`, BFS both ways |
| MES unit consumption | `apps/mes/app/services/traveler.server.ts:137` `getUnitConsumption` | net Consume minus Unconsume per unit and material (paged) |

## 9. External location IDs, area, custom fields

- No concept of an external location id or an area per job was found in `apps/erp/app`, the migrations or `packages/database/src`.
- `job.customFields` (JSON) exists (T:31387), and `job` is registered in `customFieldTable` (`MIG/20240909194622_jobs.sql:346-347`). It is edited on `apps/erp/app/modules/production/ui/Jobs/JobProperties.tsx:695-696`. This is the existing place for an external location id or area per job.
- `jobOperation.customFields` exists (T:33139), but `jobOperation` is not in `customFieldTable` (only `methodOperation`), so there is no UI for it.
- `job.tags` (T:31422); `location.latitude/longitude` (T:7606-7607); `storageUnit` (name, parentId, customFields) could model a field or bed (T:79379-79399). That is an option I inferred, not something existing code does.

## Part B: precedents

All paths are relative to `/Users/aashu/conductor/workspaces/carbon/bordeaux-v1/`. Every row below was read in this session.

## 1. PDF

### How the Job Traveler is built and served

| What | Where | Notes |
|---|---|---|
| File route | `apps/erp/app/routes/file+/job+/$jobId.traveler[.]pdf.tsx:11-28` | `authorize(request)` with no page key (:12), calls `renderJobTravelerPdf(getCarbonServiceRole(), {companyId, jobId, locale})`, returns `application/pdf` with `inline; filename=` (:21-27) |
| Second route (by make method) | `apps/erp/app/routes/file+/traveler+/$id[.]pdf.tsx` | same renderer |
| Path helpers | `apps/erp/app/utils/path.ts:1284-1286` | `path.to.file.jobTraveler(id)`, `path.to.file.jobTravelerByJobId(jobId)` |
| Renderer (data + render) | `apps/erp/app/modules/production/production.pdf.tsx:62-347` | loads job (:80), **checks `job.companyId === companyId` because it runs as service role** (:86-89), `Promise.all` of company, companySettings, customer, method tree, `getPrintedTemplate` (:119-140), then `renderToStream(<Document><Page size="A4">…)` (:310-345), buffers the stream (:347-357) |
| Footer per page | `production.pdf.tsx:363-387` (`TravelerFooter` wraps `Footer`) | |
| PDF component | `packages/documents/src/pdf/JobTravelerPDF.tsx:133-202` | wraps `DocumentPage` (template-driven blocks via `jobTravelerBlockRegistry`, :113-131). Heavy: it is a customizable document template. |
| Simpler hand-built precedent (better fit) | `packages/documents/src/pdf/ContractFinancingRequestPDF.tsx:43-62` + route `apps/erp/app/routes/file+/contract+/financing.$requestId[.]pdf.tsx` | `<Template title meta footerDocumentId>` + `<Header company title>` + body; route formats every value, no template customizer. Copy this shape for the record. |

### Fixed header/footer and "Page X of Y"

| What | Where |
|---|---|
| Shared page wrapper | `packages/documents/src/pdf/components/Template.tsx:37-110` |
| **Page size is hard-coded A4** for every document PDF | `Template.tsx:86` (`<Page size="A4">`), also `production.pdf.tsx:318`. No company paper-size setting exists (grep for `paperSize`/`LETTER` only hits label PDFs: `KanbanLabelPDF.tsx:73`, `ProductLabelPDF.tsx:70`). |
| Header repeated on every page | `Template.tsx:88-92`: `<View fixed>` around header content |
| Footer repeated on every page | `components/Footer.tsx:49-55`: absolutely positioned `<View fixed>` |
| "Page X of Y" | `Footer.tsx:69-77`: `<Text render={({ pageNumber, totalPages }) => \`${documentId} Page ${pageNumber} of ${totalPages}\`} />`. The `documentId` slot (`Template` prop `footerDocumentId`) is free text, so `"<cycle id> · v<version> · locked <date>"` fits there. |
| Bottom padding that keeps body clear of the footer | `Template.tsx:73` (`padding: "10px 16px 36px 16px"`) |

### Signature lines in a PDF

| What | Where |
|---|---|
| Only PDF signature block today | `packages/documents/src/pdf/blocks/purchaseOrder/ApprovalBlock.tsx:22-62`: heading, 40px box with `border-b` line (the signature line), optional `<Image src={signatureDataUrl}>`, caption with name + date; `wrap={false}` so it never splits across pages (:43) |
| Data shape | `packages/documents/src/pdf/blocks/purchaseOrder/types.ts:21-28` (`approvedBy`, `approvedDate` YYYY-MM-DD, `signature` data URL) |
| Loading the signature image as a data URL | `apps/erp/app/modules/purchasing/purchasing.service.ts:767-810` (`getPurchaseOrderApproval`, `withSignature`), `:812-831` (`getSignatureDataUrl`: downloads from `signatures` bucket, sniffs PNG/JPEG bytes so a bad file cannot crash react-pdf) |
| Template schema for the block | `packages/documents/src/template/schema.ts:140-149` |

Two signature blocks = render `ApprovalBlock`'s markup twice side by side (operator reviewed / responsible person confirmed). It is PO-typed, so copy the markup rather than import it.

## 2. Approvals and e-signatures: what is in code

| Piece | Where | State |
|---|---|---|
| Tables `approvalRequest`, `approvalRule`, enums | `packages/database/supabase/migrations/20260119191608_approvals-workflow.sql:8-50` | One request = one decision (`status`, `decisionBy`, `decisionAt`, `decisionNotes`) |
| Document types | `packages/ee/src/approvals/models.ts:20-28` | `purchaseOrder, qualityDocument, supplier, projectChangeRequest, changeOrder, purchaseOrderForceDelete, documentForceDelete`. A new type = DB enum value + this list + a branch in `approveRequest`. |
| Engine | `packages/ee/src/approvals/service.ts:98-300` (`approveRequest`, Kysely transaction, per-type `if (documentType === …)` branches :178-268), `canApproveRequest` :325-380 (rule groups + amount tier) | **Commercial licence (`packages/ee/`)** and plan-gated: `usePlanGate({ feature: "APPROVAL_RULES" })` in `apps/erp/app/routes/x+/settings+/approval-rules.tsx:104` |
| Page-side helpers | `packages/ee/src/approvals/document.server.ts:33` (`getDocumentApprovalState`), `:96` (`openApprovalRequests`), `:212` (`decideApprovalRequest`) | used by quality document, supplier, change notice routes (`apps/erp/app/routes/x+/items+/change-notice+/$id.tsx`, `x+/quality-document+/$id.tsx`) |
| Signature on the user | migration `20261028143517_approval-signatures.sql:10-31`: private `signatures` bucket, no UPDATE policy (file never overwritten), `user.signaturePath`, `approvalRequest.decisionSignaturePath`, `companySettings.requirePurchaseOrderApprovalSignature` | implemented |
| Snapshot of signature at decision | `packages/ee/src/approvals/service.ts:131-169` (copies `user.signaturePath` into `decisionSignaturePath` in the approve transaction; `isOwnSignaturePath` guard from `packages/utils/src/signature.ts:15`) | implemented |
| Draw/upload UI | `packages/account/src/ui/SignatureForm.tsx:52` (Account → Profile, shared by ERP/MES/starter) | implemented |
| Read decision for a PDF | `packages/ee/src/approvals/service.ts:871-922` (`getDocumentApproval` → `approvedBy`, `approvedAt`, `signaturePath`) | implemented |
| No-self-approval / JE, payment approvals (spec 2026-07-04) | grep `enforceNoSelfApproval` in `packages/ee/src`, `apps/erp/app`: no hits; enum has no journal/payment types | **NOT implemented** (spec status "in-progress") |
| Change notice approval + history CSV (spec 2026-10-08) | `changeOrder` in enum (models.ts:25), branch in `approveRequest` (service.ts:268) | implemented |
| Field-service sign-off (customer signs on screen) | `serviceVisit.signaturePath` + `signedByName` (`20261021002400_field-service.sql:114-115`), `serviceJob.signaturePath/signedByName` (`20261023071039_service-jobs.sql:80-81`) | a second, simpler pattern: the signature path + typed name live on the record itself |

**Fit for review → confirm:** the engine is one-step (one Pending request, one decider, rule-group based, ee-licensed, plan-gated). A two-step flow would need two requests in sequence or new engine code. The reusable parts are the **signature pieces**, which are AGPL: `user.signaturePath`, the `signatures` bucket, `SignatureForm`, `isOwnSignaturePath`, and the snapshot idea (copy the path at the moment of signing). Simplest is to store `reviewedBy/reviewedAt/reviewSignaturePath` and `confirmedBy/confirmedAt/confirmSignaturePath` on the record version row, like `serviceVisit`. Do not route it through `approvalRequest`.

## 3. Snapshot / lock / version precedents

| Table | Where | Snapshot form | Version numbering | Immutability |
|---|---|---|---|---|
| **`projectBaseline`** (closest) | `20261021002000_projects-baselines.sql:11-31` | `snapshot JSONB NOT NULL`, `formatVersion INTEGER` | `sequence`, `UNIQUE(projectId, sequence, companyId)`; counter `project.nextBaselineSequence` (:6) bumped by `UPDATE … RETURNING` to lock the parent row: `apps/erp/app/modules/projects/projects.service.ts:9890-9925` (`insertProjectBaseline`) | RLS only: `projectBaseline: company({ read: "employee", update: false, delete: false })` (`packages/database/src/authz/manifest.ts:1235`). Kysely (system) writes are not blocked. Also `ON DELETE CASCADE` from project. |
| `workflowVersion` | `20260810100100_workflows-foundation.sql:55-74` | `nodes`/`edges` JSONB | `versionNumber`, unique per workflow | **Before-row interceptor** `check_workflow_version_lock` (`packages/database/src/event-system/handlers/check_workflow_version_lock.sql:1-43`) raises on UPDATE of the published version; attached in `packages/database/src/event-system/attachments.ts:557`; app-side mirror `checkWorkflowVersionLock` (`apps/erp/app/modules/workflows/workflows.service.ts:567`). Note: it skips non-API roles (:10), so system writes pass. |
| `timesheetEntryRevision` | `20261021010600_government-contracting-tables.sql:23-36` | `before`/`after` JSONB + required `reason` | by `revisedAt` | `create:false, update:false, delete:false`, server writes via Kysely (`manifest.ts:1851-1859`) |
| `timesheetCertification` | same file `:45-55` | `textHash` of certified text | "re-certified week keeps every row, latest is current" (:43-44) | same (`manifest.ts:1813-1821`) |
| `purchaseOrderVersion` / `purchaseOrderLineVersion` | `20261105210039_purchase-order-versions.sql:1-130` | **relational columns, not JSONB**. Header comment (:1-14) explains why an earlier JSONB copy was dropped: FKs inside JSON can't be enforced, so a restore failed. | one per approval request | `serviceOnly()` (`manifest.ts:1372,1374`) |

Takeaway for the record: a frozen evidence record that is never restored fits the `projectBaseline` shape (JSONB `snapshot` + `formatVersion` + per-job `version` counter). The PO lesson does not apply because nothing is restored from it. For real immutability, combine RLS `update:false, delete:false` with a `before` interceptor file in `packages/database/src/event-system/handlers/` that refuses UPDATE once locked. Unlike the workflow one, it should not skip system roles. A new interceptor is a handler file plus an `attachments.ts` entry, never a function in a migration (`.claude/rules/authz-manifest.md:192-198`).

## 4. CSV / JSON download from a record page

| What | Where |
|---|---|
| Best CSV precedent (record-scoped, Kysely, company-pinned) | `apps/erp/app/routes/api+/inventory-count.$id[.]csv.tsx:21-116`: `authorize(request, {"inventory.inventoryCount": "View"})`, `encodeCsv(rows, { fields })`, `Content-Type: CSV_CONTENT_TYPE`, `attachment; filename=<id>.csv` (:107-115) |
| Encoder | `packages/files/src/csv/csv.ts:7` (`CSV_CONTENT_TYPE = "text/csv;charset=utf-8"`), `:59` (`encodeCsv`, strips formula prefixes `:16`) |
| Job-adjacent CSV | `apps/erp/app/routes/api+/production.methods.$id.bom[.]csv.tsx:57-247`, linked from `JobBoMExplorer.tsx:134` via `path.to.api.jobBillOfMaterialsCsv` (`path.ts:252`) |
| Structured export that reads a snapshot table | `apps/erp/app/routes/api+/projects.$projectId.mspdi[.]xml.ts:24-141` (reads `projectBaseline.snapshot`, returns `application/xml` + `attachment` :140-141) |
| Client-side download helpers | `packages/files/src/download.ts:10` (`downloadBlob`), `:26` (`downloadUrl`), `:35` (`downloadText(text, filename, contentType)`) |
| JSON download | **No server route returns a JSON attachment today** (grep `Content-Disposition.*\.json`: no hits). Copy the CSV route and swap in `application/json` + `JSON.stringify(snapshot, null, 2)`. |

## 5. Job page tabs and navigation

| What | Where |
|---|---|
| Job record layout (header + outlet) | `apps/erp/app/routes/x+/job+/$jobId.tsx:104-109` loader (`authorize(request, {"production.jobs": "View"}, {bypassRls:true})`), renders `<JobHeader />` and `<RecordOutlet />` (around :193 and :221) |
| Sub-page example | `apps/erp/app/routes/x+/job+/$jobId.steps.tsx:26-29` (`authorize(request, {"production.jobs": "View"})`) |
| "Tabs" are a dropdown radio group in the header, not a tab bar | `apps/erp/app/modules/production/ui/Jobs/JobHeader.tsx:440-497` |
| Add a view, 4 edits in `JobHeader.tsx` | label `getExplorerLabel` `:129-147`; active value from path `getOptionFromPath` `:203-216`; list of items `:478-496` (`["events","quantities","step-records"]` group at :491); icon `getExplorerMenuIcon` `:684-700`; path `getExplorePath` `:702-719` |
| Print link precedent in the same menu | `JobHeader.tsx:455-464` (Job Traveler `<a target="_blank" href={path.to.file.jobTravelerByJobId(jobId)}>`) |
| Conditional item precedent | `JobHeader.tsx:480-482` (`dag` only when status is not Draft/Planned); `useCompanySettings()` is already imported in the file (`:95`) and used by `JobStartModal` in the same file (~`:731`) |
| Path helpers for job routes | `apps/erp/app/utils/path.ts:1676-1724` (`jobDetails`, `jobMaterials`, `jobProductionEvents` = `/x/job/:id/events`, etc.); file routes `:1284-1286`; api routes `:248-259` |

## 6. Permissions

| What | Where |
|---|---|
| Page key for job pages | `production.jobs` (`packages/database/src/access/pages/production.ts:10-38`), `paths` includes `/x/job/` (:37). Its `tables` list (:14-35) is where a new table goes. |
| Rule: each table that checks a permission must be on exactly one page | `packages/database/src/access/registry.test.ts:201-215` |
| Job tables in the manifest | `packages/database/src/authz/manifest.ts:864-898` (`job: company({ read: "employee" })` …). `company()` defaults to the owning page's view/create/update/delete (`packages/database/src/authz/rules.ts:509-552`). |
| Append-only/system-only precedents | `jobMaterialScrap: company({ create:false, update:false, delete:false })` (`manifest.ts:875`); `projectBaseline` (:1235); `serviceOnly()` (`rules.ts:588`) |
| Shipping a new table's RLS | `.claude/rules/authz-manifest.md:150-158`: migration creates the table with no policies, add rule to manifest, `pnpm db:migrate` (runs `authz sync`), then `pnpm --filter @carbon/database authz migration <name>`. `migration.test.ts` fails until that is done. |

## 7. Company setting toggle to switch the feature on

| What | Where |
|---|---|
| Boolean column precedent | `ALTER TABLE "companySettings" ADD COLUMN "timeCardEnabled" BOOLEAN NOT NULL DEFAULT false` (`20260319200000_employee-time-clock.sql:4`); `travelerLabels` (`20261112180112_serial-traveler-schema.sql:10`) |
| Production settings page | `apps/erp/app/routes/x+/settings+/production.tsx`: loader `"settings.production": "View"` (:58-84); `settingsToggle(intent, field)` entries in a discriminated union (:88-123); action → `api.settings.updateProductionSettings` (:126-131); Switch cards (:351, :547…) |
| Toggle helper | `apps/erp/app/modules/settings/settings.models.ts:285-295` (`settingsToggle`) |
| Service fn whose input gets the new field | `apps/erp/app/modules/settings/settings.server.ts:448-470` (`updateProductionSettings`, permission `settings.production: Edit`) |
| Reading it in client UI | `apps/erp/app/hooks/useCompanySettings.tsx:23-43` (typed `Pick` of columns: **add the new column to the Pick**), `:55-61` |
| Feature-gated nav precedents | `apps/erp/app/modules/people/ui/usePeopleSubmodules.tsx:43` (`setting: "timeCardEnabled"` hides a nav route); `apps/erp/app/modules/projects/ui/useGovernmentContracting.ts:17-20` (display-only switch, "the server gates stay" :14-15) |
| Industry on company (not a feature flag) | `company.industryId`, `selectedModules TEXT[]` (`20260617100002_onboarding-and-backups.sql:46-51`), only used by onboarding. Not a fit; use a `companySettings` boolean. |
