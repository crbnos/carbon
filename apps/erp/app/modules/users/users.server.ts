// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { accountProfileValidator } from "@carbon/account";
import {
  defineServiceFn,
  type ErrorCategory
} from "@carbon/api/service-fn.server";
import { paged, payload, unwrap } from "@carbon/api/service-tools.server";
import { CONTROLLED_ENVIRONMENT } from "@carbon/auth";
import { deactivateUser } from "@carbon/auth/users.server";
import { LEVELS, pageById, Permissions } from "@carbon/database/access";
import { Result } from "@carbon/database/postgrest";
import { generateConsolePin, setEmployeePin } from "@carbon/ee/console.server";
import {
  ACCESS_READER_GATE,
  SUBJECT_RULES,
  subjectGates
} from "@carbon/ee/permission-grants";
import {
  adminRemovalRefusal,
  adminTypeChangeRefusal,
  deleteEmployeeType as removeEmployeeType,
  roleAboveActorRefusal,
  subjectEntitlement
} from "@carbon/ee/permissions.server";
import { companyHasFeature } from "@carbon/ee/plan.server";
import {
  ForbiddenError,
  InternalError,
  isServiceError,
  NotFoundError,
  refusal,
  RuleError,
  ValidationError
} from "@carbon/errors";
import {
  batchTrigger,
  type InviteRefresh,
  refreshResentInvite
} from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import { updateSubscriptionQuantityForCompany } from "@carbon/stripe/stripe.server";
import { pluckUnique } from "@carbon/utils/arrays";
import { isAllowedAvatarValue, isOwnAvatarUpload } from "@carbon/utils/avatar";
import { requiresItarEntityCertification } from "@carbon/utils/const";
import { datetime } from "@carbon/utils/datetime";
import { requireAffected } from "@carbon/utils/require-affected";
import { isOwnSignaturePath } from "@carbon/utils/signature";
import { z } from "zod";
import {
  refuseKeyWithout,
  refuseUnlessOwned
} from "~/modules/shared/shared.service";
import { startUsersBulkAction } from "~/utils/table-jobs.server";
import {
  accessVersionField,
  bulkPermissionEditTypes,
  bulkPermissionsGate,
  consolePinValidator,
  convertConsoleOperatorPermission,
  convertOperatorValidator,
  createOperatorValidator,
  deactivateUsersGate,
  employeeAccountCreateGate,
  employeeTypeIdInput,
  grantModule,
  grantsSchema,
  itarEntityCertificationValidator,
  itarUserCertificationValidator,
  permissionsValidator,
  resendInvitesGate,
  US_PERSON_ATTESTATION_REQUIRED,
  userFlagValidator
} from "./users.models";
import * as service from "./users.service";

const logger = getLogger("erp", "users");

/** The error each refused invite refresh answers. */
const REFRESH_REFUSAL = {
  noInvite: "notFound",
  accepted: "rule",
  revoked: "conflict"
} as const satisfies Record<
  Extract<InviteRefresh, { failure: string }>["failure"],
  ErrorCategory
>;
// ---------------------------------------------------------------------------
// Operations (`defineServiceFn`): what the routes, the API and MCP all run
// ---------------------------------------------------------------------------
//
// The invite emails and the audit records show the request's IP, city and
// user agent. They come from `ctx.origin`, which the entry point reads from
// the request's headers, never from the input: a caller cannot set them.

/**
 * Invite an employee: create their account in the company and email them
 * the invite link.
 *
 * @remarks
 * The person gets the employee type's permissions when they accept the
 * invite, which they do from the email, outside the API. Without role
 * authoring (the PERMISSIONS feature), the invite always gets the Admin
 * employee type, whatever was asked for. Only an Admin may invite someone as
 * Admin. A first-time invite writes the employee under the caller's
 * permissions, so it needs Edit on Accounts and Create on Employees as well;
 * an API key without them is refused. In a controlled environment the inviter
 * must attest the person is a U.S. person (a `validation` error otherwise).
 * Once SSO is on, an email outside its domains is refused (a `rule` error). A
 * deactivated or still-invited person is invited again: a new code, and the
 * link already sent stops working. Returns the new employee's user id.
 *
 * @param email - The person's email address. The invite link goes to it.
 * @param firstName - The person's first name.
 * @param lastName - The person's last name.
 * @param employeeType - The employee type that decides the person's permissions. See users_getEmployeeTypes.
 * @param locationId - The person's location. See resources_getLocations.
 * @param usPersonAttestation - Controlled environments only: the inviter attests the person is a U.S. person (22 CFR 120.62). Ignored elsewhere.
 *
 * @mcp
 */
export const inviteEmployee = defineServiceFn({
  input: z.object({
    email: z.string().email(),
    firstName: z.string().min(1),
    lastName: z.string().min(1),
    employeeType: z.string().min(1),
    locationId: z.string().min(1),
    usPersonAttestation: z.boolean().default(false)
  }),
  permission: Permissions.Users.Accounts.Create,
  async run(ctx, input) {
    const refusedKey = refuseKeyWithout(ctx, employeeAccountCreateGate);
    if (refusedKey) return refusedKey;

    const companyId = ctx.company.id;
    const client = ctx.asCaller.supabase;

    let employeeType = input.employeeType;
    const canAuthorRoles = await companyHasFeature(companyId, {
      feature: "PERMISSIONS"
    });
    if (!canAuthorRoles) {
      const adminType = await client
        .from("employeeType")
        .select("id")
        .eq("companyId", companyId)
        .eq("systemType", "Admin")
        .maybeSingle();
      if (adminType.data?.id) employeeType = adminType.data.id;
    }
    // A re-add of a deactivated person moves them off the type they had.
    const existing = await ctx.asSystem.pg
      .selectFrom("employee")
      .innerJoin("user", "user.id", "employee.id")
      .select("employee.employeeTypeId")
      .where("employee.companyId", "=", companyId)
      .where("user.email", "=", input.email.toLowerCase())
      .executeTakeFirst();
    const adminRefused = await adminTypeChangeRefusal(ctx.asSystem.pg, {
      companyId,
      actor: ctx.actor,
      typeIds: [employeeType, existing?.employeeTypeId]
    });
    if (adminRefused) return adminRefused;
    const above = await roleAboveActorRefusal(ctx.asSystem.pg, {
      companyId,
      actor: ctx.actor,
      from: existing?.employeeTypeId ?? null,
      to: employeeType
    });
    if (above) return above;

    // 22 CFR 120.62: the inviter attests the invitee is a U.S. person.
    if (CONTROLLED_ENVIRONMENT && !input.usPersonAttestation) {
      return new ValidationError({ message: US_PERSON_ATTESTATION_REQUIRED });
    }

    const outsideSso = await service.refuseEmailOutsideSso(ctx, input.email);
    if (outsideSso) return outsideSso;

    const created = await service.createEmployeeAccount(
      client,
      ctx.asSystem.pg,
      {
        email: input.email.toLowerCase(),
        firstName: input.firstName,
        lastName: input.lastName,
        employeeType,
        locationId: input.locationId,
        companyId,
        createdBy: ctx.auditUserId,
        attestedBy: CONTROLLED_ENVIRONMENT ? ctx.auditUserId : null,
        attestedAt: CONTROLLED_ENVIRONMENT ? datetime.timestamp() : null
      }
    );
    if (!created.success) {
      return new InternalError({
        message: created.message ?? "Failed to create employee account",
        cause: created
      });
    }

    const sender = await service.inviteSender(ctx);
    if (!sender)
      return new InternalError({ message: "Failed to load company or user" });
    await service.sendInviteEmail(ctx, {
      ...sender,
      email: input.email,
      code: created.code,
      name: `${input.firstName} ${input.lastName}`.trim()
    });
    return { userId: created.userId };
  }
});
/**
 * Invite a customer contact: create their customer portal account and email
 * them the invite link.
 *
 * @remarks
 * The contact must be one of the customer's contacts and have an email
 * address. The person gets the customer portal permissions when they accept
 * the invite, which they do from the email, outside the API. A person who
 * already has an account or a pending invite in the company is refused (a
 * `conflict` error): users_resendInvites sends a pending invite again. A
 * person whose account was deactivated is invited again. The account is
 * written under the caller's permissions, so the caller also needs Edit on
 * Customers. Returns the new account's user id.
 *
 * @param customerContactId - The customer contact to invite. See sales_getCustomerContacts.
 * @param customerId - The contact's customer. See sales_getCustomers.
 *
 * @mcp
 */
