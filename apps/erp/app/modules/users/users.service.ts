// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type ErrorCategory,
  type ServiceContext
} from "@carbon/api/service-fn.server";
import {
  CarbonEdition,
  CONTROLLED_ENVIRONMENT,
  ITAR_RIDER_SHA256,
  ITAR_RIDER_VERSION
} from "@carbon/auth";
import { deleteAuthAccount } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import {
  clearClaims,
  deactivateCustomer,
  deactivateEmployee,
  deactivateSupplier,
  deactivateUser,
  getUserClaims
} from "@carbon/auth/users.server";
import type { Database } from "@carbon/database";
import { fetchAllFromTable } from "@carbon/database";
import {
  type AccessSubjectType,
  actionsGained,
  type Grant,
  holdsGate,
  isAdminType,
  type Level,
  levelOf,
  levelReaches,
  MODULES,
  type ModuleEnum,
  PAGES,
  type PageId,
  type PortalKey,
  Permissions
} from "@carbon/database/access";
import {
  accessVersion,
  accessVersionExtra,
  readCompanyGrants,
  readGrants,
  subjectTypeOfRow
} from "@carbon/database/access-write";
import {
  type Kysely,
  type KyselyDatabase,
  withTransaction
} from "@carbon/database/client";
import { Result } from "@carbon/database/postgrest";
import { InviteEmail } from "@carbon/documents/email";
import { isCompanyAdmin } from "@carbon/ee/approvals.server";
import { insertAuditLogEntries } from "@carbon/ee/audit.server";
import { accessSubject, subjectGates } from "@carbon/ee/permission-grants";
import {
  type AccessChange,
  bulkEditPeople,
  type PersonAccessResult,
  saveEmployeeType,
  writeAccessGrants,
  writePeopleAccess
} from "@carbon/ee/permissions.server";
import { getScimOwnedFields } from "@carbon/ee/scim.server";
import {
  emailDomain,
  getSsoAwareInviteLink,
  getSsoConnection,
  getSsoConnectionByDomain,
  isSsoEnabled,
  mergeInvitePermissions,
  seedSsoIdentityForUser,
  uncoveredSsoDomainError
} from "@carbon/ee/sso.server";
import {
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  refusal,
  RuleError,
  type ServiceError,
  UnavailableError,
  ValidationError
} from "@carbon/errors";
import { batchTrigger, trigger } from "@carbon/jobs";
import type {
  TableBulkActionResult,
  TableJobContext
} from "@carbon/jobs/inngest";
import { redis } from "@carbon/kv";
import { getLogger } from "@carbon/logger";
import {
  isNotificationTopic,
  type NotificationPreferenceChannel,
  notificationPreferenceCompanyId
} from "@carbon/notifications";
import { updateSubscriptionQuantityForCompany } from "@carbon/stripe/stripe.server";
import {
  chunkArray,
  indexBy,
  indexByMapped,
  pluckUnique
} from "@carbon/utils/arrays";
import { CONSOLE_OPERATOR_EMAIL_DOMAIN } from "@carbon/utils/const";
import { datetime } from "@carbon/utils/datetime";
import { getClientIp } from "@carbon/utils/headers";
import { requireAffected } from "@carbon/utils/require-affected";
import { isOwnSignaturePath, SIGNATURES_BUCKET } from "@carbon/utils/signature";
import { Edition } from "@carbon/utils/types";
import { now, parseAbsolute } from "@internationalized/date";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { nanoid } from "nanoid";
import { render } from "react-email";
import type { z } from "zod";
import { insertEmployeeJob } from "~/modules/people/people.service";
import { getSupplierContact } from "~/modules/purchasing/purchasing.service";
import { getCustomerContact } from "~/modules/sales/sales.service";
import type { EmployeeInsert, InviteInsert, User } from "~/modules/users/types";
import {
  type BulkUserAction,
  canBulkActOnUser,
  employeeAccountCreateGate,
  isConsoleOperatorOf,
  type editPermissionsParams,
  type modulePreferencesValidator,
  nonOperatorPinResetPermission,
  type resetToRoleParams
} from "~/modules/users/users.models";
import type { GenericQueryFilters, Paging } from "~/utils/query";
import { LIST_COUNT, listCount, setGenericQueryFilters } from "~/utils/query";
import { sanitize } from "~/utils/supabase";
import type { TableJobClaims } from "~/utils/table-jobs";
import { problemLines } from "~/utils/table-jobs-helpers.server";
import type { UserSelectGroupMembers } from "./types";

const logger = getLogger("erp", "users");

/**
 * The ITAR gate: does a valid, unexpired entity Rider acceptance exist for this
 * company, and a valid user attestation for this user? Both are required before
 * a person can enter a controlled environment.
 */
export async function getItarCertificationStatus(
  client: SupabaseClient<Database>,
  companyId: string,
  userId: string
): Promise<{ entityCertified: boolean; userCertified: boolean }> {
  const now = datetime.timestamp();

  const [entity, user] = await Promise.all([
    client
      .from("itarCertification")
      .select("id")
      .eq("companyId", companyId)
      .eq("type", "entity")
      .gt("expiresAt", now)
      .limit(1)
      .maybeSingle(),
    client
      .from("itarCertification")
      .select("id")
      .eq("companyId", companyId)
      .eq("type", "user")
      .eq("userId", userId)
      .gt("expiresAt", now)
      .limit(1)
      .maybeSingle()
  ]);

  return {
    entityCertified: Boolean(entity.data),
    userCertified: Boolean(user.data)
  };
}

/**
 * The company's latest entity Rider acceptance, or null when nobody has accepted
 * one yet. Returned regardless of expiry so the compliance report can tell
 * "expired, needs re-acceptance" from "never accepted" — the gate blocks on both,
 * but they are different findings to an auditor.
 *
 * Carbon staff never appear here: the Rider binds the customer's own
 * organization, so only the customer's admin can produce this row.
 */
export async function getItarEntityCertification(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("itarCertification")
    .select(
      "userId, fullLegalName, title, complianceContact, docVersion, certifiedAt, expiresAt"
    )
    .eq("companyId", companyId)
    .eq("type", "entity")
    .order("certifiedAt", { ascending: false })
    .limit(1)
    .maybeSingle();
}

/**
 * Compliance report source: every active employee with their latest ITAR
 * certification (version / date / expiry). Both reads page past the 1000-row
 * Supabase limit via `fetchAllFromTable` so tenants above 1000 employees (or
 * certifications) don't silently lose rows; certs are already company-scoped, so
 * we fetch them all and group in memory rather than passing an unbounded `userId`
 * array to `.in()`. Last login is layered on in the route from the Auth admin API.
 */
export async function getItarCertificationReport(
  client: SupabaseClient<Database>,
  companyId: string
) {
  const employees = await fetchAllFromTable<{
    id: string | null;
    name: string | null;
    email: string | null;
  }>(client, "employees", "id, name, email", (query) =>
    query.eq("companyId", companyId)
  );

  if (employees.error || !employees.data) {
    return { data: null, error: employees.error };
  }

  const certs = await fetchAllFromTable<{
    userId: string | null;
    docVersion: string;
    certifiedAt: string;
    expiresAt: string;
  }>(
    client,
    "itarCertification",
    "userId, docVersion, certifiedAt, expiresAt",
    (query) =>
      query
        .eq("companyId", companyId)
        .eq("type", "user")
        .order("certifiedAt", { ascending: false })
  );

  if (certs.error) {
    return { data: null, error: certs.error };
  }

  // First row per user is the latest (ordered desc above).
  const latestByUser = new Map<
    string,
    { docVersion: string; certifiedAt: string; expiresAt: string }
  >();
  for (const cert of certs.data ?? []) {
    if (cert.userId && !latestByUser.has(cert.userId)) {
      latestByUser.set(cert.userId, {
        docVersion: cert.docVersion,
        certifiedAt: cert.certifiedAt,
        expiresAt: cert.expiresAt
      });
    }
  }

  const data = employees.data.map((employee) => {
    const cert = employee.id ? latestByUser.get(employee.id) : undefined;
    return {
      id: employee.id,
      name: employee.name,
      email: employee.email,
      certVersion: cert?.docVersion ?? null,
      certifiedAt: cert?.certifiedAt ?? null,
      expiresAt: cert?.expiresAt ?? null
    };
  });

  return { data, error: null };
}

export async function deleteGroup(
  client: SupabaseClient<Database>,
  groupId: string
) {
  return requireAffected(
    client.from("group").delete().eq("id", groupId).select("id")
  );
}

export async function getCompaniesForUser(
  client: SupabaseClient<Database>,
  userId: string
) {
  const { data, error } = await client
    .from("userToCompany")
    .select("companyId")
    .eq("userId", userId);

  if (error) {
    logger.error("Failed to get companies for user", { userId, error });
    return [];
  }

  return data?.map((row) => row.companyId) ?? [];
}

export async function getCustomers(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
  }
) {
  // TODO: this breaks on customerType filters -- convert to view
  let query = client
    .from("customerAccount")
    .select(
      `active, user!inner(id, fullName, firstName, lastName, email, avatarUrl),
      customer!inner(name, customerType!left(name))`,
      { count: LIST_COUNT }
    )
    .eq("companyId", companyId);

  if (args.search) {
    query = query.ilike("user.fullName", `%${args.search}%`);
  }

  query = setGenericQueryFilters(query, args, [
    { column: "user(lastName)", ascending: true }
  ]);
  return query;
}

export async function getEmployee(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("employees")
    .select("*")
    .eq("id", id)
    .eq("companyId", companyId)
    .single();
}

/**
 * Pending only (mirrors the 'Invited' condition in the `employees` view): counting
 * accepted invites would leave a deactivated employee with no way to be re-invited.
 */
export async function getUnrevokedInviteEmails(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("invite")
    .select("email")
    .eq("companyId", companyId)
    .is("acceptedAt", null)
    .is("revokedAt", null);
}

/**
 * User ids in this company with a verified authenticator.
 *
 * One RPC rather than a per-row lookup: TOTP factors live in Supabase's
 * `auth.mfa_factors`, so the alternative is an admin-API call per employee —
 * an N+1 that degrades with headcount.
 */
export async function getUsersWithVerifiedMfa(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client.rpc("users_with_verified_mfa", { company_id: companyId });
}

export const EMPLOYEES_PAGING: Paging = {
  defaultSorts: [{ column: "lastName", ascending: true }]
};

export async function getEmployees(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
  }
) {
  let query = client
    .from("employees")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  // Default to Active + Invited so pending invites surface alongside live
  // users. Previously-deactivated users stay hidden. The explicit status
  // filter (Active / Invited / Inactive) overrides this default when the
  // user picks a value from the dropdown.
  const hasStatusFilter = args.filters?.some((f) => f.column === "status");
  if (!hasStatusFilter) {
    query = query.in("status", ["Active", "Invited"]);
  }

  query = setGenericQueryFilters(query, args, EMPLOYEES_PAGING);
  return query;
}

export const CONSOLE_OPERATORS_PAGING: Paging = {
  defaultSorts: [{ column: "lastName", ascending: true }]
};

/**
 * Gets console operators — users with @console.internal emails.
 * Uses the employees view (which joins user + employee) and filters
 * by the synthetic email pattern since there's no FK from employee to user
 * for PostgREST to use directly.
 *
 * TODO: After running db:generate, replace email pattern filter with
 * .eq("isConsoleOperator", true) once the column is in the employees view.
 */
export async function getConsoleOperators(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
  }
) {
  let query = client
    .from("employees")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId)
    .like("email", `%${CONSOLE_OPERATOR_EMAIL_DOMAIN}`);

  if (args.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  query = setGenericQueryFilters(query, args, CONSOLE_OPERATORS_PAGING);
  return query;
}

export async function getEmployeeType(
  client: SupabaseClient<Database>,
  employeeTypeId: string
) {
  return client
    .from("employeeType")
    .select("*")
    .eq("id", employeeTypeId)
    .single();
}

export const EMPLOYEE_TYPES_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getEmployeeTypes(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("employeeType")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, EMPLOYEE_TYPES_PAGING);
  }

  return query;
}

export async function getInvitable(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("employeesAcrossCompanies")
    .select("*")
    .eq("active", true)
    .not("companyId", "cs", `{"${companyId}"}`)
    .order("lastName");
}

/**
 * The modules a grant can hold: those with pages (`MODULES`), by name. The
 * `module` enum also names modules with no pages (Items, Messaging, Printing),
 * which no grant holds, so they are left out.
 */
export function getModules(): { name: ModuleEnum }[] {
  return MODULES.map((module) => ({ name: module.enum })).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
}

export async function getGroup(
  client: SupabaseClient<Database>,
  groupId: string
) {
  return client.from("group").select("id, name").eq("id", groupId).single();
}

export async function getGroupMembers(
  client: SupabaseClient<Database>,
  groupId: string
) {
  return client
    .from("groupMembers")
    .select("name, groupId, memberGroupId, memberUserId")
    .eq("groupId", groupId);
}

export async function getGroups(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .rpc("groups_query", { _name: args?.search ?? "" })
    .eq("companyId", companyId);

  if (args) query = setGenericQueryFilters(query, args);

  return query;
}

export async function getGroupEmails(
  client: SupabaseClient<Database>,
  groupIds: string[]
): Promise<string[]> {
  if (!groupIds || groupIds.length === 0) return [];

  const userIdsResult = (await client.rpc("users_for_groups", {
    groups: groupIds
  })) as { data: string[]; error: unknown };

  if (userIdsResult.error || !Array.isArray(userIdsResult.data)) return [];

  return getUserEmails(client, userIdsResult.data);
}

export async function getUserSelectGroups(
  client: SupabaseClient<Database>,
  companyId: string,
  args: { type?: string; search?: string; limit: number; offset: number }
) {
  return client.rpc("get_user_select_groups", {
    p_company_id: companyId,
    p_limit: args.limit,
    p_offset: args.offset,
    ...(args.type ? { p_type: args.type } : {}),
    ...(args.search ? { p_search: args.search } : {})
  });
}

export async function getUserSelectGroupMembers(
  client: SupabaseClient<Database>,
  companyId: string,
  groupId: string
): Promise<{
  data: UserSelectGroupMembers | null;
  error: PostgrestError | null;
}> {
  const result = await client.rpc("get_user_select_group_members", {
    p_company_id: companyId,
    p_group_id: groupId
  });
  return {
    data: result.data as unknown as UserSelectGroupMembers | null,
    error: result.error
  };
}

