// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Actor } from "@carbon/api/service-fn.server";
import { getClaims } from "@carbon/auth";
import {
  logApiKeyAccessChange,
  logPermissionChange,
  logRoleAccessChange
} from "@carbon/auth/auth-events.server";
import { bustApiKeyCache } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { clearClaims, lastAdminRefusal } from "@carbon/auth/users.server";
import type { Database } from "@carbon/database";
import {
  type AccessSubjectType,
  type Claims,
  claimKeys,
  claimsFor,
  holdsGate,
  type Level,
  Permissions
} from "@carbon/database/access";
import {
  type AdminLock,
  companyAdminType,
  companyAdminTypeId,
  type GrantInput,
  type GrantSubject,
  lockAdminsIfChanged,
  readGrants,
  removeGrant,
  replaceGrants,
  type StoredGrant
} from "@carbon/database/access-write";
import type { Kysely, KyselyDatabase, KyselyTx } from "@carbon/database/client";
import { classify } from "@carbon/database/database-error";
import {
  EntitlementError,
  ForbiddenError,
  InternalError,
  isServiceError,
  NotFoundError,
  type ServiceError,
  ValidationError
} from "@carbon/errors";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  adminRoleRefusal,
  aboveActorError,
  aboveActorRefusal,
  lockSubjectRow,
  otherTypeRefusal,
  type ReadAdminTypeId,
  type SubjectRow,
  selfAccessBefore,
  selfLockoutRefusal,
  staleVersionRefusal,
  unentitledSetRefusal
} from "./access-write-guards.server";
import {
  bulkEditGrants,
  type GrantRow,
  grantsAboveActor,
  refusedModules,
  SUBJECT_RULES,
  subjectTypeOf
} from "./permission-grants";
import { companyFeatureState } from "./plan.server";

const logger = getLogger("ee", "permissions");

/**
 * Gated to the Business plan via each subject's feature (`SUBJECT_RULES`);
 * Community ships an "everyone is an admin" experience so none of this is
 * reachable there.
 *
 * The invite flow's permission merge stays in the ERP `users.service.ts`: only
 * portal invites carry permissions through it, and it is not authoring.
 */

/**
 * Delete one of the company's unprotected employee types. The plan lock is
 * returned as a refusal (`subjectEntitlement`), like every other subject write.
 * A type someone still holds is refused with their names, deactivated people
 * included, and so is the SCIM connection's default type; a protected type, or
 * one that is not the company's, is `notFound`.
 */
export async function deleteEmployeeType(
  client: SupabaseClient<Database>,
  { companyId, id }: { companyId: string; id: string }
): Promise<{ error: ServiceError | null }> {
  const unentitled = await subjectEntitlement(companyId, "role");
  if (unentitled) return { error: unentitled };
  const deleted = await client
    .from("employeeType")
    .delete()
    .eq("id", id)
    .eq("companyId", companyId)
    .eq("protected", false)
    .select("id");
  if (deleted.error) {
    // The members are read only once the foreign key refuses, so a person
    // added between a read and the delete cannot slip past the message.
    const failure = classify(deleted.error);
    if (failure?.kind === "stillUsed") {
      // Postgres names the referencing table, so this holds even when the
      // caller cannot read the SCIM connection.
      if (failure.reason?.values.table === "scimConnection") {
        return {
          error: new ValidationError({
            message:
              "SCIM provisioning gives new people this employee type. Choose another default type in SCIM settings first."
          })
        };
      }
      return { error: await employeeTypeInUse(client, companyId, id) };
    }
    return {
      error: new InternalError({
        message: "Failed to delete employee type",
        cause: deleted.error
      })
    };
  }
  if (deleted.data.length === 0) {
    return {
      error: new NotFoundError({ message: SUBJECT_RULES.role.notFound })
    };
  }
  return { error: null };
}

const MEMBERS_NAMED = 5;