export const inviteCustomerContact = defineServiceFn({
  input: z.object({
    customerContactId: z.string().min(1),
    customerId: z.string().min(1)
  }),
  permission: Permissions.Users.Accounts.Create,
  async run(ctx, { customerContactId, customerId }) {
    const lacking = ctx.lacks(Permissions.Sales.Customers.Edit);
    if (lacking) return lacking;
    const uninvitable = await service.refuseUninvitableContact(ctx, {
      role: "customer",
      id: customerContactId,
      customerId
    });
    if (uninvitable) return uninvitable;

    const created = await service.createCustomerAccount(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      {
        id: customerContactId,
        customerId,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      }
    );
    if (!created.success) {
      return new InternalError({
        message: created.message ?? "Failed to create customer account",
        cause: created
      });
    }
    return service.emailAccountInvite(ctx, created);
  }
});

/**
 * Invite a supplier contact: create their supplier portal account and email
 * them the invite link.
 *
 * @remarks
 * The contact must be one of the supplier's contacts and have an email
 * address. The person gets the supplier portal permissions when they accept
 * the invite, which they do from the email, outside the API. A person who
 * already has an account or a pending invite in the company is refused (a
 * `conflict` error): users_resendInvites sends a pending invite again. A
 * person whose account was deactivated is invited again. The account is
 * written under the caller's permissions, so the caller also needs Edit on
 * Suppliers. Returns the new account's user id.
 *
 * @param supplierContactId - The supplier contact to invite. See purchasing_getSupplierContacts.
 * @param supplierId - The contact's supplier. See purchasing_getSuppliers.
 *
 * @mcp
 */
export const inviteSupplierContact = defineServiceFn({
  input: z.object({
    supplierContactId: z.string().min(1),
    supplierId: z.string().min(1)
  }),
  permission: Permissions.Users.Accounts.Create,
  async run(ctx, { supplierContactId, supplierId }) {
    const lacking = ctx.lacks(Permissions.Purchasing.Suppliers.Edit);
    if (lacking) return lacking;
    const uninvitable = await service.refuseUninvitableContact(ctx, {
      role: "supplier",
      id: supplierContactId,
      supplierId
    });
    if (uninvitable) return uninvitable;

    const created = await service.createSupplierAccount(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      {
        id: supplierContactId,
        supplierId,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      }
    );
    if (!created.success) {
      return new InternalError({
        message: created.message ?? "Failed to create supplier account",
        cause: created
      });
    }
    return service.emailAccountInvite(ctx, created);
  }
});

/**
 * Send invites again.
 *
 * @remarks
 * For a person who is invited and has not accepted, or whose account was
 * deactivated: what the Employees, Customers and Suppliers lists offer it
 * on. One user is re-invited at once: the invite gets a new code (the link
 * already sent stops working), its acceptance and revocation are cleared,
 * and its `createdAt` restarts the controlled-environment expiry. Several
 * users are queued as a job (`queued: true`), which sends the emails a few
 * moments later. Refused, for every user, when one is on the Admin type and
 * the caller is not an Admin (a `forbidden` error), has no invite here (a
 * `notFound` error), has an active account in the company, or was a customer
 * or supplier contact whose account was deactivated (a `rule` error; invite
 * that contact again with users_inviteCustomerContact or
 * users_inviteSupplierContact). An invite revoked after this call read it is
 * not sent (a `conflict` error for one user; the job skips it for several).
 *
 * @param userIds - The users to invite again, at least one. See users_getEmployees (status Invited or Inactive), users_getCustomers and users_getSuppliers.
 *
 * @mcp
 */