export async function searchUsersForSelect(
  client: SupabaseClient<Database>,
  companyId: string,
  args: {
    q: string;
    type?: string;
    excludeSelf?: boolean;
    allowedIds?: string[];
    userId: string;
  }
) {
  // Search exactly the population the user-select tree can reach: active
  // users who are members of this company's groups (the groupMembers view
  // joins active users only — same visibility rule as expanding a group),
  // filtered by the same type flags as get_user_select_groups. Rows repeat
  // per group membership — the caller dedupes by memberUserId.
  let query = client
    .from("groupMembers")
    .select("memberUserId, user")
    .eq("companyId", companyId)
    .not("memberUserId", "is", null)
    .ilike("user->>fullName", `%${args.q}%`)
    .limit(100);

  if (args.type === "customer") {
    query = query.or("isCustomerTypeGroup.eq.true,isCustomerOrgGroup.eq.true");
  } else if (args.type === "supplier") {
    query = query.or("isSupplierTypeGroup.eq.true,isSupplierOrgGroup.eq.true");
  } else {
    query = query
      .eq("isCustomerTypeGroup", false)
      .eq("isCustomerOrgGroup", false)
      .eq("isSupplierTypeGroup", false)
      .eq("isSupplierOrgGroup", false);
  }

  if (args.excludeSelf) {
    query = query.neq("memberUserId", args.userId);
  }

  if (args.allowedIds && args.allowedIds.length > 0) {
    query = query.in("memberUserId", args.allowedIds);
  }

  return query;
}

export async function resolveUserSelectIds(
  client: SupabaseClient<Database>,
  companyId: string,
  ids: string[]
) {
  const [users, groups] = await Promise.all([
    client
      .from("user")
      .select("id, firstName, lastName, fullName, email, avatarUrl")
      .in("id", ids),
    client
      .from("group")
      .select("id, name")
      .in("id", ids)
      .eq("companyId", companyId)
      .eq("isIdentityGroup", false)
  ]);
  return { users, groups };
}

export async function getSuppliers(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
  }
) {
  // TODO: this breaks on supplierType filters -- convert to view
  let query = client
    .from("supplierAccount")
    .select(
      `active, user!inner(id, fullName, firstName, lastName, email, avatarUrl),
      supplier!inner(name, supplierType!left(name))`,
      { count: LIST_COUNT }
    )
    .eq("companyId", companyId);

  if (args.search) {
    query = query.ilike("user.fullName", `%${args.search}%`);
  }

  query = setGenericQueryFilters(query, args, [
    { column: "user(lastName)", ascending: true }
  ]);
  return query;
}

export async function getUsers(client: SupabaseClient<Database>) {
  return fetchAllFromTable<{
    id: string;
    firstName: string;
    lastName: string;
    fullName: string;
    email: string;
    avatarUrl: string | null;
  }>(
    client,
    "user",
    "id, firstName, lastName, fullName, email, avatarUrl",
    (query) => query.eq("active", true).order("lastName")
  );
}

export async function getUserEmails(
  client: SupabaseClient<Database>,
  userIds: string[]
): Promise<string[]> {
  if (!userIds || userIds.length === 0) return [];

  const result = await client
    .from("user")
    .select("email")
    .in("id", userIds)
    .eq("active", true);

  if (result.error || !result.data) return [];

  return result.data
    .map((u) => u.email)
    .filter((email): email is string => !!email);
}

/** A group's members from the form's `user_<id>` / `group_<id>` selections, each once. */
export function groupMembersOf(selections: string[]) {
  const userIds = new Set<string>();
  const groupIds = new Set<string>();
  for (const selection of selections) {
    if (selection.startsWith("user_")) userIds.add(selection.slice(5));
    else if (selection.startsWith("group_")) groupIds.add(selection.slice(6));
  }
  return { userIds: [...userIds], groupIds: [...groupIds] };
}

export type GroupMembers = ReturnType<typeof groupMembersOf>;

/**
 * Members are written with the service role, and `membership` keys them on
 * the global `user` and `group` ids: each must be a group of the company, or
 * a user with any tie to it (`refuseUnlessCompanyUsers`): a membership, an
 * employee, customer or supplier account, or an invite here. That takes a
 * deactivated employee, whose employee record stays, and a person whose
 * invite is pending, revoked or accepted. A group is never its own member.
 */
export async function refuseForeignGroupMembers(
  ctx: ServiceContext,
  members: GroupMembers,
  groupId?: string
): Promise<ServiceError | null> {
  if (groupId && members.groupIds.includes(groupId)) {
    return new ValidationError({
      message: "A group cannot be a member of itself"
    });
  }
  if (members.userIds.length > 0) {
    const outside = await refuseUnlessCompanyUsers(ctx, members.userIds);
    if (outside) return outside;
  }
  for (const chunk of chunkArray(members.groupIds, 100)) {
    const groups = await ctx.asSystem.supabase
      .from("group")
      .select("id")
      .eq("companyId", ctx.company.id)
      .in("id", chunk);
    if (groups.error) {
      return new InternalError({
        message: "Failed to read the groups",
        cause: groups.error
      });
    }
    if (groups.data.length !== chunk.length) {
      return new NotFoundError({ message: "Group not found" });
    }
  }
  return null;
}

function membershipRows(groupId: string, members: GroupMembers) {
  return [
    ...members.groupIds.map((memberGroupId) => ({
      groupId,
      memberGroupId,
      memberUserId: null
    })),
    ...members.userIds.map((memberUserId) => ({
      groupId,
      memberGroupId: null,
      memberUserId
    }))
  ];
}

