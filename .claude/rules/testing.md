---
paths:
  - "**/*.test.ts"
  - "**/*.test.tsx"
  - "**/*.test.sql"
  - "**/*-test-fixture.ts"
  - "tests/e2e/**/*.ts"
---

# Writing tests

## Before you write one: three questions

1. Which bug turns it red? Name a plausible mistake a future change could make. "Someone renames a mock" or "someone edits an applied migration" is not an answer.
2. What is the seam? One of the homes below. Not a private helper, not the call shape between two of our modules.
3. Where do the expected values come from? A worked example, a literal computed by hand, the spec, or an identity that must hold (debits = credits). Never the formula the code uses.

If you cannot answer all three, the test is a scratch proof. Keep it in your scratchpad or `.ai/runs/`, not the repo.

## Where a check lives

- A decision, calculation, parser or plan: a pure core test beside the code (`foo.ts` → `foo.test.ts`).
- Anything whose truth is in Postgres (posting, RLS, triggers, RPC results, ordering): an integration test in `tests/integration/**` (vitest) or `tests/integration/sql/*.test.sql`.
- A structural rule across many files ("every migration…", "no file imports…"): a conformance check in `ci/checks`.
- A user flow across pages: an e2e test in `tests/e2e/<module>/*.e2e.ts`. Run the ones your change reaches before you open a PR (`AGENTS.md`). CI runs them only when asked: `/e2e` on a PR, or Run workflow for main (`.github/workflows/browser-tests.yml`).
- "My change works": scratch, never committed. Driving the app with `/test` is scratch too.

## Do

- Write a test title as the rule it proves ("a line of another company is not found"), never as the mechanism. The titles of a module are its rule list: `vitest list` prints them.
- Extract the decision of glue code (load → decide → write) into a pure function that returns plain data, and assert that data. Typecheck and the integration test or flow cover the glue.
- Keep one fixture builder per file with overrides (`base({ ...overrides })`); each test states only what differs.
- Use `it.each` for inputs that hit one branch, and one `it` per branch.
- Assert the whole result with `toEqual`.
- Write expected values as literals or identities (`toBe(15)`). For money, start from a worked example in a comment.
- Test a shared rule once, where it lives, not again in every caller.
- Assert a string only when it is a contract (an API error code, a file name format, an external payload).
- Write one comment line on why the rule exists.
- When a test file grows larger than the code it tests, look for duplicate cases or pasted setup first.
- Test a component's rule by pulling it into a plain function (a `canSubmit`, say). Put interaction that must keep working in an e2e test.
- Fix a bug red then green: reproduce it first, then ask the three questions. A bug in a decision gets a committed test at that seam. A wiring bug (a wrong argument, a missing `await`) is usually covered by typecheck or an integration test.
- Put the proof of a fix (the failing run, then the passing one) in the commit message or the PR body's Evidence.
- When a test breaks on a refactor that did not change behaviour, delete it or move it to the seam.
- While you work, run `pnpm exec vitest run --sinceLastRun` in the package. Run the suite without it before you finish: it cannot see a file no test loaded.

## Mocks

- Stub only what a test process cannot reach: the network (stub global `fetch`), the clock (fake timers or an injected `now`), the filesystem (a temp dir), randomness (an injected seed).
- If the code needs the database, a job runner and Redis faked, extract the decision, or let an integration test cover it.
- A stateful in-memory fake at a data boundary is fine when it keeps rows, applies filters, and the test reads the resulting state.

## Integration tests