async function employeeTypeInUse(
  client: SupabaseClient<Database>,
  companyId: string,
  id: string
): Promise<ValidationError> {
  const members = await client
    .from("employees")
    .select("name, status")
    .eq("companyId", companyId)
    .eq("employeeTypeId", id)
    .order("name");
  const people = (members.data ?? []).map((member) =>
    member.status === "Active"
      ? (member.name ?? "Unnamed")
      : `${member.name ?? "Unnamed"} (${member.status ?? "Inactive"})`
  );
  if (people.length === 0) {
    return new ValidationError({
      message:
        "People still have this employee type. Move them to another type first.",
      cause: members.error ?? undefined
    });
  }
  const more = people.length - MEMBERS_NAMED;
  const named = people.slice(0, MEMBERS_NAMED).join(", ");
  return new ValidationError({
    message: `Move these people to another employee type first: ${named}${more > 0 ? ` and ${more} more` : ""}.`
  });
}

/**
 * What a grant write does to the subject's own grants: replace them, remove
 * one, `keep` them as they are while a person moves type (`employeeType`), or
 * replace a person's with `merge` of their own and their role's grants, read
 * inside the write's transaction.
 */
export type AccessChange =
  | { set: readonly GrantInput[] }
  | { remove: GrantRow }
  | { keep: true }
  | {
      merge: (
        own: readonly StoredGrant[],
        role: readonly StoredGrant[],
        admin: boolean
      ) => GrantInput[];
    };

/**
 * The entitlement lock for a subject type, as a returned refusal: every refusal
 * of a grant write is returned, none thrown. A failed plan read is `internal`,
 * never "not entitled".
 */
export async function subjectEntitlement(
  companyId: string,
  type: AccessSubjectType
): Promise<EntitlementError | InternalError | null> {
  const state = await companyFeatureState(companyId, {
    feature: SUBJECT_RULES[type].feature
  });
  if (state === true) return null;
  if (state === null) {
    return new InternalError({
      message: "Failed to read the company's plan"
    });
  }
  return new EntitlementError({ message: SUBJECT_RULES[type].refusal });
}

/** The modules a subject may not hold (`refusedModules`) as a grant write's refusal; null when it may hold every one. */
function refusedModulesRefusal(
  type: AccessSubjectType,
  grants: readonly GrantInput[]
): ValidationError | null {
  const refused = refusedModules(type, grants);
  if (!refused.length) return null;
  return new ValidationError({
    message: `${refused.join(", ")} cannot be granted to ${SUBJECT_RULES[type].noun}`
  });
}

const ADMIN_ONLY_MESSAGE = "Only an Admin can make, remove or move an Admin";

async function auditedClaims(userId: string, companyId: string) {
  const claims = await getClaims(getCarbonServiceRole(), userId, companyId);
  if (claims.error || claims.data === null) return null;
  return claimKeys(claimsFor(claims.data, companyId).permissions);
}

function grantChanges(
  before: readonly { module: string; page: string | null; level: string }[],
  after: readonly { module: string; page: string | null; level: string }[]
) {
  const key = (g: { module: string; page: string | null }) =>
    `${g.module}\u0000${g.page ?? ""}`;
  const from = new Map(before.map((g) => [key(g), g.level]));
  const to = new Map(after.map((g) => [key(g), g.level]));
  const changes: {
    module: string;
    page: string | null;
    from: string;
    to: string;
  }[] = [];
  for (const k of new Set([...from.keys(), ...to.keys()])) {
    const a = from.get(k) ?? "inherit";
    const b = to.get(k) ?? "inherit";
    if (a === b) continue;
    const [module, page] = k.split("\u0000") as [string, string];
    changes.push({ module, page: page || null, from: a, to: b });
  }
  return changes;
}

/** Whether the user is on the company's own Admin employee type. */
export async function isCompanyAdmin(
  db: Kysely<KyselyDatabase> | KyselyTx,
  companyId: string,
  userId: string
): Promise<boolean> {
  return (await adminsAmong(db, companyId, [userId])).has(userId);
}