export const resendInvites = defineServiceFn({
  input: z.object({
    userIds: z.array(z.string().min(1)).min(1)
  }),
  permission: resendInvitesGate,
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const userIds = pluckUnique(input.userIds, (id) => id);
    // Accepting brings a deactivated person back on the type they kept: an Admin's is an Admin's call.
    const adminRefused = await adminRemovalRefusal(ctx.asSystem.pg, {
      companyId,
      actor: ctx.actor,
      userIds
    });
    if (adminRefused) return adminRefused;
    // Each invite's revocation as read here: the refresh clears only that one.
    const reinvitable = await service.readReinviteRevocations(ctx, userIds);
    if (reinvitable.isErr()) return reinvitable.error;
    const revokedAt = reinvitable.value;
    if (userIds.length > 1) {
      const queued = await Result.tryPromise({
        try: () =>
          batchTrigger(
            "user-admin",
            userIds.map((id) => ({
              payload: {
                id,
                type: "resend" as const,
                companyId,
                ...service.inviteOrigin(ctx.origin),
                revokedAt: revokedAt.get(id) ?? null
              }
            }))
          ),
        catch: (cause) =>
          new InternalError({ message: "Failed to reinvite users", cause })
      });
      if (queued.isErr()) return queued.error;
      return { queued: true };
    }

    const [userId] = userIds;
    const serviceRole = ctx.asSystem.supabase;
    const [company, user] = await Promise.all([
      serviceRole.from("company").select("name").eq("id", companyId).single(),
      serviceRole
        .from("user")
        .select("email, fullName")
        .eq("id", userId)
        .single()
    ]);
    if (!company.data || !user.data) {
      return new InternalError({ message: "Failed to load company or user" });
    }

    // An acceptance or a revoke since the check above fails the refresh: no
    // new code, no email.
    const email = user.data.email;
    const refresh = await Result.tryPromise({
      try: () =>
        refreshResentInvite(serviceRole, {
          userId,
          email,
          companyId,
          revokedAt: revokedAt.get(userId) ?? null
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to refresh invite", cause })
    });
    if (refresh.isErr()) return refresh.error;
    const refreshed = refresh.value;
    if ("failure" in refreshed) {
      return refusal(REFRESH_REFUSAL[refreshed.failure], {
        message: refreshed.message
      });
    }

    const inviter = await serviceRole
      .from("user")
      .select("email, fullName")
      .eq("id", refreshed.createdBy)
      .single();

    await service.sendInviteEmail(ctx, {
      companyName: company.data.name,
      invitedBy: {
        email: inviter.data?.email ?? user.data.email,
        fullName: inviter.data?.fullName ?? null
      },
      email: user.data.email,
      code: refreshed.code,
      name: user.data.fullName ?? ""
    });
    return { queued: false };
  }
});

/**
 * Revoke pending invites, so the links already sent stop working.
 *
 * @remarks
 * Revoking deactivates the user, so it needs Full on Accounts, as the
 * lists' Revoke Invite does. Only an invite not yet accepted is taken:
 * every user must have an invite here that is not accepted, and no membership
 * in the company (an employee who already joined is deactivated with
 * users_deactivateUsers). Every invite still pending is marked revoked first,
 * and only its user is deactivated: an invite accepted in the meantime is
 * left alone. An invite already revoked is not revoked again, but its user is
 * deactivated again, which finishes a deactivation that did not run. One user
 * is deactivated at once (and, on Cloud, the subscription's seat count
 * updated); several are deactivated by a job, which skips a user whose invite
 * was sent again or accepted since. A deactivation that fails before it
 * changes the account leaves the invite pending; one that may have changed
 * it, or could not be queued, leaves the invite revoked, and the job or a
 * revoke sent again finishes it. Each revocation that stands is written to
 * the audit log when the company keeps one. Returns how many invites this
 * call revoked.
 *
 * @param userIds - The invited users, from 1 to 100. See users_getEmployees (status Invited) and users_getUnrevokedInviteEmails.
 *
 * @mcp destructive
 */
export const revokeInvites = defineServiceFn({
  input: z.object({
    userIds: z.array(z.string().min(1)).min(1).max(100)
  }),
  permission: Permissions.Users.Accounts.Full,
  async run(ctx, { userIds }) {
    const pending = await service.readRevocableInvites(ctx, userIds);
    if (pending.isErr()) return pending.error;

    const revokedAt = datetime.timestamp();
    const stamped = await service.stampPendingInvites(
      ctx,
      pending.value,
      revokedAt
    );
    if (stamped.isErr()) return stamped.error;

    // Each user to deactivate, with the revocation its job must still find:
    // this call's, or an earlier one's whose deactivation may not have run.
    const stampedIds = new Set(stamped.value);
    const toDeactivate = pending.value
      .filter(
        (invite) => invite.revokedAt !== null || stampedIds.has(invite.inviteId)
      )
      .map((invite) => ({
        id: invite.userId,
        revokedAt: invite.revokedAt ?? revokedAt
      }));

    // One user is deactivated here; several, or one whose deactivation threw
    // after its writes, by the job.
    const deactivated =
      toDeactivate.length === 1
        ? await service.deactivateRevokedUser(ctx, toDeactivate[0].id)
        : "queue";
    if (isServiceError(deactivated)) {
      await service.restoreStampedInvites(ctx, stamped.value, revokedAt);
      return deactivated;
    }

    const unqueued =
      deactivated === "queue"
        ? await service.queueRevokedDeactivations(ctx, toDeactivate)
        : null;
    await service.auditRevokedInvites(ctx, stamped.value, revokedAt);
    if (unqueued) return unqueued;
    return { revoked: stamped.value.length };
  }
});

/**
 * Deactivate users in the company: remove their access and their grants
 * here.
 *
 * @remarks
 * Takes employees, customer accounts and supplier accounts, active or still
 * invited. Each user loses their membership, their permissions and their
 * groups in the company, and their open invite here is revoked. An
 * employee's job record (title, location, manager) stays. Refuses the
 * caller's own account, an Admin's unless the caller is an Admin, the
 * company's last active Admin (both a `forbidden` error, or `conflict` when
 * the Admin type changed meanwhile), and a user with no
 * membership, account or invite in the company (a `notFound` error). One
 * user is deactivated at once, and
 * `message` says how it went; several are deactivated by a job
 * (`queued: true`) a few moments later. To give an employee access back,
 * send the invite again (users_resendInvites); a customer or supplier
 * contact is invited again with users_inviteCustomerContact or
 * users_inviteSupplierContact.
 *
 * @param userIds - The users to deactivate, at least one. See users_getEmployees, users_getCustomers and users_getSuppliers.
 *
 * @mcp destructive
 */
export const deactivateUsers = defineServiceFn({
  input: z.object({
    userIds: z.array(z.string().min(1)).min(1)
  }),
  permission: deactivateUsersGate,
  async run(ctx, { userIds }) {
    const companyId = ctx.company.id;
    const { ip } = ctx.origin;
    const actorId = ctx.auditUserId;
    if (userIds.includes(actorId)) {
      return new RuleError({ message: "You cannot deactivate yourself" });
    }
    const adminRefused = await adminRemovalRefusal(ctx.asSystem.pg, {
      companyId,
      actor: ctx.actor,
      userIds
    });
    if (adminRefused) return adminRefused;
    const outside = await service.refuseUnlessCompanyUsers(ctx, userIds);
    if (outside) return outside;

    if (userIds.length === 1) {
      const result = await deactivateUser(ctx.asSystem.pg, {
        userId: userIds[0],
        companyId,
        actorId,
        ip
      });
      if (result.isErr()) return result.error;
      return { queued: false, message: result.value.message };
    }

    const queued = await Result.tryPromise({
      try: () =>
        batchTrigger(
          "user-admin",
          userIds.map((id) => ({
            payload: { id, type: "deactivate" as const, companyId, actorId, ip }
          }))
        ),
      catch: (cause) =>
        new InternalError({ message: "Failed to deactivate users", cause })
    });
    if (queued.isErr()) return queued.error;
    return {
      queued: true,
      message: "Success. Please check back in a few moments."
    };
  }
});

/**
 * Change an employee's employee type and replace their overrides in the
 * company.
 *
 * @remarks
 * Needs role authoring (the PERMISSIONS feature). The employee and the type
 * must both be the company's. Access is the role's grants with these
 * overrides on top. The move and the overrides are one write and one entry in
 * the permission audit log, which records the request's IP.
 *
 * @param expectedVersion - The `accessVersion` from getAccessGrants. When the
 * person's employee type or own settings changed since, the save is refused.
 */
export const updateEmployeePermissions = defineServiceFn({
  input: z.object({
    id: z.string().min(1),
    employeeType: z.string().min(1),
    grants: grantsSchema,
    expectedVersion: accessVersionField
  }),
  permission: subjectGates("Edit").person,
  async run(ctx, { id, employeeType, grants, expectedVersion }) {
    const scimRefusal = await service.scimOwnedChangeRefusal(
      ctx.asSystem.supabase,
      ctx.company.id,
      id,
      { employeeTypeId: employeeType }
    );
    if (scimRefusal) return new RuleError({ message: scimRefusal });

    const refused = await service.saveAccessGrants(ctx, {
      subjectType: "person",
      subjectId: id,
      change: { set: grants },
      employeeType,
      expectedVersion,
      ip: ctx.origin.ip
    });
    if (refused) return refused;
    return { id };
  }
});

/**
 * Apply the same overrides to several employees in the company, in the
 * background.
 *
 * @remarks
 * Needs role authoring (the PERMISSIONS feature). Starts the Employees
 * table's "Edit permissions" job: each person is written in their own
 * transaction and to the permission audit log, and the caller is notified
 * when it ends. A user who is not an employee of the company is skipped.
 * `editType: "add"` only raises a level; `"update"` sets it. An API key
 * cannot start it. Returns how many people it was started for (`count`).
 *
 * @param userIds - The employees to change. See users_getEmployees.
 *
 * @mcp
 */
export const bulkUpdatePermissions = defineServiceFn({
  input: z.object({
    editType: z.enum(bulkPermissionEditTypes),
    userIds: z.array(z.string().min(1)).min(1),
    grants: grantsSchema
  }),
  permission: bulkPermissionsGate,
  async run(ctx, { editType, userIds, grants }) {
    const unentitled = await subjectEntitlement(ctx.company.id, "person");
    if (unentitled) return unentitled;
    return startUsersBulkAction(
      ctx,
      "users.permissions",
      [...new Set(userIds)],
      { grants, addOnly: editType === "add", ip: ctx.origin.ip }
    );
  }
});

/**
 * Reset every active member of an employee type who has their own settings to
 * the type's access, in the background.
 *
 * @remarks
 * Needs no plan feature: clearing own settings only takes access away. Starts
 * the Employees table's "Reset to role" job, which notifies the caller when it
 * ends. A person moved to another type before the job reaches them keeps their
 * settings. Refused when nobody on the type has their own settings. An API key
 * cannot start it. Returns how many people it was started for (`count`).
 *
 * @param employeeTypeId - The employee type. See users_getEmployeeTypes.
 *
 * @mcp destructive
 */
export const resetEmployeeTypeOverrides = defineServiceFn({
  input: employeeTypeIdInput,
  permission: bulkPermissionsGate,
  async run(ctx, { employeeTypeId }) {
    const userIds = await service.readRoleOverrideIds(
      ctx.asSystem.pg,
      ctx.company.id,
      employeeTypeId
    );
    if (userIds.length === 0) {
      return new RuleError({
        message: "Nobody on this employee type has their own settings"
      });
    }
    return startUsersBulkAction(ctx, "users.resetToRole", userIds, {
      employeeTypeId,
      ip: ctx.origin.ip
    });
  }
});

/**
 * Create an employee type with its permissions.
 *
 * @remarks
 * Needs role authoring (the PERMISSIONS feature). The type and its grants
 * are written in one transaction: when the grants fail, no type is created.
 */
export const createEmployeeType = defineServiceFn({
  input: z.object({
    name: z.string().trim().min(1),
    grants: grantsSchema
  }),
  // Edit, not Create: the grants are written without RLS, which asks Edit of
  // a grant write.
  permission: subjectGates("Edit").role,
  async run(ctx, { name, grants }) {
    return service.writeEmployeeType(ctx, {
      employeeType: { name },
      grants
    });
  }
});

/**
 * Rename an employee type and replace its grants.
 *
 * @remarks
 * Needs role authoring (the PERMISSIONS feature). Refused when the type is
 * not the company's. One transaction, as for `createEmployeeType`.
 *
 * @param expectedVersion - The `accessVersion` from getAccessGrants. When the
 * type's name or grants changed since, the save is refused.
 */
export const updateEmployeeType = defineServiceFn({
  input: z.object({
    id: z.string().min(1),
    name: z.string().trim().min(1),
    grants: grantsSchema,
    expectedVersion: accessVersionField
  }),
  permission: subjectGates("Edit").role,
  async run(ctx, { id, name, grants, expectedVersion }) {
    return service.writeEmployeeType(ctx, {
      employeeType: { id, name },
      grants,
      expectedVersion
    });
  }
});

/**
 * Delete an employee type.
 *
 * @remarks
 * Needs role authoring (the PERMISSIONS feature). A protected type (Admin,
 * Console Operator) is never deleted.
 */
export const deleteEmployeeType = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: subjectGates("Full").role,
  async run(ctx, { id }) {
    const deleted = await removeEmployeeType(ctx.asCaller.supabase, {
      companyId: ctx.company.id,
      id
    });
    return deleted.error ?? { id };
  }
});

