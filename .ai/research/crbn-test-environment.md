# crbn test: a test environment from containers

Research for `crbn test`, 2026-12-02. Sources: three spikes on a laptop
(Apple silicon, Docker Desktop), CI runs of crbnos/carbon#2407, the
testcontainers-node source at v12.2.2, and public writing on test databases.

## Measured: where a test environment spends its time

### CI today (ubuntu-latest, 4 cores)

| Step | Browser tests (per shard) | Database tests (one job) |
|---|---|---|
| Checkout and `pnpm install` | 30–35 s | 35 s |
| Start the stack: pull, boot, migrate, RLS sync, seed | 85–170 s | 28–33 s (no seed) |
| Install the browser | 33–65 s, beside the stack | — |
| Run the tests | 4–7 min | 37–119 s |

A browser run took 8m 38s on four shards with prebuilt app images. Four
database shards took 223 s and 224 s. One database job took 227 s and 244 s.
Each shard pays about 115 s of setup, so the shards saved no wall time.

### Spike: the stack from Testcontainers

| Step | Time |
|---|---|
| Start Supabase Postgres and Redis | 2.9–4.3 s |
| Service schemas, 1,583 migrations, RLS sync | 13.4–13.6 s |
| Start GoTrue, PostgREST and the gateway | 1.9–2.2 s |
| Seed the demo company and the test user | 7.9 s |
| Commit Postgres as an image | 4.0–10 s |
| Start Postgres from that image | 0.7–1.6 s |
| Clone a database from a template in the same server | 0.5 s |
| The whole stack from the image, test user signed in | 1.6 s |

- The data is the same after the restore: tables, migrations, policies,
  companies, users and auth users.
- The image is about 330 MB larger than the Supabase Postgres image.
- Only Postgres holds state. GoTrue, PostgREST and the gateway start again
  on the restored database with no other step.

### Spike: a newly onboarded company

- The test sign-in works for a user who has no company. The user goes to
  onboarding.
- On a stack with no demo company, onboarding signed the new user out on the
  company step. The fix is in crbnos/carbon#2407 (a1d327cd73).
- A new company has the chart of accounts, payment terms and fixed asset
  classes. Net 30 and Rental Fleet are among them. It also has supplier
  stages and one location, Headquarters.
- A new company has no process, work center, customer type, supplier type
  or item posting group. Its accounting is provisional: no cutover date.
- All 36 browser tests failed at their first step on the onboarded company.
  A picker had nothing to pick: supplier types (17 tests), item posting groups
  (11 tests) or customer types (7 tests).

## Found in the code

- `crbn e2e` (`packages/dev/src/commands/e2e.ts`) builds the database the
  database tests use. It writes `.env.local` with fixed ports, so it cannot
  run in a checkout that has a stack.
- `service-schemas.sql` has GoTrue's tables but not the rows of
  `auth.schema_migrations`. GoTrue started on it runs its migrations again
  and fails. `crbn e2e` never starts GoTrue, so this did not show before.
- The Supabase CLI asks the database for TLS whatever the URL says. It needs
  `PGSSLMODE=disable` (`crbn e2e` already sets it).
- The seed and the planning script load the checkout's `.env.local`. A
  variable that the caller sets wins over the file.
- The test sign-in (`allowsBypassSignIn`) needs every address on this
  machine. Testcontainers publishes ports on `localhost`, so that holds.

## testcontainers-node 12.2.2

- `GenericContainer`, `Network` and network aliases do what the spikes need.
- `startedContainer.commit({ repo, tag, deleteOnExit })` makes an image of a
  running container. `deleteOnExit` is true by default; set it to false to
  keep the image.
- The Postgres module's `snapshot()` and `restoreSnapshot()` use template
  databases. They refuse the database named `postgres`, which the Supabase
  image uses. They keep nothing between processes.
- `withReuse()` matches a container by a hash of its settings. It does not
  join a reused container to a new network, and its lock does not cover
  parallel processes.
- Since 12.0.0 the default wait is the image's health check. The Supabase
  image checks every 2 s, so set a wait of our own.
- `DockerComposeEnvironment` runs the `docker compose` command, so `extends`
  and profiles work. Its waits take container names (`postgres-1`), not
  service names.
- Vitest: start containers in `globalSetup`, give their addresses to the
  tests with `project.provide`, stop them in teardown.
- Node 22.22 or later. Host networking works on Linux only.

## Public practice

- Migrate once, then copy the result for each test or worker. Postgres makes
  a database from a template in tens of milliseconds (pgtestdb, IntegreSQL).
- Run browser tests in the Playwright image of the exact Playwright version,
  so the job installs no browser.
- Shard browser tests and merge the reports. Each shard pays its setup again,
  so measure before adding shards.
- Testcontainers Cloud runs the containers off the CI machine. Its parallel
  mode is not in the free plan.

## Sources

- https://github.com/testcontainers/testcontainers-node (v12.2.2)
- https://node.testcontainers.org
- https://playwright.dev/docs/ci
- https://playwright.dev/docs/test-sharding
- https://github.com/peterldowns/pgtestdb
- https://github.com/allaboutapps/integresql
- https://testcontainers.com/cloud/docs/
- https://dev.to/mfbmina/testcontainers-improving-e2e-tests-53e2
