# MES parity inventory: what a technician sees while working a job operation

Code read: crbnos/carbon `origin/main` ca5431bf5c, 2026-12-17. Purpose: checklist for printed travelers and printed work instructions, so the PDF leaves out nothing the MES shows for the job and operation.

## Gaps against today's traveler

- Steps and the operation work instruction print only when the traveler template's operations block has `showWorkInstructions` on; it is off by default (packages/documents/src/template/defaults.ts:215). The default traveler prints no steps and no instructions.
- When they do print, the PDF rich text converter drops images, tables, code blocks, quotes, rules, @part mentions and embedded videos, prints colour and highlight as plain text, and prints nothing for a string-stored instruction (packages/documents/src/pdf/components/Note.tsx:208-209, 242). The MES renders all of them (packages/react/src/RichText.tsx:114-216).
- Step definition data never prints: type, unit, min/max, list values, required flag, photo slots with reference images, inspection result positions, metrics, limits and required files, image slides with captions and annotation pins, 3D model slides.
- Process parameters and tools never print, although the traveler query loads them (apps/erp/app/modules/production/production.service.ts:2780-2781). The MES shows parameters on Process and Assembly pages and tools on the Assembly page.
- Materials print only with `companySettings.includeMaterialsOnTraveler` (default false). When on, the PDF prints per-unit quantity with unit; the MES shows the job total without unit, bins with stock, tracking, method badges, kit nesting, the link to this operation, and (Assembly) the parts linked to each step.
- Files never print: opportunity-line, job and item files and the 3D model, all listed on the Process page.
- Inspection operations: the MES shows the inspection plan (characteristics, limits, sampling Ac/Re, gauges, drawing with balloons, plan parameters and plan instructions) and none of the operation's steps. The traveler prints nothing from the plan. The inspection lot only exists after the first MES open.
- Identity mismatches: a sub-assembly page prints the top-level part id (packages/documents/src/pdf/blocks/jobTraveler/vars.ts:47-49); method status ("V3 Draft") and the operation's own due date, projected completion, work center and serial list do not print.
- Quality content: open NCR action notes (Process) and containment notes (Assembly) do not print; NCR action steps are created only when someone opens the MES page; unit holds do not print.
- Rework copies print as ordinary operations with no rework mark.
- Reverse gaps, where the traveler shows more than a view: job notes appear on no MES operation view; the Assembly view does not show the operation work instruction, customer, sales order or dates; the Inspection view shows no steps or work instruction.
- Outside Processing operations never open in the MES (apps/mes/app/routes/x+/operation.$operationId.tsx:422-427), so they have no MES parity target. The traveler prints them.

## How to read this

- One table row per piece of information. Columns: what the technician sees | source table.column or computed value | operation types | file:line where it renders | printed on today's traveler.
- "Printed" compares against the default traveler template. "Partly" names what is missing.
- "Run-time only": a value that exists only after work happens. On a blank traveler it is a field to fill in, not a value to print. Section 3 lists them.
- Operation type decides the view: Process → `/x/operation/:id`; Assembly → `/x/assembly/:id`; Inspection → `/x/inspection/:id`; Outside Processing → refused (apps/mes/app/utils/operationView.ts:24-42).
- All paths are repo-relative. Short names used in the tables:
  - JobOperation.tsx: apps/mes/app/components/JobOperation/JobOperation.tsx
  - Step.tsx, Parameter.tsx, WorkInstruction.tsx, PhotoSequence.tsx, CorrectionPrompt.tsx, Controls.tsx, PauseReasonModal.tsx, StartGateBanners.tsx, Materials.tsx, BatchOverview.tsx, BatchRecordModal.tsx, BatchCompleteModal.tsx, Chat.tsx, TimerControl.tsx, InspectionResults.tsx: apps/mes/app/components/JobOperation/components/
  - JobPausedWarning.tsx, AbilityWarning.tsx, StepOrderWarning.tsx, MaintenanceBlockWarning.tsx, NextJobWarning.tsx, MachineBusyWarning.tsx, UnitHoldBanner.tsx, ReworkBadge.tsx, MesAppBar.tsx, AssemblyView.tsx ("AV"): apps/mes/app/components/
  - ItemCard.tsx: apps/mes/app/components/Kanban/components/ItemCard.tsx
  - JobOperationsList.tsx, JobDag.tsx: apps/mes/app/components/JobDag/
  - InspectionView.tsx, InspectionLotLayout.tsx, InspectionMeasurementMatrix.tsx, InspectionGaugePicker.tsx, InspectionDrawingPane.tsx, DispositionModal.tsx, ScanInspectionSample.tsx, useInspectionLotState.ts: apps/mes/app/components/Inspection/
  - InspectionPlanPanes.tsx: packages/react/src/InspectionPlanPanes.tsx
  - operations.service.ts ("ops.svc"): apps/mes/app/services/operations.service.ts
  - durations.ts, methodVersion.ts, operationView.ts: apps/mes/app/utils/
  - start-gates.ts: packages/lib/src/production/start-gates.ts
  - route (Assembly section): apps/mes/app/routes/x+/assembly.$operationId.tsx
  - OperationsBlock.tsx, JobDetailsBlock.tsx, HeaderBlock.tsx, vars.ts: packages/documents/src/pdf/blocks/jobTraveler/
  - Note.tsx: packages/documents/src/pdf/components/Note.tsx
  - production.pdf.tsx: apps/erp/app/modules/production/production.pdf.tsx

## Today's traveler (baseline)

Renderer: `renderJobTravelerPdf` (production.pdf.tsx:78). The MES links it from the job menu (JobOperation.tsx:1032-1043) via the ERP route apps/erp/app/routes/file+/traveler+/$id[.]pdf.tsx.

- One A4 page per job make method: root item and each sub-assembly (production.pdf.tsx:333).
- Header: logo or company name, "Job Traveler", job.jobId, "SO# {salesOrderReadableId}", date = job.startDate (HeaderBlock.tsx:15-23).
- Job details (JobDetailsBlock.tsx:86-138): Job ID; Part ID = job.itemReadableIdWithRevision ?? item id (vars.ts:47-49); Method Revision "V{version}", blank at 0 (vars.ts:44-45); "{tracking type} Number: {readableId}" for one tracked entity on the root page only (production.pdf.tsx:217-225, 277); item name when it differs; Quantity = first operation targetQuantity ?? job.quantity, with job.unitOfMeasureCode (vars.ts:37-41); Scrap Qty when > 0; Target (sales order, Make to Order, Inventory); Customer; Start; Due; Deadline Type; thumbnail = item.thumbnailPath ?? modelUpload.thumbnailPath (production.pdf.tsx:255-258).
- Operations block, omitted when companySettings.includeOperationsOnTraveler = false (default true; migration 20260921152218_job-traveler-operations-setting.sql:1). Per operation by `order`: sequence ("With Previous" shares), description, expected Setup / Labor / Machine rates with unit, start-timer QR codes for times > 0 (not for Outside Processing), Complete QR. Batched operations print batch readableId, batch notes and an "Open in MES" QR instead (OperationsBlock.tsx:105-290).
- With showWorkInstructions only: steps by sortOrder, each an empty checkbox, step.name and step.description; then operation.workInstruction (OperationsBlock.tsx:292-358).
- Job notes, first page only (production.pdf.tsx:345). Materials per make method only with includeMaterialsOnTraveler (default false; migration 20260728151742_job-traveler-materials-setting.sql:1): part id, description, quantity, unit (production.pdf.tsx:198-216, 261-270). Job custom fields only when the company template adds a customField block (packages/documents/src/pdf/blocks/registry.tsx:28-33).
- Loaded and not printed: jobOperationTool, jobOperationParameter, jobOperationStepSlide, jobOperationStepRecord, step type / unit / limits / list values / required / file types / photo slots / inspection spec (production.service.ts:2780-2781).

## 1. Inventory by area

### 1.1 Process operation page (`/x/operation/:operationId`)

Loader: `apps/mes/app/routes/x+/operation.$operationId.tsx`. Component: `apps/mes/app/components/JobOperation/JobOperation.tsx`. Assembly and Inspection operations redirect away (operation.$operationId.tsx:197-202, 413-418). Outside Processing operations are refused with a flash message and never render (operation.$operationId.tsx:422-427; apps/mes/app/utils/operationView.ts:24-29). Operation row comes from RPC `get_job_operation_by_id` (latest: packages/database/supabase/migrations/20260818031629_dual-dates.sql:141-226); its item is the job make method's item, so a sub-assembly operation shows the sub-assembly part.

Tabs: Details (default), Model, Instructions, Notes (JobOperation.tsx:1425-1451; default `details` in hooks/useOperation.tsx:73).

#### Header and context row

| What the technician sees | Source | Op types | Renders | Printed on today's traveler? |
|---|---|---|---|---|
| Job number as the page title (batch number in batch scope) | `job.jobId` via RPC `jobReadableId`; batch `jobOperationBatch.readableId` | Process | JobOperation.tsx:1386-1395, 1220-1222 | yes: header document number and Job ID row. Batch number: yes on the batched op row |
| Customer name (or "N customers" for a batch) | `jobs` view `customer(name)` (operations.service.ts:1033-1038); batch: distinct member customers | Process | JobOperation.tsx:1232-1258 | yes for one job (Customer row); batch member customers: no |
| Operation description | `jobOperation.description` | Process | JobOperation.tsx:1259-1267, 1581-1583 | yes (operation row) |
| Operation status with icon; "Paused" when the job is paused; batch "Released" / "Completing" | `jobOperation.status`, `job.status`, `jobOperationBatch.status` | Process | JobOperation.tsx:1268-1294 | no (run-time only) |
| Method version "V10 Draft" | `jobMakeMethod.version` + `makeMethod.status` (operations.service.ts:1123-1150; utils/methodVersion.ts:8-10) | Process | JobOperation.tsx:1295-1306 | partly: prints "V{version}" only when version is not 0, never the status (JobDetailsBlock.tsx:94-96; vars.ts:44-45) |
| Planned total duration for the operation | computed: setup + labor + machine time converted by unit and multiplied by `operationQuantity` (utils/durations.ts); batch: `batchPlanBreakdown` over members (JobOperation.tsx:537-585) | Process | JobOperation.tsx:1310-1319 | partly: traveler prints each rate with its unit ("Labor: 2 Minutes/Piece"), not the computed total |
| Due: deadline icon, "Due in 3 days" relative text, red when overdue; ASAP / No Deadline | `job.dueDate`, `job.deadlineType` (RPC `jobDueDate`, `jobDeadlineType`) | Process | JobOperation.tsx:1343-1365 | partly: absolute Due Date and Deadline Type print; relative/overdue state is run-time |
| Batch: "First due …" across members | min member `job.dueDate` excluding ASAP / No Deadline (JobOperation.tsx:374-407) | Process (batch) | JobOperation.tsx:1320-1341 | no |
| Batch scope switch: batch number, "N jobs", Completing badge, dropdown of member jobs "J-001 — PART-A" | `jobOperationBatch.readableId`, member `job.jobId`, member `jobMakeMethod.item.readableIdWithRevision` | Process (batch) | JobOperation.tsx:1125-1217 | partly: batch number prints; member list does not |
| ⋮ menu: Job Traveler PDF (this make method), Job Details (ERP), Pick List {id} per picking list, Batch Details (ERP), Print batch list, Item Master (ERP) | `path.to.file.jobTraveler(jobMakeMethodId)`, `pickingList.pickingListId` (getPickingListsForJob), ERP links | Process | JobOperation.tsx:1012-1108 | n/a (links). Picking list numbers: no |
| Work Center name (dock, large screens, dock expanded) | `workCentersWithBlockingStatus.name` (operations.service.ts:2477-2490) | Process | JobOperation.tsx:2904-2916 | no |
| Item id in the dock ("N items" for a batch) | RPC `itemReadableId` = `item.readableIdWithRevision` of the make method's item | Process | JobOperation.tsx:2917-2928 | partly: Part ID prints, but `job.itemReadableIdWithRevision` wins over the page's item (vars.ts:47-49), so a sub-assembly page prints the top-level part id |

#### Details tab: banners

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| "A previous completion did not finish" card | `jobOperationBatch.status = 'Completing'` | Process (batch) | JobOperation.tsx:1476-1495 | no (run-time) |
| "This job is paused" | `job.status = 'Paused'` and no batch (packages/lib/src/production/start-gates.ts:179) | Process | StartGateBanners.tsx:33; JobPausedWarning.tsx:18-20 | no (run-time) |
| Ability warning: missing / expired process ability, training name, "You can still start" under Warn | process ability requirement vs employee abilities (`getAbilityShortfall`), policy `processAbilityPolicy` | Process | StartGateBanners.tsx:34; AbilityWarning.tsx:25-52 | no |
| "Earlier steps are not finished: …" list of unfinished earlier operations | `companySettings.stepOrderPolicy` + predecessor operations (start-gates.ts:134-142) | Process | StartGateBanners.tsx:35-36; StepOrderWarning.tsx:18-22 | no (run-time) |
| "Down for maintenance · {dispatch id}" | `workCentersWithBlockingStatus.isBlocked`, `blockingDispatchReadableId` | Process | StartGateBanners.tsx:37-38; MaintenanceBlockWarning.tsx:25-26 | no (run-time) |
| "This isn't the next job: {job} is next on {work center}" | `companySettings.requireNextJob` + work center queue (start-gates.ts:143-154) | Process | StartGateBanners.tsx:39; NextJobWarning.tsx:21-23 | no (run-time) |
| "Machine busy with {job}, started by {name}" | work center `oneJobAtATime` + running machine event of another op (start-gates.ts:156-165) | Process | StartGateBanners.tsx:40-42; MachineBusyWarning.tsx:21-29 | no (run-time) |
| Unit on hold: serial number, "Quality rejected this unit", list of open issues (name, description) | `readScreenUnitHolds` (packages/lib/src/production/unit-hold-read.ts, re-exported by apps/mes/app/services/unit-hold.server.ts:7) | Process (serial) | JobOperation.tsx:1501-1508; UnitHoldBanner.tsx:29-56 | no (run-time) |
| "{job} runs in batch {batch}", shared timer note, Batch notes | `jobOperationBatch.readableId`, `.notes` | Process (batch, job scope) | JobOperation.tsx:1509-1550 | yes: batch number and batch notes print on the op row (OperationsBlock.tsx:207-209, 273-290) |

