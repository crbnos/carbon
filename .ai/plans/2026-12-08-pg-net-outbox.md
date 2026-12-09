# Pilot: replace pg_net with a transactional outbox

Step 1 of the Supabase-removal pipeline: the contract the replacement must keep.
`pnpm db:doctor -- --tag pg_net` lists what this retires.

## What depends on pg_net

One function sends every HTTP request the database makes:
`util.send_inngest_event(p_name text, p_data jsonb)`. It reads the Inngest event
URL from Vault (`inngest_event_url`) and calls `net.http_post`.

Its 12 callers do not change:

| Kind | Callers |
|---|---|
| Triggers (wake on write) | `util.wake_event_queue` (from `dispatch_event_batch`), `sync_job_complete_or_canceled`, `queue_kanban_level_checks`, `sync_kanban_level_check`, `queue_model_pipeline`, `queue_pmi_inspection_plans` |
| pg_cron sweepers | `util.sweep_embedding_queue`, `sweep_notification_digest`, `sweep_workflow_run_retention`, `sweep_kanban_levels`, `reap_model_pipeline`, `sweep_timesheet_missing_time` |

External callers:

- CI deploys and `crbn up` call `public.set_inngest_event_url(url)`: CI calls it
  over PostgREST, and `crbn` from `packages/dev/src/services/migrations.ts`. The
  seed calls it from `packages/database/src/seed.ts`.
- Two SQL tests read `net.http_request_queue` to see that an event was sent:
  `tests/integration/sql/model-pipeline.test.sql` and
  `pmi-inspection-plans.test.sql`. `setup.sql` writes the Vault secret.

## The contract

| # | Behavior today | Kept? |
|---|---|---|
| C1 | Signature `util.send_inngest_event(text, jsonb) → void`; callers unchanged | Kept |
| C2 | Delivers `POST {name, data}` to the Inngest event API; `data` null becomes `{}` | Kept |
| C3 | Transactional: sent only if the caller commits, never before the commit | Kept |
| C4 | Never raises into the caller: a write never fails on a push | Kept |
| C5 | With no event URL set, does nothing and logs | Kept: the relay does not send without Inngest configured; rows are pruned |
| C6 | Sent about a second after the commit. The event-queue doorbell depends on this: a cron would add up to a minute | Kept: the relay is woken by `NOTIFY` on commit |
| C7 | At most once: pg_net does not retry, and a failed send is lost | **Changed, on purpose:** at least once, with the outbox row id as the Inngest event `id`, so Inngest drops a duplicate |
| C8 | `set_inngest_event_url` stores the URL in Vault | Kept, still callable during the transition; removed with the old path |

## Design

1. `util.send_inngest_event` inserts a row into `util."eventOutbox"` (`id`, `name`,
   `data`, `createdAt`, `attempts`, `lastError`) and calls
   `pg_notify('event_outbox', '')`. Both are transactional (C3), so neither
   happens if the caller rolls back. The function catches every error (C4).
2. A relay in the ERP service process listens on `event_outbox` and also polls
   every few seconds, in case a notify is missed. To claim a batch it runs
   `DELETE ... WHERE id IN (SELECT id ... FOR UPDATE SKIP LOCKED LIMIT n) RETURNING *`
   in a transaction. It sends the batch to Inngest with `inngest.send`, each event
   with `id` = the row id, then commits. If the send fails, it rolls back: the rows
   come back with `attempts + 1`, and it tries again later with backoff.
   `SKIP LOCKED` lets several ERP instances run the relay with no double claim.
   The Inngest event id makes a send that succeeded, followed by a failed commit,
   safe to repeat (C7).
3. An Inngest cron function drains the outbox every minute with the same claim
   code. On ECS the relay sends first and the cron finds nothing. On a serverless
   deployment (ERP on Vercel enters through `server/app.ts`, not `server/node.ts`,
   so no relay starts) the cron is the only sender. Events still arrive, within
   a minute instead of a second.
4. A setting chooses the transport during the transition: `pg_net` (today) or
   `outbox`. Migrations deploy before the ECS services do, so the new path must
   not be on before a relay runs. Order: ship both paths, deploy the relay, change
   the setting, wait, then remove pg_net, the Vault secret and
   `set_inngest_event_url`.

## Verification

