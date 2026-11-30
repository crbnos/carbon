# Plan: workflow integrations — API-key sign-in, Shippo as the first piece

Spec: `.ai/specs/2026-11-22-workflow-integration-api-key-auth.md`.
Branch: `naveenkash/workflow-api-key-auth`, stacked on `naveenkash/shipping-priority-queue`
(PR #2285 holds the native Shippo card this work reads).

## Tasks

- [x] **T1 — Allowlist and registry.**
  1. `allowlist.ts`: add `credential` (pasted or native) and `outputs`. Make `oauth`
     optional through a union, so a row holds exactly one of them.
  2. Add `usesConnections(entry)` and `nativeConnectionId(integration)` helpers.
  3. `types.ts`: add the 3 non-OAuth declarations and the `validate` signature.
  4. `registry.ts`: add `getPieceAuthDeclaration(name, type)`. `getPieceActions` takes a
     row's `outputs` when the action has no `outputSchema`, and throws when both exist.
  5. Verify: `pnpm --filter @carbon/jobs test -- registry` passes with new cases.
- [x] **T2 — Credential value and sources.**
  1. `piece-auth.ts`: add `pieceAuthValue`. `resolvePieceAuth` reads one of 3 sources and
     returns `{ ok: true, auth }`.
  2. `oauth.ts`: `requiredScopesFor` returns `[]` without `oauth`. `resolveOAuthApp` refuses
     a row without `oauth`.
  3. New `credential.ts`: `credentialForm(piece)` and `checkCredential(auth, raw)`;
     ee `credential-fields.ts`: `credentialSchema(form)` and `credentialValue`.
  4. Callers: `actions/integration.ts`, `email/gmail.ts`, erp `workflows.service.ts`.
  5. Verify: jobs tests for `pieceAuthValue`, `credentialForm`, `checkCredential` and the native source pass.
- [x] **T3 — ee services.**
  1. `connections.ts`: `createConnection` takes `tokens` or `credential`. Add
     `readConnectionCredential`.
  2. New `native-credential.ts`: read a native card's secret and run its key check.
  3. `pieces.ts`: split into `CONNECTION_PIECES` and `NATIVE_CREDENTIAL_PIECES`.
  4. `hooks.server.ts`: `pieceHooks` over `CONNECTION_PIECES`.
  5. Verify: ee tests pass.
- [x] **T4 — ERP server.**
  1. `settings.server.ts`: `saveIntegrationCredential`.
  2. New route `api+/integrations.connections.$piece.credential.ts`.
  3. `integration-errors.ts`: `invalid-credential`.
  4. Gate the health check, the drawer loader, the connect route and the callback on
     `usesConnections`. The loader returns `credentialForm` for a pasted piece.
  5. The connection provider answers the native source with one option.
- [x] **T5 — Accounts tab form.** Add account and Reconnect open a credential modal for a
  pasted piece. Card Install for a pasted piece opens the drawer on the Accounts tab.
- [x] **T6 — Shippo.**
  1. Add `@activepieces/piece-shippo@0.1.8`, the loader and the `declare module`.
  2. Add the allowlist row with `outputs`.
  3. Add one sentence to the native card's `apiKey` description.
  4. Run `pnpm generate:workflow-catalog`.
- [x] **T7 — Docs and gates.**
  1. Update the rule, the `allowlist.ts` header, `packages/jobs/AGENTS.md` and `packages/ee/AGENTS.md`.
  2. Run Biome, the scoped typechecks (jobs, ee, erp), the scoped tests and `check:workflow-catalog`.
  3. Run `/translate` for the new strings.

## Result

All 7 tasks are done. Run record: `.ai/runs/2026-11-22-workflow-integration-api-key-auth.md`.