#### Details tab: operation summary

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| Item thumbnail (large) | `item.thumbnailPath`, else `modelUpload.thumbnailPath` (operations.service.ts:2447-2475) | Process | JobOperation.tsx:1576-1578 | yes: same precedence, one per make-method page (production.pdf.tsx:255-258) |
| Rework badge "Correction: {name}" or "Rework" | `jobOperation.reworkId` → `rework.jobCorrectionId` → `jobCorrection.name` (operations.service.ts:2170-2192) | Process | JobOperation.tsx:1584-1586; ReworkBadge.tsx:27-29 | no: copies print as ordinary operations with no mark (see quantity, scrap, rework section) |
| Item id under the description | RPC `itemReadableId` | Process | JobOperation.tsx:1588-1590 | partly (see dock row: top-level id wins) |
| Time per piece (elapsed ÷ completed) and the item's unit of measure name | computed from `productionEvent` durations ÷ `quantityComplete`; `unitOfMeasure.name` | Process | JobOperation.tsx:1595-1632 | no (run-time); unit name: partly (traveler prints the job's unit code in Quantity) |
| Completed "X of Y" | `jobOperation.quantityComplete`, `targetQuantity` | Process | JobOperation.tsx:1638-1654, 1759-1769 | partly: target prints only as the job Quantity (first operation's targetQuantity ?? job.quantity, vars.ts:37-39); per-operation target and completed: no |
| Scrapped | `jobOperation.quantityScrapped` | Process | JobOperation.tsx:1655-1667, 1770-1777 | no (run-time; traveler prints job.scrapQuantity only when > 0) |
| Due Date card: relative due, absolute date | `job.dueDate`, `job.deadlineType` | Process | JobOperation.tsx:1668-1707, 1778-1818 | yes (Due Date, Deadline Type) |
| "Operation needed by {date}" when it differs from the job due date | `jobOperation.dueDate` | Process | JobOperation.tsx:1708-1716, 1819-1827 | no |
| Projected completion date, red badge with "N days behind" tooltip | `jobOperation.projectedCompletionAt` (scheduler) | Process | JobOperation.tsx:1717-1751, 1828-1846 | no (planner output, changes over time) |
| Open non-conformance action notes: action type, NCR number badge, notes (full rich text via generateHTML, images included) | RPC `get_action_tasks_by_item_and_process` (migrations/20251205002343_add-ncr-number-to-containment-aciton.sql): open NCRs on this item with an action task linked to this process | Process | JobOperation.tsx:1854-1890 | no |
| Auto-added Inspection steps named "{action type} - {NCR number}", one per such action | inserted into `jobOperationStep` on page open (`nonConformanceActionId`) | Process | JobOperation.tsx:693-762 | partly: once inserted they are ordinary steps, so they print (name only) when work instructions are on and the traveler is printed after the page was opened |

#### Details tab: steps (list) and record windows

Steps come from `getJobOperationProcedure` (operations.service.ts:912-934): `jobOperationStep(*, jobOperationStepRecord(*, jobOperationStepRecordFile(...)), jobOperationStepSlide(*), jobOperationStepResult(unitIndex, position, attempt, verdict))`.

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| "Steps" heading, step progress bar "N of M complete" for the current record set | count of steps with a `jobOperationStepRecord` at index | Process | JobOperation.tsx:1907-1910, 2044-2071 | no (run-time) |
| Record-set navigation "Record N" with prev/next, "New Record" (non-serial: one set per piece, max = operationQuantity + quantityScrapped) | `jobOperationStepRecord.index` | Process | JobOperation.tsx:1913-2020 | no: traveler prints each step once with one checkbox, not per piece |
| Serial: "k of n" unit position or "No unit selected" | tracked entities for the op | Process (serial) | JobOperation.tsx:2021-2041 | no |
| Step order (sorted by sortOrder; number used in button labels) | `jobOperationStep.sortOrder` | Process | JobOperation.tsx:2079-2088 | yes (sorted by sortOrder, OperationsBlock.tsx:300-302), only with showWorkInstructions |
| Step type icon | `jobOperationStep.type` | Process | Step.tsx:245-247 | no |
| Step name | `jobOperationStep.name` | Process | Step.tsx:250-252 | yes, only with showWorkInstructions (default off) |
| Measurement limits "Must be between {min} and {max} {unit}" / "at least" / "at most" | `minValue`, `maxValue`, `unitOfMeasureCode` | Process | Step.tsx:136-152, 254-256 | no |
| Step description (rich text, expanded by default when non-empty; toggle) | `jobOperationStep.description` (JSON) via `RichText` | Process | Step.tsx:396-408, 508-513 | partly: prints only with showWorkInstructions; images, tables, code blocks, blockquotes, rules, @part mentions and embedded videos are dropped (Note.tsx:208-209) |
| Reference images (image slides) with captions, in sort order; tap to zoom | `jobOperationStepSlide.imagePath`, `.caption`, `.sortOrder` | Process | Step.tsx:444-507 | no (slides never print) |
| Zoomed image with numbered annotation pins; pin label and colour in tooltip | `jobOperationStepSlide.annotations` (x, y, label, color, toolId) | Process | Step.tsx:515-521; packages/react/src/ImageZoomViewer.tsx:232-252 | no |
| 3D model slides | `jobOperationStepSlide.modelUploadId` | not on Process page (only image slides render; Step.tsx:428-431, 444-446) | — | no |
| Parts @-mentioned in the description: table of thumbnail, name, part number | mention ids in description → items store (`item.name`, `readableIdWithRevision`, `thumbnailPath`) | Process | Step.tsx:460-462, 514, 526-576 | no (mention nodes print nothing, Note.tsx:208-209) |
| Part mention chip "@Part" → card: picture, type pill, Serial/Batch pill, name, part number, Required / Issued / Bin for this job, "Not a material on this job", Issue / Scrap / Request buttons | items store; `jobMaterial` estimatedQuantity / quantity, quantityIssued, storageUnitName, tracking flags | Process | WorkInstruction.tsx:90-150, 194-332, 338-386; JobOperation.tsx:874-891 | no |
| Recorded value preview per type (Task "Completed", Checkbox Yes/No, Value text, Measurement number + unit in red when out of limits, Timestamp, List value, Person name, File paperclip, Inspection photo count + pass checkbox) | `jobOperationStepRecord.value / numericValue / booleanValue / userValue`, `jobOperationStepRecordFile` count | Process | Step.tsx:578-665 (non-compact list only, Step.tsx:258-264) | no (run-time) |
| Inspection-result steps: result chips per unit position | `inspectionSpec` → `recordsResults`; `jobOperationStepResult` | Process | Step.tsx:219, 258-260 (InspectionResultChips: see 1.4) | no |
| Action buttons: Complete (Task), Record, Update, Delete (own records only), Results | — | Process | Step.tsx:267-395 | n/a |
| Record window title "{step} · Set N" (or step name when a unit is named) | `jobOperationStep.name`, record index | Process | Step.tsx:938-948 | partly (name only) |
| Record window: step description again | `description` | Process | Step.tsx:987-991 | partly (as above) |
| Record window inputs by type: Value text box; Measurement number with unit label and limits helper; Timestamp picker prefilled with now; Checkbox switch; Person dropdown of employees; List dropdown of the step's values; File dropzone; Inspection photo slots + Pass/Fail | `type`, `unitOfMeasureCode`, `minValue`, `maxValue`, `listValues`, employees (`usePeople`), `photoCaptures` | Process | Step.tsx:993-1117 | no: list values, unit, limits and photo slots never print |
| Inspection step photo slots: label, Required / Optional, reference image per slot (zoomable), "Earlier photos" | `jobOperationStep.photoCaptures.items[]` (id, label, required, referenceImagePath; packages/utils/src/photo-captures.ts:29-46) | Process | Step.tsx:1064-1084; PhotoSequence.tsx:232-294, 517-535, 560-692 | no |
| "Choose Pass or Fail", "Take a photo for: …" blocking reasons | computed | Process | Step.tsx:829-838, 1088-1116 | no |
| Correction prompt after a result maps to a correction (name, limit, Scrap / Quality issue offers) | `getCorrectionSuggestion` (operations.service.ts:2239) | Process | Step.tsx:719-725; CorrectionPrompt.tsx | no (run-time) |
| Step fields never shown on the Process page: `required`, `fileTypes`, `key` | `jobOperationStep` columns | — | not referenced in Step.tsx (grep) | `required` shows only in the batch view (BatchOverview.tsx:238) |

#### Details tab: process parameters

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| "Process Parameters" list, sorted by key: key and value | `jobOperationParameter.key`, `.value` (operations.service.ts:925-928) | Process | JobOperation.tsx:2111-2141; Parameter.tsx:18-49 | no: loaded by the traveler query but never rendered |

#### Details tab: materials, files, serial numbers (mount points; internals in 1.2)

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| "Materials" table with Issue Material button | `getJobMaterialsByOperationId` | Process | JobOperation.tsx:2149-2201 | partly: opt-in BOM list per make method only (see 1.2) |
| "Files" table: name (PDF/image preview on tap), size, Download; "Files related to the job and the opportunity line" | storage lists: `opportunity-line/{salesOrderLineId or quoteLineId}`, `job/{jobId}`, `parts/{itemId}` of the operation's item (operations.service.ts:1043-1104) | Process | JobOperation.tsx:2203-2398 | no |
| 3D model file row: model name, size, Download | `modelUpload.name`, `.size` of the operation's item, else the job's model | Process | JobOperation.tsx:662-670, 2245-2292 | no |
| "Serial Numbers" table: serial, entity id, check on the unit in hand, copy, Scrapped badge, "Not in this operation", Print label, Select; header Print labels and Scan | `trackedEntity.readableId`, `.id`, `.status`, `inOperationScope` | Process (serial parent) | JobOperation.tsx:2400-2561 | partly: traveler prints one tracking number (production.pdf.tsx:217-225), no per-unit list |

#### Model tab

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| Interactive 3D model viewer (optimized GLB when available; optimize progress, retry) or "No 3D model attached"; tab disabled without a model | `modelUpload.modelPath` of the operation's item, else `jobs.modelPath` | Process | JobOperation.tsx:1432-1437, 2566-2602 | no (traveler prints only the 2D thumbnail) |

#### Instructions tab

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| Work instruction rich text (images up to 65vh, tables, code blocks, quotes, rules, links, colour/highlight, task lists, Loom/YouTube embeds, @part mentions with part cards) | `jobOperation.workInstruction` via `RichText` (packages/react/src/RichText.tsx:114-216) | Process | JobOperation.tsx:2873-2880; WorkInstruction.tsx:69-88 | partly: prints only with showWorkInstructions; Note.tsx renders headings, paragraphs, lists, task lists, bold/italic/underline/strike/links; drops image, updatedImage, table, blockquote, codeBlock, horizontalRule, mention, htmlContent (default case Note.tsx:208-209); colour, highlight and code marks print as plain text; a string-stored instruction prints nothing (Note.tsx:242) |
| Left pane (large screens only): Steps / Parameters sub-tabs, compact step list with record-set navigation and progress | same as Details | Process | JobOperation.tsx:2621-2867 | as Details rows |

#### Notes tab

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| Notes tab with message count; disabled in batch scope | `useOperationNotes(operationId)` (Chat.tsx:40) | Process | JobOperation.tsx:1441-1450, 2889-2894 | no (thread internals: 1.2) |

#### Dock, status bar and actions

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| Time-type toggle Setup / Labor / Machine; only types with planned time > 0 | planned durations (utils/durations.ts) | Process | Controls.tsx:171-275; JobOperation.tsx:2931-2937 | partly: traveler prints a Setup/Labor/Machine QR only when that time > 0 (OperationsBlock.tsx:114-140) |
| Running timer type and elapsed, "Start labor" caption | `productionEvent` (operation, or batch) | Process | JobOperation.tsx:2957-2997 | no (run-time) |
| Status bar meters: Setup / Labor / Machine elapsed / planned (red when over), Quantity complete / target with completed, reworked, scrapped segments | `productionEvent` durations; planned durations; `quantityComplete`, `quantityReworked`, `quantityScrapped`, `targetQuantity` (batch: summed over members) | Process | JobOperation.tsx:600-616, 930-1009, 1091-1093 | planned: partly (rates only); elapsed and quantities: no (run-time) |
| Buttons: Select a unit, Log completed / Complete batch, More actions (Scrap, Rework, Mark as Done, Maintenance, Scrap parts, Quality Issue, Need material) | — | Process | JobOperation.tsx:2999-3087, 3095-3232 | QR "Complete" prints; other actions: n/a |
| Pause reason list when pausing | `pauseReason.name` (operations.service.ts:2068-2075) when `companySettings.requirePauseReason` | Process | PauseReasonModal.tsx:47-62 | no |

#### Job view (reached from the Jobs list or back navigation)

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| All operations of the job in order: sequence number, item id, description, Rework tag, live batch number, status, complete/target bar with rework and scrap, "N scrapped"; flow-chart view with dependency arrows | `getJobOperations`, `getJobOperationDependencies` (routes/x+/job.$jobId.tsx:71-80) | all in-house | components/JobDag/JobOperationsList.tsx:57-131; JobDag.tsx:118-153 | partly: sequence and description print; statuses, quantities and dependencies do not |

#### Operation card on the boards (before opening the operation)

Source RPC `get_active_job_operations_by_location` (latest: migrations/20261211153803_shop-floor-next-job-and-batch-number.sql). Each field can be hidden by the operator's board display settings (routes/x+/operations.tsx:515-524, 718-726).

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| Item id / item description, or batch number and "N jobs batched" | RPC `itemReadableId`, `itemDescription`, batch fields | Process, Assembly, Inspection | components/Kanban/components/ItemCard.tsx:156-168 | partly (item yes, batch member count no) |
| Scheduling conflict reason, "Next up" | `conflictReason`, `isNextUp` | all in-house | ItemCard.tsx:175-195 | no |
| Target quantity (× batch size) | `targetQuantity` | all in-house | ItemCard.tsx:196-198 | partly (job quantity only) |
| Duration progress and planned duration | `duration`, live progress | all in-house | ItemCard.tsx:210-225, 316-317 | partly (rates only) |
| Due date (job or operation scope) and deadline type | `dueDate`, `dueDateScope`, `deadlineType` | all in-house | ItemCard.tsx:319-358 | partly (job due date only) |
| Sales order number | `salesOrder.salesOrderId` | all in-house | ItemCard.tsx:362-369 | yes ("SO#" in the header) |
| Project id and name | `getJobProjects` (operations.service.ts:812) | all in-house | ItemCard.tsx:371-382 | no |
| Customer | `customerId` → customers list | all in-house | ItemCard.tsx:398-412 | yes |
| Assignee and tags | `jobOperation.assignee`, `jobOperation.tags` | all in-house | ItemCard.tsx:422-430 | no |
| "N Active" operators | live production events | all in-house | ItemCard.tsx:386-396 | no (run-time) |

### 1.2 Process page detail: materials, batch mode, units, quantity, scrap, rework, quality, notes, files

Code: crbnos/carbon origin/main ca5431bf5c. Page: `apps/mes/app/routes/x+/operation.$operationId.tsx` (loader) rendering `apps/mes/app/components/JobOperation/JobOperation.tsx`. "Process" below means this page; "Assembly" = `AssemblyView.tsx`; "Inspection" = `Inspection/InspectionView.tsx`. "Printed" compares with the traveler baseline above.

Mount points in JobOperation.tsx:
- Materials section (job scope): JobOperation.tsx:2150-2200; Issue dialog `renderIssueModal`: 895-927.
- Files section: 2203-2394. Serial Numbers section: 2400-2560. Unit hold banner: 1501-1508.
- Batch: context-row chip and job chooser 1129-1218; batch facts 374-395; batch alert in job scope 1509-1548; Completing banner 1471-1494; BatchOverview details 1551-1570, instructions 2603-2616.
- Notes tab trigger 1443-1450, OperationChat 2889-2894.
- More actions sheet 3093-3230 (Complete Batch 3109-3124; Scrap 3129-3143; Rework 3144-3157; Mark as Done 3158-3171; Scrap parts 3189-3202; Quality Issue 3203-3215; Need material 3216-3228). Modals 3233-3394.

#### Materials table (Details tab)

Loader: `getJobMaterialsByOperationId` (apps/mes/app/services/operations.service.ts:1479-1831), called with the URL unit for serial parents, else the first non-Consumed/Scrapped tracked entity (apps/mes/app/routes/x+/operation.$operationId.tsx:558-572). Phone layout is a stacked list (Materials.tsx:679-804); tablet/desktop a table (463-677).

| what the technician sees | source | operation types | file:line | printed on today's traveler? |
|---|---|---|---|---|
| "Materials" section with an "Issue Material" button (opens the Issue dialog with no part chosen) | static; button disabled under ability Block or a blocked unit | Process | apps/mes/app/components/JobOperation/JobOperation.tsx:2150-2169 | partly: traveler has a Materials block only when companySettings.includeMaterialsOnTraveler = true (default false) |
| Which materials are listed: every material of the operation's make method, not only this operation's; rows linked to another operation (or to none) shown at 50% opacity | view `jobMaterialWithMakeMethodId` (jm.* + storageUnitName, jobMaterialMakeMethodId, itemReadableId; packages/database/supabase/migrations/20260811123619_widen-sales-production-scale.sql:535) filtered by jobMakeMethodId; faded when jobMaterial.jobOperationId ≠ this operation | Process | apps/mes/app/services/operations.service.ts:1502-1509; apps/mes/app/components/JobOperation/components/Materials.tsx:128-129, 514-515, 552, 706 | partly: traveler lists every jobMaterial per make method (only with includeMaterialsOnTraveler), with no per-operation link or emphasis |
| Row order: by the bin the part is picked from (natural sort), then part number; parts with no bin or made here last | computed `compareMaterialsByLocation` on live bin name, else storageUnitName | Process | apps/mes/app/components/JobOperation/components/Materials.tsx:70-89, 116-118 | no: traveler orders by jobMaterial.order |
| Kit components nested (indented) under their kit row | `jobMaterialWithMakeMethodId` rows of each kit's make method, methodType ≠ Make to Order, tagged isKitComponent/kitParentId | Process | apps/mes/app/services/operations.service.ts:1512-1544; apps/mes/app/components/JobOperation/components/Materials.tsx:119-161, 609-668, 797-800 | partly: a kit is its own job make method, so its materials print on that method's page (if materials block on), not under the kit row |
| Part thumbnail | item.thumbnailPath (MES items store) | Process | apps/mes/app/components/JobOperation/components/Materials.tsx:92-104, 555, 623, 710 | no |
| Part number with revision | item.readableIdWithRevision via `getItemReadableId(items, jobMaterial.itemId)` | Process | apps/mes/app/components/JobOperation/components/Materials.tsx:557-559, 625-630, 712-714 | partly: yes when materials block on |
| Material description | jobMaterial.description | Process | apps/mes/app/components/JobOperation/components/Materials.tsx:560-562, 631-633, 715-719 | partly: yes when materials block on |
| Tracking badge (batch or serial icon) | jobMaterial.requiresBatchTracking / requiresSerialTracking | Process | apps/mes/app/components/JobOperation/components/Materials.tsx:345-357, 570, 643, 750 | no |
| Source column: method badge ("Kit" / "Subassembly" for Make to Order, else the methodType text) when not Pull from Inventory | jobMaterial.methodType, jobMaterial.kit | Process | apps/mes/app/components/JobOperation/components/Materials.tsx:407-420 | no |
| Source column: bin badges. "WIP" for Make to Order; else every bin holding stock (quantity > 0) the job can draw, or "Location not known"; falls back to the material's own bin name if the live read failed. Table shows it only at lg width; phone shows it large with a pin | RPC `get_job_issue_bins(company, job, itemIds)` (packages/database/supabase/migrations/20261115001836_picking_list_live_bins.sql): itemLedger stock at the job's location, project stripe, Available lots only, lineside bins capped to staged picks less consumption; fallback view column storageUnitName (jobMaterial.storageUnitId → storageUnit.name) | Process | apps/mes/app/services/operations.service.ts:1546-1599; apps/mes/app/components/JobOperation/components/Materials.tsx:374-435, 525-527, 578-580, 650-652, 740-746 | no: traveler prints no shelf/location |
| "Non-nettable" badge on the bin | storageUnit.effectiveNettable = false (embedded `storageUnit(effectiveNettable)`) | Process | apps/mes/app/components/JobOperation/components/Materials.tsx:430-432 | no |
| Required: total for the job (estimatedQuantity ?? quantity). Serial parent + tracked material: "per-unit/total" (quantity/estimatedQuantity). No unit of measure shown | jobMaterial.estimatedQuantity, jobMaterial.quantity | Process | apps/mes/app/components/JobOperation/components/Materials.tsx:200-206, 581-588, 653-655, 727 | partly: traveler prints jobMaterial.quantity (per unit) with unitOfMeasureCode, not the job total |
| Issued (run-time only): job-wide jobMaterial.quantityIssued; serial parent + tracked material: "issued into the shown unit/per-unit"; untracked Make to Order shows a method icon instead | jobMaterial.quantityIssued; for serial parents sum of tracked inputs of the URL unit with activityAttributes["Job Material"] = material.id (`getTrackedInputs`: RPCs get_direct_descendants_of_tracked_entity_strict netted by get_direct_ancestors_of_tracked_entity_strict) | Process | apps/mes/app/services/operations.service.ts:1737-1768, 2419-2445; apps/mes/app/components/JobOperation/components/Materials.tsx:208-221, 589-596, 656, 721-731 | no |
| Batch mode (job scope inside a batch): second line "Batch: {required}" and "Batch: {issued}" | `getBatchMaterialTotals` per itemId (see "Batch mode: Details tab" below) | Process | apps/mes/app/components/JobOperation/components/Materials.tsx:583-587, 591-595, 732-737; apps/mes/app/components/JobOperation/JobOperation.tsx:2182-2184 | no |
| Short-stock badge "Short: {available} of {needed}" or "Out of stock", tooltip "In stock: X. Still needed: Y." (run-time only) | available = Σ get_job_issue_bins.quantity for the item; needed = Σ over that item's Pull from Inventory materials of max(0, (estimatedQuantity ?? quantity) − quantityIssued); shown when available < needed | Process, Assembly | apps/mes/app/utils/materialStock.ts:27-55; apps/mes/app/utils/traveler.ts:88-95; apps/mes/app/services/operations.service.ts:1589; apps/mes/app/components/JobOperation/components/Materials.tsx:296-323, 563, 634, 748 | no |
| "Replacement requested: N" badge, tooltip "The water spider is bringing N to replace scrap." (run-time only) | Σ jobMaterialScrap.quantity whose materialRequest.status = 'Open' | Process | apps/mes/app/services/operations.service.ts:1637-1670; apps/mes/app/components/JobOperation/components/Materials.tsx:329-343, 564, 635-637, 749 | no |
| Picked badge: "Picked" (green) or "{picked}/{toPick}" (orange), tooltip "Quantity picked to lineside" (run-time only) | pickingListLine Σ(quantityPicked − quantityReturned) and Σ quantityToPick by jobMaterialId; line not Cancelled; list In Progress/Completed/Partial | Process | apps/mes/app/services/inventory.service.ts:545-600; apps/mes/app/components/JobOperation/components/Materials.tsx:228-249, 572-575, 644-647, 752-755 | no |
| "Picked as" badges "{picked}/{toPick} × {item}" when a pick line used a different item (run-time only) | pickingListLine.itemId, item.readableIdWithRevision | Process | apps/mes/app/services/inventory.service.ts:584-597; apps/mes/app/components/JobOperation/components/Materials.tsx:251-290, 565-568, 638-641, 757-760 | no |
| "Consumed expired" badge, tooltip "A consumed batch or serial is now past its expiry date." (run-time only; not on kit-child rows) | trackedEntity.expirationDate < today (company time zone) for tracked inputs of the shown unit tagged with this material | Process | apps/mes/app/services/operations.service.ts:1676-1716; apps/mes/app/components/JobOperation/components/Materials.tsx:359-371, 571, 751 | no |
| Per-row "Issue" button (QR icon, highlighted primary for the tracked issue this operation still owes), icon-only issue for untracked stock, none for untracked Make to Order | computed `issueOf` from tracking flags and methodType; primary when tracked, linked to this operation and nothing of the same part number issued | Process | apps/mes/app/utils/jobMaterial.ts:11-20; apps/mes/app/components/JobOperation/components/Materials.tsx:136-146, 481-512, 761-777 | no |
| Per-row "Scrap parts" icon | Pull from Inventory and (untracked, or quantityIssued > 0) | Process | apps/mes/app/utils/jobMaterial.ts:27-32; apps/mes/app/components/JobOperation/components/Materials.tsx:169-198, 599-603, 778-783 | no |
| "No materials" | empty list | Process | apps/mes/app/components/JobOperation/components/Materials.tsx:538-546, 792-795 | n/a |

Loaded but not rendered by this table: jobOperationStepIds / jobOperationStepQuantities (step-scoped parts; used only by the Assembly view, apps/mes/app/components/AssemblyView.tsx:836-871, 1039-1084; the Process page does not show step-linked parts), jobMaterial notes or other columns from `jm.*` (apps/mes/app/services/operations.service.ts:1606-1673).

#### Issue Material dialog

Opened from a row's Issue button, the "Issue Material" button, an item-sticker scan that needs a choice (`useItemScan`, JobOperation.tsx:855-872), a part mention in instructions (874-891) or the batch "Pick" button. Component: apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx.

| what the technician sees | source | operation types | file:line | printed on today's traveler? |
|---|---|---|---|---|
| Header: item thumbnail, title (material description, else item name, else part number, else "Issue Material"), subtitle part number with revision, short-stock badge | jobMaterial.description; item.name, readableIdWithRevision, thumbnailPath (items store); stockShortage | Process, Assembly | apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:1417-1450 | no |
| Item picker (only when opened without a material): every item, part number with name as helper | MES items store | Process, Assembly | apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:211-218, 1525-1538, 1649-1660 | no |
| Untracked: "Issue" / "Unissue" toggle (when something is issued), "Adjustment Type" (Add to / Pull from Inventory, only without a material), Quantity defaulting to max(1, estimatedQuantity − quantityIssued), or the issued quantity for Unissue | jobMaterial.estimatedQuantity, quantityIssued | Process, Assembly | apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:205-207, 1469-1481, 1497-1592 | no |
| Untracked: "Stock at: {bin} ({qty}), …" or "Location not known" (run-time only) | `api+/issue-inventory-bins` → RPC get_job_issue_bins for the item | Process, Assembly | apps/mes/app/routes/api+/issue-inventory-bins.ts; apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:224-231, 1593-1607 | no |
| Tracked: tabs Scan / Select / Scrap (only when opened on a material) / Unconsume (only when the unit has consumed inputs); opens on Unconsume for a blocked unit with inputs, on Select when lots are pre-filled, else Scan | computed | Process, Assembly | apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:631-637, 1395-1411, 1669-1691, 1914-1936 | no |
| Serial options: serial number, entity id, red "Expired" badge, helper "{bins} · Expires/Expired {date}"; expired hidden when policy = Block (run-time only) | `api+/serial-numbers` → `getIssueLotsForItem`: trackedEntity id, readableId, quantity, status, expirationDate; bins from stock at the job's location/stripe; sorted by expiry then createdAt | Process, Assembly | apps/mes/app/services/inventory.service.ts:170-231; apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:276-316 | no |
| Batch options: batch number, short id, "{qty} available", Expired badge, helper bins · expiry; Available only; quantity per row capped at available (run-time only) | `api+/batch-numbers` → `getIssueLotsForItem` | Process, Assembly | apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:322-369, 2016-2030, 2090-2110 | no |
| Pre-filled lots on Select: the picking list's picked lots, else the FEFO/FIFO suggestion (run-time only) | `api+/picked-allocation` (pickingListLineTrackedEntity) and `api+/suggested-allocation` (pick order, available entities excluding lineside/non-nettable/allocated) | Process | apps/mes/app/routes/api+/picked-allocation.ts; apps/mes/app/routes/api+/suggested-allocation.ts; apps/mes/app/services/inventory.service.ts:460-520, 612-660; apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:497-560, 575-626 | no |
| Default issue quantity: batch remaining in batch mode; per-unit remainder for serial parents; else total remaining | jobMaterial.quantity, estimatedQuantity, quantityIssued; batch totals | Process, Assembly | apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:432-461 | no |
| Scan rows "Serial Number N" / "Scan batch number" with a check when valid; row errors ("required", "Duplicate", "is {status}", "not available", "Quantity cannot exceed available quantity (N)") | computed against the lot lists | Process, Assembly | apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:816-850, 1709-1800, 1990-2065 | no |
| Unconsume (serial): checkbox list of consumed units, entity id and "Serial: {readableId}"; "No consumed materials" (run-time only) | trackedInputs of the shown unit (`getTrackedInputs`) | Process, Assembly | apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:1871-1907 | no |
| Unconsume (batch): select "{readableId} {id} qty {n}" plus quantity (run-time only) | trackedInputs | Process, Assembly | apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:371-388, 2170-2215 | no |
| Scrap tab: each available or consumed lot (readableId or id) with "Available"/"Consumed" badge and Scrap; "Nothing to scrap" (run-time only) | Available serial/batch lots not consumed + trackedInputs | Process, Assembly | apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:390-421; apps/mes/app/components/JobOperation/components/ScrapTab.tsx:31-85 | no |
| Scrap lot dialog: "Scrap {readableId}", text for made-to-order vs from-stock, Scrap Reason list, "Make a replacement" (made to order), Notes | scrapReason.name (ordered by name); jobMaterial methodType | Process, Assembly | apps/mes/app/components/JobOperation/components/ScrapEntityModal.tsx:90-128; apps/mes/app/components/JobOperation/components/ScrapReason.tsx; apps/mes/app/services/operations.service.ts:2057-2066 | no |
| Expired-selection alert: "Expired stock selected" (Warn) or "Override required" with count and reason box (BlockWithOverride) | companySettings.inventoryShelfLife.expiredEntityPolicy (default Block) | Process, Assembly | apps/mes/app/routes/x+/operation.$operationId.tsx:474-477; apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:2232-2265 | no |
| "This unit is on hold" / "This unit is complete here", "Pick an open unit to issue parts." | issueBlocked = writesBlocked; parentOnHold = shown unit has holding issues | Process, Assembly | apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:1609-1620, 2269-2280 | no |
| Over-issue refusal: server message, "Nothing was issued. Issue more only to replace a part.", button becomes "Issue anyway" (run-time only) | issue-tracked-entity response overIssue | Process, Assembly | apps/mes/app/routes/x+/issue-tracked-entity.tsx:105-113; apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:775-777, 2282-2289, 2333 | no |
| Result toasts: "Issued {qty} of {lot} — {remaining} remains", server warning, rule violations "{rule}: {message}"; scan toasts "Issued {qty} {name} ({issued} of {required})" (run-time only) | posting results | Process, Assembly | apps/mes/app/components/JobOperation/components/IssueMaterialModal.tsx:1292-1386; apps/mes/app/components/JobOperation/hooks/useItemScan.ts:74-127 | no |

#### Need material dialog

Opened from More actions "Need material" (JobOperation.tsx:3216-3228) or a part mention.

| what the technician sees | source | operation types | file:line | printed on today's traveler? |
|---|---|---|---|---|
| "Waiting on": the operator's own open requests here: part (or name, note, "Something else"), "× {qty} {UoM}", created time (relative), "Cancel request" (run-time only) | materialRequest id, note, quantity, createdAt, item(readableIdWithRevision, name, unitOfMeasureCode) where jobOperationId = op, createdBy = user, status Open | Process, Assembly | apps/mes/app/services/material-request.service.ts:229-245; apps/mes/app/components/JobOperation/components/NeedMaterialModal.tsx:156-227 | no |
| Choices: "Something else", then the job's own items with a "This job" badge (make method materials, kit components, the operation's tools), then catalog search results; each with thumbnail, part number, name | `getJobRequestItems` (jobMaterial + kit materials + jobOperationTool items) and `api+/material-request.catalog` | Process, Assembly | apps/mes/app/services/material-request.service.ts:62-120; apps/mes/app/components/JobOperation/components/NeedMaterialModal.tsx:240-356 | partly: materials only with the materials block; tools never printed |
| Delivery hint for the chosen item ("added to the job as an extra part", "Tools and fixtures are lent…", "Scan it in when it arrives", "nothing is issued from a bin") | RequestableItem.delivery from `materialRequestDelivery` (packages/database/src/material-request.ts:59), item type and tracking type | Process, Assembly | apps/mes/app/components/JobOperation/components/NeedMaterialModal.tsx:391-420 | no |
| "How many? ({UoM})", Note / "What do you need?" | item.unitOfMeasureCode | Process, Assembly | apps/mes/app/components/JobOperation/components/NeedMaterialModal.tsx:358-381 | no |

