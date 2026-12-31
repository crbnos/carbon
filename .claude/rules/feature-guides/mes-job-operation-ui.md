---
paths:
  - "apps/mes/app/routes/x+/operation.$operationId.tsx"
  - "apps/mes/app/routes/x+/assembly.$operationId.tsx"
  - "apps/mes/app/routes/x+/inspection.$operationId.tsx"
  - "apps/mes/app/components/AssemblyView.tsx"
  - "apps/mes/app/components/Inspection/InspectionView.tsx"
  - "apps/mes/app/components/MaintenanceBlockWarning.tsx"
  - "apps/mes/app/components/MachineBusyWarning.tsx"
  - "apps/mes/app/components/NextJobWarning.tsx"
  - "apps/mes/app/hooks/useAutoStartTimer*"
  - "apps/mes/app/routes/api+/pause-reasons.ts"
  - "apps/mes/app/routes/x+/start.$operationId.tsx"
  - "apps/mes/app/utils/handle.ts"
  - "apps/mes/app/components/StepOrderWarning.tsx"
  - "apps/mes/app/components/StepOrderConfirm.tsx"
  - "apps/mes/app/routes/x+/batch.$batchId.tsx"
  - "packages/react/src/hooks/useKeyboardWedge.ts"
  - "apps/mes/app/components/CameraScan/**"
  - "apps/mes/app/utils/barcode*"
  - "apps/mes/app/hooks/useCameraStream.ts"
  - "apps/mes/app/routes/x+/traveler.*"
  - "apps/mes/app/routes/x+/line-feed*"
  - "apps/mes/app/utils/jobMaterial.ts"
  - "apps/mes/app/utils/traveler.ts"
  - "apps/mes/app/utils/trackedMaterials.ts"
  - "apps/mes/app/utils/workUnit.ts"
  - "apps/mes/app/services/work-unit.server.ts"
  - "apps/mes/app/services/unit-hold.server.ts"
  - "apps/mes/app/utils/unitHold.ts"
  - "apps/mes/app/utils/startGates.ts"
  - "apps/mes/app/utils/startGates.test.ts"
  - "apps/mes/app/utils/eventTime.ts"
  - "apps/mes/app/hooks/useEventTotals.ts"
  - "apps/mes/app/services/kanban-scan.server.ts"
  - "apps/mes/app/services/production-event.server.ts"
  - "packages/lib/src/production/**"
---

# MES Job Operation: files outside its folder

These files are part of this feature. Before you change one, read `apps/mes/app/components/JobOperation/AGENTS.md`.

The camera scanner's files (`apps/mes/app/components/CameraScan/`, `apps/mes/app/utils/barcode.ts`, `apps/mes/app/hooks/useCameraStream.ts`) also have `apps/mes/app/components/CameraScan/AGENTS.md`.
