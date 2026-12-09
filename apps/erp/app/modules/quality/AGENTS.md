# Quality Module

## Rules no test proves yet

- An issue does not close while a linked supplier return is Draft or To Ship (`closeIssue`).
- A supplier return drafted from an issue leaves out the quantities a linked return already covers (`draftIssueSupplierReturn`).
- A SCAR share link changes only the supplier's own tasks, and only while the issue is open (`scarTask`, `setScarTaskStatus`, `updateScarTaskNotes`).
- Only an approver under the document's rule decides a quality document's approval (`decideQualityDocumentApproval`).
- An issue task's supplier must be the company's (`setIssueTaskSupplier`).

## Domain terms

- Issue — an NCR. The screens say Issue; the tables say `nonConformance`. A Closed issue is locked (`isIssueLocked`).
- Disposition — what happens to each item on an issue, one per `nonConformanceItem` row. Closing the issue posts the inventory the dispositions move. It is not an inspection lot's decision.
- Inspection plan — the screens' name for an `inspectionDocument`: a drawing or model with characteristics (`inspectionFeature`). Only a Draft version is edited; lots read the plan live.
- Job Operation lot — the ERP records its verdict only. The MES decides what happens to the parts (complete, scrap, rework).
- Goods-in hold — a receipt lot holds its stock in its storage unit until the lot is decided. See `apps/erp/app/modules/quality/docs/inspection-system.md`.
- Partial — part of a receipt lot is accepted. The rest stays held until the lot's NCR closes.
- SCAR — a supplier corrective action request. The supplier works their tasks from a share link, with no login.
- Risk — severity and likelihood are two separate 1 to 5 ratings. There is no score.

## Never

- Insert `nonConformanceItemTrackedEntity` or `nonConformanceInspection` rows, or change `nonConformanceItem.quantity`, without `lockIssueDispositions` first in the same transaction.
- Save a plan's balloons and characteristics with separate writes. Use `saveInspectionDocument`.
- Release held stock by editing `inspection`, `trackedEntity` or a storage unit. Decide the lot.
- Add a `score` column to the risk register.

## Feature guides

- `apps/erp/app/modules/quality/docs/inspection-system.md`: Inspection System
- `apps/erp/app/modules/quality/docs/issue-module.md`: Issues (non-conformance)
- `apps/erp/app/modules/quality/docs/risk-register-module.md`: Risk Register
