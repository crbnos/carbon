---
paths:
  - "apps/erp/app/routes/**"
---

# ERP routes: which feature guide to read

A route file holds a loader, an action and a page. What the feature does is in its module guide, not here.
This rule cannot be a guide in the routes folder: the router reads a `.md` file there as a route.

This file holds only what the code and the tests cannot say. If this file and the code disagree, the code is right: fix
this file.

## Where to start reading

- How a loader and an action are written: `.claude/rules/module-files.md`, `.claude/rules/conventions-forms.md`.
- The module a route belongs to: its imports from `~/modules/<module>/`. Read that module's `AGENTS.md`.

## Feature guides for these routes

Nothing loads a feature guide for a route. Read the one for the routes you change.

- `apps/erp/app/modules/accounting/docs/fixed-asset-lifecycle.md`: `x+/accounting+/fleet.tsx`, `x+/depreciation-run+/**`, `x+/fixed-asset+/**`
- `apps/erp/app/modules/agent/AGENTS.md`: `api+/ai+/**`
- `apps/erp/app/modules/inventory/docs/kanban-system.md`: `api+/kanban.*.tsx`
- `apps/erp/app/modules/inventory/docs/shipments-receipts-ui-patterns.md`: `x+/receipt+/**`, `x+/shipment+/**`
- `apps/erp/app/modules/inventory/docs/traceability-model.md`: `x+/traceability+/**`
- `apps/erp/app/modules/items/docs/method-material-sourcing.md`: `x+/items+/update.tsx`
- `apps/erp/app/modules/items/docs/revision-system.md`: `x+/items+/revisions.new.tsx`
- `apps/erp/app/modules/quality/docs/inspection-system.md`: `x+/inspection+/**`, `x+/inspection-document+/**`, `x+/quality+/inspection-plans*.tsx`
- `apps/erp/app/modules/quality/docs/issue-module.md`: `x+/issue+/**`
- `apps/erp/app/modules/quality/docs/risk-register-module.md`: `x+/quality+/risks*.tsx`
- `apps/erp/app/modules/service/docs/service-jobs.md`: `x+/service-job+/**`, `x+/service-jobs+/**`
- `packages/database/src/datasets/docs/onboarding-company-templates.md`: `onboarding+/industry.tsx`
- `packages/documents/docs/document-template-customizer.md`: `x+/templates+/**`
- `packages/ee/src/accounting/docs/xero-webhooks.md`: `api+/webhook.xero.ts`
- `packages/ee/src/contract-financing/AGENTS.md`: `file+/contract+/financing.*`, `x+/contract+/$id.financing*.tsx`
- `packages/ee/src/indirect-rates/AGENTS.md`: `x+/accounting+/indirect-*.tsx`
- `packages/ee/src/issue-sync/AGENTS.md`: `api+/integrations.jira.*.ts`, `api+/integrations.linear.*.ts`
- `packages/ee/src/jira/AGENTS.md`: `api+/integrations.jira.*.ts`
- `packages/ee/src/linear/AGENTS.md`: `api+/integrations.linear.*.ts`
- `packages/ee/src/oee/AGENTS.md`: `api+/webhook.sense.$companyId.ts`
- `packages/ee/src/onshape/AGENTS.md`: `api+/integrations.onshape-v2.*`, `api+/integrations.onshape.detach.ts`, `api+/integrations.onshape.panel.*`, `onshape+/**`
- `packages/ee/src/project-control/AGENTS.md`: `x+/job+/$jobId.details.tsx`, `x+/job+/new.tsx`, `x+/projects+/issue.tsx`, `x+/purchase-order+/$orderId.$lineId.details.tsx`, `x+/purchase-order+/$orderId.finalize.tsx`, `x+/purchase-order+/$orderId.new.tsx`
- `packages/ee/src/ramp/AGENTS.md`: `api+/integrations.ramp.oauth.ts`, `api+/webhook.ramp.$companyId.ts`, `x+/invoicing+/charges*.tsx`
- `packages/jobs/src/backups/AGENTS.md`: `api+/settings.backup-restore-status.$restoreRunId.ts`, `api+/settings.backup-summary.ts`, `x+/settings+/backups.tsx`
- `packages/jobs/src/workflows/docs/workflow-integrations.md`: `api+/integrations.connections*`, `api+/workflows.options.ts`
- `packages/planning/docs/mrp-system.md`: `api+/items.$id.$locationId.forecast.ts`, `api+/production.planned-orders.ts`, `api+/production.planning-open-jobs.ts`, `api+/purchasing.planning-open-lines.ts`, `api+/purchasing.planning-supplier-parts.ts`, `x+/production+/planning*.tsx`, `x+/purchasing+/planning*.tsx`, `x+/settings+/planning.tsx`
- `packages/planning/docs/scheduling-data-structures.md`: `x+/priority+/**`
- `packages/stripe/docs/billing-system.md`: `api+/webhook.stripe.ts`
