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
