// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  claimsFor,
  isLegacyClaims,
  REGISTRY_HASH
} from "@carbon/database/access";
import {
  lockAdminsIfChanged,
  refuseLastAdmin
} from "@carbon/database/access-write";
import {
  type Kysely,
  type KyselyDatabase,
  type KyselyTx,
  withTransaction
} from "@carbon/database/client";
import { toJson } from "@carbon/database/json";
import { Result } from "@carbon/database/postgrest";
import {
  InternalFailure,
  refusal,
  type ServiceError
} from "@carbon/database/refusal";
import { redis } from "@carbon/kv";
import { getLogger } from "@carbon/logger";
import { oncePerRead } from "@carbon/logger/context.server";
import { chunkArray } from "@carbon/utils/arrays";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getCarbonServiceRole } from "../lib/supabase/client.server";
import type { CompanyRole } from "../types";
import { type AuditGrant, logRoleChange } from "./auth-events.server";
import type { SessionClaims } from "./session-access";
import { withoutCompany } from "./user-permission-keys";
import { getClaims } from "./users";

const log = getLogger("auth");

// TTL for the cached permission claims. Bounds staleness if an invalidation
// (a grant or membership write) fails to delete the key — the cache heals
// itself on expiry. 1 hour, matching the auth package's other short-lived keys.
const PERMISSION_CACHE_TTL_SECONDS = 3600;

const PERMISSION_CACHE_PREFIX = "permissions:";

/**
 * A Redis hash of the user's claims, one field per company. Deleting it clears
 * every company; the registry hash retires entries a deploy changed the pages of.
 */
export function getPermissionCacheKey(userId: string) {
  return `${PERMISSION_CACHE_PREFIX}${REGISTRY_HASH}:${userId}`;
}

export async function getUserByEmail(email: string) {
  return getCarbonServiceRole()
    .from("user")
    .select("*")
    .eq("email", email.toLowerCase())
    .single();
}

/**
 * Claims for a user in a company, resolved once per read request.
 *
 * Every matched loader that calls `requirePermissions` — plus the app-shell
 * loaders that call this directly — otherwise repeated the same Redis GET.
 *
 * Read-gated deliberately: React Router runs an action and its loader
 * revalidation in one request, so memoizing here on a mutating request could
 * let a permission gate pass on claims the action had just revoked.
 */
export function getUserClaims(userId: string, companyId: string) {
  return oncePerRead(`claims:${userId}:${companyId}`, () =>
    loadUserClaims(userId, companyId)
  );
}

async function loadUserClaims(
  userId: string,
  companyId: string
): Promise<SessionClaims> {
  let claims: SessionClaims | null = null;

  try {
    const cachedClaims = await redis.hget(
      getPermissionCacheKey(userId),
      companyId
    );
    if (cachedClaims) {
      claims = JSON.parse(cachedClaims) as SessionClaims;
    }
  } catch (e) {
    log.error("Failed to get claims from redis", { error: e });
  } finally {
    if (!claims) {
      const rawClaims = await getClaims(
        getCarbonServiceRole(),
        userId,
        companyId
      );
      if (rawClaims.error || rawClaims.data === null) {
        log.error("Failed to get claims", { rawClaims });
        throw new Error("Failed to get claims");
      }

      const { permissions, role } = claimsFor(rawClaims.data, companyId);
      claims = { permissions, role };

      // store claims in redis — best-effort. A null/failed write (Redis down,
      // fail-soft via @carbon/kv withResilience) must not abort the in-flight
      // request; we already have the claims from the DB.
      // TRANSITIONAL(#1958): never claims in the old shape (no `grants`): the
      // database has not run the permission migrations yet, and an hour of
      // cache would outlive them.
      try {
        if (!isLegacyClaims(rawClaims.data))
          await redis
            .multi()
            .hset(
              getPermissionCacheKey(userId),
              companyId,
              JSON.stringify(claims)
            )
            .expire(getPermissionCacheKey(userId), PERMISSION_CACHE_TTL_SECONDS)
            .exec();
      } catch (e) {
        log.error("Failed to cache claims in redis", { error: e });
      }
    }

    return claims;
  }
}

