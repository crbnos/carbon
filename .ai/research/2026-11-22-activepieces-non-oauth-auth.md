# Activepieces non-OAuth piece auth — findings

Date: 2026-11-22. Question: what does a piece that signs in with an API key, a
username and password, or a custom form expect from its host, and what does the
Shippo piece need? Prior research: `activepieces-integration-findings.md`,
`activepieces-decisions.md` (both put non-OAuth auth out of scope for v1).

## Sources read

- `@activepieces/pieces-framework` 0.32.0 (npm), `src/lib/context/index.d.ts` and
  `src/lib/property/authentication/*.d.ts`.
- `@activepieces/shared` 0.96.2 (npm), `src/lib/automation/app-connection/app-connection.d.ts`.
- `@activepieces/piece-shippo` 0.1.8 (npm), the bundled `src/index.js`.
- Carbon: `packages/jobs/src/workflows/integrations/`, `packages/ee/src/integrations/`,
  `packages/ee/src/shippo/`.

## The three non-OAuth auth kinds

A piece's `run()` gets `context.auth` typed `AppConnectionValueForAuthProperty<PieceAuth>`.
For each kind, the host passes this value:

| Piece auth | `context.auth` passed to `run()` | Form the host shows |
|---|---|---|
| `SECRET_TEXT` | `{ type: "SECRET_TEXT", secret_text: string }` | one secret field (`displayName` from the piece) |
| `BASIC_AUTH` | `{ type: "BASIC_AUTH", username: string, password: string }` | two fields, labels from `username.displayName` / `password.displayName` |
| `CUSTOM_AUTH` | `{ type: "CUSTOM_AUTH", props: { [key]: value } }` | one field per entry of `props` |

`CUSTOM_AUTH` props are limited by the framework (`CustomAuthProps`) to `SHORT_TEXT`,
`LONG_TEXT`, `SECRET_TEXT`, `NUMBER`, `STATIC_DROPDOWN`, `STATIC_MULTI_SELECT_DROPDOWN`,
`CHECKBOX` and `MARKDOWN` (display text, no value). No fetched dropdowns, no files.

OAuth2 (for contrast) is `{ type: "OAUTH2", access_token, … }`. Carbon passes only
`{ access_token }` today, and the three installed pieces accept that.

## Validation

Every auth kind may declare `validate({ auth, server })`, which returns
`{ valid: true }` or `{ valid: false, error }`. **`validate` receives the raw value,
not the connection value**: a string for `SECRET_TEXT`, `{ username, password }` for
`BASIC_AUTH`, the props object for `CUSTOM_AUTH`. Activepieces calls it when a user
saves a connection, and refuses the save when it returns `valid: false`.

`server` is `{ apiUrl, publicUrl }` (Activepieces' own server). A piece that reads it
would fail under Carbon; Shippo's `validate` does not read it.

## Activepieces' connection model

One connection row per account, holding the connection value. A non-OAuth connection
has no expiry and no refresh. Reconnecting replaces the value. There is no account
identity to compare, so a reconnect can switch to another account without warning.

## The Shippo piece (0.1.8)

| Item | Value |
|---|---|
| Auth | `SECRET_TEXT` "API Token"; `validate` calls `GET https://api.goshippo.com/orders/` with `Authorization: ShippoToken <key>` |
| Actions | `create_order`, `find_order`, `find_shipping_label` |
| Triggers | `new_order`, `new_shipping_label` (polling; Carbon runs no triggers) |
| `outputSchema` | none of the three actions declares one |
| Props of note | `create_order` has 37 props; `additional_line_items` is `Json`; `total_price` and `weight` are `ShortText` |
| How `run()` reads the key | `context.auth.secret_text` |
| Dependencies | none (bundled) |

Carbon's catalog generator refuses an action without an `outputSchema`
(`catalog.ts:100`, `UnmappableOutputError`). The comment on `PieceAction.outputSchema`
(`types.ts:76`) says about 8% of pieces declare one. So most future pieces need the host
to supply the output description, not only Shippo.

## Carbon's native Shippo integration

The `shippo` card (`packages/ee/src/shippo/config.tsx`) stores `signingSecret`
(required) and `apiKey` (optional) in the Vault bag of `companyIntegration`
(`SECRET_KEYS.shippo`, `integrations/secrets.ts:60`). The one reader is
`resolveIntegrationSecrets` (lesson: "A credential has exactly one reader").
`shippoKeyRefusal` (`provider.ts:78`) refuses a `shippo_live_` key outside production
on every call the provider makes.

A piece card's id must equal its piece name (`piece-integration.ts:32`), and the
native card already holds the id `shippo`.

## Implications for Carbon

1. The `context.auth` value differs per auth kind, so one builder must make it from the
   stored credential and the piece's declared kind.
2. A non-OAuth connection has no scopes, no refresh and no account identity. The scope
   check must return "nothing required" for it, not throw.
3. A connection form can be generated from the piece's auth declaration alone, for all
   three kinds.
4. The save must run the piece's `validate` server-side before it stores the value.
5. The allowlist needs a way to describe an action's output when the piece does not.
6. Shippo's key already lives on the native card, so the piece needs a second credential
   source: a native integration's stored secret, instead of a connection row.