/** A new group and its members, in one transaction. Returns the group's id. */
export async function insertGroupWithMembers(
  db: Kysely<KyselyDatabase>,
  group: { name: string; companyId: string; members: GroupMembers }
) {
  return withTransaction(db, async (trx) => {
    const created = await trx
      .insertInto("group")
      .values({ name: group.name, companyId: group.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    const rows = membershipRows(created.id, group.members);
    if (rows.length > 0) {
      await trx.insertInto("membership").values(rows).execute();
    }
    return created.id;
  });
}

/**
 * Renames a group and replaces its members, in one transaction. False when
 * the group is not the company's.
 */
export async function replaceGroup(
  db: Kysely<KyselyDatabase>,
  group: { id: string; name: string; companyId: string; members: GroupMembers }
) {
  return withTransaction(db, async (trx) => {
    const renamed = await trx
      .updateTable("group")
      .set({ name: group.name, updatedAt: datetime.timestamp() })
      .where("id", "=", group.id)
      .where("companyId", "=", group.companyId)
      .returning("id")
      .executeTakeFirst();
    if (!renamed) return false;

    // `membership` has no companyId: the subquery is its company scope.
    await trx
      .deleteFrom("membership")
      .where(
        "groupId",
        "in",
        trx
          .selectFrom("group")
          .select("id")
          .where("id", "=", group.id)
          .where("companyId", "=", group.companyId)
      )
      .execute();
    const rows = membershipRows(group.id, group.members);
    if (rows.length > 0) {
      await trx.insertInto("membership").values(rows).execute();
    }
    return true;
  });
}
/**
 * Controlled environments (ITAR) expire invites 7 days after creation. Computed
 * at read time — no `expiresAt` column. Resend resets `createdAt`, restarting
 * the window. Enforced only when CONTROLLED_ENVIRONMENT is on.
 */
export const INVITE_EXPIRY_DAYS = 7;

export function isControlledInviteExpired(createdAt: string): boolean {
  if (!CONTROLLED_ENVIRONMENT) return false;
  const expiresAt = parseAbsolute(createdAt, "UTC").add({
    days: INVITE_EXPIRY_DAYS
  });
  return expiresAt.compare(now("UTC")) < 0;
}

/**
 * Once a company has an active SSO connection, employee invites must stay on
 * its covered domains — an uncovered invite would silently bypass the IdP via
 * magic-link auth. Customer/supplier invites are external by nature and are
 * not constrained. Scoped to THIS company's connection: a domain covered by
 * another company's connection is neither required nor blocked here.
 * Returns the refusal message for the email field, or null when the invite
 * may proceed. A failed connection read refuses (fail closed) rather than
 * guessing.
 */
/**
 * Refuses an invite to an email outside the company's single sign-on
 * domains (a `rule` refusal: the email is wrong), or when the domains cannot
 * be read (`unavailable`: try again). Null without SSO.
 */
export async function refuseEmailOutsideSso(
  ctx: ServiceContext,
  email: string
): Promise<(RuleError | UnavailableError) | null> {
  const companyId = ctx.company.id;
  const connection = await getSsoConnection(ctx.asSystem.supabase, companyId);
  if (connection.error) {
    logger.error("Failed to read SSO connection for invite check", {
      companyId,
      error: connection.error
    });
    return new UnavailableError({
      message:
        "Could not verify the company's single sign-on configuration. Try again."
    });
  }
  if (!connection.data) return null;
  const refusal = uncoveredSsoDomainError(connection.data.domains ?? [], email);
  return refusal ? new RuleError({ message: refusal }) : null;
}

/**
 * Accepts an invite and records it: an audit entry (with the request's IP and
 * user agent when `request` is given) and, on Cloud, the seat count. The invite
 * page and /callback both accept through here.
 */
export async function acceptInvite(
  serviceRole: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  code: string,
  email?: string,
  request?: Request
) {
  const invite = await serviceRole
    .from("invite")
    .select("*")
    .eq("code", code)
    .is("acceptedAt", null)
    .is("revokedAt", null)
    .single();

  if (invite.error) return invite;

  if (isControlledInviteExpired(invite.data.createdAt)) {
    return {
      data: null,
      error: {
        message:
          "This invite has expired. Please request a new invite to continue."
      }
    };
  }

  // GoTrue stores auth emails lower-cased, while an invite keeps the address
  // as it was typed, so compare the normalized forms.
  if (
    email &&
    invite.data.email.trim().toLowerCase() !== email.trim().toLowerCase()
  ) {
    return {
      data: null,
      error: {
        code: "email_mismatch" as const,
        message:
          "Invite code does not match email. Please logout and try again."
      }
    };
  }

  const user = await getUserByEmail(invite.data.email);
  if (user.error) return user;

  if (!["employee", "customer", "supplier"].includes(invite.data.role)) {
    return {
      data: null,
      error: {
        message: "Invalid invite role"
      }
    };
  }

  const userId = user.data.id;
  const { companyId, role } = invite.data;

  // Account activation, company membership, the permission merge and the
  // acceptedAt stamp are one unit of work. They used to run as three
  // concurrent writes followed by a compensating rollbackInvite, which could
  // not undo what it had not yet written and silently mismatched the
  // customer/supplier account keys. A transaction removes the half-states
  // instead of trying to repair them: nothing is visible unless all of it
  // commits. Mirrors migrateUserToSso, the SSO path that has to finish the
  // same work.
  try {
    const acceptedInvite = await db.transaction().execute(async (trx) => {
      switch (role) {
        case "employee": {
          // Deactivation dropped this membership and the trigger that seeds it
          // only fires on INSERT, so reactivation has to restore it. Done before
          // the active flip and inside the transaction: an employee is never
          // visible as active while outside their employee type's group.
          const employee = await trx
            .selectFrom("employee")
            .select(["id", "employeeTypeId"])
            .where("id", "=", userId)
            .where("companyId", "=", companyId)
            .executeTakeFirst();

          if (!employee) {
            throw new Error(
              `Employee record not found for user ${userId} in company ${companyId}. The record may have been deleted during deactivation.`
            );
          }

          if (employee.employeeTypeId) {
            await trx
              .insertInto("membership")
              .values({
                groupId: employee.employeeTypeId,
                memberUserId: userId
              })
              .onConflict((oc) =>
                oc.columns(["groupId", "memberUserId"]).doNothing()
              )
              .execute();
          }

          await trx
            .updateTable("employee")
            .set({ active: true })
            .where("id", "=", userId)
            .where("companyId", "=", companyId)
            .execute();
          break;
        }
        case "customer": {
          const customerAccount = await trx
            .updateTable("customerAccount")
            .set({ active: true })
            .where("id", "=", userId)
            .where("companyId", "=", companyId)
            .returning("id")
            .executeTakeFirst();

          if (!customerAccount) {
            throw new Error(
              `Customer account not found for user ${userId} in company ${companyId}. The account may have been deleted during deactivation.`
            );
          }
          break;
        }
        case "supplier": {
          const supplierAccount = await trx
            .updateTable("supplierAccount")
            .set({ active: true })
            .where("id", "=", userId)
            .where("companyId", "=", companyId)
            .returning("id")
            .executeTakeFirst();

          if (!supplierAccount) {
            throw new Error(
              `Supplier account not found for user ${userId} in company ${companyId}. The account may have been deleted during deactivation.`
            );
          }
          break;
        }
        default: {
          // A new "role" enum value fails typecheck here until it is handled,
          // instead of being activated as a supplier.
          const unhandled: never = role;
          throw new Error(`Invalid invite role: ${unhandled}`);
        }
      }

      await trx
        .insertInto("userToCompany")
        .values({ userId, companyId, role })
        .onConflict((oc) => oc.columns(["userId", "companyId"]).doNothing())
        .execute();

      // Serialize on the user row before the read-merge-write below. The
      // userPermission lock alone holds nothing while that row is absent, so
      // two first acceptances for this user in different companies could both
      // merge from {} and the later upsert would drop the earlier grant.
      // NO KEY UPDATE, not UPDATE: foreign-key checks from rows that reference
      // the user (createdBy and the like) are not blocked.
      await trx
        .selectFrom("user")
        .select("id")
        .where("id", "=", userId)
        .forNoKeyUpdate()
        .executeTakeFirstOrThrow();

      // setUserPermissions semantics, but under a row lock so two concurrent
      // grants cannot lose one another's writes.
      const currentPermission = await trx
        .selectFrom("userPermission")
        .select("permissions")
        .where("id", "=", userId)
        .forUpdate()
        .executeTakeFirst();

      const mergedPermissions = JSON.stringify(
        mergeInvitePermissions(
          (currentPermission?.permissions ?? {}) as Record<string, string[]>,
          (invite.data.permissions ?? {}) as Record<string, string[]>
        )
      );

      await trx
        .insertInto("userPermission")
        .values({ id: userId, permissions: mergedPermissions })
        .onConflict((oc) =>
          oc.column("id").doUpdateSet({ permissions: mergedPermissions })
        )
        .execute();

      // Guarded so a concurrent acceptance can never apply twice, and so a
      // revoke that committed after the lookup above still wins.
      const accepted = await trx
        .updateTable("invite")
        .set({ acceptedAt: datetime.timestamp() })
        .where("code", "=", code)
        .where("companyId", "=", companyId)
        .where("acceptedAt", "is", null)
        .where("revokedAt", "is", null)
        .returningAll()
        .executeTakeFirst();

      if (!accepted) {
        throw new Error(
          "This invite has already been accepted or was revoked."
        );
      }

      return accepted;
    });

    // Post-commit and failure-tolerant: the grants just written are cached by
    // authorize, so a stale entry would outlive the acceptance.
    try {
      await clearClaims([userId]);
    } catch (err) {
      logger.error(
        "Failed to invalidate permission cache after invite accept",
        { error: err, userId }
      );
    }

    // Best-effort audit of the acceptance, with request metadata.
    try {
      await insertAuditLogEntries(serviceRole, companyId, [
        {
          tableName: "invite",
          entityType: "invite",
          entityId: acceptedInvite.id,
          recordId: acceptedInvite.id,
          operation: "UPDATE",
          actorId: null,
          diff: { acceptedAt: { old: null, new: acceptedInvite.acceptedAt } },
          metadata: {
            ipAddress: request
              ? (getClientIp(request) ?? undefined)
              : undefined,
            userAgent: request?.headers.get("user-agent") ?? undefined
          }
        }
      ]);
    } catch (err) {
      logger.error("Audit write skipped for an accepted invite", {
        error: err
      });
    }

    // The invite is accepted by now: a billing failure must not report it as
    // not accepted.
    if (CarbonEdition === Edition.Cloud) {
      try {
        await updateSubscriptionQuantityForCompany(companyId);
      } catch (err) {
        logger.error("Failed to update seats after invite accept", {
          error: err,
          companyId
        });
      }
    }

    return { data: acceptedInvite, error: null };
  } catch (err) {
    logger.error("Failed to accept invite", { error: err, userId, companyId });
    return {
      data: null,
      error: {
        message: err instanceof Error ? err.message : "Failed to accept invite"
      }
    };
  }
}

export async function addUserToCompany(
  client: SupabaseClient<Database>,
  userToCompany: {
    userId: string;
    companyId: string;
    role: "employee" | "customer" | "supplier";
  }
) {
  return client.from("userToCompany").insert(userToCompany);
}

/**
 * Pre-seed a SAML SSO identity for a newly-created auth user when their email
 * domain already has a verified SSO connection — so their first SAML sign-in
 * links to this account instead of being rejected by GOTRUE_DISABLE_SIGNUP.
 * (Existing users on a domain are handled by the backfill in verifySsoDomain.)
 *
 * Best-effort: a failure is logged, never thrown — account creation must not
 * fail because seeding failed, and the domain-verify backfill is a fallback.
 * Rollback-safe: identities cascade-delete with auth.users, so a later insert
 * failure that deletes the auth account also removes this row. Self-gates on
 * isSsoEnabled(); off-Enterprise it does not query.
 */
async function seedSsoIdentityForNewUser(
  serviceRole: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  { userId, email }: { userId: string; email: string }
): Promise<void> {
  if (!isSsoEnabled()) return;
  const domain = emailDomain(email);
  if (!domain) return;

  const connection = await getSsoConnectionByDomain(serviceRole, domain);
  if (connection.error || !connection.data) return;

  const seed = await seedSsoIdentityForUser(db, {
    userId,
    email,
    providerId: connection.data.providerId
  });
  if (seed.error) {
    logger.error("Failed to pre-seed SSO identity for new user", {
      userId,
      domain,
      error: seed.error
    });
  }
}

export async function createCustomerAccount(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  {
    id,
    customerId,
    companyId,
    createdBy
  }: {
    id: string;
    customerId: string;
    companyId: string;
    createdBy: string;
  }
): Promise<
  | { success: false; message: string }
  | { success: true; code: string; userId: string; email: string }
> {
  // Both ids come from the form: the contact must be this company's and hang
  // off the customer the account is being created for, or the account (and the
  // contact's userId write below) would point at another tenant's rows.
  const customerContact = await getCustomerContact(client, id, companyId);
  if (
    customerContact.error ||
    customerContact.data === null ||
    customerContact.data.customerId !== customerId ||
    customerContact.data.contact === null ||
    !customerContact.data.contact.email
  ) {
    logger.error("Failed to get customer contact for the company", {
      companyId,
      customerContactId: id,
      customerId,
      error: customerContact.error
    });
    return { success: false, message: "Failed to get customer contact" };
  }

  const { email, firstName, lastName } = customerContact.data.contact;

  const permissions = makeCustomerPermissions(companyId);
  const serviceRole = getCarbonServiceRole();
  const user = await getUserByEmail(email);
  let userId = "";
  let isNewUser = false;

  if (user.data) {
    userId = user.data.id;
    if (!(await authIdentityExists(userId))) {
      return {
        success: false,
        message:
          "This user's auth account no longer exists. Contact support before re-adding."
      };
    }
  } else {
    isNewUser = true;
    const resolvedId = await resolveAuthUserId(email);
    if (!resolvedId) {
      return { success: false, message: "Failed to create auth account" };
    }
    userId = resolvedId;

    const createCarbonUser = await createUser(serviceRole, {
      id: userId,
      email: email.toLowerCase(),
      firstName: firstName ?? "",
      lastName: lastName ?? "",
      avatarUrl: null
    });

    if (createCarbonUser.error) {
      await deleteAuthAccount(serviceRole, userId);
      return { success: false, message: createCarbonUser.error.message };
    }

    await seedSsoIdentityForNewUser(serviceRole, db, { userId, email });
  }

  const code = crypto.randomUUID();
  const [contactUpdate, customerAccountInsert, inviteInsert] =
    await Promise.all([
      requireAffected(
        client
          .from("customerContact")
          .update({ userId })
          .eq("id", id)
          .select("id")
      ),
      insertCustomerAccount(client, {
        id: userId,
        customerId,
        companyId
      }),
      insertInvite(serviceRole, {
        role: "customer",
        permissions,
        email,
        companyId,
        createdBy,
        code
      })
    ]);

  if (contactUpdate.error) {
    if (isNewUser) {
      await deleteAuthAccount(serviceRole, userId);
    } else {
      await deactivateCustomer(db, { userId, companyId });
    }
    return { success: false, message: contactUpdate.error.message };
  }

  if (customerAccountInsert.error) {
    if (isNewUser) {
      await deleteAuthAccount(serviceRole, userId);
    } else {
      await deactivateCustomer(db, { userId, companyId });
    }
    return { success: false, message: customerAccountInsert.error.message };
  }

  if (inviteInsert.error) {
    if (isNewUser) {
      await deleteAuthAccount(serviceRole, userId);
    } else {
      await deactivateCustomer(db, { userId, companyId });
    }
    return { success: false, message: inviteInsert.error.message };
  }

  return { success: true, code, userId, email };
}

export async function createEmployeeAccount(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  {
    email,
    firstName,
    lastName,
    employeeType,
    locationId,
    companyId,
    createdBy,
    attestedBy,
    attestedAt
  }: {
    email: string;
    firstName: string;
    lastName: string;
    employeeType: string;
    locationId: string;
    companyId: string;
    createdBy: string;
    // ITAR (controlled environments): the inviter's 22 CFR 120.62 U.S.-person
    // attestation. Null in ordinary deployments.
    attestedBy?: string | null;
    attestedAt?: string | null;
  }
): Promise<
  | { success: false; message: string }
  | { success: true; code: string; userId: string }
> {
  // Both ids come from the invite form. The employee type's permission rows
  // carry their own company ids, so a foreign type would put another
  // company's grants into this invite; the location lands on employeeJob.
  const [ownedEmployeeType, ownedLocation] = await Promise.all([
    getCarbonServiceRole()
      .from("employeeType")
      .select("id")
      .eq("id", employeeType)
      .eq("companyId", companyId)
      .maybeSingle(),
    getCarbonServiceRole()
      .from("location")
      .select("id")
      .eq("id", locationId)
      .eq("companyId", companyId)
      .maybeSingle()
  ]);
  if (ownedEmployeeType.error || !ownedEmployeeType.data) {
    logger.error("Invite employee type is not in the company", {
      companyId,
      employeeType,
      error: ownedEmployeeType.error
    });
    return { success: false, message: "Employee type not found" };
  }
  if (ownedLocation.error || !ownedLocation.data) {
    logger.error("Invite location is not in the company", {
      companyId,
      locationId,
      error: ownedLocation.error
    });
    return { success: false, message: "Location not found" };
  }

  const serviceRole = getCarbonServiceRole();
  const user = await getUserByEmail(email);
  let userId = "";
  let isNewUser = false;
  let isReactivation = false;

  if (user.data) {
    userId = user.data.id;
    if (!(await authIdentityExists(userId))) {
      return {
        success: false,
        message:
          "This user's auth account no longer exists. Contact support before re-adding."
      };
    }

    const existingEmployee = await client
      .from("employee")
      .select("id, active")
      .eq("id", userId)
      .eq("companyId", companyId)
      .maybeSingle();

    // A failed read must not fall through to the first-time path: there the
    // invite upsert can succeed beside a failing employee insert and leave a
    // redeemable invite behind.
    if (existingEmployee.error) {
      logger.error("Failed to read the existing employee row", {
        companyId,
        userId,
        error: existingEmployee.error
      });
      return { success: false, message: existingEmployee.error.message };
    }

    // Only an *active* employee is genuinely already a member. An inactive row
    // is the residue of a deactivation or a revoked invite: deactivation keeps
    // the "employee" row (and now the "employeeJob" row too), so refusing here
    // dead-ended re-adding someone — the blocking record is also hidden by the
    // employee list's default Active/Invited filter, leaving no way to act on
    // the error. reinviteDeactivatedEmployee reuses those rows instead.
    if (existingEmployee.data?.active) {
      return {
        success: false,
        message: "This user is already an employee in this company"
      };
    }

    isReactivation = Boolean(existingEmployee.data);
  } else {
    isNewUser = true;
    const resolvedId = await resolveAuthUserId(email);
    if (!resolvedId) {
      return { success: false, message: "Failed to create auth account" };
    }
    userId = resolvedId;

    const createCarbonUser = await createUser(serviceRole, {
      id: userId,
      email: email.toLowerCase(),
      firstName,
      lastName,
      avatarUrl: null
    });

    if (createCarbonUser.error) {
      await deleteAuthAccount(serviceRole, userId);
      return { success: false, message: createCarbonUser.error.message };
    }

    await seedSsoIdentityForNewUser(serviceRole, db, { userId, email });
  }

  const code = crypto.randomUUID();
  const invite = {
    role: "employee",
    // An employee's access comes from their employee type's grants.
    permissions: {},
    email,
    companyId,
    createdBy,
    code,
    attestedBy: attestedBy ?? null,
    attestedAt: attestedAt ?? null
  } satisfies InviteInsert;

  if (isReactivation) {
    // Reusing surviving rows is an UPDATE, which RLS would gate behind Edit
    // on Accounts and Employees, so this path writes outside RLS, scoped by
    // id + companyId. It is one transaction because the three writes are only
    // correct together (see the helper), and it needs no compensation: the
    // auth user already existed, so a rollback leaves nothing behind.
    //
    // Writing outside RLS must not grant more than a first-time add, which
    // inserts under the caller's client: the INSERT policies on "employee" and
    // "employeeJob" require Accounts Edit and Employees Create. The operation
    // only requires Accounts Create, so the same two are checked here.
    const claims = await getUserClaims(createdBy, companyId).catch(
      (err: unknown) => {
        logger.error("Failed to read the inviter's permissions", {
          companyId,
          createdBy,
          error: err
        });
        return null;
      }
    );
    if (!holdsGate(claims?.permissions, employeeAccountCreateGate, companyId)) {
      logger.error("Re-adding a deactivated employee was refused", {
        companyId,
        userId,
        createdBy
      });
      return {
        success: false,
        message:
          "Re-adding a deactivated employee requires Edit on Accounts and Create on Employees"
      };
    }

    try {
      await reinviteDeactivatedEmployee(db, {
        userId,
        companyId,
        employeeTypeId: employeeType,
        locationId,
        invite
      });
    } catch (err) {
      logger.error("Failed to re-invite employee", {
        error: err,
        userId,
        companyId
      });
      return {
        success: false,
        message:
          err instanceof Error ? err.message : "Failed to re-invite employee"
      };
    }

    return { success: true, code, userId };
  }

  const [employeeInsert, jobInsert, inviteInsert] = await Promise.all([
    insertEmployee(client, {
      id: userId,
      employeeTypeId: employeeType,
      active: false,
      companyId
    }),
    insertEmployeeJob(client, {
      id: userId,
      companyId,
      locationId
    }),
    insertInvite(serviceRole, invite)
  ]);

  if (employeeInsert.error) {
    if (isNewUser) {
      await deleteAuthAccount(serviceRole, userId);
    }
    return { success: false, message: employeeInsert.error.message };
  }

  if (jobInsert.error) {
    if (isNewUser) {
      await deleteAuthAccount(serviceRole, userId);
    } else {
      await deactivateEmployee(db, { userId, companyId });
    }
    return { success: false, message: jobInsert.error.message };
  }

  if (inviteInsert.error) {
    if (isNewUser) {
      await deleteAuthAccount(serviceRole, userId);
    } else {
      await deactivateEmployee(db, { userId, companyId });
    }
    return { success: false, message: inviteInsert.error.message };
  }

  return { success: true, code, userId };
}

export async function createSupplierAccount(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  {
    id,
    supplierId,
    companyId,
    createdBy
  }: {
    id: string;
    supplierId: string;
    companyId: string;
    createdBy: string;
  }
): Promise<
  | { success: false; message: string }
  | { success: true; code: string; userId: string; email: string }
> {
  // Both ids come from the form: the contact must be this company's and hang
  // off the supplier the account is being created for, or the account (and the
  // contact's userId write below) would point at another tenant's rows.
  const supplierContact = await getSupplierContact(client, id, companyId);
  if (
    supplierContact.error ||
    supplierContact.data === null ||
    supplierContact.data.supplierId !== supplierId ||
    supplierContact.data.contact === null ||
    !supplierContact.data.contact.email
  ) {
    logger.error("Failed to get supplier contact for the company", {
      companyId,
      supplierContactId: id,
      supplierId,
      error: supplierContact.error
    });
    return { success: false, message: "Failed to get supplier contact" };
  }

  const { email, firstName, lastName } = supplierContact.data.contact;

  const permissions = makeSupplierPermissions(companyId);
  const serviceRole = getCarbonServiceRole();
  const user = await getUserByEmail(email);
  let userId = "";
  let isNewUser = false;

  if (user.data) {
    userId = user.data.id;
    if (!(await authIdentityExists(userId))) {
      return {
        success: false,
        message:
          "This user's auth account no longer exists. Contact support before re-adding."
      };
    }
  } else {
    isNewUser = true;
    const resolvedId = await resolveAuthUserId(email);
    if (!resolvedId) {
      return { success: false, message: "Failed to create auth account" };
    }
    userId = resolvedId;

    const createCarbonUser = await createUser(serviceRole, {
      id: userId,
      email: email.toLowerCase(),
      firstName: firstName ?? "",
      lastName: lastName ?? "",
      avatarUrl: null
    });

    if (createCarbonUser.error) {
      await deleteAuthAccount(serviceRole, userId);
      return { success: false, message: createCarbonUser.error.message };
    }

    await seedSsoIdentityForNewUser(serviceRole, db, { userId, email });
  }

  const code = crypto.randomUUID();
  const [contactUpdate, supplierAccountInsert, inviteInsert] =
    await Promise.all([
      requireAffected(
        client
          .from("supplierContact")
          .update({ userId })
          .eq("id", id)
          .select("id")
      ),
      insertSupplierAccount(client, {
        id: userId,
        supplierId,
        companyId
      }),
      insertInvite(serviceRole, {
        role: "supplier",
        permissions,
        email,
        companyId,
        createdBy,
        code
      })
    ]);

  if (contactUpdate.error) {
    if (isNewUser) {
      await deleteAuthAccount(serviceRole, userId);
    } else {
      await deactivateSupplier(db, { userId, companyId });
    }
    return { success: false, message: contactUpdate.error.message };
  }

  if (supplierAccountInsert.error) {
    if (isNewUser) {
      await deleteAuthAccount(serviceRole, userId);
    } else {
      await deactivateSupplier(db, { userId, companyId });
    }
    return { success: false, message: supplierAccountInsert.error.message };
  }

  if (inviteInsert.error) {
    if (isNewUser) {
      await deleteAuthAccount(serviceRole, userId);
    } else {
      await deactivateSupplier(db, { userId, companyId });
    }
    return { success: false, message: inviteInsert.error.message };
  }

  return { success: true, code, userId, email };
}

async function createUser(
  client: SupabaseClient<Database>,
  user: Omit<User, "fullName">
) {
  const { data, error } = await insertUser(client, user);

  if (error) {
    await deleteAuthAccount(client, user.id);
  }

  return { data, error };
}

export async function getClaims(
  client: SupabaseClient<Database>,
  uid: string,
  company?: string
) {
  return client.rpc("get_claims", { uid, company: company ?? "" });
}

export async function getUser(client: SupabaseClient<Database>, id: string) {
  return client
    .from("user")
    .select("*")
    .eq("id", id)
    .eq("active", true)
    .single();
}

export async function getUserByEmail(email: string) {
  return getCarbonServiceRole()
    .from("user")
    .select("*")
    .eq("email", email.toLowerCase())
    .single();
}

// Returns false if the auth identity for this userId has been deleted, leaving only an app-side row.
async function authIdentityExists(userId: string): Promise<boolean> {
  const { error } = await getCarbonServiceRole().auth.admin.getUserById(userId);
  return !error;
}

// Creates the auth user for email, or recovers the existing ID if a prior deletion left one behind.
async function resolveAuthUserId(email: string): Promise<string | null> {
  const serviceRole = getCarbonServiceRole();
  const result = await serviceRole.auth.admin.createUser({
    email: email.toLowerCase(),
    password: crypto.randomUUID(),
    email_confirm: true
  });

  if (!result.error) return result.data.user.id;

  // Only recover for "already registered"; other errors (network, rate limit) surface as-is.
  if (result.error.code !== "user_already_exists") return null;

  // auth record exists but app user row doesn't; find the orphaned ID.
  const target = email.toLowerCase();
  let page = 1;
  const perPage = 1000;
  while (true) {
    const { data, error } = await serviceRole.auth.admin.listUsers({
      page,
      perPage
    });
    if (error || !data?.users?.length) return null;
    const match = data.users.find((u) => u.email?.toLowerCase() === target);
    if (match) return match.id;
    if (data.users.length < perPage) return null;
    page++;
  }
}

export async function getUserGroups(
  client: SupabaseClient<Database>,
  userId: string
) {
  // Normalize an empty result to [] (not null) — belt-and-suspenders with the
  // groups_for_user COALESCE migration, so a user with no memberships is a
  // well-formed empty array rather than a null the /x guard could mistake for
  // an auth failure.
  const result = await client.rpc("groups_for_user", { uid: userId });
  return { ...result, data: result.data ?? [] };
}

export async function getUserDefaults(
  client: SupabaseClient<Database>,
  userId: string,
  companyId: string
) {
  return client
    .from("userDefaults")
    .select("*")
    .eq("userId", userId)
    .eq("companyId", companyId)
    .maybeSingle();
}

export async function getModulePreferences(
  client: SupabaseClient<Database>,
  userId: string,
  companyId: string
) {
  return client
    .from("userModulePreference")
    .select("module, position, hidden, hiddenSubmodules, submoduleOrder")
    .eq("userId", userId)
    .eq("companyId", companyId)
    .order("position");
}

export async function upsertModulePreferences(
  client: SupabaseClient<Database>,
  userId: string,
  companyId: string,
  preferences: z.infer<typeof modulePreferencesValidator>["preferences"]
) {
  return client.from("userModulePreference").upsert(
    preferences.map((p) => ({
      userId,
      companyId,
      module: p.module,
      position: p.position,
      hidden: p.hidden,
      // A client that does not send the list must not clear it.
      ...(p.hiddenSubmodules ? { hiddenSubmodules: p.hiddenSubmodules } : {}),
      ...(p.submoduleOrder ? { submoduleOrder: p.submoduleOrder } : {}),
      updatedAt: new Date().toISOString()
    })),
    { onConflict: "userId,companyId,module" }
  );
}

async function insertCustomerAccount(
  client: SupabaseClient<Database>,
  customerAccount: {
    id: string;
    customerId: string;
    companyId: string;
  }
) {
  return client
    .from("customerAccount")
    .insert(customerAccount)
    .select("id")
    .single();
}

export async function insertEmployee(
  client: SupabaseClient<Database>,
  employee: EmployeeInsert
) {
  return client.from("employee").insert([employee]).select("*").single();
}

/**
 * Re-add someone whose "employee" row survived a deactivation or a revoked
 * invite, writing the employee type, org placement and invite in one
 * transaction. They are only correct together: acceptInvite restores the
 * employee-type membership from employee.employeeTypeId, while the invite's
 * permissions come from the type chosen on the form. Written separately, a
 * failed employee write left a redeemable invite for the new type next to a row
 * still naming the old one.
 *
 * The employee row is locked first. That re-checks the caller's "not active"
 * read, so a concurrent acceptance cannot be flipped back to inactive, and it
 * serialises two re-adds of the same person, so the later one overwrites all
 * three rows rather than some of them. The row must still exist: this path
 * only reuses rows, and a first-time employee insert stays under the caller's
 * RLS client. Active stays false until the invite is accepted.
 *
 * "employeeJob" is upserted because deactivation keeps it (title, start date,
 * department, shift, manager, tags and custom fields carry through), but an
 * employee deactivated before that change has none. Only locationId is written
 * on conflict. Kept here rather than in people.service.ts — every export there
 * is also published as an MCP tool.
 *
 * The invite write mirrors insertInvite: upsert on (email, companyId), clearing
 * acceptedAt and revokedAt so a spent invite row becomes redeemable again, and
 * restarting createdAt so the controlled-environment expiry counts from now.
 */
async function reinviteDeactivatedEmployee(
  db: Kysely<KyselyDatabase>,
  {
    userId,
    companyId,
    employeeTypeId,
    locationId,
    invite
  }: {
    userId: string;
    companyId: string;
    employeeTypeId: string;
    locationId: string;
    invite: Omit<InviteInsert, "permissions"> & {
      permissions: Record<string, string[]>;
    };
  }
) {
  await db.transaction().execute(async (trx) => {
    const employee = await trx
      .selectFrom("employee")
      .select("active")
      .where("id", "=", userId)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();

    if (!employee) {
      throw new Error(
        `Employee record not found for user ${userId} in company ${companyId}. Try adding the employee again.`
      );
    }

    if (employee.active) {
      throw new Error("This user is already an employee in this company");
    }

    await trx
      .updateTable("employee")
      .set({ employeeTypeId })
      .where("id", "=", userId)
      .where("companyId", "=", companyId)
      .execute();

    // updatedBy names the inviter: this connection has no auth.uid(), and the
    // audit log falls back to the row's own audit columns for the actor.
    await trx
      .insertInto("employeeJob")
      .values({ id: userId, companyId, locationId })
      .onConflict((oc) =>
        oc.columns(["id", "companyId"]).doUpdateSet({
          locationId,
          updatedBy: invite.createdBy,
          updatedAt: datetime.timestamp()
        })
      )
      .execute();

    const permissions = JSON.stringify(invite.permissions);

    await trx
      .insertInto("invite")
      .values({
        role: invite.role,
        permissions,
        email: invite.email,
        companyId: invite.companyId,
        createdBy: invite.createdBy,
        code: invite.code,
        attestedBy: invite.attestedBy ?? null,
        attestedAt: invite.attestedAt ?? null,
        acceptedAt: null,
        revokedAt: null
      })
      .onConflict((oc) =>
        oc.columns(["email", "companyId"]).doUpdateSet({
          role: invite.role,
          permissions,
          createdBy: invite.createdBy,
          updatedBy: invite.createdBy,
          // The controlled-environment expiry counts from createdAt. The
          // reused row is the original invite, usually long since accepted,
          // so keeping its createdAt expired the new invite on arrival.
          createdAt: datetime.timestamp(),
          code: invite.code,
          attestedBy: invite.attestedBy ?? null,
          attestedAt: invite.attestedAt ?? null,
          acceptedAt: null,
          revokedAt: null
        })
      )
      .execute();
  });
}

export async function insertInvite(
  client: SupabaseClient<Database>,
  invite: InviteInsert
) {
  return (
    client
      .from("invite")
      // Re-inviting an email that already has an invite row reuses it via the
      // onConflict upsert. Clear both terminal states so a previously revoked or
      // accepted invite becomes redeemable again — otherwise the acceptance
      // loader (invite.$code.tsx) rejects the row and it can never be accepted.
      // createdAt restarts too: the controlled-environment expiry counts from
      // it, and the reused row's is the original invite's.
      .upsert(
        [
          {
            ...invite,
            createdAt: datetime.timestamp(),
            acceptedAt: null,
            revokedAt: null
          }
        ],
        {
          onConflict: "email, companyId",
          ignoreDuplicates: false
        }
      )
      .select("*")
      .single()
  );
}

async function insertSupplierAccount(
  client: SupabaseClient<Database>,
  supplierAccount: {
    id: string;
    supplierId: string;
    companyId: string;
  }
) {
  return client
    .from("supplierAccount")
    .insert(supplierAccount)
    .select("id")
    .single();
}

async function insertUser(
  client: SupabaseClient<Database>,
  user: Omit<User, "fullName" | "createdAt">
) {
  return client.from("user").upsert([user]).select("*");
}

/**
 * Creates a console-only operator: a lightweight user record that can pin in
 * at MES terminals without needing email, password, or Supabase Auth.
 *
 * Uses a synthetic email ({uuid}@console.internal) to satisfy the NOT NULL
 * constraint. No auth.users entry is created — operators cannot log in.
 *
 * One transaction, so a failed insert leaves no operator that cannot pin in.
 * Writes outside RLS, so the caller checks the employee and employeeJob policies.
 */
export async function createConsoleOperator(
  db: Kysely<KyselyDatabase>,
  {
    firstName,
    lastName,
    employeeType,
    locationId,
    companyId
  }: {
    firstName: string;
    lastName: string;
    employeeType: string;
    locationId: string;
    companyId: string;
  }
): Promise<
  | { success: false; message: string; cause: unknown }
  | { success: true; userId: string; name: string }
> {
  const userId = crypto.randomUUID();
  const syntheticEmail = `${userId}${CONSOLE_OPERATOR_EMAIL_DOMAIN}`;

  const written = await Result.tryPromise({
    try: () =>
      db.transaction().execute(async (trx) => {
        await trx
          .insertInto("user")
          .values({
            id: userId,
            email: syntheticEmail,
            firstName,
            lastName,
            avatarUrl: null,
            active: true,
            isConsoleOperator: true
          })
          .execute();
        await trx
          .insertInto("employee")
          .values({
            id: userId,
            employeeTypeId: employeeType,
            active: true,
            companyId
          })
          .execute();
        await trx
          .insertInto("employeeJob")
          .values({ id: userId, companyId, locationId })
          .execute();
        await trx
          .insertInto("userToCompany")
          .values({ userId, companyId, role: "employee" })
          .execute();
      }),
    catch: (cause) => cause
  });
  if (written.isErr()) {
    return {
      success: false,
      message: "Failed to create console operator",
      cause: written.error
    };
  }

  return {
    success: true,
    userId,
    name: `${firstName} ${lastName}`
  };
}

/**
 * Creates the auth account, then one `writeAccessGrants` write moves the user row
 * and type; when that write refuses, the auth account is deleted.
 */
export async function convertConsoleOperatorToUser(
  ctx: ServiceContext,
  {
    userId,
    email,
    employeeType,
    ip
  }: {
    userId: string;
    email: string;
    employeeType: string;
    ip?: string;
  }
): Promise<ServiceError | null> {
  const serviceRole = ctx.asSystem.supabase;
  const companyId = ctx.company.id;
  const createdBy = ctx.auditUserId;

  // userId comes from the URL and every write below is service-role, so prove
  // the operator is an employee of THIS company — otherwise another company's
  // operator could be given an auth login under an email the caller chose —
  // and that the employee type is this company's.
  const [membership, targetEmployeeType] = await Promise.all([
    serviceRole
      .from("employee")
      .select("id")
      .eq("id", userId)
      .eq("companyId", companyId)
      .maybeSingle(),
    serviceRole
      .from("employeeType")
      .select("id")
      .eq("id", employeeType)
      .eq("companyId", companyId)
      .maybeSingle()
  ]);
  if (membership.error || !membership.data) {
    logger.error("Console operator is not an employee of the company", {
      companyId,
      userId,
      error: membership.error
    });
    return new NotFoundError({ message: "User is not a console operator" });
  }
  if (targetEmployeeType.error || !targetEmployeeType.data) {
    logger.error("Employee type is not in the company", {
      companyId,
      employeeType,
      error: targetEmployeeType.error
    });
    return new NotFoundError({ message: "Employee type not found" });
  }
  // Verify the user is a console operator
  // Note: isConsoleOperator field added by migration 20260319000000_console-mode.sql
  const existingUser = await serviceRole
    .from("user")
    .select("*")
    .eq("id", userId)
    .single();

  if (existingUser.error || !(existingUser.data as any)?.isConsoleOperator) {
    return new NotFoundError({ message: "User is not a console operator" });
  }

  // Check email isn't already taken
  const emailCheck = await serviceRole
    .from("user")
    .select("id")
    .eq("email", email.toLowerCase())
    .maybeSingle();

  if (emailCheck.data) {
    return new ConflictError({ message: "Email is already in use" });
  }

  // Create Supabase Auth account with the same user ID
  const createAuth = await serviceRole.auth.admin.createUser({
    id: userId,
    email: email.toLowerCase(),
    password: crypto.randomUUID(),
    email_confirm: true
  });

  if (createAuth.error) {
    return new InternalError({
      message: "Failed to create the sign-in account",
      cause: createAuth.error
    });
  }

  const written = await writeAccessGrants(ctx.asSystem.pg, {
    companyId,
    subject: { userId },
    change: { keep: true },
    employeeType,
    subjectRow: async (tx) => {
      const updated = await tx
        .updateTable("user")
        .set({ email: email.toLowerCase(), isConsoleOperator: false })
        .where("id", "in", (eb) =>
          eb
            .selectFrom("employee")
            .select("id")
            .where("id", "=", userId)
            .where("companyId", "=", companyId)
        )
        .where("isConsoleOperator", "=", true)
        .executeTakeFirst();
      if (!updated.numUpdatedRows) {
        throw new Error("The operator is no longer a console operator");
      }
    },
    actor: ctx.actor,
    actorId: createdBy,
    ip,
    reason: "Console operator converted to a user"
  });
  if (written.error) {
    // Only the new sign-in: the user row is the operator's and was rolled back.
    const removed = await serviceRole.auth.admin.deleteUser(userId);
    logger.error("Failed to convert the console operator", {
      companyId,
      userId,
      error: written.error.cause ?? written.error.message,
      authCleanupError: removed.error
    });
    return written.error;
  }

  // Create invite so user gets the magic link email
  const code = crypto.randomUUID();
  const employee = await ctx.asCaller.supabase
    .from("employee")
    .select("employeeTypeId")
    .eq("id", userId)
    .eq("companyId", companyId)
    .single();

  if (employee.data?.employeeTypeId) {
    // Access comes from the employee type's grants.
    const inviteResult = await insertInvite(serviceRole, {
      role: "employee",
      permissions: {},
      email: email.toLowerCase(),
      companyId,
      createdBy,
      code
    });

    if (inviteResult.error) {
      logger.error("Failed to create invite for converted operator", {
        error: inviteResult.error
      });
    }
  }

  return null;
}

function makeCustomerPermissions(
  companyId: string
): Partial<Record<PortalKey, string[]>> {
  return {
    documents_view: [companyId],
    documents_create: [companyId],
    documents_delete: [companyId],
    sales_view: [companyId],
    parts_view: [companyId]
  };
}

function makeSupplierPermissions(
  companyId: string
): Partial<Record<PortalKey, string[]>> {
  return {
    documents_view: [companyId],
    documents_create: [companyId],
    documents_delete: [companyId],
    purchasing_view: [companyId],
    parts_view: [companyId]
  };
}

export async function getInvite(
  client: SupabaseClient<Database>,
  email: string,
  companyId: string
) {
  return client
    .from("invite")
    .select("*")
    .eq("email", email)
    .eq("companyId", companyId)
    .single();
}

export async function resetPassword(userId: string, password: string) {
  return getCarbonServiceRole().auth.admin.updateUserById(userId, {
    password
  });
}

/** The company's name and the inviting user, for the invite email. */
export async function inviteSender(ctx: ServiceContext) {
  const client = ctx.asCaller.supabase;
  const [company, user] = await Promise.all([
    client.from("company").select("name").eq("id", ctx.company.id).single(),
    client
      .from("user")
      .select("email, fullName")
      .eq("id", ctx.auditUserId)
      .single()
  ]);
  if (!company.data || !user.data) return null;
  return { companyName: company.data.name, invitedBy: user.data };
}

/**
 * Where an invite email says the request came from. A call no request made
 * (a job, a missing header) shows the loopback address and "Unknown".
 */
export function inviteOrigin(origin: { ip?: string; city?: string }) {
  return { ip: origin.ip ?? "127.0.0.1", location: origin.city ?? "Unknown" };
}

/** The invite email, which shows where the request came from (`ctx.origin`). */
export async function sendInviteEmail(
  ctx: ServiceContext,
  invite: {
    email: string;
    code: string;
    name: string;
    companyName: string;
    invitedBy: { email: string; fullName: string | null };
  }
) {
  const inviteLink = await getSsoAwareInviteLink(
    ctx.asSystem.supabase,
    invite.email,
    invite.code,
    ctx.company.id
  );
  const email = InviteEmail({
    invitedByEmail: invite.invitedBy.email,
    invitedByName: invite.invitedBy.fullName ?? "",
    email: invite.email,
    name: invite.name,
    companyName: invite.companyName,
    inviteLink,
    ...inviteOrigin(ctx.origin),
    controlledEnvironment: CONTROLLED_ENVIRONMENT
  });
  // Queued so it follows the company's Email settings; a failed dispatch only logs.
  try {
    await trigger("send-email", {
      to: invite.email,
      subject: `You have been invited to join ${invite.companyName} on Carbon`,
      // A unique id per invite, so mail clients never thread two invites together.
      headers: { "X-Entity-Ref-ID": nanoid() },
      html: await render(email),
      text: await render(email, { plainText: true }),
      companyId: ctx.company.id
    });
  } catch (error) {
    logger.error("Failed to queue the invite email", {
      companyId: ctx.company.id,
      error
    });
  }
}

/** Email a new customer or supplier account its invite link. */
export async function emailAccountInvite(
  ctx: ServiceContext,
  account: { userId: string; email: string; code: string }
) {
  const [sender, invitee] = await Promise.all([
    inviteSender(ctx),
    ctx.asCaller.supabase
      .from("user")
      .select("fullName")
      .eq("id", account.userId)
      .single()
  ]);
  if (!sender)
    return new InternalError({ message: "Failed to load company or user" });
  await sendInviteEmail(ctx, {
    ...sender,
    email: account.email,
    code: account.code,
    name: invitee.data?.fullName ?? ""
  });
  return { userId: account.userId };
}

type AccountRole = Database["public"]["Enums"]["role"];

/** A user and their ties to the company: what Revoke, Resend and Deactivate decide on. */
export type CompanyTie = {
  userId: string;
  email: string;
  isMember: boolean;
  accounts: Record<AccountRole, boolean>;
  invite: {
    id: string;
    role: AccountRole;
    acceptedAt: string | null;
    revokedAt: string | null;
  } | null;
};

/** The read of `readCompanyTies` that failed: its table and its error. */
export type TiesReadFailure = { table: string; cause: PostgrestError };

/**
 * Each user the ids name, with their ties to the company: a membership,
 * employee, customer and supplier accounts, and their invite here. The users
 * are read across companies, so a user with no tie here is returned too, with
 * none.
 */
export async function readCompanyTies(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  userIds: string[]
): Promise<
  { data: CompanyTie[]; error: null } | { data: null; error: TiesReadFailure }
> {
  const failed = (table: string, cause: PostgrestError) => ({
    data: null,
    error: { table, cause }
  });
  const ties: CompanyTie[] = [];
  for (const chunk of chunkArray(
    pluckUnique(userIds, (id) => id),
    100
  )) {
    const users = await serviceRole
      .from("user")
      .select("id, email")
      .in("id", chunk);
    if (users.error) return failed("user", users.error);

    const [invites, members, employees, customers, suppliers] =
      await Promise.all([
        serviceRole
          .from("invite")
          .select("id, email, role, acceptedAt, revokedAt")
          .eq("companyId", companyId)
          .in(
            "email",
            users.data.map((user) => user.email)
          ),
        serviceRole
          .from("userToCompany")
          .select("userId")
          .eq("companyId", companyId)
          .in("userId", chunk),
        serviceRole
          .from("employee")
          .select("id")
          .eq("companyId", companyId)
          .in("id", chunk),
        serviceRole
          .from("customerAccount")
          .select("id")
          .eq("companyId", companyId)
          .in("id", chunk),
        serviceRole
          .from("supplierAccount")
          .select("id")
          .eq("companyId", companyId)
          .in("id", chunk)
      ]);
    if (invites.error) return failed("invite", invites.error);
    if (members.error) return failed("userToCompany", members.error);
    if (employees.error) return failed("employee", employees.error);
    if (customers.error) return failed("customerAccount", customers.error);
    if (suppliers.error) return failed("supplierAccount", suppliers.error);

    const inviteByEmail = indexBy(invites.data, (invite) => invite.email);
    const memberIds = new Set(members.data.map((member) => member.userId));
    const accountIds = {
      employee: new Set(employees.data.map((row) => row.id)),
      customer: new Set(customers.data.map((row) => row.id)),
      supplier: new Set(suppliers.data.map((row) => row.id))
    };
    for (const user of users.data) {
      const invite = inviteByEmail.get(user.email);
      ties.push({
        userId: user.id,
        email: user.email,
        isMember: memberIds.has(user.id),
        accounts: {
          employee: accountIds.employee.has(user.id),
          customer: accountIds.customer.has(user.id),
          supplier: accountIds.supplier.has(user.id)
        },
        invite: invite
          ? {
              id: invite.id,
              role: invite.role,
              acceptedAt: invite.acceptedAt ?? null,
              revokedAt: invite.revokedAt ?? null
            }
          : null
      });
    }
  }
  return { data: ties, error: null };
}

/** Whether an id names no user in `ties`. */
function someIdNotIn(ties: CompanyTie[], userIds: string[]) {
  const read = indexBy(ties, (tie) => tie.userId);
  return userIds.some((id) => !read.has(id));
}

function refused(category: ErrorCategory, message: string) {
  return Result.err(refusal(category, { message: message }));
}

export type RevocableInvite = {
  userId: string;
  inviteId: string;
  revokedAt: string | null;
};

/**
 * The invites Revoke Invite takes, or the refusal. Revoking deactivates the
 * user, so it takes what the Employees, Customers and Suppliers lists offer
 * Revoke Invite on: a pending invite here and no membership in the company
 * (an active account is deactivated instead). An invite revoked earlier and
 * never accepted is taken too, with its `revokedAt`: its deactivation may not
 * have run, and running it again removes nothing it already removed. A user
 * with neither an invite nor a membership here is not found, and their email
 * is not shown.
 */
export function revocableInvites(
  ties: CompanyTie[],
  userIds: string[]
): Result<RevocableInvite[], ServiceError> {
  if (someIdNotIn(ties, userIds)) return refused("notFound", "User not found");
  const refusals: string[] = [];
  const invites: RevocableInvite[] = [];
  for (const tie of ties) {
    if (tie.isMember) {
      refusals.push(
        `${tie.email} has an active account: deactivate it instead`
      );
    } else if (!tie.invite) {
      return refused("notFound", "User not found");
    } else if (tie.invite.acceptedAt) {
      refusals.push(
        tie.invite.revokedAt
          ? `${tie.email} was deactivated`
          : `${tie.email} accepted their invite`
      );
    } else {
      invites.push({
        userId: tie.userId,
        inviteId: tie.invite.id,
        revokedAt: tie.invite.revokedAt
      });
    }
  }
  if (refusals.length > 0) {
    return refused(
      "rule",
      `Only a pending invite can be revoked: ${refusals.join("; ")}.`
    );
  }
  return Result.ok(invites);
}

/**
 * Each user's invite `revokedAt`, or the refusal. Resend Invite takes what the
 * Employees, Customers and Suppliers lists offer it on: a user with an invite
 * here, no membership in the company, and still the account the invite is
 * for. Resending clears the invite's acceptance, so an active account
 * accepting it again would get the invite's grants back over what an admin
 * removed since. A deactivated customer or supplier has no account left, and
 * its link could never be accepted.
 */
export function reinviteRevocations(
  ties: CompanyTie[],
  userIds: string[]
): Result<Map<string, string | null>, ServiceError> {
  if (someIdNotIn(ties, userIds)) return refused("notFound", "User not found");
  const active: string[] = [];
  const deactivatedContacts: string[] = [];
  const revokedAt = new Map<string, string | null>();
  for (const tie of ties) {
    if (!tie.invite) {
      return refused("notFound", "No invite record found for user");
    }
    revokedAt.set(tie.userId, tie.invite.revokedAt);
    if (tie.isMember) active.push(tie.email);
    else if (!tie.accounts[tie.invite.role]) {
      deactivatedContacts.push(tie.email);
    }
  }
  if (active.length > 0) {
    return refused(
      "rule",
      `${active.join(", ")} already ${active.length === 1 ? "has" : "have"} an active account in the company. An invite is sent again only to an invited or deactivated person.`
    );
  }
  if (deactivatedContacts.length > 0) {
    return refused(
      "rule",
      `${deactivatedContacts.join(", ")}: the customer or supplier account was deactivated. Invite the contact again from the customer's or supplier's contacts.`
    );
  }
  return Result.ok(revokedAt);
}

function isTiedToCompany(tie: CompanyTie) {
  return (
    tie.isMember ||
    tie.invite !== null ||
    Object.values(tie.accounts).some(Boolean)
  );
}

/**
 * The refusal unless every id is a user of the company: a membership, an
 * employee, customer or supplier account, or an invite here, whatever its
 * state.
 */
export function companyUsersRefusal(
  ties: CompanyTie[],
  userIds: string[]
): ServiceError | null {
  return someIdNotIn(ties.filter(isTiedToCompany), userIds)
    ? new NotFoundError({ message: "User not found" })
    : null;
}

/**
 * The users of a revoke and their invites here, or the refusal
 * (`revocableInvites`). The operation then revokes the pending invites where
 * they still are, and deactivates only those users and the already revoked
 * ones. At most 100 users: the operation's input caps it.
 */
export async function readRevocableInvites(
  ctx: ServiceContext,
  userIds: string[]
): Promise<Result<RevocableInvite[], ServiceError>> {
  const ties = await readCompanyTies(
    ctx.asSystem.supabase,
    ctx.company.id,
    userIds
  );
  if (ties.error) {
    const message =
      ties.error.table === "user"
        ? "Failed to load users"
        : "Failed to read the invites";
    return Result.err(
      new InternalError({ message: message, cause: ties.error.cause })
    );
  }
  return revocableInvites(ties.data, userIds);
}

/**
 * Each user's invite `revokedAt` as read here, or the refusal
 * (`reinviteRevocations`): the refresh clears only that revocation, never one
 * saved after the request.
 */
export async function readReinviteRevocations(
  ctx: ServiceContext,
  userIds: string[]
): Promise<Result<Map<string, string | null>, ServiceError>> {
  const ties = await readCompanyTies(
    ctx.asSystem.supabase,
    ctx.company.id,
    userIds
  );
  if (ties.error) {
    const message =
      ties.error.table === "invite"
        ? "Failed to read the invites"
        : "Failed to read the users";
    return Result.err(
      new InternalError({ message: message, cause: ties.error.cause })
    );
  }
  return reinviteRevocations(ties.data, userIds);
}

/**
 * Each user's invite `revokedAt` in the company, read as their resends are
 * queued: the job's refresh clears only that revocation, never one saved
 * while the event waited. Throws when a read fails.
 */
export async function readInviteRevocations(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  userIds: string[]
): Promise<Map<string, string | null>> {
  const ties = await readCompanyTies(serviceRole, companyId, userIds);
  if (ties.error) {
    const message =
      ties.error.table === "invite"
        ? "Failed to read the invites of a resend"
        : "Failed to read the users of a resend";
    throw new Error(message, { cause: ties.error.cause });
  }
  return indexByMapped(
    ties.data,
    (tie) => tie.userId,
    (tie) => tie.invite?.revokedAt ?? null
  );
}

/**
 * Stamps this revoke's `revokedAt` on the invites still pending and returns
 * the ids it stamped. The write decides: an acceptance needs `revokedAt`
 * null, so an invite accepted since it was read is not stamped, and its
 * account is not deactivated.
 */
export async function stampPendingInvites(
  ctx: ServiceContext,
  invites: RevocableInvite[],
  revokedAt: string
): Promise<Result<string[], ServiceError>> {
  const pending = invites.filter((invite) => invite.revokedAt === null);
  if (pending.length === 0) return Result.ok([]);
  const stamped = await ctx.asSystem.supabase
    .from("invite")
    .update({ revokedAt })
    .in(
      "id",
      pending.map((invite) => invite.inviteId)
    )
    .eq("companyId", ctx.company.id)
    .is("acceptedAt", null)
    .is("revokedAt", null)
    .select("id");
  if (stamped.error) {
    return Result.err(
      new InternalError({
        message: "Failed to revoke invites",
        cause: stamped.error
      })
    );
  }
  return Result.ok(stamped.data.map((invite) => invite.id));
}

/**
 * Gives the invites a revoke stamped back, as pending, when its deactivation
 * failed before it changed the account: the revoke can be sent again. A
 * failure is logged.
 */
export async function restoreStampedInvites(
  ctx: ServiceContext,
  inviteIds: string[],
  revokedAt: string
) {
  if (inviteIds.length === 0) return;
  const restored = await ctx.asSystem.supabase
    .from("invite")
    .update({ revokedAt: null })
    .in("id", inviteIds)
    .eq("companyId", ctx.company.id)
    .eq("revokedAt", revokedAt);
  if (restored.error) {
    logger.error("Failed to restore revoked invites", {
      companyId: ctx.company.id,
      error: restored.error
    });
  }
}

/**
 * Deactivates the one user of a revoke (and, on Cloud, updates the
 * subscription's seat count). A failed account write is the refusal.
 * `deactivateUser` throws only after its writes (clearing the cached claims),
 * so a throw answers "queue": the invite stays revoked and the job, which
 * retries, runs the deactivation again.
 */
export async function deactivateRevokedUser(
  ctx: ServiceContext,
  userId: string
): Promise<"done" | "queue" | ServiceError> {
  const deactivated = await deactivateUser(ctx.asSystem.pg, {
    userId,
    companyId: ctx.company.id,
    actorId: ctx.auditUserId,
    ip: ctx.origin.ip
  }).catch((error: unknown) => {
    logger.error("Failed to finish deactivating a revoked invite's user", {
      companyId: ctx.company.id,
      error
    });
    return null;
  });
  if (deactivated === null) return "queue";
  if (deactivated.isErr()) return deactivated.error;
  if (CarbonEdition === Edition.Cloud) {
    await updateSubscriptionQuantityForCompany(ctx.company.id);
  }
  return "done";
}

/**
 * Queues the `user-admin` deactivation of each revoked user, with the
 * revocation its job must still find. The send can reject after Inngest
 * accepted the events, and an accepted deactivation still runs, so a failed
 * send leaves the invites revoked: a revoke sent again runs the deactivations
 * that did not.
 */
export async function queueRevokedDeactivations(
  ctx: ServiceContext,
  users: { id: string; revokedAt: string }[]
): Promise<ServiceError | null> {
  if (users.length === 0) return null;
  try {
    await batchTrigger(
      "user-admin",
      users.map((user) => ({
        payload: {
          id: user.id,
          type: "deactivate" as const,
          companyId: ctx.company.id,
          actorId: ctx.auditUserId,
          ip: ctx.origin.ip,
          revokedAt: user.revokedAt
        }
      }))
    );
  } catch (cause) {
    return new InternalError({
      message:
        "Revoked the invites, but deactivating their users may not have been queued: revoke them again to finish",
      cause: cause
    });
  }
  return null;
}

/**
 * Writes each stamped invite's revocation to the audit log. Best effort: a
 * company without audit logging has no audit log table.
 */
export async function auditRevokedInvites(
  ctx: ServiceContext,
  inviteIds: string[],
  revokedAt: string
) {
  if (inviteIds.length === 0) return;
  try {
    await insertAuditLogEntries(
      ctx.asSystem.supabase,
      ctx.company.id,
      inviteIds.map((id) => ({
        tableName: "invite" as const,
        entityType: "invite" as const,
        entityId: id,
        recordId: id,
        operation: "UPDATE" as const,
        actorId: ctx.auditUserId,
        diff: { revokedAt: { old: null, new: revokedAt } },
        metadata: {
          ipAddress: ctx.origin.ip,
          userAgent: ctx.origin.userAgent
        }
      }))
    );
  } catch (err) {
    logger.error("Audit write skipped for a revoked invite", { error: err });
  }
}

/**
 * Deactivate takes users of the company (`companyUsersRefusal`).
 * `deactivateUser` answers any other id "already deactivated", and the job
 * it queues for several changes nothing.
 */
export async function refuseUnlessCompanyUsers(
  ctx: ServiceContext,
  userIds: string[]
): Promise<ServiceError | null> {
  const ties = await readCompanyTies(
    ctx.asSystem.supabase,
    ctx.company.id,
    userIds
  );
  if (ties.error) {
    const message =
      ties.error.table === "invite"
        ? "Failed to read the invites"
        : "Failed to read the users";
    return new InternalError({ message: message, cause: ties.error.cause });
  }
  return companyUsersRefusal(ties.data, userIds);
}

/**
 * A portal invite takes a contact of the named customer or supplier, with an
 * email, whose person has no account and no pending invite in the company
 * yet. A second account insert fails, and its rollback deactivates the
 * account the person already has: a removal that Create on Accounts must
 * not reach, since deactivating needs Full on Accounts. The contact pages offer
 * Create Account only on a contact with no user.
 */
export async function refuseUninvitableContact(
  ctx: ServiceContext,
  contact:
    | { role: "customer"; id: string; customerId: string }
    | { role: "supplier"; id: string; supplierId: string }
): Promise<ServiceError | null> {
  const companyId = ctx.company.id;
  const serviceRole = ctx.asSystem.supabase;

  // The contact's email, or undefined when the contact is not the named
  // customer's or supplier's in this company.
  let email: string | null | undefined;
  if (contact.role === "customer") {
    const row = await serviceRole
      .from("customerContact")
      .select("customerId, contact(email)")
      .eq("id", contact.id)
      .eq("companyId", companyId)
      .maybeSingle();
    if (row.error) {
      return new InternalError({
        message: "Failed to read the contact",
        cause: row.error
      });
    }
    if (row.data?.customerId === contact.customerId) {
      email = row.data.contact?.email ?? null;
    }
  } else {
    const row = await serviceRole
      .from("supplierContact")
      .select("supplierId, contact(email)")
      .eq("id", contact.id)
      .eq("companyId", companyId)
      .maybeSingle();
    if (row.error) {
      return new InternalError({
        message: "Failed to read the contact",
        cause: row.error
      });
    }
    if (row.data?.supplierId === contact.supplierId) {
      email = row.data.contact?.email ?? null;
    }
  }
  if (email === undefined) {
    return new NotFoundError({
      message:
        contact.role === "customer"
          ? "Customer contact not found"
          : "Supplier contact not found"
    });
  }
  if (!email) {
    return new ValidationError({
      message: "The contact has no email address"
    });
  }

  // The invite is upserted on (email, company): an open one, of any role,
  // would be rewritten with the portal role and its permissions.
  const [user, openInvites] = await Promise.all([
    serviceRole
      .from("user")
      .select("id")
      .eq("email", email.toLowerCase())
      .maybeSingle(),
    serviceRole
      .from("invite")
      .select("id")
      .eq("companyId", companyId)
      .in("email", [...new Set([email, email.toLowerCase()])])
      .is("acceptedAt", null)
      .is("revokedAt", null)
  ]);
  if (user.error) {
    return new InternalError({
      message: "Failed to read the user",
      cause: user.error
    });
  }
  if (openInvites.error) {
    return new InternalError({
      message: "Failed to read the invites",
      cause: openInvites.error
    });
  }
  if (openInvites.data.length > 0) {
    return new ConflictError({
      message:
        "This person already has a pending invite in the company: send it again or revoke it first"
    });
  }
  if (!user.data) return null;

  const [member, account] = await Promise.all([
    serviceRole
      .from("userToCompany")
      .select("userId")
      .eq("userId", user.data.id)
      .eq("companyId", companyId)
      .maybeSingle(),
    contact.role === "customer"
      ? serviceRole
          .from("customerAccount")
          .select("id")
          .eq("id", user.data.id)
          .eq("companyId", companyId)
          .maybeSingle()
      : serviceRole
          .from("supplierAccount")
          .select("id")
          .eq("id", user.data.id)
          .eq("companyId", companyId)
          .maybeSingle()
  ]);
  if (member.error || account.error) {
    return new InternalError({
      message: "Failed to read the accounts",
      cause: member.error ?? account.error
    });
  }
  if (member.data || account.data) {
    return new ConflictError({
      message: "This person already has an account in the company"
    });
  }
  return null;
}

/** A subject's grants and the `accessVersion` a save sends back as `expectedVersion`. */
export async function readAccessGrants(
  ctx: ServiceContext,
  subjectType: AccessSubjectType,
  subjectId: string
) {
  const subject = accessSubject(subjectType, subjectId);
  const [grants, extra] = await Promise.all([
    readGrants(ctx.asSystem.pg, ctx.company.id, subject),
    readAccessVersionExtra(ctx.asSystem.pg, ctx.company.id, subject)
  ]);
  return {
    grants,
    accessVersion: accessVersion(grants, accessVersionExtra(subject, extra))
  };
}

/** The row `accessVersionExtra` reads: a person's employee type, a role's name. */
async function readAccessVersionExtra(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  subject: ReturnType<typeof accessSubject>
): Promise<{ employeeTypeId?: string | null; name?: string | null }> {
  if ("userId" in subject) {
    return (
      (await db
        .selectFrom("employee")
        .select("employeeTypeId")
        .where("id", "=", subject.userId)
        .where("companyId", "=", companyId)
        .executeTakeFirst()) ?? {}
    );
  }
  if ("employeeTypeId" in subject) {
    return (
      (await db
        .selectFrom("employeeType")
        .select("name")
        .where("id", "=", subject.employeeTypeId)
        .where("companyId", "=", companyId)
        .executeTakeFirst()) ?? {}
    );
  }
  return {};
}

type GrantRow = Awaited<ReturnType<typeof readCompanyGrants>>[number];

function toGrant(row: GrantRow): Grant & { convertedFrom: string[] | null } {
  return {
    subject: subjectTypeOfRow(row),
    module: row.module,
    page: row.page,
    level: row.level,
    convertedFrom: row.convertedFrom
  };
}

/** The company's employees (or one), with whether their type is the company's Admin type. */
async function readCompanyEmployees(ctx: ServiceContext, userId?: string) {
  let query = ctx.asSystem.pg
    .selectFrom("employee")
    .innerJoin("userToCompany", (join) =>
      join
        .onRef("userToCompany.userId", "=", "employee.id")
        .onRef("userToCompany.companyId", "=", "employee.companyId")
        .on("userToCompany.role", "=", "employee")
    )
    .innerJoin("user", "user.id", "employee.id")
    .leftJoin("employeeType", "employeeType.id", "employee.employeeTypeId")
    .select([
      "employee.id",
      "user.fullName",
      "employee.employeeTypeId",
      "employeeType.systemType",
      "employeeType.companyId as employeeTypeCompanyId"
    ])
    .where("employee.companyId", "=", ctx.company.id);
  if (userId) query = query.where("employee.id", "=", userId);
  const rows = await query.execute();
  return rows.map(({ systemType, employeeTypeCompanyId, ...employee }) => ({
    ...employee,
    admin: isAdminType(
      { systemType, companyId: employeeTypeCompanyId },
      ctx.company.id
    )
  }));
}

/** An employee as `levelOf` reads them: Admin, and their own and their role's grants. */
function employeeSubject(
  rows: GrantRow[],
  employee: { id: string; employeeTypeId: string | null; admin: boolean }
) {
  return {
    admin: employee.admin,
    grants: rows
      .filter(
        (row) =>
          row.userId === employee.id ||
          (row.employeeTypeId !== null &&
            row.employeeTypeId === employee.employeeTypeId)
      )
      .map(toGrant)
  };
}

/**
 * What a person can do on each page and what decides it (`levelOf`): Admin,
 * the person's own override, or their role. A converted grant lists the
 * actions the round-up added to its old checkboxes.
 */
export async function readEffectiveAccess(ctx: ServiceContext, userId: string) {
  const [[employee], rows] = await Promise.all([
    readCompanyEmployees(ctx, userId),
    readCompanyGrants(ctx.asSystem.pg, ctx.company.id)
  ]);
  if (!employee) return null;
  const subject = employeeSubject(rows, employee);
  return PAGES.map((page) => {
    const { level, source, grant } = levelOf(subject, page.id);
    return {
      page: page.id,
      label: page.label,
      level,
      source:
        source === "admin" ? ("admin" as const) : (grant?.subject ?? null),
      scope: grant
        ? grant.page
          ? ("page" as const)
          : ("module" as const)
        : null,
      gained: grant ? actionsGained(grant.level, grant.convertedFrom) : []
    };
  });
}

/**
 * Why the actor may not reset the target's console PIN, or null. A PIN signs in
 * as the target with their own access, so no one resets a PIN above their own.
 */
export function pinResetRefusal({
  actor,
  actorIsAdmin,
  companyId,
  target
}: {
  actor: ServiceContext["actor"];
  actorIsAdmin: boolean;
  companyId: string;
  target: {
    isConsoleOperator: boolean;
    systemType: string | null;
    employeeTypeCompanyId: string | null;
    admin: boolean;
    levels: readonly { page: PageId; level: Level }[];
  };
}): string | null {
  if (actor.type === "system") return null;
  if (
    !isConsoleOperatorOf(target, companyId) &&
    !holdsGate(actor.permissions, nonOperatorPinResetPermission, companyId)
  )
    return "Resetting the PIN of someone who is not a console operator needs Edit on Accounts and on Settings → People";
  if (target.admin && !actorIsAdmin)
    return "Only an Admin can reset an Admin's PIN";
  const above = target.levels.some(
    ({ page, level }) =>
      level !== "None" &&
      !holdsGate(actor.permissions, { [page]: level }, companyId)
  );
  return above
    ? "You cannot reset the PIN of someone with more access than you"
    : null;
}

/** The refusal of a console PIN reset (`pinResetRefusal`), or null; notFound when the target is not an employee of the company. */
export async function refusePinReset(ctx: ServiceContext, userId: string) {
  const [row, access] = await Promise.all([
    ctx.asSystem.pg
      .selectFrom("employee")
      .innerJoin("user", "user.id", "employee.id")
      .leftJoin("employeeType", "employeeType.id", "employee.employeeTypeId")
      .select([
        "user.isConsoleOperator",
        "employeeType.systemType",
        "employeeType.companyId as employeeTypeCompanyId"
      ])
      .where("employee.id", "=", userId)
      .where("employee.companyId", "=", ctx.company.id)
      .executeTakeFirst(),
    readEffectiveAccess(ctx, userId)
  ]);
  if (!row || !access)
    return new NotFoundError({ message: "Operator not found" });
  const admin = access.some((page) => page.source === "admin");
  const actorIsAdmin =
    admin &&
    ctx.actor.type === "user" &&
    (await isCompanyAdmin(
      ctx.asSystem.supabase,
      ctx.company.id,
      ctx.actor.userId
    ));
  const refusal = pinResetRefusal({
    actor: ctx.actor,
    actorIsAdmin,
    companyId: ctx.company.id,
    target: { ...row, admin, levels: access }
  });
  return refusal ? new ForbiddenError({ message: refusal }) : null;
}

/**
 * The employees, and with the settings view the API keys, whose level on a
 * page (`levelOf`) reaches `level`. One read of the company's grants and
 * employees.
 */
export async function readPageAccessHolders(
  ctx: ServiceContext,
  page: string,
  level: Level
) {
  const withKeys = ctx.can(subjectGates("View").key);
  const [employees, rows, keys] = await Promise.all([
    readCompanyEmployees(ctx),
    readCompanyGrants(ctx.asSystem.pg, ctx.company.id),
    withKeys
      ? ctx.asSystem.pg
          .selectFrom("apiKey")
          .select(["id", "name"])
          .where("companyId", "=", ctx.company.id)
          .execute()
      : Promise.resolve([])
  ]);
  const people = employees.flatMap((employee) => {
    const of = levelOf(employeeSubject(rows, employee), page);
    if (!levelReaches(of.level, level)) return [];
    return [
      {
        userId: employee.id,
        name: employee.fullName ?? employee.id,
        level: of.level,
        source: of.source === "admin" ? "admin" : (of.grant?.subject ?? "none")
      }
    ];
  });
  const apiKeys = keys.flatMap((key) => {
    const of = levelOf(
      { grants: rows.filter((row) => row.apiKeyId === key.id).map(toGrant) },
      page
    );
    if (!levelReaches(of.level, level)) return [];
    return [{ apiKeyId: key.id, name: key.name ?? key.id, level: of.level }];
  });
  return { people, apiKeys };
}

/** Active members with an override (any `permission` row of their own); "active" as the last-admin lock counts it. */
function activeMembersWithOverrides(
  db: Kysely<KyselyDatabase>,
  companyId: string
) {
  return db
    .selectFrom("employee")
    .innerJoin("userToCompany", (join) =>
      join
        .onRef("userToCompany.userId", "=", "employee.id")
        .onRef("userToCompany.companyId", "=", "employee.companyId")
    )
    .innerJoin("user", "user.id", "employee.id")
    .where("employee.companyId", "=", companyId)
    .where("employee.active", "=", true)
    .where("userToCompany.role", "=", "employee")
    .where("user.active", "=", true)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("permission")
          .select("permission.id")
          .whereRef("permission.userId", "=", "employee.id")
          .where("permission.companyId", "=", companyId)
      )
    );
}

