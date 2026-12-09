# @carbon/lib

## Rules no test proves yet

- `raiseMoment` never throws into its caller, and its one id is both the Inngest event id and the matcher's source event id.
- `sendEmail` does nothing when no mail server is configured, and builds its transport on first send, never at import.
- `trigger` and `batchTrigger`: a task id maps to its event name (`taskToEvent`). The compiler checks the payload, no test the mapping.

## Domain terms

- Task — the short id `trigger` takes (`"send-email"`). Event — the Inngest name it maps to (`carbon/send-email`). A new job needs both: a payload in `Events` and a row in `taskToEvent`.
- `carbon/send-push` has no task on purpose. Only the `notify` job sends it, because a browser push mirrors the in-app notification row.
- Shop-floor modules take clients and plain input and return a result. They never read a request or write a flash, so the MES buttons and the ERP's operations run the same code.
- Not named `.server` — the `src/production/` and `src/telemetry/` modules. MES service files are in the client graph, and a `.server` import there fails the build. Only `./production/shop-floor` and `./production/unit-hold` are safe to run in a browser.
- Work event — one PostHog event per piece of work done (a job released, a quote sent). Its id is derived from the company, the event, the record and a discriminator, so a retry does not count twice. A lost measurement beats a failed action: capture never throws.
- `./resend.server` — marketing contacts only. Mail goes through `./email.server` (SMTP); a company's own relay through `deliverEmail`.

## Never

- Send mail or Slack from a route. Dispatch it with `trigger`.
- Send `carbon/send-push` from app code.
- Import this package in the browser, except the two shop-floor modules above.
- Let telemetry or a moment fail the action that raised it.
- Rename a shop-floor or telemetry module to `.server`.

Ask before adding an Inngest event type or changing the Inngest client id.

## How it connects

- erp, mes — call `trigger`, the timer and the floor rules. The MES loaders use the same floor rules, so a screen offers Start only where the server allows it.
