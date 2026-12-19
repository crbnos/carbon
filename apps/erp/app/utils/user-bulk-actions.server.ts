// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import {
  bulkEditPeople,
  type PersonAccessWrite
} from "@carbon/ee/permissions.server";
import type {
  TableBulkActionResult,
  TableJobContext
} from "@carbon/jobs/inngest";
import { getLogger } from "@carbon/logger";
import { z } from "zod";
import {
  permissionsValidator,
  type resetToRoleValidator
} from "~/modules/users/users.models";
import {
  resetPeopleToRole,
  selectUsersForBulkAction
} from "~/modules/users/users.service";
import { getDatabaseClient } from "~/services/database.server";
import { problemLines, readClaims } from "./table-jobs-helpers.server";

const logger = getLogger("erp", "table-jobs");

/**
 * A step's result from each person's write: an `internal` error counts as
 * failed (and is logged here); any other error or no change, as skipped.
 */
async function stepResult(
  writes: PersonAccessWrite[],
  companyId: string
): Promise<TableBulkActionResult> {
  let done = 0;
  let unchanged = 0;
  const refused: { id: string; message: string }[] = [];
  const failed: { id: string; message: string }[] = [];
  for (const { userId, error, changed } of writes) {
    if (!error) {
      if (changed) done++;
      else unchanged++;
    } else if (error.code === "internal") {
      logger.error("Failed to write a person's access in a bulk action", {
        companyId,
        userId,
        error: error.cause
      });
      failed.push({ id: userId, message: error.message });
    } else {
      refused.push({ id: userId, message: error.message });
    }
  }
  const problems = [...failed, ...refused];
  const names = await userNames(
    problems.map((p) => p.id),
    companyId
  );
  return {
    done,
    skipped: unchanged + refused.length,
    failed: failed.length,
    ...problemLines(
      problems.map((p) => ({
        readableId: names.get(p.id) ?? p.id,
        message: p.message
      }))
    )
  };
}

/** The full names of `userIds`, for a bulk action's problem lines. Empty
 *  when the read fails: the lines then name the ids. */
async function userNames(
  userIds: string[],
  companyId: string
): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  try {
    const rows = await getDatabaseClient()
      .selectFrom("user")
      .select(["id", "fullName"])
      .where("id", "in", userIds)
      .execute();
    return new Map(rows.map((row) => [row.id, row.fullName ?? row.id]));
  } catch (error) {
    logger.error("Failed to read the names of a bulk action's users", {
      companyId,
      error
    });
    return new Map();
  }
}

export const editPermissionsParams = z.object({
  grants: permissionsValidator.shape.grants,
  addOnly: z.boolean(),
  ip: z.string().optional()
});

/** "Edit permissions": applies the same level grants to each selected person. */
export async function editPermissions(
  ids: string[],
  { grants, addOnly, ip }: z.infer<typeof editPermissionsParams>,
  context: TableJobContext
): Promise<TableBulkActionResult> {
  const { companyId, userId } = context;
  const selected = await selectUsersForBulkAction({
    action: "permissions",
    userIds: ids,
    companyId,
    actorId: userId
  });
  const writes = await bulkEditPeople(
    getCarbonServiceRole(),
    getDatabaseClient(),
    {
      companyId,
      userIds: selected.allowed,
      grants,
      addOnly,
      actorId: userId,
      actorClaims: await readClaims(context),
      ip
    }
  );
  const result = await stepResult(writes, companyId);
  return { ...result, skipped: selected.skipped + result.skipped };
}

/** "Reset to role": clears the own settings of each person still on the role. */
export async function resetToRole(
  ids: string[],
  { employeeTypeId, ip }: z.infer<typeof resetToRoleValidator>,
  context: TableJobContext
): Promise<TableBulkActionResult> {
  const { companyId, userId } = context;
  const writes = await resetPeopleToRole(
    getCarbonServiceRole(),
    getDatabaseClient(),
    {
      companyId,
      employeeTypeId,
      userIds: [...new Set(ids)],
      actorId: userId,
      actorClaims: await readClaims(context),
      ip
    }
  );
  return stepResult(writes, companyId);
}
