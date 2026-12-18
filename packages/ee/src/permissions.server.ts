// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { refusal, type ServiceError } from "@carbon/api/refusal";
import type { Actor } from "@carbon/api/service-fn.server";
import type { Result } from "@carbon/auth";
import { error, getClaims } from "@carbon/auth";
import {
  logApiKeyAccessChange,
  logPermissionChange,
  logRoleAccessChange
} from "@carbon/auth/auth-events.server";
import { bustApiKeyCache } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { clearClaims } from "@carbon/auth/users.server";
import type { Database } from "@carbon/database";
import {
  type AccessSubjectType,
  type Claims,
  claimKeys,
  claimsFor,
  type Level
} from "@carbon/database/access";
import {
  type AdminLock,
  companyAdminType,
  companyAdminTypeId,
  type GrantInput,
  type GrantSubject,
  lockAdminsIfChanged,
  readGrants,
  refuseLastAdmin,
  removeGrant,
  replaceGrants,
  type StoredGrant
} from "@carbon/database/access-write";
import type { Kysely, KyselyDatabase, KyselyTx } from "@carbon/database/client";
import { classify } from "@carbon/database/database-error";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  type AdminTypeId,
  ownedSubject,
  Refusal,
  refuseAdminRole,
  refuseKeyAboveActor,
  refuseOtherType,
  refuseSelfLockout,
  refuseStaleVersion,
  refuseUnentitledSet,
  selfAccessBefore
} from "./access-write-guards.server";
import {
  bulkEditGrants,
  claimsMayEditAccounts,
  type GrantRow,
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
 * included; a protected type, or one that is not the company's, is `notFound`.
 */
export async function deleteEmployeeType(
  client: SupabaseClient<Database>,
  { companyId, id }: { companyId: string; id: string }
): Promise<{ error: AccessWriteError | null }> {
  const unentitled = await subjectEntitlement(client, companyId, "role");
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
    if (classify(deleted.error)?.kind === "stillUsed") {
      return { error: await employeeTypeInUse(client, companyId, id) };
    }
    return {
      error: {
        code: "internal",
        message: "Failed to delete employee type",
        cause: deleted.error
      }
    };
  }
  if (deleted.data.length === 0) {
    return {
      error: { code: "notFound", message: SUBJECT_RULES.role.notFound }
    };
  }
  return { error: null };
}

const MEMBERS_NAMED = 5;

async function employeeTypeInUse(
  client: SupabaseClient<Database>,
  companyId: string,
  id: string
): Promise<AccessWriteError> {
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
    return {
      code: "validation",
      message:
        "People still have this employee type. Move them to another type first.",
      cause: members.error ?? undefined
    };
  }
  const more = people.length - MEMBERS_NAMED;
  const named = people.slice(0, MEMBERS_NAMED).join(", ");
  return {
    code: "validation",
    message: `Move these people to another employee type first: ${named}${more > 0 ? ` and ${more} more` : ""}.`
  };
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
 * Why a grant write wrote nothing. `entitlement`: the company's plan lacks the
 * subject's feature (`SUBJECT_RULES[…].refusal` is the message).
 */
export type AccessWriteError = {
  code:
    | "entitlement"
    | "forbidden"
    | "notFound"
    | "validation"
    | "conflict"
    | "internal";
  message: string;
  /** The failed query's error, for the log; never shown. */
  cause?: unknown;
};

/**
 * A grant write's refusal as the service function's error, `cause` kept. The
 * one mapping every ERP caller of these writes uses: pass the write, or a
 * refusal already in hand (`subjectEntitlement`, or a write's `error` once
 * read) — a refusal in hand always maps to an error.
 */
export function grantWriteRefusal(
  write: AccessWriteError
): Promise<ServiceError>;
export function grantWriteRefusal(
  write: Promise<{ error: AccessWriteError | null }> | AccessWriteError | null
): Promise<ServiceError | null>;
export async function grantWriteRefusal(
  write: Promise<{ error: AccessWriteError | null }> | AccessWriteError | null
): Promise<ServiceError | null> {
  const error = write instanceof Promise ? (await write).error : write;
  return error
    ? refusal(error.code, { message: error.message, cause: error.cause })
    : null;
}

/**
 * The entitlement lock for a subject type, as a returned refusal: every refusal
 * of a grant write is returned, none thrown. A failed plan read is `internal`,
 * never "not entitled".
 */