#### Pick lists

| what the technician sees | source | operation types | file:line | printed on today's traveler? |
|---|---|---|---|---|
| Job ⋮ menu: one "Pick List {pickingListId}" item per non-cancelled picking list with a line for this job, newest first (job scope only) | pickingList.id, pickingListId via `getPickingListsForJob` | Process | apps/mes/app/services/picking.service.ts:80-95; apps/mes/app/routes/x+/operation.$operationId.tsx:327, 543-546; apps/mes/app/components/JobOperation/JobOperation.tsx:1062-1070 | no |
| Tapping opens the separate picking screen: list id, status badge (Draft / In Progress / Completed / Partial / Cancelled), "{done}/{total} lines", per line part, picked/required with UoM, bins, recommended lots, Print travelers. Not inventoried further here | pickingList, pickingListLine | Process (link) | apps/mes/app/routes/x+/picking.$pickingListId.tsx:214-264, 548-560, 780-905; apps/mes/app/components/PickingListStatus.tsx:13-48 | no |

`PickingListStatus` itself is not rendered on the operation page (only picking._index.tsx:80 and picking.$pickingListId.tsx:225, 537).

#### Batch mode: header, banners, job chooser (JobOperation.tsx)

Batch mode is on only when jobOperation.jobOperationBatchId points to a batch with status Active or Completing (apps/mes/app/routes/x+/operation.$operationId.tsx:464-472). `?scope=job` narrows to one member job.

| what the technician sees | source | operation types | file:line | printed on today's traveler? |
|---|---|---|---|---|
| Batch chip: batch number, "{n} jobs", yellow "Completing" | jobOperationBatch.readableId, status; member count (`getJobOperationBatch`) | Process | apps/mes/app/services/operations.service.ts:188-275; apps/mes/app/components/JobOperation/JobOperation.tsx:1129-1152 | partly: traveler prints the batch readableId for a batched operation, not member count or status |
| "Open a job in this batch" menu: each member "{job number} — {item}", check on the open one | member jobOperation → job.jobId, jobMakeMethod.item.readableIdWithRevision | Process | apps/mes/app/components/JobOperation/JobOperation.tsx:1153-1216 | no |
| Batch-scope context row: customer (one name or "{n} customers"), "Released"/"Completing", "First due {relative}" or ASAP/No Deadline (earliest member due) | member job.customer.name, job.dueDate, job.deadlineType | Process | apps/mes/app/components/JobOperation/JobOperation.tsx:374-404, 1227-1245, 1268-1276, 1324-1342 | no: traveler prints its own job's customer and dates only |
| Dock "Item": the single item, or "{n} items" | member items | Process | apps/mes/app/components/JobOperation/JobOperation.tsx:2916-2927 | no |
| Meter "Batch quantity {complete}/{target}" with scrapped segment (run-time only) | Σ member quantityComplete, operationQuantity, quantityScrapped | Process | apps/mes/app/components/JobOperation/JobOperation.tsx:600-618, 985-1006 | no |
| Banner "A previous completion did not finish. Retrying resumes…" (run-time only) | batch.status = Completing | Process | apps/mes/app/components/JobOperation/JobOperation.tsx:1471-1494 | no |
| Job scope alert: "{job} runs in batch {batch}", "The timer and completion are shared by all {n} jobs…", "Back to batch", "Batch notes" text | jobOperationBatch.readableId, notes | Process | apps/mes/app/components/JobOperation/JobOperation.tsx:1509-1548 | partly: traveler prints batch readableId and batch.notes for batched operations |
| Job ⋮ menu in batch scope: "Batch Details" (ERP) and "Print batch list" (ERP batch list PDF) | links | Process | apps/mes/app/components/JobOperation/JobOperation.tsx:1071-1094 | no (separate documents) |
| Notes tab disabled in batch scope | scope | Process | apps/mes/app/components/JobOperation/JobOperation.tsx:1443, 898 (tab fallback) | n/a |

#### Batch mode: Details tab, batch scope (BatchOverview)

