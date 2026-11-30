# Workflow integrations: API-key sign-in, and Shippo as the first piece

> Status: in-progress
> Author: naveenkash
> Date: 2026-11-22

## TLDR

Workflow integration steps (Activepieces pieces) sign in with OAuth only. Most pieces
sign in with an API key, a username and password, or a custom form instead. This spec
adds those three kinds. A company pastes the credential into a form. Carbon checks it
with the piece's own `validate` and keeps it in the Vault. Then the step runs with it. Shippo is the first piece. Its steps
use the API key that the native Shippo card already stores, so the user enters the key
once. The allowlist can also describe what an action returns, because most pieces
(Shippo too) do not.

Research: `.ai/research/2026-11-22-activepieces-non-oauth-auth.md`. Earlier rounds:
`.ai/research/activepieces-integration-findings.md`, `.ai/research/activepieces-decisions.md`.
Rule: `.claude/rules/workflow-integrations.md`.

## Overview diagram

```mermaid
flowchart LR
    S["Integration step"] --> R["resolvePieceAuth"]:::hot
    R --> O["OAuth connection, refresh"]
    R --> P["Pasted connection"]:::new
    R --> N["Native card secret"]:::new
    O --> V["pieceAuthValue"]:::new
    P --> V
    N --> G["Native key check"]:::new
    G --> V
    V --> X["piece run with context.auth"]
    classDef hot stroke-width:3px
    classDef new stroke-dasharray:4 3
```

## Problem Statement

1. **Only OAuth pieces can be allowlisted.** `getPieceOAuth2Auth` throws
   `UnsupportedPieceAuthError` for `SECRET_TEXT`, `BASIC_AUTH` and `CUSTOM_AUTH`
   (`packages/jobs/src/workflows/integrations/registry.ts:117`). The rule lists them as
   a v1 non-goal. Each OAuth vendor also needs an app that Carbon registers and gets
   verified. An API-key vendor needs no app, so these pieces are the cheapest to add.
2. **Three places hand a piece its credential, and all send `{ access_token }`.**
   `actions/integration.ts:214`, `workflows.service.ts:928` and `email/gmail.ts:132`. A
   `SECRET_TEXT` piece reads `context.auth.secret_text`, so it gets `undefined`.
3. **The scope check throws for a piece with no OAuth declaration.** `requiredScopesFor`
   (`oauth.ts:86`) falls through to `getPieceOAuth2Auth`. Its 4 callers would break: the
   card health check, the settings drawer loader, the connection dropdown and
   `resolvePieceAuth`.
4. **Connecting always opens an OAuth popup.** `definePieceIntegration` hard-codes
   `startIntegrationConnect` (`piece-integration.ts:37`). Add account and Reconnect in
   `ConnectionsTab.tsx` go the same way. No route saves a pasted credential.
5. **Most pieces do not describe their output.** The generator refuses an action without
   an `outputSchema` (`catalog.ts:100`). About 8% of pieces declare one
   (`types.ts:76`). None of Shippo's 3 actions does.
6. **Shippo already has a card.** A piece card's id must equal the piece name
   (`piece-integration.ts:32`), and the native `shippo` card holds that id. The native
   card stores the API key in the Vault bag of `companyIntegration`.

## Proposed Solution

### 1. The allowlist row names its credential

`AllowlistEntry` gets one optional field, `credential`. A row has exactly one of
`oauth` or `credential`. A type union and a test enforce that.

| Row shape | Meaning |
|---|---|
| `oauth: { … }` (unchanged) | OAuth2 connection, as today |
| `credential: { type: "SECRET_TEXT" \| "BASIC_AUTH" \| "CUSTOM_AUTH" }` | Pasted connection: a form, one `integrationConnection` row per account |
| `credential: { type: "SECRET_TEXT", integration: "shippo", secret: "apiKey" }` | Native credential: the piece reads one secret of a native integration card |

`registry.ts` gets `getPieceAuthDeclaration(name, type)`. It returns the piece's
declaration of that type, or throws `UnsupportedPieceAuthError` when the piece does not
offer it. `getPieceOAuth2Auth` becomes a call to it with `"OAUTH2"`. The catalog check
asserts that every row's type is one the piece offers.

