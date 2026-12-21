# Quality Module

Issues (NCRs) and their dispositions, inspection plans and inspection lots, gauges and calibration records, quality documents, and the risk register.

## The rules are the test titles

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/quality
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/quality
```

- Browser flows: `tests/e2e/quality/`; what a test can make and do: `tests/e2e/records/quality/`. They run in CI only on demand (a `/e2e` comment), not on every pull request, so a rule proven only there can break unseen.
- The inspection engine is shared with the MES and tested with it: `packages/database/src/quality.test.ts`, `packages/database/src/inspection-verdict.test.ts`, `tests/integration/mes/inspection-outcome.test.ts`.
- The database guards of the goods-in hold and of PMI plans: `tests/integration/sql/inspection-hold.test.sql`, `tests/integration/sql/pmi-inspection-plans.test.sql`.

## Rules no test proves yet

- An issue does not close while a linked supplier return is Draft or To Ship (`closeIssue`).
- A supplier return drafted from an issue leaves out the quantities a linked return already covers (`draftIssueSupplierReturn`).
- A SCAR share link changes only the supplier's own tasks, and only while the issue is open (`scarTask`, `setScarTaskStatus`, `updateScarTaskNotes`).
- Only an approver under the document's rule decides a quality document's approval (`decideQualityDocumentApproval`).
- An issue task's supplier must be the company's (`setIssueTaskSupplier`).
- A staged STEP model attaches only to a Draft plan with no PDF and no model (`attachInspectionDocumentModel`).
- Activating or deactivating a gauge needs `quality.gauges` at Full (`activateGauge`, `deactivateGauge`).

## Where to start reading

- Open an issue: `createIssue` (`quality.server.ts`). Close it and post its dispositions: `completeIssue` (`quality.server.ts`), which calls `closeIssue` (`quality.service.ts`).
- Decide a receipt or manual lot: `acceptInspection`, `rejectInspection`, `partialInspection`. The engine under them: `dispositionInspection` in `packages/database/src/quality.ts`.
- Save an inspection plan: `saveInspectionDocument`. Its versions: `createInspectionDocumentVersion`, `activateInspectionDocumentVersion` (`quality.server.ts`).
- Save a calibration record and its gauge together: `saveGaugeCalibrationRecord` (`quality.service.ts`).
- The lock every disposition writer takes first: `lockIssueDispositions` (`packages/database/src/quality.ts`).
- Complete an issue from an integration with one disposition for every Pending part: `completeIssueWithDisposition` (`quality.service.ts`), the `complete-issue-with-disposition` posting. It refuses rather than overwrite a disposition a person set, or skip an approval.

## Domain terms

- Issue — an NCR. The screens say Issue; the tables say `nonConformance`. A Closed issue is locked (`isIssueLocked`).
- Disposition — what happens to each item on an issue, one per `nonConformanceItem` row. Closing the issue posts the inventory the dispositions move. It is not an inspection lot's decision.
- Inspection plan — the screens' name for an `inspectionDocument`: a drawing or model with characteristics (`inspectionFeature`). Only a Draft version is edited; lots read the plan live.
- Inspection lot — one `inspection` row. Its source is a Receipt, a Job Operation or Manual (`inspectionSourceDocuments`). Passed, Failed, Partial and Cancelled are final.
- Job Operation lot — the ERP records its verdict only. The MES decides what happens to the parts (complete, scrap, rework).
- Goods-in hold — a receipt lot holds its stock in its storage unit until the lot is decided. See `apps/erp/app/modules/quality/docs/inspection-system.md`.
- Partial — part of a receipt lot is accepted. The rest stays held until the lot's NCR closes.
- Sampling — resolved per characteristic: its own rule, else the plan's default rule, else inspect all.
- SCAR — a supplier corrective action request. The supplier works their tasks from a share link, with no login.
- Risk — severity and likelihood are two separate 1 to 5 ratings. There is no score.

## Never

- Write `nonConformance.status` directly. Use `setIssueStatus` and `completeIssue`.
- Insert `nonConformanceItemTrackedEntity` or `nonConformanceInspection` rows, or change `nonConformanceItem.quantity`, without `lockIssueDispositions` first in the same transaction.
- Save a plan's balloons and characteristics with separate writes. Use `saveInspectionDocument`.
- Release held stock by editing `inspection`, `trackedEntity` or a storage unit. Decide the lot.
- Add a `score` column to the risk register.

## How it connects

- inventory — posting a receipt opens the receipt lots; held units are On Hold until the lot is decided.
- mes — the shop floor opens and decides Job Operation lots through the same engine (`@carbon/database/quality`).
- purchasing — a Return to Supplier disposition drafts a purchase return order; receipt and PO lines link to issues.
- sales — shipment, sales order and RMA lines link to issues.
- items — an item's Receipt assignment (`itemInspectionDocumentAssignment`) names the plan its receipts are inspected against.
- production — an Inspection operation names its plan; a job operation links to an issue.
- integrations — the Mount NC loop sends issues to Mount and completes them through `complete-issue-with-disposition` (`packages/ee/src/mount/AGENTS.md`).

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Issues: `apps/erp/app/modules/quality/docs/issue-module.md`
- Inspections and the goods-in hold: `apps/erp/app/modules/quality/docs/inspection-system.md`, `.ai/specs/implemented/2026-11-03-goods-in-inspection-hold.md`
- PMI plans: `.ai/specs/implemented/2026-10-27-pmi-inspection-plans.md`
- Risk register: `apps/erp/app/modules/quality/docs/risk-register-module.md`

## Feature guides

- `apps/erp/app/modules/quality/docs/inspection-system.md`: Inspection System
- `apps/erp/app/modules/quality/docs/issue-module.md`: Issues (non-conformance)
- `apps/erp/app/modules/quality/docs/risk-register-module.md`: Risk Register
