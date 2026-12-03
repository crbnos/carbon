---
paths:
  - "**/*.service.ts"
  - "**/*.server.ts"
  - "packages/jobs/**"
---

# Concurrency

Applies to any code that changes a status, a running total or a row another request can change at the same time: a double click, a retried job, a second tab, an API call next to the UI.

## Do

- Read the values you decide on after you take the row lock, never before. A lock taken after the read protects nothing.
- Lock the row you change, not a parent row. Another writer of the same row may not take the parent lock.
- In Kysely, lock with `.selectFrom("t")…forUpdate()` (or `.forNoKeyUpdate()`) inside the transaction. Then re-check the status or re-read the total under the lock.
- An UPDATE that moves a lifecycle status names the status it moves from (`.eq("status", "Open")`, or `.where("status", "=", "Sent")`). The caller refuses when no row changed (`maybeSingle()` empty, or `numUpdatedRows` is 0).
- Write a running total relatively in SQL (`` sql`"quantityIssued" + ${delta}` `` or `(eb) => eb("quantityIssued", "+", delta)`), or read it under the row lock and write it in the same transaction.
- Send an email, print, trigger a job or call an external API after the transaction commits.
- Give a create in an external system that can be retried (an Inngest step, a sync operation, a webhook) an idempotency key, so the retry finds the first create.
- When a protocol has several actors (a post and a void, a completion and a backflush, a close and a reopen), prove it with a database test that opens two connections. One holds the lock; the other runs the second writer and must wait or be refused. One connection serializes the writers and passes on the bug.
- Prove a retried external create with a database test that runs it twice.
- Register a fixed function and its test in `ci/checks/guarded-code.json`. A pull request that changes it then gets a CI warning that names the test.
- When the same mistake keeps coming back, turn it into a check in `@carbon/checks` (`ci/checks/AGENTS.md`).
- When a check flags a write that is safe for a reason it cannot see (a lock in a helper in another file, a claim on another column), restructure so the check can see it, or ask before you baseline it.
- A job that reads a row, does slow work, then writes a result: make the write conditional on the inputs it read (`IS NOT DISTINCT FROM … RETURNING id`); act only on rows returned.

## Never

- Never compute a total in JavaScript from a value you read earlier and write it back (`quantityIssued: line.quantityIssued + delta`). A writer that commits in between is lost or counted twice.
- Never send a side effect inside the transaction: a rollback leaves it sent, and a retry sends it again.
- Never add a new site to `ci/checks/src/conformance/baseline.json`. Fix the code.

## Enforced by a check

The checks read text, one function at a time. They cannot see a side effect or a protocol with several actors.

- `status-write-guarded`: a status UPDATE names the status it moves from, or the status is read under a lock taken before the write.
- `counter-write-relative`: a counter column (`COUNTER_COLUMNS`) is written relatively, or under a lock on the written table taken before the write.

## Copy from

- Lock, then re-check the status under it: `lockPostedReceipt` and its callers in `apps/erp/app/modules/inventory/inventory.service.ts`.
- Re-read a total after the lock the other writer takes: `issueJobOperationMaterials` reads `quantityIssued` again after `lockUntrackedDraws` (same file).
- Idempotency key on an external create: `idempotencyKey` in `packages/ee/src/accounting/core/operations.ts`. Internally a check is a key `<page>_<action>`, such as `sales.quotes_view` or `inventory.quantities_update`. A level holds these actions: View holds view; Create holds view and create; Edit holds view, create and update; Full holds all four. So `inventory.quantities_update` means Edit or Full on that page. The Items row in the grid is the `parts` module. Grants are rows of the `permission` table, one per role (`employeeTypeId`), person (`userId`) or API key (`apiKeyId`). A person's level is their own grant on the module if one exists, else their role's. The Admin system type resolves to Full and ignores grants.
- A count across rows (the last active Admin): lock every row of the set in one order, `lockActiveAdmins` (`packages/database/src/access/write.ts`), proven by `tests/integration/users/last-admin-concurrency.ee.test.ts`.

## See also

- `ci/checks/AGENTS.md` (the checks, the baseline, `guarded-code`)
- `.claude/rules/database-patterns.md` (Kysely transactions)
