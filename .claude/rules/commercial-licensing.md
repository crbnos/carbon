---
paths:
  - "packages/ee/**"
  - "**/*.ee.*"
---

# Commercial Feature Licensing & Entitlement Pattern

Applies when you build, move or gate a commercial feature, or touch `packages/ee` or a `.ee.` file. The goal: no route around the paywall stays in open-licensed code. Using a commercial feature must mean running or editing commercial code.

## Do

- Treat `packages/ee/` and every file whose name contains `.ee.` as commercial (`packages/ee/LICENSE`). Everything else is AGPL-3.0-only.
- Put the body of a commercial feature (the service or engine) in `packages/ee`. Community code calls it and never reimplements it.
- Call `requireEntitlement(client, companyId, feature)` at the top of every commercial authoring function, inside `packages/ee`. That is the lock.
- In a runtime path that must degrade, not throw, use `companyHasFeature`.
- In a runtime path that enforces a rule and must not read a failed plan read as "off", use `companyHasFeatureOrThrow`: it throws where `companyHasFeature` answers false.
- Add the feature's key to `FEATURE_PLANS` (`packages/ee/src/plan.ts`). Every helper reads it.
- In the open route, use `requireFeature` on the write loaders and actions (`new`, `$id`, `delete`) for the upgrade redirect. It is UX only.
- Let the primary list or editor route load, and render an upgrade overlay when `usePlanGate({ feature })` says it is gated. Keep the nav entry.
- Catch `EntitlementError` in a write action, or keep the action behind `requireFeature`, so the ee throw never surfaces as a 500.
- Lay a feature out as `packages/ee/src/<feature>/`: `models.ts` (client-safe validators), `service.ts` (the engine, server), `types.ts` (type-only) and `index.ts` (re-exports models and types). Export `@carbon/ee/<feature>` from `index.ts` and `@carbon/ee/<feature>.server` from `service.ts`. A small feature may be one `<feature>.server.ts`.
- Keep the UI as `.ee.tsx` in `apps/erp/app/modules/<module>/ui/`, and keep the routes in the app. They depend on `~/components` and `~/hooks`.
- When you move code into ee, replace its `~/` imports (`sanitize` from `@carbon/utils`; redefine `~/utils/query` types locally), repoint every call site to `@carbon/ee/...`, and delete the moved code from the community module.
- Keep `trigger()` and notification calls in the route. `@carbon/ee` does not depend on `@carbon/jobs` or `@carbon/notifications`.
- When an engine cannot move into ee (it needs jobs internals), gate it in place: call an ee check at the top of every function that starts the work.
- Do not gate a function that only resolves work already started (a restore's finalize or revert, `resumeWork`). A lapsed plan would strand it.
- When ee needs app code (the MCP dispatch, the ERP's writers), pass it in as arguments or a factory. ee never imports the ERP.
- Keep entitled writes out of a client-safe barrel; it holds the read getters.
- Bundling gotcha — the `.server` client-graph boundary. An ee `service.ts` imports `entitlements.server`, so it is server-only, and the React Router build rejects a `.server` module in the client graph. Typecheck does not catch it; the dev build does. Derive a barrel's types from `@carbon/database` table and view rows, never with `import type` from `service.ts`.
- Move a helper that a component, hook, model or util needs from a `.service.ts` or `.server.ts` into `<module>.utils.ts`. Routes may import `.server` files.
- When an MCP operation leaves `<module>.server.ts`, say that the MCP digest changes (`pnpm run generate:mcp`, run by the main agent).
- Verify with the `@carbon/ee` and `erp` typechecks and oxlint.

## Never

- Gate a feature only with `usePlanGate`, or only with `requireFeature` or `requirePlan` in an open route, while its body is community code. That is UX, not a lock.
- Use `companyHasPlan` or `requirePlan` for a feature Community must not have. Off Cloud they pass. Use `companyHasFeature` and `requireEntitlement`.
- Put `requireEntitlement` in an `apps/erp` file.
- Reimplement a commercial engine in community code to avoid the import.
- Hide a gated feature from the nav, or redirect its page away.
- Make `@carbon/lib` depend on an ee engine. Put a shared wire contract in a community leaf package, as `@carbon/workflows-core` does.
- Hand-type a license header.

## Enforced by a check

- Every source file opens with its SPDX header, AGPL or commercial by its location; run `pnpm --filter @carbon/checks license-headers` after moving a file in or out of `packages/ee` or renaming it to or from `.ee.`: `spdx-license-header`.
- A client file does not import a `.service.ts` or `.server.ts`: `no-server-code-in-client`.

## Copy from

- The reference feature: `packages/ee/src/approvals/` (`upsertApprovalRule` locks, `getApprovalRuleByAmount` degrades).
- One-file features: `packages/ee/src/permissions.server.ts`, `packages/ee/src/console.server.ts`.
- The overlay: `apps/erp/app/routes/x+/sales+/sales-rules.tsx` with `SalesRulesUpgradeOverlay`; shared parts in `RulesUpgradeOverlay` and `apps/erp/app/components/UpgradeOverlay/`.
- An entitlement refusal turned into a message: `salesRulesEntitlementRefusal` (`apps/erp/app/modules/sales/sales.service.ts`).
- Gate in place: `requireBackupsEntitlement` (`packages/ee/src/backups.server.ts`).
- App code injected: `serveMcpRequest` (`packages/ee/src/mcp/server.ts`), `projectRevenueSynthesizers` (`packages/ee/src/project-revenue/service.server.ts`).

## Terms

- Lock — a check inside commercial code. A deletable `if` in an AGPL file is not a lock.
- `companyHasFeature` — false on Community, true on Enterprise and Test, plan-based on Cloud, true for bypassed and Carbon-owned companies. It is the one place a license-key check plugs in.

## See also

- Plans, editions and the gates' cache: `packages/stripe/docs/billing-system.md`
- `packages/ee/AGENTS.md`