const CLEAR_CLAIMS_CHUNK = 500;

/**
 * Drop the cached claims of each user, every company: for a write that changes
 * what many people hold (a role's grants, a restored company). One `DEL` per
 * 500 users, so a large company never sends one huge command. Never throws: a
 * `DEL` Redis did not answer is logged with its users, who keep their claims
 * until the TTL.
 */
export async function clearClaims(userIds: readonly string[]): Promise<void> {
  for (const batch of chunkArray([...userIds], CLEAR_CLAIMS_CHUNK)) {
    // The fail-soft client answers null instead of throwing.
    const deleted = await redis.del(...batch.map(getPermissionCacheKey));
    if (deleted === null) {
      log.error("Failed to clear cached claims", { userIds: batch });
    }
  }
}

/** How many keys one SCAN asks for and one UNLINK drops. */
const FLUSH_CLAIMS_BATCH = 1000;

/**
 * Drop every user's cached claims, under every registry hash: a migration can
 * change what anyone holds and cannot reach Redis, so the deploy runs this
 * after it. SCAN the whole keyspace in batches, then UNLINK in batches; never
 * KEYS or one huge DEL. Throws when Redis does not answer (the client fails
 * soft), so the caller retries.
 */
export async function flushAllClaims(): Promise<number> {
  const keys = new Set<string>();
  let cursor = "0";
  do {
    const page = await redis.scan(
      cursor,
      "MATCH",
      `${PERMISSION_CACHE_PREFIX}*`,
      "COUNT",
      FLUSH_CLAIMS_BATCH
    );
    if (!page) throw new Error("Redis did not answer SCAN");
    for (const key of page[1]) keys.add(key);
    cursor = page[0];
  } while (cursor !== "0");

  let flushed = 0;
  for (const batch of chunkArray([...keys], FLUSH_CLAIMS_BATCH)) {
    const unlinked = await redis.unlink(...batch);
    if (unlinked === null) throw new Error("Redis did not answer UNLINK");
    flushed += unlinked;
  }
  return flushed;
}

type Write = PromiseLike<{ error: unknown }>;

type PortalRole = Exclude<CompanyRole, "employee">;

/**
 * A deactivation: what it did, or why the user keeps their access. The last
 * active Admin is refused (`forbidden`, or `conflict` when their type changed
 * meanwhile); a failed write is an `InternalFailure`, logged here because the
 * account rollbacks that call these read nothing back.
 */
export type DeactivationResult = Result<{ message: string }, ServiceError>;

function deactivationFailed(
  cause: unknown,
  message: string,
  context?: Record<string, unknown>
): DeactivationResult {
  log.error(message, { ...context, error: cause });
  return Result.err(new InternalFailure({ message, cause }));
}

/** What a portal account's deactivation removes beside the membership, with the error each answers. */
const PORTAL_WRITES: Record<
  PortalRole,
  (
    serviceRole: SupabaseClient<Database>,
    userId: string,
    companyId: string
  ) => [Write, string]
> = {
  customer: (serviceRole, userId, companyId) => [
    serviceRole
      .from("customerAccount")
      .delete()
      .eq("id", userId)
      .eq("companyId", companyId),
    "Failed to remove customer account"
  ],
  supplier: (serviceRole, userId, companyId) => [
    serviceRole
      .from("supplierAccount")
      .delete()
      .eq("id", userId)
      .eq("companyId", companyId),
    "Failed to remove supplier account"
  ]
};

/**
 * Remove a portal account from the company as `role`: the company is stripped
 * from their `userPermission` keys, and their membership, group memberships
 * and the role's own rows go.
 *
 * Clears the user's cached claims itself: the create*Account rollbacks call
 * the role functions directly, not through `deactivateUser`.
 */