- A black-box test: a capture server stands in for the Inngest event API. It
  checks C2–C5 by committing, rolling back, sending null data and leaving the
  event key unset. The test passes on `pg_net` before any change, then on the
  outbox.
- The two SQL tests read sent events through one helper rather than
  `net.http_request_queue`.
- Full stack: an event-system write (for example, a webhook subscription on a
  table) reaches the Inngest dev server and its handler runs, on both transports.
- `db:doctor` shows `pg_net` at zero, with the extension dropped, after the
  removal step.

## Decision needed

Where the relay runs. Recommended: inside the ERP service (`server/node.ts`),
with the cron as the backstop. ERP is already long-running on ECS and already
has the database and the Inngest client. A self-hosted fork runs ERP anyway, so
no fork has to deploy anything new. The alternative is a new ECS service: it
keeps background work out of the web process, but every deployment needs new
infrastructure.

## Step 2 results

`tests/integration/platform/database-events.test.ts` holds the contract. It
passes on pg_net, on a fresh test stack (8 of 8) and on the dev database.
A receiver on the host stands in for the event API. The database reaches it at
`inet_client_addr()`, the address the test's own connection comes from, so the
test needs no Docker names. It runs alone, because it points the database's
event API at its own receiver.

It catches a broken transport. Two mutations of `util.send_inngest_event`, on
the dev database, then restored:

| Mutation | Tests that failed |
|---|---|
| Send `data` as given, with no `COALESCE` to `{}` | null data arrives as an empty object |
| Send through `dblink` in a transaction of its own, which commits at once | is sent after the commit; a rolled-back event is never sent |

The test does not cover C7 (retry after a refused send): pg_net does not retry.
Step 3 adds that test with the outbox.

Handlers against duplicates (C7). The database sends 9 event names. Doorbells and
sweeps recompute their state, so a duplicate does nothing: `event-queue.process`,
`embedding-queue.process`, `notification-digest.process`,
`timesheet-missing-time.process`, `workflow-run-retention.process`,
`kanban.level-check`. A reaper already sends `model-optimize` again.
`pmi-inspection-plan` checks that the plan exists. `carbon/notify` is not
idempotent: a duplicate is a second notification. A duplicate needs a resend after
Inngest's 24-hour dedup window, so Inngest was unreachable for more than a day.
In that case pg_net loses the notification.

## Step 3 results

| Piece | Where |
|---|---|
| Outbox table, transport switch, `send_inngest_event` with both paths | `packages/database/supabase/migrations/20261209001419_event-outbox.sql` |
| Claim with a lease, send, delete; backoff on failure; prune after 3 days; LISTEN loop | `packages/jobs/src/event-outbox.ts` |
| Cron backstop, every minute | `packages/jobs/src/inngest/functions/events/outbox.ts` |
| Relay in the ERP process, not on Vercel or under vitest, `CARBON_EVENT_RELAY=off` | `apps/erp/app/utils/event-outbox-relay.server.ts` |

Tests, on a fresh test stack: 19 of 19. The 8 contract tests pass over pg_net
and over the outbox. Three more tests are for the outbox only. A refused event is
sent again. Two relays send each of 300 events once. An event that was sent but
not deleted goes again with the same id. The 51 SQL test files pass on the
default transport, pg_net.

Full stack, dev database set to `outbox`: the ERP's relay (started from
`entry.server.tsx`) sent a wake to the Inngest dev server within a second. Its
`external_id` is the outbox row id, and Inngest started a `carbon-event-queue`
run. In this container the run did not finish: the dev server logs "Unable to
reach SDK URL" for events from either transport.

Before the contract PR:

- The SQL tests `model-pipeline` and `pmi-inspection-plans` read
  `net.http_request_queue`. They pass while the test database is on pg_net. They
  must read `util."eventOutbox"` once pg_net is removed.
- Rollout: deploy, check that each ERP instance has a `LISTEN event_outbox`
  session, then run `UPDATE util."eventTransport" SET transport = 'outbox'`.
  To go back, run the same statement with `'pg_net'`. Rows already written are
  still sent.

## Adversarial review

A read-only reviewer was given the contract and the outbox files.

Fixed:
- The LISTEN client's `error` handler was `once`. pg can emit `error` twice
  when a socket resets, and the second one was unhandled and crashed the
  process. It is now a persistent handler, attached before connecting, with
  `keepAlive` so that a silently dead connection is noticed.
