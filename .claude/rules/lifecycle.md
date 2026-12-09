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

## Do

- Rows that set a status through `updateRowsById` pass the machine as its last argument: each row is then guarded by `from(to)`, and a refused row throws, so a posting fails whole.
- Throw a refusal as `MoveRefusedError` (status 422: a rule refusal), never a plain `Error`.
- A status set in raw SQL carries the same predicate: `AND "status"::text = ANY(${[...machine.from(to)]}::text[])`. No check sees raw SQL.
- Read the rows the write returns (`.select("id")`, `.returning("id")`). No row means the move was refused: return `machine.refusal(current, to)` as the refusal message, so a person and an agent both learn where the row can go.
- Ask a set, not a list: `salesOrderStatus.is("locked", status)`. A module constant that names a group of states is `machine.sets.<name>`.
- Show actions from `machine.next(status)` in the UI, so a button the server would refuse is never offered.
- Insert a row in one of `machine.initial`.
- A new move is a line in the machine's `moves`, in the same change as the code that makes it.

## Never

- Never add a move out of a final state to make a write pass. Reopening is its own move with its own operation (`reopenPurchaseOrder`).
- Never copy a status list into a module: name a set in the machine.
