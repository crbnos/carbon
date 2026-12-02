// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Reads the project form runs in the browser (through the caller's client), and
// pure helpers.

import type { Database } from "@carbon/database";
import { toBaseAmount } from "@carbon/database/accounting-currency";
import type { SupabaseClient } from "@supabase/supabase-js";

type Client = SupabaseClient<Database>;

/**
 * The Construction in Progress classes a capital project can build its
 * assets in. Read directly: `getFixedAssetClassesList` drops CIP classes while
 * `CONSTRUCTION_IN_PROGRESS_ENABLED` is false.
 */
export async function getCipFixedAssetClasses(
  client: Client,
  companyId: string
) {
  return client
    .from("fixedAssetClass")
    .select("id, name")
    .eq("companyId", companyId)
    .eq("isConstructionInProgress", true)
    .order("name");
}

/**
 * Lists the active planning groups of the company, for a picker.
 */
export async function getPlanningGroupsList(client: Client, companyId: string) {
  return client
    .from("planningGroup")
    .select("id, name, locationId")
    .eq("companyId", companyId)
    .eq("active", true)
    .order("name", { ascending: true });
}

/** An amount in a document's own currency, with the rate that document
 *  converts at (foreign units per base unit). */
export type DocumentAmount = { amount: number; exchangeRate: number | null };

/**
 * The base total of amounts in different currencies: each converted at its
 * own document's rate before they are added. An amount with no usable rate is
 * counted as it is, and reported, rather than failing the page it is shown on.
 */
export function sumInBase(amounts: DocumentAmount[]): {
  total: number;
  unusableRates: number;
} {
  let total = 0;
  let unusableRates = 0;
  for (const { amount, exchangeRate } of amounts) {
    if (
      exchangeRate !== null &&
      Number.isFinite(exchangeRate) &&
      exchangeRate > 0
    ) {
      total += toBaseAmount(amount, exchangeRate);
    } else {
      total += amount;
      unusableRates++;
    }
  }
  return { total, unusableRates };
}