- Import `test` and `expect` from `tests/helpers/test.ts`. Its fixtures (`db`, `connect`, `transaction`, `pg`, `client`, `company`, `otherCompany`, `as`, `companies`) are documented there.
- Make everything else by calling a builder in `tests/helpers` (`createProjectCompany(db)`, `createLease(db, {…})`): a plain function that takes the connection and returns what it made.
- Start a company of your own from `insertCompany` (`tests/helpers/company.ts`).
- Name every row with `testId()` or a company's `prefix`. The run's teardown (`tests/helpers/setup.ts`) removes the run's rows. Put back what a later test in the file needs (a shared fixture's setting).
- Keep `tests/helpers/test.ts` and what it imports free of services, or `--changed` runs every integration test.
- Put setup that must skip the interceptors in `seed(company, (trx) => …)`. Reach a state through the real operations where you can.
- Call the real operation (`postReceipt`, the RPC, an insert as a role) and assert the business outcome (ledger rows, balances, what the role may see).
- Build every row a test needs, users and permissions too. CI migrates an empty database with no seed data.
- To fail a write part-way through an operation, use `withRefusedWrites` (`tests/helpers/database.ts`).
- Assert on your own company's rows. Files run in parallel against one database.
- Give a file its own environment variables in Vitest's comment: `// @vitest-environment-options {"CARBON_EDITION":"enterprise"}` (`tests/helpers/environment.ts`).
- Run code that opens its own transaction outside the `transaction` fixture. To run it with foreign keys and triggers off, use `connectWithoutTriggers(connect)`; to insert such rows, `withoutTriggers(db, …)`.
- A test that changes its session (a temp table, a `SET`, a session advisory lock) opens its own connection with `connect`, or undoes the change.
- Put back what a file stubs (`vi.unstubAllGlobals` in `afterAll`).
- Wait on the database with `vi.waitUntil`. Wait for one connection to block on another with `waitUntilBlocked` (`tests/helpers/row-lock-race.ts`).
- Assert sent Inngest events with `receivedEvents({ companyId })` and a failing send with `refusingEvents` (`tests/helpers/inngest-receiver.ts`).
- Put a file in the folder of the ERP module it tests (`tests/integration/inventory`), or in `mes`, `planning`, `integrations` or `platform`. A test that touches no database is a unit test beside its code.
- Mark a test that creates or drops a trigger or policy `ALONE` in `tests/vitest.config.ts`.
- Put what Postgres alone decides, row-level security above all, in `tests/integration/sql/*.test.sql`. A row it looks up belongs in `tests/integration/sql/setup.sql` or in the test.
- Reach the code under test through imports. Add a file a test depends on without importing it (SQL, a config the stack reads) to `forceRerunTriggers` in `tests/vitest.config.ts`.

## Never

- Never assert `toHaveBeenCalledWith` on our own collaborators.
- Never write a fake that replays a scripted queue of responses in a fixed order.
- Never paste the same long literal into several tests.
- Never name a test "works", "handles X correctly" or "regression for #1234".
- Never replace `React.useState`, mock the form kit, or grep rendered HTML for a library's markup.
- Never edit a test that broke on a refactor until it passes again.
- Never export another `test` from a fixture file, or `test.extend` for what a call can do.
- Never write an `afterAll` that deletes rows.
- Never hand-write an insert of `company`.
- Never re-read a row the test just inserted as the proof.
- Never drop or disable a trigger, and never run DDL on a shared table.
- Never mock `@carbon/env`, write `process.env` in a test file, or `vi.stubEnv` what `@carbon/env` reads on load.
- Never wait with a loop and a sleep.
- Never import by a `../../../../` path or a computed path (``import(`./${name}`)``).

## Copy from

- Decision tested by value: `planMachineTime` in `packages/ee/src/oee/engine.test.ts`.
- More: `getJournalPostingDecision` (`accounting-sync-operations.test.ts`), `decideJobStep` (`assembler-client.test.ts`), `apps/erp/app/modules/inventory/supersession-pick.test.ts`.
- `it.each` over one branch: `parseVerifiedRampMinorAmount` in `packages/ee/src/ramp/lib/__tests__/money.test.ts`.
- Worked money example: `apps/erp/app/modules/accounting/lease-liabilities.test.ts`.
- Stubbed `fetch`: `packages/ee/src/accounting/core/oauth-refresh.test.ts`.
- Stateful fake: `packages/ee/src/rules/sales/invoice-shipto.test.ts`.
