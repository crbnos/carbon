---
paths:
  - "packages/jobs/src/inngest/functions/events/**"
  - "packages/database/src/event.ts"
---

# Add an Event Handler / Wire an Event

Use when you attach event triggers to a table, create or delete an event-system subscription, or add a new handler type. How the system works is in `event-system.md`; this file is the procedure.

## Do

### Wire a table

- When existing companies need a subscription, insert one per company in a migration with `ON CONFLICT ON CONSTRAINT "unique_subscription_name_per_company" DO NOTHING`. A trigger with no subscription row queues nothing.

### Manage a subscription from code

- Give every subscription a `companyId`. An event without one is skipped.

### Add a handler type

1. Widen `eventSystemSubscription_handlerType_check` in a new migration: drop it, then add it with the full list.
2. Write the handler in `packages/jobs/src/inngest/functions/events/<name>.ts` with `id: "event-handler-<name>"`. Parse the payload with zod.
3. In `queue.ts`, add the type to the `grouped` initializer and a dispatch block inside the drain loop. Put the `pass` in every step id, or a replay breaks. Pack with `packBySize(..., MAX_EVENT_BYTES, MAX_RECORDS)`; use `MAX_SLOW_RECORDS` when the handler calls an external service per record.
4. Export the function from `events/index.ts` and add it to the `functions` array (the Event handlers group) in `packages/jobs/src/inngest/index.ts`. Missing either one, it is never served.
5. Verify with a real database write: the `carbon/event-queue.process` event arrives, `event-queue` drains, and your `event-handler-<name>` runs.

- Give a per-row handler `idempotency: "event.data.msgId"` and a per-record concurrency key. Give a batched handler neither.
- Leave deletion to the drainer: `delete-processed` removes every id it read.

### Debug a silent handler

- The queue: `pgmq.metrics('event_system')`.
- The subscription: `eventSystemSubscription` for the company, `active`.
- The triggers: the `eventSystemTrigger` view, filtered on the table.
- The wake: `net._http_response` (200 means delivered), the `event-queue-sweeper` runs in `cron.job_run_details`, and the Vault secret `inngest_event_url` (missing means every wake is a no-op).

## Never

- Use a subscription where the write itself must be correct or immediate. Handlers run seconds later; use an interceptor.
- Copy `idempotency` onto a batched handler.
- Use `000000` as the time part of a migration name.
- Send an event over Inngest's 256 KB limit; always pack by size.

## Copy from

- Batched handler: `packages/jobs/src/inngest/functions/events/search.ts` (`event-handler-search`) or `audit.ts`.
- Per-row handler: `packages/jobs/src/inngest/functions/events/webhook.ts`; its drainer branch is the `grouped.WEBHOOK` block in `queue.ts`, and `grouped.WORKFLOW` is the other per-row example.
- Code that creates subscriptions: `packages/ee/src/audit/audit.ts` (`enableAuditLog`), `packages/ee/src/accounting/core/subscriptions.ts`.
- A per-company backfill: the `INSERT INTO "eventSystemSubscription"` in `packages/database/supabase/migrations/20260513130000_audit-item-shelf-life-history.sql`.
- A table entry with an AFTER ROW interceptor: `webhook` in `attachments.ts`.
