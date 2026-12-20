// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Actor } from "@carbon/api/service-fn.server";
import {
  type AccessSubjectType,
  clampLevel,
  type Level,
  levelOf,
  levelReaches
} from "@carbon/database/access";
import {
  accessVersion,
  accessVersionExtra,
  type GrantInput,
  type GrantSubject,
  readGrants,
  type StoredGrant
} from "@carbon/database/access-write";
import type { KyselyTx } from "@carbon/database/client";
import {
  keyGrantsAboveActor,
  overrideSubject,
  pageName
} from "./permission-grants";
import type { AccessChange, AccessWriteError } from "./permissions.server";

/** A guard's refusal: thrown inside the write's transaction, so nothing it wrote stays. */
export class Refusal extends Error {
  constructor(
    code: AccessWriteError["code"],
    message: string,
    readonly refusal: AccessWriteError = { code, message }
  ) {
    super(message);
  }
}

/** Reads the company's Admin type id, once per write and only when a guard asks. */
export type ReadAdminTypeId = () => Promise<string | null>;

/** The subject's own row, as `lockSubjectRow` read it under its lock. */
export type SubjectRow = {
  employeeTypeId?: string | null;
  keyHash?: string;
  /** A role's `Admin` system type is read-only. */
  systemType?: string | null;
  name?: string;
};

/**
 * Every guard reads under this lock. `FOR NO KEY UPDATE` waits for every other writer and a
 * deactivation, but lets a foreign-key check on the row (an invite onto the role) pass.
 */
export async function lockSubjectRow(
  tx: KyselyTx,
  companyId: string,
  subject: GrantSubject
): Promise<SubjectRow | null> {
  if ("userId" in subject) {
    const employee = await tx
      .selectFrom("employee")
      .select("employeeTypeId")
      .where("id", "=", subject.userId)
      .where("companyId", "=", companyId)
      .forNoKeyUpdate()
      .executeTakeFirst();
    return employee ? { employeeTypeId: employee.employeeTypeId } : null;
  }
  if ("employeeTypeId" in subject) {
    const type = await tx
      .selectFrom("employeeType")
      .select(["systemType", "name"])
      .where("id", "=", subject.employeeTypeId)
      .where("companyId", "=", companyId)
      .forNoKeyUpdate()
      .executeTakeFirst();
    return type ? { systemType: type.systemType, name: type.name } : null;
  }
  const key = await tx
    .selectFrom("apiKey")
    .select("keyHash")
    .where("id", "=", subject.apiKeyId)
    .where("companyId", "=", companyId)
    .forNoKeyUpdate()
    .executeTakeFirst();
  return key ? { keyHash: key.keyHash } : null;
}

const ADMIN_ROLE_READ_ONLY =
  "The Admin role always has full access. Create a new role instead.";

/** The Admin role is read-only: its grants and, through `subjectRow`, its name. */
export function refuseAdminRole(row: SubjectRow) {
  if (row.systemType === "Admin") {
    throw new Refusal("forbidden", ADMIN_ROLE_READ_ONLY);
  }
}

/** A save over a subject that changed since the editor loaded it (`accessVersion`). */
export function refuseStaleVersion(
  before: readonly StoredGrant[],
  row: SubjectRow,
  {
    subject,
    expectedVersion
  }: { subject: GrantSubject; expectedVersion?: string }
) {
  if (expectedVersion === undefined) return;
  const extra = accessVersionExtra(subject, row);
  if (accessVersion(before, extra) !== expectedVersion) {
    throw new Refusal(
      "conflict",
      "Someone changed this since you opened it. Reload and try again."
    );
  }
}

export const MOVED_OFF_TYPE_MESSAGE =
  "Moved to another employee type since the change started";

/** A write meant for the people on one role, over a person who moved off it since it was decided. */
export function refuseOtherType(row: SubjectRow, expectedType?: string) {
  if (expectedType !== undefined && row.employeeTypeId !== expectedType) {
    throw new Refusal("conflict", MOVED_OFF_TYPE_MESSAGE);
  }
}

/** Whether a `set` only takes grants away: each row it stores is one the subject holds now, at the same level. */
function onlyRemoves(
  set: readonly GrantInput[],
  before: readonly StoredGrant[]
): boolean {
  return set.every((grant) => {
    if (grant.level === null) return true;
    const level = grant.page
      ? clampLevel(grant.page, grant.level)
      : grant.level;
    return before.some(
      (old) =>
        old.module === grant.module &&
        old.page === grant.page &&
        old.level === level
    );
  });
}