/**
 * What an employee can do on each page, and the grant that decides it: the
 * Admin type, their own override, or their role.
 */
export const getEffectiveAccess = defineServiceFn({
  input: z.object({ userId: z.string().min(1) }),
  permission: subjectGates("View").person,
  async run(ctx, { userId }) {
    const access = await service.readEffectiveAccess(ctx, userId);
    if (!access)
      return new NotFoundError({ message: SUBJECT_RULES.person.notFound });
    return access;
  }
});

/**
 * The employees whose level on a page reaches `level`, and, with the
 * settings view, the API keys.
 */
export const getPageAccessHolders = defineServiceFn({
  input: z.object({
    page: z
      .string()
      .min(1)
      .refine((page) => pageById(page) !== undefined, {
        message: "Unknown page"
      }),
    level: z.enum(LEVELS)
  }),
  permission: ACCESS_READER_GATE,
  async run(ctx, { page, level }) {
    return service.readPageAccessHolders(ctx, page, level);
  }
});

/**
 * Every role's grants in the company.
 *
 * @remarks
 * The person access editor reads them too (what each employee type would
 * give the person), so an Accounts viewer may read them without the
 * Employee Types page.
 */
export const getRoleGrants = defineServiceFn({
  input: z.object({}),
  permission: ACCESS_READER_GATE,
  async run(ctx) {
    return service.readRoleGrants(ctx);
  }
});

/**
 * Per role, how many of its active members have their own settings.
 *
 * @param employeeTypeId - Count this role only.
 */
export const getRoleOverrideCounts = defineServiceFn({
  input: z.object({ employeeTypeId: z.string().min(1).optional() }),
  permission: ACCESS_READER_GATE,
  async run(ctx, { employeeTypeId }) {
    return service.readRoleOverrideCounts(
      ctx.asSystem.pg,
      ctx.company.id,
      employeeTypeId
    );
  }
});

/** The active members of a role who have their own settings. */
export const getRoleOverridePeople = defineServiceFn({
  input: employeeTypeIdInput,
  permission: ACCESS_READER_GATE,
  async run(ctx, { employeeTypeId }) {
    return service.readRoleOverridePeople(
      ctx.asSystem.pg,
      ctx.company.id,
      employeeTypeId
    );
  }
});

/**
 * The grants of a role, a person or an API key in the company, and their
 * `accessVersion`: send it back as `expectedVersion` so a save over a newer
 * change is refused.
 */
export const getAccessGrants = defineServiceFn({
  input: z.object({
    subjectType: permissionsValidator.shape.subjectType,
    subjectId: z.string().min(1)
  }),
  permission: { by: "subjectType", rules: subjectGates("View") },
  async run(ctx, { subjectType, subjectId }) {
    return service.readAccessGrants(ctx, subjectType, subjectId);
  }
});

/**
 * Replace the grants of a role, a person or an API key with the given set.
 *
 * @remarks
 * Each grant names a module and, optionally, one of its pages, with a level:
 * None, View, Create, Edit or Full. A null level stores no grant, so the
 * subject inherits; None removes access. A role edit applies to everyone on
 * the role at once. Roles and people need role authoring (the PERMISSIONS
 * feature), API keys the API_KEYS feature.
 *
 * @param expectedVersion - The `accessVersion` from getAccessGrants. It covers
 * the subject's grants and a person's employee type or a role's name; when any
 * changed since, the save is refused.
 */
