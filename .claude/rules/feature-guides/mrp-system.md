---
paths:
  - "packages/jobs/src/inngest/functions/scheduled/mrp.ts"
  - "packages/jobs/src/inngest/functions/scheduled/mrp-companies.ts"
  - "packages/database/src/mrp-engine.ts"
  - "packages/database/src/mrp-netting-sequence.ts"
  - "packages/utils/src/planning-sizing.ts"
  - "packages/utils/src/planning-time-fence.ts"
  - "packages/database/src/planning-lock.ts"
  - "apps/erp/app/modules/{production,purchasing}/ui/Planning/**"
  - "apps/erp/app/modules/production/production.utils.ts"
  - "packages/database/supabase/migrations/*planned-order*.sql"
  - "packages/database/supabase/migrations/*planning-action*.sql"
  - "packages/database/supabase/migrations/*planning-run*.sql"
  - "apps/erp/app/routes/x+/production+/planning-runs.tsx"
  - "apps/erp/app/modules/settings/ui/Planning/**"
  - "apps/erp/app/routes/x+/production+/planning*.tsx"
  - "apps/erp/app/routes/x+/purchasing+/planning*.tsx"
  - "apps/erp/app/routes/x+/settings+/planning.tsx"
  - "apps/erp/app/routes/api+/production.planned-orders.ts"
  - "apps/erp/app/routes/api+/production.planning-open-jobs.ts"
  - "apps/erp/app/routes/api+/purchasing.planning-open-lines.ts"
  - "apps/erp/app/routes/api+/purchasing.planning-supplier-parts.ts"
  - "apps/erp/app/modules/production/production.service.ts"
  - "apps/erp/app/modules/production/production.server.ts"
  - "apps/erp/app/modules/purchasing/purchasing.service.ts"
  - "apps/erp/app/modules/settings/settings.service.ts"
  - "apps/erp/app/modules/settings/settings.models.ts"
  - "apps/erp/app/routes/api+/items.$id.$locationId.forecast.ts"
  - "apps/erp/app/hooks/useMrpScheduleDescription.ts"
  - "packages/ee/src/pegging/**"
---

# MRP (Material Requirements Planning): files outside its folder

These files are part of this feature. Before you change one, read `packages/planning/docs/mrp-system.md`.