/** Per role, or for `employeeTypeId` alone, how many of its active members have their own settings. One query. */
export async function readRoleOverrideCounts(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  employeeTypeId?: string
): Promise<Record<string, number>> {
  let query = activeMembersWithOverrides(db, companyId)
    .select((eb) => [
      "employee.employeeTypeId",
      eb.fn.count<string>("employee.id").distinct().as("people")
    ])
    .where("employee.employeeTypeId", "is not", null)
    .$narrowType<{ employeeTypeId: string }>();
  if (employeeTypeId) {
    query = query.where("employee.employeeTypeId", "=", employeeTypeId);
  }
  const rows = await query.groupBy("employee.employeeTypeId").execute();
  return Object.fromEntries(
    rows.map((row) => [row.employeeTypeId, Number(row.people)])
  );
}

/** The active members of one role who have their own settings, by name. */
export async function readRoleOverridePeople(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  employeeTypeId: string
): Promise<{ userId: string; name: string; avatarUrl: string | null }[]> {
  const rows = await activeMembersWithOverrides(db, companyId)
    .select(["employee.id", "user.fullName", "user.avatarUrl"])
    .where("employee.employeeTypeId", "=", employeeTypeId)
    .orderBy("user.fullName")
    .orderBy("employee.id")
    .execute();
  return rows.map((row) => ({
    userId: row.id,
    name: row.fullName ?? row.id,
    avatarUrl: row.avatarUrl
  }));
}