export const upsertAccessGrants = defineServiceFn({
  input: permissionsValidator.extend({ expectedVersion: accessVersionField }),
  permission: { by: "subjectType", rules: subjectGates("Edit") },
  async run(ctx, { subjectType, subjectId, grants, expectedVersion }) {
    const refused = await service.saveAccessGrants(ctx, {
      subjectType,
      subjectId,
      change: { set: grants },
      expectedVersion,
      ip: ctx.origin.ip
    });
    if (refused) return refused;
    return { subjectType, subjectId };
  }
});

/**
 * Remove one grant of a role, a person or an API key, so the subject inherits
 * that module or page again.
 */
export const deleteAccessGrant = defineServiceFn({
  input: z.object({
    subjectType: permissionsValidator.shape.subjectType,
    subjectId: z.string().min(1),
    module: grantModule,
    page: z.string().min(1).nullable()
  }),
  permission: { by: "subjectType", rules: subjectGates("Edit") },
  async run(ctx, { subjectType, subjectId, module, page }) {
    const refused = await service.saveAccessGrants(ctx, {
      subjectType,
      subjectId,
      change: { remove: { module, page } },
      ip: ctx.origin.ip
    });
    if (refused) return refused;
    return { subjectType, subjectId };
  }
});

// A member without the prefix would be dropped silently by the write.
const groupMembers = z
  .array(
    z.string().regex(/^(user|group)_.+/, {
      message: "A member is user_<id> or group_<id>"
    })
  )
  .min(1);

/**
 * Create a group with its members.
 *
 * @remarks
 * Needs Create on Groups, as the New Group form does. Members are users
 * (`user_<id>`) and groups (`group_<id>`), each the company's (a `notFound`
 * error otherwise); a member sent twice is saved once. The group and its
 * members are saved together, or neither is.
 *
 * @param name - The group's name.
 * @param selections - The members, at least one: `user_<userId>` (see users_getEmployees) or `group_<groupId>` (see users_getGroups).
 *
 * @mcp
 */
