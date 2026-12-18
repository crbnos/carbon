// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * Ramp OAuth scopes — the single source of truth, shared by the API client
 * (`lib/client.ts`, the client-credentials + refresh-token requests) and the
 * client-bundled integration config (`config.tsx`, the "Connect to Ramp"
 * authorize URL).
 *
 * Browser-safe on purpose: NO node/server imports, so `config.tsx` can import
 * the canonical list without pulling `node:crypto` (which `lib/client.ts`
 * imports) into the client bundle. This module exists precisely because
 * `config.tsx` cannot import from `lib/client.ts`.
 */

/**
 * PROVIDER mode: Carbon holds Ramp's accounting-connection seat, so it needs the
 * write scope and every inbound family's read scope.
 *
 * Kept as an array so it reads cleanly; sent space-joined on the token request.
 */
export const RAMP_PROVIDER_SCOPES = [
  "accounting:read",
  "accounting:write",
  "transactions:read",
  "bills:read",
  "bills:write",
  "vendors:read",
  "vendors:write",
  "reimbursements:read",
  "purchase_orders:read",
  "purchase_orders:write",
  "transfers:read",
  // The repayments family calls GET /developer/v1/repayments on EVERY sync run.
  // Without this scope Ramp answers 403 DEVELOPER_7100 ("These scopes are not
  // allowed for this token: repayments:read"), the family logs "repayments
  // drain failed" and returns nothing — every run, silently, since one family's
  // failure does not fail the sync. Live-hit on the sandbox 2026-09-24.
  "repayments:read",
  "statements:read",
  "cashbacks:read",
  "receipts:read",
  "entities:read",
  "business:read"
] as const;

/**
 * PUSH-ONLY mode: another system holds Ramp's accounting-connection seat, so
 * Carbon must NOT request `accounting:write` — Ramp permits exactly one connected
 * accounting provider, and asking for it is what would take the seat.
 *
 * `accounting:read` IS kept: Carbon still needs to enumerate the ACTIVE provider's
 * coding surface, and to see which system holds the connection. Every inbound
 * family's scope is dropped except bills and vendors: push-only pulls bill
 * payments, which is how a Carbon invoice learns it was paid, and, when their
 * switches are on, bills for Carbon's orders and vendors as suppliers. A switch
 * that needs a scope of its own lists it in `RAMP_SWITCH_SCOPES`.
 *
 * NOT requested: `item_receipts:write`. Pushing item receipts was designed and then
 * dropped (2026-09-25) — see `.ai/specs/implemented/2026-09-23-spend-management-push-only-mode.md`
 * §7. Carbon's Ramp app IS configured for that scope, so this is a deliberate
 * choice not to ask for it, not a limitation.
 *
 * Grounded in the per-endpoint `security` blocks of
 * `docs.ramp.com/openapi/developer-api.json`: `/bills/drafts`, `/purchase-orders`,
 * `/vendors` and `/item-receipts` require only their own resource scopes.
 *
 * A scope missing from EITHER set fails quietly, not loudly — Ramp answers
 * `403 DEVELOPER_7100`, the family logs a drain failure and returns nothing, every
 * run. That is how `repayments:read` was missing above until 2026-09-24.
 */
export const RAMP_PUSH_ONLY_SCOPES = [
  "accounting:read",
  "bills:read",
  "bills:write",
  "vendors:read",
  "vendors:write",
  "purchase_orders:read",
  "purchase_orders:write",
  "entities:read",
  "business:read"
] as const;

/**
 * For the files of purchase orders. Ramp takes a file on the request behind an
 * order, not on the order itself.
 */
const RAMP_ORDER_FILE_SCOPES = [
  "unified_requests:read",
  "unified_requests:write"
] as const;

/**
 * Legacy alias. The stored client-credentials path predates modes and is always
 * provider-shaped; new code should name the mode.
 */
export const RAMP_SCOPES = RAMP_PROVIDER_SCOPES;

// The Ramp Developer Console app's configured scope list must stay a superset
// of both modes', or Ramp rejects the authorize request with `invalid_scope`
// before the consent screen. A mode that requests more needs that list changed
// in Ramp's dashboard first.

/**
 * Scopes requested in the OAuth authorization-code (Connect) flow — the mode's
 * resource scopes plus `offline_access` so Ramp returns a refresh token (the app
 * must also have the Refresh Token grant enabled).
 */
export const RAMP_OAUTH_SCOPES = [
  ...RAMP_PROVIDER_SCOPES,
  "offline_access"
] as const;

export const RAMP_PUSH_ONLY_OAUTH_SCOPES = [
  ...RAMP_PUSH_ONLY_SCOPES,
  "offline_access"
] as const;

type RampMode = "provider" | "push-only";

/**
 * The scopes a switch needs, by mode and by the switch's stored name. A connect
 * asks for them only while the switch is stored on (the mode's
 * `settingScopes`), and a grant needs them only then. An install connected with
 * the switch off is unchanged, also when its own Ramp app was set up without
 * the scope; turning the switch on takes a reconnect.
 */
export const RAMP_SWITCH_SCOPES = {
  provider: {
    pushPurchaseOrderFiles: RAMP_ORDER_FILE_SCOPES
  },
  "push-only": {
    pullOrderCardReceipts: ["receipts:read"],
    pushPurchaseOrderFiles: RAMP_ORDER_FILE_SCOPES
  }
} as const satisfies Record<RampMode, Record<string, readonly string[]>>;

function isStoredOn(value: unknown): boolean {
  return value === true || value === "true";
}

/**
 * The scopes a connect asks Ramp for: the mode's, and those of its switches
 * stored on. What a grant that names no scopes received (RFC 6749 §3.3).
 *
 * @param stored - The install's stored settings, if it has an install.
 */
export function rampConnectScopes(mode: RampMode, stored: unknown): string[] {
  const settings = (stored ?? {}) as Record<string, unknown>;
  const base =
    mode === "push-only" ? RAMP_PUSH_ONLY_OAUTH_SCOPES : RAMP_OAUTH_SCOPES;
  const turnedOn = Object.entries(RAMP_SWITCH_SCOPES[mode]).flatMap(
    ([name, scopes]) => (isStoredOn(settings[name]) ? scopes : [])
  );
  return [...new Set([...base, ...turnedOn])];
}

/**
 * The scopes a mode needs that the grant lacks. A grant with no scopes
 * recorded (an install older than `grantedScopes`) is judged only on the
 * switches turned on: it holds none of their scopes, and nothing else would say
 * why the switch sends nothing.
 *
 * @param switches - The install's sync switches. A switch's scopes count only
 * while it is on.
 */
export function missingRampScopes(
  mode: RampMode,
  granted: readonly string[] | undefined,
  switches: Partial<Record<string, boolean>> = {}
): string[] {
  const forSwitches = Object.entries(RAMP_SWITCH_SCOPES[mode]).flatMap(
    ([name, scopes]) => (switches[name] ? scopes : [])
  );
  if (!granted?.length) return [...new Set(forSwitches)];
  const have = new Set(granted);
  const required = new Set<string>([
    ...(mode === "push-only" ? RAMP_PUSH_ONLY_SCOPES : RAMP_PROVIDER_SCOPES),
    ...forSwitches
  ]);
  return [...required].filter((scope) => !have.has(scope));
}

/**
 * Whether the grant lets Carbon send the files of purchase orders. A grant with
 * no scopes recorded is older than these, so it does not.
 */
export function canSendRampOrderFiles(
  granted: readonly string[] | undefined
): boolean {
  return RAMP_ORDER_FILE_SCOPES.every((scope) => granted?.includes(scope));
}