/** The ids of a role's active members with their own settings: whom "Reset all to role" resets. */
export async function readRoleOverrideIds(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  employeeTypeId: string
): Promise<string[]> {
  const rows = await activeMembersWithOverrides(db, companyId)
    .select("employee.id")
    .where("employee.employeeTypeId", "=", employeeTypeId)
    .orderBy("employee.id")
    .execute();
  return rows.map((row) => row.id);
}

export async function readRoleGrants(ctx: ServiceContext) {
  const rows = await readCompanyGrants(ctx.asSystem.pg, ctx.company.id);
  return rows.flatMap(({ employeeTypeId, module, page, level }) =>
    employeeTypeId !== null ? [{ employeeTypeId, module, page, level }] : []
  );
}

/**
 * Write the grants of a role, a person or an API key: replace them with a set,
 * or remove one (`writeAccessGrants`, `@carbon/ee`, which checks the
 * entitlement, the subject and what it may hold, and clears the caches). A
 * person can move to another employee type in the same write.
 */
export async function saveAccessGrants(
  ctx: ServiceContext,
  {
    subjectType,
    subjectId,
    change,
    employeeType,
    expectedVersion,
    ip
  }: {
    subjectType: AccessSubjectType;
    subjectId: string;
    change: AccessChange;
    employeeType?: string;
    /** The `accessVersion` the editor showed (`writeAccessGrants`). */
    expectedVersion?: string;
    ip?: string;
  }
): Promise<ServiceError | null> {
  const written = await writeAccessGrants(ctx.asSystem.pg, {
    companyId: ctx.company.id,
    subject: accessSubject(subjectType, subjectId),
    change,
    employeeType,
    expectedVersion,
    actor: ctx.actor,
    actorId: ctx.auditUserId,
    ip
  });
  return written.error;
}

