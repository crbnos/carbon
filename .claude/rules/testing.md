---
paths:
  - "**/*.test.ts"
  - "**/*.test.tsx"
  - "**/*.test.sql"
  - "**/*-test-fixture.ts"
  - "e2e/ui/**/*.ts"
---

# Writing tests

How a Carbon test is written, and when one is written at all. A 2026-10 audit
of ~900 test files found most of them sound, but a recurring fifth that only
confirmed the change they shipped with: regexes over applied migrations, mock
call counts, constants echoed back, the same rule re-tested in three
providers. This page is the house style that keeps those out.

## Before you write one: three questions

1. **Which bug turns it red?** Name a plausible mistake a future change could
   make. "Someone renames a mock" or "someone edits an applied migration" is
   not an answer.
2. **What is the seam?** One of the homes below. Not a private helper, not
   the call shape between two of our own modules.
3. **Where do the expected values come from?** A worked example, a literal
   you computed by hand, the spec, an identity that must hold (debits =
   credits). Never the same formula the code uses.

If you cannot answer all three, the test is a **scratch proof**: it showed you
your change works, and it goes in your scratchpad or the run log
(`.ai/runs/`), not the repo. That is fine. A proof you needed once is not a
regression guard.

## Where a check lives

| What you are protecting | Home | Runs |
|---|---|---|
| A decision, calculation, parser, plan | **Pure core** test next to the code (`foo.ts` → `foo.test.ts`) | every `pnpm test` |
| Anything whose truth is in Postgres: posting, RLS, triggers, RPC results, ordering | **Database test**: `e2e/database/**` (vitest) or `e2e/database/sql/*.test.sql` | CI's Database tests job (`database-tests.yml`) and a local database |
| A structural rule across many files ("every migration…", "no file imports…") | **Conformance check** in `ci/checks` | `pnpm test` (`@carbon/checks`) |
| A user flow across pages that must keep working | **Browser test**: `e2e/ui/<module>/*.e2e.ts` | by hand before a pull request, `pnpm --filter @carbon/e2e ui`. CI runs them for every commit on main once its images are built, and for a pull request only when someone comments `/e2e` (`.github/workflows/browser-tests.yml`) |
| "My change works" | **Scratch** | never committed |

Driving the app with `/test` proves the change in front of you and nothing
after it: that is scratch. How a feature behaves is written in its tests and
their comments, which fail when it changes; a note beside them goes stale and
nothing says so. `.ai/playbooks/` holds such notes, one for each flow no test
covers whole yet: add none, never count one as proof, and delete one with the
test that replaces it.

`ci/checks` is the only place a test may read source or migration text.
Anywhere else, a regex over a `.sql` or `.ts` file is a change detector: an
applied migration never changes, and a later migration can redefine the
object while the test stays green.

## The house style

**Pull the decision out, test it by value.** Glue (load → decide → write)
gets its decision extracted into a pure function that returns plain data,
and the test asserts that data. The glue itself is covered by typecheck and
the database test or flow that uses it.

```ts
// packages/ee/src/oee/engine.test.ts
it("inserts a closed event for a run that starts and ends in one sync", () => {
  const result = planMachineTime(
    base({
      changes: [
        { state: "Running", changedAt: t("10:00:00") },
        { state: "Idle", changedAt: t("10:30:00") }
      ]
    })
  );
  expect(result.writes).toEqual([
    {
      kind: "insertMachineEvent",
      jobOperationId: "A",
      startTime: t("10:00:00"),
      endTime: t("10:30:00")
    }
  ]);
});
```

Other good models: `getJournalPostingDecision` in
`packages/jobs/.../accounting-sync-operations.test.ts`, `decideJobStep` in
`tasks/assembler-client.test.ts`, `supersession-pick.test.ts`.

**One fixture builder per file, with overrides.** `base({ ...overrides })`
holds the valid default; each test states only what differs. Never paste the
same 30-line literal into six tests.

**A table for inputs that hit one branch, an `it` per branch.**