### 2. One builder makes `context.auth`

`pieceAuthValue(type, credential)` (new, `integrations/piece-auth.ts`) is the one place
that knows the shape per type:

| Type | Stored credential | `context.auth` |
|---|---|---|
| `OAUTH2` | access token | `{ access_token }` (unchanged) |
| `SECRET_TEXT` | string | `{ type: "SECRET_TEXT", secret_text }` |
| `BASIC_AUTH` | `{ username, password }` | `{ type: "BASIC_AUTH", username, password }` |
| `CUSTOM_AUTH` | props object | `{ type: "CUSTOM_AUTH", props }` |

`resolvePieceAuth` returns `{ ok: true, auth }`, where `auth` is the `context.auth`
value. It no longer returns `accessToken`. The 3 callers pass `auth` through as it is.
The OAuth value stays `{ access_token }` exactly, so the 3 installed pieces see no
change.

### 3. `resolvePieceAuth` reads one of three sources

1. If the row has `oauth`, keep today's path: scopes, refresh config, `resolveConnectionAuth`.
2. If the row has a pasted `credential`, read the connection row. Check that it belongs to
   this piece and company and is usable. Then read the Vault bag with the new
   `readConnectionCredential`. No scopes and no refresh apply.
3. If the row has a native `credential`, the `connectionId` must be the native token (see
   section 5). Read the card's secrets with `resolveIntegrationSecrets`. Then run the
   card's own key check. An absent, inactive or keyless card returns `reason: "not-set-up"`.
   A key the check refuses returns `reason: "refused"` with the card's own message.

`requiredScopesFor` returns `[]` for every row without `oauth`. So `missingScopes` and
`needsReconnect` see nothing to flag.

### 4. Pasted connections

**Storage.** No migration. `save_connection` takes `p_auth_type text` and `p_secret jsonb`
(`20261026151302`). A pasted connection stores `authType` = the piece's type, `expiresAt`
= NULL, and the Vault bag `{ credential: <raw value> }`. `readTokens` stays OAuth-only.
`readConnectionCredential` refuses a bag with no `credential` key and throws
`ConnectionSecretUnavailableError`, so it never returns `undefined`.

**Form fields.** The server reads the piece's auth declaration and returns a plain list
of fields (`credentialForm`). The browser never loads piece code.

| Piece declaration | Field |
|---|---|
| `SECRET_TEXT` | one password field, label from the piece's `displayName` |
| `BASIC_AUTH` | text field + password field, labels from `username.displayName` / `password.displayName` |
| `CUSTOM_AUTH` `SHORT_TEXT` / `LONG_TEXT` | text field / text area |
| `CUSTOM_AUTH` `SECRET_TEXT` | password field |
| `CUSTOM_AUTH` `NUMBER` / `CHECKBOX` | number field / switch |
| `CUSTOM_AUTH` `STATIC_DROPDOWN` / `STATIC_MULTI_SELECT_DROPDOWN` | select / multi-select with the piece's options |
| `CUSTOM_AUTH` `MARKDOWN` | read-only help text, no value |

**Save.** A new service function `saveIntegrationCredential` (`settings.server.ts`,
`update: settings`, not published) does these steps:

1. Look up the allowlist row. Refuse a piece whose row has no pasted `credential`.
2. Build a zod schema from `credentialForm` and parse the submitted values.
3. Call the piece's `validate({ auth: raw, server })`, if the piece declares one. `server`
   is a stub whose fields throw, like the other host stubs in `context.ts`. Stop after 10 s.
4. If `validate` returns `valid: false`, throws or times out, refuse with the code
   `invalid-credential`. Log the piece's own `error` text. Never show it.
5. Call `createConnection` with `authType`, `{ credential: raw }`, the name and, for
   Reconnect, the `connectionId`.
6. Call `markIntegrationInstalled` and `invalidateIntegrationHealthCache`, as the OAuth
   callback does.