/** The users among `userIds` who are on the company's Admin type. */
export async function adminsAmong(
  db: Kysely<KyselyDatabase> | KyselyTx,
  companyId: string,
  userIds: readonly string[]
): Promise<Set<string>> {
  if (!userIds.length) return new Set();
  const rows = await db
    .selectFrom("employee")
    .select("employee.id")
    .where("employee.companyId", "=", companyId)
    .where("employee.id", "in", userIds)
    .where("employee.employeeTypeId", "in", companyAdminType(db, companyId))
    .execute();
  return new Set(rows.map((row) => row.id));
}

/** A change only an Admin of the company may make: null when `actor` is one. */
async function adminOnlyRefusal(
  db: Kysely<KyselyDatabase> | KyselyTx,
  companyId: string,
  actor?: Actor
): Promise<ForbiddenError | null> {
  return actor?.type === "user" &&
    (await isCompanyAdmin(db, companyId, actor.userId))
    ? null
    : new ForbiddenError({ message: ADMIN_ONLY_MESSAGE });
}

/**
 * Refuses acting on an Admin of the company (deactivate, revoke, re-invite)
 * unless `actor` is an Admin there or the system, as making one is.
 */
export async function adminRemovalRefusal(
  db: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    actor,
    userIds
  }: { companyId: string; actor?: Actor; userIds: readonly string[] }
): Promise<ForbiddenError | null> {
  if (actor?.type === "system") return null;
  if (!(await adminsAmong(db, companyId, userIds)).size) return null;
  return adminOnlyRefusal(db, companyId, actor);
}

/**
 * Putting a person on a role (`to`) that holds more than its writer, past the
 * role they had (`from`; null for someone new): a move, an invite or a new
 * console operator gives them the role's access, so it is capped as a grant
 * write is (`grantsAboveActor`).
 */
export async function roleAboveActorRefusal(
  db: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    actor,
    from,
    to
  }: { companyId: string; actor?: Actor; from: string | null; to: string }
): Promise<ForbiddenError | null> {
  if (!actor || actor.type === "system") return null;
  const before = from
    ? await readGrants(db, companyId, { employeeTypeId: from })
    : [];
  const after = await readGrants(db, companyId, { employeeTypeId: to });
  return aboveActorError(
    "This employee type has more access than you",
    grantsAboveActor({
      type: "role",
      actor: actor.permissions,
      companyId,
      before,
      after
    })
  );
}

/**
 * Refuses putting a person on, taking them off, or removing them while on the
 * company's Admin type unless `actor` is an Admin there or the system. An API
 * key never may.
 */
export async function adminTypeChangeRefusal(
  db: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    actor,
    typeIds,
    adminTypeId: knownAdminTypeId
  }: {
    companyId: string;
    actor?: Actor;
    typeIds: readonly (string | null | undefined)[];
    /** The company's Admin type id when the caller already read it; read here when omitted. */
    adminTypeId?: string | null;
  }
): Promise<ForbiddenError | null> {
  if (actor?.type === "system") return null;
  if (!typeIds.some((id) => !!id)) return null;
  const adminTypeId =
    knownAdminTypeId === undefined
      ? await companyAdminTypeId(db, companyId)
      : knownAdminTypeId;
  if (!adminTypeId || !typeIds.includes(adminTypeId)) return null;
  return adminOnlyRefusal(db, companyId, actor);
}

/** What `writeAccessGrants` takes. */
export type AccessWrite = {
  companyId: string;
  subject: GrantSubject;
  change: AccessChange;
  /** A person only: the employee type to move them to. */
  employeeType?: string;
  /** A person only: refused (`conflict`) unless they are on this employee type under the lock. */
  expectedType?: string;
  subjectRow?: (tx: KyselyTx) => Promise<unknown>;
  /** The `accessVersion` the editor showed; a write over a changed subject is refused. */
  expectedVersion?: string;
  /** Who writes, as the request authorised them. Setting a key's grants needs it. */
  actor?: Actor;
  actorId: string;
  ip?: string;
  /** A person only: why, on their `permission_changed` event. */
  reason?: string;
};

