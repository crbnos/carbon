# @carbon/lib

Server code two or more of the ERP, the MES and the jobs share: the Inngest
client and its typed events, mail and Slack, the sales invoice document, the
shop-floor timer, work-event telemetry and workflow moments.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the package. List them before you change
anything:

```bash
cd packages/lib && pnpm exec vitest list
```

- The shop-floor timer is also tested through its callers:
  `e2e/database/mes/`, `apps/mes/app/services/work-unit.test.ts` and
  `apps/erp/app/modules/production/production.operation-timer.test.ts`.
- The invoice document and the party-contact rule run for real in
  `e2e/database/invoicing/automate-invoice.test.ts`.

Write a title as the rule ("refuses to end another operator's Labor timer"),
never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- `raiseMoment` never throws into its caller, and its one id is both the
  Inngest event id and the matcher's source event id.
- `sendEmail` does nothing when no mail server is configured, and builds its
  transport on first send, never at import.
- Slack sends are skipped when the app runs on localhost
  (`src/slack.server.ts`).
- `trigger` and `batchTrigger`: a task id maps to its event name
  (`taskToEvent`). The compiler checks the payload, no test the mapping.

## Where to start reading

- Dispatching a job: `trigger` in `src/trigger.ts`; the payload of every
  event: `Events` in `src/events.ts`.
- Timer Start and End: `startOperationTimer`, `endOperationTimer` in
  `src/production/timer.ts`; what the floor allows: `floorRule` in
  `src/production/floor.ts`.
- One read of a sales invoice for its PDF and email: `loadSalesInvoiceDocument`.
- Work done on the platform: `trackWorkEvent` in `src/telemetry/capture.ts`.
- A business moment for workflows: `raiseMoment`.

## Domain terms

- **Task** — the short id `trigger` takes (`"send-email"`). **Event** — the
  Inngest name it maps to (`carbon/send-email`). A new job needs both: a
  payload in `Events` and a row in `taskToEvent`.
- **`carbon/send-push` has no task** on purpose. Only the `notify` job sends
  it, because a browser push mirrors the in-app notification row.
- **Shop-floor modules take clients and plain input** and return a result.
  They never read a request or write a flash, so the MES buttons and the
  ERP's operations run the same code.
- **Not named `.server`** — the `src/production/` and `src/telemetry/`
  modules. MES service files are in the client graph, and a `.server` import
  there fails the build. Only `./production/shop-floor` and
  `./production/unit-hold` are safe to run in a browser.
- **Work event** — one PostHog event per piece of work done (a job released,
  a quote sent). Its id is derived from the company, the event, the record and
  a discriminator, so a retry does not count twice. A lost measurement beats a
  failed action: capture never throws.
- **Moment** — something that happened in the business that no row change
  expresses. Raised after the write has committed.
- **Party contact rule** — a document needs a contact that can be emailed and
  a usable location before it posts (`checkPartyContactRequirement`), shared
  by the ERP's post routes and invoice automation.
- **`./resend.server`** — marketing contacts only. Mail goes through
  `./email.server` (SMTP); a company's own relay through `deliverEmail`.

## Never

- Send mail or Slack from a route. Dispatch it with `trigger`.
- Send `carbon/send-push` from app code.
- Import this package in the browser, except the two shop-floor modules above.
- Let telemetry or a moment fail the action that raised it.
- Rename a shop-floor or telemetry module to `.server`.

Ask before adding an Inngest event type or changing the Inngest client id.

## How it connects

- **@carbon/jobs** — implements the Inngest functions that consume `Events`.
  This package never imports it.
- **erp, mes** — call `trigger`, the timer and the floor rules. The MES
  loaders use the same floor rules, so a screen offers Start only where the
  server allows it.
- **@carbon/stripe, @carbon/auth** — import this package; it imports neither.
- **@carbon/logger** — `createInngestLogger` is the client's logger, so a
  job's `ctx.logger` writes under the jobs category.
- **@carbon/documents** — renders the PDF and email this package loads data
  for.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/lib
```

## Design records

- Events and jobs: `.claude/rules/event-system.md`
- Workflow moments: `packages/jobs/src/workflows/docs/workflow-matcher.md`
- Telemetry coverage and the check after a deploy:
  `src/telemetry/README.md`, `src/telemetry/VERIFICATION.md`