The route `api+/integrations.connections.$piece.credential.ts` is a thin action over it.
It uses `requirePermissions({ update: "settings" })`, like the connect route.

**Names and Reconnect.** Install from the card names the account after the card, with
`renameIfTaken`. Add account takes a typed name. Reconnect replaces the credential on the
same row. It does not compare account identity, because an API key carries none.

### 5. Native credential (Shippo)

- **The connection input.** The connection provider sees the native row. It returns one
  option, `{ value: "integration:shippo", label: "Shippo" }`, when the `shippo` card is
  active and holds an `apiKey`. Else it returns no options, with `emptyHref` set to the
  Shippo card. The builder already hides the connection field when there is one option,
  and still stores the value on the node. So the "Connect …" gate in
  `IntegrationNodeForm` works unchanged.
- **The key check.** `@carbon/ee` keeps a map from integration id to its key check
  (`NATIVE_CREDENTIAL_CHECKS`): `shippo → checkSecrets`, which calls `shippoKeyRefusal`.
  Source 3 calls it, and the check reads `APP_ENV`. So a live key
  (`shippo_live_`) refuses a workflow step outside production, as it refuses the native
  provider today.
- **The card.** `ACTIVEPIECES_PIECES` (ee `pieces.ts`) splits into `CONNECTION_PIECES`
  (gmail, google-calendar, slack) and `NATIVE_CREDENTIAL_PIECES` (shippo).
  `ACTIVEPIECES_PIECES` stays their union, so the allowlist `Record` still names every
  piece. `pieceHooks` (`hooks.server.ts:88`), the Accounts tab
  (`integrations.$id.tsx:1041`) and the piece branch of the health check
  (`settings.service.ts:2955`) apply to connection pieces only. The native `shippo` card
  keeps its own settings, install, health and uninstall.
- **Uninstall.** Deactivating the native card makes the provider return no options. A saved
  step then fails with "reconnect" copy that points at the Shippo card. No connection row
  exists, so nothing needs revoking.

### 6. The allowlist may describe an action's output

`AllowlistEntry` gets `outputs?: Record<actionName, PieceOutputSchema>`, the same type a
piece declares. `buildPieceActionDeclarations` uses it when the action has no
`outputSchema`. If both exist, the generator throws. That forces the row to drop its
copy when an upstream release adds one.

### 7. The Shippo allowlist row

| Field | Value |
|---|---|
| `package` / `version` | `@activepieces/piece-shippo` / `0.1.8` |
| `label` | `Shippo` |
| `credential` | `{ type: "SECRET_TEXT", integration: "shippo", secret: "apiKey" }` |
| actions | `create_order`, `find_order`, `find_shipping_label` |
| props | `create_order.additional_line_items` → `omit: true` (a `Json` prop) |
| `outputs` | one schema per action, from the fields below |

Output fields (from Shippo's API reference; the plan confirms each path against a
test-key response):

| Action | Returns | Fields |
|---|---|---|
| `create_order`, `find_order` | Order | `object_id`, `order_number`, `order_status`, `placed_at`, `to_address` (name, company, street1, city, state, zip, country, email, phone), `shipping_method`, `shipping_cost`, `shipping_cost_currency`, `subtotal_price`, `total_tax`, `total_price`, `currency`, `weight`, `weight_unit`, `line_items` (title, sku, quantity, total_price, currency, weight, weight_unit) |
| `find_shipping_label` | Transaction | `object_id`, `status`, `tracking_number`, `tracking_status`, `tracking_url_provider`, `label_url`, `commercial_invoice_url`, `eta`, `object_created` |