export async function subjectEntitlement(
  _client: SupabaseClient<Database>,
  companyId: string,
  type: AccessSubjectType
): Promise<AccessWriteError | null> {
  const state = await companyFeatureState(companyId, {
    feature: SUBJECT_RULES[type].feature
  });
  if (state === true) return null;
  if (state === null) {
    return { code: "internal", message: "Failed to read the company's plan" };
  }
  return { code: "entitlement", message: SUBJECT_RULES[type].refusal };
}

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
): Promise<AccessWriteError | null> {
  if (actor?.type === "system") return null;
  if (!(await adminsAmong(db, companyId, userIds)).size) return null;
  if (
    actor?.type === "user" &&
    (await isCompanyAdmin(db, companyId, actor.userId))
  ) {
    return null;
  }
  return {
    code: "forbidden",
    message: "Only an Admin can make, remove or move an Admin"
  };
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
    typeIds
  }: {
    companyId: string;
    actor?: Actor;
    typeIds: readonly (string | null | undefined)[];
  }
): Promise<AccessWriteError | null> {
  if (actor?.type === "system") return null;
  if (!typeIds.some((id) => !!id)) return null;
  const adminTypeId = await companyAdminTypeId(db, companyId);
  if (!adminTypeId || !typeIds.includes(adminTypeId)) return null;
  if (
    actor?.type === "user" &&
    (await isCompanyAdmin(db, companyId, actor.userId))
  ) {
    return null;
  }
  return {
    code: "forbidden",
    message: "Only an Admin can make, remove or move an Admin"
  };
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
  | { error: AccessWriteError; changed?: never }
  | { error: null; changed: boolean };

/** What the writes of one batch read once (`writePeopleAccess`): the plan, the Admin type, each role's grants. */
type SharedReads = {
  entitlement?: Promise<AccessWriteError | null>;
  adminTypeId?: string | null;
  roles: Map<string, StoredGrant[]>;
};

/**
 * Write the grants of a role, a person or an API key in the company: the one
 * grant write. It checks the entitlement (`SUBJECT_RULES[…].feature`; an
 * `entitlement` error), that the subject is the company's, the modules the
 * subject may hold (`refusedModules`), and that a key gets no more than
 * `actor` holds (`keyGrantsAboveActor`; a `forbidden` error); clamps each
 * level to its page; writes in one transaction; clears the caches the change
 * reaches (the person's claims, every member of the role, the key's record);
 * and writes the audit event: `permission_changed` with the claim keys before
 * and after for a person, `role_access_changed` with the grant changes for a
 * role, and `permission_changed` with the grant changes for a key. The cache
 * clear and the audit run after the commit and are best-effort: a failure is
 * logged and the committed write stands.
 *
 * Lock order: `lockAdminsIfChanged` (a person write that moves them onto or off Admin), then the subject row, then the guards.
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
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  write: AccessWrite
): Promise<AccessWriteResult> {
  return writeAccess(client, db, write, { roles: new Map() });
}

/** One person's outcome in `writePeopleAccess`. */
export type PersonAccessWrite = { userId: string } & AccessWriteResult;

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
 * lost it. The plan, the Admin type and each role's grants are read once for
 * the whole list.
 */
export async function writePeopleAccess(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  { userIds, actorClaims, ...write }: PeopleAccessWrite
): Promise<PersonAccessWrite[]> {
  if (!claimsMayEditAccounts(actorClaims, write.companyId)) {
    const error: AccessWriteError = {
      code: "forbidden",
      message: "You do not have permission to update permissions"
    };
    return userIds.map((userId) => ({ userId, error }));
  }
  // The actor as their claims give them, so their own row keeps their access.
  const actor = claimsActor(write.actorId, actorClaims);
  const shared: SharedReads = { roles: new Map() };
  const results: PersonAccessWrite[] = [];
  for (const userId of userIds) {
    const result = await writeAccess(
      client,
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
  client: SupabaseClient<Database>,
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
): Promise<PersonAccessWrite[]> {
  // A grant with no level stores nothing (`GrantInput`), and a bulk edit sets levels only.
  const levels = grants.flatMap((grant) =>
    grant.level === null ? [] : [{ ...grant, level: grant.level }]
  );
  return writePeopleAccess(client, db, {
    ...write,
    change: {
      merge: (own, role, admin) =>
        bulkEditGrants({ grants: levels, own, role, admin, addOnly })
    },
    reason: addOnly ? "bulk-add" : "bulk-edit"
  });
}

async function writeAccess(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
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
    ip,
    reason
  }: AccessWrite,
  shared: SharedReads
): Promise<AccessWriteResult> {
  const type = subjectTypeOf(subject);
  // A person's `set` on a plan without the feature: allowed only if it removes, checked under the lock.
  let unentitledSet: AccessWriteError | null = null;
  if ("keep" in change) {
    if (!("userId" in subject) || !employeeType) {
      return {
        error: {
          code: "validation",
          message:
            "Only a person's employee type can change without a grant change"
        }
      };
    }
  } else {
    // A merge reads a role, so only a person has one; a key's cap reads `set`.
    if ("merge" in change && !("userId" in subject)) {
      return {
        error: {
          code: "validation",
          message: "Only a person's grants can be merged with their role"
        }
      };
    }
    shared.entitlement ??= subjectEntitlement(client, companyId, type);
    const unentitled = await shared.entitlement;
    if (unentitled) {
      if (
        unentitled.code !== "entitlement" ||
        !("userId" in subject) ||
        "merge" in change
      ) {
        return { error: unentitled };
      }
      if ("set" in change) unentitledSet = unentitled;
    }
  }

  if ("set" in change) {
    const refused = refusedModules(type, change.set);
    if (refused.length) {
      return {
        error: {
          code: "validation",
          message: `${refused.join(", ")} cannot be granted to ${SUBJECT_RULES[type].noun}`
        }
      };
    }
    // Fail closed: a key's grants are capped at the writer's, so need them.
    if (type === "key" && !actor) {
      return {
        error: {
          code: "forbidden",
          message: "An API key's access can only be set by a known caller"
        }
      };
    }
  }

  const userId = "userId" in subject ? subject.userId : null;
  const claimsBefore = userId ? await auditedClaims(userId, companyId) : null;

  let written: Written;
  try {
    written = await db.transaction().execute((tx) =>
      writeInTransaction(tx, {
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
      })
    );
  } catch (err) {
    if (err instanceof Refusal) return { error: err.refusal };
    return {
      error: {
        code: "internal",
        message: "Failed to update permissions",
        cause: err
      }
    };
  }
  const changes = grantChanges(written.before, written.after);

  // After the commit: a failure here must not turn a committed write into an error.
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

  // A type move changes what the person holds even when their own grants do not.
  return { error: null, changed: !!written.moveTo || changes.length > 0 };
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

/** Every guard throws a `Refusal`, so the type move and the grants roll back together. */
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
  }: Pick<
    AccessWrite,
    | "companyId"
    | "subject"
    | "change"
    | "employeeType"
    | "expectedType"
    | "subjectRow"
    | "expectedVersion"
    | "actor"
    | "actorId"
  > & {
    /** A person's `set` on a plan without the feature: it may only remove, and never move them. */
    unentitledSet: AccessWriteError | null;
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
  const adminTypeId: AdminTypeId = async () => {
    if (admins) return admins.adminTypeId;
    if (shared.adminTypeId === undefined) {
      shared.adminTypeId = await companyAdminTypeId(tx, companyId);
    }
    return shared.adminTypeId;
  };

  let owned = await ownedSubject(tx, companyId, subject);
  const isNew = !owned && !!subjectRow;
  if (isNew) {
    await subjectRow?.(tx);
    owned = await ownedSubject(tx, companyId, subject);
  }
  if (!owned) throw new Refusal("notFound", SUBJECT_RULES[type].notFound);
  refuseAdminRole(owned);
  refuseOtherType(owned, expectedType);

  const before = await readGrants(tx, companyId, subject);
  refuseStaleVersion(before, owned, { subject, expectedVersion });
  refuseUnentitledSet(unentitledSet, change, before);
  if (!isNew) await subjectRow?.(tx);

  const self = await selfAccessBefore(tx, {
    companyId,
    actor,
    subject,
    adminTypeId
  });

  const from = owned.employeeTypeId ?? null;
  const moveTo =
    userId && employeeType && employeeType !== from ? employeeType : null;
  if (userId && moveTo && admins) {
    // Without the feature only `{ keep: true }` moves a person.
    if (unentitledSet) {
      throw new Refusal(unentitledSet.code, unentitledSet.message);
    }
    await moveEmployee(tx, {
      companyId,
      userId,
      from,
      to: moveTo,
      actor,
      admins
    });
  }

  refuseKeyAboveActor({ type, change, actor, companyId, before });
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
    const roleId = moveTo ?? from;
    const role = roleId ? await roleGrants(tx, companyId, roleId, shared) : [];
    const admin = !!roleId && roleId === (await adminTypeId());
    const grants = change.merge(before, role, admin);
    const refused = refusedModules(type, grants);
    if (refused.length) {
      throw new Refusal(
        "validation",
        `${refused.join(", ")} cannot be granted to ${SUBJECT_RULES[type].noun}`
      );
    }
    await replaceGrants(tx, { companyId, subject, grants, userId: actorId });
  }

  await refuseSelfLockout(tx, companyId, self, adminTypeId);

  const after = await readGrants(tx, companyId, subject);
  const members =
    "employeeTypeId" in subject
      ? (
          await tx
            .selectFrom("employee")
            .select("id")
            .where("companyId", "=", companyId)
            .where("employeeTypeId", "=", subject.employeeTypeId)
            .execute()
        ).map((e) => e.id)
      : [];
  return { keyHash: owned.keyHash ?? null, before, after, moveTo, members };
}

/** A role's grants, read once per batch (`SharedReads`). */
async function roleGrants(
  tx: KyselyTx,
  companyId: string,
  roleId: string,
  shared: SharedReads
): Promise<StoredGrant[]> {
  let grants = shared.roles.get(roleId);
  if (!grants) {
    grants = await readGrants(tx, companyId, { employeeTypeId: roleId });
    shared.roles.set(roleId, grants);
  }
  return grants;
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
  if (!ownType) throw new Refusal("notFound", SUBJECT_RULES.role.notFound);
  const adminRefusal = await adminTypeChangeRefusal(tx, {
    companyId,
    actor,
    typeIds: [from, to]
  });
  if (adminRefusal) throw new Refusal(adminRefusal.code, adminRefusal.message);
  const lastAdmin = await refuseLastAdmin(tx, companyId, admins, {
    userId,
    from,
    to
  });
  if (lastAdmin) throw new Refusal(lastAdmin.code, lastAdmin.message);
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
  client: SupabaseClient<Database>,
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
): Promise<
  { id: string; error: null } | { id: null; error: AccessWriteError }
> {
  const { name } = employeeType;
  const id = "id" in employeeType ? employeeType.id : crypto.randomUUID();
  const written = await writeAccessGrants(client, db, {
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

/** What `updatePermissions` did: `changed` is false when the person's access stayed the same. */
export type BulkPermissionResult =
  | (Result & { success: true; changed: boolean })
  | (Result & { success: false; code: AccessWriteError["code"] });

/** The one place a job's user actor is built from claims. */
function claimsActor(
  userId: string,
  claims: Pick<Claims, "role" | "permissions">
): Extract<Actor, { type: "user" }> {
  return {
    type: "user",
    userId,
    role: claims.role,
    permissions: claims.permissions
  };
}

/**
 * TRANSITIONAL: `bulkEditPeople` for one person, for the `update-permissions`
 * job's events queued before the deploy, as the actor's claims read now.
 */
export async function updatePermissions(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  {
    id,
    grants,
    companyId,
    addOnly = false,
    actorId,
    ip
  }: {
    id: string;
    grants: readonly { module: string; page: string | null; level: Level }[];
    companyId: string;
    addOnly?: boolean;
    actorId: string;
    ip?: string;
  }
): Promise<BulkPermissionResult> {
  const read = await getClaims(getCarbonServiceRole(), actorId, companyId);
  if (read.error || read.data === null) {
    return {
      ...error(read.error, "Failed to read the claims of the actor", {
        companyId,
        actorId
      }),
      success: false,
      code: "internal"
    };
  }

  // One person in, one result out.
  const written = (
    await bulkEditPeople(client, db, {
      companyId,
      userIds: [id],
      grants,
      addOnly,
      actorId,
      actorClaims: claimsFor(read.data, companyId),
      ip
    })
  )[0]!;
  if (written.error) {
    const { code, message, cause } = written.error;
    return code === "internal"
      ? {
          ...error(cause ?? null, message, { companyId, userId: id }),
          success: false,
          code
        }
      : { success: false, message, code };
  }
  return {
    success: true,
    message: "Permissions updated",
    changed: written.changed
  };
}
