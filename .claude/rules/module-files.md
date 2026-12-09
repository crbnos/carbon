---
paths:
  - "apps/erp/app/modules/*/*.ts"
  - "apps/erp/app/routes/**"
  - "packages/api/src/**"
  - "ci/checks/src/conformance/modules/**"
---

# Module files: service functions, building blocks, no barrels

## Do

- Name a service function `<verb><Entity>` (`getCustomers`, `createJob`, `deleteJobOperation`). Its name is public: `api.sales.setQuoteStatus` in a route, the MCP tool `sales_setQuoteStatus`, `POST /api/v1/sales/setQuoteStatus` (`apps/erp/app/modules/router.server.ts` imports each server file as a namespace).
- When you rename a service function, list the rename in the changelog: it renames the public tool.
- Write a permission the row decides as a helper call in `.service.ts`: `permission: service.itemRule("Edit", { id: "itemId" })`.
- Import building blocks as a namespace (`import * as service from "./sales.service"`), so a service function and the building block it wraps can share a name.
- Write a posting engine (a body that throws messages written for the person) as a building block in `.service.ts`: `export async function <name>(ctx: ServiceContext, raw)`. Its first line parses its own input schema, exported beside it. Use `ctx.asSystem.pg` for the database, `ctx.company.id` and `ctx.auditUserId` for company and user.
- Run a posting from its operation through `run(ctx, "<posting-name>", () => service.<name>(ctx, input))`. `run` turns a throw into a refusal; without it a throw is `internal` and its message is withheld.
- When a caller needs the `{ data, error }` shape and `ServerFnError`, call `invokePosting` instead. An older building block that holds `db`, `companyId` and `userId` passes those in place of `ctx`; with `{ as: rule }` it checks the caller first.
- Keep a posting's permission as a `<name>Permission` constant beside its body, passed as `as`.
- Detect a missing row with `category === "notFound"` on the refusal `{ category, message, status }`.
- Read a service function that returns a plain value (not `unwrap` or `paged`) with `dataOrThrow(await api.<module>.<fn>(input))`.
- Call a building block directly from a loader only when no service function wraps it (a helper such as a time zone or user defaults), or for a read as the service role or for another company of the group.
- Put a rule every caller of a posting must pass in the posting body in `.service.ts`, not its operation: jobs, Ramp sync and the MES call the body through `posting()`.

## Never

- Never call `authorize(request)` twice in a loader. The second call authenticates again, and for a `bypassRls: true` route its `api` runs with the user's client instead of the service role.
- Never test a refusal for a `PGRST116` code.

## Copy from

- Service function: `getCustomers` in `apps/erp/app/modules/sales/sales.server.ts`.
- Row permission helper: `itemRule` in `apps/erp/app/modules/items/items.service.ts`.
- Posting caller: `invokePosting` and `authorizePostingCaller` in `apps/erp/app/modules/shared/shared.service.ts`.
- Loader: `apps/erp/app/routes/x+/customer+/$customerId.tsx`.
- Action with a validator and a redirect: `apps/erp/app/routes/x+/job+/$jobId.details.tsx`.
- Imports: `defineServiceFn`, `CarbonError`, `ServiceContext`, `toResult` from `@carbon/api/service-fn.server`; `payload`, `unwrap`, `paged`, `run`, `attempt` from `@carbon/api/service-tools.server`; `dataOrThrow`, `respond`, `registerCarbon` from `@carbon/api/carbon.server`; `authorize` from `@carbon/auth/auth.server`.
- The ERP wires `authorize` once: `registerCarbon` in `apps/erp/app/modules/carbon.server.ts`.

## See also

- `.claude/rules/conventions-services.md` (writing a service function)
- `packages/api/AGENTS.md`
