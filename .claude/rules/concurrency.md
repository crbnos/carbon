---
paths:
  - "**/*.service.ts"
  - "**/*.server.ts"
  - "packages/jobs/**"
---

# Concurrency

## Do

- Read the values you decide on after you take the row lock, never before. A lock taken after the read protects nothing.
- Lock the row you change, not a parent row. Another writer of the same row may not take the parent lock.
- In Kysely, lock with `.selectFrom("t")…forUpdate()` (or `.forNoKeyUpdate()`) inside the transaction. Then re-check the status or re-read the total under the lock.
- Send an email, print, trigger a job or call an external API after the transaction commits.
- Give a create in an external system that can be retried (an Inngest step, a sync operation, a webhook) an idempotency key, so the retry finds the first create.
- When a protocol has several actors (a post and a void, a completion and a backflush, a close and a reopen), prove it with a database test that opens two connections. One holds the lock; the other runs the second writer and must wait or be refused. One connection serializes the writers and passes on the bug.
- Prove a retried external create with a database test that runs it twice.
- Register a fixed function and its test in `ci/checks/guarded-code.json`. A pull request that changes it then gets a CI warning that names the test.
- When a check flags a write that is safe for a reason it cannot see (a lock in a helper in another file, a claim on another column), restructure so the check can see it, or ask before you baseline it.
- A job that reads a row, does slow work, then writes a result: make the write conditional on the inputs it read (`IS NOT DISTINCT FROM … RETURNING id`); act only on rows returned.

## Never

- Never send a side effect inside the transaction: a rollback leaves it sent, and a retry sends it again.
- Never add a new site to `ci/checks/src/conformance/baseline.json`. Fix the code.

## Copy from

- Lock, then re-check the status under it: `lockPostedReceipt` and its callers in `apps/erp/app/modules/inventory/inventory.service.ts`.
- Re-read a total after the lock the other writer takes: `issueJobOperationMaterials` reads `quantityIssued` again after `lockUntrackedDraws` (same file).
- Idempotency key on an external create: `idempotencyKey` in `packages/ee/src/accounting/core/operations.ts`.
- Two-connection test: `tests/integration/accounting/period-close-concurrency.test.ts`.
