# Shop-floor Start gates

What can hold back a Start on the MES and the ERP's API: step order, the next job, a pause reason on Pause, and a one-job-at-a-time work center. Each rule is one pure decider in `packages/lib/src/production/` (`stepOrderShortfallFor`, `nextJobBlockFor`, `pauseReasonRequiredFor`, `machineOccupantFor`), read once per Start by `loadStartGates` (`start-gates.ts`): the MES loaders show it, and `startOperationTimer` and `startOperationByScan` refuse by it.

## The rules are the test titles

```bash
cd packages/lib && pnpm exec vitest list src/production/start-gates src/production/next-job src/production/step-order
cd tests && pnpm exec vitest list integration/mes/shop-floor-gates integration/mes/next-job-gate integration/production/machine-occupancy
```

## Rules no test proves yet

- A one-job work center held by another occupant shows `MachineBusyWarning` (`machineOccupantFor`), only on a step that offers a Machine timer (`runsMachine`); the guard under the press lock (`startMachineProductionEvent`) decides. A job not next shows `NextJobWarning`. Both render in `StartGateBanners`.
- Another person's press that stops this screen's machine time shows a toast (`machineTimeStoppedBy` in `useOperation`).
- With a pause reason required, the assembly view does not end the Labor timer when every step is recorded.

## Where to start reading

- What disables a Start: the loaders' `gates`, `startBlocked`, `autoStartAllowed` (`utils/startGates.ts`). The step order confirm and pause reason dialog: `useTimerGate`.

- How a screen's gates refresh: they are loader state, reloaded by `startGateRealtime` (`apps/mes/app/utils/handle.ts`), which every operation route lists. A gate that something else can lift needs an entry there.

## Domain terms

- Step order — `companySettings.stepOrderPolicy` (Off, Warn, Block). Block disables and refuses Start (`stepOrderShortfallFor`); Warn asks in `StepOrderConfirm` and resubmits with `allowOutOfOrder`. An operation with time is never gated; a Canceled step counts as finished.
- Pause reason — `pauseReasonRequiredFor` (the setting, once a reason exists): Pause opens `PauseReasonModal`, and `endOperationTimer` refuses an End without one. Written on the paused event only.
- Next job — with `requireNextJob` on, any job opens; only the Next up card, one with time, or a user with Priorities Edit starts (`nextJobBlockFor`). End is never gated.
