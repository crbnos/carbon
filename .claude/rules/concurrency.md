---
paths:
  - "**/*.service.ts"
  - "**/*.server.ts"
  - "packages/jobs/**"
  - "packages/database/supabase/migrations/**"
---

# Concurrency

Two requests can run the same code on the same row at the same time: a double
click, a retried job, a second tab, an API call next to the UI. Each rule below
is a bug that shipped. The checks in `@carbon/checks` fail new code that breaks
the first three. They read text, so they see one function at a time. When a
protocol has several actors (a post and a void, a completion and a backflush,
a close and a reopen), prove it with a database test that opens two
connections: one holds the lock, the other runs the second writer and must
wait or be refused (`e2e/database/accounting/period-close-concurrency.test.ts`).
One connection serializes the writers and passes on the bug. Register the
fixed function and its test in `ci/checks/guarded-code.json`: a pull
request that changes it then gets a warning in CI that names the test. When the
same mistake keeps coming back, run the `find-repeated-mistakes` skill
(`.claude/skills/find-repeated-mistakes/SKILL.md`) to turn it into a check.

## 1. Lock, then read

Read the values you decide on after you take the lock, never before. A lock
taken after the read does not protect the read. Lock the row you change, not a
parent row: a different writer of the same row may not take the parent lock.

- Kysely: `.selectFrom("t")…forUpdate()` (or `.forNoKeyUpdate()`) in the
  transaction, then re-check the status or re-read the total.
- Examples: `lockPostedReceipt` and the posting that re-checks the receipt's
  status under it. A lock without the re-check is not enough: the invoice void
  locked the invoice and never read its status, so a second void reversed it
  again (578c411ffe). A lock on the wrong row is not enough either:
  `issueJobOperationMaterials` locked the operation, but the job's backflush
  takes the draw locks, so the fix reads `quantityIssued` again after
  `lockUntrackedDraws` (f92d1b24fa).
- A count across rows: `lockActiveAdmins` (`@carbon/database/access-write`)
  finds the company's Admin role (`companyAdminTypeId`) and locks every
  employee on it in `employee.id` order. Then it reads which of them are
  active. A person write that can move a type (`writeAccessGrants` with
  `employeeType`) and a deactivation (`deactivateEmployeeAs`, `@carbon/auth`)
  both take it unconditionally, before the person's own row, so two writers
  that would each remove a different last Admin wait for each other. Both lock
  in the same order, so they never deadlock. A person moved onto Admin after
  the lock is missing from its list: the writer locks again, which cannot
  deadlock because it already holds the other Admin rows. Proven by
  `e2e/database/users/last-admin-concurrency.ee.test.ts`.
- Enforced by `status-write-guarded` and `counter-write-relative` (a lock on
  the written table counts only when it comes before the write). For a status,
  the lock counts only when the status is read under it: the locked select
  names the column (`.select("status")`, `.where("status", …)`, `selectAll()`),
  or a later statement reads it (`locked?.status`, a second select).

## 2. Guard the status in the UPDATE

An UPDATE that moves a lifecycle status names the status it moves from, and
the caller refuses when no row changed.

```ts
const moved = await client
  .from("accountingPeriod")
  .update({ closeStatus: "Locked" })
  .eq("id", periodId)
  .eq("companyId", companyId)
  .eq("closeStatus", "Open")
  .select("id")
  .maybeSingle();
if (!moved.data) return refuse("Only open periods can be locked");
```

Kysely: `.where("status", "=", "Sent")`, then check `numUpdatedRows`. Or lock
the row first (rule 1) and re-check the status under the lock.

- Enforced by `status-write-guarded`. Fixed bugs: de82a88cc6 (period
  lock/unlock), 2c9ef0dd8f (quote conversion), bbe8dfd6a9 (receipt post).

## 3. Write running totals relatively, or under the lock

Do not compute a total in JavaScript from a value you read earlier and write it
back (`quantityIssued: line.quantityIssued + delta`). A writer that commits
between your read and your write is lost or counted twice.

- Write it in SQL: `` sql`"quantityIssued" + ${delta}` `` or
  `(eb) => eb("quantityIssued", "+", delta)`.
- Or read the total under the row lock (rule 1) and write it in the same
  transaction.
- Enforced by `counter-write-relative` (`quantityIssued`, `quantityReceived`,
  `quantityShipped`, `quantitySent`, `quantityInvoiced`, … — `COUNTER_COLUMNS`).
  Fixed bugs: ca513209d8 and f92d1b24fa (`issueJobOperationMaterials`).

## 4. Side effects after commit; an idempotency key on a retried external create

- Send an email, print, trigger a job or call an external API after the
  transaction commits. Inside it, a rollback leaves the email sent, and a retry
  sends it again.
- A create in an external system that can be retried (an Inngest step, a sync
  operation, a webhook) carries an idempotency key, so the retry finds the
  first create instead of making a second one (`idempotencyKey` in
  `packages/ee/src/accounting/core/operations.ts`).
- No check enforces this rule: a side effect is usually a call to another
  function, which a text check cannot follow. Review it, and prove a retried
  create with a database test that runs it twice.

## When a check flags your code

Fix the code; do not add it to the baseline. The baseline
(`ci/checks/src/conformance/baseline.json`) holds only the sites that
existed when the checks were added. If the write is safe for a reason the
check cannot see (a lock taken in a helper in another file, a claim on another
column), restructure so the check can see it, or ask before you baseline it.
