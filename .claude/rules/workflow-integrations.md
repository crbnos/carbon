---
paths:
  - "packages/jobs/src/workflows/integrations/**"
  - "packages/jobs/src/workflows/actions/integration.ts"
  - "packages/ee/src/integrations/connections.ts"
  - "packages/ee/src/integrations/connect.ts"
  - "packages/ee/src/integrations/piece-integration.ts"
  - "packages/ee/src/integrations/pieces.ts"
  - "packages/ee/src/google-calendar/**"
  - "apps/erp/app/routes/api+/integrations.connections*"
  - "apps/erp/app/routes/api+/workflows.options.ts"
  - "apps/erp/app/modules/settings/settings.service.ts"
  - "apps/erp/app/modules/settings/ui/Integrations/ConnectionsTab.tsx"
  - "apps/erp/app/modules/workflows/workflows.service.ts"
  - "apps/erp/app/modules/workflows/ui/Builder/fields/OptionsField.tsx"
  - "apps/erp/app/modules/workflows/ui/Builder/config/forms/IntegrationNodeForm.tsx"
  - "packages/ee/src/workflows/runtime/integration.ts"
---

# Workflow Integrations (Activepieces pieces)

Third-party steps in a customer workflow, run by a published Activepieces piece,
and the accounts they act as. The piece is the recipe (auth declaration, props,
`run()`); Carbon owns the OAuth app, the callback, the token, the refresh, the UI.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# Allowlist, OAuth, props, visibility, outputs, the step runner
cd packages/jobs && pnpm exec vitest list src/workflows/integrations src/workflows/actions/integration
# Connections: identity, expiry, scopes, health
cd packages/ee && pnpm exec vitest list src/integrations src/workflows/runtime/integration
# Who reads the token, against a database. Every pull request
cd e2e && pnpm exec vitest list database/workflows/piece-auth
```

- The OAuth state binding is tested in `packages/auth/src/lib/oauth-state.server.test.ts`.

Write a title as the rule ("refuses an action the piece has but the allowlist
does not"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- Two steps refreshing one token: one claims the refresh on `refreshingAt`, the
  other waits for its token (`resolveConnectionAuth`).
- A disconnect or uninstall during a refresh wins: the token write lands only on
  an Active row, so a revoked account stays revoked.
- A vendor workspace belongs to one company (`ConnectionWorkspaceTakenError`).
  No unique index spans companies, so the check is not race-proof.
- Uninstalling a piece's card revokes every account of it
  (`revokeConnectionsForPiece`, through `pieceHooks`).
- Install writes the card's `companyIntegration` row and never overwrites its
  metadata (`markIntegrationInstalled`).
- The allowlist version equals the installed package version
  (`assertPinnedVersions`, run by the catalog check).

## Where to start reading

- What is exposed: `PIECE_ALLOWLIST` (`packages/jobs/src/workflows/integrations/allowlist.ts`).
  Read its WHAT BIT US block before you add a piece.
- A step running: `runIntegrationAction`, after `resolvePieceAuth`.
- Accounts: `packages/ee/src/integrations/connections.ts` (`createConnection`,
  `disconnectConnection`).
- The consent round trip: `apps/erp/app/routes/api+/integrations.connections.$piece.connect.ts`
  and `apps/erp/app/routes/api+/integrations.connections.callback.ts`.
- Fetched dropdowns: `OPTIONS_PROVIDERS` in `apps/erp/app/modules/workflows/workflows.service.ts`.

### Adding a piece

1. `pnpm --filter @carbon/jobs add @activepieces/piece-<name>@<exact version>`.
2. Add its name to `ACTIVEPIECES_PIECES` and its row to `PIECE_ALLOWLIST`: exact
   `version`, `label` (the app's own name), action names, the three `oauth` env
   var names, `accountLabel` and `metadata` if the vendor has them. Spell each
   scope as the vendor reports it granted (Google: the full URL, never an alias).
3. Register the OAuth app with the vendor and set the env vars, in
   `.env.example` too. This is the real work and the real gate.
4. A new card: add the client id to `getBrowserEnv()` and `Window.env` in
   `packages/env/src/index.ts`, so the card can show "Coming soon".
5. Add a config calling `definePieceIntegration`, register it in `integrations`,
   and write a migration inserting the piece's `integration` row
   (`companyIntegration.id` is a foreign key to it).
6. Check every exposed action has an `outputSchema`. Run the generator and
   decide each refusal: `omit` the prop (with a `value` if required) or drop the
   action.
7. `pnpm run generate:workflow-catalog && pnpm run check:workflow-catalog`.

## Domain terms

- **Integration node** — its own node kind beside action and condition, storing
  `{ piece, action, inputs }`. Its id is `integration.<piece>.<action>`
  (`integrationStepId`); nothing parses it.
- **Allowlist** — curated, not a marketplace: each vendor needs an OAuth app we
  register and get verified. Versions are exact, so an upstream release never
  changes code we run against a customer's account.
- **Connection** — an `integrationConnection` row: one per connected account, so
  a company may connect several. The token is in the vault, never in `metadata`.
  The API roles may read rows but write none.
- **Same account** — a consent landing on an existing row must be the same
  account (Slack `team_id`, else the account label), or every workflow on that
  row would act as someone else.
- **Reconnect needed** — the account lacks a scope the piece needs
  (`missingScopes` against `requiredScopesFor`). Grants never recorded are never
  flagged.
- **Pin and omit** — allowlist `props` overrides: a pinned `value` is merged at
  run time, never stored, and a node value wins. `omit` keeps a prop off the form
  entirely. Hidden props go to `advancedInputs`, outside the validator's reach.
- **Refuse, never degrade** — an unmappable prop or an action with no
  `outputSchema` fails the generator. A half-described action never reaches a
  canvas.
- **`outputSchema`** — authoring metadata, not a contract: a field that does not
  match is `null`, never a failed step.
- **Options source** — a fetched dropdown names a `provider`, never a piece.
- **Slack** — the Slack card is the piece card; the Assistant uses a connection
  too (`getSlackWorkspace`).

## Never

- Import a piece package outside `registry.ts`, or `@carbon/jobs/integrations`
  from browser code. `packages/ee/src/workflows` is bundled for the browser.
- Read a connection or its token through the owner's client. Use the service
  role with the run's `companyId` (`resolvePieceAuth`).
- Delete a connection row on disconnect. A saved node references its id.
- Accept a consent whose state is not the cookie-bound one, or log a callback's
  parameter values: `code` is a live credential.
- Support a non-OAuth2 piece through this path (`UnsupportedPieceAuthError`), or
  widen Gmail past send-only without a compliance decision (restricted scopes
  need an annual security assessment).

## How it connects

- **catalog** — the allowlist becomes `WORKFLOW_INTEGRATION_CATALOG`; see
  `workflow-event-catalog.md`.
- **engine** — `integrationExecutor` calls `ctx.services.runIntegration`;
  links render only where the input declares `links`.
- **settings** — a piece is an ordinary integration card; its Accounts tab is
  `apps/erp/app/modules/settings/ui/Integrations/ConnectionsTab.tsx`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/jobs
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- `.ai/specs/implemented/2026-08-31-workflow-integration-outputs.md` and the
  `2026-09-01-*-workflow-piece.md` specs in the same folder
- Actions: `.claude/rules/workflow-actions.md`
