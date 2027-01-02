// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { SUPABASE_INTERNAL_URL } from "@carbon/env";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";

const logger = getLogger("lib", "label-company");

/** The company as a label prints it: its logos as internal storage URLs. */
export type LabelCompany = {
  logoLight: string | null;
  logoLightIcon: string | null;
  /** The label's `company.*` variables, read in the same query. */
  name: string;
  city: string | null;
  countryCode: string | null;
};

/**
 * The company's name, place and logos for a label, the logo paths expanded
 * against the internal storage URL: the server that renders the label fetches
 * them, never a browser. Not `getCompany`'s public URLs, which browser-facing
 * callers share. A failed read is logged and answers null: the label prints
 * without them.
 */
export async function getCompanyLogoForLabel(
  client: SupabaseClient<Database>,
  companyId: string
): Promise<LabelCompany | null> {
  const { data, error } = await client
    .from("company")
    .select("logoLight, logoLightIcon, name, city, countryCode")
    .eq("id", companyId)
    .maybeSingle();
  if (error) {
    logger.error("Failed to read the company for a label", {
      companyId,
      error
    });
    return null;
  }
  if (!data) return null;

  const expand = (path: string | null) =>
    path
      ? `${SUPABASE_INTERNAL_URL}/storage/v1/object/public/public/${path}`
      : null;
  return {
    logoLight: expand(data.logoLight),
    logoLightIcon: expand(data.logoLightIcon),
    name: data.name,
    city: data.city,
    countryCode: data.countryCode
  };
}
