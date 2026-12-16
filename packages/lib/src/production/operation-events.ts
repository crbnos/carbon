// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { chunkArray } from "@carbon/utils/arrays";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";

export type OperationEvent = {
  id: string;
  jobOperationId: string;
  duration: number | null;
  startTime: string | null;
  endTime: string | null;
  employeeId: string | null;
};

// A schedule board holds ~1,000 operations; their ids in one PostgREST `in`
// filter overflow the gateway's URL limit and the read fails with a 400.
const CHUNK_SIZE = 150;

/** The production events of the given operations, grouped by operation. */
export async function getEventsByOperation(
  client: SupabaseClient<Database>,
  companyId: string,
  operationIds: string[]
): Promise<{
  data: Record<string, OperationEvent[]>;
  error: PostgrestError | null;
}> {
  const data: Record<string, OperationEvent[]> = {};
  if (operationIds.length === 0) return { data, error: null };

  const reads = await Promise.all(
    chunkArray(operationIds, CHUNK_SIZE).map((chunk) =>
      client
        .from("productionEvent")
        .select("id, jobOperationId, duration, startTime, endTime, employeeId")
        .eq("companyId", companyId)
        .in("jobOperationId", chunk)
    )
  );

  for (const read of reads) {
    if (read.error) return { data: {}, error: read.error };
    for (const event of read.data) {
      (data[event.jobOperationId] ??= []).push(event);
    }
  }
  return { data, error: null };
}