type AccessWriteResult =
  | { error: ServiceError; changed?: never }
  | { error: null; changed: boolean };

/** What the writes of one batch read once (`writePeopleAccess`): the plan and the Admin type, which no save of a role changes. */
type SharedReads = {
  entitlement?: Promise<EntitlementError | InternalError | null>;
  adminTypeId?: string | null;
};

/**
 * Write the grants of a role, a person or an API key in the company: the one
 * grant write. It checks the entitlement (`SUBJECT_RULES[…].feature`; an
 * `entitlement` error), that the subject is the company's, the modules the
 * subject may hold (`refusedModules`), and that no subject gets more than
 * `actor` holds (`grantsAboveActor`; a `forbidden` error); clamps each
 * level to its page; writes in one transaction; clears the caches the change
 * reaches (the person's claims, every member of the role, the key's record);
 * and writes the audit event: `permission_changed` with the claim keys before
 * and after for a person, `role_access_changed` with the grant changes for a
 * role, and `permission_changed` with the grant changes for a key. The cache
 * clear and the audit run after the commit and are best-effort: a failure is
 * logged and the committed write stands.
 *
 * Lock order: `lockAdminsIfChanged` (a person write that moves them onto or off Admin), then the subject row, then the guards,
 * then for a merge the person's role row `FOR SHARE` (`roleGrants`). A role's save locks its own row only, so it never waits on a person.
 *
 * A person can be moved to another employee type of the company in the same
 * transaction (`employeeType`); onto or off the Admin type only by an Admin
 * (`adminTypeChangeRefusal`). `{ keep: true }` moves them and leaves their
 * grants alone, and needs no plan feature, as choosing a type on invite or
 * convert never did; any other change that moves them needs it. `subjectRow`
 * writes the subject's own row in that transaction too, before the grants: an
 * API key is created or renamed with its grants, or not at all. A new
 * subject's row is written before the lock; an existing one's after the
 * guards, so the Admin role is never renamed.
 */
export function writeAccessGrants(
  db: Kysely<KyselyDatabase>,
  write: AccessWrite
): Promise<AccessWriteResult> {
  return writeAccess(db, write, {});
}

/** One person's outcome in `writePeopleAccess`. */
export type PersonAccessResult = { userId: string } & AccessWriteResult;

/** What `writePeopleAccess` takes: one change for every person in `userIds`, as one actor. */
export type PeopleAccessWrite = Omit<
  AccessWrite,
  "subject" | "subjectRow" | "expectedVersion" | "actor"
> & {
  userIds: readonly string[];
  /** The actor's claims in the company, read fresh for this batch. */
  actorClaims: Pick<Claims, "role" | "permissions">;
};

/**
 * `writeAccessGrants` for each person in `userIds` as the actor of
 * `actorClaims`, one transaction each, so a refusal or failure stays with its
 * person. The actor is authorized once on those claims (Users → Accounts at
 * Edit): a job that reads them fresh per step writes no one after the actor
 * lost it. The plan and the Admin type are read once for the whole list; a
 * role's grants in each person's transaction, so a role saved mid-run reaches
 * the people after it.
 */
export async function writePeopleAccess(
  db: Kysely<KyselyDatabase>,
  { userIds, actorClaims, ...write }: PeopleAccessWrite
): Promise<PersonAccessResult[]> {
  if (
    !holdsGate(
      actorClaims.permissions,
      Permissions.Users.Accounts.Edit,
      write.companyId
    )
  ) {
    const error = new ForbiddenError({
      message: "You do not have permission to update permissions"
    });
    return userIds.map((userId) => ({ userId, error }));
  }
  // The actor as their claims give them, so their own row keeps their access.
  const actor: Actor = {
    type: "user",
    userId: write.actorId,
    role: actorClaims.role,
    permissions: actorClaims.permissions
  };
  const shared: SharedReads = {};
  const results: PersonAccessResult[] = [];
  for (const userId of userIds) {
    const result = await writeAccess(
      db,
      { ...write, actor, subject: { userId } },
      shared
    );
    results.push({ userId, ...result });
  }
  return results;
}