### Design Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Which kinds | `SECRET_TEXT`, `BASIC_AUTH`, `CUSTOM_AUTH` (user) | Covers every non-OAuth kind a piece can declare except `OIDC`, which no candidate piece uses |
| How the row names its kind | Explicit `credential.type`, exclusive with `oauth` | Google Calendar offers both OAUTH2 and CUSTOM_AUTH. Guessing the kind from the piece would pick wrongly |
| Shape of `context.auth` | Framework shapes for the 3 new kinds; OAuth stays `{ access_token }` | The pieces read these exact fields. Changing the OAuth value risks the 3 shipped pieces for no gain |
| Where the shape is built | One `pieceAuthValue`, returned by `resolvePieceAuth` | 3 callers build it by hand today. One builder stops them drifting |
| Storage | Existing table and RPCs, Vault bag `{ credential }`, no migration | `authType` is free text and `save_connection` takes jsonb. A key needs no refresh columns |
| Credential readers | `readTokens` (OAuth) and `readConnectionCredential` (pasted), each refuses the other's bag | Lesson "A credential has exactly one reader": fail loudly, never return `undefined` |
| Check before save | Run the piece's `validate`, 10 s limit; refuse on false, throw or timeout | Activepieces does the same. A bad key found at save time beats a failed run later |
| Error text on a refused key | Carbon's own copy; log the piece's text | The rule says never show a vendor's own message to the user |
| Reconnect | Replaces the credential on the same row, no identity check (user) | An API key carries no account identity to compare |
| Reconnect form | Asks for every field again; reads nothing back | Every field lives in the Vault bag. No secret leaves the server |
| Card Install for a pasted piece | Opens the drawer on the Accounts tab with the credential form open | The card config is static and the fields come from the server. The drawer loader already reads the piece. (Recommended; user delegated) |
| Shippo key | Reuse the native card's `apiKey` (user) | The user enters the key once, and the live-key rule covers workflows too |
| Shippo connection input | One option `integration:shippo` from the connection provider | The builder's gate, hidden field and stored value all work unchanged. (Recommended; user delegated) |
| Shippo with no API key | No options; "Connect" points at the Shippo card | The native card's `apiKey` is optional. The author must see where to add it. (Recommended; user delegated) |
| Shippo actions | All three; drop `additional_line_items` (user) | The `Json` prop has no Carbon input type |
| Output descriptions | Allowlist `outputs`; refuse when the piece also declares one | About 8% of pieces declare outputs. Refusing both stops a stale copy hiding a new upstream schema |
| How the general form is proven | Unit tests against a fake piece; browser test waits for the first pasted piece (user) | No piece in this change uses the form |
| Triggers | Out of scope | Unchanged v1 non-goal |

#### Heuristics

| # | Heuristic | Answer |
|---|---|---|
| 1 | Multi-tenancy | No new table. Every read filters by `companyId` from the run or the request. The native source reads `companyIntegration` by `(id = "shippo", companyId)` |
| 2 | Service shape | `saveIntegrationCredential` is a `defineServiceFn` in `settings.server.ts`, like `renameIntegrationConnection` |
| 3 | RLS coverage | N/A: no new table. Writes stay service-role only, as for every connection write today |
| 4 | Permission scoping | Credential route: `update: settings`, the same as the connect route |
| 5 | Form pattern | `ValidatedForm` + `validator(zod)`. The zod schema comes from `credentialForm` on both sides |
| 6 | Module layout | Building blocks in the existing jobs `integrations/` and ee `integrations/` files; one new route; no barrel |
| 7 | Backward compatibility | `resolvePieceAuth`'s return shape changes; it is internal, with 3 callers. Existing OAuth rows, nodes and connections stay unchanged |

## Data Model Changes

None. `integrationConnection` (`20261026151302_workflow-integration-connections.sql`)
already stores a non-OAuth row:

| Column | Pasted connection value |
|---|---|
| `authType` | `SECRET_TEXT`, `BASIC_AUTH` or `CUSTOM_AUTH` |
| `expiresAt`, `refreshingAt` | NULL |
| `accountLabel` | NULL |
| `metadata` | `{}` |
| Vault bag (`connection:<companyId>:<id>`) | `{ "credential": <raw value> }` |

A native-credential piece writes no row.

## API / Service Changes

