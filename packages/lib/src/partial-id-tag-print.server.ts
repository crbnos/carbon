// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Records who printed each tag and how: one `partialIdTagPrint` row per tag,
 * in one insert. The print task records a tag a printer was sent; the MES
 * download routes record the tags of a file; the ERP Print Manager's reprint
 * records the tag it sends again. As the service role: no API caller writes
 * the record.
 */
export async function recordPartialIdTagPrints(
  serviceRole: SupabaseClient<Database>,
  args: {
    companyId: string;
    userId: string;
    partialIdTagIds: string[];
    output: Database["public"]["Enums"]["partialIdTagPrintOutput"];
    /** The printer's name, for a print on a printer. */
    printerName?: string | null;
    printJobId?: string | null;
  }
): Promise<{ error: Error | null }> {
  if (args.partialIdTagIds.length === 0) return { error: null };
  const { error } = await serviceRole.from("partialIdTagPrint").insert(
    args.partialIdTagIds.map((partialIdTagId) => ({
      companyId: args.companyId,
      partialIdTagId,
      output: args.output,
      printerName:
        args.output === "Printer" ? (args.printerName ?? null) : null,
      printJobId: args.printJobId ?? null,
      createdBy: args.userId
    }))
  );
  return { error };
}
