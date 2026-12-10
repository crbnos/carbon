---
paths:
  - "apps/erp/app/modules/*/*.server.ts"
  - "apps/erp/app/modules/*/*.service.ts"
  - "apps/mes/app/services/**"
  - "packages/database/src/lifecycle/**"
  - "packages/jobs/src/**"
  - "packages/ee/src/**"
---

# Lifecycles: every status move is declared

A lifecycle column is an enum `status` (or `*Status`) whose value moves from one state to the next. Each has one machine in `packages/database/src/lifecycle/<table>.ts`, built with `defineMachine` (`machine.ts`): its states, the states a new row starts in, the moves allowed out of each state, and named sets (`locked`, `open`) the code asks about.

## Do

- Write a status with the machine's from-states as the predicate: `.update({ status: to }).in("status", salesOrderStatus.from(to))`, or `.where("status", "in", salesOrderStatus.from(to))` in Kysely. A derived status works the same way: compute `to`, then guard with `from(to)`.
- Rows that set a status through `updateRowsById` pass the machine as its last argument: each row is then guarded by `from(to)`, and a refused row throws, so a posting fails whole.
- Throw a refusal as `MoveRefusedError` (status 422: a rule refusal), never a plain `Error`.
- A status set in raw SQL carries the same predicate: `AND "status"::text = ANY(${[...machine.from(to)]}::text[])`. No check sees raw SQL.
- Read the rows the write returns (`.select("id")`, `.returning("id")`). No row means the move was refused: return `machine.refusal(current, to)` as the refusal message, so a person and an agent both learn where the row can go.
- Ask a set, not a list: `salesOrderStatus.is("locked", status)`. A module constant that names a group of states is `machine.sets.<name>`.
- Show actions from `machine.next(status)` in the UI, so a button the server would refuse is never offered.
- Insert a row in one of `machine.initial`.
- A new move is a line in the machine's `moves`, in the same change as the code that makes it.

## Never

- Never write a lifecycle column by id alone, or check its value in code and then write it.
- Never add a move out of a final state to make a write pass. Reopening is its own move with its own operation (`reopenPurchaseOrder`).
- Never copy a status list into a module: name a set in the machine.

## Enforced by a check

- `status-write-guarded`: a lifecycle write checks the state it moves from, or runs under a row lock that read it.
- `status-write-through-machine`: that check comes from the column's machine: the predicate is `<machine>.from(to)`, or the function asks `<machine>.can(…)`.
- `packages/database/src/lifecycle/lifecycle.test.ts`: every lifecycle column has a machine, and every machine names only states of its enum.