```ts
it.each([undefined, null, Number.NaN, 12.34])(
  "rejects absent or ambiguous bare-number value %s",
  (value) => expect(parseVerifiedRampMinorAmount(value, "Amount").ok).toBe(false)
);
```

**Names are behaviour sentences.** "closes the open event when the machine
goes idle". Not "works", not "handles X correctly", not "regression for
#1234". The name must match what the test asserts.

**Assert the whole result.** `toEqual` on the returned value catches the
field you forgot. `toBeDefined()`, `toBeTruthy()` and `typeof x ===
"function"` prove almost nothing.

**Expected values are literals or identities.** `toBe(15)`, not
`toBe(items.reduce(...))`. For money, a worked example in the comment is
better than a computed expectation (`lease-liabilities.test.ts` starts from
the spec's example and checks maturity − interest = liability).

**Test a shared rule once, where it lives.** A label fallback in
`core/card-charge-source.ts` is tested there, not again in the QuickBooks,
Xero and Rillet tests.

**Don't pin copy.** UI text, descriptions and messages change for good
reasons. Assert a string only when it is a contract (an API error code, a
file name format, an external payload).

**Comments say why the rule exists, in one line.** Not the history of the
change, not which PR added it.

**Size follows the logic.** A test file larger than the code it tests usually
has duplicate cases or pasted setup. Look before adding more.

## Mocks

Stub only what a test process cannot reach:

- the network: stub global `fetch` (`core/oauth-refresh.test.ts`)
- the clock: fake timers or an injected `now`
- the filesystem: a temp dir
- randomness: an injected seed

Never mock a first-party module (`vi.mock("./x")`, `vi.mock("../x.service")`,
`vi.mock("~/...")`). If the code needs the database, a job runner and Redis
faked to be testable, extract the decision instead, or let a database test
cover it. Asserting `toHaveBeenCalledWith` on our own collaborators pins the
wiring and passes while the rule is wrong.

A **stateful in-memory fake** at a data boundary is fine when it keeps rows,
applies filters, and the assertions read the resulting state
(`rules/sales/invoice-shipto.test.ts`, `accounting-master-sync-loop.test.ts`).
A fake that replays a scripted queue of 18 responses in a fixed order is not:
any reorder of queries breaks it, and it cannot catch a filtering bug.

Mocks that exist only so the module can be imported (`@lingui/core/macro`,
`@carbon/env`, `@carbon/logger`) are an import-graph problem. Import the
smaller module, or fix the side effect at import time. Don't copy the mock
into the next file.

## Component tests

Test a component's rule by pulling it into a function (`deriveRows`,
`canSubmit`) and testing that. A test that replaces `React.useState`, mocks
the form kit, or greps rendered HTML for a library's markup tests the mocks.
Interaction that must keep working belongs in a browser test (`e2e/ui`).

## Database tests

- Import `test` and `expect` from `e2e/helpers/test.ts`. It is
  Vitest's `test` with fixtures for what a test holds, made only for a test that
  names them and released when it ends:

  | Fixture | What it is |
  |---|---|
  | `db` | the worker's connection: ONE, which every trigger and posting of the test shares, and which the next test uses too. For `test.beforeAll` as well |
  | `connect` | opens one more, for a race: two `Promise.all` posts over `db` run one after the other |
  | `transaction` | a transaction rolled back at the end (`{ db, client }`), for DDL or rows no other test may see |
  | `pg` | a `pg` client on a connection of its own, for code that takes one |
  | `client` | the local PostgREST as the service role |
  | `company`, `otherCompany` | a company each, with accounts, items and partners |
  | `as` | callers of `company`: `as.system()`, `as.employee({…})`, `as.apiKey({…})` |
  | `companies` | both companies, `client` and `as`, for a helper that takes them all |

  A test never skips itself for want of a database: the run refuses to start
  without one (`e2e/helpers/setup.ts`).
