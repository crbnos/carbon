// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Kysely, sql } from "kysely";
import type { KyselyDatabase } from "./client.ts";
import type { RealtimeTable } from "./realtime-tables.ts";

/**
 * Tells the company's clients that rows of `table` changed, in the message
 * `broadcast_table_changes` sends (topic `company:<companyId>:<table>`), from
 * a service instead of a trigger: for a change the table's own rows do not
 * show, such as a result that does not yet decide its step. Sent inside the
 * caller's transaction, it reaches clients only if the transaction commits.
 * A database without Supabase Realtime has nothing to send to.
 */
export async function sendTableChange(
  trx: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    table: RealtimeTable;
    op: "INSERT" | "UPDATE" | "DELETE";
    ids: string[] | null;
    /** The records the change belongs to, as `<name>Id` to values. */
    parents: Record<string, string[]>;
  }
): Promise<void> {
  const payload = JSON.stringify({
    table: args.table,
    op: args.op,
    ids: args.ids,
    parents: args.parents
  });
  // Resolved at parse time, so the function's absence is checked first.
  const { rows } = await sql<{ present: boolean }>`
    SELECT to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL AS present
  `.execute(trx);
  if (!rows[0]?.present) return;
  await sql`
    SELECT realtime.send(${payload}::jsonb, ${args.op}, ${`company:${args.companyId}:${args.table}`}, true)
  `.execute(trx);
}
