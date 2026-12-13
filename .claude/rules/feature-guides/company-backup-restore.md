---
paths:
  - "packages/jobs/src/inngest/functions/tasks/company-export.ts"
  - "packages/jobs/src/inngest/functions/tasks/company-import.ts"
  - "packages/jobs/src/inngest/functions/tasks/company-restore.ts"
  - "packages/jobs/src/inngest/functions/tasks/company-template.ts"
  - "packages/jobs/src/inngest/functions/scheduled/purge-company.ts"
  - "packages/jobs/src/scripts/check-backups.ts"
  - "packages/jobs/src/scripts/backup-baseline.ts"
  - "packages/jobs/manifests/**"
  - "packages/ee/src/backups.server.ts"
  - "apps/erp/app/modules/settings/settings.service.ts"
  - "apps/erp/app/modules/settings/ui/Backups/**"
  - "apps/erp/app/modules/settings/ui/DemoData/**"
  - "apps/erp/app/routes/x+/settings+/backups.tsx"
  - "apps/erp/app/routes/x+/settings+/demo-data.tsx"
  - "apps/erp/app/routes/api+/settings.backup-*.ts"
  - "apps/erp/app/routes/api+/settings.backup-restore-status.$restoreRunId.ts"
  - "apps/erp/app/routes/api+/settings.backup-archive.$file.ts"
  - "apps/erp/app/routes/api+/onboarding.backup-upload.ts"
  - "apps/erp/app/services/onboarding.server.ts"
---

# Company Backup / Restore / Onboarding Seed: files outside its folder

These files are part of this feature. Before you change one, read `packages/jobs/src/backups/AGENTS.md`.
