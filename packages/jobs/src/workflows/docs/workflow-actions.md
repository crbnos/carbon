# Workflow Actions and Operations

What a workflow can do (actions), work out (operations) and look up (the Find step), and the job-side code that carries each out as the workflow's owner. "Workflow" here is the customer-facing feature, not the `.claude/rules/workflow-*.md` procedure files.

## The rules are the test titles

```bash
# Executors: create, update routing, notify, webhook, the address guard
cd packages/jobs && pnpm exec vitest list src/workflows/actions
# Against a database: update, operations, search, the entity loader. Every pull request
cd tests && pnpm exec vitest list integration/workflows/update integration/workflows/operations \
  integration/workflows/search integration/workflows/entity-loader
```

- What the catalog declares (the generated `<entity>.update` actions, routes, labels) is tested in `packages/ee/src/workflows/catalog/`; see `packages/ee/src/workflows/docs/workflow-event-catalog.md`.

## Rules no test proves yet

- A create action runs the ERP's own operation through `callOperation`, checked against the owner's permissions (the dispatcher wired in `apps/erp/app/routes/api+/inngest.ts`).
- A channel the company cannot use (email without the plan, Slack without a connection) is skipped by the notify job; the step does not fail.

## Where to start reading

- `job.consumePreviousBatch` and `job.recalculateConsumptionRate` use the create dispatcher and return the job. Both need a completed transfer into the material’s bin. The rate action requires a numeric Job field name. The consume action accepts one to save the rate in the same transaction.
- Routing an action: `createWorkflowServices` (`actions/services.ts`). It routes off the catalog through `getActionRoute`, never off the shape of the id.
- Updating a record: `runUpdateAction` (`actions/update.ts`). Its order is the contract: entity, record, record in this company, values, every foreign key in this company, then the write.
- Creating a record: `runCreateAction`, through `getWorkflowDispatch`. The step's summary is the `summary` the operation returns, else "Created {id}.". `job.issueMaterial` uses this route: it calls `issueItemToJob` (production) and reports what it issued.
- Operations: `runOperation`; each needs a declaration in `WORKFLOW_OPERATIONS` and an entry in `COMPUTATIONS`.
- The Find step: `runSearch` (`actions/search.ts`).
- Outbound calls: `runWebhookAction`, `checkOutboundUrl`, `guardedLookup`.

## Domain terms

- Action — something Carbon does to its own data, or `notify` and `webhook` (`BUILT_IN_ACTIONS`). An integration step is a separate node kind; see `packages/jobs/src/workflows/docs/workflow-integrations.md`.
- Dispatcher — one slot `@carbon/jobs` exposes (`setWorkflowDispatch`) because it cannot import ERP modules. The ERP fills it on first request, so create actions use the app's sequences, defaults and required fields.
- Tenancy check — every foreign key a workflow writes must exist in the run's company (`existsInCompany`). Postgres accepts a composite pair that is wrong at the app level, and an entity id may come from any earlier step.
- Company membership — `user` has no `companyId`; it belongs through `userToCompany` (`COMPANY_MEMBERSHIP`). Every company-scoped read goes through `selectInCompany`. `user` RLS shows every user who shares any company with the reader, so the company filter is the only fence.
- Recipient — a role is a group, and each user has an identity group with their own id, so `notify` sends to groups only. In-app is always added; the builder shows it ticked and disabled.
- The webhook action — an outbound https call from a workflow, guarded, with no signing (a customer adds an auth header). Header values are masked in run history by `redactForLog`.
- The SSRF guard — two layers: `checkOutboundUrl` before the call, and `guardedLookup` on the dispatcher the socket itself resolves with, so the address approved is the address dialled. A literal IP skips the second layer, which is why the first must stay. Both layers take the install's allow-list (`WEBHOOK_ALLOWED_PRIVATE_ADDRESSES`, `parsePrivateAllowList`; ignored on Cloud): an IP or CIDR entry opens its addresses, a host name entry opens what that name resolves to except loopback. Link-local, cloud metadata and reserved addresses (`NEVER`) stay closed whatever is listed. The list is install-level only; never make it a company setting.
- Three webhooks — the workflow action (`actions/webhook.ts`), the event-system `WEBHOOK` handler (signed, http allowed, retried; see `.claude/rules/event-system.md`) and inbound integration routes (`apps/erp/app/routes/api+/webhook.*`). The first two share only the guard.

## Never

- Write or read business data through anything but the owner's client. RLS must apply and the write must carry the run tag.
- Route an action by parsing its id. Put `call` and `update` on the route, not on `CatalogAction`, which the builder reads.
- Fork `toPlainValue`; `update.ts` and `create.ts` must convert identically.
- Use the global `fetch` in `webhook.ts`. The dispatcher and `fetch` must come from the same `undici`, or Node rejects the dispatcher at request time.
- Merge the workflow webhook with the event-system handler. The handler's http, signing, retries and timeout are a customer contract.

## How it connects

- engine — calls `ctx.services` once per step, on the owner client minted for that step; batching happens in the engine. See `packages/jobs/src/workflows/docs/workflow-engine.md`.
- catalog — declares every action, operation and `write` allowlist; see `packages/ee/src/workflows/docs/workflow-event-catalog.md`.
- Carbon API — `callOperation` (`apps/erp/app/routes/api+/v1+/lib/call.server.ts`) is the same entry MCP uses. An action's `call` names a tool in `apps/erp/app/routes/api+/mcp+/lib/tool-metadata.json`.
- notifications — `notify` queues `NotificationEvent.Workflow` through `trigger`; the summary claims recipients, never delivery.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/jobs
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Package guide: `packages/ee/src/workflows/AGENTS.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/workflow-actions.md`, which loads for those files and points here.
