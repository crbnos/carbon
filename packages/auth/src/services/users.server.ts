// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  claimsFor,
  isLegacyClaims,
  REGISTRY_HASH
} from "@carbon/database/access";
import {
  ADMIN_TYPE_CHANGED_MESSAGE,
  type AdminLock,
  type AdminMove,
  LAST_ADMIN_MESSAGE,
  lastAdminBlock,
  lockAdminsIfChanged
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
  ConflictError,
  ForbiddenError,
  InternalError,
  type ServiceError
} from "@carbon/errors";
import { redis } from "@carbon/kv";
import { getLogger } from "@carbon/logger";
import { oncePerRead } from "@carbon/logger/context.server";
import { chunkArray } from "@carbon/utils/arrays";
import { getCarbonServiceRole } from "../lib/supabase/client.server";
import type { CompanyRole } from "../types";
import { bustApiKeyCache } from "./api-key.server";
import { type AuditGrant, logRoleChange } from "./auth-events.server";
import type { SessionClaims } from "./session-access";
import { removeCompanyFromKeys } from "./user-permission-keys";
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
 * Every matched loader that calls `authorize` — plus the app-shell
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

type PortalRole = Exclude<CompanyRole, "employee">;

/** Who leaves which company; `actorId` and `ip` go on the audit event. */
export type Deactivation = {
  userId: string;
  companyId: string;
  actorId?: string;
  ip?: string;
  /**
   * Who the audit log shows for a change with no person behind it ("SCIM").
   * `dispatch_event_batch` reads it from `app.actor_label`.
   */
  actorLabel?: string;
};

/**
 * A deactivation: what it did, or why the user keeps their access. The last
 * active Admin is refused (`lastAdminRefusal`); a failed write is an
 * `InternalError`, logged here because the account rollbacks that call these
 * read nothing back.
 */
export type DeactivationResult = Result<{ message: string }, ServiceError>;

function deactivationFailed(
  cause: unknown,
  message: string,
  context: Record<string, unknown>
): DeactivationResult {
  log.error(message, { ...context, error: cause });
  return Result.err(new InternalError({ message, cause }));
}

/**
 * Why moving a person onto, off or out of Admin is refused (`lastAdminBlock`):
 * they are the last active Admin, or their type changed meanwhile. A
 * deactivation and `writeAccessGrants` both ask it.
 */
export async function lastAdminRefusal(
  tx: KyselyTx,
  companyId: string,
  admins: AdminLock,
  move: AdminMove
): Promise<ForbiddenError | ConflictError | null> {
  const block = await lastAdminBlock(tx, companyId, admins, move);
  if (block === "lastAdmin") {
    return new ForbiddenError({ message: LAST_ADMIN_MESSAGE });
  }
  if (block === "typeChanged") {
    return new ConflictError({ message: ADMIN_TYPE_CHANGED_MESSAGE });
  }
  return null;
}

const PORTAL_ACCOUNT = {
  customer: "customerAccount",
  supplier: "supplierAccount"
} as const satisfies Record<PortalRole, string>;

/**
 * Takes the user out of the company as `role` inside `tx`: the company leaves
 * their `userPermission` keys, and their membership and group memberships go.
 * A portal account's own row goes; an employee's row turns inactive, and their
 * own grants and console PIN are deleted. The API keys they made in the
 * company go too: a key authenticates as its creator and nothing re-checks the
 * membership. Returns the keys before and after and the grants it deleted, for
 * the audit, and the deleted keys' hashes, whose cached lookups the caller
 * drops once this commits.
 */
async function removeFromCompany(
  tx: KyselyTx,
  role: CompanyRole,
  { userId, companyId }: Deactivation
) {
  // The company is a value inside the user's key map, not a column.
  const current = await tx
    .selectFrom("userPermission")
    .select("permissions")
    .where("id", "=", userId)
    .forUpdate()
    .executeTakeFirst();
  const before = (current?.permissions ?? {}) as Record<string, string[]>;
  const after = removeCompanyFromKeys(before, companyId);
  if (current) {
    await tx
      .updateTable("userPermission")
      .set({ permissions: toJson(after) })
      .where("id", "=", userId)
      .execute();
  }
  await tx
    .deleteFrom("userToCompany")
    .where("userId", "=", userId)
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
  const apiKeys = await tx
    .deleteFrom("apiKey")
    .where("createdBy", "=", userId)
    .where("companyId", "=", companyId)
    .returning("keyHash")
    .execute();
  const keyHashes = apiKeys.map((key) => key.keyHash);
  if (role !== "employee") {
    await tx
      .deleteFrom(PORTAL_ACCOUNT[role])
      .where("id", "=", userId)
      .where("companyId", "=", companyId)
      .execute();
    return { before, after, grants: [], keyHashes };
  }
  await tx
    .updateTable("employee")
    .set({ active: false })
    .where("id", "=", userId)
    .where("companyId", "=", companyId)
    .execute();
  // The person's own grants: a re-invite gives the role's access, and an
  // old override must not come back with it.
  const grants: AuditGrant[] = await tx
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
  return { before, after, grants, keyHashes };
}