| Where | Change |
|---|---|
| `jobs/.../integrations/allowlist.ts` | `credential` and `outputs` fields; `oauth` optional; Shippo row; header comment |
| `jobs/.../integrations/registry.ts` | `getPieceAuthDeclaration`; `shippo` in `PIECE_LOADERS` |
| `jobs/.../integrations/types.ts` | Declarations for `SECRET_TEXT`, `BASIC_AUTH`, `CUSTOM_AUTH` with `validate` |
| `jobs/.../integrations/oauth.ts` | `requiredScopesFor` returns `[]` without `oauth` |
| `jobs/.../integrations/piece-auth.ts` | `pieceAuthValue`; 3 sources; returns `{ ok, auth }`; `credentialForm` |
| `jobs/.../integrations/catalog.ts` | Read row `outputs`; refuse both |
| `jobs/.../actions/integration.ts`, `email/gmail.ts`, `erp workflows.service.ts` | Pass `auth` from `resolvePieceAuth`; connection provider handles the native source |
| `ee/integrations/connections.ts` | `readConnectionCredential` |
| `ee/integrations/pieces.ts` | `CONNECTION_PIECES`, `NATIVE_CREDENTIAL_PIECES` |
| `ee/integrations/piece-integration.ts` | Install for a pasted piece opens the Accounts tab |
| `ee/hooks.server.ts` | `pieceHooks` over `CONNECTION_PIECES` |
| `ee/integrations/native-credential.ts` | `readNativeCredential`; `NATIVE_CREDENTIAL_CHECKS`: `shippo → checkSecrets` (`shippoKeyRefusal`) |
| `erp settings.server.ts` | `saveIntegrationCredential` |
| `erp routes/api+/integrations.connections.$piece.credential.ts` | New action route |
| `erp settings.service.ts:2955`, `integrations.$id.tsx:1041` | Piece behaviour for connection pieces only; loader returns `credentialForm` |
| `erp integration-errors.ts` | `invalid-credential` code and copy |
| `packages/jobs/package.json` | `@activepieces/piece-shippo` `0.1.8` (user approved) |

## Closest Sibling

The OAuth piece connection path, which this extends:

| This feature | Copies |
|---|---|
| Credential route | `api+/integrations.connections.$piece.connect.ts` + `.callback.ts` (permission, refusal checks, `createConnection`, `markIntegrationInstalled`) |
| Credential form | Add account in `ConnectionsTab.tsx` |
| `saveIntegrationCredential` | `renameIntegrationConnection` in `settings.server.ts` |
| Native credential read | `loadTrackingProviders` in `tracking/transit.server.ts` (`resolveIntegrationSecrets`) |
| Shippo allowlist row | The Gmail row (`omit`, a narrowed action set) |

Deviations: the form replaces the consent popup, and the native source has no connection
row. Both are Design Decisions above.

## UI Changes

Archetype: the existing integration Details drawer, Accounts tab (`ConnectionsTab.tsx`).
No new page.

1. For a pasted piece, Add account and Reconnect open a modal form built from
   `credentialForm`, in place of the OAuth popup.
2. For a pasted piece, the card's Install opens the drawer on the Accounts tab with that
   form open.
3. The "Reconnect needed" scope copy never shows for a pasted piece, because it has no
   scopes.
4. The native Shippo card gets one sentence in its `apiKey` description: the key also lets
   Workflows use Shippo steps.
5. In the builder, an Integration node offers Shippo with Create Order, Find Order and
   Find Shipping Label. All new strings go through Lingui.

## Acceptance Criteria

- [ ] `pnpm --filter @carbon/jobs` catalog generation emits `integration.shippo.create_order`,
      `integration.shippo.find_order` and `integration.shippo.find_shipping_label`, each with
      its declared outputs. `create_order` has no `additional_line_items` input.
- [ ] The catalog check fails when a row declares `outputs` for an action whose piece also
      declares an `outputSchema`, and when a row's `credential.type` is not one the piece offers.
- [ ] A unit test with a fake `SECRET_TEXT` piece: saving a credential whose `validate`
      returns `valid: false` stores nothing and returns `invalid-credential`. A valid one
      creates an Active row with `authType = "SECRET_TEXT"`, `expiresAt` NULL and bag
      `{ credential }`.
- [ ] The same test for `BASIC_AUTH` and `CUSTOM_AUTH` checks the zod schema built from
      `credentialForm`: a missing required field is refused before `validate` runs.
