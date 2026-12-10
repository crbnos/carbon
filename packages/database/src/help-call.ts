// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Help call building blocks shared by the ERP operations and the MES routes.
// Every write is one statement whose WHERE holds the whole rule, so two taps
// or two responders at once settle in the database, not in a read before it.

import type { SupabaseClient } from "@supabase/supabase-js";
import { type Kysely, sql } from "kysely";
import type { KyselyDatabase } from "./client.ts";
import { helpCallStatus } from "./lifecycle/helpCall.ts";
import type { Database } from "./types.ts";

type HelpCallStatus = Database["public"]["Enums"]["helpCallStatus"];
/**
 * A refusal has `error` alone: its message is for the person. A failure also
 * has `cause`, the thrown error, which the caller logs and reports as its own.
 */
type Result<T> =
  | { data: T; error: null }
  | { data: null; error: string; cause?: unknown };

/** The moves a person makes on a help call after it is raised. */
export type HelpCallMove = Exclude<HelpCallStatus, "Open">;

/**
 * Whether a console terminal may make a move. A console is the operator's
 * screen: its caller cancels their own call, and responders answer from the
 * Help calls board, which a console never shows.
 */
export function consoleMayMove(to: HelpCallMove): boolean {
  return to === "Cancelled";
}

/** The refusal for a call that is not there, or not the caller's to cancel. */
export const HELP_CALL_NOT_FOUND = "Help call not found";

// The states each move starts from. Acknowledged leaves itself out, so a
// second responder is told who came first instead of overwriting the stamp.
const MOVE_AMONG: Record<HelpCallMove, readonly HelpCallStatus[]> = {
  Acknowledged: ["Open"],
  Resolved: ["Open", "Acknowledged"],
  Cancelled: ["Open", "Acknowledged"]
};

const FAILED = "The help call could not be saved. Try again.";

const failed = (cause: unknown) => ({ data: null, error: FAILED, cause });

// The caller names the location and the work center; a foreign key refuses
// one that is not in the company.
const isForeignKeyViolation = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === "23503";

/**
 * Raises a help call for a `Call` reason, or returns the caller's active one
 * for the same reason, location and work center. `created` says which. `notifyGroupIds`
 * are the reason's groups, for the caller's notification.
 */
export async function createHelpCall(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    reasonId: string;
    locationId: string;
    workCenterId?: string | null;
    jobOperationId?: string | null;
    note?: string | null;
  }
): Promise<Result<{ id: string; created: boolean; notifyGroupIds: string[] }>> {
  const { companyId, userId, reasonId } = args;
  const jobOperationId = args.jobOperationId || null;
  try {
    const [reason, operation] = await Promise.all([
      db
        .selectFrom("helpCallReason")
        .select(["action", "active", "notifyGroupIds"])
        .where("id", "=", reasonId)
        .where("companyId", "=", companyId)
        .executeTakeFirst(),
      jobOperationId
        ? db
            .selectFrom("jobOperation as o")
            .leftJoin("workCenter as w", (join) =>
              join
                .onRef("w.id", "=", "o.workCenterId")
                .onRef("w.companyId", "=", "o.companyId")
            )
            .select(["o.workCenterId", "w.locationId"])
            .where("o.id", "=", jobOperationId)
            .where("o.companyId", "=", companyId)
            .executeTakeFirst()
        : null
    ]);
    if (!reason) return { data: null, error: "Reason not found" };
    if (!reason.active) {
      return { data: null, error: "This reason is not active" };
    }
    if (reason.action !== "Call") {
      return { data: null, error: "This reason opens another form" };
    }
    if (jobOperationId && !operation) {
      return { data: null, error: "Operation not found" };
    }

    // The operation knows where the operator stands better than the screen.
    const workCenterId = operation?.workCenterId ?? (args.workCenterId || null);
    const locationId = operation?.locationId ?? args.locationId;
    const note = args.note?.trim() || null;
    const notifyGroupIds = reason.notifyGroupIds ?? [];

    // Two passes: the active call can close between the insert and the read.
    for (let pass = 0; pass < 2; pass++) {
      const inserted = await insertHelpCallQuery(db, {
        companyId,
        reasonId,
        locationId,
        workCenterId,
        jobOperationId,
        note,
        createdBy: userId
      }).executeTakeFirst();
      if (inserted)
        return {
          data: { id: inserted.id, created: true, notifyGroupIds },
          error: null
        };

      // The index matched an active call: hand that one back.
      const active = await db
        .selectFrom("helpCall")
        .select("id")
        .where("companyId", "=", companyId)
        .where("createdBy", "=", userId)
        .where("reasonId", "=", reasonId)
        .where("locationId", "=", locationId)
        .where(
          sql<boolean>`${sql.ref("workCenterId")} IS NOT DISTINCT FROM ${workCenterId}`
        )
        .where("status", "in", helpCallStatus.sets.active)
        .executeTakeFirst();
      if (active)
        return {
          data: { id: active.id, created: false, notifyGroupIds },
          error: null
        };
    }
    return {
      data: null,
      error: "The help call changed while it was raised. Try again."
    };
  } catch (error) {
    if (isForeignKeyViolation(error)) {
      return { data: null, error: "Location or work center not found" };
    }
    return failed(error);
  }
}