export const createGroup = defineServiceFn({
  input: z.object({ name: z.string().trim().min(1), selections: groupMembers }),
  permission: Permissions.Users.Groups.Create,
  async run(ctx, { name, selections }) {
    const members = service.groupMembersOf(selections);
    const foreign = await service.refuseForeignGroupMembers(ctx, members);
    if (foreign) return foreign;

    const inserted = await Result.tryPromise({
      try: () =>
        service.insertGroupWithMembers(ctx.asSystem.pg, {
          name,
          companyId: ctx.company.id,
          members
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to create the group", cause })
    });
    if (inserted.isErr()) return inserted.error;
    return { id: inserted.value };
  }
});

/**
 * Rename a group and replace its members.
 *
 * @remarks
 * Needs Edit on Groups. The members sent replace every member the group
 * had, in one write with the name. Each member must be the company's (a
 * `notFound` error otherwise) and a group is never its own member (a
 * `validation` error); a member sent twice is saved once. Refused when the
 * group is not the company's.
 *
 * @param id - The group. See users_getGroups.
 * @param name - The group's name.
 * @param selections - Every member, at least one: `user_<userId>` (see users_getEmployees) or `group_<groupId>` (see users_getGroups).
 *
 * @mcp
 */
export const updateGroup = defineServiceFn({
  input: z.object({
    id: z.string().min(1),
    name: z.string().trim().min(1),
    selections: groupMembers
  }),
  permission: Permissions.Users.Groups.Edit,
  async run(ctx, { id, name, selections }) {
    const missing = await refuseUnlessOwned(ctx, "group", { id });
    if (missing) return missing;
    const members = service.groupMembersOf(selections);
    const foreign = await service.refuseForeignGroupMembers(ctx, members, id);
    if (foreign) return foreign;

    const replaced = await Result.tryPromise({
      try: () =>
        service.replaceGroup(ctx.asSystem.pg, {
          id,
          name,
          companyId: ctx.company.id,
          members
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to update group", cause })
    });
    if (replaced.isErr()) return replaced.error;
    if (!replaced.value) {
      return new NotFoundError({ message: "Group not found" });
    }
    return { id };
  }
});

/**
 * Add a console operator: a PIN-only person who pins in at MES consoles.
 *
 * @remarks
 * The operator gets the company's Console Operator employee type and a 4-digit
 * PIN: the one given, or a generated one. An easy PIN is refused. The PIN is
 * stored only as a hash and returned once. The
 * subscription's seat count is updated. When the PIN cannot be set, the
 * operator stays and the error says to reset the PIN.
 * @param pin - The PIN to give. Leave it out to generate one.
 */
export const addConsoleOperator = defineServiceFn({
  input: createOperatorValidator,
  permission: Permissions.Users.Operators.Create,
  async run(ctx, { firstName, lastName, locationId, pin: chosenPin }) {
    const companyId = ctx.company.id;
    const operatorType = await ctx.asSystem.supabase
      .from("employeeType")
      .select("id")
      .eq("companyId", companyId)
      .eq("systemType", "Console Operator")
      .single();
    if (operatorType.error || !operatorType.data) {
      return new InternalError({
        message: "Console Operator employee type not found. Run the migration.",
        cause: operatorType.error
      });
    }

    // The rows are written outside RLS: hold the caller to the employee and
    // employeeJob insert policies.
    const lacking = ctx.lacks(employeeAccountCreateGate);
    if (lacking) return lacking;
    // The PIN comes back to the caller, who can then act as the operator.
    const above = await roleAboveActorRefusal(ctx.asSystem.pg, {
      companyId,
      actor: ctx.actor,
      from: null,
      to: operatorType.data.id
    });
    if (above) return above;

    const created = await service.createConsoleOperator(ctx.asSystem.pg, {
      firstName,
      lastName,
      employeeType: operatorType.data.id,
      locationId,
      companyId
    });
    if (!created.success) {
      return new InternalError({
        message: created.message,
        cause: created.cause
      });
    }

    const pin = chosenPin ?? generateConsolePin();
    const pinned = await Result.tryPromise({
      try: () =>
        setEmployeePin(ctx.asSystem.pg, {
          employeeId: created.userId,
          companyId,
          pin,
          updatedBy: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (pinned.isErr()) {
      await updateSubscriptionQuantityForCompany(companyId);
      return new InternalError({
        message:
          "Operator created, but the PIN could not be set. Use Reset PIN.",
        cause: pinned.error
      });
    }

    await updateSubscriptionQuantityForCompany(companyId);
    return { userId: created.userId, name: created.name, pin };
  }
});

/**
 * Give a person a new console PIN. Their old PIN stops working at once.
 *
 * @remarks
 * A PIN pins in as that person at any MES console, with their access, so
 * resetting one hands over their shop-floor identity. Operators Edit covers a
 * console operator (the Console Operator type); anyone else also needs Edit on
 * Accounts and on Settings → People. Only an Admin resets an Admin's PIN, and
 * no one resets the PIN of someone with more access than they hold on any page
 * (`pinResetRefusal`). The new PIN is the one given, or a generated one; an
 * easy PIN is refused. It is stored only as a hash and returned once.
 * @param pin - The PIN to give. Leave it out to generate one.
 */
export const resetConsoleOperatorPin = defineServiceFn({
  input: consolePinValidator.extend({ operatorId: z.string().min(1) }),
  permission: Permissions.Users.Operators.Edit,
  async run(ctx, { operatorId, pin: chosenPin }) {
    const refused = await service.refusePinReset(ctx, operatorId);
    if (refused) return refused;

    const pin = chosenPin ?? generateConsolePin();
    const pinned = await Result.tryPromise({
      try: () =>
        setEmployeePin(ctx.asSystem.pg, {
          employeeId: operatorId,
          companyId: ctx.company.id,
          pin,
          updatedBy: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to reset PIN", cause })
    });
    if (pinned.isErr()) return pinned.error;
    return { pin };
  }
});

/**
 * Turn a console operator into a full user: a sign-in account under a real
 * email, the chosen employee type, and an invite email.
 *
 * @remarks
 * Needs Accounts Edit as well as Operators Edit: it moves the person to an
 * employee type. When the grant write refuses, nothing is converted. The
 * permission audit log records the request's IP.
 */
export const convertConsoleOperator = defineServiceFn({
  input: convertOperatorValidator.extend({
    operatorId: z.string().min(1)
  }),
  permission: convertConsoleOperatorPermission,
  async run(ctx, { operatorId, email, employeeType }) {
    const refused = await service.convertConsoleOperatorToUser(ctx, {
      userId: operatorId,
      email,
      employeeType,
      ip: ctx.origin.ip
    });
    if (refused) return refused;
    return { id: operatorId };
  }
});

const RIDER_SIGNER =
  "The Rider must be accepted by a representative of the company it binds.";

/**
 * Accept the ITAR Rider on behalf of the company.
 *
 * @remarks
 * It unblocks the whole company's controlled-environment gate, so it needs
 * Edit on Accounts, and the signer must be a real person of the company: an
 * API key signs as no one, and Carbon staff (who hold Edit on Accounts in
 * companies they set up) cannot bind a customer.
 */
export const certifyItarEntity = defineServiceFn({
  input: z.object({
    authorityToBind: z.boolean(),
    acceptRider: z.boolean(),
    fullLegalName: z.string(),
    title: z.string(),
    complianceContact: z.string()
  }),
  permission: Permissions.Users.Accounts.Edit,
  async run(ctx, form) {
    if (ctx.actor.type !== "user")
      return new ForbiddenError({ message: RIDER_SIGNER });
    const signer = await ctx.asSystem.supabase
      .from("user")
      .select("email")
      .eq("id", ctx.actor.userId)
      .single();
    const email = signer.data?.email;
    if (!email || !requiresItarEntityCertification(email)) {
      return new ForbiddenError({ message: RIDER_SIGNER });
    }

    const parsed = itarEntityCertificationValidator.safeParse(form);
    if (!parsed.success) {
      return new ValidationError({
        message: service.firstIssue(parsed.error)
      });
    }
    return service.recordItarCertification(ctx, {
      type: "entity",
      fullLegalName: parsed.data.fullLegalName,
      title: parsed.data.title,
      complianceContact: parsed.data.complianceContact,
      ipAddress: ctx.origin.ip,
      userAgent: ctx.origin.userAgent
    });
  }
});

/** Certify that the caller is a U.S. person, for the controlled environment. */
export const certifyItarUser = defineServiceFn({
  input: z.object({
    certifyUsPerson: z.boolean(),
    agreeNotify: z.boolean(),
    understandPenalty: z.boolean(),
    fullLegalName: z.string()
  }),
  permission: "employee",
  async run(ctx, form) {
    const parsed = itarUserCertificationValidator.safeParse(form);
    if (!parsed.success) {
      return new ValidationError({
        message: service.firstIssue(parsed.error)
      });
    }
    return service.recordItarCertification(ctx, {
      type: "user",
      fullLegalName: parsed.data.fullLegalName,
      ipAddress: ctx.origin.ip,
      userAgent: ctx.origin.userAgent
    });
  }
});
/**
 * Say whether the company and the caller hold a valid ITAR certification.
 *
 * @remarks
 * Returns `entityCertified` (the company has an unexpired entity Rider
 * acceptance) and `userCertified` (the caller has an unexpired user
 * attestation). A person needs both to enter a controlled environment.
 *
 * @mcp read
 */
export const getItarCertificationStatus = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Settings.ItarCertifications.View,
  async run(ctx) {
    return await service.getItarCertificationStatus(
      ctx.asCaller.supabase,
      ctx.company.id,
      ctx.auditUserId
    );
  }
});

/**
 * Get the company's latest ITAR entity Rider acceptance, or null.
 *
 * @remarks
 * Returns who accepted it, when, and its document version and expiry, even
 * when expired. Null when nobody has accepted one.
 *
 * @mcp read
 */
export const getItarEntityCertification = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getItarEntityCertification(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * List every active employee with their latest ITAR user certification.
 *
 * @remarks
 * Each row has the document version, the date certified and the expiry, all
 * null for an employee who never certified.
 *
 * @mcp read
 */
export const getItarCertificationReport = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Settings.ItarCertifications.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getItarCertificationReport(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * Delete a group.
 *
 * @remarks
 * Removes the group with `groupId`. Refused when no group has that id or the
 * caller cannot delete it.
 *
 * @param groupId - The group. See users_getGroups.
 *
 * @mcp destructive
 */
export const deleteGroup = defineServiceFn({
  input: z.looseObject({ groupId: z.string() }),
  permission: Permissions.Users.Groups.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteGroup(ctx.asCaller.supabase, input.groupId)
    );
  }
});

/**
 * List the customer portal accounts, with each user and their customer.
 *
 * @remarks
 * Sorted by last name.
 *
 * @param search - Part of the user's full name.
 *
 * @mcp read
 */
export const getCustomers = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Users.Accounts.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getCustomers(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get one employee's record, with name, email and status.
 *
 * @param id - The employee's user id.
 *
 * @mcp read
 */
export const getEmployee = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Users.Accounts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      // As the system: no policy lets a caller read `invite`, which decides Invited.
      await service.getEmployee(ctx.asSystem.supabase, input.id, ctx.company.id)
    );
  }
});

/**
 * List the email addresses of invites that are pending.
 *
 * @remarks
 * An invite is pending when it was neither accepted nor revoked.
 *
 * @mcp read
 */
export const getUnrevokedInviteEmails = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Users.Accounts.View,
  async run(ctx) {
    return unwrap(
      ctx,
      // No policy lets a caller read `invite`: it holds each invite's code.
      await service.getUnrevokedInviteEmails(
        ctx.asSystem.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * List the ids of this company's users who have a verified authenticator.
 *
 * @mcp read
 */
export const getUsersWithVerifiedMfa = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Users.Accounts.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getUsersWithVerifiedMfa(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * List employees with their type, status and contact details.
 *
 * @remarks
 * Active and Invited employees by default; a `status` filter (Active,
 * Invited or Inactive) replaces that default. Sorted by last name.
 *
 * @param search - Part of the employee's name.
 *
 * @mcp read
 */
export const getEmployees = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Users.Accounts.View,
  async run(ctx, input) {
    return paged(
      ctx,
      // As the system: no policy lets a caller read `invite`, which decides Invited.
      await service.getEmployees(
        ctx.asSystem.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the shop floor console operators.
 *
 * @remarks
 * Console operators are the employees whose email ends in
 * `@console.internal`. Sorted by last name.
 *
 * @param search - Part of the operator's name.
 *
 * @mcp read
 */
export const getConsoleOperators = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Users.Operators.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getConsoleOperators(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get one employee type.
 *
 * @param employeeTypeId - The employee type. See users_getEmployeeTypes.
 *
 * @mcp read
 */
export const getEmployeeType = defineServiceFn({
  input: z.looseObject({ employeeTypeId: z.string() }),
  permission: Permissions.Users.EmployeeTypes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getEmployeeType(ctx.asCaller.supabase, input.employeeTypeId)
    );
  }
});

/**
 * List the company's employee types, sorted by name.
 *
 * @param search - Part of the type's name.
 *
 * @mcp read
 */
export const getEmployeeTypes = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  // Picking a type on invite / convert is Accounts work, so Accounts viewers list them too.
  permission: ACCESS_READER_GATE,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getEmployeeTypes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List active employees of other companies who are not in this one.
 *
 * @remarks
 * Active means the person's account is active; companies the person is
 * already in are excluded.
 *
 * @mcp read
 */
export const getInvitable = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Users.Accounts.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getInvitable(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List the module names a permission grant can hold.
 *
 * @remarks
 * Only modules that have pages, sorted by name.
 *
 * @mcp read
 */
export const getModules = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Users.EmployeeTypes.View,
  async run() {
    return service.getModules();
  }
});

/**
 * Get a group's id and name.
 *
 * @param groupId - The group. See users_getGroups.
 *
 * @mcp read
 */
export const getGroup = defineServiceFn({
  input: z.looseObject({ groupId: z.string() }),
  permission: Permissions.Users.Groups.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getGroup(ctx.asCaller.supabase, input.groupId)
    );
  }
});

/**
 * List the direct members of a group, users and groups.
 *
 * @remarks
 * Each row names the member and carries `memberUserId` or `memberGroupId`.
 *
 * @param groupId - The group. See users_getGroups.
 *
 * @mcp read
 */
export const getGroupMembers = defineServiceFn({
  input: z.looseObject({ groupId: z.string() }),
  permission: Permissions.Users.Groups.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getGroupMembers(ctx.asCaller.supabase, input.groupId)
    );
  }
});

/**
 * List the company's groups, with their members.
 *
 * @remarks
 * Groups that are not a person's own identity group. A group whose name
 * matches also brings its child groups.
 *
 * @param search - Part of the group's name.
 *
 * @mcp read
 */
export const getGroups = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Users.Groups.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getGroups(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the email addresses of the active users in groups.
 *
 * @remarks
 * Returns the addresses of every user who belongs to any of the groups,
 * directly or through a member group. Empty when none is given.
 *
 * @param groupIds - The groups. See users_getGroups.
 *
 * @mcp read
 */
export const getGroupEmails = defineServiceFn({
  input: z.looseObject({ groupIds: z.array(z.string()) }),
  permission: Permissions.Users.Groups.View,
  async run(ctx, input) {
    return await service.getGroupEmails(
      ctx.asCaller.supabase,
      payload(ctx, input.groupIds).build()
    );
  }
});

/**
 * List groups for a people picker, with user and group counts.
 *
 * @remarks
 * Without `search` it lists the top-level groups only. With `search` it
 * lists matching groups at any depth. Each row carries the counts of its
 * active users and its member groups.
 *
 * @param type - employee, customer or supplier; left out, all groups.
 * @param search - Part of the group's name.
 * @param limit - Rows per page.
 * @param offset - Rows to skip.
 *
 * @mcp read
 */
export const getUserSelectGroups = defineServiceFn({
  input: z.looseObject({
    type: z.string().optional(),
    search: z.string().optional(),
    limit: z.number(),
    offset: z.number()
  }),
  permission: Permissions.Users.Accounts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getUserSelectGroups(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the users and groups inside one group, for a people picker.
 *
 * @param groupId - The group. See users_getUserSelectGroups.
 *
 * @mcp read
 */
export const getUserSelectGroupMembers = defineServiceFn({
  input: z.looseObject({ groupId: z.string() }),
  permission: Permissions.Users.Accounts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getUserSelectGroupMembers(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.groupId
      )
    );
  }
});

/**
 * Search the active users a people picker can reach by name.
 *
 * @remarks
 * Finds users who are members of this company's groups, at most 100 rows,
 * repeating a user once per group. The user type decides which groups count.
 *
 * @param q - Part of the user's full name.
 * @param type - employee, customer or supplier; left out, employees.
 * @param excludeSelf - True leaves the caller out.
 * @param allowedIds - Only these user ids.
 *
 * @mcp read
 */
export const searchUsersForSelect = defineServiceFn({
  input: z.looseObject({
    q: z.string(),
    type: z.string().optional(),
    excludeSelf: z.boolean().optional(),
    allowedIds: z.array(z.string()).optional()
  }),
  permission: Permissions.Users.Accounts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.searchUsersForSelect(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).withUser().build()
      )
    );
  }
});

/**
 * Look up the users and groups behind a list of ids.
 *
 * @remarks
 * Returns the name, email and avatar of each user id, and the name of each
 * group id that is the company's. Ids that match neither are left out.
 * Changes nothing.
 *
 * @param ids - User ids and group ids.
 *
 * @mcp
 */
export const resolveUserSelectIds = defineServiceFn({
  input: z.looseObject({ ids: z.array(z.string()) }),
  permission: Permissions.Users.Accounts.Edit,
  async run(ctx, input) {
    return await service.resolveUserSelectIds(
      ctx.asCaller.supabase,
      ctx.company.id,
      payload(ctx, input.ids).build()
    );
  }
});

/**
 * List the supplier portal accounts, with each user and their supplier.
 *
 * @remarks
 * Sorted by last name.
 *
 * @param search - Part of the user's full name.
 *
 * @mcp read
 */
export const getSuppliers = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Users.Accounts.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSuppliers(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

// The caller's own account: every operation acts on the signed-in user (an
// API key's creator).

/** Change the caller's name, phone and about text. */
export const updateOwnProfile = defineServiceFn({
  input: accountProfileValidator,
  permission: "employee",
  async run(ctx, profile) {
    const scimRefusal = await service.scimOwnedChangeRefusal(
      ctx.asSystem.supabase,
      ctx.company.id,
      ctx.auditUserId,
      profile
    );
    if (scimRefusal) return new RuleError({ message: scimRefusal });

    const saved = await service.updatePublicAccount(ctx.asCaller.supabase, {
      id: ctx.auditUserId,
      ...profile
    });
    if (saved.error) {
      return new InternalError({
        message: "Failed to update profile",
        cause: saved.error
      });
    }
    return { id: ctx.auditUserId };
  }
});

/**
 * Change the caller's avatar to a generated avatar or their own upload.
 *
 * @remarks
 * Refuses any other value: it could point at another user's file. Saves the
 * new value first, then deletes the uploaded photo it replaced, so a failed
 * save never leaves the avatar pointing at a deleted file. A failed delete
 * only leaves an orphan file, so it is logged, not returned.
 */
export const updateOwnAvatar = defineServiceFn({
  input: z.object({ path: z.string() }),
  permission: "employee",
  async run(ctx, { path }) {
    const userId = ctx.auditUserId;
    if (!isAllowedAvatarValue(userId, path)) {
      return new ValidationError({ message: "Invalid avatar path" });
    }

    const client = ctx.asCaller.supabase;
    // Only the replaced avatar is needed: the narrow reader, not `select("*")`.
    const previous = await service.getCurrentUser(client, userId);
    if (previous.error) {
      logger.error("Failed to read the avatar being replaced", {
        userId,
        error: previous.error
      });
    }
    const saved = await service.updateAvatar(client, userId, path);
    if (saved.error) {
      return new InternalError({
        message: "Failed to update avatar",
        cause: saved.error
      });
    }

    const previousPath = previous.data?.avatarUrl;
    if (isOwnAvatarUpload(userId, previousPath) && previousPath !== path) {
      const removal = await client.storage
        .from("avatars")
        .remove([previousPath]);
      if (removal.error) {
        logger.error("Failed to remove the replaced avatar photo", {
          userId,
          path: previousPath,
          error: removal.error
        });
      }
    }
    return { avatarUrl: path };
  }
});

/**
 * Set or remove the caller's own signature.
 *
 * @remarks
 * `path` is a file the caller uploaded to their own folder of the
 * `signatures` bucket, or null to remove the signature. The replaced file is
 * deleted unless an approval recorded it.
 */
export const updateOwnSignature = defineServiceFn({
  input: z.object({ path: z.string().nullable() }),
  permission: "employee",
  async run(ctx, { path }) {
    const userId = ctx.auditUserId;
    if (path !== null && !isOwnSignaturePath(userId, path)) {
      return new ValidationError({ message: "Invalid signature path" });
    }
    const saved = await service.updateSignature(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      userId,
      path
    );
    if (saved.error) {
      return new InternalError({
        message: "Failed to update signature",
        cause: saved.error
      });
    }
    return { signaturePath: path };
  }
});

/**
 * Set a person's value of an attribute.
 *
 * @remarks
 * Anyone with Edit on People › Attributes may set anyone's value. Others
 * may set only their own, of an attribute marked as self-managed. `value`
 * must match `type` (a boolean for `boolean`, a number for `numeric`, else a
 * string), or nothing is stored for it.
 */
export const upsertAttributeValue = defineServiceFn({
  input: z.object({
    userId: z.string().min(1),
    userAttributeId: z.string().min(1),
    userAttributeValueId: z.string().optional(),
    type: z.string().min(1),
    value: z.union([z.boolean(), z.number(), z.string()])
  }),
  permission: "employee",
  async run(ctx, { userId, ...value }) {
    const refused = await service.refuseAttributeValueChange(
      ctx,
      userId,
      value.userAttributeId
    );
    if (refused) return refused;

    const saved = await service.upsertUserAttributeValue(
      ctx.asCaller.supabase,
      {
        ...value,
        userId,
        updatedBy: ctx.auditUserId
      }
    );
    if (saved.error) {
      return new InternalError({
        message: "Failed to update attribute value",
        cause: saved.error
      });
    }
    return { userAttributeValueId: saved.data.id };
  }
});

/**
 * Remove a person's value of an attribute.
 *
 * @remarks
 * Allowed as for `upsertAttributeValue`.
 */
export const deleteAttributeValue = defineServiceFn({
  input: z.object({
    userId: z.string().min(1),
    userAttributeId: z.string().min(1),
    userAttributeValueId: z.string().min(1)
  }),
  permission: "employee",
  async run(ctx, value) {
    const refused = await service.refuseAttributeValueChange(
      ctx,
      value.userId,
      value.userAttributeId
    );
    if (refused) return refused;

    const deleted = await service.deleteUserAttributeValue(
      ctx.asCaller.supabase,
      value
    );
    if (deleted.error) {
      return new InternalError({
        message: "Failed to delete attribute value",
        cause: deleted.error
      });
    }
    return { userAttributeValueId: value.userAttributeValueId, deleted: true };
  }
});

/**
 * Set one of the caller's flags (a dismissed training panel, a changelog
 * entry seen), keeping the others.
 */
export const setOwnFlag = defineServiceFn({
  input: userFlagValidator,
  permission: "employee",
  async run(ctx, { flag, value }) {
    const userId = ctx.auditUserId;
    const client = ctx.asCaller.supabase;
    const user = await client
      .from("user")
      .select("flags")
      .eq("id", userId)
      .single();
    if (user.error) {
      return new InternalError({
        message: "Failed to read user flags",
        cause: user.error
      });
    }

    const flags = (user.data?.flags as Record<string, boolean> | null) ?? {};
    const updated = await requireAffected(
      client
        .from("user")
        .update({ flags: { ...flags, [flag]: value } })
        .eq("id", userId)
        .select("id")
    );
    if (updated.error) {
      return new InternalError({
        message: "Failed to update flag",
        cause: updated.error
      });
    }
    return { flag, value };
  }
});

/**
 * List the caller's notification switches for this company.
 *
 * @remarks
 * Each row is a topic, a channel (email or slack) and whether it is on.
 * Account-level topics apply across companies.
 *
 * @mcp read
 */
export const getNotificationPreferences = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getNotificationPreferences(
        ctx.asCaller.supabase,
        ctx.auditUserId,
        ctx.company.id
      )
    );
  }
});

/**
 * Turn one notification topic on or off for a channel, for the caller.
 *
 * @remarks
 * Saves the caller's setting for `topic` on `channel`, replacing the earlier
 * one.
 *
 * @param topic - The notification topic. See users_getNotificationPreferences.
 * @param channel - email or slack.
 * @param enabled - True turns it on.
 *
 * @mcp
 */
export const upsertNotificationPreference = defineServiceFn({
  input: z.looseObject({
    topic: z.string(),
    channel: z.enum(["email", "slack"]),
    enabled: z.boolean()
  }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertNotificationPreference(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().build()
      )
    );
  }
});

/**
 * Get one user's account record.
 *
 * @param id - The user's id.
 *
 * @mcp read
 */
export const getAccount = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAccount(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Get the caller's own id, email, name and avatar.
 *
 * @mcp read
 */
export const getCurrentUser = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCurrentUser(ctx.asCaller.supabase, ctx.auditUserId)
    );
  }
});