/**
 * "Edit permissions" for each person in `userIds`: the same levels over their
 * own and their role's (`bulkEditGrants`), merged under each person's lock.
 */
export function bulkEditPeople(
  db: Kysely<KyselyDatabase>,
  {
    grants,
    addOnly,
    ...write
  }: Omit<PeopleAccessWrite, "change" | "reason" | "expectedType"> & {
    /** A module by any name `toModule` reads, as `bulkEditGrants` takes it. */
    grants: readonly {
      module: string;
      page: string | null;
      level: Level | null;
    }[];
    addOnly: boolean;
  }
): Promise<PersonAccessResult[]> {
  // A grant with no level stores nothing (`GrantInput`), and a bulk edit sets levels only.
  const levels = grants.flatMap((grant) =>
    grant.level === null ? [] : [{ ...grant, level: grant.level }]
  );
  return writePeopleAccess(db, {
    ...write,
    change: {
      merge: (own, role, admin) =>
        bulkEditGrants({ grants: levels, own, role, admin, addOnly })
    },
    reason: addOnly ? "bulk-add" : "bulk-edit"
  });
}

async function writeAccess(
  db: Kysely<KyselyDatabase>,
  write: AccessWrite,
  shared: SharedReads
): Promise<AccessWriteResult> {
  const checked = await checkChange(write, shared);
  if (checked.error) return { error: checked.error };

  const { companyId, subject } = write;
  const userId = "userId" in subject ? subject.userId : null;
  const claimsBefore = userId ? await auditedClaims(userId, companyId) : null;

  let written: Written;
  try {
    written = await db.transaction().execute((tx) =>
      writeInTransaction(tx, {
        ...write,
        unentitledSet: checked.unentitledSet,
        shared
      })
    );
  } catch (err) {
    // A guard's refusal, thrown so the transaction rolls back.
    if (isServiceError(err)) return { error: err };
    return {
      error: new InternalError({
        message: "Failed to update permissions",
        cause: err
      })
    };
  }
  const changes = grantChanges(written.before, written.after);
  await afterCommit(write, written, changes, claimsBefore);

  // A type move changes what the person holds even when their own grants do not.
  return { error: null, changed: !!written.moveTo || changes.length > 0 };
}

/**
 * What a write is refused before its transaction: a change its subject cannot
 * take, the plan's lock, modules the subject may not hold, or a key's grants
 * from an unknown caller. `unentitledSet` is the plan's refusal a person's
 * `set` still passes if it only removes, checked under the lock.
 */
async function checkChange(
  { companyId, subject, change, employeeType, actor }: AccessWrite,
  shared: SharedReads
): Promise<
  | { error: ServiceError }
  | { error: null; unentitledSet: EntitlementError | null }
> {
  const type = subjectTypeOf(subject);
  let unentitledSet: EntitlementError | null = null;
  if ("keep" in change) {
    if (!("userId" in subject) || !employeeType) {
      return {
        error: new ValidationError({
          message:
            "Only a person's employee type can change without a grant change"
        })
      };
    }
  } else {
    // A merge reads a role, so only a person has one; a key's cap reads `set`.
    if ("merge" in change && !("userId" in subject)) {
      return {
        error: new ValidationError({
          message: "Only a person's grants can be merged with their role"
        })
      };
    }
    shared.entitlement ??= subjectEntitlement(companyId, type);
    const unentitled = await shared.entitlement;
    if (unentitled) {
      if (
        !(unentitled instanceof EntitlementError) ||
        !("userId" in subject) ||
        "merge" in change
      ) {
        return { error: unentitled };
      }
      if ("set" in change) unentitledSet = unentitled;
    }
  }

  if ("set" in change) {
    const refused = refusedModulesRefusal(type, change.set);
    if (refused) return { error: refused };
    // Fail closed: a key's grants are capped at the writer's, so need them.
    if (type === "key" && !actor) {
      return {
        error: new ForbiddenError({
          message: "An API key's access can only be set by a known caller"
        })
      };
    }
  }
  return { error: null, unentitledSet };
}