async function deactivateAs(
  role: PortalRole,
  serviceRole: SupabaseClient<Database>,
  userId: string,
  companyId: string,
  actorId?: string,
  ip?: string
): Promise<DeactivationResult> {
  const currentPermissions = await serviceRole
    .from("userPermission")
    .select("*")
    .eq("id", userId)
    .maybeSingle();

  if (currentPermissions.error) {
    return deactivationFailed(
      currentPermissions.error,
      "Failed to get user permissions"
    );
  }

  const before = (currentPermissions.data?.permissions ?? {}) as Record<
    string,
    string[]
  >;
  const permissions = withoutCompany(before, companyId);

  const companyGroups = await serviceRole
    .from("group")
    .select("id")
    .eq("companyId", companyId);

  const groupIds = companyGroups.data?.map((g) => g.id) ?? [];

  const writes: [Write, string][] = [
    [
      serviceRole
        .from("userPermission")
        .update({ permissions })
        .eq("id", userId),
      "Failed to update user permissions"
    ],
    [
      serviceRole
        .from("userToCompany")
        .delete()
        .eq("userId", userId)
        .eq("companyId", companyId),
      "Failed to remove user from company"
    ],
    PORTAL_WRITES[role](serviceRole, userId, companyId)
  ];

  const results = await Promise.all([
    ...writes.map(([write]) => write),
    ...(groupIds.length > 0
      ? [
          serviceRole
            .from("membership")
            .delete()
            .eq("memberUserId", userId)
            .in("groupId", groupIds)
        ]
      : [])
  ]);

  for (const [index, [, message]] of writes.entries()) {
    const failed = results[index]?.error;
    if (failed) return deactivationFailed(failed, message);
  }

  logRoleChange({
    actor: actorId,
    targetUserId: userId,
    companyId,
    beforeRole: role,
    afterRole: null,
    before,
    after: permissions,
    ip,
    reason: "deactivate"
  });

  await clearClaims([userId]);

  return Result.ok({ message: `Successfully deactivated ${role}` });
}

/**
 * Takes an employee out of the company inside `tx`: the company leaves their
 * `userPermission` keys, their membership and group memberships go, their
 * employee row turns inactive, and their own grants and console PIN are
 * deleted. Returns the grants it deleted, for the audit.
 */
async function removeEmployeeFromCompany(
  tx: KyselyTx,
  userId: string,
  companyId: string
): Promise<AuditGrant[]> {
  // The company is a value inside the user's key map, not a column.
  const current = await tx
    .selectFrom("userPermission")
    .select("permissions")
    .where("id", "=", userId)
    .forUpdate()
    .executeTakeFirst();
  if (current) {
    await tx
      .updateTable("userPermission")
      .set({
        permissions: toJson(
          withoutCompany(
            (current.permissions ?? {}) as Record<string, string[]>,
            companyId
          )
        )
      })
      .where("id", "=", userId)
      .execute();
  }
  await tx
    .deleteFrom("userToCompany")
    .where("userId", "=", userId)
    .where("companyId", "=", companyId)
    .execute();
  await tx
    .updateTable("employee")
    .set({ active: false })
    .where("id", "=", userId)
    .where("companyId", "=", companyId)
    .execute();
  // The person's own grants: a re-invite gives the role's access, and an
  // old override must not come back with it.
  const grants = await tx
    .deleteFrom("permission")
    .where("userId", "=", userId)
    .where("companyId", "=", companyId)
    .returning(["module", "page", "level"])
    .execute();
  // A console PIN signs in as the person. A re-invite must not bring an
  // old one back; an admin sets a new one.
  await tx
    .deleteFrom("employeePin")
    .where("employeeId", "=", userId)
    .where("companyId", "=", companyId)
    .execute();
  await tx
    .deleteFrom("membership")
    .where("memberUserId", "=", userId)
    .where("groupId", "in", (eb) =>
      eb
        .selectFrom("group")
        .select("group.id")
        .where("group.companyId", "=", companyId)
    )
    .execute();
  return grants;
}

/**
 * Deactivate an employee in the company. `db` is the caller's own Kysely
 * handle: `ctx.asSystem.pg` in a service function. Takes the Admin lock before
 * the person's row, the order `writeAccessGrants` uses, so the two never
 * deadlock. Keeps "employeeJob": it is org placement, grants no access, and no
 * re-invite can rebuild it.
 */