/** The INSERT `createHelpCall` runs, apart so its SQL can be tested. */
export function insertHelpCallQuery(
  db: Kysely<KyselyDatabase>,
  values: {
    companyId: string;
    reasonId: string;
    locationId: string;
    workCenterId: string | null;
    jobOperationId: string | null;
    note: string | null;
    createdBy: string;
  }
) {
  // `helpCall_active_unique`: one active call per caller, reason, location
  // and station.
  return db
    .insertInto("helpCall")
    .values(values)
    .onConflict((oc) =>
      oc
        .columns([
          "companyId",
          "createdBy",
          "reasonId",
          "locationId",
          "workCenterId"
        ])
        .where("status", "in", helpCallStatus.sets.active)
        .doNothing()
    )
    .returning("id");
}

/**
 * Acknowledges, resolves or cancels a help call with one guarded UPDATE.
 * A responder is a `production.helpCalls` editor (`canEdit`) or a member of
 * one of the reason's notify groups. Only the caller cancels.
 */
export async function moveHelpCall(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    helpCallId: string;
    to: HelpCallMove;
    canEdit: boolean;
    /** When it moves: `datetime.timestamp()` (`@carbon/utils`). */
    at: string;
  }
): Promise<Result<{ id: string }>> {
  try {
    const moved = await moveHelpCallQuery(db, args).executeTakeFirst();
    if (moved) return { data: moved, error: null };
    return { data: null, error: await explainHelpCallRefusal(db, args) };
  } catch (error) {
    return failed(error);
  }
}

/** The UPDATE `moveHelpCall` runs, apart so its SQL can be tested. */
export function moveHelpCallQuery(
  db: Kysely<KyselyDatabase>,
  args: Parameters<typeof moveHelpCall>[1]
) {
  const { companyId, userId, to, at } = args;
  const stamps =
    to === "Acknowledged"
      ? { acknowledgedBy: userId, acknowledgedAt: at }
      : to === "Resolved"
        ? {
            resolvedBy: userId,
            resolvedAt: at,
            // Resolved straight from Open: the resolver also answered it.
            acknowledgedBy: sql<string>`COALESCE(${sql.ref("acknowledgedBy")}, ${userId})`,
            acknowledgedAt: sql<string>`COALESCE(${sql.ref("acknowledgedAt")}, ${at})`
          }
        : {};

  let query = db
    .updateTable("helpCall")
    .set({ status: to, ...stamps, updatedBy: userId, updatedAt: at })
    .where("id", "=", args.helpCallId)
    .where("companyId", "=", companyId)
    .where("status", "in", helpCallStatus.from(to, MOVE_AMONG[to]));

  if (to === "Cancelled") {
    query = query.where("createdBy", "=", userId);
  } else if (!args.canEdit) {
    query = query.where((eb) =>
      eb.exists(
        eb
          .selectFrom("helpCallReason as r")
          .select(sql.lit(1).as("one"))
          .whereRef("r.id", "=", "helpCall.reasonId")
          .where("r.companyId", "=", companyId)
          .where(
            sql<boolean>`${sql.ref("r.notifyGroupIds")} && groups_for_user(${userId})`
          )
      )
    );
  }
  return query.returning("id");
}