/** After the commit: a failure here is logged and must not turn a committed write into an error. */
async function afterCommit(
  { companyId, subject, actorId, ip, reason }: AccessWrite,
  written: Written,
  changes: ReturnType<typeof grantChanges>,
  claimsBefore: Awaited<ReturnType<typeof auditedClaims>>
) {
  try {
    await clearAfterWrite(subject, written);
  } catch (error) {
    logger.error("Failed to clear the caches after a grant write", {
      companyId,
      subject,
      error
    });
  }
  try {
    await auditWrite({
      companyId,
      subject,
      actorId,
      ip,
      changes,
      affected: written.members.length,
      claimsBefore,
      reason: reason ?? (written.moveTo ? "Employee type changed" : undefined)
    });
  } catch (error) {
    logger.error("Failed to audit a grant write", {
      companyId,
      subject,
      error
    });
  }
}

/** The caches a grant write reaches: the person's claims, every member of the role, the key's record. */
async function clearAfterWrite(
  subject: GrantSubject,
  { members, keyHash }: Pick<Written, "members" | "keyHash">
) {
  if ("userId" in subject) {
    await clearClaims([subject.userId]);
  } else if ("employeeTypeId" in subject) {
    await clearClaims(members);
  } else if (keyHash) {
    await bustApiKeyCache(keyHash);
  }
}

/**
 * NIST 800-171 3.3.1/3.3.2: who changed whose access, from what to what. Each
 * subject keeps the event its log consumers match on.
 */
async function auditWrite({
  companyId,
  subject,
  actorId,
  ip,
  changes,
  affected,
  claimsBefore,
  reason
}: {
  companyId: string;
  subject: GrantSubject;
  actorId: string;
  ip?: string;
  changes: ReturnType<typeof grantChanges>;
  /** A role only: how many people it reaches. */
  affected: number;
  claimsBefore: Awaited<ReturnType<typeof auditedClaims>>;
  reason?: string;
}) {
  if ("userId" in subject) {
    logPermissionChange({
      actor: actorId,
      targetUserId: subject.userId,
      companyId,
      ip,
      before: claimsBefore,
      after: await auditedClaims(subject.userId, companyId),
      reason
    });
  } else if ("employeeTypeId" in subject) {
    logRoleAccessChange({
      actor: actorId,
      employeeTypeId: subject.employeeTypeId,
      companyId,
      ip,
      changes,
      affected
    });
  } else {
    logApiKeyAccessChange({
      actor: actorId,
      apiKeyId: subject.apiKeyId,
      companyId,
      ip,
      changes
    });
  }
}

type Written = {
  keyHash: string | null;
  before: StoredGrant[];
  after: StoredGrant[];
  moveTo: string | null;
  /** A role only: the people on it, whose claims the write changed. */
  members: string[];
};