/** Create or rename an employee type with its grants, in one transaction (`saveEmployeeType`, `@carbon/ee`). */
export async function writeEmployeeType(
  ctx: ServiceContext,
  input: Pick<
    Parameters<typeof saveEmployeeType>[1],
    "employeeType" | "grants" | "expectedVersion" | "ip"
  >
): Promise<{ id: string } | ServiceError> {
  const written = await saveEmployeeType(ctx.asSystem.pg, {
    ...input,
    companyId: ctx.company.id,
    actor: ctx.actor,
    actorId: ctx.auditUserId
  });
  if (written.error) return written.error;
  return { id: written.id };
}

/**
 * Record an ITAR certification (entity or user) that expires in 365 days,
 * plus a best-effort audit-log entry with the IP and user agent. Written with
 * the service role: a self-attesting user does not hold settings create.
 */
export async function recordItarCertification(
  ctx: ServiceContext,
  certification: {
    type: "entity" | "user";
    fullLegalName: string;
    title?: string;
    complianceContact?: string;
    ipAddress?: string;
    userAgent?: string;
  }
) {
  const serviceRole = ctx.asSystem.supabase;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  const certifiedAt = datetime.timestamp();
  const expiresAt = parseAbsolute(certifiedAt, "UTC")
    .add({ days: 365 })
    .toAbsoluteString();

  const inserted = await serviceRole
    .from("itarCertification")
    .insert({
      companyId,
      userId,
      type: certification.type,
      docVersion: ITAR_RIDER_VERSION,
      docHash: ITAR_RIDER_SHA256,
      fullLegalName: certification.fullLegalName,
      title: certification.title ?? null,
      complianceContact: certification.complianceContact ?? null,
      certifiedAt,
      ipAddress: certification.ipAddress ?? null,
      userAgent: certification.userAgent ?? null,
      expiresAt,
      createdBy: userId
    })
    .select("id")
    .single();
  if (inserted.error || !inserted.data) {
    return new InternalError({
      message: "Failed to record certification",
      cause: inserted.error
    });
  }

  // Best effort: a company without audit logging has no audit log table; the
  // certification row is the compliance record.
  try {
    await insertAuditLogEntries(serviceRole, companyId, [
      {
        tableName: "itarCertification",
        entityType: "itarCertification",
        entityId: inserted.data.id,
        recordId: inserted.data.id,
        operation: "INSERT",
        actorId: userId,
        metadata: {
          ipAddress: certification.ipAddress,
          userAgent: certification.userAgent
        },
        createdAt: certifiedAt
      }
    ]);
  } catch (err) {
    logger.error("Audit write skipped for a {type} cert acknowledgement", {
      type: certification.type,
      error: err
    });
  }
  return { certificationId: inserted.data.id };
}