/**
 * Takes the user out of the company as `role`, in one transaction
 * (`removeFromCompany`), then audits it and clears their cached claims. An
 * employee takes the Admin lock before their own row, the order
 * `writeAccessGrants` uses, so the two never deadlock.
 */
async function deactivateAs(
  role: CompanyRole,
  db: Kysely<KyselyDatabase>,
  deactivation: Deactivation
): Promise<DeactivationResult> {
  const { userId, companyId, actorId, ip, actorLabel } = deactivation;
  let outcome:
    | { refused: ServiceError }
    | Awaited<ReturnType<typeof removeFromCompany>>;
  try {
    outcome = await withTransaction(db, async (tx) => {
      if (actorLabel) {
        await tx
          .selectNoFrom((eb) =>
            eb
              .fn("set_config", [
                eb.val("app.actor_label"),
                eb.val(actorLabel),
                eb.val(true)
              ])
              .as("actorLabel")
          )
          .execute();
      }
      if (role === "employee") {
        const admins = await lockAdminsIfChanged(tx, companyId, userId, null);
        const employee = await tx
          .selectFrom("employee")
          .select("employeeTypeId")
          .where("id", "=", userId)
          .where("companyId", "=", companyId)
          .forNoKeyUpdate()
          .executeTakeFirst();
        const refused = await lastAdminRefusal(tx, companyId, admins, {
          userId,
          from: employee?.employeeTypeId ?? null,
          to: null
        });
        if (refused) return { refused };
      }
      return removeFromCompany(tx, role, deactivation);
    });
  } catch (cause) {
    return deactivationFailed(cause, "Failed to deactivate a user", {
      role,
      userId,
      companyId
    });
  }

  if ("refused" in outcome) return Result.err(outcome.refused);

  logRoleChange({
    actor: actorId,
    targetUserId: userId,
    companyId,
    beforeRole: role,
    afterRole: null,
    // An employee's access is their own grants; a portal account's, its keys.
    ...(role === "employee"
      ? { grantsBefore: outcome.grants, grantsAfter: [] }
      : { before: outcome.before, after: outcome.after }),
    ip,
    reason: "deactivate"
  });

  await clearClaims([userId]);
  // The key lookup is cached for 30 seconds; drop it so the keys stop now.
  await Promise.all(outcome.keyHashes.map(bustApiKeyCache));

  return Result.ok({ message: `Successfully deactivated ${role}` });
}

/**
 * Deactivate an employee in the company. `db` is the caller's own Kysely
 * handle: `ctx.asSystem.pg` in a service function. Keeps "employeeJob": it is
 * org placement, grants no access, and no re-invite can rebuild it.
 */
export const deactivateEmployee = (
  db: Kysely<KyselyDatabase>,
  deactivation: Deactivation
) => deactivateAs("employee", db, deactivation);

/** Remove a customer portal account; the create*Account rollbacks call it directly. */
export const deactivateCustomer = (
  db: Kysely<KyselyDatabase>,
  deactivation: Deactivation
) => deactivateAs("customer", db, deactivation);

/** Remove a supplier portal account; the create*Account rollbacks call it directly. */
export const deactivateSupplier = (
  db: Kysely<KyselyDatabase>,
  deactivation: Deactivation
) => deactivateAs("supplier", db, deactivation);

/**
 * Deactivate the user as whatever they are in the company, or as their
 * pending invite there says, then revoke their open invites to it. `db` is
 * `ctx.asSystem.pg` in a service function.
 */
export async function deactivateUser(
  db: Kysely<KyselyDatabase>,
  deactivation: Deactivation
): Promise<DeactivationResult> {
  const { userId, companyId } = deactivation;
  let user: { email: string; role: CompanyRole | null } | undefined;
  try {
    user = await db
      .selectFrom("user")
      .leftJoin("userToCompany", (join) =>
        join
          .onRef("userToCompany.userId", "=", "user.id")
          .on("userToCompany.companyId", "=", companyId)
      )
      .leftJoin("invite", (join) =>
        join
          .onRef("invite.email", "=", "user.email")
          .on("invite.companyId", "=", companyId)
      )
      // No membership: a pending invite, or already deactivated.
      .select((eb) => [
        "user.email",
        eb.fn.coalesce("userToCompany.role", "invite.role").as("role")
      ])
      .where("user.id", "=", userId)
      .executeTakeFirst();
  } catch (cause) {
    return deactivationFailed(cause, "Failed to get user", {
      userId,
      companyId
    });
  }
  if (!user) {
    return deactivationFailed(null, "Failed to get user", {
      userId,
      companyId
    });
  }
  if (!user.role) return Result.ok({ message: "User already deactivated" });

  const result = await deactivateAs(user.role, db, deactivation);

  // Mark any invite for this user/company as revoked so the link cannot be
  // redeemed and the UI no longer surfaces resend/revoke actions on it.
  if (result.isOk()) {
    await db
      .updateTable("invite")
      .set({ revokedAt: new Date().toISOString() })
      .where("email", "=", user.email)
      .where("companyId", "=", companyId)
      .where("revokedAt", "is", null)
      .execute();
  }

  return result;
}