/** Throws every guard's refusal, so the type move and the grants roll back together. */
async function writeInTransaction(
  tx: KyselyTx,
  {
    companyId,
    subject,
    change,
    employeeType,
    expectedType,
    subjectRow,
    expectedVersion,
    actor,
    actorId,
    unentitledSet,
    shared
  }: Omit<AccessWrite, "ip" | "reason"> & {
    /** A person's `set` on a plan without the feature: it may only remove, and never move them. */
    unentitledSet: EntitlementError | null;
    shared: SharedReads;
  }
): Promise<Written> {
  const type = subjectTypeOf(subject);
  const userId = "userId" in subject ? subject.userId : null;
  // Only for a move onto or off Admin; before the subject, as a deactivation takes it, so two
  // writes that could each remove a different last Admin wait, never deadlock.
  const admins =
    userId && employeeType
      ? await lockAdminsIfChanged(tx, companyId, userId, employeeType)
      : null;
  const readAdminTypeId: ReadAdminTypeId = async () => {
    if (admins) return admins.adminTypeId;
    if (shared.adminTypeId === undefined) {
      shared.adminTypeId = await companyAdminTypeId(tx, companyId);
    }
    return shared.adminTypeId;
  };

  const { row, isNew } = await lockSubject(tx, companyId, subject, subjectRow);
  const before = await readGrants(tx, companyId, subject);
  const refused =
    adminRoleRefusal(row) ??
    otherTypeRefusal(row, expectedType) ??
    staleVersionRefusal(before, row, { subject, expectedVersion }) ??
    unentitledSetRefusal(unentitledSet, change, before) ??
    aboveActorRefusal({ type, change, actor, companyId, before });
  if (refused) throw refused;
  if (!isNew) await subjectRow?.(tx);

  const self = await selfAccessBefore(tx, {
    companyId,
    actor,
    subject,
    readAdminTypeId
  });

  const from = row.employeeTypeId ?? null;
  const moveTo =
    userId && employeeType && employeeType !== from ? employeeType : null;
  if (userId && moveTo && admins) {
    // Without the feature only `{ keep: true }` moves a person.
    if (unentitledSet) throw unentitledSet;
    await moveEmployee(tx, {
      companyId,
      userId,
      from,
      to: moveTo,
      actor,
      admins
    });
  }

  await applyChange(tx, {
    companyId,
    subject,
    change,
    actorId,
    before,
    roleId: moveTo ?? from,
    readAdminTypeId
  });

  const lockedOut = await selfLockoutRefusal(
    tx,
    companyId,
    self,
    readAdminTypeId
  );
  if (lockedOut) throw lockedOut;

  const after = await readGrants(tx, companyId, subject);
  const members =
    "employeeTypeId" in subject
      ? await roleMembers(tx, companyId, subject.employeeTypeId)
      : [];
  return { keyHash: row.keyHash ?? null, before, after, moveTo, members };
}

/** The subject's row under its lock (`lockSubjectRow`); a new subject's row is written first. */
async function lockSubject(
  tx: KyselyTx,
  companyId: string,
  subject: GrantSubject,
  subjectRow: AccessWrite["subjectRow"]
): Promise<{ row: SubjectRow; isNew: boolean }> {
  let row = await lockSubjectRow(tx, companyId, subject);
  let isNew = false;
  if (!row && subjectRow) {
    await subjectRow(tx);
    row = await lockSubjectRow(tx, companyId, subject);
    isNew = true;
  }
  if (!row) {
    throw new NotFoundError({
      message: SUBJECT_RULES[subjectTypeOf(subject)].notFound
    });
  }
  return { row, isNew };
}

/** Replace the subject's grants, remove one, or replace a person's with `merge` of their own and their role's (`roleId`). */
async function applyChange(
  tx: KyselyTx,
  {
    companyId,
    subject,
    change,
    actorId,
    before,
    roleId,
    readAdminTypeId
  }: {
    companyId: string;
    subject: GrantSubject;
    change: AccessChange;
    actorId: string;
    before: StoredGrant[];
    roleId: string | null;
    readAdminTypeId: ReadAdminTypeId;
  }
) {
  if ("set" in change) {
    await replaceGrants(tx, {
      companyId,
      subject,
      grants: change.set,
      userId: actorId
    });
  } else if ("remove" in change) {
    await removeGrant(tx, { companyId, subject, ...change.remove });
  } else if ("merge" in change) {
    const role = roleId ? await roleGrants(tx, companyId, roleId) : [];
    const admin = !!roleId && roleId === (await readAdminTypeId());
    const grants = change.merge(before, role, admin);
    const refused = refusedModulesRefusal(subjectTypeOf(subject), grants);
    if (refused) throw refused;
    await replaceGrants(tx, { companyId, subject, grants, userId: actorId });
  }
}