/** The first problem, worded for the person who filled the form. */
export function firstIssue(error: z.ZodError) {
  return error.issues[0]?.message ?? "The certification is incomplete";
}
export type ChangelogPanelEntry = {
  guid: string;
  slug: string;
  title: string;
  description: string | null;
};

/**
 * The newest entry in the dispatch ledger (service-role only). `slug` is the
 * last segment of the guid permalink and keys the dismissal flag.
 */
export async function getChangelogPanelEntry(
  serviceRole: SupabaseClient<Database>
): Promise<ChangelogPanelEntry | null> {
  const latest = await serviceRole
    .from("changelogDispatch")
    .select("guid, title, description")
    .order("dispatchedAt", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!latest.data?.title) return null;
  const slug = latest.data.guid.split("/").filter(Boolean).pop() ?? "";
  if (!slug) return null;
  return {
    guid: latest.data.guid,
    slug,
    title: latest.data.title,
    description: latest.data.description
  };
}

export async function getNotificationPreferences(
  client: SupabaseClient<Database>,
  userId: string,
  companyId: string
) {
  // This company's rows plus the user's account-level rows (companyId NULL).
  const rows = await client
    .from("notificationPreference")
    .select("companyId, topic, channel, enabled")
    .eq("userId", userId)
    .or(`companyId.eq.${companyId},companyId.is.null`);
  if (rows.error) return rows;
  return {
    ...rows,
    data: rows.data
      .filter(
        (row) =>
          row.companyId ===
          (isNotificationTopic(row.topic)
            ? notificationPreferenceCompanyId(row.topic, companyId)
            : companyId)
      )
      .map(({ topic, channel, enabled }) => ({ topic, channel, enabled }))
  };
}

export async function upsertNotificationPreference(
  client: SupabaseClient<Database>,
  preference: {
    userId: string;
    companyId: string;
    topic: string;
    channel: NotificationPreferenceChannel;
    enabled: boolean;
  }
) {
  return client.from("notificationPreference").upsert(
    {
      ...preference,
      companyId: isNotificationTopic(preference.topic)
        ? notificationPreferenceCompanyId(
            preference.topic,
            preference.companyId
          )
        : preference.companyId,
      updatedAt: new Date().toISOString()
    },
    { onConflict: "userId,companyId,channel,topic" }
  );
}

/** Reads this browser's push subscription for the user. */
export async function getPushSubscription(
  client: SupabaseClient<Database>,
  args: { userId: string; endpoint: string }
) {
  return client
    .from("pushSubscription")
    .select("id")
    .eq("userId", args.userId)
    .eq("endpoint", args.endpoint)
    .maybeSingle();
}

/** Saves this browser's push subscription for the user. One row per browser;
 * companyId is the company it was enabled from. */
export async function upsertPushSubscription(
  client: SupabaseClient<Database>,
  subscription: {
    userId: string;
    companyId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent: string | null;
  }
) {
  return client
    .from("pushSubscription")
    .upsert(
      { ...subscription, updatedAt: datetime.timestamp() },
      { onConflict: "endpoint" }
    )
    .select("id")
    .single();
}

/** Removes every user's push subscription for a browser endpoint, or every
 * user's but one with `exceptUserId`. Pass the service-role client: RLS shows
 * a user only their own rows. */
export async function deleteBrowserPushSubscriptions(
  client: SupabaseClient<Database>,
  args: { endpoint: string; exceptUserId?: string }
) {
  const query = client
    .from("pushSubscription")
    .delete()
    .eq("endpoint", args.endpoint);
  return args.exceptUserId ? query.neq("userId", args.exceptUserId) : query;
}

/** Removes this browser's push subscription for the user. */
export async function deletePushSubscription(
  client: SupabaseClient<Database>,
  args: { userId: string; endpoint: string }
) {
  return client
    .from("pushSubscription")
    .delete()
    .eq("userId", args.userId)
    .eq("endpoint", args.endpoint);
}

/** Values are removed through `deleteAttributeValue`, which checks who may. */
export async function deleteUserAttributeValue(
  client: SupabaseClient<Database>,
  args: {
    userId: string;
    userAttributeId: string;
    userAttributeValueId: string;
  }
) {
  return requireAffected(
    client
      .from("userAttributeValue")
      .delete()
      .eq("id", args.userAttributeValueId)
      .eq("userAttributeId", args.userAttributeId)
      .eq("userId", args.userId)
      .select("id")
  );
}

export async function getAccount(client: SupabaseClient<Database>, id: string) {
  return client.from("user").select("*").eq("id", id).single();
}

/**
 * Return the connected user's own profile (id, email, name). `userId` is injected by the MCP
 * executor from the OAuth token, so this always resolves to the caller — it is the identity source
 * an OS deployment can use for sign-in (a user who completed Carbon's OAuth has proven control of
 * this account, so its email is a verified sign-in identity).
 */
export async function getCurrentUser(
  client: SupabaseClient<Database>,
  userId: string
) {
  return client
    .from("user")
    .select("id, email, firstName, lastName, fullName, avatarUrl")
    .eq("id", userId)
    .single();
}

export async function getAttributes(
  client: SupabaseClient<Database>,
  userId: string,
  companyId: string,
  isPublic: boolean
) {
  return client
    .from("userAttributeCategory")
    .select(
      `id, name, emoji, companyId,
      userAttribute(id, name, listOptions, canSelfManage,
        attributeDataType(id, isBoolean, isDate, isNumeric, isText, isUser, isFile),
        userAttributeValue(
          id, valueBoolean, valueDate, valueNumeric, valueText, valueUser, valueFile
        )
      )`
    )
    .eq("companyId", companyId)
    .eq("public", isPublic)
    .eq("active", true)
    .eq("userAttribute.active", true)
    .eq("userAttribute.userAttributeValue.userId", userId)
    .order("sortOrder", { foreignTable: "userAttribute", ascending: true });
}

export async function getPrivateAttributes(
  client: SupabaseClient<Database>,
  userId: string,
  companyId: string
) {
  return getAttributes(client, userId, companyId, false);
}

