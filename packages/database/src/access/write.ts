// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Kysely } from "kysely";
import type { KyselyDatabase, KyselyTx } from "../client";
import type { Level } from "./levels";
import { clampLevel, fnv1a, isPageModule, type ModuleEnum } from "./registry";
import type { Grant } from "./resolve";

export type GrantSubject =
  | { employeeTypeId: string }
  | { userId: string }
  | { apiKeyId: string };

/** One stored grant: a level on a module (`page` null) or on one of its pages. */
export type StoredGrant = {
  module: ModuleEnum;
  page: string | null;
  level: Level;
};

/** One grant to store. A null level stores nothing: the subject inherits. */
export type GrantInput = Omit<StoredGrant, "level"> & { level: Level | null };

function subjectColumn(subject: GrantSubject) {
  if ("employeeTypeId" in subject)
    return ["employeeTypeId", subject.employeeTypeId] as const;
  if ("userId" in subject) return ["userId", subject.userId] as const;
  return ["apiKeyId", subject.apiKeyId] as const;
}

/** Which subject a `permission` row belongs to: the column it sets. */
export function subjectTypeOfRow(row: {
  employeeTypeId: string | null;
  userId: string | null;
}): Grant["subject"] {
  return row.userId ? "person" : row.employeeTypeId ? "role" : "key";
}

/**
 * Every grant in the company, with the subject it belongs to. One on a module
 * with no pages grants nothing, so it is left out.
 */
export async function readCompanyGrants(
  db: Kysely<KyselyDatabase> | KyselyTx,
  companyId: string,
  subject?: GrantSubject
) {
  let query = db
    .selectFrom("permission")
    .select([
      "employeeTypeId",
      "userId",
      "apiKeyId",
      "module",
      "page",
      "level",
      "convertedFrom"
    ])
    .where("companyId", "=", companyId);
  if (subject) {
    const [column, id] = subjectColumn(subject);
    query = query.where(column, "=", id);
  }
  const rows = await query.execute();
  return rows.flatMap((row) =>
    isPageModule(row.module) ? [{ ...row, module: row.module }] : []
  );
}

/** The subject's grants in the company (`readCompanyGrants` for one subject). */
export async function readGrants(
  db: Kysely<KyselyDatabase> | KyselyTx,
  companyId: string,
  subject: GrantSubject
): Promise<(StoredGrant & { convertedFrom: string[] | null })[]> {
  const rows = await readCompanyGrants(db, companyId, subject);
  return rows.map(({ module, page, level, convertedFrom }) => ({
    module,
    page,
    level,
    convertedFrom
  }));
}

/**
 * Replace every grant of one subject in one company, in the caller's
 * transaction (the delete and the insert must land together). Each level is
 * clamped to its page's `maxLevel`. The new rows carry no `convertedFrom`: a
 * save clears the conversion report for the subject.
 */
export async function replaceGrants(
  tx: KyselyTx,
  {
    companyId,
    subject,
    grants,
    userId
  }: {
    companyId: string;
    subject: GrantSubject;
    grants: readonly GrantInput[];
    userId: string;
  }
) {
  const [column, id] = subjectColumn(subject);
  const rows = grants
    .filter((grant) => grant.level !== null)
    .map((grant) => ({
      companyId,
      employeeTypeId: column === "employeeTypeId" ? id : null,
      userId: column === "userId" ? id : null,
      apiKeyId: column === "apiKeyId" ? id : null,
      module: grant.module,
      page: grant.page,
      level: grant.page
        ? clampLevel(grant.page, grant.level as Level)
        : (grant.level as Level),
      createdBy: userId
    }));

  await tx
    .deleteFrom("permission")
    .where("companyId", "=", companyId)
    .where(column, "=", id)
    .execute();
  if (rows.length) await tx.insertInto("permission").values(rows).execute();
}

/**
 * Remove one grant of one subject in one company, so the subject inherits that
 * module or page again. The subject's other grants, and their `convertedFrom`,
 * stay as they are.
 */
export async function removeGrant(
  db: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    subject,
    module,
    page
  }: {
    companyId: string;
    subject: GrantSubject;
    module: ModuleEnum;
    page: string | null;
  }
) {
  const [column, id] = subjectColumn(subject);
  let query = db
    .deleteFrom("permission")
    .where("companyId", "=", companyId)
    .where(column, "=", id)
    .where("module", "=", module);
  query =
    page === null
      ? query.where("page", "is", null)
      : query.where("page", "=", page);
  await query.execute();
}

/** The one test of "is this the Admin role" (at most one per company), as a query or subquery. */
export function companyAdminType(
  db: Kysely<KyselyDatabase> | KyselyTx,
  companyId: string
) {
  return db
    .selectFrom("employeeType")
    .select("employeeType.id")
    .where("employeeType.companyId", "=", companyId)
    .where("employeeType.systemType", "=", "Admin");
}

export async function companyAdminTypeId(
  db: Kysely<KyselyDatabase> | KyselyTx,
  companyId: string
): Promise<string | null> {
  return (await companyAdminType(db, companyId).executeTakeFirst())?.id ?? null;
}

/**
 * Locks the Admin role's employees in id order, so two writes that would each remove a different last
 * admin serialize, and returns the active ones. One statement; `FOR NO KEY UPDATE` lets a foreign-key
 * check on the rows pass. Only `employee` rows are locked: ending a membership or user another way bypasses it.
 */