/** The people on a role. */
async function roleMembers(
  tx: KyselyTx,
  companyId: string,
  employeeTypeId: string
): Promise<string[]> {
  const rows = await tx
    .selectFrom("employee")
    .select("id")
    .where("companyId", "=", companyId)
    .where("employeeTypeId", "=", employeeTypeId)
    .execute();
  return rows.map((row) => row.id);
}

/**
 * A role's grants under its row's lock: `FOR SHARE` waits for a save of the role (`FOR NO KEY UPDATE`)
 * to commit and holds the next one off until this merge commits.
 */
async function roleGrants(
  tx: KyselyTx,
  companyId: string,
  roleId: string
): Promise<StoredGrant[]> {
  await tx
    .selectFrom("employeeType")
    .select("id")
    .where("id", "=", roleId)
    .where("companyId", "=", companyId)
    .forShare()
    .execute();
  return readGrants(tx, companyId, { employeeTypeId: roleId });
}

/** Runs under the person's row lock; `admins` is what `lockAdminsIfChanged` took before it. */
async function moveEmployee(
  tx: KyselyTx,
  {
    companyId,
    userId,
    from,
    to,
    actor,
    admins
  }: {
    companyId: string;
    userId: string;
    from: string | null;
    to: string;
    actor?: Actor;
    admins: AdminLock;
  }
) {
  const ownType = await tx
    .selectFrom("employeeType")
    .select("id")
    .where("id", "=", to)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (!ownType) {
    throw new NotFoundError({ message: SUBJECT_RULES.role.notFound });
  }
  const adminRefusal = await adminTypeChangeRefusal(tx, {
    companyId,
    actor,
    typeIds: [from, to],
    adminTypeId: admins.adminTypeId
  });
  if (adminRefusal) throw adminRefusal;
  const above = await roleAboveActorRefusal(tx, { companyId, actor, from, to });
  if (above) throw above;
  const lastAdmin = await lastAdminRefusal(tx, companyId, admins, {
    userId,
    from,
    to
  });
  if (lastAdmin) throw lastAdmin;
  await tx
    .updateTable("employee")
    .set({ employeeTypeId: to })
    .where("id", "=", userId)
    .where("companyId", "=", companyId)
    .execute();
}

/**
 * Create an employee type (`name` only) or rename one (`id` given), and set
 * its grants, in one transaction (`writeAccessGrants`): a failed grant write
 * leaves no type and no half-saved edit. The Admin role is refused before its
 * name is written. Returns the type's id.
 */
export async function saveEmployeeType(
  db: Kysely<KyselyDatabase>,
  {
    companyId,
    employeeType,
    grants,
    expectedVersion,
    actor,
    actorId,
    ip
  }: {
    companyId: string;
    employeeType: { name: string } | { id: string; name: string };
    grants: readonly GrantInput[];
    /** The `accessVersion` the editor showed: the type's name and grants. */
    expectedVersion?: string;
    /** Who writes: a user's own Edit on Accounts or Employee Types must survive. */
    actor?: Actor;
    actorId: string;
    ip?: string;
  }
): Promise<{ id: string; error: null } | { id: null; error: ServiceError }> {
  const { name } = employeeType;
  const id = "id" in employeeType ? employeeType.id : crypto.randomUUID();
  const written = await writeAccessGrants(db, {
    companyId,
    subject: { employeeTypeId: id },
    change: { set: grants },
    expectedVersion,
    actor,
    actorId,
    ip,
    subjectRow: (tx) =>
      "id" in employeeType
        ? tx
            .updateTable("employeeType")
            .set({ name })
            .where("id", "=", id)
            .where("companyId", "=", companyId)
            .execute()
        : tx
            .insertInto("employeeType")
            .values({ id, name, companyId })
            .execute()
  });
  return written.error
    ? { id: null, error: written.error }
    : { id, error: null };
}