| what the technician sees | source | operation types | file:line | printed on today's traveler? |
|---|---|---|---|---|
| Card "Completed {completed} of {quantity}", "across {n} jobs" (run-time only) | Σ jobOperation.quantityComplete, operationQuantity over members | Process | apps/mes/app/components/JobOperation/components/BatchOverview.tsx:104-106, 412-431 | no |
| Card "Materials issued {issued lines} of {tracked lines}", "tracked lines" (run-time only) | batch totals: tracked items with issued ≥ required | Process | apps/mes/app/components/JobOperation/components/BatchOverview.tsx:111-116, 433-450 | no |
| Card "Scrapped {n}", "batch total" (run-time only) | Σ jobOperation.quantityScrapped | Process | apps/mes/app/components/JobOperation/components/BatchOverview.tsx:452-467 | no |
| Card "Output lot": planned merged lot number or "Separate lots"; "one combined lot · planned" / "one per job · planned" | jobOperationBatch.mergeOutput, outputLotNumber | Process | apps/mes/app/components/JobOperation/components/BatchOverview.tsx:118, 469-489 | no |
| "Batch notes" section (plain text) | jobOperationBatch.notes | Process | apps/mes/app/components/JobOperation/components/BatchOverview.tsx:163-173, 492 | yes: printed with the batched operation |
| "Load list" with a description ("keep each job's parts apart" when items differ or lots are separate) | computed: distinct member items, any batch-tracked member | Process | apps/mes/app/components/JobOperation/components/BatchOverview.tsx:122-129, 498-508 | no |
| Load list columns: Job (job number link + customer), Item (thumbnail, part number, name if it differs), Due (date or deadline type; md+), Lot (member's planned lot number; md+, only when not merged and a member is batch tracked), To run (operationQuantity − quantityComplete, "of {n}" when partly done), Total | job.jobId, customer.name, dueDate, deadlineType; jobMakeMethod.item readableIdWithRevision, name, thumbnailPath; first trackedEntity.readableId of the member's make method (batchNumber); jobOperation quantities | Process | apps/mes/app/services/operations.service.ts:205-275; apps/mes/app/components/JobOperation/components/BatchOverview.tsx:509-627 | no |
| Materials: "One pick covers the whole batch…"; groups "To pick" (tracked) and "Used automatically at completion" (untracked) | `getBatchMaterialTotals`: jobMaterial rows of member make methods or member operations, summed estimatedQuantity / quantityIssued per itemId | Process | apps/mes/app/services/operations.service.ts:1177-1252; apps/mes/app/components/JobOperation/components/BatchOverview.tsx:633-690 | no |
| Per batch material: thumbnail, part number, "Serialized"/"Lot tracked" badge, name, bin (first storageUnit.name set on member rows) and Non-nettable, "{issued} / {required} {UoM}" with progress bar (tracked) or "{required} {UoM}" (untracked); "Issued" badge or "Pick {remaining}" | jobMaterial.description, unitOfMeasureCode, storageUnit(name, effectiveNettable), item(readableIdWithRevision, thumbnailPath, type) | Process | apps/mes/app/components/JobOperation/components/BatchOverview.tsx:691-821 | no |
| Files: item files once, then each member job's files under a job-number header; name (PDF/image hover preview), size, download | storage `{companyId}/parts/{member item}` and `{companyId}/job/{jobId}`; folder placeholders dropped. No opportunity-line files | Process | apps/mes/app/services/operations.service.ts:1405-1478; apps/mes/app/components/JobOperation/components/BatchOverview.tsx:825-910 | no |

#### Batch mode: Instructions tab, batch scope

| what the technician sees | source | operation types | file:line | printed on today's traveler? |
|---|---|---|---|---|
| Batch notes, then "This batch has no work instructions." when empty | jobOperationBatch.notes | Process | apps/mes/app/components/JobOperation/components/BatchOverview.tsx:178-191 | partly: notes yes |
| "Work instructions": one row per step merged across members (key sortOrder, type, name): type icon, name, "Required" badge, spec line (min – max UoM, ≥ min, ≤ max, list values, or UoM) | `getBatchWorkInstructions`: jobOperationStep name, type, sortOrder, required, unitOfMeasureCode, minValue, maxValue, listValues | Process | apps/mes/app/services/operations.service.ts:1317-1384; apps/mes/app/components/JobOperation/components/BatchOverview.tsx:193-248, 913-923 | partly: step name and description print only with showWorkInstructions (default false); type, required, spec never |
| Per step: progress bar per member, "{recorded}/{n} jobs", Record/Update button (run-time only) | jobOperationStepRecord existence per member | Process | apps/mes/app/components/JobOperation/components/BatchOverview.tsx:250-312 | no |
| Step description (collapsible, open by default) and slides | jobOperationStep.description (first member), jobOperationStepSlide imagePath, caption, sortOrder, annotations; rendered by `StepMedia` (Step.tsx) | Process | apps/mes/app/components/JobOperation/components/BatchOverview.tsx:290-327 | partly: description with showWorkInstructions; slides never |
| "Process parameters": key and value; when members differ, each value with "· {job numbers}" | jobOperationParameter key, value across members | Process | apps/mes/app/services/operations.service.ts:1386-1402; apps/mes/app/components/JobOperation/components/BatchOverview.tsx:352-399 | no |
| Batch record dialog: step name, limits text or instruction, "Record this step from each job" (Inspection with named photos or results), file drop + "Passed inspection" (File/Inspection), table Job / Done-UoM-Value with an "All jobs" row, each job number with a recorded check, values pre-filled from existing records, list values or people as options, out-of-range shown red | step fields; jobOperationStepRecord value/numericValue/booleanValue/userValue (index 0); people store | Process | apps/mes/app/components/JobOperation/components/BatchRecordModal.tsx:43-66, 137-176, 240-320, 320-440 | no |

#### Complete Batch dialog

| what the technician sees | source | operation types | file:line | printed on today's traveler? |
|---|---|---|---|---|
| "Complete Batch", "Time and cost split across jobs proportionally to quantity." | static | Process | apps/mes/app/components/JobOperation/components/BatchCompleteModal.tsx:204-212 | no |
| "All output goes to lot {outputLotNumber}", "Set when the batch was planned." | jobOperationBatch.mergeOutput, outputLotNumber | Process | apps/mes/app/components/JobOperation/components/BatchCompleteModal.tsx:222-236 | no |
| "Lot numbers missing: {jobs} has no lot number…" (blocks submit) | member batch-tracked, quantity > 0, no planned batchNumber | Process | apps/mes/app/components/JobOperation/components/BatchCompleteModal.tsx:176-179, 237-256 | no |
| Grid: Job, Quantity (pre-filled operationQuantity − quantityComplete), Scrap (0), Lot (planned lot number; when a member is batch tracked and not merged); rows left at 0/0 faded; "Leave an operation at 0 to skip it…"; "Retry Completion" when Completing | member jobOperation quantities, batchNumber | Process | apps/mes/app/components/JobOperation/components/BatchCompleteModal.tsx:133-145, 258-372 | partly: traveler shows a Complete QR per operation, no member grid |

#### Serial numbers, units, holds, labels

| what the technician sees | source | operation types | file:line | printed on today's traveler? |
|---|---|---|---|---|
| "Serial Numbers" section (serial parents only) with print-all-labels button and "Scan" button (when units exist) | method.requiresSerialTracking; units | Process | apps/mes/app/components/JobOperation/JobOperation.tsx:2400-2436 | no |
| Unit rows sorted by serial number: serial number (or "No serial number"), entity id, green check on the unit on screen, copy button, red "Scrapped" badge, "Not in this operation" (rework copy scoped to other units), faded scrapped/out-of-scope rows | `getTrackedEntitiesForOperation`: trackedEntity * where attributes->>'Job Make Method' = jobMakeMethodId, ordered createdAt, readableId, id; inOperationScope from jobOperationTrackedEntity | Process | packages/lib/src/production/work-unit-resolve.ts:430-517; apps/mes/app/components/JobOperation/JobOperation.tsx:2438-2512 | partly: traveler prints one "{tracking type} Number: {readableId}" on the root make method only; no list, status or scope |
| Per row: print label button and "Select" (disabled for the shown, scrapped or out-of-scope unit) | trackedEntity.id | Process | apps/mes/app/components/JobOperation/JobOperation.tsx:2514-2554 | no |
| "No serial numbers" warning | empty unit list | Process | apps/mes/app/components/JobOperation/JobOperation.tsx:2447-2457 | no |
| Per-unit completion at this operation is not shown in the list (only the check on the shown unit) | n/a | Process | apps/mes/app/components/JobOperation/JobOperation.tsx:2458-2512 | n/a |
| Unit picker "Select Serial Number": Scan tab (match on id, serial or traveler link, ✓/✗) and Select tab listing open units then on-hold units, each serial + id, red "On hold · {NCR numbers (disposition)}", Select/View; "No available serial numbers found" | `serialUnitSelection` open/on-hold units; holdingIssueLabel | Process, Assembly | apps/mes/app/utils/workUnit.ts (serialUnitSelection); packages/lib/src/production/unit-hold.ts:44-48; apps/mes/app/components/JobOperation/components/SerialSelectorModal.tsx:115-242; apps/mes/app/components/JobOperation/JobOperation.tsx:3336-3344 | no |
| Hold banner: "{serial} is on hold" / "This unit is on hold"; "Quality rejected this unit for production." (any disposition) or "Work on this unit waits until quality closes every issue below…"; per issue "{NCR number} · {type} · {status} · {disposition}", name, description | view `unitQualityHold` (nonConformance nonConformanceId, name, description, status, createdAt, nonConformanceType.name, disposition for Scrap / Return to Supplier rows) via `readScreenUnitHolds` | Process, Assembly | packages/database/supabase/migrations/20261124083716_close_quality_hold_write_paths.sql:4-22; packages/lib/src/production/unit-hold-read.ts:18-93; apps/mes/app/components/UnitHoldBanner.tsx:15-65; apps/mes/app/components/JobOperation/JobOperation.tsx:1501-1508 | no |
| Traveler page `/x/traveler/{id}` (label QR or wedge scan): unit card (Unit, Item part number · name, Status, Storage Unit, "View Traceability"), or operation chooser, or claim chooser ("Next up at your station", Scanned, Job, Operation, Unit, "Start {serial}"), or messages ("This label does not belong to a unit in this company", "{serial} is {status}", "Scan this label to start a unit for it") | `resolveTravelerScan` | all (opens Process/Assembly/Inspection) | apps/mes/app/services/traveler.server.ts:550; apps/mes/app/routes/x+/traveler.$trackedEntityId.tsx:58-303 | no |
| Wedge scan of a unit label on the operation page: opens the unit, claims it, or goes to its traveler; toast with the server message (run-time only) | `/x/traveler/scan` → scanTraveler | Process, Assembly | apps/mes/app/components/JobOperation/hooks/useTravelerScan.ts:55-63; apps/mes/app/routes/x+/traveler.scan.tsx | no |
| Operation labels (PDF or ZPL): one label per tracked entity of the make method: item id (trackedEntity.sourceDocumentReadableId), revision fixed "0", number (readableId), quantity, Batch when quantity > 1 else Serial, traveler URL QR; company name/city/country per template | trackedEntity; companySettings.productLabelSize (default avery5163); template "trackingLabel" | Process | apps/mes/app/routes/file+/operation+/$id.labels[.]pdf.tsx; packages/documents/src/pdf/blocks/trackingLabel/vars.ts:10-31 | no (separate document) |
| Single-unit label: item readableId and revision, readableId, quantity, tracking type fixed "Batch" | trackedEntity; item.readableId, revision | Process | apps/mes/app/routes/file+/entity+/$id.labels[.]pdf.tsx:54-70 | no |

#### Quantity, scrap, rework, quality issue, corrections

| what the technician sees | source | operation types | file:line | printed on today's traveler? |
|---|---|---|---|---|
| "Log completed for {serial}" (serial parent) or "for {item}", "Select a completion quantity", Quantity (serial: fixed 1, read-only), "Complete All" (target − complete − reworked), read-only "Total Quantity" (run-time only) | get_job_operation_by_id: itemReadableId, quantityComplete, quantityReworked, targetQuantity, operationQuantity; held unit readableId | all | apps/mes/app/components/JobOperation/components/QuantityModal.tsx:137-160, 351-381, 412-425; apps/mes/app/components/JobOperation/JobOperation.tsx:3267-3297 | partly: traveler prints quantity and a Complete QR, not counts so far |
| "Scan in these parts first" listing part number and "{issued} of {quantity × units}" (blocks) or "Unissued serial/batch materials" with "I understand and want to complete without issuing" | tracked jobMaterials of this make method consumed here (`unissuedTrackedMaterials`); companySettings.requireTrackedMaterialsIssued | all | packages/lib/src/production/required-scans.ts:25-58; apps/mes/app/components/JobOperation/components/QuantityModal.tsx:180-195, 258-322 | no |
| Scrap: "Log scrap for {item}", "Select a scrap quantity and reason", Quantity, serial parent "Scrapping serial {serial}… a replacement unit will be created", Scrap Reason list, Notes | scrapReason id, name (ordered by name) | all | apps/mes/app/components/JobOperation/components/QuantityModal.tsx:384-411; apps/mes/app/components/JobOperation/components/ScrapReason.tsx; apps/mes/app/services/operations.service.ts:2057-2066 | no |
| Mark as Done: "Mark {item} as Done", "This will end all active production events…", "Insufficient quantity… required quantity of {target}", "Steps are missing", "Mark as Done Anyways" | operation quantities; all steps recorded | all | apps/mes/app/components/JobOperation/components/QuantityModal.tsx:149-176, 326-350; apps/mes/app/components/JobOperation/JobOperation.tsx:3299-3323 | no |
| "Create Rework": target list "Go back to operation[, or run a correction]" = earlier operations (description or processId, with sub-assembly item name) and "Correction: {name}" | `getUpstreamOperations` (ancestors via jobOperationDependency: id, processId, description, order, status, jobMakeMethod.item.name); jobCorrection id, name, returnTo | all | apps/mes/app/services/operations.service.ts:373-428, 2194-2215; apps/mes/app/routes/x+/rework-targets.$operationId.tsx; apps/mes/app/components/JobOperation/components/ReworkModal.tsx:222-279 | no |
| Rework units: serial parent list (serial, id, checkbox, "(N selected)", scan/search, units on hold excluded); batch parent "{batch} (qty: N)" + Quantity; else Quantity (default max(operationQuantity − complete − scrapped, 1)); "Reason for rework" | trackedEntities, unit holds | all | apps/mes/app/components/JobOperation/components/ReworkModal.tsx:97-120, 280-387 | no |
| Rework badge next to the operation name: "Correction: {name}" or "Rework" | jobOperation.reworkId → rework.jobCorrectionId → jobCorrection.name | all | apps/mes/app/services/operations.service.ts:2170-2191; apps/mes/app/components/ReworkBadge.tsx:12-33; apps/mes/app/components/JobOperation/JobOperation.tsx:1584-1586 | no: rework copies are jobOperation rows on the same make method with the source description (apps/erp/app/modules/production/production.service.ts:29865-29869, 29897); the traveler query does not filter reworkId (production.service.ts:2803-2814), so a traveler printed after a rework lists the copies as ordinary operations with no mark |
| Scrap parts ticket: "Scrap parts", "Tap what is ruined and say why…"; search/scan; filters "All {n}", "Kit {kit}", "Counted {n}"; tiles with thumbnail, part number, name, "Serial {n}" / "Batch {n} · {qty} used" / "{qty} on this operation", "Kit {kit}"; empty "Nothing on this operation can be scrapped yet…" | `getScrappableParts` + `groupScrappableParts` (readableId, name, thumbnailPath, quantity, kit, tracked lots) | all | packages/database/src/scrappable-parts.ts:65, 349-368; apps/mes/app/routes/x+/scrap-parts.$operationId.tsx; apps/mes/app/components/JobOperation/components/ScrapPartsModal.tsx:316-325, 600-770 | no |
| Scrap parts reasons: "Recent here" (this station's last 4, browser storage), up to 6 on the ticket, "All {n} reasons", search, A-Z; submit "Scrap {n}"; toast "Scrapped. The water spider is bringing replacements." | scrapReason; localStorage | all | apps/mes/app/components/JobOperation/components/ScrapPartsModal.tsx:36-66, 418-419, 529-557, 870-925 | no |
| "Create Quality Issue": Issue Type list, Priority (Low/Medium/High, default Medium), Description; names the shown unit for serial/batch parents | nonConformanceType id, name (ordered by name) | all | apps/mes/app/services/operations.service.ts:901-910; apps/mes/app/services/models.ts:471; apps/mes/app/components/JobOperation/components/QualityIssueModal.tsx:85-138; apps/mes/app/components/JobOperation/JobOperation.tsx:3372-3379 | no |
| Correction prompt after a step result: "Start a correction?", "\"{result}\" calls for a correction on this unit.", correction name, "Then continues to the next operation" / "Then re-inspects here", "Used {uses} of {max}", "Attempt limit reached" with Scrap unit / Raise quality issue (run-time only) | `getCorrectionSuggestion`: jobCorrection name, returnTo, maxAttempts, uses | Process, Assembly | apps/mes/app/services/operations.service.ts:2239; apps/mes/app/components/JobOperation/components/CorrectionPrompt.tsx:68-158; apps/mes/app/components/JobOperation/components/Step.tsx:719-725 | no |
| NCR action tasks appear as Inspection steps named "{action type} - {NCR number}": created in jobOperationStep when the MES page loads, for open NCRs on this item and process. The task's notes and assignee are loaded but not shown | RPC get_action_tasks_by_item_and_process (packages/database/supabase/migrations/20251205002343_add-ncr-number-to-containment-aciton.sql): nonConformanceActionTask id, notes, assignee, nonConformanceRequiredAction.name, nonConformance.nonConformanceId | Process | apps/mes/app/services/operations.service.ts:1892-1913; apps/mes/app/components/JobOperation/JobOperation.tsx:692-760 | partly: once created they are ordinary steps, printed only with showWorkInstructions; a traveler printed before anyone opens the MES page lacks them |

#### Notes (chat)

| what the technician sees | source | operation types | file:line | printed on today's traveler? |
|---|---|---|---|---|
| "Notes" tab with a count of messages | count of jobOperationNote rows | Process, Assembly | apps/mes/app/components/JobOperation/JobOperation.tsx:1443-1450 | no |
| Message thread, oldest first, live: author avatar, author name (other people's messages only), text, time of day (company/location zone, hover shows other zones); own messages right-aligned blue. No attachments, no date shown (run-time only) | table jobOperationNote (id, jobOperationId, note, createdBy, createdAt), one thread per job operation; author from people store by createdBy | Process, Assembly | apps/mes/app/components/JobOperation/components/Chat.tsx:40-96, 173-223; packages/react/src/DateTime.tsx:36-40 | no |
| Message box "Type a message...", Send | inserts jobOperationNote, notifies | Process, Assembly | apps/mes/app/components/JobOperation/components/Chat.tsx:148-171, 225-244 | n/a |

#### Files (Details tab, job scope)

| what the technician sees | source | operation types | file:line | printed on today's traveler? |
|---|---|---|---|---|
| "Files", "Files related to the job and the opportunity line."; table Name / Size / menu; "No files" | static | Process | apps/mes/app/components/JobOperation/JobOperation.tsx:2203-2243 | no |
| 3D model row: model file name, size, Download (original CAD file) | operation.itemModelName/itemModelSize/itemModelId ?? job.modelName/modelSize/modelId | Process | apps/mes/app/components/JobOperation/JobOperation.tsx:539-548, 2245-2288; apps/mes/app/components/JobOperation/hooks/useFiles.tsx:55-83 | no |
| Opportunity-line files (only when the job has a sales order line or quote line) | storage `{companyId}/opportunity-line/{job.salesOrderLineId ?? job.quoteLineId}` | Process | apps/mes/app/services/operations.service.ts:1067-1092 | no |
| Job files | storage `{companyId}/job/{jobId}` | Process | apps/mes/app/services/operations.service.ts:1078-1103 | no |
| Item files of the item this operation builds (sub-assembly's item for a sub-assembly operation) | storage `{companyId}/parts/{itemId}` with itemId from get_job_operation_by_id rows | Process | apps/mes/app/services/operations.service.ts:1041-1065; apps/mes/app/routes/x+/operation.$operationId.tsx:547 | no |
| Per file: type icon (PDF, Image, Document, Spreadsheet, Presentation, Archive, Video, Audio, Other by extension), name, size (metadata.size → KB/MB), Download | storage object name, metadata.size | Process | apps/mes/app/utils/fileType.ts:7-46; apps/mes/app/components/JobOperation/JobOperation.tsx:2293-2380 | no |
| PDF and image (png, jpg, jpeg, gif, avif) files: hover preview (PDF iframe 425×550, image 400×400); tap opens the file in a new tab | `/file/preview/private/{path}`; image wrapper `/file/preview/image` | Process | apps/mes/app/components/FilePreview.tsx:21-59; apps/mes/app/routes/file+/preview+/$bucket.$.tsx; apps/mes/app/routes/file+/preview+/image.tsx; apps/mes/app/components/JobOperation/JobOperation.tsx:2294-2345 | no |

Not listed on the operation page: opportunity-level files (`opportunity/{id}`), files of material items, quality (NCR) files, any operation- or make-method-level folder (none is read). Step attachments are Step.tsx's. `getJobFiles` does not drop folder placeholder objects; the batch list does (operations.service.ts:1473-1476). Unconfirmed whether a placeholder shows in practice.

### 1.3 Assembly operations (`/x/assembly/:operationId`)

Scope: apps/mes/app/routes/x+/assembly.$operationId.tsx (loader + route) and apps/mes/app/components/AssemblyView.tsx with what it imports. All rows apply to operations whose `jobOperation.operationType = 'Assembly'` (route redirects anything else, assembly.$operationId.tsx:132-134, 329-331). Paths are repo-relative at origin/main ca5431bf5c. "AV" = apps/mes/app/components/AssemblyView.tsx; "route" = apps/mes/app/routes/x+/assembly.$operationId.tsx; "ops.svc" = apps/mes/app/services/operations.service.ts. Operation RPC = `get_job_operation_by_id` (latest: packages/database/supabase/migrations/20260818031629_dual-dates.sql:141).

Layout: three columns on lg+ (left panel, main, right sidebar); below lg the left panel is not rendered at all (AV:2130 `hidden ... lg:flex`) and the page stacks main over the right sidebar.

#### Header and page identity

| what the technician sees | source | op types | renders at | printed on today's traveler? |
|---|---|---|---|---|
| Phone app bar title: job number (falls back to item id) | RPC `jobReadableId` (= job.jobId); fallback `jobs.itemReadableIdWithRevision` | Assembly | AV:2040-2047 (MesAppBar, apps/mes/app/components/MesAppBar.tsx:64-65) | yes (job ID in header and details box) |
| Phone app bar subtitle: where the operator came from (queue/board name) | URL origin param, `useOrigin()` | Assembly | AV:2044, MesAppBar.tsx:66-70 | no (navigation, not job data) |
| Company logo | `user.company.logoDarkIcon/logoLightIcon` | Assembly | AV:2053-2061 (sm+ only) | yes (company logo/name in header) |
| Item number with revision | `jobs.itemReadableIdWithRevision` (getJob, ops.svc:1033-1038) | Assembly | AV:2064-2066; phone: AV:1926-1941 | yes (Part ID) |
| Operation description | RPC `description` (jobOperation.description) | Assembly | AV:2067-2076 (lg+ only) | yes, if includeOperationsOnTraveler (default true) |
| Rework badge: "Rework" or "Correction: {name}" | RPC `reworkId`; `jobCorrection.name` via `rework.jobCorrectionId` (getReworkCorrectionName, ops.svc:2170-2192) | Assembly | AV:2077-2079; apps/mes/app/components/ReworkBadge.tsx:12-33 | no |
| Header buttons: Flag issue, Scrap parts (lg+), Select a unit, Complete, More actions | actions, see "Actions" | Assembly | AV:2086-2105, 1982-2016 | no (actions) |
| Timer button per work type: label + elapsed clock of this operator's own time (Machine: all time) | `productionEvent` rows (getProductionEventsForJobOperation, ops.svc:1926-1937) + open Labor event (route:241-250); totals via useWorkTypeElapsed (apps/mes/app/hooks/useEventTotals.ts:36-69). Work types shown = those with computed duration > 0, else Labor only | Assembly | AV:2017-2033, 665-676; apps/mes/app/components/JobOperation/components/TimerControl.tsx:23 | partly: traveler prints Setup/Labor/Machine start QR codes per op (time > 0); elapsed time is run-time only |

#### Banners

| what the technician sees | source | op types | renders at | printed on today's traveler? |
|---|---|---|---|---|
| Start-gate warnings: job paused, missing ability, step order, maintenance block, next job, machine busy | `loadStartGates` (route:276-298; @carbon/lib/production/start-gates) | Assembly (shared component) | AV:2112-2116; apps/mes/app/components/JobOperation/components/StartGateBanners.tsx:19-44. Machine busy only when the op has machine time (`runsMachine`, AV:2114) | no (run-time state) |
| Unit on hold banner: "{serial} is on hold" / "This unit is on hold", reason sentence, each issue: number · type · status · disposition, name, description | view `unitQualityHold` (issueNumber, issueType, status, disposition, name, description), only when companySettings.holdUnitsWithOpenIssues (packages/lib/src/production/unit-hold-read.ts:18-63); serial parents only (route:267-274) | Assembly | AV:2117-2124; apps/mes/app/components/UnitHoldBanner.tsx:15-64 | no (run-time) |

#### Steps bar and step navigation

| what the technician sees | source | op types | renders at | printed on today's traveler? |
|---|---|---|---|---|
| Done count: "{done} / {total} done" (or "{n} completed" / "{n} incomplete" under a filter) | count of `jobOperationStep` rows with a `jobOperationStepRecord` at this unit's index (AV:990-991, 1027) | Assembly | AV:1775-1781 | no (run-time) |
| One segment per step: grey, current = dark, done = green, done but out of spec = red; tap jumps; aria label "Go to step n: {name}" | `jobOperationStep` (getJobOperationProcedure, ops.svc:912-935) sorted by `sortOrder` (AV:811-813); bad result = Measurement outside min/max or Inspection booleanValue false (AV:996-1011) | Assembly | AV:1374-1391, 1366-1373, 1801-1807 | partly: steps listed only when the template's operations block has showWorkInstructions = true (default false); no done/out-of-spec state |
| Sub-assembly group in the bar: boxes icon, one mini-segment per member step; tooltip "Sub-Assembly {n} · {title}"; tap opens it | `assemblyInstructionStep.title`, `parentStepId`, `isSubAssembly`, `usedInStepId` (getAssemblyPlaybackByOperationId, ops.svc:962-999) matched through `jobOperationStep.assemblyInstructionStepId`; numbering from buildSubAssemblyPlan (@carbon/viewer, packages/viewer/src/subassembly.ts) | Assembly | AV:1808-1837, 1219-1232, 1270-1292 | no |
| Opened sub-assembly: "All steps" back button and "Sub-Assembly {n} · {title}", then only its steps | same as above, `?subAssembly=` URL param | Assembly | AV:1783-1799 | no |
| "All steps done" / "No completed steps yet" | computed | Assembly | AV:1840-1847 | no (run-time) |
| Step filter menu: Show all / Show completed / Show incomplete | local state | Assembly | AV:1850-1877 | no (view control) |
| Current position "{step} / {total}" | computed from `?step=` | Assembly | AV:1878-1880 | no |
| Unit pager (below lg, multi-quantity only): "Unit {n} / {N}" or "No unit selected" | unit axis, see Units | Assembly | AV:1885-1916 | no |
| Skip button (next step; disabled on last step) | computed | Assembly | AV:2866-2881 | no (action) |

#### Left panel (lg+ only): part, progress, units, containment, status

| what the technician sees | source | op types | renders at | printed on today's traveler? |
|---|---|---|---|---|
| Item number with revision (small caps) | `jobs.itemReadableIdWithRevision` | Assembly | AV:2134-2136 | yes |
| Item name, when it differs from the number | RPC `itemDescription` (= item.name) | Assembly | AV:2137-2144 | yes (item name when it differs) |
| Single-unit build: "S/N" or "Batch" badge + serial/lot number + first 8 chars of the tracked entity id | `trackedEntity.readableId`, `trackedEntity.id` (getTrackedEntitiesForOperation, packages/lib/src/production/work-unit-resolve.ts:430-517) | Assembly | AV:2145-2168 | partly: traveler prints one tracked entity (root make method only, getTrackedEntityByJobId); no id fragment |
| Progress: Setup / Labor / Machine rows, each "elapsed / expected" with bar, running dot, red when over | elapsed = sum of all `productionEvent` durations of that type, all operators (useEventTotals, hooks/useEventTotals.ts:19-31); expected = makeDurations: RPC setupTime/laborTime/machineTime × unit factor × operationQuantity (apps/mes/app/utils/durations.ts:5-213) | Assembly | AV:2180-2185, 3915-4017 (row only when that expected duration > 0) | partly: traveler prints expected time with unit per op; elapsed is run-time only |
| Quantity "{complete}/{operationQuantity}" with bar segments: completed (green), reworked (yellow), scrapped (red) | RPC `quantityComplete`, `operationQuantity`; `productionQuantity` rows summed by type (route:333-341, ops.svc:1939-1947) | Assembly | AV:2190-2219 (multi-quantity only) | partly: traveler prints a quantity (first op targetQuantity ?? job.quantity); completed/reworked/scrapped are run-time only |
| Steps "{done}/{total}" with bar | as steps bar | Assembly | AV:2221-2231 | no (run-time) |
| Units list header: "S/N", "Batch" or "Units", prev/next pager | requiresSerialTracking / requiresBatchTracking from `jobMakeMethod` (route:442-444) | Assembly | AV:2236-2269, 3736-3762 | no |
| Print label button (tracked unit) | PrintButton, sourceDocument "Entity" = current unit's trackedEntity.id; PDF/ZPL label routes | Assembly | AV:2247-2263 | no (action; separate label document) |
| Unit rows: serial number + 8-char id (serial parent) or "Unit n"; green dot = all steps recorded, red = out-of-spec result or scrapped; "Scrapped" marker with strike-through; disabled "Not started yet" rows past the last minted serial | `trackedEntity.readableId`, `id`, `status`; step records per unit index; unit count = round(operationQuantity) (AV:880-907, 1016-1026, 1728-1730) | Assembly | AV:3768-3849 (multi-quantity only) | no (traveler has no per-unit list) |
| Containment section: per action, action type name, NCR number badge, expandable rich-text notes | RPC `get_action_tasks_by_item_and_process` (`nonConformanceRequiredAction.name`, `nonConformance.nonConformanceId`, `nonConformanceActionTask.notes`), open NCRs only, matched on item + process (packages/database/supabase/migrations/20251205002343_add-ncr-number-to-containment-aciton.sql:5-50; ops.svc:1892-1913) | Assembly | AV:2273-2318 (only actions with non-empty notes) | no |
| Status: Job | RPC `jobReadableId` | Assembly | AV:2326-2328 | yes |
| Status: Operation | RPC `description` | Assembly | AV:2329-2331 | yes (if operations block on) |
| Status: Status ("Paused" when job paused, else operation status) | RPC `jobStatus`, `operationStatus` | Assembly | AV:2332-2339 | no (run-time) |
| Status: Method "V{version} {status}" | `jobMakeMethod.version`; `makeMethod.status` for that item+version (getMethodVersion, ops.svc:1123-1149; apps/mes/app/utils/methodVersion.ts) | Assembly | AV:2340-2345 | partly: "V{version}" printed (blank for 0); method status not printed |
| Status: Duration (total expected setup+labor+machine) | makeDurations `duration` (durations.ts:205-212) | Assembly | AV:2346-2351 | partly: traveler prints the three times with units, not the computed total |
| Status: Deadline (deadline type, not a date) | RPC `jobDeadlineType` | Assembly | AV:2352-2355 | yes (Deadline Type) |

#### Main panel: tabs, reference media, 3D

| what the technician sees | source | op types | renders at | printed on today's traveler? |
|---|---|---|---|---|
| Tabs: Details, Model (only with a model), Notes with message count | see rows below | Assembly | AV:2364-2391 | no |
| Animated 3D step playback (default view for a synced step): assembled-so-far model, incoming part motion, planner camera | `jobOperation.assemblyInstructionId` → `assemblyInstruction.modelUpload.glbPath/graphPath`; `assemblyInstructionStep` (motion, camera, orientation, componentNodeIds, hiddenComponentNodeIds, durationSeconds, warnings) (ops.svc:962-999); matched by `jobOperationStep.assemblyInstructionStepId` (AV:1202-1213) | Assembly | AV:2416-2450; packages/viewer/src/AssemblyPlayer.tsx:229 | no |
| Player chrome: prev/play/next, timeline, "m:ss / m:ss", instruction step "n / N", Build / Focus / Full visibility buttons, "Free camera — click for auto" | computed in player | Assembly | AssemblyPlayer.tsx:828-958, 760-784, 2870-2884 | no |
| Player overlay: "Sub-Assembly {n} · {title} — shown on its own" and "Uses {n} · {title}" | header step `title`, sub-assembly plan (AV:1249-1268) | Assembly | AssemblyPlayer.tsx:749-759 (only while isolating a sub-assembly) | no |
| Instruction step title + instruction text caption | `assemblyInstructionStep.title`, `instructionText` | Assembly | hidden: AV:2444 `hideCaption` (AssemblyPlayer.tsx:959-973 not rendered) | no; loaded, not shown in MES |
| Fastener callout (spec, count, torque Nm, tool) | `assemblyInstructionStep.fastener` | Assembly | loaded (ops.svc:986-988, AV:320) but no render site in AssemblyPlayer or AV | no; not shown in MES either |
| Step image slide, large, tap for full screen | `jobOperationStepSlide.imagePath` sorted by `sortOrder` (AV:1147-1149, 1180-1184) | Assembly | AV:2479-2527 | no (traveler drops slides) |
| 3D model slide (interactive viewer), or "Model unavailable" | `jobOperationStepSlide.modelUploadId` → `modelUpload.glbPath` / `optimizedModelPath` / `modelPath` (getModelUploadsByIds, ops.svc:942-952; route:225-238, 461-463) | Assembly | AV:2451-2478 | no |
| Slide caption under the media | `jobOperationStepSlide.caption` | Assembly | AV:2530-2534; also slot tooltip AV:2565 | no |
| Numbered annotation pins on an image slide; tap shows tool name and/or label in a bar; "Hide pins"/"Show pins" | `jobOperationStepSlide.annotations` (x, y, label, color, toolId); tool name from `jobOperationTool.item.name` of this step (AV:1309-1312) | Assembly | AV:446-536, 2489-2495, 2504-2523 | no |
| Slide strip: "3D" playback slot, one thumbnail per slide, "3D" tag on model slides | slide imagePath / modelUpload.thumbnailPath | Assembly | AV:2538-2591 | no |
| Finished-item image (only when the step has no playback and no slides, or no steps) | item.thumbnailPath, else modelUpload.thumbnailPath (getThumbnailPathByItemId, ops.svc:2447-2475) | Assembly | AV:1186, 1191-1196, 2479-2488 | yes (same source, item thumbnail in details box) |
| Full-screen image viewer: image, pins (pin label and tool name only as a hover title), caption or zoom hint | same as slide | Assembly | AV:3196-3203; packages/react/src/ImageZoomViewer.tsx:232-264 | no |
| Model tab: 3D model of the operation's item; Measurements panel W / H / L, Area, Volume with mm/in toggle; download GLB; reset view. No PMI (no pmiUrl passed) | RPC `itemModelPath` (modelUpload.modelPath of the item), fallback `jobs.modelPath` (route:457-460); optimized GLB path derived (AV:209-219) | Assembly | AV:2393-2402; packages/viewer/src/ModelPreview.tsx:415-437, 455-496, 581-680 | no |
| Notes tab: operation chat messages | `jobOperationNote` for this operation (apps/mes/app/components/JobOperation/components/Chat.tsx:56-60) | Assembly (shared OperationChat) | AV:2403-2409 | no (traveler prints job.notes, a different field) |

#### Current step (Details tab)

| what the technician sees | source | op types | renders at | printed on today's traveler? |
|---|---|---|---|---|
| Step number circle | position in sorted steps | Assembly | AV:2600-2602 | partly: order printed (showWorkInstructions only), no number |
| "Done" (green) or "Out of spec" (red) badge | record at this unit index; min/max or Inspection false (AV:996-1013) | Assembly | AV:2603-2608 | no (run-time) |
| Step type badge (Task, Measurement, ...) | `jobOperationStep.type` | Assembly | AV:2609-2613 | no |
| Recorded value badge (green, red when out of spec) | `jobOperationStepRecord` value / numericValue / booleanValue / userValue / file count (recordedStepValue, AV:258-275) | Assembly | AV:2617-2624 | no (run-time) |
| Step name (or "Step n") | `jobOperationStep.name` | Assembly | AV:2626-2628 | partly: only with showWorkInstructions = true |
| Step description, rich text incl. embedded images | `jobOperationStep.description` (shown if text other than "{}" or images, AV:1134-1141) | Assembly | AV:2629-2648 via WorkInstruction (apps/mes/app/components/JobOperation/components/WorkInstruction.tsx:69-88) | partly: only with showWorkInstructions; images, tables, mentions and other nodes dropped by the PDF converter |
| @part mentions in the description: tap opens a card with part picture, type pill, Serial/Batch pill, name, number, Required / Issued / Bin, progress bar, or "Not a material on this job."; Issue / Scrap / Request buttons | mention attrs; items list; materials passed = all job make method materials (`allMaterials`, AV:2632); Required = estimatedQuantity ?? quantity | Assembly (shared PartMentions) | AV:2630-2647; WorkInstruction.tsx:90-151, 194-337 | no (mentions dropped) |
| Inspection result panel for result steps (positions, verdicts) | `jobOperationStep.inspectionSpec`, `jobOperationStepResult` (unitIndex, position, attempt, verdict) | Assembly (shared InspectionResultPanel) | AV:2651-2656 (activeStep = shownIndex ?? activeIndex); apps/mes/app/components/JobOperation/components/InspectionResults.tsx:139 | no |
| "No steps defined for this operation." | no `jobOperationStep` rows | Assembly | AV:2658-2662 | n/a |
| NCR containment steps: Inspection steps named "{action type} - {NCR number}" created when the page opens | `nonConformanceActionTask` via RPC above; inserted into `jobOperationStep` (AV:704-782, name at AV:751) | Assembly | rendered as ordinary steps | partly: printed only if created before printing and showWorkInstructions = true |

#### Step types handled (procedureStepType)

Enum values: Value, Measurement, Checkbox, Timestamp, Person, List, File, Task, Inspection (packages/database/src/types.ts:119019-119028). Assembly shows one step at a time; Task gets "Mark done", every other type gets "Record", which opens the shared RecordModal (apps/mes/app/components/JobOperation/components/Step.tsx:667) at AV:3667-3675. Value shown after recording comes from recordedStepValue (AV:258-275), not Step.tsx PreviewStepRecord (Step.tsx:578-665).

| type | Assembly action | value shown after recording (AV:2617-2624) | differs from Step.tsx (Process view) |
|---|---|---|---|
| Task | "Mark done" posts booleanValue true (AV:3543-3550, 3625-3646) | "Yes"; done box reads "Recorded" (AV:3576-3578). A Task recorded by "Complete all steps" has no value: no badge, box reads "Completed" | Process shows "Completed" with a check |
| Checkbox | Record → RecordModal | "Yes" / "No" | same |
| Value | Record → RecordModal | raw text | same |
| List | Record → RecordModal (options from listValues only there) | raw text | same |
| Measurement | Record → RecordModal (limits shown only as the input's helper text, Step.tsx:1011) | "{numericValue} {unitOfMeasureCode}", unformatted; red + "Out of spec" outside min/max | Process shows "Must be between {min} and {max} {unit}" under the step name (Step.tsx:254-256) and a locale-formatted number; Assembly step page never shows min/max |
| Timestamp | Record → RecordModal | raw ISO string from record.value | Process formats it as an absolute date-time (Step.tsx:630-634) |
| Person | Record → RecordModal | `userValue`, which is the person's id, not a name | Process resolves the id to the employee name (Step.tsx:636-640) |
| File | Record → RecordModal | file name (last path segment); not a link, the file cannot be opened from this view | Process shows a paperclip icon |
| Inspection | Record → RecordModal (photo sequence, references) | "{n} photos" when photos exist, else Yes/No; red when booleanValue false. Result steps (inspectionSpec records results): inline InspectionResultPanel and a "Results" button once done (AV:3580-3593) | Process shows camera icon + count and a checkbox; result steps show InspectionResultChips |

Never shown on the Assembly step page: `required`, `fileTypes`, `listValues`, `minValue`/`maxValue`, `photoCaptures`, who recorded (`createdBy`, used only to enable Undo, AV:3529, 3601-3603) and when (`createdAt`).

#### Right sidebar: parts, tools, NCRs, parameters

| what the technician sees | source | op types | renders at | printed on today's traveler? |
|---|---|---|---|---|
| Parts list: only parts linked to the current step, plus on step 1 the parts with no step link that belong to this operation or to no operation; linked first, then by item type, then by bin | `jobMaterialWithMakeMethodId` (view: packages/database/supabase/migrations/20260811123619_widen-sales-production-scale.sql:535-547) for the make method, plus kit components (ops.svc:1503-1542); `jobMaterialStep` links and per-step quantity (ops.svc:1593-1640); filter AV:834-861 | Assembly | AV:2675-2742 | partly: only with includeMaterialsOnTraveler = true (default false); traveler lists every material of the make method, not per step |
| Part issue status icon: Issued / Partially issued / Not issued | per-unit issued vs required (getIssuedForUnit, AV:3280-3307); untracked parts flip to issued when their owning step is recorded (AV:1069-1084) | Assembly | AV:3355-3370, 3414-3417 | no (run-time) |
| Part description | `jobMaterial.description` | Assembly | AV:3420-3422 | yes (when materials printed) |
| Part number with revision | view `itemReadableId` (= item.readableIdWithRevision) | Assembly | AV:3423-3425 | yes (when materials printed) |
| Method badge: Kit / Subassembly / Buy / ... (not for Pull from Inventory) | `jobMaterial.methodType`, `kit` | Assembly (shared MaterialSource) | AV:3429; apps/mes/app/components/JobOperation/components/Materials.tsx:374-436 | no |
| Location badges: bins holding stock now, "WIP" for made-here parts, or "Location not known"; non-nettable badge | RPC `get_job_issue_bins` (live bins, ops.svc:1554-1591), fallback view `storageUnitName`; `storageUnit.effectiveNettable` | Assembly (shared MaterialSource) | AV:3429; Materials.tsx:398-436 | no |
| "Short: {available} of {needed}" / "Out of stock" | stock shortage from live bins vs requirement (materialStockShortages, ops.svc:1584-1590) | Assembly (shared ShortStockBadge) | AV:3430; Materials.tsx:296-327 | no (run-time) |
| "Added" (part issued from the floor, not on the BOM) | required quantity 0 | Assembly | AV:3432-3436 | no |
| Serial / Batch tracking icons | `jobMaterial.requiresSerialTracking` / `requiresBatchTracking` | Assembly | AV:3437-3446 | no |
| "Requires Scan" | tracked part not fully issued for this unit | Assembly | AV:3447-3451 | no |
| Quantity: "×{required}" or "{issued}/{required}" (green check when done). Required is the per-unit BOM quantity or this step's share; no unit of measure | `jobMaterial.quantity` (or `jobMaterialStep.quantity` for untracked split lines, AV:1064-1088); issued: `quantityIssued`, per unit for tracked parents from tracked inputs (ops.svc:1737-1829) | Assembly | AV:3454-3469 | partly: traveler prints quantity + UoM per make method (job-level line), not per unit or per step; issued is run-time only |
| Ring highlight when the part is used on the current step | `jobMaterialStep` | Assembly | AV:3372-3373, 3392 | no |
| Scrap segment on Pull from Inventory parts | `methodType` | Assembly | AV:2717-2722, 3471-3484 | no (action) |
| "No materials assigned" + Scrap parts button | empty filtered list | Assembly | AV:2727-2741 | n/a |
| Issue another material (+) button | action | Assembly | AV:2678-2691 | no |
| Tools list, current step's tools plus tools with no step link: name, part number, "×{quantity}", pin numbers on the current slide that point at the tool | `jobOperationTool.quantity`, `item:toolId(id, name, readableId)`, `jobOperationToolStep` (getToolsByOperationId, ops.svc:1965-2030; filter AV:867-871); pins AV:1313-1319 | Assembly | AV:2744-2797 | no (loaded by the traveler service, not printed) |
| Open NCRs: NCR number, red dot (open) or green (Closed) | `nonConformanceJobOperation` → `nonConformance.nonConformanceId`, `status` (ops.svc:2032-2042); `priority` loaded, not shown | Assembly | AV:2799-2815 | no |
| Parameters: key and value (operation level, same on every step) | `jobOperationParameter.key`, `value` (ops.svc:927-930) | Assembly | AV:2817-2831 | no (loaded by the traveler service, not printed) |
| "Scan {n} part(s) to complete this step" | tracked parts on this step not fully issued | Assembly | AV:2838-2845 | no (run-time) |
| Step action: "Mark done" / "Record"; when done "Recorded"/"Completed" with Undo (tooltip "Only the operator who recorded this can undo it") | see step types | Assembly | AV:2852-2863, 3491-3678 | partly: traveler prints an empty checkbox per step (showWorkInstructions only) |

#### Phone bottom bar, actions sheet and dialogs

Reused components from apps/mes/app/components/JobOperation/components/ are listed by call site; their internals are covered in the Process section. Only Assembly-specific props are described.

| what the technician sees | source | op types | renders at | printed on today's traveler? |
|---|---|---|---|---|
| Phone bottom bar: "Select a unit" or "Complete" | workUnit.canPick | Assembly | AV:2888-2915 | no |
| More actions sheet: Scrap, Rework, Mark as Done, Maintenance (work center not blocked), Quality Issue, Scrap parts, Need material, Complete all steps (managers) | permissions, work center `isBlocked` (`workCentersWithBlockingStatus`, ops.svc:2477-2490) | Assembly | AV:3053-3143 | no |
| "Complete all steps?" dialog: "{n} remaining step(s) ... for Unit {n}" | counts | Assembly | AV:3145-3194 | no |
| Issue material dialog (IssueMaterialModal) | Assembly props: allowPrefill=false (never pre-selects the pick), issuePerUnit, jobOperationStepId = current step, unitNumber = unit index + 1, parentId = unit on screen, parentOnHold, expiredEntityPolicy from companySettings.inventoryShelfLife (route:343-346), trackedInputs | Assembly (shared) | AV:2917-2948; IssueMaterialModal.tsx:157 | no |
| Quality issue dialog (QualityIssueModal) | trackedEntityId = unit on screen when tracked | Assembly (shared) | AV:2950-2955 | no |
| Scrap parts dialog (useScrapParts) | opened for one material (MaterialRow, part mention) or all | Assembly (shared) | AV:597, 2957; ScrapPartsModal.tsx:124 | no |
| Need material dialog (NeedMaterialModal) | unitId; preset item from a part mention | Assembly (shared) | AV:2958-2964 | no |
| Complete dialog (QuantityModal type complete): "Log completed for {serial}", tracked-material warnings | materials, allStepsRecorded, isFirstOpenOperation, requireTrackedMaterialsIssued (companySettings, route:348-349), serial readableId | Assembly (shared) | AV:2966-2985 (not mounted while writesBlocked) | no |
| Scrap dialog (QuantityModal type scrap): "Scrapping serial {serial}" | serial readableId | Assembly (shared) | AV:2987-3002 | no |
| Mark as Done dialog (QuantityModal type finish): "Steps are missing" when not all recorded | allStepsRecorded | Assembly (shared) | AV:3004-3019; QuantityModal.tsx:340-347 | no |
| Rework dialog (ReworkModal) | unitHolds, trackedEntities | Assembly (shared) | AV:3021-3033 | no |
| Maintenance dispatch dialog | work center id, name | Assembly (shared) | AV:3035-3041 | no |
| Unit picker (SerialSelectorModal): open units and on-hold units with their issues | workUnit.openUnits / onHoldUnits, unitHolds | Assembly (shared) | AV:3043-3051 | no |
| Kanban barcode scan completes the unit/operation | `kanban.completedBarcodeOverride` (getKanbanByJobId, ops.svc:1873-1879) | Assembly | AV:641-662 | no (scan behaviour; traveler prints its own Complete QR) |
| Item sticker scan opens the issue dialog on that part, or toast "This job does not use that part" | item code vs job materials | Assembly | AV:1964-1979 | no |

#### Loaded but not shown in the Assembly view

These fields reach the page but no Assembly render site uses them. Some are printed on the traveler, so the traveler shows more than this screen for them.

- Operation work instruction (`jobOperation.workInstruction`, RPC column): no render site in AV; the traveler prints it when showWorkInstructions = true.
- Job: everything in `jobs` except `itemReadableIdWithRevision` and `modelPath` (customer name, sales order, start/due dates, job quantity, job notes, custom fields). The traveler prints customer, SO, start, due, notes.
- RPC: `jobDueDate`, `operationDueDate`, `projectedCompletionAt`, `targetQuantity`, `quantityReworked`, `quantityScrapped`, `itemUnitOfMeasure`, `itemModelName`, `processId`, raw `setupTime/Unit`, `laborTime/Unit`, `machineTime/Unit`.
- Work center name: loaded (route:417-423), shown only inside the Maintenance dialog.
- Materials: `unitOfMeasureCode`, `estimatedQuantity` (job total), `hasExpiredConsumed`, `replacementRequested`, picked quantities (`quantityPicked`, `pickedByItem`), `isKitComponent`/`kitParentId`. The Process view's materials table shows several of these (Materials.tsx:228-372); AV's MaterialRow does not.
- Steps: `required`, `fileTypes`, `listValues`, `minValue`/`maxValue`, `photoCaptures` (RecordModal only); record `createdBy`/`createdAt`; `jobOperationStepRecordFile` paths (count only).
- Slides: `jobOperationStepSlide.size`.
- Playback: `assemblyInstructionStep.instructionText` (caption hidden), `fastener`.
- NCRs: `nonConformance.priority`; containment `assignee`.
- Job files: the route loads no job, item or opportunity-line files; the Assembly view has no Files tab.
- No BOM tree or job DAG component is imported; sub-assembly structure appears only through the instruction playback grouping.

### 1.4 Inspection operations (`/x/inspection/:operationId`) and inspection result steps

Loader: `apps/mes/app/routes/x+/inspection.$operationId.tsx`. View: `apps/mes/app/components/Inspection/InspectionView.tsx`, laid out by `InspectionLotLayout.tsx`, with state from `useInspectionLotState.ts`. Only operations whose `jobOperation.operationType = 'Inspection'` render here; any other type redirects to the operation route (inspection.$operationId.tsx:148-152; utils/operationView.ts:30-42).

Structural facts that decide parity:

- The view loads no procedure steps, operation parameters, tools, operation work instruction, operation or item files, materials, job notes, NCR actions or item 3D model. The loader reads only the lot, its plan and its units (inspection.$operationId.tsx:216-262). On an Inspection operation the technician sees the inspection plan, not the operation's steps.
- The inspection lot (lot number, lot size, sample sizes, Ac/Re, code letter, plan snapshot) is created on the first MES open of the operation, not at job release (`getOrCreateJobOperationInspection`, packages/database/src/quality.ts:974-1130; called at inspection.$operationId.tsx:158-168). Lot size is a snapshot of `jobOperation.operationQuantity ?? job.quantity` at that moment (quality.ts:1041-1044). A traveler printed before that first open has no lot row to read; everything except the lot number could be derived from `jobOperation.inspectionDocumentId` and `operationQuantity` with `resolveLotSamplingPlans` (packages/database/src/quality-sampling.ts:54-125).
- The plan is `inspectionDocument` (an inspection plan) linked by `jobOperation.inspectionDocumentId` (migration 20260721022847_operation-instruction-sources.sql:52). Its features are read live, so features added after lot creation get plan rows on the next open (quality-sampling.ts:159-260).
- Today's traveler prints nothing from any inspection table. For an Inspection operation it prints only what it prints for every operation: sequence, `operation.description`, expected Setup / Labor / Machine times, timer and Complete QR codes, and (template option) procedure steps and `operation.workInstruction`, which the MES inspection view does not show.

#### Header and lot identity

| What the technician sees | Source | Op types | Renders | Printed on today's traveler? |
|---|---|---|---|---|
| Lot number as page title (e.g. INS000123); phones: app bar title | `inspection.inspectionId` (sequence "inspection", quality.ts:1053) | Inspection | InspectionLotLayout.tsx:86-88; InspectionView.tsx:401-404 (phone) | no: lot does not exist until first MES open |
| Lot status badge: Pending / In Progress / Passed / Failed / Partial / Cancelled (green / red / yellow / grey) | `inspection.status` | Inspection | InspectionLotLayout.tsx:89-91 (lg+), 134-136 (below lg); labels useInspectionLotState.ts:292-299 | no (run-time only) |
| Item id with revision (make method item, so a sub-assembly op shows the sub-assembly) | `inspection.itemReadableId` = `item.readableIdWithRevision` at lot creation (quality.ts:1031, 1068); fallback `job.itemReadableIdWithRevision` | Inspection | InspectionView.tsx:434; InspectionLotLayout.tsx:92-95 (xl+ only) | partly: Part ID prints `job.itemReadableIdWithRevision` on every page (vars.ts:47-49), so a sub-assembly page prints the top-level part id |
| Operation description | `jobOperation.description` via RPC `get_job_operation_by_id` (20260818031629_dual-dates.sql) | Inspection | InspectionView.tsx:435; InspectionLotLayout.tsx:96-103 (xl+ only) | yes (operation row) |
| "Rework" or "Correction: {name}" badge | `jobOperation.reworkId`; `jobCorrection.name` via `rework.jobCorrectionId` (operations.service.ts:2170-2190) | Inspection | InspectionView.tsx:436-440; ReworkBadge.tsx; InspectionLotLayout.tsx:104 (header hidden on phones) | no |
| Company logo | `company.logoLightIcon / logoDarkIcon` | Inspection | InspectionLotLayout.tsx:74-82 | yes (header logo) |
| Phone app bar subtitle and back link: the page the technician came from (Schedule, Inspections, Job …) | `?from` search param (utils/origin.tsx:54-66) | Inspection | InspectionView.tsx:401-404 | n/a (navigation) |
| Not shown anywhere in the view: job number, customer, due date, deadline, item name, work center name, operation status, operation due date, quantities planned | RPC returns `jobReadableId`, `jobDueDate`, `jobDeadlineType`, `itemDescription`, `operationStatus`, `operationDueDate` (20260818031629_dual-dates.sql) but InspectionView never renders them; job number appears only in the browser tab title fallback (inspection.$operationId.tsx:73-80) and on the Inspections queue card | Inspection | n/a | n/a (MES does not show them on this view) |

#### Lot meta bar (sampling line under the header)

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| "{inspected} / {sample size} inspected" | inspected = samples with status Passed or Failed (useInspectionLotState.ts:201-207); sample size `inspection.sampleSize` = max per-feature n, else lot plan n (quality.ts:1076-1079) | Inspection | InspectionLotLayout.tsx:138-139 | no. Sample size is plan-derived and printable in principle; inspected count is run-time |
| "Ac {n} · Re {n}" | `inspection.acceptanceNumber`, `inspection.rejectionNumber` (lot plan snapshot, quality.ts:1080-1081) | Inspection | InspectionLotLayout.tsx:140-141 | no |
| Code letter (e.g. "· F") | `inspection.codeLetter` (AQL table letter, quality.ts:1085) | Inspection | InspectionLotLayout.tsx:142 | no |
| Plan summary: "AQL {aql} · Lvl {level} · {Normal/Tightened/Reduced}" or "All" / "First" / "Percentage" | `inspection.samplingPlanType`, `aql`, `inspectionLevel`, `severity` (from `inspectionDocument.sampling*` default, else All; quality-sampling.ts:70-96) | Inspection | useInspectionLotState.ts:308-322; InspectionLotLayout.tsx:144-146 | no |
| "Lot {n}" | `inspection.lotSize` = floor(`operationQuantity ?? job.quantity`), min 1, snapshot at first open (quality.ts:1041-1044) | Inspection | InspectionLotLayout.tsx:147-149 | partly: traveler prints first operation's target quantity / job quantity, not this operation's quantity |
| Inspection plan name | `inspectionDocument.name ?? fileName ?? "Untitled Diagram"` (quality.service.ts:145-147) | Inspection | InspectionLotLayout.tsx:150-154 | no |
| "Completed {n} · Scrap {n} · Rework {n}" | sum of `productionQuantity.quantity` by type for the operation (inspection.$operationId.tsx:268-276) | Inspection | InspectionView.tsx:556-560 | no (run-time only) |
| Not shown: sampling standard (ANSI Z1.4 etc.), lot notes, assignee, per-feature code letter, per-feature sampling rule | `inspection.samplingStandard`, `inspection.notes` (ManualInspectionView.tsx:273 shows notes for receipt/manual lots only), `inspectionSamplingPlan.codeLetter`, `inspectionFeature.sampling*` | Inspection | n/a | n/a |

#### Inspection plan: characteristics (definition data, matrix headers)

Characteristics are the plan rows of the lot whose feature still exists, sorted by page number then label (InspectionMeasurementMatrix.tsx:205-218).

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| Tab label "Characteristics ({count})", or "Result" with no plan features | count of live `inspectionSamplingPlan` rows | Inspection | InspectionMeasurementMatrix.tsx:1333-1335, 1343-1353 | no |
| Characteristic label in a square chip (the balloon number) | `inspectionFeature.label` | Inspection | InspectionMeasurementMatrix.tsx:1426-1430 | no |
| Characteristic description (2 lines max), "—" when empty | `inspectionFeature.description` | Inspection | InspectionMeasurementMatrix.tsx:1432-1437 | no |
| Numeric characteristic: limits "9.90 – 10.10 mm" | computed: nominal − abs(tol−) to nominal + abs(tol+), rounded to the spec's own decimals (packages/database/src/inspection-verdict.ts:124-143); `formatToleranceLimits` (packages/utils/src/inspection-entry.ts:65-71); fields `nominalValue`, `tolerancePlus`, `toleranceMinus`, `unit` | Inspection | InspectionMeasurementMatrix.tsx:251-260, 1438-1442 | no |
| Nominal and ± tolerances as written ("10 +0.1/−0.1 mm"): shown in the matrix only for non-numeric characteristics; for numeric ones only in the Reject / Partial window | `formatSpecLabel` (inspection-entry.ts:76-91) over `nominalValue`, `tolerancePlus`, `toleranceMinus`, `unit` | Inspection | InspectionMeasurementMatrix.tsx:1440 (when limits are null); DispositionModal.tsx:296 | no |
| Characteristic kind, shown as the cell control: number box (type Measurement with a numeric nominal) or Pass / Fail buttons (anything else, incl. GD&T text) | `inspectionFeature.type` (procedureStepType) + `parseSpecNumber(nominalValue)` | Inspection | InspectionMeasurementMatrix.tsx:248-250, 1296-1322 | no |
| Required sample count per characteristic: "{recorded} of {n}" badge (green when complete within Ac) | `inspectionSamplingPlan.sampleSize`; per-feature Ac `acceptanceNumber` drives the colour only | Inspection | InspectionMeasurementMatrix.tsx:1222-1242 | no. n is plan-derived; recorded count is run-time |
| Required gauge type, as the gauge cell placeholder | `inspectionFeature.gaugeTypeId` → `gaugeType.name` | Inspection | InspectionGaugePicker.tsx:95, 125-128 | no |
| Single "Overall result" row (no plan, or a plan with no characteristics) | synthetic row; uses lot Ac/Re and `maxSampleSize` | Inspection | InspectionMeasurementMatrix.tsx:222-238 | no |
| Active characteristic highlight (tap a row, column or balloon) | UI state | Inspection | InspectionMeasurementMatrix.tsx:1469-1502, 1589-1625 | n/a |
| Not shown: per-characteristic Ac/Re numbers, code letter, sampling rule, page number, PMI item id | `inspectionSamplingPlan.acceptanceNumber/rejectionNumber/codeLetter`, `inspectionFeature.sampling*`, `pageNumber`, `pmiItemId` | Inspection | n/a | n/a |

#### Measurement matrix (sample columns and recorded results)

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| Layout toggle "By characteristic" / "By part" (default: by part when samples outnumber characteristics; choice kept per browser) | localStorage `carbon:inspection-grid-layout`; `defaultInspectionGridLayout` (inspection-entry.ts:40-48) | Inspection | InspectionMeasurementMatrix.tsx:359-393, 1367-1384 | n/a |
| Sample column / row labels: "1, 2, 3 …" (non-serial) or serial number (serial lots), "Removed" for a deleted unit | position index; `inspectionSample.trackedEntity.readableId`, else first 8 chars of `trackedEntityId` | Inspection | InspectionMeasurementMatrix.tsx:1101-1115, 1575-1584, 1542-1549 | no. Non-serial labels and column count are derivable; serial labels are run-time (scanned) |
| Number of sample columns: serial = sampled units; non-serial = max(n, used + 1 spare), capped at lot size | computed (InspectionMeasurementMatrix.tsx:349-354) | Inspection | InspectionMeasurementMatrix.tsx:349-354 | no |
| Reading per cell (number), red fill when out of tolerance, ↑ / ↓ marker for above / below | `inspectionMeasurement.value`, `.status`; client preview `valuateMeasurement` / `measurementDeviation` (inspection-verdict.ts:40-60, 146-156) | Inspection | InspectionMeasurementMatrix.tsx:1673-1783 (marker 1768-1775, fill 168-172) | no (run-time only) |
| Pass / Fail per cell for attribute characteristics; read-only lots show "✓ Pass" / "✗ Fail" / "—" | `inspectionMeasurement.status` (feature rows) or `inspectionSample.status` ("Overall result" row) | Inspection | InspectionMeasurementMatrix.tsx:1785-1870 | no (run-time only) |
| Removed serial position: grey "—" cell | sample missing for a placed position | Inspection | InspectionMeasurementMatrix.tsx:1267-1276 | no |
| Sample status dot per part (green / red / grey), By part layout | `inspectionSample.status` | Inspection | InspectionMeasurementMatrix.tsx:1529-1541 | no (run-time only) |
| "{n} failed" badge per characteristic and in the toolbar | count of Failed cells | Inspection | InspectionMeasurementMatrix.tsx:1235-1239, 1355-1359 | no (run-time only) |
| "Saving {done}/{total}" during bulk paste or Pass all | client state | Inspection | InspectionMeasurementMatrix.tsx:1360-1364 | no |
| "Pass all empty cells" button per attribute characteristic | client action | Inspection | InspectionMeasurementMatrix.tsx:1206-1220 | n/a |
| Empty states: "Scan a tracked entity to add the first sample column." / "No samples required." | serial lot with no samples / zero columns | Inspection | InspectionMeasurementMatrix.tsx:1411-1422 | n/a |
| Toast "This is a pass / fail check. Press P or F." | keyboard entry on attribute cell | Inspection | InspectionMeasurementMatrix.tsx:1137-1143 | n/a |
| Not shown: who recorded a reading or sample and when, measurement notes, sample notes | `inspectionMeasurement.inspectedBy/inspectedAt/notes`, `inspectionSample.inspectedBy/inspectedAt/notes` (loaded with `*`, never rendered) | Inspection | n/a | n/a |

#### Gauges

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| Gauge column ("Gauge" header; under the characteristic on phones and in By part layout) | — | Inspection | InspectionMeasurementMatrix.tsx:1570-1574, 1627-1644, 1504-1514 | no |
| Recorded gauge id per characteristic, with red triangle when out of calibration, "(Inactive)", or "Unknown gauge" | `inspectionSamplingPlan.gaugeId` → `gauges` view `gaugeId`, `gaugeStatus`, `gaugeCalibrationStatusWithDueDate` (quality.service.ts:54-83) | Inspection | InspectionGaugePicker.tsx:98-124, 131-137 | no (run-time only) |
| Gauge popover: search box ("Search {gauge type}..."), "Recently used" group (up to 10 used at this work center), "All gauges", each with gauge id, description, "Out of calibration" tag, tick on the current one; "Clear gauge" | Active `gauges` filtered by `inspectionFeature.gaugeTypeId`; recent ids from `getRecentInspectionGauges` (quality.ts:900-965) | Inspection | InspectionGaugePicker.tsx:139-239 | no |
| Not shown: gauge calibration due date, gauge location | `gauges` view | Inspection | n/a | n/a |

#### Plan parameters and plan instructions (tabs)

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| Tabs "Characteristics (n) / Parameters / Instructions" (only when the lot has a plan) | `inspection.inspectionDocumentId` not null | Inspection | InspectionLotLayout.tsx:256; InspectionMeasurementMatrix.tsx:1343-1349; packages/react/src/InspectionPlanPanes.tsx:34-60 | no |
| Plan parameters: key / value list (e.g. "Ambient temp" / "20 ±2 °C"), or "This inspection plan has no parameters." | `inspectionDocumentParameter.key`, `.value`, ordered by `sortOrder` (quality.service.ts:131-136) | Inspection | InspectionMeasurementMatrix.tsx:1402-1409; InspectionPlanPanes.tsx:87-141 | no: these are not `jobOperationParameter`; the traveler never prints either |
| Plan work instructions (rich text, images fit to screen), or "This inspection plan has no work instructions." | `inspectionDocument.workInstruction` (Tiptap JSON, rendered with `generateHTML`) | Inspection | InspectionMeasurementMatrix.tsx:1390-1400; InspectionPlanPanes.tsx:147-178 | no: traveler prints `jobOperation.workInstruction` (optional), never the plan's |

#### Drawing, balloons and PMI model

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| Drawing PDF page | `inspectionDocument.storagePath` → `/file/preview/private/{path}` (quality.service.ts:143-152) | Inspection | InspectionLotLayout.tsx:322-327; InspectionDrawingPane.tsx:138-156 | no |
| "Page {n} of {total}" with previous / next | PDF page count | Inspection | InspectionDrawingPane.tsx:107-131 | no |
| Balloons: numbered circle at the balloon point, leader line to the feature region, active balloon filled orange; tap selects the characteristic | `balloon.pageNumber`, `xCoordinate`, `yCoordinate`, `regionX/Y/Width/Height`; label = `inspectionFeature.label`; only balloons of live lot features (useInspectionLotState.ts:269-290) | Inspection | InspectionDrawingPane.tsx:159-243 | no |
| 3D model with PMI annotations instead of a PDF (plans made from PMI); selecting a characteristic selects its PMI item and back | `inspectionDocument.modelUploadId`, `modelUpload.modelPath`; `inspectionFeature.pmiItemId` | Inspection | InspectionLotLayout.tsx:311-320; packages/viewer/src/ModelUploadPreview.tsx | no |
| Hide / Show drawing; collapse / expand characteristics; drag splitter | localStorage `carbon:inspection-drawing-hidden` | Inspection | InspectionLotLayout.tsx:334-348, 364-390, 401-410 | n/a |
| "No drawing available" | `pdfUrl === ""`; unreachable in practice (an empty path becomes null, quality.service.ts:148) | Inspection | InspectionDrawingPane.tsx:246-250 | n/a |

#### Samples and sample identities (Add Sample window)

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| "Add Sample" button (header lg+, action sheet), primary colour until sample size is reached; window auto-opens on a serial lot with no samples | client state | Inspection | InspectionView.tsx:442-454, 802-811, 330-338 | no |
| Window "Inspect Item" with progress bar "{inspected} / {sample size} · {fails} failures · Ac {n}" (red when fails > Ac) | lot `sampleSize`, `acceptanceNumber`; run-time counts | Inspection | ScanInspectionSample.tsx:120-158 | no |
| Scan tab: input "Scan or enter tracked entity ID, serial, or batch" with ✓ / ✗ match; matched unit serial and id | `trackedEntity.readableId`, `trackedEntity.id` of units not yet sampled | Inspection (serial lots) | ScanInspectionSample.tsx:172-209 | no: traveler prints at most one tracked entity id, no per-unit list |
| Select tab: list of remaining units (serial + id), sorted by serial; "No remaining entities to inspect." | units of the make method (`getTrackedEntitiesForOperation`, packages/lib/src/production/work-unit-resolve.ts:430-435) minus sampled ones | Inspection (serial lots) | ScanInspectionSample.tsx:211-256 | no |
| Notes field (write-only; stored notes are never shown again) | `inspectionSample.notes` | Inspection | ScanInspectionSample.tsx:260 | no |
| "Inspect all" serial lots: every unit pre-listed as a Pending sample column (no scanning) | `prefillInspectionSamples` when item tracking is Serial and units (not Consumed/Rejected/Scrapped) ≤ sample size (quality-sampling.ts:314-412) | Inspection | inspection.$operationId.tsx:173-184 | no |

#### Verdict, completion and disposition

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| "Complete ({n} passed)" (or "Complete ({n})" after acceptance; count only below xl) | serial: passed samples not yet posted, unit eligible (`getPostableInspectionUnits`); non-serial: min(passes − linked production qty, remaining) (InspectionView.tsx:282-288) | Inspection | InspectionView.tsx:455-464, 573-585, 856-929 | no (run-time only) |
| Reject / Partial / Accept buttons (labels lg+; phone bottom bar) | gating in useInspectionLotState.ts:229-259; Partial InspectionView.tsx:322-324 | Inspection | InspectionView.tsx:465-505, 586-622 | no |
| "Accept lot?" window: "The lot will be marked Passed and {n} remaining unit(s) will be completed…", plus "{n} sampled failure(s) … will NOT be completed" | remaining = target − complete − reworked (InspectionView.tsx:260-265) or serial candidates (289-295) | Inspection | InspectionView.tsx:931-1044 (text 1004-1017) | no |
| Reject / Partial window summary: lot size, sampled passes and failures; ISO 9001 §8.7 wording when statistically failed; "{n} passed unit(s) will be completed." | `inspection.lotSize`; run-time counts | Inspection | InspectionView.tsx:659-663, 680; DispositionModal.tsx:278-283 | no |
| "Failed characteristics": label (nominal ± tol unit): failed readings | `inspectionFeature.label`, `formatSpecLabel`, failed `inspectionMeasurement.value` ("F" for attribute) | Inspection | InspectionView.tsx:340-358; DispositionModal.tsx:284-304 | no |
| Serial: unit list (serial, "Failed" tag) with Record / Scrap / Rework per unit; "All scrap / All rework / Record only"; "No open units to allocate" | open units at this op (`inspectionEntityEligible`), failed first | Inspection | InspectionView.tsx:299-310; DispositionModal.tsx:306-405 | no |
| Non-serial: Scrap quantity, Rework quantity, "Up to {n} unit(s) can be allocated…" | max = op remaining (Reject) or min(fails, remaining) (Partial) | Inspection | DispositionModal.tsx:407-440 | no |
| Scrap Reason list | scrap reasons (`useScrapReasons`, ScrapReason.tsx:34-51) | Inspection | DispositionModal.tsx:442-444 | no |
| Rework target list: upstream operations (description or process id) and "Correction: {name}"; "Reason for rework" | `getUpstreamOperations`, `getOperationCorrections` (routes/x+/rework-targets.$operationId.tsx:18-27) | Inspection | DispositionModal.tsx:446-474 | no |
| "Open an NCR for MRB disposition" (checked by default on Reject) and Issue Type list; warning "No issue types configured" | `nonConformanceType.name` (quality.service.ts:97-106) | Inspection | DispositionModal.tsx:477-521 | no |
| Result toasts: "Lot accepted / rejected / partially accepted — {n} units completed, {n} scrapped, {n} sent to rework"; "{n} units completed" | action routes | Inspection | routes/x+/inspection-lot.$id.disposition.tsx:445-477; inspection-lot.$id.complete-passed.tsx:165-172, 225-230 | no |
| Not shown: quality issues (NCRs) linked to this lot or job, including the one the Reject just created; who dispositioned and when | `nonConformanceInspection`, `inspection.dispositionedBy/At` (only used to lock the lot) | Inspection | n/a | n/a |

#### Action sheet, timers, banners and shared windows

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| Timers: one per work type with planned time > 0 (Setup / Labor / Machine), else Labor; elapsed clock and running state | planned: `setupTime/laborTime/machineTime` × unit × qty (utils/durations.ts); elapsed: `productionEvent` | Inspection | InspectionView.tsx:361-367, 407-419, 515-527; TimerControl.tsx:99-150 | partly: traveler prints each planned time and start-timer QR codes; elapsed time is run-time |
| Start gate banners: job paused, ability shortfall, step order, maintenance block, one-job-at-a-time, machine busy (only with a Machine timer) | `loadStartGates` (inspection.$operationId.tsx:311-324) | Inspection | InspectionView.tsx:530-534; StartGateBanners.tsx:31-42 | no |
| ⋮ action sheet: Scrap, Rework, Mark as Done, Scrap parts, Quality Issue, Add Sample | — | Inspection | InspectionView.tsx:745-815 | n/a |
| Scrap / Mark as Done quantity windows (shared with the Process view; Mark as Done passes `allStepsRecorded`) | see 1.2 | Inspection | InspectionView.tsx:698-729 | see 1.2 |
| Rework window (shared) | see 1.2 | Inspection | InspectionView.tsx:731-743 | see 1.2 |
| Scrap parts window (shared) | see 1.2 | Inspection | InspectionView.tsx:223, 816 | see 1.2 |
| Quality Issue window: Issue Type, Priority, Description (shared) | `nonConformanceType`; entity = batch entity or the one open serial unit | Inspection | InspectionView.tsx:687-696; QualityIssueModal.tsx:94-136 | no |

#### Inspections queue card (how a lot is reached besides the boards)

Only lots that already exist (opened at least once) and are Pending or In Progress are listed (quality.service.ts:175-190). A job-operation card opens `/x/inspection/:operationId` (inspections.tsx:330-336).

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| Lot number | `inspection.inspectionId` | Inspection | inspections.tsx:266-268 | no |
| Item name (else item id), item id | `item.name`, `inspection.itemReadableId` | Inspection | inspections.tsx:269-285 | partly (item name and Part ID, see header) |
| Status badge Pending / In Progress | `inspection.status` | Inspection | inspections.tsx:272-277 | no |
| Plan name, or "No inspection plan" | `inspectionDocument.name ?? fileName` | Inspection | inspections.tsx:286-294 | no |
| "{job number} · {operation description}" | `inspection.sourceDocumentReadableId` (= `job.jobId`), `jobOperation.description` | Inspection | inspections.tsx:254-260, 295-300 | yes (Job ID and operation description) |
| Work center name, or "No work center" | `jobOperation.workCenterId` → work center name (inspections.tsx:162-165) | Inspection | inspections.tsx:301-310 | no |
| "Lot {n} · {created, relative}" | `inspection.lotSize`, `createdAt` | Inspection | inspections.tsx:311-317 | no |
| Assignee tags | `jobOperation.assignee` (inspections.tsx:166-169) | Inspection | inspections.tsx:319-323 | no |

#### Inspection result steps on Process and Assembly operations (`InspectionResults.tsx`)

A procedure step of type Inspection with an `inspectionSpec` (metrics, files, positions; packages/utils/src/inspection-spec.ts:32-58) records per-position results, from the operator or a device. Mounted in: the Process step list (Step.tsx:258-260 inside `StepsListItem`, used at JobOperation.tsx:2086 on the Details tab and 2797 on the Procedure tab), the record window (Step.tsx:726-732, `RecordModal` mounted at JobOperation.tsx:3347 and AssemblyView.tsx:3609, 3667), and the Assembly stage panel (AssemblyView.tsx:2651-2656). Not on Inspection operations (the lot view loads no steps). Photo-only Inspection steps (photo slots + Pass/Fail) are covered in 1.1 and section 2 (Step.tsx:1064-1116).

| What the technician sees | Source | Op types | Renders | Printed? |
|---|---|---|---|---|
| Position chips per unit (e.g. "H1 H2 H3"), green / red / grey, tooltip "{n} attempts" | `inspectionSpec.positions[].label`; state from latest `jobOperationStepResult.verdict` per position | Process | InspectionResults.tsx:105-130; Step.tsx:258-260 | no: traveler prints step name and description only (option) |
| "Results" button (replaces Record) | — | Process | Step.tsx:268-280 | n/a |
| Results window title = step name; one row per position: label, state (Waiting / Pass / Fail · attempts), failure reason, displayed metrics with value and unit (red when outside limits), images and file links | spec + `getUnitInspectionResults` (packages/lib/src/production/inspection-results.ts:762-808) via routes/api+/inspection-results.ts | Process, Assembly | InspectionResults.tsx:548-712 | no (run-time only, except position labels and metric names) |
| "Results for this step come from the device. To redo a position, fire it again…" | `inspectionSpec.source = 'device'` | Process, Assembly | InspectionResults.tsx:589-596 | no |
| Entry form: Position buttons; one number field per metric "{label} ({unit})" with limits "{min} – {max} {unit}"; file inputs per capture with "*" when required; Pass / Fail; hint ("Choose a position", "Add: …", "Choose Pass or Fail", "Judged against the limits"); Reason (on Fail) | `inspectionSpec.positions`, `.metrics[].label/unit/min/max`, `.files[].label/required/accept` | Process, Assembly | InspectionResults.tsx:826-1032 | no: positions, metric names, units, limits and required files never print |
| Assembly panel: "Results — {passed} of {total} passed", position tiles (×attempts), focused position heading "Attempt {n} · {time} · {source}" or "No result yet", Pass / Fail badge, failure reason alert, displayed images, metric tiles (value, unit, limits, warning icon), file buttons, "Waiting for a result" / "Waiting for the device", "Next: {position}" | spec + `jobOperationStepResult` (+ files) | Assembly | InspectionResults.tsx:139-546 | no (limits and position labels are definition data; the rest run-time) |
| Batch record window: "Passed inspection" switch; photo and result steps are recorded per job instead | `step.type = 'Inspection'`, `photoCaptures`, `inspectionSpec` | Process (batch) | BatchRecordModal.tsx:141-144, 361-370 | no |
| Toast "Result passed" / "Result failed" | routes/x+/inspection-result.tsx:141-150 | Process, Assembly | inspection-result.tsx:141-150 | no |
| Not shown: metrics with `display = false`, files with `display = false` as images (still listed as file links), result `data` payload, `verdictSource` | `inspectionSpec.metrics[].display`, `files[].display`, `jobOperationStepResult.data` | Process, Assembly | InspectionResults.tsx:178-180, 208 | n/a |

`routes/x+/steps.inspection.tsx` renders nothing: it inserts Inspection steps for active NCR action tasks when the Process or Assembly view opens (JobOperation.tsx:693-762; AssemblyView.tsx:613-761). Those steps then show as ordinary Inspection steps (covered in 1.1).

## 2. Step types

Enum `procedureStepType`: Value, Measurement, Checkbox, Timestamp, Person, List, File (packages/database/supabase/migrations/20250216192838_procedures.sql:77), Task (20250407130252_attribute-task.sql), Inspection (20251116210130_visual-check.sql); current list in packages/database/src/types.ts:119019-119028. No other values exist.

Step columns (`jobOperationStep`, types.ts:34736-34761): name, description (rich text JSON), type, sortOrder, required, unitOfMeasureCode, minValue, maxValue, listValues, fileTypes, photoCaptures, inspectionSpec, key, assemblyInstructionStepId, nonConformanceActionId, nonConformanceInvestigationId. Slides: `jobOperationStepSlide` (imagePath, modelUploadId, caption, annotations, size, sortOrder). Step links: `jobMaterialStep` (parts per step, with quantity) and `jobOperationToolStep` (tools per step).

ERP step forms take name, description, type, unit, min, max, list values, photo captures, inspection spec, key and sort order; Measurement requires a unit, List requires values (apps/erp/app/modules/production/production.models.ts:1249-1301; apps/erp/app/modules/shared/shared.models.ts:406-425). Neither form has `required` or `fileTypes`; those arrive by copy (production.service.ts:12703, 24268) or seed data.

### 2a. Fields every step type shows

| Field | Process page (Step.tsx) | Batch scope (BatchOverview.tsx, BatchRecordModal.tsx) | Assembly (AV) | Traveler |
|---|---|---|---|---|
| Name | list row Step.tsx:250-252; record window title "{name} · Set N" Step.tsx:938-948 | BatchOverview.tsx:236; record window title | step heading, "Step {n}" when empty (AV:2626-2628) | yes, only with showWorkInstructions (OperationsBlock.tsx:292-358) |
| Type icon | Step.tsx:245-247 | BatchOverview.tsx:224-232 | step bar and heading | no |
| Order | sortOrder, JobOperation.tsx:2079-2088 | merged by sortOrder, type, name (ops.svc:1317-1384) | step bar segments | yes (sortOrder), with the option |
| Description (rich text: images, tables, mentions, video) | collapsible, open when non-empty, Step.tsx:396-408; again in the record window Step.tsx:987-991 | collapsible, first member's text, BatchOverview.tsx:290-327 | when it has text or images (AV:1139-1141) | partly: with the option, through Note.tsx (drops images, tables, mentions, video) |
| Image slides with caption, tap to zoom, annotation pins (number, colour; hover title "#n · tool · label") | Step.tsx:434-524; packages/react/src/ImageZoomViewer.tsx:232-252 | via StepMedia, BatchOverview.tsx:290-327 | yes, with pin show/hide and tool names for the step's tools | no |
| 3D model slides | not rendered (Step.tsx:428-431) | not rendered | yes, "Model unavailable" when no URL (AV:2472-2477) | no |
| Assembly playback (assemblyInstructionStepId) | no | no | yes, when the instruction model has glb and graph paths (ops.svc:966-998; AV:1206-1213) | no |
| Parts @-mentioned in the description | parts table (thumbnail, name, part number) Step.tsx:460-462, 514, 526-576; mention card WorkInstruction.tsx:90-386 | same parts table through StepMedia (BatchOverview.tsx:320-326) | mention cards with Issue / Scrap / Request (AV:2630-2647) | no (mention nodes dropped) |
| Parts linked to the step (jobMaterialStep), with per-step quantity | no | no | right sidebar per step (AV:836-861, 1039-1084) | no |
| Tools linked to the step (jobOperationToolStep) | no | no | right sidebar per step, unlinked tools on every step (AV:864-871) | no |
| Required flag | no | "Required" badge, BatchOverview.tsx:238-242 | no | no |
| key, fileTypes | never shown in the MES (grep of apps/mes) | no | no | no |
| NCR action origin | name "{action type} - {NCR number}", inserted on page open (JobOperation.tsx:728-735) | as any step | same, AV:704-782 | name only, if printed after the insert and with the option |
| Recorded by and when | Delete offered on own records only (Step.tsx:267-395); author and time not shown | no | no (createdBy only enables Undo, AV:3529, 3601-3603) | no |

### 2b. Per type

"Spec line" in batch scope: "{min} – {max} {unit}", "≥ {min}", "≤ {max}", the list values joined " · ", or the unit alone (BatchOverview.tsx:913-923). Batch record kinds: Measurement number, Value text, List choice, Person choice, File and Inspection file, everything else a tick per job (BatchRecordModal.tsx:43-55, 215-225).

| Type | Definition fields used | Process list row | Process record window | Batch scope | Assembly | Traveler |
|---|---|---|---|---|---|---|
| Value | none beyond name/description | recorded text, Step.tsx:612 | text box, Step.tsx:993 | text per job; spec line shows the unit if one is set | raw text | checkbox, name, description (option) |
| Measurement | unitOfMeasureCode (required), minValue, maxValue | "Must be between {min} and {max} {unit}" / "at least" / "at most" under the name (Step.tsx:136-152, 254-256); recorded number with unit, red when out of limits (Step.tsx:613-629) | number field with unit label and limits helper, Step.tsx:1001-1013 | spec line; number per job, red when out of range | limits only as the record window helper; recorded "{n} {unit}" unformatted, red "Out of spec" | checkbox, name, description; no unit or limits |
| Checkbox | none | "Yes" / "No", Step.tsx:607-611 | switch, Step.tsx:1023 | tick per job, always records true (BatchRecordModal.tsx:225) | "Yes" / "No" | as Value |
| Timestamp | none | formatted date-time, Step.tsx:630-634 | date-time picker prefilled with now, Step.tsx:928-931, 1015 | tick per job, records now (BatchRecordModal.tsx:223-224) | raw ISO string | as Value |
| Person | none (choices are the company's employees) | person name, Step.tsx:636-640 | employee dropdown, Step.tsx:1031 | person per job | the person id, not the name (AV:258-275) | as Value |
| List | listValues (required) | recorded text, Step.tsx:635 | dropdown of listValues, Step.tsx:1040-1050 | spec line lists the values; choice per job | values only inside the record window | as Value; values not printed |
| File | fileTypes (not shown, not enforced: the dropzone takes any file, Step.tsx:1052-1063) | paperclip icon, Step.tsx:641-645 | file dropzone, Step.tsx:1052-1063 | file per job | file name only, not openable | as Value |
| Task | none | "Completed" with check, Step.tsx:601-605; Complete button instead of Record | no window | tick per job | "Mark done", then "Yes" / "Recorded"; "Completed" when set by Complete all steps | as Value |
| Inspection (photo) | photoCaptures.items[] (id, label, required, referenceImagePath), keepFullResolution (packages/utils/src/photo-captures.ts:29-46) | camera icon with photo count and pass checkbox, Step.tsx:646-662 | photo slots: label, Required / Optional, reference image, earlier photos; Pass / Fail; "Take a photo for: …" (Step.tsx:1064-1117; PhotoSequence.tsx:232-294, 517-535, 560-692) | "Passed inspection" switch with file; steps with named photos are recorded per job instead (BatchRecordModal.tsx:141-145, 361-370) | "{n} photos" or Yes / No, red on fail | as Value; slots and reference images not printed |
| Inspection (results) | inspectionSpec: positions[].label, metrics[] (label, unit, min, max, display), files[] (label, required, accept, display), source operator or device (packages/utils/src/inspection-spec.ts:32-58) | position chips per unit with attempt counts, "Results" button (InspectionResults.tsx:105-130; Step.tsx:258-260, 268-280) | entry form: positions, one field per metric "{label} ({unit})" with "{min} – {max} {unit}", file inputs with "*" when required, Pass / Fail, Reason on fail; device steps have no form (InspectionResults.tsx:548-712, 826-1032) | recorded per job | results panel "{passed} of {total} passed", position tiles, metric tiles with limits (InspectionResults.tsx:139-546) | as Value; positions, metrics, limits and required files not printed |

## 3. Run-time only

Values that exist only after work happens or that change while the job runs. A blank traveler needs a place to write them, not a printed value.

### 3a. Process page

- Operation status, "Paused" job, batch status: JobOperation.tsx:1268-1294.
- Relative due text and overdue colour: JobOperation.tsx:1343-1365, 1668-1707.
- Projected completion and "N days behind": JobOperation.tsx:1717-1751 (scheduler output, changes over time).
- Start-gate banners (paused, ability, step order, maintenance, next job, machine busy): StartGateBanners.tsx:33-42.
- Unit hold banner: JobOperation.tsx:1501-1508.
- Time per piece, Completed, Scrapped: JobOperation.tsx:1595-1667.
- Open NCR action notes, and the NCR action steps they create on first open: JobOperation.tsx:693-762, 1854-1890.
- Step progress, record sets "Record N", unit position "k of n", recorded value previews, inspection result chips: JobOperation.tsx:1907-2071; Step.tsx:578-665; InspectionResults.tsx:105-130.
- Correction prompt after a result: Step.tsx:719-725.
- Timer, elapsed meters, quantity meter: JobOperation.tsx:600-616, 930-1009, 2957-2997.
- Job view statuses, quantities and live batch numbers: JobOperationsList.tsx:57-131.
- Board card: conflict reason, next up, live progress, active operators: ItemCard.tsx:175-195, 210-225, 386-396.

### 3b. Materials, batch mode, units, quantity and notes

- Materials Issued column and batch issued line: Materials.tsx:208-221, 589-596, 721-737.
- Short-stock, Replacement requested, Picked, Picked as, Consumed expired badges: Materials.tsx:228-371.
- Live bin badges (stock now): Materials.tsx:393-402.
- Primary (highlighted) Issue button, i.e. what is still owed: Materials.tsx:143-146, 504.
- Issue dialog: lot lists with availability and expiry state, pre-filled lots, "Stock at", Unconsume list, over-issue refusal, toasts: IssueMaterialModal.tsx:276-388, 497-626, 1292-1386, 1593-1607, 1871-1907, 2282-2289.
- Need material "Waiting on" list with created time: NeedMaterialModal.tsx:156-227.
- Pick List menu items (lists exist only once created): JobOperation.tsx:1062-1070.
- Batch: status Released/Completing, Completing banner, batch quantity meter, Completed/Materials issued/Scrapped cards, To run quantities, step "{recorded}/{n} jobs", batch record pre-filled values, "Lot numbers missing", "Retry Completion": JobOperation.tsx:600-618, 1268-1276, 1471-1494; BatchOverview.tsx:412-467, 599-606, 250-290; BatchRecordModal.tsx:59-66, 405-430; BatchCompleteModal.tsx:237-256, 370-372.
- Units: unit list, Scrapped badge, shown-unit check, out-of-scope marks, on-hold badges and hold banner (NCR status, disposition): JobOperation.tsx:2438-2512; SerialSelectorModal.tsx:143-185; UnitHoldBanner.tsx:24-62.
- Traveler page unit status, storage unit, claim options: traveler.$trackedEntityId.tsx:130-303.
- Quantity dialogs: completed/reworked baseline, Total Quantity, unissued tracked material counts, Insufficient quantity, Steps are missing: QuantityModal.tsx:118-136, 258-350, 412-425.
- Rework/correction: chosen units, correction "Used X of Y", attempt limit: ReworkModal.tsx:280-330; CorrectionPrompt.tsx:93-145.
- Scrap parts: issued serials/batches and quantities used, recent reasons: ScrapPartsModal.tsx:36-66, 754-769.
- NCR action steps exist only after the MES page has loaded once: JobOperation.tsx:692-760.
- Notes: every message, author, time: Chat.tsx:178-219.
- Files: the set of files and sizes at view time: JobOperation.tsx:2218-2390.

### 3c. Assembly operations

Values that exist only after work has happened. On a blank traveler these would be fields to fill in.

- Timer button elapsed clock (this operator), AV:2017-2033.
- Progress Setup/Labor/Machine elapsed and running dot, overrun red, AV:3933-3958, 3978-4015.
- Quantity complete / reworked / scrapped bar, AV:2190-2219.
- Steps done count and bar, AV:1775-1781, 2221-2231.
- Step segment colours (done, out of spec), AV:1366-1373.
- Unit row dots (recorded, bad result), "Scrapped", "Not started yet", AV:3768-3849.
- Current unit serial/lot number and entity id, AV:2145-2168, 3814-3838.
- Status row value (operation/job status), AV:2332-2339.
- Done / Out of spec badges and recorded value badge, AV:2603-2624.
- Inspection results (positions, verdicts, attempts), AV:2651-2656.
- Done box "Recorded"/"Completed" and Undo availability (recorder only), AV:3569-3618.
- Part issue status, issued quantity, "Requires Scan", "Added", short stock, live bins, AV:3355-3469.
- "Scan {n} part(s) to complete this step", AV:2838-2845.
- Open NCR status colour, AV:2808-2810.
- Start-gate banners, AV:2112-2116.
- Unit hold banner, AV:2117-2124.
- Containment actions and their notes (depend on open NCRs at view time), AV:2273-2318; containment steps created on open, AV:704-782.
- Notes tab messages and count, AV:2386-2388, 2403-2409.
- Method status (Draft/Active), AV:2340-2345.

### 3d. Inspection operations and result steps

- Lot number: exists only after first MES open (quality.ts:1053; InspectionLotLayout.tsx:86-88).
- Lot status badge (InspectionLotLayout.tsx:89-91, 134-136).
- "{inspected} / {n} inspected" count (InspectionLotLayout.tsx:138-139).
- Completed / Scrap / Rework totals (InspectionView.tsx:556-560).
- Every reading and Pass / Fail cell, with red fill and ↑ / ↓ (InspectionMeasurementMatrix.tsx:1673-1870).
- Per-characteristic "{recorded} of {n}" recorded count and "{n} failed" badges (InspectionMeasurementMatrix.tsx:1222-1242, 1355-1359).
- Sample status dots (InspectionMeasurementMatrix.tsx:1529-1541).
- Serial sample column labels (scanned or prefilled units) (InspectionMeasurementMatrix.tsx:1101-1115).
- Recorded gauge per characteristic and its calibration warning (InspectionGaugePicker.tsx:98-124).
- Sample notes entered when adding a sample (ScanInspectionSample.tsx:260).
- Timers' elapsed time and running state (TimerControl.tsx:99-150).
- Complete ({n} passed) count (InspectionView.tsx:856-929).
- Accept / Reject / Partial outcomes: units completed, scrapped, reworked, scrap reason, rework target and reason, NCR created (DispositionModal.tsx; inspection-lot.$id.disposition.tsx:445-477).
- Result-step position states, attempts, metric readings, failure reasons, captured files, time and source (InspectionResults.tsx:105-712).
- Lot size snapshot: definition-derived but frozen at first open (quality.ts:1041-1044).

## 4. Conditionals

What decides whether a piece of information appears, and what controls it.

### 4a. Whole MES and the Process page

- Operation type: Process page for Process; Assembly and Inspection redirect to their views (apps/mes/app/routes/x+/operation.$operationId.tsx:197-202, 413-418); Outside Processing refused with a flash message (operation.$operationId.tsx:422-427; operationView.ts:24-29).
- Floor rule: an unbatched job must be in an active job status, a batched operation's batch must not be Planned; otherwise back to the operations list (packages/lib/src/production/floor.ts; operation.$operationId.tsx:453-463).
- Environment: in a controlled (ITAR) environment the MES shows an entity gate until the rider is accepted (apps/mes/app/routes/x+/_layout.tsx:300-310, 574-630); on Cloud a company without a plan is turned away (_layout.tsx:312).
- Batch mode: jobOperationBatchId set and batch Active or Completing (operation.$operationId.tsx:464-472); details in 4c.
- Tabs: Model disabled without a model on the item or job (JobOperation.tsx:1432-1437); Notes disabled in batch scope (JobOperation.tsx:1443).
- Screen size: Instructions tab left pane (steps, parameters) large screens only (JobOperation.tsx:2630, `hidden lg:block`); dock work center and item large screens only (JobOperation.tsx:2904-2928); phone summary card replaces the desktop cards (JobOperation.tsx:1756-1851).
- Start gates, from company settings and live state (start-gates.ts:45-50, 134-170, 205-210): `companySettings.stepOrderPolicy` (unfinished earlier operations), `requireNextJob` (queue order on the work center), `requirePauseReason` (pause reason list, PauseReasonModal.tsx:47-62); work center `oneJobAtATime` (machine busy) and `isBlocked` (maintenance); process ability policy Warn or Block (AbilityWarning.tsx:25-52). Block disables issue, scrap and step actions.
- Maintenance action: only with a work center that is not already blocked (JobOperation.tsx:3174).
- Time types: a Setup / Labor / Machine toggle and meter only for types with planned time > 0 (Controls.tsx:171-275).
- Due card: "Operation needed by" only when the operation due date differs from the job's (JobOperation.tsx:1708-1716); projected completion only when the scheduler set it (1717-1751).
- NCR action notes and steps: open NCRs (status not Closed) on this item with an action task linked to this process (RPC get_action_tasks_by_item_and_process, migration 20251205002343_add-ncr-number-to-containment-aciton.sql).
- Steps: limits text only when min or max is set (Step.tsx:136-152); description toggle only when the description has content (Step.tsx:118-129); only image slides render (Step.tsx:428-431); record sets per piece for non-serial parts, up to operationQuantity + quantityScrapped, one per unit for serial parts (JobOperation.tsx:1913-2041).
- Board card fields: each can be hidden in the operator's board display settings (apps/mes/app/routes/x+/operations.tsx:515-524, 718-726).

### 4b. Traveler

- `companySettings.includeOperationsOnTraveler` (default true): whole operations block (packages/documents/src/pdf/JobTravelerPDF.tsx:117-119).
- Template option `showWorkInstructions` on the operations block (default false; packages/documents/src/template/defaults.ts:215; packages/documents/src/template/schema.ts:140): steps and operation work instruction.
- `companySettings.includeMaterialsOnTraveler` (default false): materials per make method.
- Company template blocks: custom fields print only if a customField block is added (packages/documents/src/pdf/blocks/registry.tsx:28-33).
- Tracking number: root make method, Batch or Serial items, one entity (production.pdf.tsx:217-225, 277).
- Batched operations print the batch block instead of timer codes; Outside Processing prints no start codes (OperationsBlock.tsx:105-290).

### 4c. Materials, batch mode, units, quantity and notes

- Batch mode on: jobOperationBatchId set and batch status Active or Completing (operation.$operationId.tsx:464-472). Scope batch vs job: `?scope=job` (JobOperation.tsx:369-370). Batch scope replaces Materials/Files/Serial sections with BatchOverview (1551-1570) and the Instructions tab with the batch instructions (2603-2616).
- Notes tab disabled in batch scope (JobOperation.tsx:1443, 898).
- More actions: Complete Batch only when batched (3109-3124); Scrap, Rework, Mark as Done hidden when batched (3128-3175); Scrap and Rework disabled under ability Block or blocked unit (3132, 3146); Scrap parts disabled under ability Block (3189-3191).
- Ability Block (gates.ability.policy = "Block", process abilityPolicy): Issue Material, per-row Issue and Scrap disabled (JobOperation.tsx:794, 2163-2165, 2190-2193).
- Writes blocked (serial part, no open unit held; or unit on hold): Issue dialog alert and disabled Issue (IssueMaterialModal.tsx:1609-1620, 2269-2280); Issue button still opens for Unconsume when a finished unit is shown (JobOperation.tsx:2163-2165).
- Screen size: materials table vs phone list (Materials.tsx:451-459); Source column only from lg (Materials.tsx:525, 578); batch Load list Due and Lot from md (BatchOverview.tsx:519-526, 580, 592); batch material location from md and action column from sm (BatchOverview.tsx:756, 812).
- Faded material rows: jobMaterial.jobOperationId ≠ this operation (Materials.tsx:514-515, 706).
- Required/Issued format: serial parent (jobMakeMethod.requiresSerialTracking) and tracked material (Materials.tsx:200-221). Serial parent issued counts only the unit in the URL; none on screen means 0 for tracked materials (operation.$operationId.tsx:558-572; operations.service.ts:2423).
- Issue button form: tracking flags and methodType (utils/jobMaterial.ts:11-20); Scrap parts icon: Pull from Inventory and (untracked or issued > 0) (utils/jobMaterial.ts:27-32).
- Short stock: Pull from Inventory material still owed and the bins read succeeded (operations.service.ts:1576-1600; utils/materialStock.ts:31-37).
- Picked badge only when picked > 0; "Picked as" only when a pick line item differs (Materials.tsx:236, 259).
- Issue dialog: untracked vs Serial vs Batch branch (IssueMaterialModal.tsx:1453-1456); Unissue only for untracked with issued > 0 (205-207); Adjustment Type only without a material (1549); Scrap tab only with a material, Unconsume tab only with consumed inputs (1386-1401).
- Expired lots: companySettings.inventoryShelfLife.expiredEntityPolicy Block (hidden), Warn (warning), BlockWithOverride (reason required); default Block (operation.$operationId.tsx:474-477; IssueMaterialModal.tsx:282-290, 2232-2265).
- Lot pre-fill: process view opts in; parent not serialized or operation makes one unit; and a picking allocation exists or companySettings.autoSelectMaterialWithoutPickingList (IssueMaterialModal.tsx:519-560).
- Need material: "Waiting on" only with open requests by this user here (NeedMaterialModal.tsx:170); delivery hint only for "extra" or "bring" (397).
- Pick List menu items: job scope, picking lists with a line for this job, not Cancelled (JobOperation.tsx:1062-1063; picking.service.ts:84-94).
- Batch Lot columns: some member batch tracked and not mergeOutput (BatchOverview.tsx:127, BatchCompleteModal.tsx:131); Output lot shows the number only when mergeOutput and outputLotNumber (BatchOverview.tsx:118); "Pick" only when this job has a row for the item (BatchOverview.tsx:702); "Record this step from each job" for Inspection steps with named photos or results (BatchRecordModal.tsx:142-145).
- Serial Numbers section: method.requiresSerialTracking (JobOperation.tsx:2400); print and Scan only with units (2409); Select disabled for shown, Scrapped or out-of-scope units (2537-2542).
- Unit picker: serial part, not first operation, no open unit held (utils/workUnit.ts serialUnitSelection); first operation auto-selects the first open unit not on hold (operation.$operationId.tsx:494-517).
- Unit holds: companySettings.holdUnitsWithOpenIssues and a serial parent (unit-hold-read.ts:24-34, 82); banner wording depends on a disposition (UnitHoldBanner.tsx:36-43).
- Completion: companySettings.requireTrackedMaterialsIssued turns the unissued warning into a block (QuantityModal.tsx:192-195); serial parent fixes quantity at 1 and hides Complete All (358-381).
- Rework dialog fields: serial parent, batch parent, or neither; correction options only when the make method has jobCorrection rows; units on hold excluded (ReworkModal.tsx:97-104, 227-279).
- Quality issue names the unit only for serial or batch parents (JobOperation.tsx:3374-3376).
- Correction prompt: a recorded result maps to a correction; attempt limit when uses ≥ maxAttempts (CorrectionPrompt.tsx:50-53).
- NCR action steps: open NCR (status ≠ Closed) linked to this item, action task linked to this process (migration 20251205002343, RPC body).
- Files: opportunity-line folder only when job.salesOrderLineId or quoteLineId (operations.service.ts:1073); model row when job.modelPath or operation.itemModelPath (JobOperation.tsx:539-548); preview only for PDF and Image types (2294-2298); the image preview wrapper requires the documents View permission (routes/file+/preview+/image.tsx:10-12).
- Labels: companySettings.productLabelSize (default avery5163); ZPL sizes redirect to the ZPL route (routes/file+/operation+/$id.labels[.]pdf.tsx:31-51).
- Realtime refresh (non-batch only): job, jobOperation, jobMaterial, jobOperationStep, jobOperationStepRecord, pickingListLine, itemLedger (material items), materialRequest (operation.$operationId.tsx:70-126).

### 4d. Assembly operations

- Operation type: only `operationType = 'Assembly'` renders here; others redirect to the operation route (route:132-134, 329-331; apps/mes/app/utils/operationView.ts).
- Job not on the floor (status/batch rule): redirect to the operations list (route:312-323).
- Screen size: phone uses MesAppBar instead of the header (AV:2040-2049); left panel (item name, S/N, Progress, Units, Containment, Status) only lg+ (AV:2130), so containment notes, method version, deadline and status are unreachable below lg; operation description in header lg+ (AV:2072); Flag issue and Scrap parts header buttons lg+ (AV:2089, 2099), otherwise via the actions sheet; company logo sm+ (AV:2054); unit pager in steps bar below lg (AV:1886); phone bottom bar (AV:2892).
- Multi-quantity (round(operationQuantity) > 1): Quantity bar, Units list, unit pager, auto-complete per unit (AV:1587, 2190, 2236, 1885, 1596-1660); single quantity shows the S/N badge instead (AV:2145).
- Tracking type of the make method (`jobMakeMethod.requiresSerialTracking` / `requiresBatchTracking`): "S/N" vs "Batch" labels, entity-per-unit vs one lot, print-label button only for tracked units (AV:2151, 2243-2248), unit holds only for serial (route:267-274).
- Serial parent at a later operation: a unit must be picked/scanned; "Select a unit" shows, step actions, Complete, Scrap, Rework disabled while no open unit is held (`writesBlocked`, `canPick`, apps/mes/app/utils/workUnit.ts:148-171; AV:1984, 1998, 2858, 3065, 3074).
- Serial units beyond the last minted serial are not navigable (AV:1728-1730, 3777-3790).
- Rework/correction copy: only units in `jobOperationTrackedEntity` scope are navigable (operationUnits, AV:890-894); Rework badge when `reworkId` set (AV:2077).
- Unit hold: companySettings.holdUnitsWithOpenIssues and an open quality issue on the serial (unit-hold-read.ts:24-33).
- Company settings: inventoryShelfLife.expiredEntityPolicy (route:343-346) and requireTrackedMaterialsIssued (route:348-349) feed the issue and complete dialogs.
- Permission: "Complete all steps" only with production.jobs at Full (route:105-109) and unrecorded steps left (AV:3127-3129).
- Ability gate policy Block: disables Complete, Scrap parts, issue, step actions, actions-sheet items (AV:1948, 1998, 2097, 2641, 2684, 2710, 2858, 3065-3133); scans inactive (AV:1957, 1978).
- Start gates: timer Start disabled per work type (AV:2028); auto-start on open only with no events and gates allowing it (AV:583-586); labor auto-start on first step record and auto-stop when all steps recorded unless a pause reason is required (AV:1432-1455, 1558-1566).
- Work types: a timer/progress row per type with expected duration > 0; with none, a single Labor timer and no Progress rows (AV:665-676, 3933-3959).
- Model tab only when the item (or job) has a model path (AV:2375, route:457-460).
- Playback only when the operation links an assembly instruction whose model has glbPath and graphPath and the step carries a matching assemblyInstructionStepId (ops.svc:966-998, AV:1206-1213); sub-assembly grouping likewise (AV:1223-1227).
- Media panel only when there is playback, a slide or an item thumbnail (AV:2414); finished-item image only when the step has neither playback nor slides (AV:1324-1328).
- Model slide without a resolvable URL: "Model unavailable" (AV:2472-2477).
- Pins: show/hide toggle when the slide has annotations (AV:2504); a pin with no label and no tool is not tappable (AV:467-487); tool name only when the pin's toolId is one of the current step's tools (AV:1309-1312).
- Step description only when it has text other than "{}" or images (AV:1139-1141).
- Inspection result panel and "Results" button only for steps whose inspectionSpec records results (AV:2651, 3580).
- Parts filter: per step, unassigned parts only on step 1 and only if they belong to this operation or none (AV:836-861).
- Untracked parts show issued when their owning step is recorded; tracked parts need scans (AV:1069-1084, 1109-1112).
- Scrap segment only for Pull from Inventory parts (AV:2719).
- Tools filter: linked to the current step or unlinked (AV:867-871); section hidden when empty (AV:2744).
- Open NCRs section only when the operation has linked NCRs; closed ones still listed in green (AV:2799-2810).
- Parameters section only when parameters exist (AV:2817).
- Containment section only for actions with non-empty notes, on open NCRs matching item and process (AV:2274-2277; RPC filter nc.status != 'Closed').
- Maintenance action only when the work center is not blocked (AV:3089).
- Kanban scan only when the job has a kanban (AV:661).
- Step filter (all / completed / incomplete) hides bar segments only (AV:1360-1365).
- No unit selected (later serial op, none held): record index null, records and issued counts hidden, "No unit selected" (AV:988, 1077-1078, 1899-1900).

### 4e. Inspection operations and result steps

- Operation type: only `operationType = 'Inspection'` renders the lot view; others redirect (inspection.$operationId.tsx:148-152).
- Job or batch status: `floorRuleRefusal` sends the technician back to the operations list with a message (inspection.$operationId.tsx:132-143).
- First open: the lot and its per-feature plans are created (inspection.$operationId.tsx:158-168).
- Plan link: no `jobOperation.inspectionDocumentId` → no drawing, no Parameters / Instructions tabs, single "Overall result" row, lot plan "All" (quality-sampling.ts:87-94; InspectionLotLayout.tsx:256; InspectionMeasurementMatrix.tsx:222-238).
- Plan with zero characteristics: drawing still shows; "Result" row (quality.ts:1086-1090 comment; InspectionMeasurementMatrix.tsx:1333-1335).
- Features added to the plan after lot creation: get columns on next open (inspection.$operationId.tsx:201-214).
- Serial tracking (`jobMakeMethod.requiresSerialTracking`): sample columns are units (scan or prefilled), labels are serials, Add Sample offered while a sampleable unit has no column, scanner auto-opens on an empty lot, unit holds read (inspection.$operationId.tsx:288-310; InspectionView.tsx:216, 330-338).
- "Inspect all" serial lot (item tracking Serial and open units ≤ sample size): all units prefilled, no scanning (quality-sampling.ts:336-386).
- Batch tracking (`requiresBatchTracking`): Quality Issue and Scrap / Done windows bind the batch entity (InspectionView.tsx:394-396, 689-693).
- Lot closed (`dispositionedAt` set and status Passed / Failed / Partial): matrix read-only, gauges read-only, no Add Sample, Accept / Reject disabled, no auto-start (InspectionView.tsx:174-187).
- Ability gate with policy Block: lot read-only, Scrap / Rework / Mark as Done / Scrap parts disabled, Complete passed hidden (InspectionView.tsx:182-183, 285-288, 758-790).
- Accept enabled only when every characteristic has n readings within its Ac (or, with no plan, lot n within lot Ac) and no save is running (useInspectionLotState.ts:229-258).
- Reject enabled while not locked and no save running (useInspectionLotState.ts:259).
- Partial shown only when every lot unit has a verdict and there are both passes and fails (InspectionView.tsx:322-324).
- Complete (n passed) shown when status allows posting and n > 0; label changes after acceptance (InspectionView.tsx:285-288, 877-879; utils/inspectionOutcome.ts:40-46).
- Scrap in the action sheet disabled on serial lots unless exactly one unit is open (InspectionView.tsx:758-761).
- Statistically failed lot changes the Reject summary to the ISO 9001 wording (InspectionView.tsx:659-663; useInspectionLotState.ts:244-254).
- Reject window: NCR checkbox default on for Reject, off for Partial; issue type list or "No issue types configured" warning; Scrap Reason only when scrap > 0; rework target only when rework > 0; corrections label variant when the job has corrections (DispositionModal.tsx:169, 442-521).
- Accept window failure paragraph only when fails > 0 (InspectionView.tsx:1010-1017).
- Auto-start timer only when the lot is open, no time is booked yet and no start gate blocks (InspectionView.tsx:184-187; utils/startGates.ts:24-32).
- Timer per work type only when its planned time > 0, else Labor (InspectionView.tsx:361-367); Start disabled per gate (utils/startGates.ts:12-21); machine-busy banner only with a Machine timer (InspectionView.tsx:530-534).
- Rework badge only when `jobOperation.reworkId` is set; correction name when the rework belongs to a correction (InspectionView.tsx:436-440).
- Permissions: viewing needs no permission (inspection.$operationId.tsx:83); every save (measurement, sample, gauge, disposition, complete passed) needs `quality.inspections` Edit on the server; the UI does not hide or disable entry for operators without it (inspection-lot.$id.*.tsx authorize calls).
- Screen size: phones get the app bar (lot number, origin, timers, ⋮) and a bottom bar (Complete passed, Reject, Partial, Accept), no desktop header, so item id, operation description and rework badge are not shown on phones (InspectionLotLayout.tsx:65; MesAppBar.tsx:42; InspectionView.tsx:566-624).
- Desktop header breakpoints: logo sm+; status badge lg+ (meta bar below lg); item id and operation description xl+ only; Reject / Partial / Accept labels lg+; Add Sample header button lg+; Complete label xl+, count otherwise (InspectionLotLayout.tsx:74-103; InspectionView.tsx:447, 474, 924-925).
- Gauge column hidden below md, gauge shown under the characteristic instead (InspectionMeasurementMatrix.tsx:1570-1574, 1627-1644).
- Drawing shown when the plan has a PDF or a PMI model and the browser has not hidden it (localStorage); model wins over PDF; page nav only for multi-page PDFs (useInspectionLotState.ts:93-121; InspectionLotLayout.tsx:290-332; InspectionDrawingPane.tsx:107).
- Layout By characteristic / By part: browser choice, else by part when sample columns outnumber characteristics (InspectionMeasurementMatrix.tsx:359-384).
- Numeric vs Pass / Fail cell: type Measurement with a numeric nominal (InspectionMeasurementMatrix.tsx:248-250); nominal ± tolerance text only for non-numeric rows (1438-1442).
- Gauge options: Active gauges of the required gauge type; Recently used group only when this work center has history; Clear only when a gauge is set (InspectionGaugePicker.tsx:77-93, 210-235).
- Plan tabs: Parameters / Instructions empty-state texts when the plan has none (InspectionPlanPanes.tsx:97-103, 157-163).
- Result steps: shown only when `inspectionSpec` records results (`recordsResults`); device-sourced steps have no entry form; positions, metric limits, required files and display flags each switch parts of the window (Step.tsx:219; InspectionResults.tsx:568, 599-620, 959-1032).

## 5. Not confirmed

- Print button internals for unit labels: `@carbon/printing/ui` was not read.
- Label content: only the label template variables were confirmed (packages/documents/src/pdf/blocks/trackingLabel/vars.ts:10-31); what prints depends on the company's label template.
- Whether storage folder placeholder objects show in the Process page file list: `getJobFiles` does not filter them, the batch file list does (ops.svc:1473-1476).
- Some cites are spans rather than exact lines: IssueMaterialModal sub-blocks, NeedMaterialModal option list, ReworkModal sections, BatchRecordModal 320-440.
- Not read in detail: batch complete and batch record write routes, issue and unconsume routes, QuantityKeypad, the picking list screen beyond its headline fields.