/** Nothing moved: says who came first, where the call went, or that it is not there. */
async function explainHelpCallRefusal(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    helpCallId: string;
    to: HelpCallMove;
  }
): Promise<string> {
  const current = await db
    .selectFrom("helpCall as h")
    .leftJoin("user as u", "u.id", "h.acknowledgedBy")
    .select(["h.status", "h.createdBy", "u.fullName as acknowledgedByName"])
    .where("h.id", "=", args.helpCallId)
    .where("h.companyId", "=", args.companyId)
    .executeTakeFirst();
  if (!current) return HELP_CALL_NOT_FOUND;
  if (args.to === "Cancelled" && current.createdBy !== args.userId) {
    return HELP_CALL_NOT_FOUND;
  }
  if (args.to === "Acknowledged" && current.status === "Acknowledged") {
    return `${current.acknowledgedByName ?? "Someone"} already acknowledged it`;
  }
  if (!helpCallStatus.is("active", current.status)) {
    return helpCallStatus.refusal(current.status, args.to);
  }
  return "You are not a responder for this reason";
}

// What a board card shows of a call, active or closed.
const BOARD_COLUMNS =
  "id, status, note, createdAt, helpCallReason(name, icon, color), workCenter(name), jobOperation(job(jobId)), caller:user!helpCall_createdBy_fkey(fullName, avatarUrl), acknowledger:user!helpCall_acknowledgedBy_fkey(fullName)";

/** The most closed calls a history tab shows. */
const HISTORY_LIMIT = 50;

/** The board's rows: every active call at one location, oldest first. */
export async function getActiveHelpCalls(
  client: SupabaseClient<Database>,
  args: { companyId: string; locationId: string }
) {
  return client
    .from("helpCall")
    .select(`${BOARD_COLUMNS}, acknowledgedAt`)
    .eq("companyId", args.companyId)
    .eq("locationId", args.locationId)
    .in("status", [...helpCallStatus.sets.active])
    .order("createdAt", { ascending: true })
    .order("id", { ascending: true })
    .limit(200);
}

/** One closed status at one location, newest first (`helpCall_history_idx`). */
export async function getClosedHelpCalls(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    locationId: string;
    status: Exclude<HelpCallMove, "Acknowledged">;
  }
) {
  return client
    .from("helpCall")
    .select(
      `${BOARD_COLUMNS}, updatedAt, resolver:user!helpCall_resolvedBy_fkey(fullName)`
    )
    .eq("companyId", args.companyId)
    .eq("locationId", args.locationId)
    .eq("status", args.status)
    .order("updatedAt", { ascending: false })
    .order("id", { ascending: false })
    .limit(HISTORY_LIMIT);
}

/** How many calls wait at one location, for the MES navigation badge. */
export function countActiveHelpCalls(
  client: SupabaseClient<Database>,
  args: { companyId: string; locationId: string }
) {
  return client
    .from("helpCall")
    .select("id", { count: "exact", head: true })
    .eq("companyId", args.companyId)
    .eq("locationId", args.locationId)
    .in("status", [...helpCallStatus.sets.active]);
}

/** The caller's own active calls, for the badge on the help button. */
export async function getMyActiveHelpCalls(
  client: SupabaseClient<Database>,
  args: { companyId: string; userId: string }
) {
  return client
    .from("helpCall")
    .select(
      "id, status, acknowledgedBy, createdAt, helpCallReason(name), acknowledger:user!helpCall_acknowledgedBy_fkey(fullName)"
    )
    .eq("companyId", args.companyId)
    .eq("createdBy", args.userId)
    .in("status", [...helpCallStatus.sets.active])
    .order("createdAt", { ascending: true })
    .order("id", { ascending: true });
}

/** The active reasons the help sheet shows as tiles, in their set order. */
export async function getHelpCallReasonsForScreen(
  client: SupabaseClient<Database>,
  args: { companyId: string }
) {
  return client
    .from("helpCallReason")
    .select("id, name, action, icon, color")
    .eq("companyId", args.companyId)
    .eq("active", true)
    .order("sortOrder", { ascending: true })
    .order("name", { ascending: true });
}
