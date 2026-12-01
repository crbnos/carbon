# @carbon/ee

The commercial code: plan and entitlement gates, the integrations registry,
accounting and spend sync, permissions, SSO, and the bodies of gated features.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the package. List them before you change
anything:

```bash
# Unit tests beside the code
cd packages/ee && pnpm exec vitest list
# One folder at a time
cd packages/ee && pnpm exec vitest list src/accounting
# Database tests: run on every pull request
cd e2e && pnpm exec vitest list database/integrations
```

- More database tests of this package sit with the module they serve, as
  `*.ee.test.ts`: `e2e/database/accounting/indirect-rates/`,
  `e2e/database/projects/`, `e2e/database/users/`, `e2e/database/settings/`,
  `e2e/database/workflows/`.
- Nested guides: `packages/ee/src/workflows/AGENTS.md` and
  `packages/ee/src/stripe-connect/AGENTS.md`.

Write a title as the rule ("a key gets no more than its writer"), never as
the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A write that came from a provider runs inside `withTriggersDisabled`, so the
  sync subscriptions do not send it back.
- A drain that did nothing and has no remote copy closes Skipped, never
  Completed (`skipOperation`).
- Only turning the two-factor policy on needs the entitlement
  (`updateRequireMfaSetting`). A downgraded company can turn it off.
- `resumeWork` has no entitlement check, so a company that loses the feature
  can still release a stopped project.
- `isConsoleModeEnabledForCompany` answers null when the settings read failed.
  A caller must not end a live console session on null.
- `authorizePanel` answers 401 or 403 and never redirects.
- `requireBackupsEntitlement` guards the start of export, restore and import
  only. Finalize and revert of a started restore stay open.
- A company without early access sees an `internalOnly` integration as Coming
  soon (`hasIntegrationEarlyAccess`, `isIntegrationComingSoon`).

## Where to start reading

- Is this company entitled: `companyHasFeature`, and the lock
  `requireEntitlement`.
- Any grant write, for a role, a person or an API key: `writeAccessGrants`.
- Which syncer handles an entity: `SyncFactory`, then the provider's folder
  under `packages/ee/src/accounting/providers/`.
- What posts to the provider's ledger: `getJournalPostingPolicyDecision`.
- An integration's server hooks: `getIntegrationServerHooks`.
- Ramp state: `packages/ee/src/ramp/lib/state.ts`.

## Domain terms

- **Lock, degrade, redirect** — three gates. `requireEntitlement` throws and
  is the lock; it sits at the top of an authoring function in this package.
  `companyHasFeature` answers false so a runtime path does nothing.
  `requireFeature` redirects from a route and is only for the person's benefit.
- **Community edition** — `companyHasFeature` is false there.
  `companyHasPlan` and `requirePlan` pass every edition but Cloud, so never
  use them for a feature Community must not have.
- **Feature** — a key of `FEATURE_PLANS`, the one list of which plan grants
  what.
- **Provider role** — `providerRole` on an integration: accounting, spend or
  oee. A company holds one active integration per role; oee may hold several.
- **Mapping** — a row of `externalIntegrationMapping`, written through
  `createMappingService`. It is the only link between a Carbon record and a
  provider's id.
- **Spend sync** — the same engine as accounting sync.
  `packages/ee/src/spend/` knows Carbon only; `packages/ee/src/ramp/entities/`
  is Ramp's wire format. That folder registers its syncers on import.
- **Ledger delegation** — a spend provider owns a ledger family, so Carbon
  stops posting it and stops pushing its documents (`applyLedgerDelegation`).
- **Root barrel** — `@carbon/ee` reaches `@carbon/auth`, which reads the whole
  server environment on import. A test, a job or browser code that needs sync
  rules imports `@carbon/ee/sync`, which takes the registry as an argument.
- **Client-safe pair** — `@carbon/ee/<feature>` is safe in the browser;
  `@carbon/ee/<feature>.server` is not. A type the client half exports must
  not come from the server half.
- **Integration connection** — a named account for a workflow piece
  (`integrationConnection`). It is not `companyIntegration`, which holds one
  row per integration per company.

## Never

- Import a `.server` file from an integration's `config.tsx`. It is bundled for
  the browser. Hooks go in `packages/ee/src/hooks.server.ts`.
- Add an external-id column to a table. Link through `createMappingService`.
- Replace Ramp metadata or a Vault bag whole. Each `patchRamp*` helper owns its
  own keys and writes through `patchIntegrationState`.
- Put `requireEntitlement` in an app file, or hide a gated page. The check
  lives here; the page stays visible with an upgrade overlay.
- Branch on an integration's id to ask what kind it is. Use
  `getIntegrationsByRole`.

## How it connects

- **erp, mes** — routes and service functions call the `.server` exports. The
  authoring UI stays in the app as `.ee.tsx` files.
- **@carbon/jobs** — durable functions call the gates and the sync engine.
  This package never imports `@carbon/jobs` or `@carbon/notifications`; the
  caller sends the event or the notification.
- **@carbon/api** — an ee run that must write community rows calls a posting.
  This package never imports the ERP; the ERP passes its writers in
  (`projectRevenueSynthesizers`).
- **@carbon/lib** — depends on `@carbon/workflows-core`, never on this
  package, so the two do not form a cycle.
- **@carbon/planning** — MRP and scheduling. It is community code and is not
  gated here.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- Gates and licensing: `.claude/rules/commercial-licensing.md`,
  `packages/stripe/docs/billing-system.md`
- Accounting sync: `packages/ee/src/accounting/docs/accounting-sync-handlers.md`
- Ramp: `packages/ee/src/ramp/AGENTS.md`
- SSO: `.claude/rules/authentication-system.md`,
  `.ai/specs/2026-08-29-saml-sso-account-linking.md`
- Machine monitoring: `packages/ee/src/oee/AGENTS.md`
- Jira and Linear: `packages/ee/src/issue-sync/AGENTS.md`
- Onshape panel: `packages/ee/src/onshape/AGENTS.md`
- Government contracting: `packages/ee/src/indirect-rates/AGENTS.md`,
  `packages/ee/src/project-control/AGENTS.md`, `packages/ee/src/contract-financing/AGENTS.md`
- Project revenue: `apps/erp/app/modules/projects/docs/project-billing.md`
- Workflow pieces: `packages/jobs/src/workflows/docs/workflow-integrations.md`

## Feature guides

Read the one for the feature you change. Each sits beside its code.

- `packages/ee/src/accounting/docs/accounting-sync-handlers.md`: Accounting sync
- `packages/ee/src/accounting/docs/xero-api-contact-structure.md`: Xero Contacts
- `packages/ee/src/accounting/docs/xero-webhooks.md`: Xero Webhooks