- Everything else a test needs it makes by calling a builder of `e2e/helpers`
  (`createProjectCompany(db)`, `createLease(db, {…})`): a plain function that
  takes the connection and returns what it made. Do not export another `test`
  from a fixture file, and do not `test.extend` for what a call can do. A
  company of your own starts from `insertCompany` (`e2e/helpers/company.ts`), never
  a hand-written insert of `company`.
- Nothing cleans up after itself. `testId()` makes every id from the run's name,
  and the run's teardown (`e2e/helpers/setup.ts`) removes all of the run's
  rows at once; on CI the database is thrown away. So name a row with `testId()`
  or a company's `prefix`, give a person an email made from it, and write no
  `afterAll` that deletes. What a later test in the file needs put back (a
  shared fixture's setting) is not cleanup: put it back.
- `test.ts` and what it imports reach no service: CI's `--changed` would run
  every database test for a change to it.
- Setup that must skip the interceptors goes through `seed(company, (trx) => …)`,
  which turns them off for its own transaction, never the session: such rows can
  be states the app never produces, so reach a state through the real operations
  where you can.
- Call the real operation (`postReceipt`, the RPC, an insert as a role) and
  assert the business outcome (ledger rows, balances, what the role may see).
  Re-reading a row the test itself just inserted proves nothing.
- Build every row a test needs, users and permissions too. CI runs the suite
  on a freshly migrated database that holds no seed data.
- The test role (`postgres`) does not own the tables: it can create a
  trigger on one but never drop or disable it. To fail a write part-way
  through an operation, use `withRefusedWrites` (`e2e/helpers/database.ts`).
  DDL on a shared table also blocks every test running at the same time, and
  PostgREST's schema reload behind it stalls their PostgREST calls.
- Test files run in parallel against one database. Assert on your own
  company's rows; a count over a whole table changes under you.
- A posting run from handles (`invokePosting(handlesOf(…))`) builds its
  service-role client from `@carbon/env`, which the vitest config points at the
  local stack for every database test. Never mock `@carbon/env` for it: files
  share loaded modules, so a `vi.mock` does not reach one loaded before it.
- A file that needs its own environment variables says so, in Vitest's own
  comment: `// @vitest-environment-options {"CARBON_EDITION":"enterprise"}`. They
  are set before any module loads (`e2e/helpers/environment.ts`), and Vitest
  runs such files in workers of their own. Never write `process.env` in a test
  file, and never `vi.stubEnv` what `@carbon/env` reads as it loads.
- Code that opens a transaction of its own cannot run in the `transaction`
  fixture. Where it must also run with foreign keys and triggers off, give it
  `connectWithoutTriggers(connect)`; to insert such rows, `withoutTriggers(db, …)`.
- Nothing is put back on `db` between tests. A test that changes its session
  (a temp table, a `SET`, a session advisory lock) opens a connection of its own
  with `connect`, or undoes it.
- The tests of one file run in order, and files share loaded modules: put back
  what a file stubs (`vi.unstubAllGlobals` in `afterAll`).
- To wait on the database use `vi.waitUntil`, never a loop with a sleep. To wait
  for one connection to block on another, `waitUntilBlocked`
  (`e2e/helpers/row-lock-race.ts`).
- Inngest events go to a receiver in the worker (`e2e/helpers/inngest-receiver.ts`),
  never to Inngest's cloud. Assert what was sent with `receivedEvents({ companyId })`,
  and a failing send with `refusingEvents`. Never mock `trigger` or the client.
- Import the app as `~/…`. A package file it does not export is `@packages/…`
  (`@packages/jobs/src/…`), the MES app is `@mes/…` and a shared helper is `@e2e/helpers/…`: aliases of
  `e2e/tsconfig.json` and `apps/erp/tsconfig.json` (which typechecks these files)
  for tests alone (`no-restricted-imports` refuses them
  in `app/`). Never a `../../../../` path.
- A test of MES code that writes lives in `e2e/database/mes`. MES imports its
  own modules as `#/…` (`imports` in its package.json), which resolves from the
  file that says it, so the ERP typechecks the MES code a test reaches.
- A test that creates or drops a trigger or policy runs alone (`ALONE` in
  `e2e/vitest.config.ts`): Supabase's hook on those locks
  `storage.buckets` and `realtime.messages` until the transaction ends.
- Run: `SUPABASE_DB_URL=… pnpm --filter @carbon/e2e exec vitest run <file>`.
- CI: the "E2E: database" workflow (`.github/workflows/database-tests.yml`)
  runs on every pull request that changes `apps/erp` or a package, on one
  runner. A pull request runs only
  the test files its change affects (`vitest --changed`, against the base it
  merges into): those that import a changed file. It runs the whole suite when
  it changes a file every test depends on without importing it: anything under
  `packages/database`, `packages/dev` or `packages/config`, any `package.json`
  or `tsconfig*.json`, the lockfile, `pnpm-workspace.yaml`,
  `patches/`, `.nvmrc`, `lingui.config.js`, the vitest config or the workflow
  (`forceRerunTriggers` in `e2e/vitest.config.ts`). A manual run and the
  nightly run on main run the whole suite. The log says which, and why. With
  none affected, the job passes and says so without building a database.
  Otherwise `crbn e2e` (`packages/dev/src/commands/e2e.ts`) builds an empty
  database: Postgres, Redis (it keeps nothing), PostgREST and the gateway, with
  the auth, storage and realtime schemas loaded from a file and the broadcast
  and search-index triggers off (`packages/dev/src/services/test-database.ts`).
  The nightly run adds `--all-triggers`, which leaves those triggers on. It runs
  in any checkout with no stack of its own, beside the others' stacks.
- A file lives in the folder of the ERP module it tests (`e2e/database/inventory`),
  or in `mes`, `planning` (MRP), `integrations` or `platform` (auth, service
  functions, backups, events). One that touches no database is a unit test and
  goes beside its code.
- `e2e/database/sql/*.test.sql`: what Postgres alone decides, row-level security
  above all. Each runs in a transaction it rolls back. CI runs them all after the
  vitest ones, as the migrations' owner, on `sql/setup.sql`'s rows; a row a test
  looks up belongs there or in the test.
- So a database test reaches the code it tests through imports: never read a
  source file, and never import by a computed path (``import(`./${name}`)``);
  `--changed` follows neither, and the test would not run when that code
  changes. A file a test depends on without importing it (SQL, a config the
  stack reads) belongs in `forceRerunTriggers`.

## Running tests while you work

`pnpm exec vitest run --sinceLastRun` in the package runs the tests whose loaded
files changed since they last ran, and those that failed then, whatever you
committed in between. The first run in a checkout runs everything. Run the
suite without it before you finish: it cannot see a file no test loaded.

## Bug fixes

Reproduce the bug first, red then green. Then ask the three questions. A bug
in a decision gets a committed test at that decision's seam. A wiring bug (a
wrong argument passed between two of our modules, a missing `await`) usually
has no honest committed test: typecheck or the database test covers it.
Record the proof in the run log and say so in the commit message.

## When a test breaks on a refactor

If behaviour did not change, the test was pinned to the implementation.
Delete it or move it to the seam. Don't edit it until it passes again.

## Enforced

`ci/checks` flags, outside its own directory:

- `test-reads-source`: a test reading `.sql`, `.ts` or `.tsx` files as text
- `test-mocks-own-module`: `vi.mock` / `vi.doMock` of a relative or `~/` path, of
  a `@carbon/*` package, or of a package that does not resolve
- `database-tests-home`: a test outside `e2e/database` that skips
  itself without a database, so no CI job runs it
- `no-silent-test-pass`: a bare `return` guarded by a missing-value test
  (`if (!client) return;`, `== null`, `.length === 0`) at the top of a test
  case's callback, which reports the case passed without running it. Use
  `it.skipIf(!client)(…)` or a fixture that skips, or assert the value exists. Hooks may still return early: the cases they set up skip.

Existing cases of the first two sit in the baseline. Don't add new ones.
`no-silent-test-pass` has no baseline.
