// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Records who printed each tag and how: one `partialIdTagPrint` row per tag,
 * in one insert. A print on a printer is recorded by delivery
 * (`print-job-deliver.ts`) once the printer takes the job, a print task's and
 * a Print Manager reprint's alike; a download is recorded by the MES download
 * routes once its file is made. As the service role: no API caller writes the
 * record.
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
  // A print job's record is written once: a deliver event that arrives twice
  // skips the row its first run wrote. A download (no print job) always adds one.
  const { error } = await serviceRole.from("partialIdTagPrint").upsert(
    args.partialIdTagIds.map((partialIdTagId) => ({
      companyId: args.companyId,
      partialIdTagId,
      output: args.output,
      printerName:
        args.output === "Printer" ? (args.printerName ?? null) : null,
      printJobId: args.printJobId ?? null,
      createdBy: args.userId
    })),
    {
      onConflict: "companyId,partialIdTagId,printJobId",
      ignoreDuplicates: true
    }
  );
  return { error };
}