export async function deactivateEmployee(
  db: Kysely<KyselyDatabase>,
  userId: string,
  companyId: string,
  actorId?: string,
  ip?: string
): Promise<DeactivationResult> {
  let outcome: { refused: ServiceError } | { grants: AuditGrant[] };
  try {
    outcome = await withTransaction(db, async (tx) => {
      const admins = await lockAdminsIfChanged(tx, companyId, userId, null);
      const employee = await tx
        .selectFrom("employee")
        .select("employeeTypeId")
        .where("id", "=", userId)
        .where("companyId", "=", companyId)
        .forNoKeyUpdate()
        .executeTakeFirst();
      const lastAdmin = await refuseLastAdmin(tx, companyId, admins, {
        userId,
        from: employee?.employeeTypeId ?? null,
        to: null
      });
      if (lastAdmin) {
        return {
          refused: refusal(lastAdmin.code, { message: lastAdmin.message })
        };
      }
      return { grants: await removeEmployeeFromCompany(tx, userId, companyId) };
    });
  } catch (cause) {
    return deactivationFailed(cause, "Failed to deactivate employee", {
      userId,
      companyId
    });
  }

  if ("refused" in outcome) return Result.err(outcome.refused);

  logRoleChange({
    actor: actorId,
    targetUserId: userId,
    companyId,
    beforeRole: "employee",
    afterRole: null,
    grantsBefore: outcome.grants,
    grantsAfter: [],
    ip,
    reason: "deactivate"
  });

  await clearClaims([userId]);

  return Result.ok({ message: "Successfully deactivated employee" });
}

export const deactivateCustomer = (
  serviceRole: SupabaseClient<Database>,
  userId: string,
  companyId: string,
  actorId?: string,
  ip?: string
) => deactivateAs("customer", serviceRole, userId, companyId, actorId, ip);

export const deactivateSupplier = (
  serviceRole: SupabaseClient<Database>,
  userId: string,
  companyId: string,
  actorId?: string,
  ip?: string
) => deactivateAs("supplier", serviceRole, userId, companyId, actorId, ip);

/** `db` runs an employee's deactivation: `ctx.asSystem.pg` in a service function. */
export async function deactivateUser(
  serviceRole: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  userId: string,
  companyId: string,
  actorId?: string,
  ip?: string
): Promise<DeactivationResult> {
  const userToCompany = await serviceRole
    .from("userToCompany")
    .select("role")
    .eq("userId", userId)
    .eq("companyId", companyId)
    .single();

  let role: CompanyRole | undefined = userToCompany.data?.role;

  if (userToCompany.error) {
    // No userToCompany row — either pending invite, or already deactivated.
    const user = await serviceRole
      .from("user")
      .select("*")
      .eq("id", userId)
      .single();
    if (user.error) {
      return deactivationFailed(user.error, "Failed to get user");
    }

    const invite = await serviceRole
      .from("invite")
      .select("*")
      .eq("email", user.data?.email)
      .eq("companyId", companyId)
      .maybeSingle();

    if (!invite.data) {
      return Result.ok({ message: "User already deactivated" });
    }
    role = invite.data.role;
  }

  if (!role) throw new Error("Invalid user role");

  const result =
    role === "employee"
      ? await deactivateEmployee(db, userId, companyId, actorId, ip)
      : await deactivateAs(role, serviceRole, userId, companyId, actorId, ip);

  // Mark any invite for this user/company as revoked so the link cannot be
  // redeemed and the UI no longer surfaces resend/revoke actions on it.
  if (result.isOk()) {
    const userRecord = await serviceRole
      .from("user")
      .select("email")
      .eq("id", userId)
      .single();
    if (!userRecord.error && userRecord.data?.email) {
      await serviceRole
        .from("invite")
        .update({ revokedAt: new Date().toISOString() })
        .eq("email", userRecord.data.email)
        .eq("companyId", companyId)
        .is("revokedAt", null);
    }
  }

  return result;
}
