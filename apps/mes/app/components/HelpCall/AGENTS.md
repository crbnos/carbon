# MES Call for help

The Help button on every MES screen, its sheet of reasons, and the Help calls board where responders take the calls.

## The rules are the test titles

```bash
# The status moves, the duplicate rule and the responder rule
cd packages/database && pnpm exec vitest list src/help-call.test.ts
# The routes, against a running database
cd tests && pnpm exec vitest list integration/mes/help-call.test.ts
# The wait clock
cd apps/mes && pnpm exec vitest list app/components/HelpCall
```

## Rules no test proves yet

- A help call tells its reason's notify groups once: a retry after a failed send sends the same Inngest event id, `help-call-created:<id>` (`notifyHelpCallCreated`, `packages/lib/src/help-call.ts`). A send that fails returns an error to the operator; the call stays and shows on the board.
- Every employee may read the Help calls board (`x+/help-calls.tsx`). The move routes run as the service role and hold the responder rule in the UPDATE, so they are the only check.

## Where to start reading

- The writes: `createHelpCall` and `moveHelpCall` (`packages/database/src/help-call.ts`). The ERP's API runs the same building blocks (`production.server.ts`).
- The MES routes: `x+/help-call.new.tsx` and `x+/help-call.$helpCallId.{acknowledge,resolve,cancel}.tsx`. The board: `x+/help-calls.tsx`.
- A reason's glyph and colour tile: `HelpCallReasonIcon` (`@carbon/react`). The ERP reasons list and form show the same tile.

## Domain terms

- Help call — an operator's call for help: Open → Acknowledged → Resolved, or Cancelled by its caller (`helpCallStatus`). A caller has at most one active call per reason and station (per location when there is no station); a second tap returns it. A reason whose action is not Call opens Need material, Maintenance or Quality issue instead.
- Responder — who may acknowledge and resolve a help call: a holder of `production.helpCalls` Edit, or a member of one of the reason's notify groups.

## Design records

- `.ai/specs/2026-12-10-mes-call-for-help.md`
- The reasons (ERP): `apps/erp/app/modules/production/AGENTS.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/mes-help-calls.md`, which loads for those files and points here.
