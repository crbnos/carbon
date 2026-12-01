---
paths:
  - "apps/erp/app/modules/quality/ui/RiskRegister/**"
  - "apps/erp/app/routes/x+/quality+/risks*.tsx"
  - "packages/database/supabase/migrations/*risk*.sql"
---

# Risk Register

Risks and opportunities, each tied to a record (an item, job, customer, supplier, work center or quote
line) or to none. Part of the quality module.

This file holds only what the code and the tests cannot say. How the subsystem behaves is in its tests;
why a function does what it does is in its doc comment. If this file and the code disagree, the code is
right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# Database tests: run on every pull request
cd e2e && pnpm exec vitest list database/quality/quality-operations.test.ts -t 'a risk'
```

- The UI under `apps/erp/app/modules/quality/ui/RiskRegister/` has no tests.

Write a title as the rule ("names only records of the company"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its line here.

- Editing a risk needs `quality.risks` at Edit (`updateRisk`); deleting one needs Full (`deleteRisk`).
- Severity and likelihood are whole numbers from 1 to 5 (`createRisk`'s input and the table's CHECK).
- A risk created with no assignee is assigned to the caller, and no one is notified (`createRisk`).

## Where to start reading

- Record and change a risk: `createRisk`, `updateRisk` (`quality.server.ts`).
- Is the item or record a risk names the company's: `riskReferenceRefusal`.
- The list: `getRisks`. The per-record card: `RiskRegisterCard`.

## Domain terms

- **Risk / Opportunity** — the `type` of a row (`riskRegisterType`). Both live in the one table.
- **Severity, likelihood** — two separate 1 to 5 ratings, shown side by side by `RiskRating`. There is no
  score and nothing multiplies them.
- **Source** — what kind of record the risk is about (`riskSource`). `sourceId` is that record's id and
  has no foreign key. General has no `sourceId`.
- **`itemId`** — a separate column with a foreign key to `item`. The Item and Job cards fill it as well as
  `sourceId`.
- **Status** — `riskStatus`. Any status may follow any other; nothing enforces an order.
- **The view** — `getRisks` reads the `riskRegisters` view, which adds the work center's name. A single
  risk and the per-record cards read the `riskRegister` table.

## Never

- Add a `score` column or a severity × likelihood calculation.
- Write the table with `upsertRisk` from a route. It is the bare row write; the operations check the
  references and notify the assignee.
- Assume the table follows the template: its key is a single UUID `id` from `gen_random_uuid()`, not
  `id('prefix')` with `companyId`.

## How it connects

- **items, production** — `ItemRiskRegister` and `JobRiskRegister` show the card for an item and a job.
- **sales** — `CustomerRiskRegister` and `QuoteLineRiskRegister`.
- **purchasing** — `SupplierRiskRegister`.
- **resources** — the maintenance dispatch page shows the card for its work center.
- **access** — reading and creating need company membership only (`riskRegister` in
  `packages/database/src/authz/manifest.ts`); the page is `quality.risks`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- The quality module: `apps/erp/app/modules/quality/AGENTS.md`
