# @carbon/lib

Server code two or more of the ERP, the MES and the jobs share: the Inngest client and its typed events, mail and Slack, the sales invoice document, the shop-floor timer, completion, material issue and step record, work-event telemetry and workflow moments.

## The rules are the test titles

```bash
cd packages/lib && pnpm exec vitest list
```

- The shop-floor timer is also tested through its callers: `tests/integration/mes/`, `apps/mes/app/services/work-unit.test.ts` and `apps/erp/app/modules/production/production.operation-timer.test.ts`.
- The invoice document and the party-contact rule run for real in `tests/integration/invoicing/automate-invoice.test.ts`.

## Rules no test proves yet

- `raiseMoment` never throws into its caller, and its one id is both the Inngest event id and the matcher's source event id.
- `sendEmail` does nothing when no mail server is configured, and builds its transport on first send, never at import.
- Slack sends are skipped when the app runs on localhost (`src/slack.server.ts`).
- `trigger` and `batchTrigger`: a task id maps to its event name (`taskToEvent`). The compiler checks the payload, no test the mapping.
- The shop-floor gates fail open on a failed read: a Start goes ahead when the company's settings cannot be read, and a Pause ends without a reason when the setting, the reasons or the named reason cannot be read (`loadStartGates`, `pauseReasonRefusal` in `src/production/timer.ts`). The required-scan check is the exception: a failed read refuses the completion (`getRequiredScanShortfall`).

## Where to start reading

- Dispatching a job: `trigger` in `src/trigger.ts`; the payload of every event: `Events` in `src/events.ts`.
- Timer Start and End: `startOperationTimer`, `endOperationTimer` in `src/production/timer.ts`; what the floor allows: `floorRule` in `src/production/floor.ts`.
- The Start gates (ability, maintenance, step order, next job, machine time, pause reason): `loadStartGates` in `src/production/start-gates.ts`, read once for the operation screens, `startOperationTimer` and the kanban Start. Each rule is one `*For` decider: `nextJobBlockFor` (`next-job.ts`), `stepOrderShortfallFor` (`step-order.ts`), `machineOccupantFor` (`floor.ts`), `pauseReasonRequiredFor` (`start-gates.ts`). Unread settings turn the gates off. Under the press lock, `blockingOccupant` (`occupancy.ts`) decides one job at a time.
- Which job an operator may take next: `nextUpByWorkCenter` in `src/production/next-job.ts`.
- Who holds a work center's machine time: `src/production/occupancy.ts`; the one-job guard is `startMachineProductionEvent` (`src/production/event-writes.ts`).
- Tracked materials before output, for the MES and the ERP's `completeOperation`: the read is `getRequiredScanShortfall` in `src/production/required-scans-read.ts`, the rule `unissuedTrackedMaterials` in `src/production/required-scans.ts`.
- A completion's checks and its serial or batch posting: `checkCompletion`, `postTrackedCompletion` in `src/production/completion.ts`; a material issue: `issueUntrackedMaterial`, `issueTrackedMaterial` in `src/production/material-issue.ts`, the lots it draws `suggestIssueLots` in `src/production/issue-lots.server.ts`; a step result: `recordStep`, `deleteOperatorStepRecord` in `src/production/step-record.ts`. Whether a completed unit's label prints: `printOperationLabel` in `src/production/operation-label.ts`. Each refuses with a `FloorRefusal` (`src/production/refusal.ts`), whose `code` the ERP's operations turn into a named refusal for API callers.
- One read of a sales invoice for its PDF and email: `loadSalesInvoiceDocument` (`packages/lib/src/sales-invoice-document.server.tsx`).
- One read of partial ID tags for their labels, for the print queue and the MES downloads: `loadPartialIdTagLabels` (`src/partial-id-tag-label.server.ts`). It reads the job now, so a reprint shows the job as it is. Their one render, ZPL or PDF: `renderPartialIdTagLabels` (`src/partial-id-tag-render.server.ts`). A label's company and logo, for the print queue and the ERP and MES label routes: `getCompanyLogoForLabel` (`src/label-company.server.ts`). Who printed a tag, its one writer: `recordPartialIdTagPrints` (`src/partial-id-tag-print.server.ts`).
- What an item prints on a label or packing slip (revision, tracking type, shelf-life type, formatted item custom fields): `loadItemPrintFacts`. A tracked entity's whole label row: `loadProductLabelItems`. Both in `src/item-print-facts.server.ts`; every ERP and MES label route and the print queue call the second. `itemFactsClient` reads item facts on labels and packing slips as the service role for an employee and under an API key's own grants. The pure formatting and the label's tracking choice (`labelTrackingType`) are `src/item-print-facts.ts`; the loader's company filters are tested in `tests/integration/platform/item-print-facts.test.ts`.
- Work done on the platform: `trackWorkEvent` in `src/telemetry/capture.ts`.
- A business moment for workflows: `raiseMoment` (`packages/lib/src/workflows/raise-moment.ts`).

## Domain terms

- Task — the short id `trigger` takes (`"send-email"`). Event — the Inngest name it maps to (`carbon/send-email`). A new job needs both: a payload in `Events` and a row in `taskToEvent`.
- `carbon/send-push` has no task on purpose. Only the `notify` job sends it, because a browser push mirrors the in-app notification row.
- Shop-floor modules take clients and plain input and return a result. They never read a request or write a flash, so the MES buttons and the ERP's operations run the same code.
- Not named `.server` — the `src/production/` and `src/telemetry/` modules. MES service files are in the client graph, and a `.server` import there fails the build. Only `./production/shop-floor`, `./production/unit-hold`, `./production/required-scans`, `./production/step-backflush`, `./production/occupancy` and `./production/queue-order` are safe to run in a browser.
- Work event — one PostHog event per piece of work done (a job released, a quote sent). Its id is derived from the company, the event, the record and a discriminator, so a retry does not count twice. A lost measurement beats a failed action: capture never throws.
- Moment — something that happened in the business that no row change expresses. Raised after the write has committed.
- Party contact rule — a document needs a contact that can be emailed and a usable location before it posts (`checkPartyContactRequirement`), shared by the ERP's post routes and invoice automation.
- `./resend.server` — marketing contacts only. Mail goes through `./email.server` (SMTP); a company's own relay through `deliverEmail`.

## Never

- Send mail or Slack from a route. Dispatch it with `trigger`.
- Send `carbon/send-push` from app code.
- Import this package in the browser, except the shop-floor modules named above.
- Let telemetry or a moment fail the action that raised it.
- Rename a shop-floor or telemetry module to `.server`.

Ask before adding an Inngest event type or changing the Inngest client id.

## How it connects

- @carbon/jobs — implements the Inngest functions that consume `Events`. This package never imports it.
- erp, mes — call `trigger`, the timer and the floor rules. The MES loaders use the same floor rules, so a screen offers Start only where the server allows it.
- @carbon/stripe, @carbon/auth — import this package; it imports neither.
- @carbon/logger — `createInngestLogger` is the client's logger, so a job's `ctx.logger` writes under the jobs category.
- @carbon/documents — renders the PDF and email this package loads data for.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/lib
```

## Design records

- Events and jobs: `.claude/rules/event-system.md`
- Workflow moments: `packages/jobs/src/workflows/docs/workflow-matcher.md`
- Telemetry coverage and the check after a deploy: `src/telemetry/README.md`, `src/telemetry/VERIFICATION.md`
