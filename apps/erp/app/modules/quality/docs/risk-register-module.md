# Risk Register

Risks and opportunities, each tied to a record (an item, job, customer, supplier, work center or quote line) or to none. Part of the quality module.

## The rules are the test titles

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/quality/quality-operations.test.ts -t 'a risk'
```

- The UI under `apps/erp/app/modules/quality/ui/RiskRegister/` has no tests.

## Rules no test proves yet

- Editing a risk needs `quality.risks` at Edit (`updateRisk`); deleting one needs Full (`deleteRisk`).
- A risk created with no assignee is assigned to the caller, and no one is notified (`createRisk`).

## Where to start reading

- Record and change a risk: `createRisk`, `updateRisk` (`quality.server.ts`).
- Is the item or record a risk names the company's: `riskReferenceRefusal`.
- The list: `getRisks`. The per-record card: `RiskRegisterCard`.

## Domain terms

- Severity, likelihood — two separate 1 to 5 ratings, shown side by side by `RiskRating`. There is no score and nothing multiplies them.
- Source — what kind of record the risk is about (`riskSource`). `sourceId` is that record's id and has no foreign key. General has no `sourceId`.
- Status — `riskStatus`. Any status may follow any other; nothing enforces an order.

## Never

- Add a `score` column or a severity × likelihood calculation.
- Write the table with `upsertRisk` from a route. It is the bare row write; the operations check the references and notify the assignee.
- Assume the table follows the template: its key is a single UUID `id` from `gen_random_uuid()`, not `id('prefix')` with `companyId`.

## How it connects

- items, production — `ItemRiskRegister` and `JobRiskRegister` show the card for an item and a job.
- sales — `CustomerRiskRegister` and `QuoteLineRiskRegister`.
- purchasing — `SupplierRiskRegister`.
- resources — the maintenance dispatch page shows the card for its work center.
- access — reading and creating need company membership only (`riskRegister` in `packages/database/src/authz/manifest.ts`); the page is `quality.risks`.

## Design records

- The quality module: `apps/erp/app/modules/quality/AGENTS.md`