/**
 * List the attribute categories with the caller's own values.
 *
 * @remarks
 * Each category lists its attributes, their data type and list options, and
 * the caller's value for each.
 *
 * @mcp read
 */
export const getAllAttributeCategories = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getAllAttributeCategories(
        ctx.asCaller.supabase,
        ctx.auditUserId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get one attribute category with the caller's own values.
 *
 * @remarks
 * Lists its attributes, their data type and list options, and the caller's
 * value for each.
 *
 * @param categoryId - The attribute category.
 *
 * @mcp read
 */
export const getAttributeCategoryWithValues = defineServiceFn({
  input: z.looseObject({ categoryId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAttributeCategoryWithValues(
        ctx.asCaller.supabase,
        input.categoryId,
        ctx.auditUserId,
        ctx.company.id
      )
    );
  }
});

/**
 * Change a user's first name, last name, about text and phone.
 *
 * @remarks
 * Saves the fields on the user with `id`. Refused when the caller cannot
 * change that account.
 *
 * @param id - The user to change.
 *
 * @mcp
 */
export const updatePublicAccount = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    about: z.string().optional(),
    phone: z.string().optional()
  }),
  permission: "employee",
  async run(ctx, input) {
    const scimRefusal = await service.scimOwnedChangeRefusal(
      ctx.asSystem.supabase,
      ctx.company.id,
      input.id,
      input
    );
    if (scimRefusal) return new RuleError({ message: scimRefusal });

    return unwrap(
      ctx,
      await service.updatePublicAccount(ctx.asCaller.supabase, input)
    );
  }
});
