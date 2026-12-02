// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import {
  claimsActor,
  updatePermissions,
  writeAccessGrants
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
  readRoleOverridePeople,
  selectUsersForBulkAction
} from "~/modules/users/users.service";
import { getDatabaseClient } from "~/services/database.server";
import { problemLines, readClaims } from "./table-jobs-helpers.server";

const logger = getLogger("erp", "table-jobs");

/** What one person's write did: a change, no change, or an error. */
type PersonWrite = { changed: boolean } | { code: string; message: string };

/**
 * One transaction per person, so a refusal or failure stays with its person.
 * An `internal` error counts as failed; any other error or no change, as skipped.
 */
async function runPerPerson(
  people: string[],
  companyId: string,
  write: (id: string) => Promise<PersonWrite>
): Promise<TableBulkActionResult> {
  let done = 0;
  let unchanged = 0;
  const refused: { id: string; message: string }[] = [];
  const failed: { id: string; message: string }[] = [];
  for (const id of people) {
    const result = await write(id);
    if ("changed" in result) {
      if (result.changed) done++;
      else unchanged++;
    } else if (result.code === "internal") {
      failed.push({ id, message: result.message });
    } else {
      refused.push({ id, message: result.message });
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
  const client = getCarbonServiceRole();
  const db = getDatabaseClient();
  // A grant with no level stores nothing (`GrantInput`), and a bulk edit sets levels only.
  const levelGrants = grants.flatMap((grant) =>
    grant.level === null ? [] : [{ ...grant, level: grant.level }]
  );
  // Once per step: each person's write checks the same claims.
  const actorClaims = await readClaims(context);
  const result = await runPerPerson(selected.allowed, companyId, async (id) => {
    const update = await updatePermissions(client, db, {
      id,
      companyId,
      grants: levelGrants,
      addOnly,
      actorId: userId,
      actorClaims,
      ip
    });
    return update.success
      ? { changed: update.changed }
      : {
          code: update.code,
          message: update.message ?? "Failed to update permissions"
        };
  });
  return { ...result, skipped: selected.skipped + result.skipped };
}

/** "Reset to role": clears the own settings of each person still on the role. */
export async function resetToRole(
  ids: string[],
  { employeeTypeId, ip }: z.infer<typeof resetToRoleValidator>,
  context: TableJobContext
): Promise<TableBulkActionResult> {
  const { companyId, userId } = context;
  const db = getDatabaseClient();
  // Only people still on the role with their own settings; the rest are skipped.
  const onRole = new Set(
    (await readRoleOverridePeople(db, companyId, employeeTypeId)).map(
      (person) => person.userId
    )
  );
  const selected = [...new Set(ids)];
  const people = selected.filter((id) => onRole.has(id));
  // The actor as their claims give them, so the write keeps their own access.
  const actor = claimsActor(userId, await readClaims(context));
  const client = getCarbonServiceRole();
  const result = await runPerPerson(people, companyId, async (id) => {
    const { error, changed } = await writeAccessGrants(client, db, {
      companyId,
      subject: { userId: id },
      change: { set: [] },
      actor,
      actorId: userId,
      ip,
      reason: "role-reset"
    });
    if (!error) return { changed };
    if (error.code === "internal") {
      logger.error("Failed to reset a person's access to their role", {
        companyId,
        userId: id,
        error: error.cause
      });
    }
    return error;
  });
  return {
    ...result,
    skipped: selected.length - people.length + result.skipped
  };
}