- [ ] `pieceAuthValue` returns the 4 shapes in section 2. A test asserts the OAuth value is
      exactly `{ access_token }`.
- [ ] Reconnect on a pasted connection replaces the bag on the same row id, with no
      identity check.
- [ ] `requiredScopesFor` returns `[]` for the Shippo row. The settings drawer for Shippo
      loads without error.
- [ ] With the native Shippo card active and a `shippo_test_` key: a workflow with Find
      Order runs, and the step output holds `order_number` from Shippo.
- [ ] With a `shippo_live_` key and `APP_ENV` not production, the same step fails before
      any call to Shippo, and the run shows the live-key copy.
- [ ] With the native card holding no `apiKey`, the builder's Shippo node shows "Connect"
      linking to the Shippo card.
- [ ] The native Shippo card keeps its settings form, health and uninstall. Its drawer has
      no Accounts tab. Uninstalling it calls no `revokeConnectionsForPiece`.
- [ ] Google Calendar, Slack and Gmail steps still run (their existing tests pass unchanged,
      apart from the `resolvePieceAuth` return shape).
- [ ] `.claude/rules/workflow-integrations.md`, the `allowlist.ts` header and
      `packages/jobs/AGENTS.md` describe the 3 credential sources. The non-goals list drops
      non-OAuth auth.

## Risks

| Risk | Severity | Mitigation |
|---|---|---|
| The pasted-connection form ships with no browser test | Med | Unit tests cover the field mapping, the zod schema, `validate` and the save. The first pasted piece adds a browser playbook |
| A piece's `validate` reads `server` or hangs | Low | `server` fields throw; a 10 s limit refuses the save with `invalid-credential` |
| Shippo output paths differ from the API reference | Med | The plan reads one real test-key response per action before it writes `outputs` |
| `create_order` sends prices and weights as text | Low | The piece declares them `ShortText`. Carbon's string coercion sends a number as its text form, which Shippo accepts |
| A stored credential reaches `metadata` or logs | High | Pasted values go only to the Vault bag. A test asserts `metadata` is `{}` and the log line names fields, not values |
| An upstream Shippo release changes props | Low | The version is pinned exactly and `assertPinnedVersions` checks it |

## Open Questions

- [x] Which non-OAuth kinds to support — **Answer (user):** all three: `SECRET_TEXT`, `BASIC_AUTH`, `CUSTOM_AUTH`.
- [x] Reconnect on a pasted connection — **Answer (user):** replace the credential on the same row, with no identity check.
- [x] Add `@activepieces/piece-shippo` as a production dependency — **Answer (user):** yes, pinned to `0.1.8`.
- [x] Where Shippo steps get their key — **Answer (user):** reuse the native card's `apiKey`, with the live-key check.
- [x] Pieces that do not describe their output — **Answer (user):** the allowlist may declare `outputs` per action.
- [x] How to prove the general form, which no shipped piece uses — **Answer (user):** unit tests against a fake piece now; the browser test comes with the first pasted piece.
- [x] Which Shippo actions to expose — **Answer (user):** all three; `additional_line_items` is omitted.
- [x] Card Install for a pasted piece — **Answer (recommended; user delegated):** open the drawer on the Accounts tab with the form open.
- [x] How a Shippo step names its credential — **Answer (recommended; user delegated):** one connection option, `integration:shippo`.
- [x] Shippo card with no API key — **Answer (recommended; user delegated):** no options; "Connect" links to the Shippo card.
- [x] Error text for a refused credential — **Answer (recommended; user delegated):** Carbon's own copy; the piece's text goes only to the log.

## Changelog

- 2026-11-22: Created. Questions resolved with the user; four answered by recommendation after the user delegated them.
- 2026-11-22: Implemented. Two changes from the draft:
  1. `saveIntegrationCredential` answers a refusal as data (`{ saved: false, code }`), so the tab words it through `integration-errors.ts`.
  2. Card Install for a pasted piece is `definePieceIntegration(piece, { signIn: "credential" })`.
  The live Find Order criterion waits for a Shippo test key on a running stack.
