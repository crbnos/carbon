---
paths:
  - "apps/erp/app/modules/*/*.ts"
  - "apps/erp/app/routes/**"
  - "packages/api/src/**"
  - "ci/checks/src/conformance/modules/**"
---

# Module files: service functions, building blocks, no barrels

Applies when you add or move code in an ERP module, or write a route loader or action. Every ERP operation is one `defineServiceFn` const. Routes, the HTTP API, MCP and workflows call that same const, so one permission gate and one body serve every caller.

## Do

- Put each kind of code in its file. `<module>.server.ts`: the `defineServiceFn` consts (the module's API). `<module>.service.ts`: every building block (queries, writes, helpers, Kysely transactions), server only. `<module>.models.ts`: zod validators and their derived types. `<module>.utils.ts`: pure or browser-safe helpers a component calls. `types.ts`: shared types. `*.pdf.tsx`: a document renderer. `ui/`: components.
- Import a thing from the file that defines it: `~/modules/sales/sales.models`, never `~/modules/sales`.
- Write each export of `<module>.server.ts` as `export const <name> = defineServiceFn({ input, permission, run })`. Types and plain constants (a `logger`, a lookup `Set`) may sit beside them.
- Name a service function `<verb><Entity>` (`getCustomers`, `createJob`, `deleteJobOperation`). Its name is public: `api.sales.setQuoteStatus` in a route, the MCP tool `sales_setQuoteStatus`, `POST /api/v1/sales/setQuoteStatus` (`apps/erp/app/modules/router.server.ts` imports each server file as a namespace).
- When you rename a service function, list the rename in the changelog: it renames the public tool.
- Publish a const (MCP, HTTP, docs) by giving its TSDoc an `@mcp` tag (`@mcp read`, `@mcp destructive`). See `conventions-services.md` for the TSDoc fields.
- Write a permission the row decides as a helper call in `.service.ts`: `permission: service.itemRule("Edit", { id: "itemId" })`.
- Import building blocks as a namespace (`import * as service from "./sales.service"`), so a service function and the building block it wraps can share a name.
- Put a function a component calls in `<module>.utils.ts`, never in `.service.ts`.
- Write a posting engine (a body that throws messages written for the person) as a building block in `.service.ts`: `export async function <name>(ctx: ServiceContext, raw)`. Its first line parses its own input schema, exported beside it. Use `ctx.asSystem.pg` for the database, `ctx.company.id` and `ctx.auditUserId` for company and user.
- Run a posting from its operation through `run(ctx, "<posting-name>", () => service.<name>(ctx, input))`. `run` turns a throw into a refusal; without it a throw is `internal` and its message is withheld.
- When a caller needs the `{ data, error }` shape, with the refusal as `error`, call `invokePosting` instead. An older building block that holds `db`, `companyId` and `userId` passes those in place of `ctx`; with `{ as: rule }` it checks the caller first.
- Keep a posting's permission as a `<name>Permission` constant, passed as `as`: beside its body, or in `packages/api/src/postings.ts` (`MES_POSTING_PERMISSIONS`) when MES calls it.
- Put a posting's live-database tests in `tests/integration/`, with a system context from `systemServiceOf` (`tests/helpers/handles.ts`).
- In a loader, read through the service functions with the `api` from the loader's own `authorize` call.
- Read a paged result as `data: { rows, count }`. A list loader that hands the raw page on returns `{ data: page.data?.rows ?? null, count: page.data?.count ?? null, error: page.error }`.
- Detect a missing row with `category === "notFound"` on the refusal `{ category, message, status }`.
- Read a service function that returns a plain value (not `unwrap` or `paged`) with `dataOrThrow(await api.<module>.<fn>(input))`.
- Gate a lookup every screen needs (locations, units) on `"employee"` only when RLS lets every employee read its tables. A lookup of a restricted table keeps View on its page.
- Call a building block directly from a loader only when no service function wraps it (a helper such as a time zone or user defaults), or for a read as the service role or for another company of the group.
- In an action: validate with `validator(<validator>).request(args, { params })`, return `input.invalid` when invalid, then call `api.<module>.<fn>` from `authorize(args.request)`.
- From a fetcher form, return the result: the component's `useAction` toasts it. From a navigating form, return `respond(args.request, result).redirect(to, { message, onError })`. A refused POST then stays on its form with `{ formError }`, shown inline by `ValidatedForm`, and the typed values are kept.
- Put a rule every caller of a posting must pass in the posting body in `.service.ts`, not its operation: jobs, Ramp sync and the MES call the body through `posting()`.

## Never

- Never add an `index.ts` or `index.server.ts` barrel.
- Never put a helper function, a class or an exported value other than a service function in `<module>.server.ts`.
- Never call `authorize(request)` twice in a loader. The second call authenticates again, and for a `bypassRls: true` route its `api` runs with the user's client instead of the service role.
- Never test a refusal for a `PGRST116` code.
- Never import `kysely` or `pg` from browser code. The build fails and names the importing file (`serverOnly` in `packages/dev/vite.js`).

## Enforced by a check

- `module-shape`: no `index.ts` or `index.server.ts`, and no `.server` file other than `<module>.server.ts`.
- `carbon/service-fn-file`: `<module>.server.ts` holds only imports, types, plain constants and exported service functions.
- `no-server-code-in-client`: no value import of a `.service` or `.server` file from components, hooks, `ui/`, models, utils or types.
- `carbon/route-action-shape`: a write goes through a service function, not the route.
- `loader-reads-through-api`: a loader does not call a building block that a service function wraps.
- `apps/erp/app/modules/shared/shared.posting-permissions.test.ts`: every posting permission names a real page, and none is open to every member without review.

## Copy from

- Service function: `getCustomers` in `apps/erp/app/modules/sales/sales.server.ts`.
- Row permission helper: `itemRule` in `apps/erp/app/modules/items/items.service.ts`.
- Posting caller: `invokePosting` and `authorizePostingCaller` in `apps/erp/app/modules/shared/shared.service.ts`.
- Loader: `apps/erp/app/routes/x+/customer+/$customerId.tsx`.
- Action with a validator and a redirect: `apps/erp/app/routes/x+/job+/$jobId.details.tsx`.
- Imports: `defineServiceFn`, `ServiceContext`, `toResult` from `@carbon/api/service-fn.server`; refusals from `@carbon/errors`; `payload`, `unwrap`, `paged`, `run`, `attempt` from `@carbon/api/service-tools.server`; `dataOrThrow`, `respond`, `registerCarbon` from `@carbon/api/carbon.server`; `authorize` from `@carbon/auth/auth.server`.
- The ERP wires `authorize` once: `registerCarbon` in `apps/erp/app/modules/carbon.server.ts`.

## See also

- `.claude/rules/conventions-services.md` (writing a service function)
- `packages/api/AGENTS.md`
