// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getTrackingProvider } from "../tracking/registry";
import { resolveIntegrationSecrets } from "./secrets";

/**
 * One secret a NATIVE integration card stores, read for a workflow piece that
 * signs in with it — Shippo's API key, entered once on the Shippo card.
 *
 * The card's own reader (`resolveIntegrationSecrets`) is the only reader, as for
 * every `companyIntegration` secret. The card's own key check runs too, so a
 * workflow step refuses exactly what the native integration refuses.
 */

export type NativeCredential =
  | { ok: true; value: string }
  /** The card is not installed, is switched off, or holds no such secret. */
  | { ok: false; reason: "not-installed" | "missing" }
  /** The card's own check refused the secret; `message` says why. */
  | { ok: false; reason: "refused"; message: string };

/**
 * Each native card's own check of its secrets, keyed by card id — the check that
 * card already runs before it uses them. A card with no check is not listed.
 */
const NATIVE_CREDENTIAL_CHECKS: Record<
  string,
  (secrets: Record<string, unknown>) => string | null
> = {
  // A live key works only in production (`shippoKeyRefusal`).
  shippo: (secrets) =>
    getTrackingProvider("shippo")?.checkSecrets?.(secrets) ?? null
};

/** Whether a native card is installed and active for the company. */
async function readInstalledIntegration(
  serviceClient: SupabaseClient<Database>,
  companyId: string,
  integrationId: string
) {
  const { data, error } = await serviceClient
    .from("companyIntegration")
    .select("id, active, metadata, secretRef")
    .eq("companyId", companyId)
    .eq("id", integrationId)
    .maybeSingle();
  // A failed read must not look like "not installed".
  if (error) throw error;
  return data !== null && data.active ? data : null;
}

/** Throws when a read fails; every other outcome is a `NativeCredential`. */
export async function readNativeCredential(
  serviceClient: SupabaseClient<Database>,
  args: { companyId: string; integration: string; secret: string }
): Promise<NativeCredential> {
  const installed = await readInstalledIntegration(
    serviceClient,
    args.companyId,
    args.integration
  );
  if (installed === null) return { ok: false, reason: "not-installed" };

  const secrets = ((await resolveIntegrationSecrets(
    serviceClient,
    args.companyId,
    args.integration,
    installed.metadata,
    installed.secretRef
  )) ?? {}) as Record<string, unknown>;

  const raw = secrets[args.secret];
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "") return { ok: false, reason: "missing" };

  const refusal = NATIVE_CREDENTIAL_CHECKS[args.integration]?.(secrets) ?? null;
  if (refusal !== null)
    return { ok: false, reason: "refused", message: refusal };

  return { ok: true, value };
}