export async function getPublicAttributes(
  client: SupabaseClient<Database>,
  userId: string,
  companyId: string
) {
  return getAttributes(client, userId, companyId, true);
}

export async function getAllAttributeCategories(
  client: SupabaseClient<Database>,
  userId: string,
  companyId: string
) {
  return client
    .from("userAttributeCategory")
    .select(
      `id, name, emoji, companyId,
      userAttribute(id, name, listOptions, canSelfManage,
        attributeDataType(id, isBoolean, isDate, isNumeric, isText, isUser, isFile),
        userAttributeValue(
          id, valueBoolean, valueDate, valueNumeric, valueText, valueUser, valueFile
        )
      )`
    )
    .eq("companyId", companyId)
    .eq("active", true)
    .eq("userAttribute.active", true)
    .eq("userAttribute.userAttributeValue.userId", userId)
    .order("sortOrder", { foreignTable: "userAttribute", ascending: true });
}

export async function getAttributeCategoryWithValues(
  client: SupabaseClient<Database>,
  categoryId: string,
  userId: string,
  companyId: string
) {
  return client
    .from("userAttributeCategory")
    .select(
      `id, name, emoji, companyId, public,
      userAttribute(id, name, listOptions, canSelfManage,
        attributeDataType(id, isBoolean, isDate, isNumeric, isText, isUser, isFile),
        userAttributeValue(
          id, valueBoolean, valueDate, valueNumeric, valueText, valueUser, valueFile
        )
      )`
    )
    .eq("id", categoryId)
    .eq("companyId", companyId)
    .eq("active", true)
    .eq("userAttribute.active", true)
    .eq("userAttribute.userAttributeValue.userId", userId)
    .order("sortOrder", { foreignTable: "userAttribute", ascending: true })
    .single();
}

/** Avatars are changed through `account.avatar.update`, which checks the path. */
export async function updateAvatar(
  client: SupabaseClient<Database>,
  userId: string,
  avatarUrl: string | null
) {
  return requireAffected(
    client
      .from("user")
      .update(
        sanitize({
          avatarUrl
        })
      )
      .eq("id", userId)
      .select("id")
  );
}

/**
 * Save a user's signature path, and delete the file it replaces unless an
 * approval recorded it: an approved document keeps printing the signature its
 * approver had on file when they approved it.
 */
export async function updateSignature(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  userId: string,
  signaturePath: string | null
) {
  const previous = await client
    .from("user")
    .select("signaturePath")
    .eq("id", userId)
    .single();
  if (previous.error) {
    logger.error("Failed to read the signature being replaced", {
      userId,
      error: previous.error
    });
  }

  const saved = await requireAffected(
    client
      .from("user")
      .update({ signaturePath, updatedAt: datetime.timestamp() })
      .eq("id", userId)
      .select("id")
  );
  if (saved.error) return saved;

  const replaced = previous.data?.signaturePath;
  if (!isOwnSignaturePath(userId, replaced) || replaced === signaturePath) {
    return saved;
  }

  const recorded = await db
    .selectFrom("approvalRequest")
    .select("id")
    .where("decisionSignaturePath", "=", replaced)
    .limit(1)
    .executeTakeFirst();
  if (recorded) return saved;

  // The bucket lets a user add files but not delete them.
  const removal = await getCarbonServiceRole()
    .storage.from(SIGNATURES_BUCKET)
    .remove([replaced]);
  if (removal.error) {
    logger.error("Failed to remove the replaced signature", {
      userId,
      path: replaced,
      error: removal.error
    });
  }
  return saved;
}

/**
 * Why a change to a person must be refused because their identity provider
 * owns the field over SCIM and would undo it on its next update, or null
 * when the change may go ahead. Only a field that actually changes is
 * refused, so a profile save that keeps the name still saves the phone.
 * A failed read lets the change through: this keeps the fields in step with
 * the identity provider, it is not an access check.
 */
export async function scimOwnedChangeRefusal(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  userId: string,
  change: { employeeTypeId?: string; firstName?: string; lastName?: string }
): Promise<string | null> {
  const differs = (next: string | undefined, current: string) =>
    next !== undefined && next !== current;
  const owned = await getScimOwnedFields(serviceRole, companyId, userId);
  if (owned.error) {
    logger.error("Failed to read the fields SCIM owns", {
      companyId,
      userId,
      error: owned.error
    });
    return null;
  }

  if (owned.data.employeeType && change.employeeTypeId !== undefined) {
    const employee = await serviceRole
      .from("employee")
      .select("employeeTypeId")
      .eq("id", userId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (employee.error) {
      logger.error("Failed to read the employee type SCIM owns", {
        companyId,
        userId,
        error: employee.error
      });
    }
    if (
      employee.data &&
      differs(change.employeeTypeId, employee.data.employeeTypeId)
    ) {
      return "Your identity provider sets this person's employee type from their groups. Change their groups there.";
    }
  }

  if (
    owned.data.name &&
    (change.firstName !== undefined || change.lastName !== undefined)
  ) {
    const user = await serviceRole
      .from("user")
      .select("firstName, lastName")
      .eq("id", userId)
      .maybeSingle();
    if (user.error) {
      logger.error("Failed to read the name SCIM owns", {
        userId,
        error: user.error
      });
    }
    if (
      user.data &&
      (differs(change.firstName, user.data.firstName) ||
        differs(change.lastName, user.data.lastName))
    ) {
      return "Your identity provider manages this person's name. Change it there.";
    }
  }

  return null;
}

export async function updatePublicAccount(
  client: SupabaseClient<Database>,
  account: {
    id: string;
    firstName: string;
    lastName: string;
    about?: string;
    phone?: string;
  }
) {
  return requireAffected(
    client
      .from("user")
      .update(sanitize(account))
      .eq("id", account.id)
      .select("id")
  );
}

/** Values are set through `upsertAttributeValue`, which checks who may. */
export async function upsertUserAttributeValue(
  client: SupabaseClient<Database>,
  update: {
    userAttributeValueId?: string | undefined;
    userAttributeId: string;
    value: boolean | string | number;
    type: string;
    userId: string;
    updatedBy: string;
  }
) {
  const {
    userAttributeValueId,
    userAttributeId,
    value,
    type,
    userId,
    updatedBy
  } = update;

  let valueUpdate: Record<string, number | string | boolean> = {};

  if (type === "boolean" && typeof value === "boolean") {
    valueUpdate = { valueBoolean: value };
  }

  if (type === "date" && typeof value === "string") {
    valueUpdate = { valueDate: value };
  }

  if (type === "list" && typeof value === "string") {
    valueUpdate = { valueText: value };
  }

  if (type === "numeric" && typeof value === "number") {
    valueUpdate = { valueNumeric: value };
  }

  if (type === "text" && typeof value === "string") {
    valueUpdate = { valueText: value };
  }

  if (type === "user" && typeof value === "string") {
    valueUpdate = { valueUser: value };
  }

  if (type === "customer" && typeof value === "string") {
    valueUpdate = { valueText: value };
  }

  if (type === "supplier" && typeof value === "string") {
    valueUpdate = { valueText: value };
  }

  if (type === "file" && typeof value === "string") {
    valueUpdate = { valueFile: value };
  }

  if (userAttributeValueId) {
    return client
      .from("userAttributeValue")
      .update({
        ...valueUpdate,
        updatedBy
      })
      .eq("id", userAttributeValueId)
      .select("id")
      .single();
  } else {
    return client
      .from("userAttributeValue")
      .insert({
        userAttributeId,
        ...valueUpdate,
        userId,
        createdBy: updatedBy
      })
      .select("id")
      .single();
  }
}

const CHANGELOG_CACHE_KEY = "changelog:latest";

const CHANGELOG_CACHE_TTL_SECONDS = 300;

export async function getCachedChangelogPanelEntry(): Promise<ChangelogPanelEntry | null> {
  const cached = await redis.get(CHANGELOG_CACHE_KEY);
  if (cached) return JSON.parse(cached) as ChangelogPanelEntry;

  const entry = await getChangelogPanelEntry(getCarbonServiceRole());
  if (entry) {
    await redis.set(
      CHANGELOG_CACHE_KEY,
      JSON.stringify(entry),
      "EX",
      CHANGELOG_CACHE_TTL_SECONDS
    );
  }
  return entry;
}

/**
 * Refuses unless the caller may change `userId`'s value of an attribute:
 * anyone with Edit on Attributes may change anyone's; others only their own,
 * of an attribute people manage themselves. Returns the access refusal
 * (`ctx.lacks`) or a failed read of the attribute.
 */
export async function refuseAttributeValueChange(
  ctx: ServiceContext,
  userId: string,
  userAttributeId: string
) {
  const gate = Permissions.People.Attributes.Edit;
  // The self-managed exception matters only to a caller the gate refuses.
  if (ctx.auditUserId === userId && !ctx.can(gate)) {
    // Row security hides a managed attribute from this caller: no row means not self-managed.
    const attribute = await ctx.asCaller.supabase
      .from("userAttribute")
      .select("canSelfManage")
      .eq("id", userAttributeId)
      .eq("active", true)
      .maybeSingle();
    if (attribute.error) {
      return new InternalError({
        message: "Failed to get attribute",
        cause: attribute.error
      });
    }
    if (attribute.data?.canSelfManage) return null;
  }
  return ctx.lacks(gate);
}

// --- Bulk actions of the Employees table --------------------------------
// The action routes call the `queue*` functions with the selected users; the
// background bulk-action job (`~/utils/table-jobs.server`) first narrows each
// chunk of matching users with `selectUsersForBulkAction`, then calls them.

/** Queues the `user-admin` deactivate job for each user. */
export async function queueUserDeactivations(args: {
  userIds: string[];
  companyId: string;
  actorId: string;
  ip?: string;
}) {
  await batchTrigger(
    "user-admin",
    args.userIds.map((id) => ({
      payload: {
        id,
        type: "deactivate" as const,
        companyId: args.companyId,
        actorId: args.actorId,
        ip: args.ip
      }
    }))
  );
}

/** Queues the `user-admin` resend-invite job for each user. */
export async function queueInviteResends(args: {
  userIds: string[];
  companyId: string;
  location: string;
  ip: string;
}) {
  const revokedAt = await readInviteRevocations(
    getCarbonServiceRole(),
    args.companyId,
    args.userIds
  );
  await batchTrigger(
    "user-admin",
    args.userIds.map((id) => ({
      payload: {
        id,
        type: "resend" as const,
        companyId: args.companyId,
        location: args.location,
        ip: args.ip,
        revokedAt: revokedAt.get(id) ?? null
      }
    }))
  );
}

/**
 * The users a bulk action on the Employees table may act on, from the ids
 * the background job read from the list: employees of the company only, by
 * the table's own rule (`canBulkActOnUser`). Reads with the service role, as
 * the action routes and the jobs they queue do, always scoped to the company.
 */
export async function selectUsersForBulkAction(args: {
  action: BulkUserAction;
  userIds: string[];
  companyId: string;
  actorId: string;
}): Promise<{ allowed: string[]; skipped: number }> {
  const serviceRole = getCarbonServiceRole();
  const ids = [...new Set(args.userIds)];
  const rows: {
    id: string | null;
    active: boolean | null;
    email: string | null;
  }[] = [];
  for (const chunk of chunkArray(ids, 100)) {
    const employees = await serviceRole
      .from("employees")
      .select("id, active, email")
      .in("id", chunk)
      .eq("companyId", args.companyId);
    if (employees.error) {
      logger.error("Failed to load the users of a bulk action", {
        companyId: args.companyId,
        error: employees.error
      });
      throw new Error("Failed to load the users of a bulk action");
    }
    rows.push(...employees.data);
  }

  let unrevokedInviteEmails = new Set<string>();
  if (args.action === "invite") {
    const emails = rows.flatMap((row) => (row.email ? [row.email] : []));
    for (const chunk of chunkArray(emails, 100)) {
      const invites = await serviceRole
        .from("invite")
        .select("email")
        .in("email", chunk)
        .eq("companyId", args.companyId)
        .is("acceptedAt", null)
        .is("revokedAt", null);
      if (invites.error) {
        logger.error("Failed to load the invites of a bulk action", {
          companyId: args.companyId,
          error: invites.error
        });
        throw new Error("Failed to load the invites of a bulk action");
      }
      unrevokedInviteEmails = new Set([
        ...unrevokedInviteEmails,
        ...invites.data.map((invite) => invite.email)
      ]);
    }
  }

  const context = { actorId: args.actorId, unrevokedInviteEmails };
  const allowed = rows
    .filter((row) => canBulkActOnUser(args.action, row, context))
    .flatMap((row) => (row.id ? [row.id] : []));
  return { allowed, skipped: ids.length - allowed.length };
}

/** A bulk permission step's caller: the job's company and user, with the claims read fresh for the step. */
type PeopleAccessStep = TableJobContext & { actorClaims: TableJobClaims };

/** "Edit permissions": the same levels over each selected person's own and role's grants. */
export async function bulkEditPeoplePermissions(
  db: Kysely<KyselyDatabase>,
  userIds: string[],
  { grants, addOnly, ip }: z.infer<typeof editPermissionsParams>,
  { companyId, userId, actorClaims }: PeopleAccessStep
): Promise<TableBulkActionResult> {
  const selected = await selectUsersForBulkAction({
    action: "permissions",
    userIds,
    companyId,
    actorId: userId
  });
  const writes = await bulkEditPeople(db, {
    companyId,
    userIds: selected.allowed,
    grants,
    addOnly,
    actorId: userId,
    actorClaims,
    ip
  });
  const result = await peopleAccessResult(db, writes, companyId);
  return { ...result, skipped: selected.skipped + result.skipped };
}

/**
 * "Reset to role": clears the own settings of each person still on the role
 * when their write runs; one who moved to another type meanwhile keeps theirs.
 */
export async function resetPeopleToRole(
  db: Kysely<KyselyDatabase>,
  userIds: string[],
  { employeeTypeId, ip }: z.infer<typeof resetToRoleParams>,
  { companyId, userId, actorClaims }: PeopleAccessStep
): Promise<TableBulkActionResult> {
  const writes = await writePeopleAccess(db, {
    companyId,
    userIds: [...new Set(userIds)],
    actorId: userId,
    actorClaims,
    ip,
    change: { set: [] },
    expectedType: employeeTypeId,
    reason: "role-reset"
  });
  return peopleAccessResult(db, writes, companyId);
}

/**
 * A step's result from each person's write: an `internal` error counts as
 * failed (and is logged here); any other error or no change, as skipped.
 */
async function peopleAccessResult(
  db: Kysely<KyselyDatabase>,
  writes: PersonAccessResult[],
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
    } else if (error.category === "internal") {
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
    db,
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
  db: Kysely<KyselyDatabase>,
  userIds: string[],
  companyId: string
): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  try {
    const rows = await db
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