export async function lockActiveAdmins(
  tx: KyselyTx,
  companyId: string
): Promise<string[]> {
  const rows = await tx
    .selectFrom("employee")
    .innerJoin("employeeType", (join) =>
      join
        .onRef("employeeType.id", "=", "employee.employeeTypeId")
        .onRef("employeeType.companyId", "=", "employee.companyId")
    )
    .innerJoin("user", "user.id", "employee.id")
    .leftJoin("userToCompany", (join) =>
      join
        .onRef("userToCompany.userId", "=", "employee.id")
        .onRef("userToCompany.companyId", "=", "employee.companyId")
    )
    .select((eb) => [
      "employee.id",
      eb
        .and([
          eb("employee.active", "=", true),
          eb("user.active", "=", true),
          eb("userToCompany.role", "=", "employee")
        ])
        .as("active")
    ])
    .where("employee.companyId", "=", companyId)
    .where("employeeType.systemType", "=", "Admin")
    .orderBy("employee.id")
    .forNoKeyUpdate("employee")
    .execute();
  return rows.flatMap((row) => (row.active === true ? [row.id] : []));
}

export const LAST_ADMIN_MESSAGE =
  "This is the last active Admin. Make someone else an Admin first.";

export const ADMIN_TYPE_CHANGED_MESSAGE =
  "Someone changed this person's employee type at the same time. Reload and try again.";

/** `activeAdmins` is `lockActiveAdmins`'s list, read under its lock. */
export function lastAdminRefusal(
  activeAdmins: readonly string[],
  userId: string
): string | null {
  return activeAdmins.length === 1 && activeAdmins[0] === userId
    ? LAST_ADMIN_MESSAGE
    : null;
}

/** Whether moving a person from type `from` to `to` (null: removing them) puts them on or takes them off Admin. */
export function changesAdmin(
  adminTypeId: string | null,
  from: string | null,
  to: string | null
): boolean {
  if (!adminTypeId || from === to) return false;
  return from === adminTypeId || to === adminTypeId;
}

/** The company's Admin type and, when `lockAdminsIfChanged` took the lock, its active Admins. */
export type AdminLock = { adminTypeId: string | null; active: string[] | null };

/**
 * Takes the Admin lock (`lockActiveAdmins`) only when moving `userId` to `to` (null: removing them)
 * changes Admin, read without a lock first so other person writes never wait on it. Call before the
 * person's row lock, then `refuseLastAdmin` with the type read under it.
 */
export async function lockAdminsIfChanged(
  tx: KyselyTx,
  companyId: string,
  userId: string,
  to: string | null
): Promise<AdminLock> {
  const { adminTypeId, from } = await tx
    .selectNoFrom((eb) => [
      companyAdminType(tx, companyId).as("adminTypeId"),
      eb
        .selectFrom("employee")
        .select("employee.employeeTypeId")
        .where("employee.id", "=", userId)
        .where("employee.companyId", "=", companyId)
        .as("from")
    ])
    .executeTakeFirstOrThrow();
  return {
    adminTypeId: adminTypeId ?? null,
    active: changesAdmin(adminTypeId ?? null, from ?? null, to)
      ? await lockActiveAdmins(tx, companyId)
      : null
  };
}

/**
 * Why moving `userId` from `from` (read under their row lock) to `to` (null: removing them) is refused:
 * they are the last active Admin, or their type changed since `lockAdminsIfChanged` decided not to lock.
 */
export async function refuseLastAdmin(
  tx: KyselyTx,
  companyId: string,
  admins: AdminLock,
  {
    userId,
    from,
    to
  }: { userId: string; from: string | null; to: string | null }
): Promise<{ code: "forbidden" | "conflict"; message: string } | null> {
  if (!changesAdmin(admins.adminTypeId, from, to)) return null;
  if (!admins.active) {
    return { code: "conflict", message: ADMIN_TYPE_CHANGED_MESSAGE };
  }
  if (from !== admins.adminTypeId) return null;
  // Moved onto Admin after the lock: the other Admin rows are already ours, so locking again cannot deadlock.
  const active = admins.active.includes(userId)
    ? admins.active
    : await lockActiveAdmins(tx, companyId);
  const refusal = lastAdminRefusal(active, userId);
  return refusal ? { code: "forbidden", message: refusal } : null;
}

/** What `accessVersion` counts beside the grants: a person's employee type, a role's name, nothing for a key. */
export function accessVersionExtra(
  subject: GrantSubject,
  row: { employeeTypeId?: string | null; name?: string | null }
): string | null {
  if ("userId" in subject) return row.employeeTypeId ?? null;
  if ("employeeTypeId" in subject) return row.name ?? null;
  return null;
}

/**
 * The version an editor sends back on save (`expectedVersion`): the grants, row order ignored, and
 * `extra` (`accessVersionExtra`), so a person's type move or a role's rename changes it too.
 */
export function accessVersion(
  rows: readonly { module: string; page: string | null; level: string }[],
  extra: string | null
): string {
  const sorted = rows
    .map(({ module, page, level }) => ({ module, page, level }))
    .sort((a, b) => {
      if (a.module !== b.module) return a.module < b.module ? -1 : 1;
      if (a.page === b.page) return 0;
      if (a.page === null) return -1;
      if (b.page === null) return 1;
      return a.page < b.page ? -1 : 1;
    });
  return fnv1a(JSON.stringify({ extra, rows: sorted }));
}
