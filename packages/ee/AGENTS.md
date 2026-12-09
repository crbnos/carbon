# @carbon/ee

## Rules no test proves yet

- A write that came from a provider runs inside `withTriggersDisabled`, so the sync subscriptions do not send it back.
- Only turning the two-factor policy on needs the entitlement (`updateRequireMfaSetting`). A downgraded company can turn it off.
- `resumeWork` has no entitlement check, so a company that loses the feature can still release a stopped project.
- `isConsoleModeEnabledForCompany` answers null when the settings read failed. A caller must not end a live console session on null.

## Domain terms

- Lock, degrade, redirect — three gates. `requireEntitlement` throws and is the lock; it sits at the top of an authoring function in this package. `companyHasFeature` answers false so a runtime path does nothing. `requireFeature` redirects from a route and is only for the person's benefit.
- Community edition — `companyHasFeature` is false there. `companyHasPlan` and `requirePlan` pass every edition but Cloud, so never use them for a feature Community must not have.
- Mapping — a row of `externalIntegrationMapping`, written through `createMappingService`. It is the only link between a Carbon record and a provider's id.
- Ledger delegation — a spend provider owns a ledger family, so Carbon stops posting it and stops pushing its documents (`applyLedgerDelegation`).
- Root barrel — `@carbon/ee` reaches `@carbon/auth`, which reads the whole server environment on import. A test, a job or browser code that needs sync rules imports `@carbon/ee/sync`, which takes the registry as an argument.
- Client-safe pair — `@carbon/ee/<feature>` is safe in the browser; `@carbon/ee/<feature>.server` is not. A type the client half exports must not come from the server half.
- Integration connection — a named account for a workflow piece (`integrationConnection`). It is not `companyIntegration`, which holds one row per integration per company.

## Never

- Add an external-id column to a table. Link through `createMappingService`.
- Replace Ramp metadata or a Vault bag whole. Each `patchRamp*` helper owns its own keys and writes through `patchIntegrationState`.
- Put `requireEntitlement` in an app file, or hide a gated page. The check lives here; the page stays visible with an upgrade overlay.

## How it connects

- @carbon/api — an ee run that must write community rows calls a posting. This package never imports the ERP; the ERP passes its writers in (`projectRevenueSynthesizers`).
- @carbon/planning — MRP and scheduling. It is community code and is not gated here.

## Feature guides

- `packages/ee/src/accounting/docs/accounting-sync-handlers.md`: Accounting sync
- `packages/ee/src/accounting/docs/xero-api-contact-structure.md`: Xero Contacts
- `packages/ee/src/accounting/docs/xero-webhooks.md`: Xero Webhooks
