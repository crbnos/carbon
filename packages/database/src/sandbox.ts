// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./types.ts";

/** Whether a company is a sandbox, and who besides its employees it may email. */
export type CompanySandbox = {
  enabled: boolean;
  /** Exact addresses and `@domain` entries. Empty for a live company. */
  recipients: string[];
};

/**
 * The one read of a company's sandbox rule. Every place that reaches outside
 * the company (email, Stripe, and next accounting connects and workflow
 * webhooks) asks here, so the rule has one source and a new exit adds one
 * call, not another hand-written select.
 *
 * A missing company is an error, never a live company: callers fail closed.
 * Never read `isSandbox` or `sandboxRecipients` in server code anywhere else
 * (a select, or a field of a row read another way): the
 * `sandbox-read-through-helper` lint rule refuses it. The flag is `enabled` here
 * so that a raw column read stands out.
 */
export async function getCompanySandbox(
  client: SupabaseClient<Database>,
  companyId: string
): Promise<
  { data: CompanySandbox; error: null } | { data: null; error: PostgrestError }
> {
  const company = await client
    .from("company")
    .select("isSandbox, sandboxRecipients")
    .eq("id", companyId)
    .single();
  if (company.error) return { data: null, error: company.error };
  return {
    data: {
      enabled: company.data.isSandbox,
      recipients: company.data.isSandbox ? company.data.sandboxRecipients : []
    },
    error: null
  };
}