- One event that Inngest refuses failed its whole batch every time, and the
  events beside it were pruned after 3 days. Now, when a batch fails, its
  events are sent one at a time, stopping after 3 failures in a row (an
  outage). Batches are also capped at 256 KiB. Tests: "an event the event API
  refuses does not hold back the rest of its batch" and "large events go in
  more than one request".
- Pruning only ran in the Inngest cron. The relay now also prunes hourly.
- A late failure update could overwrite another relay's lease. It now
  matches `attempts`, so a reclaimed row is left alone. The lease is 120 s,
  and its comment no longer claims the SDK gives up sooner.

Accepted:
- NOTIFY takes a database-wide lock at the commit of each transaction that
  emits an event. Events are low-rate, and their commits were already the
  writes being made.
- The relay is never stopped on shutdown. Fixed later; see below.
- In outbox mode, events go where the ERP's Inngest SDK settings point, not
  to the URL `set_inngest_event_url` stored.

## Step 4 results

Full-stack runs against the dev stack (ERP dev server, Inngest dev server,
local Supabase). `production/job.e2e.ts` and `inventory/kanban.e2e.ts` ran in
the browser once per transport, and the Inngest dev API was read for each run's
window.

| | pg_net | outbox |
|---|---|---|
| e2e | 6 passed, 2 failed | 6 passed, the same 2 failed |
| `carbon/event-queue.process` from the database | 29 | 29 |
| `carbon/kanban.level-check` from the database | 2, data `{companyId, kanbanIds}` | 2, the same keys |
| App-sent events (`workflow-moment.raised`, `schedule.inputs.changed`, `print-job`) | 3, 2, 2, all runs completed | 3, 2, 2, all runs completed |
| Event ids | Inngest's | the outbox row UUID, all 31 |
| Outbox rows left | | 0 |

Both failures are unrelated to events, and happen on either transport:
- A sign-in redirect to `/login` in the first kanban test.
- A supplier "request approval" button with no accessible name.

One `event-queue` run failed on each transport with "permission denied for
table q_event_system". That is a pgmq grant on the dev database, after the
event arrived.

`carbon-event-outbox` (the cron backstop) ran every minute and finished with
a 200. In dev it is served by the same ERP process as the relay, so its sends
could not be isolated. It calls the same `drainEventOutbox` as the relay,
which the contract tests cover.

The contract suite runs 21 of 21 on the isolated `crbn test --integration`
stack. The 51 SQL tests pass, including `model-pipeline` and
`pmi-inspection-plans`, which read `net.http_request_queue` while the
transport defaults to pg_net.

Dev-environment notes (not part of this change):
- The Inngest dev container's `--sdk-url` is `localhost:3000`, which is
  itself. For these runs a TCP proxy was added in its network namespace.
- `crbn test --e2e` always starts its own stack. To target a running
  instance, run `playwright test` from `tests/e2e`.

## Failure handling, after open-mrp's outbox

Changes taken from open-mrp's outbox:
- **Dead letter.** The 25th failed send sets `failedAt`, and the claim skips
  such rows. Backoff starts at 1 s and doubles up to 1 h, jittered ±25%, so
  25 attempts span about 14 h.
- **Report.** `reportEventOutboxFailures` logs one error per newly
  dead-lettered batch, stamping `alertedAt` in the same statement so each row
  is reported once. It also logs an error when a due row has gone 10 minutes
  unclaimed, which means nothing is sending. Error logs become error spans,
  which Carbon's trace store alerts on. The Inngest cron runs it every minute,
  and the relay every 5 minutes.
- **Prune.** Only dead-lettered rows are deleted, 30 days after they fail,
  200 per DELETE.
- **Shutdown.** `@carbon/serve` calls the entry module's `onShutdown` after
  in-flight requests finish. The ERP entry stops the relay there.

Tests: "an event refused for the last time is dead-lettered and not sent
again" (it fails if the claim does not skip `failedAt`), "a dead-lettered
event is reported once", "an event nothing has claimed for ten minutes is
reported as stalled", and "dead-lettered events are deleted after 30 days,
and not before". 25 of 25 pass on the isolated stack. A SIGTERM to a served
build runs `onShutdown` after the server closes.

Health check before the cutover decision: watch for the error-span messages
"{count} database events were dead-lettered after {attempts} failed sends"
and "Database events have waited since {stalledSince} to be sent".