/** On a plan without the feature, a person's `set` may only take grants away. */
export function refuseUnentitledSet(
  unentitled: AccessWriteError | null,
  change: AccessChange,
  before: readonly StoredGrant[]
) {
  if (unentitled && "set" in change && !onlyRemoves(change.set, before)) {
    throw new Refusal(unentitled.code, unentitled.message);
  }
}

/** A key write that would give the key more than its writer holds (`keyGrantsAboveActor`). */
export function refuseKeyAboveActor({
  type,
  change,
  actor,
  companyId,
  before
}: {
  type: AccessSubjectType;
  change: AccessChange;
  actor?: Actor;
  companyId: string;
  before: readonly StoredGrant[];
}) {
  if (type !== "key" || !("set" in change) || !actor) return;
  if (actor.type === "system") return;
  const above = keyGrantsAboveActor({
    actor: actor.permissions,
    companyId,
    before,
    after: change.set
  });
  if (!above.length) return;
  const shown = above.slice(0, 5).map(pageName).join(", ");
  const more = above.length > 5 ? ` and ${above.length - 5} more` : "";
  throw new Refusal(
    "forbidden",
    `An API key cannot have more access than you: ${shown}${more}`
  );
}

/** The pages that let a person manage users: losing Edit on one locks them out. */
const USER_MANAGEMENT_PAGES = [
  "users.accounts",
  "users.employeeTypes"
] as const;

/** Null when the user is not an employee of the company. */
async function userManagementLevels(
  tx: KyselyTx,
  companyId: string,
  userId: string,
  readAdminTypeId: ReadAdminTypeId
): Promise<{ employeeTypeId: string | null; levels: Level[] } | null> {
  const employee = await tx
    .selectFrom("employee")
    .select("employeeTypeId")
    .where("id", "=", userId)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (!employee) return null;
  const typeId = employee.employeeTypeId;
  const own = await readGrants(tx, companyId, { userId });
  const inherited = typeId
    ? await readGrants(tx, companyId, { employeeTypeId: typeId })
    : [];
  const admin = !!typeId && typeId === (await readAdminTypeId());
  const subject = overrideSubject({ own, inherited, admin });
  return {
    employeeTypeId: typeId,
    levels: USER_MANAGEMENT_PAGES.map((page) => levelOf(subject, page).level)
  };
}

/** What a user actor holds on the user-management pages before a write that touches them. */
type SelfAccess = { userId: string; levels: Level[] };

/** Null, reading nothing, unless the write is to the actor's own person or role. */
export async function selfAccessBefore(
  tx: KyselyTx,
  {
    companyId,
    actor,
    subject,
    readAdminTypeId
  }: {
    companyId: string;
    actor?: Actor;
    subject: GrantSubject;
    readAdminTypeId: ReadAdminTypeId;
  }
): Promise<SelfAccess | null> {
  if (actor?.type !== "user") return null;
  const ownPerson = "userId" in subject && subject.userId === actor.userId;
  const roleId = "employeeTypeId" in subject ? subject.employeeTypeId : null;
  if (!ownPerson && roleId === null) return null;
  const self = await userManagementLevels(
    tx,
    companyId,
    actor.userId,
    readAdminTypeId
  );
  if (!self) return null;
  if (!ownPerson && self.employeeTypeId !== roleId) return null;
  return { userId: actor.userId, levels: self.levels };
}

/** A user's write to their own person or role keeps their Edit on the user-management pages. */
export async function refuseSelfLockout(
  tx: KyselyTx,
  companyId: string,
  self: SelfAccess | null,
  readAdminTypeId: ReadAdminTypeId
) {
  if (!self) return;
  const now = await userManagementLevels(
    tx,
    companyId,
    self.userId,
    readAdminTypeId
  );
  const lost = self.levels.some(
    (level, i) =>
      levelReaches(level, "Edit") &&
      !levelReaches(now?.levels[i] ?? "None", "Edit")
  );
  if (lost) {
    throw new Refusal(
      "forbidden",
      "This change removes your own access to manage users."
    );
  }
}
