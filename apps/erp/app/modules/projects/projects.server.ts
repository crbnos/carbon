// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  postTimesheetInput,
  saveTimesheetEntryInput
} from "@carbon/api/postings";
import { defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, run, unwrap } from "@carbon/api/service-tools.server";
import { Constants, getCompanyTimeZone } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { classify } from "@carbon/database/database-error";
import { Result } from "@carbon/database/postgrest";
import { applyRate } from "@carbon/database/precision";
import {
  approveRequest,
  canApproveRequest,
  cancelApprovalRequest,
  createApprovalRequest,
  getApprovalRuleByAmount,
  getApproverUserIdsForRule,
  getLatestApprovalRequestForDocument,
  isApprovalRequired,
  rejectRequest
} from "@carbon/ee/approvals.server";
import {
  indirectBaseTypes,
  indirectPoolAccountValidator,
  indirectPoolTypes,
  indirectRateEntryValidator,
  indirectRatesFieldErrors
} from "@carbon/ee/indirect-rates";
import {
  deleteIndirectPool as eeDeleteIndirectPool,
  deleteIndirectPoolAccount as eeDeleteIndirectPoolAccount,
  getIndirectPool as eeGetIndirectPool,
  getIndirectPools as eeGetIndirectPools,
  getIndirectRateRuns as eeGetIndirectRateRuns,
  getIndirectRates as eeGetIndirectRates,
  runFinalTrueUp as eeRunFinalTrueUp,
  runIndirectRatePeriod as eeRunIndirectRatePeriod,
  setIndirectRate as eeSetIndirectRate,
  upsertIndirectPool as eeUpsertIndirectPool,
  upsertIndirectPoolAccount as eeUpsertIndirectPoolAccount
} from "@carbon/ee/indirect-rates.server";
import * as pegging from "@carbon/ee/pegging.server";
import { upsertPlanningGroup as eeUpsertPlanningGroup } from "@carbon/ee/pegging.server";
import {
  elementEarnedValueValidator,
  projectControlSettingsValidator,
  stopWorkValidator
} from "@carbon/ee/project-control";
import {
  resumeWork,
  stopWork,
  updateProjectControlSettings as updateControlSettings,
  updateElementEarnedValue
} from "@carbon/ee/project-control.server";
import {
  ConflictError,
  EntitlementError,
  ForbiddenError,
  InternalError,
  isServiceError,
  NotFoundError,
  refusal,
  RuleError,
  ValidationError
} from "@carbon/errors";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import { NotificationEvent } from "@carbon/notifications";
import { formatDate } from "@carbon/utils/date";
import { datetime } from "@carbon/utils/datetime";
import { getErrorMessage } from "@carbon/utils/errors";
import {
  section6765FilingRows,
  section6765OfficerWages
} from "@carbon/utils/rd-tax";
import { taxableBase } from "@carbon/utils/tax";
import { parseDate, toZoned } from "@internationalized/date";
import { z } from "zod";
import {
  invokeAssetTransfer,
  upsertReportPin
} from "~/modules/accounting/accounting.service";
import { upsertPurchaseOrderLine } from "~/modules/purchasing/purchasing.service";
import { getCompanySettings } from "~/modules/settings/settings.service";
import {
  refuseKeyWithout,
  refuseUnlessOwned
} from "~/modules/shared/shared.service";
import {
  billableItemActionValidator,
  buildFromPartValidator,
  buildLaborDistribution,
  buildSection174ARows,
  buildSection6765Input,
  COST_OBJECTIVE_REQUIRED,
  canChangeProjectStatus,
  createJobFromMaterialValidator,
  createProjectPurchaseOrderLineInput,
  createPurchaseOrderLineFromMaterialValidator,
  isPlanLayerField,
  isProjectReportKey,
  laborCategoryRateValidator,
  laborCategoryValidator,
  logTimeValidator,
  manualPegSupplyTypes,
  missingTimeReminderGate,
  NEW_PURCHASE_ORDER,
  newProjectJobValidator,
  PROJECT_ISSUE_GATE,
  placeInServiceValidator,
  planningGroupExcessRules,
  planningGroupPriorityRules,
  projectBaselineValidator,
  projectBorrowStatuses,
  projectChangeRequestCommentValidator,
  projectChangeRequestIntentFrom,
  projectChangeRequestStatusValidator,
  projectChangeRequestValidator,
  projectCostTypes,
  projectElementCommentValidator,
  projectElementCostValidator,
  projectElementFieldUpdateValidator,
  projectElementLaborValidator,
  projectElementLinkValidator,
  projectElementMaterialValidator,
  projectElementTypes,
  projectElementValidator,
  projectExpenseValidator,
  projectIssueValidator,
  projectLabelValidator,
  projectMemberValidator,
  projectMilestoneValidator,
  projectPlanTables,
  projectStateGroups,
  projectStateValidator,
  projectStatuses,
  projectStockTransferActions,
  projectStockTransferLineValidator,
  projectStockTransferValidator,
  projectValidator,
  rdActivityRoles,
  stopWorkStatusRefusal,
  timesheetCorrectionValidator,
  timesheetReviewAcceptValidator,
  toStockOwner
} from "./projects.models";
import * as service from "./projects.service";
import * as utils from "./projects.utils";

const logger = getLogger("erp", "projects");

// --- Projects, states, labels, milestones, members, costs ----------------------

// --- Projects ----------------------------------------------------------------

/**
 * Get one project by id, with all its fields.
 *
 * @remarks
 * Reads the project of the company named by `projectId`.
 *
 * @mcp read
 */
export const getProject = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProject(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.projectId
      )
    );
  }
});

/**
 * List the active projects as short id, identifier and name rows.
 *
 * @remarks
 * Returns the active projects that are not templates, ordered by identifier,
 * at most 200.
 *
 * @mcp read
 */
export const getProjectSwitcherOptions = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Projects.Projects.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getProjectSwitcherOptions(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * List the company's active projects, with filters and paging.
 *
 * @remarks
 * Deactivated projects are left out.
 *
 * @param search - Matches the name, identifier or description.
 * @param status - Only projects in these statuses.
 * @param costTreatment - Only projects with these cost treatments.
 * @param ownerId - Only projects this user owns.
 *
 * @mcp read
 */
export const getProjects = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().default(null),
    status: z
      .array(z.enum(Constants.public.Enums.projectStatus))
      .nullable()
      .optional(),
    costTreatment: z
      .array(z.enum(Constants.public.Enums.projectCostTreatment))
      .nullable()
      .optional(),
    ownerId: z.string().nullable().optional()
  }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getProjects(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Create a project.
 *
 * @remarks
 * Creates a Draft project in one transaction: from scratch, as a copy of
 * `sourceProjectId` (its milestones, elements, labels, links and plan lines),
 * or with the elements of the MIL-STD-881F template `wbsTemplateKey`. Under
 * DCAA timekeeping every project needs a cost objective.
 *
 * @param sourceProjectId - The project to copy.
 * @param wbsTemplateKey - The WBS template to start from.
 *
 * @mcp
 */
export const createProject = defineServiceFn({
  input: projectValidator.safeExtend({
    sourceProjectId: z.string().optional(),
    wbsTemplateKey: z.string().optional()
  }),
  permission: Permissions.Projects.Projects.Create,
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const { id: _id, sourceProjectId, wbsTemplateKey, ...project } = input;

    // DCAA timekeeping: every project needs a cost objective.
    if (!project.costObjective) {
      const settings = await getCompanySettings(
        ctx.asCaller.supabase,
        companyId
      );
      if (settings.data?.timekeepingControls === "DCAA") {
        return new ValidationError({ message: COST_OBJECTIVE_REQUIRED });
      }
    }

    const created = await Result.tryPromise({
      try: () =>
        sourceProjectId
          ? service.copyProject(ctx.asSystem.pg, {
              ...project,
              companyId,
              userId: ctx.auditUserId,
              sourceProjectId
            })
          : service.createProject(ctx.asSystem.pg, {
              ...project,
              companyId,
              userId: ctx.auditUserId,
              wbsTemplateKey
            }),
      catch: (cause) =>
        new InternalError({
          message:
            "Failed to create the project. Check that its identifier is not in use.",
          cause
        })
    });
    if (created.isErr()) return created.error;
    return { projectId: created.value };
  }
});

/**
 * Update the details of a project.
 *
 * @remarks
 * Saves the project's fields; the identifier is fixed once the project
 * exists. Under DCAA timekeeping every project needs a cost objective. The
 * lock milestone must be one of the project's milestones. Project stock is
 * chosen while Draft only. Only a project with project stock may join a
 * planning group, and only a group at the project's location. A released
 * project that becomes Capitalize gets its assets under construction; when
 * that fails the project is saved and `warning` says so.
 *
 * @mcp
 */
export const updateProject = defineServiceFn({
  input: projectValidator.safeExtend({ id: z.string() }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const projectId = input.id;
    // The identifier is fixed once the project exists: every element's
    // stored readable id starts with it.
    const { id: _id, identifier: _identifier, ...fields } = input;

    // DCAA timekeeping: every project needs a cost objective.
    if (!fields.costObjective) {
      const settings = await getCompanySettings(client, companyId);
      if (settings.data?.timekeepingControls === "DCAA") {
        return new ValidationError({ message: COST_OBJECTIVE_REQUIRED });
      }
    }

    // The lock milestone must be one of this project's milestones.
    if (fields.lockPlanAfterMilestoneId) {
      const milestone = await client
        .from("projectMilestone")
        .select("id")
        .eq("id", fields.lockPlanAfterMilestoneId)
        .eq("projectId", projectId)
        .eq("companyId", companyId)
        .maybeSingle();
      if (milestone.error || !milestone.data) {
        return new ValidationError({
          message: "Choose a milestone of this project"
        });
      }
    }

    // Project stock is chosen while Draft only: after that the switch is
    // disabled, so its absent value never turns it off.
    const current = await service.getProject(client, companyId, projectId);
    if (current.error) {
      return new InternalError({
        message: "Failed to load the project",
        cause: current.error
      });
    }
    const { projectStock, planningGroupId, planningPriority, ...rest } = fields;

    // Planning group (Projects Phase 3): only a project with project stock
    // may join, and only a group at the project's location. Joining or
    // leaving changes planning only; open stock stays in the project's stripe.
    const hasProjectStock =
      current.data.status === "Draft"
        ? (projectStock ?? false)
        : current.data.projectStock;
    if (planningGroupId) {
      if (!hasProjectStock) {
        return new ValidationError({
          message: "Only a project with project stock can join a group"
        });
      }
      const group = await client
        .from("planningGroup")
        .select("id, locationId")
        .eq("id", planningGroupId)
        .eq("companyId", companyId)
        .maybeSingle();
      if (group.error || !group.data) {
        return new ValidationError({ message: "Choose a planning group" });
      }
      if (group.data.locationId !== fields.locationId) {
        return new ValidationError({
          message: "The group must be at the project's location"
        });
      }
    }

    const update = await service.updateProject(client, {
      ...rest,
      ...(current.data.status === "Draft"
        ? { projectStock: projectStock ?? false }
        : {}),
      planningGroupId: hasProjectStock
        ? (planningGroupId ?? undefined)
        : undefined,
      ...(planningPriority !== undefined ? { planningPriority } : {}),
      id: projectId,
      companyId,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return new InternalError({
        message: "Failed to update the project",
        cause: update.error
      });
    }

    // A released project that becomes Capitalize needs its assets under
    // construction before it takes charges.
    if (
      fields.costTreatment === "Capitalize" &&
      current.data.status !== "Draft"
    ) {
      const ensured = await Result.tryPromise({
        try: () =>
          service.ensureCapitalAssets(ctx.asSystem.pg, {
            companyId,
            userId: ctx.auditUserId,
            projectId
          }),
        catch: (error) => error
      });
      if (ensured.isErr()) {
        logger.error("Failed to create the capital assets", {
          companyId,
          projectId,
          error: ensured.error
        });
        return {
          id: projectId,
          warning: "Failed to create the assets under construction"
        };
      }
    }

    return { id: projectId, warning: null };
  }
});

/**
 * Mark a project as a template, or unmark it.
 *
 * @remarks
 * A template is listed first in the new project form's Copy from.
 */
export const updateProjectTemplate = defineServiceFn({
  input: z.object({ projectId: z.string(), isTemplate: z.boolean() }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const result = await service.updateProjectTemplate(ctx.asCaller.supabase, {
      id: input.projectId,
      companyId: ctx.company.id,
      isTemplate: input.isTemplate,
      updatedBy: ctx.auditUserId
    });
    if (result.error) {
      return new InternalError({
        message: "Failed to change the template flag",
        cause: result.error
      });
    }
    return { id: input.projectId };
  }
});

/**
 * Change the status of a project.
 *
 * @remarks
 * Refuses any status but On Hold while the project has a stop-work order
 * (use Resume), and a change the project's current status does not allow.
 * Releasing a capital project first creates its assets under construction.
 * Closing refuses while the project has an open purchase order line, an
 * open job, a borrow not paid back, project stock, or (Capitalize) an asset
 * still under construction. Closing a Contract project moves its Project WIP
 * that no progress contract line owns to cost of goods sold.
 *
 * @mcp
 */
export const updateProjectStatus = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    status: z.enum(projectStatuses)
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, { projectId, status }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const project = await service.getProject(client, companyId, projectId);
    if (project.error || !project.data) {
      return new InternalError({
        message: "Failed to load project",
        cause: project.error
      });
    }

    // C16: the building block refuses this too. Asking first means a stopped
    // project creates no capital assets below.
    const stopped = stopWorkStatusRefusal(project.data.stopWorkDate, status);
    if (stopped) return new RuleError({ message: stopped });

    if (!canChangeProjectStatus(project.data.status, status)) {
      return new RuleError({
        message: `A ${project.data.status} project cannot change to ${status}`
      });
    }

    // A capital project needs its assets under construction before it takes
    // charges. Create them before the status changes: the call is safe to
    // repeat, so a failed status change leaves nothing wrong behind.
    if (status === "Released") {
      const ensured = await Result.tryPromise({
        try: () =>
          service.ensureCapitalAssets(ctx.asSystem.pg, {
            companyId,
            userId: ctx.auditUserId,
            projectId
          }),
        catch: (cause) =>
          new InternalError({
            message: "Failed to create the assets under construction",
            cause
          })
      });
      if (ensured.isErr()) return ensured.error;
    }

    const update = await service.updateProjectStatus(client, ctx.asSystem.pg, {
      id: projectId,
      companyId,
      status,
      updatedBy: ctx.auditUserId
    });
    // A refusal of the building block (`ruleError`) is a rule error with its
    // own message; a data error is internal.
    const updated = unwrap(ctx, update);
    if (isServiceError(updated)) return updated;
    return { projectId, status };
  }
});

/**
 * Deactivate a project.
 *
 * @remarks
 * Marks the project inactive. It drops out of the project lists, but the row
 * stays so its history still resolves.
 *
 * @mcp destructive
 */
export const deleteProject = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteProject(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.projectId,
        ctx.auditUserId
      )
    );
  }
});

// --- Stop work (Government Contracting 5c) ------------------------------------

/**
 * Issue a stop-work order on a project.
 *
 * @remarks
 * FAR 52.242-15: sets a Released Direct project On Hold with the order
 * date. Government Contracting is a commercial feature: without it the call
 * is refused.
 */
export const stopProjectWork = defineServiceFn({
  input: stopWorkValidator,
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const stopped = await Result.tryPromise({
      try: () =>
        stopWork(ctx.asCaller.supabase, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          projectId: input.projectId,
          orderDate: input.orderDate
        }),
      catch: (error) => error
    });
    if (stopped.isErr()) {
      if (stopped.error instanceof EntitlementError) {
        return new EntitlementError({ message: stopped.error.message });
      }
      throw stopped.error;
    }
    const result = stopped.value;
    if (result.error) {
      return "code" in result.error && result.error.code
        ? new InternalError({
            message: result.error.message ?? "Failed to stop work",
            cause: result.error
          })
        : new RuleError({
            message: result.error.message ?? "Failed to stop work"
          });
    }
    return { projectId: input.projectId };
  }
});

/**
 * Resume work on a project with a stop-work order.
 *
 * @remarks
 * Returns the project to Released and clears the order. Not gated, so a
 * company that loses Government Contracting can still release a stopped
 * project.
 */
export const resumeProjectWork = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const result = await resumeWork(ctx.asCaller.supabase, {
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      projectId: input.projectId
    });
    if (result.error) {
      return "code" in result.error && result.error.code
        ? new InternalError({
            message: result.error.message ?? "Failed to resume work",
            cause: result.error
          })
        : new RuleError({
            message: result.error.message ?? "Failed to resume work"
          });
    }
    return { projectId: input.projectId };
  }
});

/**
 * Save the project control settings of a project.
 *
 * @remarks
 * Budget control, its tolerance and the material measurement point
 * (Government Contracting 5c). A commercial feature: without it the call is
 * refused.
 */
export const updateProjectControlSettings = defineServiceFn({
  input: projectControlSettingsValidator,
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const saved = await Result.tryPromise({
      try: () =>
        updateControlSettings(ctx.asCaller.supabase, {
          ...input,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (saved.isErr()) {
      if (saved.error instanceof EntitlementError) {
        return new EntitlementError({ message: saved.error.message });
      }
      throw saved.error;
    }
    const result = saved.value;
    if (result.error) {
      return new InternalError({
        message: "Failed to save the control settings",
        cause: result.error
      });
    }
    return { projectId: input.projectId };
  }
});

// --- Members -----------------------------------------------------------------

/**
 * List the employees who are members of a project.
 *
 * @remarks
 * Members are the employees who may charge time to the project when it
 * restricts charging.
 *
 * @mcp read
 */
export const getProjectMembers = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectMembers(
        ctx.asCaller.supabase,
        input.projectId,
        ctx.company.id
      )
    );
  }
});

/**
 * Add an employee to a project's members.
 *
 * @remarks
 * The member must be an employee of the company. Adding a member twice
 * changes nothing.
 *
 * @param userId - The employee's user id.
 *
 * @mcp
 */
export const addProjectMember = defineServiceFn({
  input: projectMemberValidator,
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    // A member must be an employee of this company.
    const employee = await client
      .from("employee")
      .select("id")
      .eq("id", input.userId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (employee.error || !employee.data) {
      return new ValidationError({
        message: "Choose an employee of this company"
      });
    }

    const result = await service.addProjectMember(client, {
      projectId: input.projectId,
      userId: input.userId,
      companyId,
      createdBy: ctx.auditUserId
    });
    if (result.error) {
      return new InternalError({
        message: "Failed to add the member",
        cause: result.error
      });
    }
    return { projectId: input.projectId, userId: input.userId };
  }
});

/**
 * Remove an employee from a project's members.
 *
 * @remarks
 * Takes the employee off the project's member list and returns `projectId`
 * and `userId`.
 *
 * @param userId - The employee's user id.
 *
 * @mcp destructive
 */
export const removeProjectMember = defineServiceFn({
  input: projectMemberValidator,
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const result = await service.removeProjectMember(ctx.asCaller.supabase, {
      projectId: input.projectId,
      userId: input.userId,
      companyId: ctx.company.id
    });
    if (result.error) {
      return new InternalError({
        message: "Failed to remove the member",
        cause: result.error
      });
    }
    return { projectId: input.projectId, userId: input.userId };
  }
});

// --- Charge numbers ----------------------------------------------------------

/**
 * List the charge numbers that time and costs can be charged to.
 *
 * @remarks
 * Company-wide, not per user and not filtered by project membership. Lists
 * each Released project, and each chargeable element of a Released project
 * whose state is Unstarted or Started. When the company requires an element,
 * the project-only rows are left out.
 *
 * @mcp read
 */
export const getChargeNumbers = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Projects.Projects.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getChargeNumbers(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

// --- States (Settings → Projects) --------------------------------------------

/**
 * List the company's project states in board order.
 *
 * @remarks
 * States are company-wide: every project uses them.
 *
 * @mcp read
 */
export const getProjectStates = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Projects.Projects.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getProjectStates(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Create or update a project state.
 *
 * @remarks
 * Creates or updates a project state of the company. A new state goes after
 * the last state. With `id` it updates that state, else it creates one.
 *
 * @mcp
 */
export const upsertProjectState = defineServiceFn({
  input: projectStateValidator,
  permission: Permissions.Settings.Projects.Edit,
  async run(ctx, { id, ...state }) {
    const result = id
      ? await service.upsertProjectState(ctx.asCaller.supabase, {
          ...state,
          id,
          companyId: ctx.company.id,
          updatedBy: ctx.auditUserId
        })
      : await service.upsertProjectState(ctx.asCaller.supabase, {
          ...state,
          companyId: ctx.company.id,
          createdBy: ctx.auditUserId
        });
    if (result.error) {
      return classify(result.error)?.kind === "duplicate"
        ? new ConflictError({
            message: "A state with this name already exists"
          })
        : new InternalError({
            message: "Failed to save the state",
            cause: result.error
          });
    }
    return result.data;
  }
});

/**
 * Delete a project state.
 *
 * @remarks
 * Deletes a project state of the company. Refuses when an element of any
 * project uses the state or when it is the last state of its group. When the
 * state is its group's default, the next state of the group becomes the
 * default.
 *
 * @mcp destructive
 */
export const deleteProjectState = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Settings.Projects.Edit,
  async run(ctx, input) {
    const result = await service.deleteProjectState(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      id: input.id
    });
    if (result.error) return new RuleError({ message: result.error.message });
    return result.data;
  }
});

/**
 * Make a project state the default of its group.
 *
 * @remarks
 * Makes a state the default of its group, in one transaction. The group's
 * previous default stops being the default. A new element of the group's
 * kind takes the default state.
 *
 * @mcp
 */
export const setProjectStateDefault = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Settings.Projects.Edit,
  async run(ctx, input) {
    const result = await service.setProjectStateDefault(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      id: input.id,
      updatedBy: ctx.auditUserId
    });
    if (result.error) return new RuleError({ message: result.error.message });
    return result.data;
  }
});

// --- Labels (Settings → Projects) --------------------------------------------

/**
 * List the company's project labels.
 *
 * @remarks
 * Labels are company-wide: every project uses them.
 *
 * @mcp read
 */
export const getProjectLabels = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Projects.Projects.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getProjectLabels(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Create or update a project label.
 *
 * @remarks
 * Creates or updates a project label of the company. With `id` it updates
 * that label, else it creates one.
 *
 * @mcp
 */
export const upsertProjectLabel = defineServiceFn({
  input: projectLabelValidator,
  permission: Permissions.Settings.Projects.Edit,
  async run(ctx, { id, ...label }) {
    const result = id
      ? await service.upsertProjectLabel(ctx.asCaller.supabase, {
          ...label,
          id,
          companyId: ctx.company.id,
          updatedBy: ctx.auditUserId
        })
      : await service.upsertProjectLabel(ctx.asCaller.supabase, {
          ...label,
          companyId: ctx.company.id,
          createdBy: ctx.auditUserId
        });
    if (result.error) {
      return classify(result.error)?.kind === "duplicate"
        ? new ConflictError({
            message: "A label with this name already exists"
          })
        : new InternalError({
            message: "Failed to save the label",
            cause: result.error
          });
    }
    return result.data;
  }
});

/**
 * Delete a project label.
 *
 * @remarks
 * Deletes a project label of the company. Its element links go with it.
 *
 * @mcp destructive
 */
export const deleteProjectLabel = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Settings.Projects.Edit,
  async run(ctx, input) {
    const result = await service.deleteProjectLabel(
      ctx.asCaller.supabase,
      input.id,
      ctx.company.id
    );
    if (result.error) {
      return new InternalError({
        message: "Failed to delete the label",
        cause: result.error
      });
    }
    return { id: input.id };
  }
});

// --- Milestones --------------------------------------------------------------

/**
 * List a project's milestones, ordered by date.
 *
 * @mcp read
 */
export const getProjectMilestones = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectMilestones(
        ctx.asCaller.supabase,
        input.projectId,
        ctx.company.id
      )
    );
  }
});

/**
 * Create or update a project milestone.
 *
 * @remarks
 * Creates or updates a milestone of a project. With `id` it updates that
 * milestone, else it creates one on `projectId`.
 *
 * @mcp
 */
export const upsertProjectMilestone = defineServiceFn({
  input: projectMilestoneValidator.safeExtend({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, { id, projectId, ...milestone }) {
    const result = id
      ? await service.upsertProjectMilestone(ctx.asCaller.supabase, {
          ...milestone,
          id,
          companyId: ctx.company.id,
          updatedBy: ctx.auditUserId
        })
      : await service.upsertProjectMilestone(ctx.asCaller.supabase, {
          ...milestone,
          projectId,
          companyId: ctx.company.id,
          createdBy: ctx.auditUserId
        });
    if (result.error) {
      return new InternalError({
        message: "Failed to save the milestone",
        cause: result.error
      });
    }
    return result.data;
  }
});

/**
 * Complete a project milestone, or reopen it.
 *
 * @remarks
 * Completes a milestone now, or reopens it when `completed` is false. A
 * completed milestone writes a baseline of the plan layer. The milestone is
 * already saved then, so a failed baseline only sets `baselineFailed`.
 *
 * @mcp
 */
export const completeProjectMilestone = defineServiceFn({
  input: z.object({ id: z.string(), completed: z.boolean() }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const result = await service.completeProjectMilestone(
      ctx.asCaller.supabase,
      {
        id: input.id,
        companyId,
        completed: input.completed,
        updatedBy: ctx.auditUserId
      }
    );
    if (result.error) {
      return new InternalError({
        message: "Failed to update the milestone",
        cause: result.error
      });
    }
    if (!input.completed) return { ...result.data, baselineFailed: false };

    const baselined = await Result.tryPromise({
      try: () =>
        service.createProjectBaseline(ctx.asSystem.pg, {
          companyId,
          userId: ctx.auditUserId,
          projectId: result.data.projectId,
          name: `${result.data.name} (completed)`,
          source: "Milestone",
          milestoneId: result.data.id
        }),
      catch: (error) => error
    });
    if (baselined.isErr()) {
      logger.error("Failed to write the milestone baseline", {
        error: baselined.error,
        milestoneId: result.data.id
      });
      return { ...result.data, baselineFailed: true };
    }
    return { ...result.data, baselineFailed: false };
  }
});

/**
 * Delete a project milestone.
 *
 * @remarks
 * Deletes a milestone of a project. Elements on it lose the milestone.
 *
 * @mcp destructive
 */
export const deleteProjectMilestone = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const result = await service.deleteProjectMilestone(
      ctx.asCaller.supabase,
      input.id,
      ctx.company.id
    );
    if (result.error) {
      return new InternalError({
        message: "Failed to delete the milestone",
        cause: result.error
      });
    }
    return { id: input.id };
  }
});

// --- Ledger, costs and reports -----------------------------------------------

/**
 * Get a project's ledger rows.
 *
 * @remarks
 * Lists project ledger rows, newest posting first. Filters are the project,
 * element ids and cost type.
 *
 * @mcp read
 */
export const getProjectLedger = defineServiceFn({
  input: z.looseObject({
    projectId: z.string(),
    projectElementIds: z.array(z.string()).nullable().optional(),
    costType: z.enum(projectCostTypes).nullable().optional(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0)
  }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getProjectLedger(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every element of a project with its budget and estimate at completion.
 *
 * @remarks
 * Pages through the rows.
 *
 * @mcp read
 */
export const getProjectElementCosts = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectElementCosts(
        ctx.asCaller.supabase,
        input.projectId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a project's timesheet entries that are not posted.
 *
 * @remarks
 * Lists the timesheet entries of a project that are not Posted yet, newest
 * first (at most 500).
 *
 * @mcp read
 */
export const getProjectOpenTimesheetEntries = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectOpenTimesheetEntries(
        ctx.asCaller.supabase,
        input.projectId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a project's cost summary.
 *
 * @remarks
 * Gets plan, committed, actual and hours per element of a project, plus one
 * row with no element for charges to the project itself.
 *
 * @mcp read
 */
export const getProjectCostSummary = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectCostSummary(
        ctx.asCaller.supabase,
        input.projectId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a project's burden summary.
 *
 * @remarks
 * Gets the burden of a project per element and indirect pool, with its
 * unallowable part (government contracting Phase 5b). Empty for a project
 * the burden run never burdened.
 *
 * @mcp read
 */
export const getProjectBurdenSummary = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectBurdenSummary(
        ctx.asCaller.supabase,
        input.projectId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get the company's business components.
 *
 * @remarks
 * The business components of the company (R&D tax): id, readable id, name,
 * component type and software type.
 *
 * @mcp read
 */
export const getRdComponents = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Projects.Projects.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getRdComponents(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get the §174A report of a tax year.
 *
 * @remarks
 * The research and experimental cost of the tax year per business component,
 * split by work country, with a last row of totals.
 *
 * @param taxYear - The calendar year in which the tax year starts. Left out,
 * the tax year that holds today.
 *
 * @mcp read
 */
export const getRdSection174AReport = defineServiceFn({
  input: z.object({ taxYear: z.number().int().optional() }),
  permission: Permissions.all(
    Permissions.Projects.Reports.View,
    Permissions.Accounting.Reporting.View
  ),
  async run(ctx, { taxYear }) {
    const report = await service.getRdTaxReport(
      ctx.asSystem.pg,
      ctx.asCaller.supabase,
      {
        companyId: ctx.company.id,
        taxYear: taxYear ?? null,
        withEmployees: false
      }
    );
    return {
      taxYear: report.taxYear,
      rows: buildSection174ARows(report.rows, report.components)
    };
  }
});

/**
 * Get the Form 6765 Section G report of a tax year.
 *
 * @remarks
 * The qualified research expenses per business component, the officer wages
 * and the employee estimate.
 *
 * @param taxYear - The calendar year in which the tax year starts. Left out,
 * the tax year that holds today.
 *
 * @mcp read
 */
export const getRdForm6765GReport = defineServiceFn({
  input: z.object({ taxYear: z.number().int().optional() }),
  permission: Permissions.all(
    Permissions.Projects.Reports.View,
    Permissions.Accounting.Reporting.View
  ),
  async run(ctx, { taxYear }) {
    const report = await service.getRdTaxReport(
      ctx.asSystem.pg,
      ctx.asCaller.supabase,
      {
        companyId: ctx.company.id,
        taxYear: taxYear ?? null,
        withEmployees: true
      }
    );
    const input = buildSection6765Input(
      report.rows,
      report.employees,
      report.components
    );
    const rows = section6765FilingRows(input.components);
    return {
      taxYear: report.taxYear,
      ein: report.ein,
      rows,
      officerWages: section6765OfficerWages(
        input.officerWages,
        rows[rows.length - 1]!.wageTotal
      ),
      estimatedEmployeeCount: input.estimatedEmployeeCount,
      unknownCountryHours: input.unknownCountryHours
    };
  }
});

/**
 * List the accounting periods that `getLaborDistribution` takes, newest first.
 *
 * @remarks
 * It needs the labor distribution report's permissions, not View on an
 * accounting page.
 *
 * @mcp read
 */
export const getLaborDistributionPeriods = defineServiceFn({
  input: z.object({}),
  permission: Permissions.all(
    Permissions.Projects.Reports.View,
    Permissions.People.Employees.View
  ),
  async run(ctx) {
    return service.getLaborDistributionPeriods(ctx.asSystem.pg, {
      companyId: ctx.company.id
    });
  }
});

/**
 * Get the labor distribution of an accounting period.
 *
 * @remarks
 * One row per employee: the lines by charge number with their dollars by cost
 * objective, and a total that reconciles hours to timecards and dollars to the
 * imported payroll.
 *
 * @param periodId - An id from `getLaborDistributionPeriods`.
 *
 * @mcp read
 */
export const getLaborDistribution = defineServiceFn({
  input: z.object({ periodId: z.string() }),
  permission: Permissions.all(
    Permissions.Projects.Reports.View,
    Permissions.People.Employees.View
  ),
  async run(ctx, { periodId }) {
    const rows = await service.getLaborDistributionRows(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      periodId
    });
    if (!rows) {
      return new NotFoundError({
        message: "The accounting period could not be found"
      });
    }
    return buildLaborDistribution(rows);
  }
});

/**
 * Pin a project report for the caller, or unpin it.
 *
 * @remarks
 * The pins share `reportPin` with the accounting reports, so a project
 * report's key is stored with the `projects:` prefix to keep the two sets
 * apart. Refuses a key that names no project report.
 */
export const upsertProjectReportPin = defineServiceFn({
  input: z.object({ reportKey: z.string().min(1), pinned: z.boolean() }),
  permission: Permissions.Projects.Reports.View,
  async run(ctx, input) {
    if (!isProjectReportKey(input.reportKey)) {
      return new NotFoundError({ message: "The report could not be found" });
    }
    const result = await upsertReportPin(ctx.asCaller.supabase, {
      reportKey: `projects:${input.reportKey}`,
      pinned: input.pinned,
      userId: ctx.auditUserId,
      companyId: ctx.company.id
    });
    if (result.error) {
      return new InternalError({
        message: "Failed to update pin",
        cause: result.error
      });
    }
    return { reportKey: input.reportKey, pinned: input.pinned };
  }
});

// --- Change requests, baselines, WBS -------------------------------------------

// --- Baselines ---------------------------------------------------------------

/**
 * Get a project's baselines.
 *
 * @remarks
 * Lists the baselines of a project, newest first, without their snapshots.
 *
 * @mcp read
 */
export const getProjectBaselines = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectBaselines(
        ctx.asCaller.supabase,
        input.projectId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a project baseline.
 *
 * @remarks
 * Loads one baseline with its plan snapshot.
 *
 * @mcp read
 */
export const getProjectBaseline = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectBaseline(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Take a baseline of a project's plan.
 *
 * @remarks
 * Snapshots the plan layer (elements, links and plan lines) as a Manual
 * baseline, numbered from the project's next baseline sequence, in one
 * transaction.
 */
export const createProjectBaseline = defineServiceFn({
  input: projectBaselineValidator.extend({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const baseline = await Result.tryPromise({
      try: () =>
        service.createProjectBaseline(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          projectId: input.projectId,
          name: input.name,
          source: "Manual"
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to take the baseline", cause })
    });
    if (baseline.isErr()) return baseline.error;
    return baseline.value;
  }
});

// --- Change requests -----------------------------------------------------------

/**
 * Get a project's change requests.
 *
 * @remarks
 * Lists the change requests of a project, newest first, with their item
 * counts.
 *
 * @mcp read
 */
export const getProjectChangeRequests = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectChangeRequests(
        ctx.asCaller.supabase,
        input.projectId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a project change request.
 *
 * @remarks
 * Loads one change request with its title, reason, status and decision.
 *
 * @mcp read
 */
export const getProjectChangeRequest = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectChangeRequest(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Open a change request on a project.
 *
 * @remarks
 * Creates a Draft change request with the next `<identifier>-CR-<n>` id and
 * a baseline of the plan it starts from, in one transaction. A Closed
 * project cannot change.
 */
export const createProjectChangeRequest = defineServiceFn({
  input: projectChangeRequestValidator.extend({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const project = await service.getProject(
      ctx.asCaller.supabase,
      companyId,
      input.projectId
    );
    if (project.error || !project.data) {
      return new NotFoundError({
        message: "Failed to load the project",
        cause: project.error
      });
    }
    if (project.data.status === "Closed") {
      return new RuleError({ message: "A Closed project cannot change" });
    }

    const opened = await Result.tryPromise({
      try: () =>
        service.createChangeRequest(ctx.asSystem.pg, {
          companyId,
          userId: ctx.auditUserId,
          projectId: input.projectId,
          title: input.title,
          reason: input.reason
        }),
      catch: (cause) =>
        new InternalError({
          message: "Failed to open the change request",
          cause
        })
    });
    if (opened.isErr()) return opened.error;
    return opened.value;
  }
});

/**
 * Move a change request through its lifecycle.
 *
 * @remarks
 * `intent` picks the step:
 * - `submit` (Draft → In Review) refuses an empty change request, opens an
 *   approval request when a rule applies and notifies its approvers;
 * - `approve` and `reject` decide through the approval request when one is
 *   pending (only its approvers may), else directly; an approval then
 *   applies the change request to the live plan. An apply the live plan
 *   changed under is refused and the change request stays Approved;
 * - `cancel` (Draft or In Review → Cancelled) cancels a pending approval
 *   request;
 * - `reopen` (Rejected, or Approved after a conflict → Draft) drops the
 *   changes that no longer fit the current plan.
 * Returns the message to show.
 */
export const updateProjectChangeRequestStatus = defineServiceFn({
  input: projectChangeRequestStatusValidator.extend({
    projectId: z.string(),
    changeRequestId: z.string()
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const { projectId, changeRequestId, intent, notes } = input;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const client = ctx.asCaller.supabase;
    const serviceRole = ctx.asSystem.supabase;
    const db = ctx.asSystem.pg;

    const changeRequest = await service.getProjectChangeRequest(
      client,
      changeRequestId,
      companyId
    );
    if (changeRequest.error || changeRequest.data.projectId !== projectId) {
      return new NotFoundError({
        message: "The change request does not exist",
        cause: changeRequest.error
      });
    }
    const { status, readableId } = changeRequest.data;
    if (!projectChangeRequestIntentFrom[intent].includes(status)) {
      return new ConflictError({
        message: `A ${status} change request cannot ${intent}`
      });
    }

    const scope = { companyId, userId, projectId, changeRequestId };
    // The notification carries the project too, so its link can open the page.
    const notificationDocumentId = `${projectId}:${changeRequestId}`;

    // The pending approval request of this change request, proven to be this
    // company's: the service role reads it by an id the caller sent.
    const latest =
      intent === "reopen"
        ? null
        : await getLatestApprovalRequestForDocument(
            serviceRole,
            "projectChangeRequest",
            changeRequestId
          );
    const pendingApproval =
      latest?.data && latest.data.companyId === companyId ? latest.data : null;

    switch (intent) {
      case "submit": {
        const items = await service.countChangeRequestItems(
          client,
          changeRequestId,
          companyId
        );
        if (items.error) {
          return new InternalError({
            message: "Failed to submit",
            cause: items.error
          });
        }
        if ((items.count ?? 0) === 0) {
          return new RuleError({
            message: "Change the plan before you submit"
          });
        }

        if (
          !pendingApproval &&
          (await isApprovalRequired(
            serviceRole,
            "projectChangeRequest",
            companyId
          ))
        ) {
          const created = await createApprovalRequest(serviceRole, {
            documentType: "projectChangeRequest",
            documentId: changeRequestId,
            companyId,
            requestedBy: userId,
            createdBy: userId
          });
          if (created.error) {
            return new InternalError({
              message: "Failed to request approval",
              cause: created.error
            });
          }
          const rule = await getApprovalRuleByAmount(
            serviceRole,
            "projectChangeRequest",
            companyId
          );
          const approverIds = rule.data
            ? await getApproverUserIdsForRule(serviceRole, rule.data)
            : [];
          if (approverIds.length > 0) {
            const notified = await Result.tryPromise({
              try: () =>
                trigger("notify", {
                  event: NotificationEvent.ApprovalRequested,
                  companyId,
                  documentId: notificationDocumentId,
                  documentType: "projectChangeRequest",
                  recipient: { type: "users", userIds: approverIds },
                  from: userId
                }),
              catch: (error) => error
            });
            if (notified.isErr()) {
              logger.error("Failed to trigger approval notification", {
                error: notified.error
              });
            }
          }
        }

        const moved = await service.setChangeRequestStatus(db, {
          ...scope,
          from: ["Draft"],
          to: "In Review",
          set: { submittedAt: true }
        });
        if (!moved) return new ConflictError({ message: "Failed to submit" });
        return { message: `${readableId} submitted for review` };
      }

      case "approve":
      case "reject": {
        const approved = intent === "approve";
        if (pendingApproval?.id) {
          const canApprove = await canApproveRequest(
            serviceRole,
            {
              amount: pendingApproval.amount,
              documentType: pendingApproval.documentType,
              companyId: pendingApproval.companyId
            },
            userId
          );
          if (!canApprove) {
            return new ForbiddenError({
              message: "You do not have permission to approve this request"
            });
          }
          // The approvals engine moves the change request to Approved or
          // Rejected in its own transaction.
          const result = approved
            ? await approveRequest(
                db,
                pendingApproval.id,
                userId,
                notes || undefined
              )
            : await rejectRequest(
                db,
                pendingApproval.id,
                userId,
                notes || undefined
              );
          if (result.error) {
            return new RuleError({
              message: result.error.message ?? "Failed to record the decision",
              cause: result.error
            });
          }
          if (
            pendingApproval.requestedBy &&
            pendingApproval.requestedBy !== userId
          ) {
            const notified = await Result.tryPromise({
              try: () =>
                trigger("notify", {
                  event: approved
                    ? NotificationEvent.ApprovalApproved
                    : NotificationEvent.ApprovalRejected,
                  companyId,
                  documentId: notificationDocumentId,
                  documentType: "projectChangeRequest",
                  recipient: {
                    type: "user",
                    userId: pendingApproval.requestedBy
                  },
                  from: userId
                }),
              catch: (error) => error
            });
            if (notified.isErr()) {
              logger.error("Failed to trigger approval decision notification", {
                error: notified.error
              });
            }
          }
        } else {
          // No approval rule applies: a user with Edit on Projects decides.
          const moved = await service.setChangeRequestStatus(db, {
            ...scope,
            from: ["In Review"],
            to: approved ? "Approved" : "Rejected",
            set: { decided: true, decisionNotes: notes ?? null }
          });
          if (!moved) {
            return new ConflictError({
              message: "Failed to record the decision"
            });
          }
        }
        if (!approved) return { message: `${readableId} rejected` };

        // Applies the Approved change request. A conflict keeps it Approved
        // and lists the rows the live plan changed; the author reopens it.
        const applying = await Result.tryPromise({
          try: () =>
            service.applyChangeRequest(db, {
              companyId,
              userId,
              changeRequestId
            }),
          catch: (error) => error
        });
        if (applying.isErr()) {
          if (applying.error instanceof service.ProjectChangeConflictError) {
            return new ConflictError({
              message: `${readableId} is approved but cannot apply: the current plan changed under ${applying.error.conflicts.length} of its rows. Reopen it to fix them.`,
              cause: applying.error
            });
          }
          if (applying.error instanceof service.ProjectChangeRequestError) {
            return new RuleError({
              message: `${readableId} is approved but cannot apply: ${applying.error.message}`,
              cause: applying.error
            });
          }
          return new InternalError({
            message: `${readableId} is approved but failed to apply`,
            cause: applying.error
          });
        }
        const { applied } = applying.value;
        return {
          message: applied ? `${readableId} applied` : `${readableId} approved`
        };
      }

      case "cancel": {
        if (pendingApproval?.id) {
          const cancelled = await cancelApprovalRequest(
            serviceRole,
            pendingApproval.id,
            userId
          );
          if (cancelled.error) {
            return new RuleError({
              message: cancelled.error.message,
              cause: cancelled.error
            });
          }
        }
        const moved = await service.setChangeRequestStatus(db, {
          ...scope,
          from: ["Draft", "In Review"],
          to: "Cancelled"
        });
        if (!moved) return new ConflictError({ message: "Failed to cancel" });
        return { message: `${readableId} cancelled` };
      }

      case "reopen": {
        const reopened = await Result.tryPromise({
          try: () => service.reopenChangeRequest(db, scope),
          catch: (error) => error
        });
        if (reopened.isErr()) {
          if (reopened.error instanceof service.ProjectChangeRequestError) {
            return new RuleError({
              message: reopened.error.message,
              cause: reopened.error
            });
          }
          return new InternalError({
            message: "Failed to reopen",
            cause: reopened.error
          });
        }
        const { dropped } = reopened.value;
        return {
          message:
            dropped > 0
              ? `${readableId} reopened. ${dropped} change(s) no longer fit the current plan and were removed.`
              : `${readableId} reopened`
        };
      }
    }
  }
});

/**
 * Comment on a change request.
 *
 * @remarks
 * On the change request, on an element (`targetTable` + `targetId`) or on
 * one changed field of it (`field`).
 */
export const createProjectChangeRequestComment = defineServiceFn({
  input: projectChangeRequestCommentValidator.extend({
    projectId: z.string(),
    changeRequestId: z.string()
  }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    const changeRequest = await service.getProjectChangeRequest(
      ctx.asCaller.supabase,
      input.changeRequestId,
      ctx.company.id
    );
    if (
      changeRequest.error ||
      changeRequest.data.projectId !== input.projectId
    ) {
      return new NotFoundError({
        message: "The change request does not exist",
        cause: changeRequest.error
      });
    }
    const inserted = await service.insertProjectChangeRequestComment(
      ctx.asCaller.supabase,
      {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        changeRequestId: input.changeRequestId,
        comment: input.comment,
        targetTable: input.targetTable,
        targetId: input.targetId,
        field: input.field
      }
    );
    if (inserted.error) {
      return new InternalError({
        message: "Failed to comment",
        cause: inserted.error
      });
    }
    return { changeRequestId: input.changeRequestId };
  }
});

/**
 * Resolve a comment of a change request.
 *
 * @remarks
 * Any reviewer who may change the project resolves a comment, not only its
 * author.
 */
export const resolveProjectChangeRequestComment = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    changeRequestId: z.string(),
    id: z.string().min(1, { message: "No comment" })
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const changeRequest = await service.getProjectChangeRequest(
      ctx.asCaller.supabase,
      input.changeRequestId,
      ctx.company.id
    );
    if (
      changeRequest.error ||
      changeRequest.data.projectId !== input.projectId
    ) {
      return new NotFoundError({
        message: "The change request does not exist",
        cause: changeRequest.error
      });
    }
    const resolved = await service.resolveProjectChangeRequestComment(
      ctx.asSystem.pg,
      {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        changeRequestId: input.changeRequestId,
        id: input.id
      }
    );
    if (!resolved) {
      return new NotFoundError({ message: "Failed to resolve the comment" });
    }
    return { id: input.id };
  }
});

/**
 * Delete your own comment of a change request.
 *
 * @remarks
 * Only the comment's author deletes it.
 */
export const deleteProjectChangeRequestComment = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    changeRequestId: z.string(),
    id: z.string().min(1, { message: "No comment" })
  }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    const changeRequest = await service.getProjectChangeRequest(
      ctx.asCaller.supabase,
      input.changeRequestId,
      ctx.company.id
    );
    if (
      changeRequest.error ||
      changeRequest.data.projectId !== input.projectId
    ) {
      return new NotFoundError({
        message: "The change request does not exist",
        cause: changeRequest.error
      });
    }
    const deleted = await service.deleteProjectChangeRequestComment(
      ctx.asCaller.supabase,
      {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        changeRequestId: input.changeRequestId,
        id: input.id
      }
    );
    if (deleted.error) {
      return new InternalError({
        message: "Failed to delete",
        cause: deleted.error
      });
    }
    return { id: input.id };
  }
});

/**
 * Mark a changed row of a change request viewed, or clear the mark.
 *
 * @remarks
 * The mark is the user's own. A later change of the row makes it stale (the
 * review compares `viewedAt` with the items' last change).
 */
export const updateProjectChangeRequestView = defineServiceFn({
  input: z.object({
    changeRequestId: z.string(),
    targetTable: z.enum(projectPlanTables),
    targetId: z.string().min(1),
    viewed: z.boolean()
  }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    const result = await service.setProjectChangeRequestView(
      ctx.asCaller.supabase,
      { ...input, companyId: ctx.company.id, userId: ctx.auditUserId }
    );
    if (result.error) {
      return new InternalError({
        message: "Failed to save the mark",
        cause: result.error
      });
    }
    return { viewed: input.viewed };
  }
});

// --- WBS -----------------------------------------------------------------------

/**
 * Import a WBS CSV into a project.
 *
 * @remarks
 * `rows` are the CSV's rows, keyed by column header. With `apply` false it
 * reads them and writes nothing, returning what each row would do and its
 * errors; with `apply` true it creates, updates and links in one transaction
 * when no row has an error. Never deletes. Refused on a Closed project and
 * on a locked plan: import is a setup step. At most 5000 rows.
 */
export const importProjectWbs = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    rows: z.array(z.record(z.string(), z.string().optional())),
    apply: z.boolean()
  }),
  // A row without an Element ID creates an element, as New element does.
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const client = ctx.asCaller.supabase;
    const project = await service.getProject(
      client,
      companyId,
      input.projectId
    );
    if (project.error || !project.data) {
      return new NotFoundError({
        message: "Failed to load the project",
        cause: project.error
      });
    }
    if (project.data.status === "Closed") {
      return new RuleError({ message: "A Closed project cannot change" });
    }

    const locked = await service.requireProjectPlanEditable(client, {
      projectId: input.projectId,
      companyId,
      changeRequestId: null
    });
    if (locked) return new RuleError({ message: locked });

    if (input.rows.length === 0) {
      return new ValidationError({ message: "The file has no rows" });
    }
    // The largest file the import reads.
    if (input.rows.length > 5000) {
      return new ValidationError({
        message: "The file has more than 5000 rows"
      });
    }

    const imported = await Result.tryPromise({
      try: () =>
        service.importProjectWbs(ctx.asSystem.pg, {
          companyId,
          userId: ctx.auditUserId,
          projectId: input.projectId,
          rows: input.rows,
          apply: input.apply
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to import the WBS", cause })
    });
    if (imported.isErr()) return imported.error;
    return imported.value;
  }
});

/**
 * Pin a project's WBS codes.
 *
 * @remarks
 * Pins every derived WBS code of the project, as a contractor does at award:
 * afterwards a move keeps each element's code. Refuses while 2 elements have
 * the same code, and on a locked plan. Returns how many codes it pinned.
 */
export const pinProjectWbsCodes = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId: input.projectId, companyId, changeRequestId: null }
    );
    if (locked) return new RuleError({ message: locked });

    const pinned = await Result.tryPromise({
      try: () =>
        service.pinProjectWbsCodes(ctx.asSystem.pg, {
          companyId,
          userId: ctx.auditUserId,
          projectId: input.projectId
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to pin the WBS codes", cause })
    });
    if (pinned.isErr()) return pinned.error;
    return { count: pinned.value };
  }
});

/**
 * Unpin the WBS codes of an element and its subtree.
 *
 * @remarks
 * Clears the pinned WBS codes of the element and its descendants, so they
 * derive from the tree again. Refused on a locked plan. Returns how many
 * codes it unpinned.
 */
export const renumberProjectWbsSubtree = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    elementId: z.string().min(1, { message: "Choose an element" })
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId: input.projectId, companyId, changeRequestId: null }
    );
    if (locked) return new RuleError({ message: locked });

    const renumbered = await Result.tryPromise({
      try: () =>
        service.renumberWbsSubtree(ctx.asSystem.pg, {
          companyId,
          userId: ctx.auditUserId,
          projectId: input.projectId,
          elementId: input.elementId
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to renumber the WBS", cause })
    });
    if (renumbered.isErr()) return renumbered.error;
    return { count: renumbered.value };
  }
});

// --- Elements, links, comments -------------------------------------------------

/** The Draft change request a plan-layer write goes into; null writes live. */
const changeRequestIdField = z
  .string()
  .nullish()
  .describe(
    "A Draft change request of the project: the change goes into it instead of the live plan. Required to change a locked plan."
  );

/** A drag-sort order of sibling elements. */
const sortOrderUpdates = z.array(
  z.object({ id: z.string().min(1), sortOrder: z.number() })
);

// --- Elements -----------------------------------------------------------------

/**
 * Get a project's elements.
 *
 * @remarks
 * Lists every element of a project with its state and label ids. Pages
 * through the rows, because a project can have more than 1000 elements.
 *
 * @param projectId - The project.
 * @param search - Matches the element's name or readable id.
 * @mcp read
 */
export const getProjectElements = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    type: z.array(z.enum(projectElementTypes)).nullish(),
    stateGroup: z.array(z.enum(projectStateGroups)).nullish(),
    ownerId: z.array(z.string()).nullish(),
    milestoneId: z.array(z.string()).nullish(),
    labelId: z.array(z.string()).nullish(),
    search: z.string().nullish()
  }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, { projectId, ...filters }) {
    return unwrap(
      ctx,
      await service.getProjectElements(
        ctx.asCaller.supabase,
        projectId,
        ctx.company.id,
        filters
      )
    );
  }
});

/**
 * List the descriptions of every element of a project.
 *
 * @remarks
 * `getProjectElements` leaves descriptions out, because a description can be
 * large.
 *
 * @mcp read
 */
export const getProjectElementDescriptions = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectElementDescriptions(
        ctx.asCaller.supabase,
        input.projectId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a project element.
 *
 * @remarks
 * Gets one element with its state, owner, milestone, labels and parent.
 *
 * @mcp read
 */
export const getProjectElement = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectElement(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Create a project element.
 *
 * @remarks
 * The project's sequence gives the element its readable id. An empty state
 * takes the default Unstarted state; an absent `isChargeable` the type's
 * default. With a change request the element goes into it, and its readable
 * id stays empty until the change request is applied. A locked plan takes a
 * new element only through a change request; a Closed project takes none.
 *
 * @param description - The description as Markdown: headings, **bold**,
 *   _italic_, lists, links, quotes and code.
 *
 * @mcp
 */
export const createProjectElement = defineServiceFn({
  input: projectElementValidator.safeExtend({
    projectId: z.string(),
    changeRequestId: changeRequestIdField
  }),
  permission: Permissions.Projects.Projects.Create,
  async run(ctx, input) {
    const { id: _id, projectId, changeRequestId, ...element } = input;
    // A locked plan takes plan-layer changes only through a change request.
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      {
        projectId,
        companyId: ctx.company.id,
        changeRequestId: changeRequestId ?? null
      }
    );
    if (locked) return new RuleError({ message: locked });

    const project = await service.requireOpenProject(
      ctx,
      projectId,
      "A Closed project cannot take new elements"
    );
    if (isServiceError(project)) return project;

    return run(ctx, "createProjectElement", () =>
      changeRequestId
        ? service.addElementToChangeRequest(ctx.asSystem.pg, {
            companyId: ctx.company.id,
            userId: ctx.auditUserId,
            projectId,
            changeRequestId,
            element
          })
        : service.insertProjectElement(ctx.asSystem.pg, {
            ...element,
            projectId,
            companyId: ctx.company.id,
            userId: ctx.auditUserId
          })
    );
  }
});

/**
 * Set one field on project elements.
 *
 * @remarks
 * Sets one field on one or more elements. Moving into a Completed state
 * stamps `completedAt`; moving to any other state clears it. A change to a
 * field in `suspectLinkFields` makes the incoming trace links suspect. With a
 * change request a plan-layer field goes into it; a progress field always
 * writes live. A locked plan takes a plan-layer field only through a change
 * request. A new final asset on a released project gets its asset under
 * construction.
 *
 * @param value - The new value as text; empty clears it. `description` takes
 *   Markdown.
 *
 * @mcp
 */
export const updateProjectElementField = defineServiceFn({
  input: projectElementFieldUpdateValidator.safeExtend({
    projectId: z.string(),
    changeRequestId: changeRequestIdField
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const { ids, field, value, projectId } = input;
    const project = await service.requireOpenProject(ctx, projectId);
    if (isServiceError(project)) return project;

    const planLayer = isPlanLayerField("projectElement", field);
    const changeRequestId = input.changeRequestId ?? null;
    if (planLayer) {
      // A locked plan takes plan-layer changes only through a change request.
      const locked = await service.requireProjectPlanEditable(
        ctx.asCaller.supabase,
        { projectId, companyId: ctx.company.id, changeRequestId }
      );
      if (locked) return new RuleError({ message: locked });
    }
    if (changeRequestId && planLayer) {
      const queued = await run(ctx, "updateProjectElementField", () =>
        service.updateElementFieldInChangeRequest(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          projectId,
          changeRequestId,
          ids,
          field,
          value
        })
      );
      if (isServiceError(queued)) return queued;
      return { ids };
    }

    // The checks above read the named project, so the elements must be its own.
    const own = await service.areElementsOfProject(ctx.asCaller.supabase, {
      ids,
      projectId,
      companyId: ctx.company.id
    });
    if (!own)
      return new ValidationError({
        message: "Choose elements of this project"
      });

    const updated = unwrap(
      ctx,
      await service.updateProjectElementField(ctx.asCaller.supabase, {
        ids,
        field,
        value,
        companyId: ctx.company.id,
        updatedBy: ctx.auditUserId
      })
    );
    if (isServiceError(updated)) return updated;

    // A new final asset on a released project gets its asset under
    // construction now, so its costs can post.
    if (
      field === "isFinalAsset" &&
      (value === "true" || value === "on") &&
      project.status !== "Draft"
    ) {
      const assets = await run(ctx, "updateProjectElementField", () =>
        service.ensureCapitalAssets(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          projectId
        })
      );
      if (isServiceError(assets)) return assets;
    }
    return { ids };
  }
});

/**
 * Make project elements billing elements, or stop them being one.
 *
 * @remarks
 * A billing element is the element a Time & Materials or Cost Plus contract
 * line bills, with its subtree. Only a Contract project has billing
 * elements. A branch has one billing element, and an element a contract line
 * bills stays one. The flag is not a plan-layer field: it always writes live.
 *
 * @mcp
 */
export const updateProjectElementBilling = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    ids: z.array(z.string().min(1)).min(1, { message: "Choose an element" }),
    isBilling: z.boolean()
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const project = await service.requireOpenProject(ctx, input.projectId);
    if (isServiceError(project)) return project;
    if (input.isBilling && project.costTreatment !== "Contract") {
      return new RuleError({
        message: "Only a Contract WIP project has billing elements"
      });
    }
    const updated = unwrap(
      ctx,
      await service.updateProjectElementBilling(ctx.asCaller.supabase, {
        ids: input.ids,
        isBilling: input.isBilling,
        companyId: ctx.company.id,
        updatedBy: ctx.auditUserId
      })
    );
    if (isServiceError(updated)) return updated;
    return { ids: input.ids };
  }
});

/**
 * Replace the labels of a project element.
 *
 * @remarks
 * Replaces the labels of an element with the given set: labels not in it are
 * removed. A Closed project cannot change.
 *
 * @mcp destructive
 */
export const setProjectElementLabels = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    projectElementId: z.string(),
    labelIds: z.array(z.string())
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const project = await service.requireOpenProject(ctx, input.projectId);
    if (isServiceError(project)) return project;
    return unwrap(
      ctx,
      await service.setProjectElementLabels(ctx.asCaller.supabase, {
        projectElementId: input.projectElementId,
        labelIds: input.labelIds,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      })
    );
  }
});

/**
 * Move a project element under a new parent.
 *
 * @remarks
 * Puts the element under `parentId` (the top level when empty), after its
 * new last sibling; with `order`, then saves the new siblings' order (a drop
 * between two rows of the tree). Refuses a parent in the element's own
 * subtree and a Parameter parent for another type. With a change request the
 * move goes into it. A locked plan moves only through a change request.
 */
export const moveProjectElement = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    elementId: z.string().min(1, { message: "No element was given" }),
    parentId: z.string().nullish(),
    order: sortOrderUpdates.default([]),
    changeRequestId: changeRequestIdField
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const { projectId, elementId, order } = input;
    const parentId = input.parentId || null;
    const changeRequestId = input.changeRequestId ?? null;
    const project = await service.requireOpenProject(ctx, projectId);
    if (isServiceError(project)) return project;
    // A locked plan takes plan-layer changes only through a change request.
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId, companyId: ctx.company.id, changeRequestId }
    );
    if (locked) return new RuleError({ message: locked });

    const write = {
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      projectId
    };
    if (changeRequestId) {
      const queued = await run(ctx, "moveProjectElement", async () => {
        await service.moveElementInChangeRequest(ctx.asSystem.pg, {
          ...write,
          changeRequestId,
          elementId,
          parentId
        });
        if (order.length > 0) {
          await service.orderElementsInChangeRequest(ctx.asSystem.pg, {
            ...write,
            changeRequestId,
            updates: order
          });
        }
      });
      if (isServiceError(queued)) return queued;
      return { elementId };
    }

    const sortOrder = unwrap(
      ctx,
      await service.getNextElementSortOrder(ctx.asCaller.supabase, {
        projectId,
        companyId: ctx.company.id,
        parentId
      })
    );
    if (isServiceError(sortOrder)) return sortOrder;

    const moved = await run(ctx, "moveProjectElement", async () => {
      await service.moveProjectElement(ctx.asSystem.pg, {
        ...write,
        elementId,
        parentId,
        sortOrder: sortOrder ?? 1
      });
      if (order.length > 0) {
        await service.updateProjectElementOrder(
          ctx.asSystem.pg,
          ctx.company.id,
          ctx.auditUserId,
          projectId,
          order
        );
      }
    });
    if (isServiceError(moved)) return moved;
    return { elementId };
  }
});

/**
 * Save the order of sibling project elements.
 *
 * @remarks
 * Saves the drag-sort order of sibling elements. With a change request the
 * order goes into it. A locked plan takes a new order only through a change
 * request.
 *
 * @mcp
 */
export const updateProjectElementOrder = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    updates: sortOrderUpdates,
    changeRequestId: changeRequestIdField
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const { projectId, updates } = input;
    const changeRequestId = input.changeRequestId ?? null;
    const project = await service.requireOpenProject(ctx, projectId);
    if (isServiceError(project)) return project;
    // A locked plan takes plan-layer changes only through a change request.
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId, companyId: ctx.company.id, changeRequestId }
    );
    if (locked) return new RuleError({ message: locked });
    if (updates.length === 0) return { count: 0 };

    const saved = await run(ctx, "updateProjectElementOrder", async () => {
      if (changeRequestId) {
        await service.orderElementsInChangeRequest(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          projectId,
          changeRequestId,
          updates
        });
        return;
      }
      await service.updateProjectElementOrder(
        ctx.asSystem.pg,
        ctx.company.id,
        ctx.auditUserId,
        projectId,
        updates
      );
    });
    if (isServiceError(saved)) return saved;
    return { count: updates.length };
  }
});

/**
 * Delete a project element and its descendants.
 *
 * @remarks
 * Refuses when the element or a descendant has a project ledger row, a
 * timesheet entry, a job, a purchase order line or an earned value snapshot,
 * or is the base of an Apportioned element outside the subtree. With a
 * change request the delete goes into it, and the apply step refuses it on
 * the same grounds. A locked plan deletes only through a change request.
 *
 * @mcp destructive
 */
export const deleteProjectElement = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    elementId: z.string(),
    changeRequestId: changeRequestIdField
  }),
  permission: Permissions.Projects.Projects.Full,
  async run(ctx, input) {
    const { projectId, elementId } = input;
    const changeRequestId = input.changeRequestId ?? null;
    const project = await service.requireOpenProject(ctx, projectId);
    if (isServiceError(project)) return project;
    // A locked plan takes plan-layer changes only through a change request.
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId, companyId: ctx.company.id, changeRequestId }
    );
    if (locked) return new RuleError({ message: locked });

    if (changeRequestId) {
      const queued = await run(ctx, "deleteProjectElement", () =>
        service.deleteElementInChangeRequest(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          projectId,
          changeRequestId,
          elementId
        })
      );
      if (isServiceError(queued)) return queued;
      return { elementId, changeRequestId };
    }

    const deleted = unwrap(
      ctx,
      await service.deleteProjectElement(
        ctx.asCaller.supabase,
        elementId,
        ctx.company.id
      )
    );
    if (isServiceError(deleted)) return deleted;
    return { elementId, changeRequestId: null };
  }
});

/**
 * Save the earned value fields of a project element.
 *
 * @remarks
 * Government Contracting: the control account flag, its manager, and the
 * earned value technique of a work package. A refusal of the fields (no
 * control account above, not chargeable) is a `validation` refusal.
 */
export const updateProjectElementEarnedValue = defineServiceFn({
  input: elementEarnedValueValidator.safeExtend({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, { projectId, ...fields }) {
    const project = await service.requireOpenProject(ctx, projectId);
    if (isServiceError(project)) return project;
    const saved = await Result.tryPromise({
      try: () =>
        updateElementEarnedValue(ctx.asCaller.supabase, {
          ...fields,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (saved.isErr()) {
      if (saved.error instanceof EntitlementError) {
        return new EntitlementError({
          message: saved.error.message,
          cause: saved.error
        });
      }
      throw saved.error;
    }
    const result = saved.value;
    if (result.error) {
      // A database failure stays one; the ee function's own refusals
      // carry no code.
      if ("code" in result.error && result.error.code) {
        return unwrap(ctx, result);
      }
      return new ValidationError({
        message:
          result.error.message ?? "Failed to save the earned value fields"
      });
    }
    return { elementId: fields.elementId };
  }
});

// --- Trace links ----------------------------------------------------------------

/**
 * Get a project's trace links.
 *
 * @remarks
 * Lists every trace link of a project. Pages through the rows, because a
 * large project can have more than 1000 links.
 *
 * @mcp read
 */
export const getProjectElementLinks = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectElementLinks(
        ctx.asCaller.supabase,
        input.projectId,
        ctx.company.id
      )
    );
  }
});

/**
 * Add a trace link between two project elements.
 *
 * @remarks
 * Both elements must be in the project, and `canLink` decides with the
 * project's links: a `feeds` link is refused, because only a formula save
 * writes them. With a change request the link goes into it. A locked plan
 * takes a new link only through a change request.
 *
 * @mcp
 */
export const upsertProjectElementLink = defineServiceFn({
  input: projectElementLinkValidator.safeExtend({
    projectId: z.string(),
    changeRequestId: changeRequestIdField
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const { projectId, changeRequestId: crId, ...link } = input;
    const changeRequestId = crId ?? null;
    const project = await service.requireOpenProject(ctx, projectId);
    if (isServiceError(project)) return project;
    // A locked plan takes link changes only through a change request.
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId, companyId: ctx.company.id, changeRequestId }
    );
    if (locked) return new RuleError({ message: locked });

    if (changeRequestId) {
      return run(ctx, "upsertProjectElementLink", () =>
        service.addLinkToChangeRequest(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          projectId,
          changeRequestId,
          link
        })
      );
    }
    return unwrap(
      ctx,
      await service.upsertProjectElementLink(ctx.asCaller.supabase, {
        ...link,
        projectId,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      })
    );
  }
});

/**
 * Delete a trace link.
 *
 * @remarks
 * A `feeds` link belongs to a formula and is refused: edit the formula
 * instead. With a change request the delete goes into it. A locked plan
 * deletes a link only through a change request.
 *
 * @mcp destructive
 */
export const deleteProjectElementLink = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    id: z.string().min(1, { message: "No link selected" }),
    changeRequestId: changeRequestIdField
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const { projectId, id } = input;
    const changeRequestId = input.changeRequestId ?? null;
    const project = await service.requireOpenProject(ctx, projectId);
    if (isServiceError(project)) return project;
    // A locked plan takes link changes only through a change request.
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId, companyId: ctx.company.id, changeRequestId }
    );
    if (locked) return new RuleError({ message: locked });

    if (changeRequestId) {
      const queued = await run(ctx, "deleteProjectElementLink", () =>
        service.deleteLinkInChangeRequest(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          projectId,
          changeRequestId,
          linkId: id
        })
      );
      if (isServiceError(queued)) return queued;
      return { id };
    }
    const deleted = unwrap(
      ctx,
      await service.deleteProjectElementLink(
        ctx.asCaller.supabase,
        id,
        ctx.company.id
      )
    );
    if (isServiceError(deleted)) return deleted;
    return { id };
  }
});

/**
 * Mark a suspect trace link reviewed.
 *
 * @remarks
 * Clears `suspectSince` and records who reviewed it and when. Reviewing is
 * progress, not a plan change: it writes live, also on a locked plan.
 *
 * @mcp
 */
export const clearSuspectLink = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    id: z.string().min(1, { message: "No link selected" })
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const project = await service.requireOpenProject(ctx, input.projectId);
    if (isServiceError(project)) return project;
    return unwrap(
      ctx,
      await service.clearSuspectLink(ctx.asCaller.supabase, {
        id: input.id,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      })
    );
  }
});

/**
 * Save a Parameter's formula.
 *
 * @remarks
 * Refuses a parse error, a ref that is not a Parameter of the project, and a
 * cycle of `feeds` links. Then sets the Formula source and replaces the
 * element's incoming `feeds` links with one link from each ref, in one
 * transaction. A change request does not carry a formula, and a locked plan
 * takes none.
 */
export const saveParameterFormula = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    elementId: z.string(),
    formula: z.string(),
    changeRequestId: changeRequestIdField
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const { projectId } = input;
    const changeRequestId = input.changeRequestId ?? null;
    const project = await service.requireOpenProject(ctx, projectId);
    if (isServiceError(project)) return project;
    // A locked plan takes formula changes only through a change request.
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId, companyId: ctx.company.id, changeRequestId }
    );
    if (locked) return new RuleError({ message: locked });
    // A formula rewrites its feeds links, which a change request does not
    // carry yet.
    if (changeRequestId) {
      return new RuleError({
        message:
          "A formula cannot change in a change request. Leave the change request to edit it."
      });
    }

    const saved = await service.saveParameterFormula(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      elementId: input.elementId,
      formula: input.formula,
      projectId
    });
    if ("error" in saved) return new ValidationError({ message: saved.error });
    return saved;
  }
});

// --- Comments -------------------------------------------------------------------

/**
 * Get the comments on a project element.
 *
 * @remarks
 * Lists the comments on an element, oldest first.
 *
 * @mcp read
 */
export const getProjectElementComments = defineServiceFn({
  input: z.object({ projectElementId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectElementComments(
        ctx.asCaller.supabase,
        input.projectElementId,
        ctx.company.id
      )
    );
  }
});

/**
 * Add a comment to a project element.
 *
 * @remarks
 * `content` is the editor's JSON document, as a string.
 *
 * @mcp write
 */
export const insertProjectElementComment = defineServiceFn({
  input: projectElementCommentValidator,
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertProjectElementComment(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      })
    );
  }
});

/**
 * Delete a comment on a project element.
 *
 * @remarks
 * Only its author can delete it.
 *
 * @mcp destructive
 */
export const deleteProjectElementComment = defineServiceFn({
  input: z.object({
    id: z.string().min(1, { message: "No comment was given" })
  }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteProjectElementComment(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id,
        ctx.auditUserId
      )
    );
  }
});

// --- Plan lines, build from part, jobs and PO lines, capital assets ------------

// --- Plan lines --------------------------------------------------------------

/**
 * Get the plan lines of an element.
 *
 * @remarks
 * Gets the material, labor and other-cost plan lines of an element.
 *
 * @mcp read
 */
export const getProjectElementPlanLines = defineServiceFn({
  input: z.object({ projectElementId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectElementPlanLines(
        ctx.asCaller.supabase,
        input.projectElementId,
        ctx.company.id
      )
    );
  }
});

/**
 * Create or update a material plan line of an element.
 *
 * @remarks
 * Creates the line when `id` is empty, else updates it. Refused while the
 * project is Closed, and while its plan is locked unless the write goes into
 * a Draft change request (`changeRequestId`), where the line changes instead
 * of the live plan.
 *
 * @mcp
 */
export const upsertProjectElementMaterial = defineServiceFn({
  input: projectElementMaterialValidator.extend({
    projectId: z.string(),
    changeRequestId: z.string().nullish()
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, { projectId, changeRequestId, id, ...line }) {
    const refusal = await service.planLineWriteRefusal(ctx, {
      projectId,
      changeRequestId: changeRequestId ?? null
    });
    if (refusal) return refusal;

    if (changeRequestId) {
      const { projectElementId, ...fields } = line;
      return service.stagePlanLineChange(
        ctx,
        {
          projectId,
          changeRequestId,
          table: "projectElementMaterial",
          id,
          elementId: projectElementId,
          fields
        },
        "Failed to save the material"
      );
    }

    const saved = id
      ? await service.upsertProjectElementMaterial(ctx.asCaller.supabase, {
          ...line,
          id,
          companyId: ctx.company.id,
          updatedBy: ctx.auditUserId
        })
      : await service.upsertProjectElementMaterial(ctx.asCaller.supabase, {
          ...line,
          projectId,
          companyId: ctx.company.id,
          createdBy: ctx.auditUserId
        });
    if (saved.error || !saved.data) {
      return new InternalError({
        message: "Failed to save the material",
        cause: saved.error
      });
    }
    return { id: saved.data.id };
  }
});

/**
 * Delete a material plan line.
 *
 * @remarks
 * Refused while the project is Closed, and while its plan is locked unless
 * the delete goes into a Draft change request (`changeRequestId`).
 *
 * @mcp destructive
 */
export const deleteProjectElementMaterial = defineServiceFn({
  input: z.object({
    id: z.string().min(1),
    projectId: z.string(),
    changeRequestId: z.string().nullish()
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, { id, projectId, changeRequestId }) {
    const refusal = await service.planLineWriteRefusal(ctx, {
      projectId,
      changeRequestId: changeRequestId ?? null
    });
    if (refusal) return refusal;

    if (changeRequestId) {
      return service.stagePlanLineChange(
        ctx,
        {
          projectId,
          changeRequestId,
          table: "projectElementMaterial",
          id,
          remove: true
        },
        "Failed to delete the line"
      );
    }

    const deleted = await service.deleteProjectElementMaterial(
      ctx.asCaller.supabase,
      id,
      ctx.company.id
    );
    if (deleted.error) {
      return new InternalError({
        message: "Failed to delete the line",
        cause: deleted.error
      });
    }
    return { id };
  }
});

/**
 * Create or update a labor plan line of an element.
 *
 * @remarks
 * Creates the line when `id` is empty, else updates it. Refused while the
 * project is Closed, and while its plan is locked unless the write goes into
 * a Draft change request (`changeRequestId`), where the line changes instead
 * of the live plan.
 *
 * @mcp
 */
export const upsertProjectElementLabor = defineServiceFn({
  input: projectElementLaborValidator.extend({
    projectId: z.string(),
    changeRequestId: z.string().nullish()
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, { projectId, changeRequestId, id, ...line }) {
    const refusal = await service.planLineWriteRefusal(ctx, {
      projectId,
      changeRequestId: changeRequestId ?? null
    });
    if (refusal) return refusal;

    if (changeRequestId) {
      const { projectElementId, ...fields } = line;
      return service.stagePlanLineChange(
        ctx,
        {
          projectId,
          changeRequestId,
          table: "projectElementLabor",
          id,
          elementId: projectElementId,
          fields
        },
        "Failed to save the labor"
      );
    }

    const saved = id
      ? await service.upsertProjectElementLabor(ctx.asCaller.supabase, {
          ...line,
          id,
          companyId: ctx.company.id,
          updatedBy: ctx.auditUserId
        })
      : await service.upsertProjectElementLabor(ctx.asCaller.supabase, {
          ...line,
          projectId,
          companyId: ctx.company.id,
          createdBy: ctx.auditUserId
        });
    if (saved.error || !saved.data) {
      return new InternalError({
        message: "Failed to save the labor",
        cause: saved.error
      });
    }
    return { id: saved.data.id };
  }
});

/**
 * Delete a labor plan line.
 *
 * @remarks
 * Refused while the project is Closed, and while its plan is locked unless
 * the delete goes into a Draft change request (`changeRequestId`).
 *
 * @mcp destructive
 */
export const deleteProjectElementLabor = defineServiceFn({
  input: z.object({
    id: z.string().min(1),
    projectId: z.string(),
    changeRequestId: z.string().nullish()
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, { id, projectId, changeRequestId }) {
    const refusal = await service.planLineWriteRefusal(ctx, {
      projectId,
      changeRequestId: changeRequestId ?? null
    });
    if (refusal) return refusal;

    if (changeRequestId) {
      return service.stagePlanLineChange(
        ctx,
        {
          projectId,
          changeRequestId,
          table: "projectElementLabor",
          id,
          remove: true
        },
        "Failed to delete the line"
      );
    }

    const deleted = await service.deleteProjectElementLabor(
      ctx.asCaller.supabase,
      id,
      ctx.company.id
    );
    if (deleted.error) {
      return new InternalError({
        message: "Failed to delete the line",
        cause: deleted.error
      });
    }
    return { id };
  }
});

/**
 * Create or update an other-cost plan line of an element.
 *
 * @remarks
 * Creates the line when `id` is empty, else updates it. Refused while the
 * project is Closed, and while its plan is locked unless the write goes into
 * a Draft change request (`changeRequestId`), where the line changes instead
 * of the live plan.
 *
 * @mcp
 */
export const upsertProjectElementCost = defineServiceFn({
  input: projectElementCostValidator.extend({
    projectId: z.string(),
    changeRequestId: z.string().nullish()
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, { projectId, changeRequestId, id, ...line }) {
    const refusal = await service.planLineWriteRefusal(ctx, {
      projectId,
      changeRequestId: changeRequestId ?? null
    });
    if (refusal) return refusal;

    if (changeRequestId) {
      const { projectElementId, ...fields } = line;
      return service.stagePlanLineChange(
        ctx,
        {
          projectId,
          changeRequestId,
          table: "projectElementCost",
          id,
          elementId: projectElementId,
          fields
        },
        "Failed to save the cost"
      );
    }

    const saved = id
      ? await service.upsertProjectElementCost(ctx.asCaller.supabase, {
          ...line,
          id,
          companyId: ctx.company.id,
          updatedBy: ctx.auditUserId
        })
      : await service.upsertProjectElementCost(ctx.asCaller.supabase, {
          ...line,
          projectId,
          companyId: ctx.company.id,
          createdBy: ctx.auditUserId
        });
    if (saved.error || !saved.data) {
      return new InternalError({
        message: "Failed to save the cost",
        cause: saved.error
      });
    }
    return { id: saved.data.id };
  }
});

/**
 * Delete an other-cost plan line.
 *
 * @remarks
 * Refused while the project is Closed, and while its plan is locked unless
 * the delete goes into a Draft change request (`changeRequestId`).
 *
 * @mcp destructive
 */
export const deleteProjectElementCost = defineServiceFn({
  input: z.object({
    id: z.string().min(1),
    projectId: z.string(),
    changeRequestId: z.string().nullish()
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, { id, projectId, changeRequestId }) {
    const refusal = await service.planLineWriteRefusal(ctx, {
      projectId,
      changeRequestId: changeRequestId ?? null
    });
    if (refusal) return refusal;

    if (changeRequestId) {
      return service.stagePlanLineChange(
        ctx,
        {
          projectId,
          changeRequestId,
          table: "projectElementCost",
          id,
          remove: true
        },
        "Failed to delete the line"
      );
    }

    const deleted = await service.deleteProjectElementCost(
      ctx.asCaller.supabase,
      id,
      ctx.company.id
    );
    if (deleted.error) {
      return new InternalError({
        message: "Failed to delete the line",
        cause: deleted.error
      });
    }
    return { id };
  }
});

// --- Item values for Parameters ----------------------------------------------

/**
 * Get the values a Parameter reads from linked parts.
 *
 * @remarks
 * The unit cost (`itemCost`) and the custom field values of each item, keyed
 * by item id, then by `customField.id`. The custom fields live on the typed
 * item table (`part`, `material`, `tool`, `consumable`), whose `id` is the
 * item's `readableId`. Values stay as stored (form data stores strings).
 *
 * @param itemIds - The items to read.
 *
 * @mcp read
 */
export const getProjectItemValues = defineServiceFn({
  input: z.object({ itemIds: z.array(z.string()) }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    const values = unwrap(
      ctx,
      await service.getProjectItemValues(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.itemIds
      )
    );
    if (isServiceError(values)) return values;
    // A Map does not serialize: the tool returns an object keyed by item id.
    return Object.fromEntries(values);
  }
});

/**
 * Get what the elements linked to an item have charged.
 *
 * @remarks
 * Averaged per element: labor hours, material cost and the last posting date
 * (`get_element_history_by_item`). Only elements with a ledger row count.
 *
 * @mcp read
 */
export const getElementHistoryByItem = defineServiceFn({
  input: z.object({ itemId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getElementHistoryByItem(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.itemId
      )
    );
  }
});

/**
 * Get the Numeric custom fields of an item type.
 *
 * @remarks
 * The active Numeric custom fields of an item type, for a Parameter's
 * **Part field**. A type with no typed custom field table has none.
 *
 * @mcp read
 */
export const getItemNumericCustomFields = defineServiceFn({
  input: z.object({
    itemType: z.enum([
      "Part",
      "Material",
      "Tool",
      "Service",
      "Consumable",
      "Fixture"
    ])
  }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemNumericCustomFields(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.itemType
      )
    );
  }
});

// --- Build from part ---------------------------------------------------------

/**
 * Create elements under a parent from a serial, an item or a template.
 *
 * @remarks
 * Build from part: a serial's build history, an item's make method or a
 * template project's elements, down to `depth` levels, become planned
 * elements under `parentId` (the top level when empty), in one transaction.
 * Returns the number of elements created and the count of BOM lines the
 * source could not read.
 */
export const buildElementsFromPart = defineServiceFn({
  input: buildFromPartValidator.safeExtend({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, { projectId, ...data }) {
    const built = await Result.tryPromise({
      try: () =>
        service.buildElementsFromPart(ctx.asCaller.supabase, ctx.asSystem.pg, {
          ...service.toBuildFromPartArgs(data, ctx.company.id, projectId),
          userId: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({
          message: "The elements could not be created",
          cause
        })
    });
    if (built.isErr()) return built.error;
    return built.value;
  }
});

// --- Jobs and purchase order lines from plan-line materials ------------------

/**
 * Create a job for a Make to Order plan-line material.
 *
 * @remarks
 * The job is charged to the material's element. An Expense or Contract
 * project consumes the job; a Capitalize project builds the element's asset
 * under construction, so it must be released first. Refused for an item an
 * unreleased change notice holds, for a Make to Asset item that cannot
 * complete to the asset, and for a charge number that cannot take the job.
 * When one part CLIN of a project contract has the same item and bills this
 * element, the job builds that CLIN's part. The material remembers the job,
 * so the plan line shows it.
 *
 * @returns `jobId`, the new job.
 *
 * @param projectId - The project of the element.
 * @param projectElementId - The element the material is a plan line of.
 * @param materialId - The Make to Order plan line (a `projectElementMaterial` id). See projects_getProjectElementPlanLines.
 * @param quantity - How many to make, in the plan line's unit. Above 0.
 * @param dueDate - The job's due date, `YYYY-MM-DD`. Left out, the job has none.
 * @param locationId - The location that makes the job.
 *
 * @mcp
 */
export const createJobFromMaterial = defineServiceFn({
  input: createJobFromMaterialValidator.extend({
    projectId: z.string(),
    projectElementId: z.string()
  }),
  permission: Permissions.all(
    Permissions.Production.Jobs.Create,
    Permissions.Projects.Projects.View
  ),
  async run(
    ctx,
    { projectId, projectElementId, materialId, quantity, dueDate, locationId }
  ) {
    const companyId = ctx.company.id;

    const material = await ctx.asCaller.supabase
      .from("projectElementMaterial")
      .select(
        "id, itemId, methodType, unitOfMeasureCode, jobId, item:item!projectElementMaterial_itemId_fkey(unitOfMeasureCode, itemTrackingType)"
      )
      .eq("id", materialId)
      .eq("projectId", projectId)
      .eq("projectElementId", projectElementId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (material.error || !material.data) {
      if (material.error) {
        logger.error("Failed to load the plan-line material", {
          companyId,
          projectId,
          materialId,
          error: material.error
        });
      }
      return new NotFoundError({
        message: "The material is not on this element"
      });
    }
    if (material.data.methodType !== "Make to Order") {
      return new RuleError({
        message: "Only a Make to Order material makes a job"
      });
    }
    if (material.data.jobId) {
      return new ConflictError({
        message: "This material already has a job"
      });
    }

    // A part CLIN that bills this task: the job builds its part (section 10).
    const customerContractLineId = await service.findPartContractLine(
      ctx.asSystem.pg,
      {
        companyId,
        projectId,
        elementId: projectElementId,
        itemId: material.data.itemId
      }
    );

    return service.createProjectJob(ctx, {
      projectId,
      elementId: projectElementId,
      itemId: material.data.itemId,
      quantity,
      dueDate,
      locationId,
      materialId,
      unitOfMeasureCode:
        material.data.unitOfMeasureCode ??
        material.data.item?.unitOfMeasureCode ??
        null,
      customerContractLineId
    });
  }
});

/**
 * Create a job for a part on a task, with no plan line yet.
 *
 * @remarks
 * New Job on a task: a job for a part the company makes, charged to the
 * element. It adds the element's Make to Order plan line first, so the job's
 * card shows on the task; that refuses on a locked plan. An Expense or
 * Contract project consumes the job; a Capitalize project builds the
 * element's asset under construction. When one part CLIN of a project
 * contract has the same item and bills this element, the job builds that
 * CLIN's part. For a plan line that is already there, use
 * projects_createJobFromMaterial.
 *
 * @returns `jobId`, the new job.
 *
 * @param projectId - The project of the element.
 * @param projectElementId - The task the job is charged to.
 * @param itemId - A part the company makes (replenishment Make, or Buy and Make).
 * @param quantity - How many to make, in the part's unit. Above 0.
 * @param dueDate - The job's due date, `YYYY-MM-DD`. Left out, the job has none.
 * @param locationId - The location that makes the job.
 *
 * @mcp
 */
export const createProjectElementJob = defineServiceFn({
  input: newProjectJobValidator.extend({
    projectId: z.string(),
    projectElementId: z.string()
  }),
  permission: Permissions.all(
    Permissions.Production.Jobs.Create,
    Permissions.Projects.Projects.View
  ),
  async run(
    ctx,
    { projectId, projectElementId, itemId, quantity, dueDate, locationId }
  ) {
    const companyId = ctx.company.id;
    const item = await ctx.asCaller.supabase
      .from("item")
      .select("id, type, replenishmentSystem")
      .eq("id", itemId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (item.error || !item.data) {
      return new NotFoundError({
        message: "The part could not be found",
        cause: item.error
      });
    }
    if (item.data.type !== "Part" || item.data.replenishmentSystem === "Buy") {
      return new RuleError({ message: "Only a part you make gets a job" });
    }

    const customerContractLineId = await service.findPartContractLine(
      ctx.asSystem.pg,
      { companyId, projectId, elementId: projectElementId, itemId }
    );

    return service.createProjectJob(ctx, {
      projectId,
      elementId: projectElementId,
      itemId,
      quantity,
      dueDate,
      locationId,
      materialId: null,
      customerContractLineId
    });
  }
});

/**
 * Create a purchase order line for a Purchase to Order plan-line material.
 *
 * @remarks
 * The line is charged to the material's element, on a Draft purchase order
 * of the supplier (`purchaseOrderId`) or a new one at the project's location
 * (`purchaseOrderId` = `new`). The quantity is in the plan line's unit and
 * becomes purchase units through the supplier part's conversion factor,
 * raised to its minimum order quantity; the price is the supplier part's, else
 * the item's unit cost, in the order's currency. Refused for a material that
 * is not Purchase to Order or already has a PO line, and while purchasing is
 * blocked for the item. The material remembers the line, so the plan line
 * shows it.
 *
 * @returns `purchaseOrderId`, the order, and `purchaseOrderLineId`, the new line.
 *
 * @param projectId - The project of the element.
 * @param projectElementId - The element the material is a plan line of.
 * @param materialId - The Purchase to Order plan line (a `projectElementMaterial` id). See projects_getProjectElementPlanLines.
 * @param supplierId - The supplier to buy from.
 * @param quantity - How many to buy, in the plan line's unit. Above 0.
 * @param requiredDate - The line's required date, `YYYY-MM-DD`. Left out, the line has none.
 * @param purchaseOrderId - A Draft purchase order of the supplier, or `new` for a new one.
 *
 * @mcp
 */
export const createPurchaseOrderLineFromMaterial = defineServiceFn({
  input: createPurchaseOrderLineFromMaterialValidator.extend({
    projectId: z.string(),
    projectElementId: z.string()
  }),
  permission: Permissions.all(
    Permissions.Purchasing.PurchaseOrders.Create,
    Permissions.Projects.Projects.View
  ),
  async run(
    ctx,
    {
      projectId,
      projectElementId,
      materialId,
      supplierId,
      quantity,
      requiredDate,
      purchaseOrderId
    }
  ) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const companyGroupId = ctx.company.groupId;

    const [material, project, supplier] = await Promise.all([
      client
        .from("projectElementMaterial")
        .select(
          "id, itemId, methodType, unitOfMeasureCode, purchaseOrderLineId, item:item!projectElementMaterial_itemId_fkey(name, unitOfMeasureCode)"
        )
        .eq("id", materialId)
        .eq("projectId", projectId)
        .eq("projectElementId", projectElementId)
        .eq("companyId", companyId)
        .maybeSingle(),
      client
        .from("project")
        .select("locationId")
        .eq("id", projectId)
        .eq("companyId", companyId)
        .maybeSingle(),
      client
        .from("supplier")
        .select("id, taxPercent, currencyCode")
        .eq("id", supplierId)
        .eq("companyId", companyId)
        .maybeSingle()
    ]);
    if (material.error || !material.data) {
      if (material.error) {
        logger.error("Failed to load the plan-line material", {
          companyId,
          projectId,
          materialId,
          error: material.error
        });
      }
      return new NotFoundError({
        message: "The material is not on this element"
      });
    }
    if (material.data.methodType !== "Purchase to Order") {
      return new RuleError({
        message: "Only a Purchase to Order material makes a PO line"
      });
    }
    if (material.data.purchaseOrderLineId) {
      return new ConflictError({
        message: "This material already has a PO line"
      });
    }
    if (supplier.error || !supplier.data) {
      return new NotFoundError({ message: "The supplier does not exist" });
    }
    const chargeError = await service.chargeNumberError(client, companyId, {
      projectId,
      projectElementId
    });
    if (chargeError)
      return new ValidationError({ message: chargeError.message });

    const itemId = material.data.itemId;
    const terms = await service.getSupplierPartTerms(client, {
      companyId,
      itemId,
      supplierId,
      quantity
    });
    if (terms.purchasingBlocked) {
      return new RuleError({
        message: "Purchasing is blocked for this item"
      });
    }
    const { conversionFactor, purchaseQuantity } = terms;
    const part = terms.part;
    const inventoryUnit =
      material.data.unitOfMeasureCode ??
      material.data.item?.unitOfMeasureCode ??
      "EA";
    const locationId = project.data?.locationId ?? undefined;

    const opened = await service.openProjectPurchaseOrder(client, {
      companyId,
      companyGroupId,
      userId: ctx.auditUserId,
      supplier: supplier.data,
      purchaseOrderId,
      locationId
    });
    if (opened.error) {
      return refusal(opened.error.category, {
        message: opened.error.message,
        cause: opened.error.cause
      });
    }
    const { orderId, order, decimals } = opened.data;

    const priced = await service.getSupplierPartLinePrice(client, {
      companyId,
      itemId,
      part,
      conversionFactor,
      purchaseQuantity,
      order,
      baseCurrencyCode: opened.data.baseCurrencyCode
    });
    if (priced.error) return new RuleError({ message: priced.error.message });
    const supplierUnitPrice = priced.data;
    const taxPercent = Number(supplier.data.taxPercent ?? 0);
    const line = await upsertPurchaseOrderLine(client, {
      purchaseOrderId: orderId,
      itemId,
      description: material.data.item?.name ?? undefined,
      purchaseOrderLineType: "Part",
      purchaseQuantity,
      purchaseUnitOfMeasureCode: terms.purchaseUnit ?? inventoryUnit,
      inventoryUnitOfMeasureCode: inventoryUnit,
      conversionFactor,
      supplierUnitPrice,
      exchangeRate: order.exchangeRate,
      taxPercent,
      supplierTaxAmount: applyRate(
        taxableBase(supplierUnitPrice, purchaseQuantity, 0),
        taxPercent,
        decimals
      ),
      supplierShippingCost: 0,
      requiredDate: requiredDate || undefined,
      locationId,
      projectId,
      projectElementId,
      companyId,
      createdBy: ctx.auditUserId
    });
    if (line.error || !line.data) {
      return new InternalError({
        message: "Failed to create the purchase order line",
        cause: line.error
      });
    }

    // The service role: creating a PO line needs no right to edit the plan.
    const stamp = await ctx.asSystem.supabase
      .from("projectElementMaterial")
      .update({
        purchaseOrderLineId: line.data.id,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .eq("id", materialId)
      .eq("companyId", companyId);
    if (stamp.error) {
      // The line exists; only the plan line's pointer to it failed.
      logger.error("Failed to link the PO line to its plan-line material", {
        companyId,
        projectId,
        materialId,
        purchaseOrderLineId: line.data.id,
        error: stamp.error
      });
    }

    return { purchaseOrderId: orderId, purchaseOrderLineId: line.data.id };
  }
});

/**
 * Create a purchase order line charged to a task, with no plan line.
 *
 * @remarks
 * The task's Add Purchase Order. The line buys an item, a G/L account or a
 * fixed asset, on a Draft purchase order of the supplier (`purchaseOrderId`)
 * or a new one (`purchaseOrderId` = `new`). `unitPrice` is per purchase unit,
 * in the order's currency. An item's quantity is in its own unit and takes the
 * supplier part's conversion factor and minimum order quantity. Budget control applies
 * as on the purchase order's own form, except to a fixed asset, whose cost
 * goes to the asset and never to the project. A new order a refused line
 * leaves empty is deleted again.
 */
export const createProjectPurchaseOrderLine = defineServiceFn({
  input: createProjectPurchaseOrderLineInput,
  permission: Permissions.all(
    Permissions.Purchasing.PurchaseOrders.Create,
    Permissions.Projects.Projects.View
  ),
  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const { projectId, projectElementId, supplierId, purchaseOrderId } = input;

    const [project, supplier] = await Promise.all([
      client
        .from("project")
        .select("locationId")
        .eq("id", projectId)
        .eq("companyId", companyId)
        .maybeSingle(),
      client
        .from("supplier")
        .select("id, taxPercent, currencyCode")
        .eq("id", supplierId)
        .eq("companyId", companyId)
        .maybeSingle()
    ]);
    if (supplier.error || !supplier.data) {
      return new NotFoundError({ message: "The supplier does not exist" });
    }
    const chargeError = await service.chargeNumberError(client, companyId, {
      projectId,
      projectElementId,
      assetId: input.lineType === "Fixed Asset" ? input.assetId : null
    });
    if (chargeError)
      return new ValidationError({ message: chargeError.message });

    const projectLocationId = project.data?.locationId ?? undefined;
    const target = await service.getProjectPurchaseLineTarget(client, {
      companyId,
      companyGroupId: ctx.company.groupId,
      supplierId,
      line: input,
      projectLocationId,
      systemClient: ctx.asSystem.supabase
    });
    if (target.error) {
      return refusal(target.error.category, { message: target.error.message });
    }
    const { row, quantity } = target.data;

    const opened = await service.openProjectPurchaseOrder(client, {
      companyId,
      companyGroupId: ctx.company.groupId,
      userId: ctx.auditUserId,
      supplier: supplier.data,
      purchaseOrderId,
      locationId: projectLocationId
    });
    if (opened.error) {
      return refusal(opened.error.category, {
        message: opened.error.message,
        cause: opened.error.cause
      });
    }
    const { orderId, order, decimals } = opened.data;
    const discardNewOrder = async () => {
      if (purchaseOrderId !== NEW_PURCHASE_ORDER) return;
      const removed = await ctx.asSystem.supabase
        .from("purchaseOrder")
        .delete()
        .eq("id", orderId)
        .eq("companyId", companyId);
      if (removed.error) {
        logger.error("Failed to delete the empty purchase order", {
          companyId,
          purchaseOrderId: orderId,
          error: removed.error
        });
      }
    };

    const supplierUnitPrice = input.unitPrice ?? 0;

    const budget =
      input.lineType === "Fixed Asset"
        ? null
        : await service.checkProjectBudget(ctx.asSystem.pg, {
            companyId,
            source: "purchase",
            charges: [
              {
                projectId,
                projectElementId,
                amount:
                  quantity * (supplierUnitPrice / (order.exchangeRate || 1))
              }
            ]
          });
    if (budget?.status === "block") {
      await discardNewOrder();
      return new RuleError({ message: budget.message });
    }

    const taxPercent = Number(supplier.data.taxPercent ?? 0);
    const line = await upsertPurchaseOrderLine(client, {
      ...row,
      purchaseOrderId: orderId,
      purchaseQuantity: quantity,
      supplierUnitPrice,
      exchangeRate: order.exchangeRate,
      taxPercent,
      supplierTaxAmount: applyRate(
        taxableBase(supplierUnitPrice, quantity, 0),
        taxPercent,
        decimals
      ),
      supplierShippingCost: 0,
      requiredDate: input.requiredDate || undefined,
      projectId,
      projectElementId,
      companyId,
      createdBy: ctx.auditUserId
    });
    if (line.error || !line.data) {
      await discardNewOrder();
      return new InternalError({
        message: "Failed to create the purchase order line",
        cause: line.error
      });
    }

    return {
      purchaseOrderId: orderId,
      purchaseOrderLineId: line.data.id,
      budgetWarning: budget?.status === "warn" ? budget.message : null
    };
  }
});

// --- Pegging -----------------------------------------------------------------

/**
 * Get a project's pegs.
 *
 * @remarks
 * The current pegs, or those current at the end of the day `asOf` on the
 * company's calendar.
 *
 * @param asOf - A date, `YYYY-MM-DD`. Left out, the current pegs.
 *
 * @mcp read
 */
export const getProjectPegs = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    asOf: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
  }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, { projectId, asOf }) {
    const companyId = ctx.company.id;
    return unwrap(
      ctx,
      await service.getProjectPegs(ctx.asCaller.supabase, {
        companyId,
        projectId,
        // The end of the chosen day is the start of the next one.
        asOf: asOf
          ? toZoned(
              parseDate(asOf).add({ days: 1 }),
              await getCompanyTimeZone(ctx.asCaller.supabase, companyId)
            ).toAbsoluteString()
          : null
      })
    );
  }
});

/**
 * Replace a Soft peg of a project with a Manual peg.
 *
 * @remarks
 * A planner's override: the peg's demand is fixed to an open purchase order
 * line or job (`supplyType`, `supplyId`) of the same planning group and item,
 * for `quantity`, with a reason. Needs the planning groups feature. The ee
 * function writes past row-level security, so the caller needs
 * Edit on Projects.
 */
export const createManualPeg = defineServiceFn({
  input: z.object({
    projectId: z.string(),
    pegId: z.string().min(1),
    supplyType: z.enum(manualPegSupplyTypes),
    supplyId: z.string().min(1),
    quantity: z.number().positive(),
    manualReason: z.string().trim().min(1)
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const pegged = await Result.tryPromise({
      try: () =>
        pegging.createManualPeg(ctx.asSystem.pg, {
          ...input,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (pegged.isErr()) {
      if (!(pegged.error instanceof EntitlementError)) throw pegged.error;
      return new EntitlementError({
        message: "Upgrade to use planning groups",
        cause: pegged.error
      });
    }
    const result = pegged.value;
    if (result.error || !result.id) {
      logger.error("Failed to create a manual peg", {
        companyId: ctx.company.id,
        projectId: input.projectId,
        error: result.error
      });
      return new RuleError({
        message: result.error ?? "The peg has changed. Reload the page."
      });
    }
    return { id: result.id };
  }
});

// --- Place in service --------------------------------------------------------

/**
 * Place a capital project's assets under construction in service.
 *
 * @remarks
 * Capitalizes each selected asset into the in-service class `toClassId`
 * (post-asset-transfer `capitalizeCip`), one transfer document per asset, each
 * in its own transaction: an asset that fails stays under construction, the
 * others stay capitalized. A final-asset element whose asset went into
 * service moves, with its descendants, to the default Completed state.
 * Returns one result per asset, with the refusal of each that failed.
 *
 * @mcp
 */
export const placeProjectAssetsInService = defineServiceFn({
  input: placeInServiceValidator.extend({ projectId: z.string() }),
  permission: Permissions.all(
    Permissions.Projects.Projects.Edit,
    Permissions.Accounting.Assets.Create
  ),
  async run(ctx, { projectId, fixedAssetIds, toClassId, inServiceDate }) {
    const companyId = ctx.company.id;
    const db = ctx.asSystem.pg;
    const assets = await service.getProjectCapitalAssets(db, {
      companyId,
      projectId
    });
    const assetById = new Map(assets.map((asset) => [asset.id, asset]));

    const results: {
      fixedAssetId: string;
      label: string;
      error: string | null;
    }[] = [];
    for (const fixedAssetId of fixedAssetIds) {
      const asset = assetById.get(fixedAssetId);
      if (!asset) {
        results.push({
          fixedAssetId,
          label: fixedAssetId,
          error: "The asset is not part of this project"
        });
        continue;
      }
      const label = `${asset.fixedAssetId} ${asset.name}`;
      // One posting per asset by design: each is its own transfer document.
      const result = await invokeAssetTransfer(ctx.asCaller.supabase, db, {
        type: "capitalizeCip",
        companyId,
        userId: ctx.auditUserId,
        fixedAssetId,
        toClassId,
        inServiceDate
      });
      if (result.error) {
        logger.error("Failed to place an asset in service", {
          companyId,
          projectId,
          fixedAssetId,
          error: result.error
        });
      }
      results.push({
        fixedAssetId,
        label,
        error: result.error
          ? getErrorMessage(result.error, "Failed to capitalize the asset")
          : null
      });
    }

    const placedElementIds = results
      .filter((result) => !result.error)
      .map((result) => assetById.get(result.fixedAssetId)?.elementId)
      .filter((id): id is string => Boolean(id));
    const completed = await Result.tryPromise({
      try: () =>
        service.completeElementSubtrees(db, {
          companyId,
          projectId,
          elementIds: placedElementIds,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (completed.isErr()) {
      logger.error("Failed to complete the placed elements", {
        companyId,
        projectId,
        error: completed.error
      });
    }

    return { results };
  }
});

// --- Labor categories, timesheets, issues and expenses -------------------------

// --- Labor categories ----------------------------------------------------------

/**
 * List the labor categories of the company.
 *
 * @remarks
 * Each category carries its cost rates (`costRate`, `billRate`,
 * `effectiveFrom`). `search` matches the name.
 *
 * @mcp read
 */
export const getLaborCategories = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Projects.LaborCategories.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getLaborCategories(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, {
          ...input,
          search: input.search ?? null
        }).build()
      )
    );
  }
});

/**
 * Get one labor category by id, with all its fields.
 *
 * @mcp read
 */
export const getLaborCategory = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: Permissions.Projects.LaborCategories.View,
  async run(ctx, { id }) {
    return unwrap(
      ctx,
      await service.getLaborCategory(ctx.asCaller.supabase, id, ctx.company.id)
    );
  }
});

/**
 * List the active labor categories as id, name and R&D activity role.
 *
 * @mcp read
 */
export const getLaborCategoriesList = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Projects.LaborCategories.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getLaborCategoriesList(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * Create or update a labor category.
 *
 * @remarks
 * With `id` it updates that category (needs Edit on Labor Categories); without,
 * it creates one (needs Create on Labor Categories).
 *
 * @mcp
 */
export const upsertLaborCategory = defineServiceFn({
  input: laborCategoryValidator,
  // Create and update need different permissions: the body decides.
  permission: "employee",
  async run(ctx, { id, ...fields }) {
    const lacking = ctx.lacks({
      "projects.laborCategories": id ? "Edit" : "Create"
    });
    if (lacking) return lacking;
    const result = id
      ? await service.upsertLaborCategory(ctx.asCaller.supabase, {
          ...fields,
          id,
          companyId: ctx.company.id,
          updatedBy: ctx.auditUserId
        })
      : await service.upsertLaborCategory(ctx.asCaller.supabase, {
          ...fields,
          companyId: ctx.company.id,
          createdBy: ctx.auditUserId
        });
    if (result.error) {
      return new InternalError({
        message: id
          ? "Failed to update the labor category"
          : "Failed to create the labor category",
        cause: result.error
      });
    }
    return { id: result.data.id };
  }
});

/**
 * List the cost rates of a labor category, newest first.
 *
 * @mcp read
 */
export const getLaborCategoryRates = defineServiceFn({
  input: z.object({ laborCategoryId: z.string().min(1) }),
  permission: Permissions.Projects.LaborCategories.View,
  async run(ctx, { laborCategoryId }) {
    return unwrap(
      ctx,
      await service.getLaborCategoryRates(
        ctx.asCaller.supabase,
        laborCategoryId,
        ctx.company.id
      )
    );
  }
});

/**
 * Create or update a cost rate of a labor category.
 *
 * @remarks
 * An effective-dated cost rate, with its default bill rate (the price of an
 * hour on a Time & Materials contract line with no contract rate). With `id`
 * it updates that rate.
 *
 * @mcp
 */
export const upsertLaborCategoryRate = defineServiceFn({
  input: laborCategoryRateValidator,
  permission: Permissions.Projects.LaborCategories.Edit,
  async run(ctx, { id, ...rate }) {
    const result = id
      ? await service.upsertLaborCategoryRate(ctx.asCaller.supabase, {
          ...rate,
          id,
          companyId: ctx.company.id,
          updatedBy: ctx.auditUserId
        })
      : await service.upsertLaborCategoryRate(ctx.asCaller.supabase, {
          ...rate,
          companyId: ctx.company.id,
          createdBy: ctx.auditUserId
        });
    if (result.error) {
      return new InternalError({
        message: "Failed to save the rate",
        cause: result.error
      });
    }
    return { id: result.data.id };
  }
});

// --- Timesheets ----------------------------------------------------------------

/**
 * Get an employee's timesheet entries between two dates.
 *
 * @remarks
 * Both dates are inclusive. Each entry has the project, element and labor
 * category names. Left out, `employeeId` is the caller.
 *
 * @mcp read
 */
export const getTimesheetWeek = defineServiceFn({
  input: z.object({
    employeeId: z.string().min(1).optional(),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTimesheetWeek(ctx.asCaller.supabase, {
        companyId: ctx.company.id,
        employeeId: input.employeeId ?? ctx.auditUserId,
        from: input.from,
        to: input.to
      })
    );
  }
});

/**
 * Get another employee's timesheet week for approval.
 *
 * @remarks
 * The grid of Projects → Approvals → an employee: the week's entries, the
 * hours clocked per day, the employee's name and the days the employee is
 * recorded absent. `weekOffset` counts weeks from this one. An approver
 * compares the week with the clock-ins, so they are read as the system
 * although RLS shows them on the Timecards page only: Edit on Approvals is
 * the gate.
 */
export const getTimesheetApprovalView = defineServiceFn({
  input: z.object({
    employeeId: z.string().min(1),
    weekOffset: z.number().int()
  }),
  permission: Permissions.Projects.Approvals.Edit,
  async run(ctx, input) {
    return service.getTimesheetApprovalView(
      ctx.asCaller.supabase,
      ctx.asSystem.supabase,
      { companyId: ctx.company.id, ...input }
    );
  }
});

/**
 * Save one timesheet entry.
 *
 * @remarks
 * Runs `save-timesheet-entry`: one cell of the grid (employee, date, charge
 * number, labor category), or a new entry in `add` mode. Saving never posts.
 * Left out, `employeeId` is the caller. Another employee's week can be
 * changed by a user with Edit on Approvals (in DCAA mode the entry then
 * waits in Pending Employee Review). An empty element,
 * work location or R&D role is none. A budget overrun never refuses the
 * entry: it comes back as `warning`. An API key needs Edit on Projects.
 *
 * @mcp
 */
export const saveTimesheetEntry = defineServiceFn({
  input: saveTimesheetEntryInput.extend({
    employeeId: z.string().min(1).optional(),
    projectElementId: z.string().nullable().optional(),
    workLocationId: z.string().nullable().optional(),
    rdActivityRole: z
      .union([z.enum(rdActivityRoles), z.literal("")])
      .nullable()
      .optional(),
    // The grid sends "" for a row with no job; the posting input maps it to null.
    jobId: z.string().nullable().optional(),
    jobOperationId: z.string().nullable().optional()
  }),
  // Your own time needs company membership; another employee's needs Edit
  // on Approvals, checked in the body.
  permission: "employee",
  async run(ctx, input) {
    const refusedKey = refuseKeyWithout(
      ctx,
      Permissions.Projects.Projects.Edit
    );
    if (refusedKey) return refusedKey;

    const employeeId = input.employeeId ?? ctx.auditUserId;
    // Changing a colleague's time is an Approvals action, as RLS on
    // `timesheetEntry` has it; the posting writes as the system.
    if (employeeId !== ctx.auditUserId) {
      const lacking = ctx.lacks(Permissions.Projects.Approvals.Edit);
      if (lacking) return lacking;
    }

    const saved = await run(ctx, "save-timesheet-entry", () =>
      service.saveTimesheetEntry(
        ctx,
        service.saveTimesheetEntryPostingInput({ ...input, employeeId })
      )
    );
    if (isServiceError(saved)) return saved;

    // Budget control (Government Contracting 5c): a timesheet only warns.
    const warning = await service.timesheetBudgetWarning(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      projectId: input.projectId,
      projectElementId: input.projectElementId,
      laborCategoryId: input.laborCategoryId,
      entryDate: input.entryDate,
      hours: input.hours
    });
    return { ...saved, warning };
  }
});

/**
 * Log time on an element as a new entry for the caller.
 *
 * @remarks
 * Adds an entry through `save-timesheet-entry` (`add` mode, so DCAA mode
 * applies its controls). In Standard mode the entry is Submitted: with
 * approvals off it posts at once (`post-timesheet`), with approvals on it
 * waits in Approvals. In DCAA mode the entry is Draft until the week is
 * certified. `outcome` says which happened; a failed post leaves the entry
 * logged and comes back as `postingError`. A budget overrun is `warning`. An
 * API key needs Edit on Projects.
 *
 * @mcp
 */
export const logTimesheetEntry = defineServiceFn({
  input: logTimeValidator,
  permission: "employee",
  async run(ctx, input) {
    const refusedKey = refuseKeyWithout(
      ctx,
      Permissions.Projects.Projects.Edit
    );
    if (refusedKey) return refusedKey;

    const settings = await getCompanySettings(
      ctx.asCaller.supabase,
      ctx.company.id
    );
    if (settings.error) {
      return new InternalError({
        message: "Failed to load the company settings",
        cause: settings.error
      });
    }

    const saved = await run(ctx, "save-timesheet-entry", () =>
      service.saveTimesheetEntry(
        ctx,
        service.saveTimesheetEntryPostingInput({
          ...input,
          mode: "add",
          status: "Submitted",
          employeeId: ctx.auditUserId
        })
      )
    );
    if (isServiceError(saved)) return saved;
    if (!saved.entryId)
      return new InternalError({ message: "Failed to log the time" });
    const entryId = saved.entryId;

    // Budget control (Government Contracting 5c): a timesheet only warns
    // (DCAAM 7641.90).
    const warning = await service.timesheetBudgetWarning(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      projectId: input.projectId,
      projectElementId: input.projectElementId,
      laborCategoryId: input.laborCategoryId,
      entryDate: input.entryDate,
      hours: input.hours
    });

    // DCAA mode: the entry is Draft until the employee certifies the week.
    if (saved.status !== "Submitted") {
      return {
        entryId,
        status: saved.status,
        outcome: "saved" as const,
        warning,
        postingError: null
      };
    }
    if (settings.data.timesheetApprovalRequired) {
      return {
        entryId,
        status: saved.status,
        outcome: "submitted" as const,
        warning,
        postingError: null
      };
    }

    const postingError = await service.postTimesheetEntries(ctx, {
      timesheetEntryIds: [entryId]
    });
    return {
      entryId,
      status: saved.status,
      outcome: "posted" as const,
      warning,
      postingError
    };
  }
});

/**
 * Submit one week of the caller's timesheet.
 *
 * @remarks
 * Runs `submit-timesheet-week` on the caller's Draft entries in the ISO week
 * that starts on `weekStart`; DCAA mode also certifies the week with
 * `certificationText`. Refuses a week with no draft hours. With approvals off
 * the entries post at once (`post-timesheet`); a failed post leaves them
 * submitted and comes back as `postingError`. `warnings` (the timecard check)
 * never stop the week.
 */
export const submitTimesheetWeek = defineServiceFn({
  input: z.object({
    weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    certificationText: z.string().optional()
  }),
  permission: "employee",
  async run(ctx, input) {
    const submitted = await run(ctx, "submit-timesheet-week", () =>
      service.submitTimesheetWeek(ctx, {
        employeeId: ctx.auditUserId,
        weekStart: input.weekStart,
        certificationText: input.certificationText || undefined
      })
    );
    if (isServiceError(submitted)) return submitted;
    const { entryIds, warnings } = submitted;
    if (entryIds.length === 0) {
      return new RuleError({
        message: "This week has no draft hours to submit"
      });
    }

    const settings = await getCompanySettings(
      ctx.asCaller.supabase,
      ctx.company.id
    );
    if (settings.error) {
      logger.error("Failed to load company settings", {
        companyId: ctx.company.id,
        error: settings.error
      });
    }
    if (settings.data?.timesheetApprovalRequired ?? true) {
      return { entryIds, warnings, posted: false, postingError: null };
    }

    const postingError = await service.postTimesheetEntries(ctx, {
      timesheetEntryIds: entryIds
    });
    return { entryIds, warnings, posted: !postingError, postingError };
  }
});

/**
 * Post Submitted or Approved timesheet entries.
 *
 * @remarks
 * Runs `post-timesheet`: the cost goes Dr the project account / Cr
 * laborAbsorptionAccount, one projectLedger row per entry, and each entry is
 * stamped Posted. Entries that are not postable are skipped. It does not
 * check approval routing: the approval operations do.
 */
export const postTimesheet = defineServiceFn({
  input: postTimesheetInput,
  permission: service.postTimesheetPermission,
  async run(ctx, input) {
    return run(ctx, "post-timesheet", () => service.postTimesheet(ctx, input));
  }
});

/**
 * Approve Submitted timesheet entries and post them.
 *
 * @remarks
 * In DCAA mode a labor transfer needs an approver other than the requester;
 * every entry is checked before any status changes. The approved entries
 * post at once (`post-timesheet`); a failed post leaves them Approved and
 * comes back as `postingError`. Refuses when no entry could be approved.
 *
 * @mcp
 */
export const approveTimesheetEntries = defineServiceFn({
  input: z.object({ ids: z.array(z.string().min(1)).min(1) }),
  permission: Permissions.Projects.Approvals.Edit,
  async run(ctx, { ids }) {
    const refusal = await service.timesheetApprovalRefusal(
      ctx.asCaller.supabase,
      { companyId: ctx.company.id, approverId: ctx.auditUserId, ids }
    );
    if (refusal) return new RuleError({ message: refusal });

    const approved = await service.approveTimesheetEntries(
      ctx.asCaller.supabase,
      { ids, companyId: ctx.company.id, approvedBy: ctx.auditUserId }
    );
    if (approved.error) {
      return new InternalError({
        message: "Failed to approve the time",
        cause: approved.error
      });
    }
    const approvedIds = (approved.data ?? []).map((row) => row.id);
    if (approvedIds.length === 0) {
      return new ConflictError({
        message: "No entry could be approved. Reload the page."
      });
    }

    const postingError = await service.postTimesheetEntries(ctx, {
      timesheetEntryIds: approvedIds
    });
    if (!postingError) return { approvedIds, postingError };

    // The post rolled back whole. Approved is not a status anyone can act on
    // again, so the entries go back to wait for approval.
    const reopened = await service.reopenUnpostedApprovals(
      ctx.asCaller.supabase,
      {
        ids: approvedIds,
        companyId: ctx.company.id,
        updatedBy: ctx.auditUserId
      }
    );
    if (reopened.error) {
      logger.error("Failed to reopen time whose post failed", {
        companyId: ctx.company.id,
        ids: approvedIds,
        error: reopened.error
      });
    }
    return { approvedIds: [], postingError };
  }
});

/**
 * Reject Submitted timesheet entries with a note.
 *
 * @remarks
 * The employee can edit them again. A note is required.
 *
 * @mcp
 */
export const rejectTimesheetEntries = defineServiceFn({
  input: z.object({
    ids: z.array(z.string().min(1)).min(1),
    note: z.string()
  }),
  permission: Permissions.Projects.Approvals.Edit,
  async run(ctx, input) {
    const note = input.note.trim();
    if (!note) {
      return new ValidationError({
        message: "A note is required to reject time"
      });
    }
    const rejected = await service.rejectTimesheetEntries(
      ctx.asCaller.supabase,
      {
        ids: input.ids,
        companyId: ctx.company.id,
        note,
        updatedBy: ctx.auditUserId
      }
    );
    if (rejected.error) {
      return new InternalError({
        message: "Failed to reject the time",
        cause: rejected.error
      });
    }
    return { rejectedIds: (rejected.data ?? []).map((row) => row.id) };
  }
});

/**
 * Correct one of the caller's posted timesheet entries.
 *
 * @remarks
 * Writes a Submitted reversal of the posted hours and, when `hours` is not 0,
 * a Submitted replacement, both with the reason. A replacement on another
 * charge number (`projectId`, `projectElementId`) or labor category is a
 * labor transfer. In DCAA mode the correction writes one revision on the
 * original, and a labor transfer always waits for another user's approval.
 * Otherwise, with approvals off both post at once (`post-timesheet`); a failed
 * post comes back as `postingError`. `outcome` says which happened. An API key
 * needs Edit on Projects.
 *
 * @mcp
 */
export const createTimesheetCorrection = defineServiceFn({
  input: timesheetCorrectionValidator,
  permission: "employee",
  async run(ctx, input) {
    const refusedKey = refuseKeyWithout(
      ctx,
      Permissions.Projects.Projects.Edit
    );
    if (refusedKey) return refusedKey;

    // The correction runs over Kysely (no RLS), so the entry must be the
    // caller's own.
    const entry = await ctx.asCaller.supabase
      .from("timesheetEntry")
      .select("id")
      .eq("id", input.timesheetEntryId)
      .eq("companyId", ctx.company.id)
      .eq("employeeId", ctx.auditUserId)
      .maybeSingle();
    if (entry.error || !entry.data) {
      return new NotFoundError({
        message: "The timesheet entry does not exist"
      });
    }

    const corrected = await Result.tryPromise({
      try: () =>
        service.createTimesheetCorrection(ctx.asSystem.pg, {
          ...input,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (corrected.isErr()) {
      logger.error("Failed to correct a timesheet entry", {
        companyId: ctx.company.id,
        error: corrected.error
      });
      return new RuleError({
        message: getErrorMessage(
          corrected.error,
          "Failed to correct the entry"
        ),
        cause: corrected.error
      });
    }
    const correction = corrected.value;

    const settings = await getCompanySettings(
      ctx.asCaller.supabase,
      ctx.company.id
    );
    if (settings.error) {
      logger.error("Failed to load company settings", {
        companyId: ctx.company.id,
        error: settings.error
      });
    }
    // DCAA mode: a labor transfer needs an approver other than the requester
    // (`assertCanApprove`), so it never posts on its own.
    if (
      correction.isTransfer &&
      settings.data?.timekeepingControls === "DCAA"
    ) {
      return {
        ...correction,
        outcome: "transferAwaitingApproval" as const,
        postingError: null
      };
    }
    if (settings.data?.timesheetApprovalRequired ?? true) {
      return {
        ...correction,
        outcome: "awaitingApproval" as const,
        postingError: null
      };
    }

    const postingError = await service.postTimesheetEntries(ctx, {
      timesheetEntryIds: [
        correction.reversalId,
        ...(correction.replacementId ? [correction.replacementId] : [])
      ]
    });
    return { ...correction, outcome: "posted" as const, postingError };
  }
});

/**
 * Accept the changes another user made to the caller's timesheet.
 *
 * @remarks
 * DCAA mode. Each entry, which must be the caller's and in Pending Employee
 * Review, returns to Draft with one revision "Accepted by employee".
 */
export const acceptTimesheetReview = defineServiceFn({
  input: timesheetReviewAcceptValidator,
  permission: "employee",
  async run(ctx, { ids }) {
    const accepted = await Result.tryPromise({
      try: () =>
        service.acceptTimesheetReview(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          employeeId: ctx.auditUserId,
          ids,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (accepted.isErr()) {
      logger.error("Failed to accept timesheet changes", {
        companyId: ctx.company.id,
        error: accepted.error
      });
      return new RuleError({
        message: getErrorMessage(accepted.error, "Failed to accept"),
        cause: accepted.error
      });
    }
    return { acceptedIds: accepted.value };
  }
});

/**
 * List the revisions of one timesheet entry, oldest first.
 *
 * @remarks
 * Who changed it, when, why, and the fields before and after.
 *
 * @mcp read
 */
export const getTimesheetRevisions = defineServiceFn({
  input: z.object({ timesheetEntryId: z.string().min(1) }),
  permission: Permissions.Projects.Approvals.View,
  async run(ctx, { timesheetEntryId }) {
    return unwrap(
      ctx,
      await service.getTimesheetRevisions(ctx.asCaller.supabase, {
        companyId: ctx.company.id,
        timesheetEntryId
      })
    );
  }
});

/**
 * List an employee's entries in Pending Employee Review.
 *
 * @remarks
 * Each entry has its latest revision: the change the employee must accept.
 * Left out, `employeeId` is the caller.
 *
 * @mcp read
 */
export const getPendingReviewEntries = defineServiceFn({
  input: z.object({ employeeId: z.string().min(1).optional() }),
  permission: Permissions.Projects.Approvals.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPendingReviewEntries(ctx.asCaller.supabase, {
        companyId: ctx.company.id,
        employeeId: input.employeeId ?? ctx.auditUserId
      })
    );
  }
});

/**
 * Count the Submitted timesheet entries of the company.
 *
 * @remarks
 * These are the entries waiting for approval.
 *
 * @mcp read
 */
export const getTimesheetApprovalCount = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Projects.Approvals.View,
  async run(ctx) {
    const result = await service.getTimesheetApprovalCount(
      ctx.asCaller.supabase,
      ctx.company.id
    );
    if (result.error) {
      return new InternalError({
        message: "Failed to count the timesheet approvals",
        cause: result.error
      });
    }
    return { count: result.count ?? 0 };
  }
});

/**
 * List the Submitted timesheet entries, grouped by employee and week.
 *
 * @remarks
 * Weeks start on Monday. When `ownerId` is set, only entries on projects that
 * user owns are listed.
 *
 * @mcp read
 */
export const getTimesheetApprovals = defineServiceFn({
  input: z.object({ ownerId: z.string().min(1).nullable().optional() }),
  permission: Permissions.Projects.Approvals.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTimesheetApprovals(
        ctx.asCaller.supabase,
        ctx.company.id,
        { ownerId: input.ownerId ?? null }
      )
    );
  }
});

/**
 * Remind employees of the days they have entered no time.
 *
 * @remarks
 * The Missing Time report's reminder. The dates are read again for the range;
 * an employee with none gets no reminder. Returns how many were sent.
 */
export const sendMissingTimeReminders = defineServiceFn({
  input: z.object({
    employeeIds: z.array(z.string().min(1)),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  }),
  permission: missingTimeReminderGate,
  async run(ctx, { employeeIds, startDate, endDate }) {
    // The dates come from the database again, not from the caller.
    const employees = await service.getMissingTimeByEmployee(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      from: startDate,
      to: endDate,
      excluded: false
    });
    const chosen = employees.filter(
      (employee) =>
        employeeIds.includes(employee.employeeId) && employee.dates.length > 0
    );

    // A reminder names five dates, then "and N more".
    const reminded = await Result.tryPromise({
      try: () =>
        Promise.all(
          chosen.map((employee) => {
            const shown = employee.dates
              .slice(0, 5)
              .map((date) => formatDate(date))
              .join(", ");
            const more = employee.dates.length - 5;
            return trigger("notify", {
              event: NotificationEvent.TimesheetMissing,
              companyId: ctx.company.id,
              documentId: employee.dates[employee.dates.length - 1]!,
              recipient: { type: "users", userIds: [employee.employeeId] },
              from: ctx.auditUserId,
              body:
                more > 0
                  ? `No time entered for ${shown} and ${more} more days`
                  : `No time entered for ${shown}`
            });
          })
        ),
      catch: (error) => error
    });
    if (reminded.isErr()) {
      logger.error("Failed to send the missing time reminders", {
        companyId: ctx.company.id,
        employeeIds,
        error: reminded.error
      });
      return new InternalError({
        message: "Failed to send the reminders",
        cause: reminded.error
      });
    }
    return { sent: chosen.length };
  }
});

/**
 * Take an employee out of the Missing Time report, or back in.
 *
 * @remarks
 * Sets `timesheetRequired` on the employee's job record. An employee with it off
 * gets no missing time notice and is not counted by the close check.
 * Refuses an employee with no job record.
 *
 * @param employeeId - The employee's user id.
 * @param timesheetRequired - False takes the employee out of the report; true puts them back.
 *
 * @mcp
 */
export const updateTimesheetRequired = defineServiceFn({
  input: z.object({
    employeeId: z.string().min(1),
    timesheetRequired: z.boolean()
  }),
  permission: Permissions.all(
    Permissions.Projects.Reports.View,
    Permissions.People.Employees.Edit
  ),
  async run(ctx, { employeeId, timesheetRequired }) {
    const saved = await Result.tryPromise({
      try: () =>
        service.updateTimesheetRequired(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          employeeId,
          timesheetRequired,
          updatedBy: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (saved.isErr()) {
      logger.error("Failed to update timesheetRequired", {
        companyId: ctx.company.id,
        employeeId,
        error: saved.error
      });
      return new InternalError({
        message: "Failed to update",
        cause: saved.error
      });
    }
    if (!saved.value) {
      return new RuleError({
        message: "Set up the person's job before you change this"
      });
    }
    return { employeeId, timesheetRequired };
  }
});

// --- Charges: expenses and issues --------------------------------------------------

/**
 * Charge a cost to a project element.
 *
 * @remarks
 * Inserts a project expense entry and posts it (`post-project-expense`: Dr
 * the project account / Cr the employee payable, one Other Direct ledger row). An entry that
 * does not post is deleted again, so a refusal leaves nothing behind. Budget
 * control (Government Contracting 5c): a Block budget refuses the charge, a
 * Warn budget posts it and returns the overrun as `budgetWarning`.
 *
 * @returns The expense entry's `id` and the `budgetWarning`.
 *
 * @mcp
 */
export const createProjectExpense = defineServiceFn({
  input: projectExpenseValidator,
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const budget = await service.checkProjectBudget(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      source: "purchase",
      charges: [
        {
          projectId: input.projectId,
          projectElementId: input.projectElementId,
          amount: input.amount
        }
      ]
    });
    if (budget.status === "block")
      return new RuleError({ message: budget.message });

    const added = await service.addProjectExpense(ctx, input);
    if ("postingError" in added)
      return new RuleError({ message: added.postingError });
    return {
      id: added.id,
      budgetWarning: budget.status === "warn" ? budget.message : null
    };
  }
});

/**
 * Issue stock to a project, or return it.
 *
 * @remarks
 * Runs `post-project-issue`: the stock leaves (or re-enters) inventory at its
 * carrying cost and the offset posts to the project account. Budget control
 * (Government Contracting 5c): an Issue charges the item's unit cost to the
 * element, so a Block budget refuses it and a Warn budget posts it and
 * returns the overrun as `budgetWarning`. A Return is never checked.
 *
 * @mcp
 */
export const postProjectIssue = defineServiceFn({
  input: projectIssueValidator,
  permission: PROJECT_ISSUE_GATE,
  async run(ctx, input) {
    let budgetWarning: string | null = null;
    if (input.direction === "Issue") {
      const cost = await ctx.asSystem.pg
        .selectFrom("itemCost")
        .select("unitCost")
        .where("itemId", "=", input.itemId)
        .where("companyId", "=", ctx.company.id)
        .executeTakeFirst();
      const budget = await service.checkProjectBudget(ctx.asSystem.pg, {
        companyId: ctx.company.id,
        source: "issue",
        charges: [
          {
            projectId: input.projectId,
            projectElementId: input.projectElementId ?? null,
            amount: input.quantity * Number(cost?.unitCost ?? 0)
          }
        ]
      });
      if (budget.status === "block")
        return new RuleError({ message: budget.message });
      if (budget.status === "warn") budgetWarning = budget.message;
    }

    const posted = await run(ctx, "post-project-issue", () =>
      service.postProjectIssue(ctx, service.projectIssuePostingInput(input))
    );
    if (isServiceError(posted)) return posted;
    return { ...posted, budgetWarning };
  }
});

// --- Billing, planning groups, project stock transfers, indirect rates ---------

// --- Contract billing --------------------------------------------------------

/**
 * Get a project's billing elements.
 *
 * @remarks
 * Lists the billing elements of one project (`isBilling`), for a contract
 * line's billing element. Only a Contract-treatment project has them.
 *
 * @mcp read
 */
export const getProjectBillingElements = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, { projectId }) {
    return unwrap(
      ctx,
      await service.getProjectBillingElements(
        ctx.asCaller.supabase,
        projectId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get the billable items of contract billing lines.
 *
 * @remarks
 * Lists the billable items of contract billing lines, with the ledger row's
 * posting date and cost type, and the invoice that billed each one. Filter
 * by contract line, project or status.
 *
 * @mcp read
 */
export const getContractBillableItems = defineServiceFn({
  input: z.looseObject({
    customerContractLineId: z.string().nullable().optional(),
    projectId: z.string().nullable().optional(),
    status: z
      .array(z.enum(Constants.public.Enums.projectBillableItemStatus))
      .nullable()
      .optional(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0)
  }),
  // Approvals and a contracts page, checked in the body.
  permission: "employee",
  async run(ctx, input) {
    const refused = service.refuseContractBilling(ctx, "View");
    if (refused) return refused;
    return paged(
      ctx,
      await service.getContractBillableItems(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get the Time & Materials and Cost Plus contract lines.
 *
 * @remarks
 * Lists the Time & Materials and Cost Plus contract lines, of one project or
 * of the company, with their contract, billing element and funding terms.
 *
 * @mcp read
 */
export const getContractBillingLines = defineServiceFn({
  input: z.object({ projectId: z.string().nullable().optional() }),
  // Approvals and a contracts page, checked in the body.
  permission: "employee",
  async run(ctx, { projectId }) {
    const refused = service.refuseContractBilling(ctx, "View");
    if (refused) return refused;
    return unwrap(
      ctx,
      await service.getContractBillingLines(ctx.asCaller.supabase, {
        companyId: ctx.company.id,
        projectId
      })
    );
  }
});

/**
 * Review contract billable items.
 *
 * @remarks
 * Reviews contract billable items before they are billed: hold them with a
 * reason, release a hold, write them off with a reason, or change one item's
 * unit price (the amount follows; a "No bill rate" hold is released). Billed
 * and Written Off items are refused. Each change reaches the audit log
 * ("Billable Item").
 *
 * @param ids - The billable items to change.
 * @param action - `hold`, `release`, `writeOff` or `price`.
 * @param reason - Required to hold or write off.
 * @param unitPrice - The new unit price (`price`, one item only).
 *
 * @mcp
 */
export const updateProjectBillableItems = defineServiceFn({
  input: billableItemActionValidator,
  // Billing review is contract billing: Approvals Edit and a contracts
  // page, checked in the body.
  permission: "employee",
  async run(ctx, input) {
    const refused = service.refuseContractBilling(ctx, "Edit");
    if (refused) return refused;
    return unwrap(
      ctx,
      await service.updateProjectBillableItems(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      })
    );
  }
});

// --- Planning groups ---------------------------------------------------------

/**
 * Get the planning groups.
 *
 * @remarks
 * Lists the planning groups of the company, with their location, the
 * exception project and the count of member projects.
 *
 * @mcp read
 */
export const getPlanningGroups = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Projects.PlanningGroups.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPlanningGroups(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get one planning group by id.
 *
 * @mcp read
 */
export const getPlanningGroup = defineServiceFn({
  input: z.object({ planningGroupId: z.string() }),
  permission: Permissions.Projects.PlanningGroups.View,
  async run(ctx, { planningGroupId }) {
    return unwrap(
      ctx,
      await service.getPlanningGroup(
        ctx.asCaller.supabase,
        planningGroupId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get the active planning groups, for a picker.
 *
 * @remarks
 * Lists the active planning groups of the company: id, name and location.
 *
 * @mcp read
 */
export const getPlanningGroupsList = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Projects.PlanningGroups.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await utils.getPlanningGroupsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get the member projects of a planning group.
 *
 * @remarks
 * Lists the projects that belong to the planning group.
 *
 * @mcp read
 */
export const getPlanningGroupMembers = defineServiceFn({
  input: z.object({ planningGroupId: z.string() }),
  permission: Permissions.Projects.PlanningGroups.View,
  async run(ctx, { planningGroupId }) {
    return unwrap(
      ctx,
      await service.getPlanningGroupMembers(
        ctx.asCaller.supabase,
        planningGroupId,
        ctx.company.id
      )
    );
  }
});

/**
 * Create or update a planning group.
 *
 * @remarks
 * Planning groups are a commercial feature (PLANNING_GROUPS). Creating needs
 * Create on Planning Groups, updating (with `id`) Edit on Planning Groups;
 * an API key needs the same level. Refuses a location of another company and
 * an exception project without project stock.
 *
 * @param id - The group to update. Left out, a new group.
 * @param locationId - The location whose stock the group plans.
 * @param excessRule - Where supply beyond the members' need goes: `Common Stock`, or `Exception Project`.
 * @param exceptionProjectId - The project that takes the excess, for `Exception Project`. It needs project stock.
 * @param priorityRule - Which member is supplied first: `Earliest Need`, or `Project Priority`.
 *
 * @mcp
 */
export const upsertPlanningGroup = defineServiceFn({
  input: z
    .object({
      id: z.string().optional(),
      name: z.string().trim().min(1, { message: "Name is required" }),
      locationId: z.string().min(1, { message: "Location is required" }),
      excessRule: z.enum(planningGroupExcessRules),
      exceptionProjectId: z.string().optional(),
      priorityRule: z.enum(planningGroupPriorityRules),
      active: z.boolean()
    })
    .refine(
      (data) =>
        data.excessRule !== "Exception Project" || !!data.exceptionProjectId,
      {
        message: "Choose the project that takes the excess",
        path: ["exceptionProjectId"]
      }
    ),
  permission: "employee",
  async run(ctx, { id, ...fields }) {
    const lacking = ctx.lacks({
      "projects.planningGroups": id ? "Edit" : "Create"
    });
    if (lacking) return lacking;
    const upserted = await Result.tryPromise({
      try: () =>
        id
          ? eeUpsertPlanningGroup(ctx.asCaller.supabase, {
              ...fields,
              id,
              companyId: ctx.company.id,
              updatedBy: ctx.auditUserId
            })
          : eeUpsertPlanningGroup(ctx.asCaller.supabase, {
              ...fields,
              companyId: ctx.company.id,
              createdBy: ctx.auditUserId
            }),
      catch: (error) => error
    });
    if (upserted.isErr()) {
      if (!(upserted.error instanceof EntitlementError)) throw upserted.error;
      return new EntitlementError({
        message: "Upgrade to use planning groups"
      });
    }
    const result = upserted.value;
    // A refusal of the ee service carries no code: its message is for the person.
    if (result.error && !result.error.code) {
      return new RuleError({ message: result.error.message });
    }
    return unwrap(ctx, result);
  }
});

/**
 * Delete a planning group.
 *
 * @remarks
 * It refuses while a project is a member, or a purchase order line or job is
 * made for the group. Deleting is not plan-gated: a company whose plan lapsed
 * can still clean up.
 *
 * @mcp destructive
 */
export const deletePlanningGroup = defineServiceFn({
  input: z.object({ planningGroupId: z.string() }),
  permission: Permissions.Projects.PlanningGroups.Full,
  async run(ctx, { planningGroupId }) {
    const deleted = await service.deletePlanningGroup(
      ctx.asCaller.supabase,
      planningGroupId,
      ctx.company.id
    );
    if (deleted.error) return unwrap(ctx, deleted);
    return { planningGroupId };
  }
});

// --- Project stock transfers -------------------------------------------------

/**
 * Get the project stock transfers.
 *
 * @remarks
 * Lists the project stock transfers of the company, newest first. With a
 * project, only the transfers from or to it.
 *
 * @mcp read
 */
export const getProjectStockTransfers = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    projectId: z.string().nullable().optional()
  }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getProjectStockTransfers(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a project stock transfer.
 *
 * @remarks
 * Loads one project stock transfer with its owners.
 *
 * @mcp read
 */
export const getProjectStockTransfer = defineServiceFn({
  input: z.object({ projectStockTransferId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, { projectStockTransferId }) {
    return unwrap(
      ctx,
      await service.getProjectStockTransfer(
        ctx.asCaller.supabase,
        ctx.company.id,
        projectStockTransferId
      )
    );
  }
});

/**
 * Get the lines of a project stock transfer.
 *
 * @remarks
 * Lists the lines of a project stock transfer, oldest first.
 *
 * @mcp read
 */
export const getProjectStockTransferLines = defineServiceFn({
  input: z.object({ projectStockTransferId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, { projectStockTransferId }) {
    return unwrap(
      ctx,
      await service.getProjectStockTransferLines(
        ctx.asCaller.supabase,
        ctx.company.id,
        projectStockTransferId
      )
    );
  }
});

/**
 * Create or update a project stock transfer.
 *
 * @remarks
 * Creates a Draft project stock transfer with the next readable id, or
 * updates a Draft one (without `id` it creates). A transfer past Draft is
 * not changed, and its type never changes. A Payback runs from the borrower
 * back to the lender, at the borrow's location: it takes its owners and
 * location from the open borrow it settles, on create and on update. Common
 * stock is the owner `common`.
 *
 * @mcp
 */
export const upsertProjectStockTransfer = defineServiceFn({
  input: projectStockTransferValidator,
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    if (!input.id) {
      const { type, reason, settlesBorrowId } = input;
      let fromProjectId = toStockOwner(input.fromProjectId);
      let toProjectId = toStockOwner(input.toProjectId);
      let locationId = input.locationId ?? "";

      // The header names both owners (the owner CHECK needs one).
      if (type === "Payback") {
        const borrow = await client
          .from("projectBorrow")
          .select("borrowerProjectId, lenderProjectId, locationId, status")
          .eq("id", settlesBorrowId!)
          .eq("companyId", companyId)
          .single();
        if (borrow.error || borrow.data.status !== "Open") {
          return new ValidationError({
            message: "Select an open borrow to pay back",
            cause: borrow.error
          });
        }
        fromProjectId = borrow.data.borrowerProjectId;
        toProjectId = borrow.data.lenderProjectId;
        locationId = borrow.data.locationId;
      }

      return unwrap(
        ctx,
        await service.upsertProjectStockTransfer(client, {
          type,
          fromProjectId,
          toProjectId,
          locationId,
          reason,
          paybackDueDate:
            type === "Borrow" ? (input.paybackDueDate ?? null) : null,
          settlesBorrowId:
            type === "Payback" ? (settlesBorrowId ?? null) : null,
          companyId,
          createdBy: ctx.auditUserId
        })
      );
    }

    const current = await service.getProjectStockTransfer(
      client,
      companyId,
      input.id
    );
    if (current.error) {
      return new NotFoundError({
        message: "Failed to load the transfer",
        cause: current.error
      });
    }

    // A Payback keeps the owners and location of its borrow.
    const isPayback = current.data.type === "Payback";
    return unwrap(
      ctx,
      await service.upsertProjectStockTransfer(client, {
        id: input.id,
        companyId,
        updatedBy: ctx.auditUserId,
        fromProjectId: isPayback
          ? current.data.fromProjectId
          : toStockOwner(input.fromProjectId),
        toProjectId: isPayback
          ? current.data.toProjectId
          : toStockOwner(input.toProjectId),
        locationId: isPayback
          ? current.data.locationId
          : (input.locationId ?? current.data.locationId),
        reason: input.reason,
        paybackDueDate:
          current.data.type === "Borrow"
            ? (input.paybackDueDate ?? null)
            : null,
        settlesBorrowId: current.data.settlesBorrowId
      })
    );
  }
});

/**
 * Add or change a line of a Draft project stock transfer.
 *
 * @remarks
 * Without `id` the line is added. A transfer past Draft is refused.
 *
 * @mcp
 */
export const upsertProjectStockTransferLine = defineServiceFn({
  input: projectStockTransferLineValidator.extend({
    projectStockTransferId: z.string()
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertProjectStockTransferLine(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      })
    );
  }
});

/**
 * Remove a line from a Draft project stock transfer.
 *
 * @remarks
 * A transfer past Draft is refused.
 *
 * @mcp destructive
 */
export const deleteProjectStockTransferLine = defineServiceFn({
  input: z.object({ id: z.string(), projectStockTransferId: z.string() }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, { id, projectStockTransferId }) {
    const deleted = await service.deleteProjectStockTransferLine(
      ctx.asCaller.supabase,
      { id, projectStockTransferId, companyId: ctx.company.id }
    );
    if (deleted.error) return unwrap(ctx, deleted);
    return { id };
  }
});

/**
 * Post an Approved project stock transfer.
 *
 * @remarks
 * Stock moves between stock stripes at the same bin, at cost. A Transfer or
 * a Borrow moves the from-owner's cost layers to the to-owner (a Borrow
 * opens a project borrow); a Payback returns the borrowed cost to the lender
 * and books the borrower's Payback Variance. Government-furnished stock never
 * leaves for common stock or for a project of another customer.
 */
export const postProjectStockTransfer = defineServiceFn({
  input: service.postProjectStockTransferInput,
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, input) {
    return run(ctx, "post-project-stock-transfer", () =>
      service.postProjectStockTransfer(ctx, input)
    );
  }
});

/**
 * Approve, post or cancel a project stock transfer.
 *
 * @remarks
 * `approve` approves a Draft transfer: it refuses a transfer without lines,
 * and moves the government-furnished refusal of posting up to approval.
 * `post` posts an Approved transfer (see `postProjectStockTransfer`).
 * `cancel` cancels a Draft or Approved one.
 *
 * @param id - The project stock transfer.
 * @param action - `approve`, `post` or `cancel`.
 *
 * @mcp
 */
export const updateProjectStockTransferStatus = defineServiceFn({
  input: z.object({
    id: z.string(),
    action: z.enum(projectStockTransferActions)
  }),
  permission: Permissions.Projects.Projects.Edit,
  async run(ctx, { id, action }) {
    if (action === "post") {
      return run(ctx, "post-project-stock-transfer", () =>
        service.postProjectStockTransfer(ctx, { projectStockTransferId: id })
      );
    }
    return unwrap(
      ctx,
      await service.updateProjectStockTransferStatus(ctx.asCaller.supabase, {
        id,
        action,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      })
    );
  }
});

/**
 * Get the project borrows.
 *
 * @remarks
 * Lists the borrows of the company, oldest due first. With a project, the
 * borrows it owes or lent; with statuses, only those.
 *
 * @param locationId - Only the borrows at this location.
 * @param dueBefore - Only the borrows due before this date (`YYYY-MM-DD`):
 * the overdue ones, when it is today.
 *
 * @mcp read
 */
export const getProjectBorrows = defineServiceFn({
  input: z.object({
    projectId: z.string().nullable().optional(),
    status: z.array(z.enum(projectBorrowStatuses)).nullable().optional(),
    locationId: z.string().nullable().optional(),
    dueBefore: z.string().nullable().optional()
  }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProjectBorrows(
        ctx.asCaller.supabase,
        ctx.company.id,
        input
      )
    );
  }
});

/**
 * Get a project's own stock.
 *
 * @remarks
 * On-hand per item, location, storage unit and lot, from the project's stripe
 * of the item ledger. Rows that net to zero drop out.
 *
 * @mcp read
 */
export const getProjectStockOnHand = defineServiceFn({
  input: z.object({ projectId: z.string() }),
  permission: Permissions.Projects.Projects.View,
  async run(ctx, { projectId }) {
    return service.getProjectStockOnHand(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      projectId
    });
  }
});

// --- Indirect rates (Government Contracting, @carbon/ee) ---------------------

/**
 * Create or update an indirect pool.
 *
 * @remarks
 * Government Contracting is a commercial feature: without it the call is
 * refused. Creating needs Create on Indirect Pools, updating (with `id`)
 * Edit on Indirect Pools; an API key needs the same level. A duplicate name
 * or sequence is refused with the field's message.
 *
 * @returns `id`, the pool.
 *
 * @param id - The pool to update. Left out, a new pool.
 * @param sequence - The pool's place in the rate cascade, 1 first. Unique in the company.
 * @param appliedAccountId - The account applied burden credits, when burden is posted as applied burden.
 * @param appliesToProjects - Whether the pool's rate burdens project cost. A Service Center pool cannot.
 * @param offsetAbsorbedOverhead - Overhead pools only: subtract the overhead projects already absorbed from their burden.
 *
 * @mcp
 */
export const upsertIndirectPool = defineServiceFn({
  input: z
    .object({
      id: z.string().optional(),
      name: z.string().min(1, { message: "Name is required" }),
      poolType: z.enum(indirectPoolTypes),
      sequence: z
        .number()
        .int({ message: "Sequence must be a whole number" })
        .min(1, { message: "Sequence must be 1 or more" }),
      baseType: z.enum(indirectBaseTypes),
      appliedAccountId: z.string().optional(),
      appliesToProjects: z.boolean(),
      offsetAbsorbedOverhead: z.boolean(),
      active: z.boolean()
    })
    .refine(
      (data) => !data.offsetAbsorbedOverhead || data.poolType === "Overhead",
      {
        message: "Only an Overhead pool can offset absorbed overhead",
        path: ["offsetAbsorbedOverhead"]
      }
    )
    .refine(
      (data) => data.poolType !== "Service Center" || !data.appliesToProjects,
      {
        message: "A Service Center pool cannot apply to projects",
        path: ["appliesToProjects"]
      }
    ),
  permission: "employee",
  async run(ctx, input) {
    const lacking = ctx.lacks({
      "accounting.indirectPools": input.id ? "Edit" : "Create"
    });
    if (lacking) return lacking;
    const upserted = await Result.tryPromise({
      try: () =>
        eeUpsertIndirectPool(ctx.asCaller.supabase, {
          ...input,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (upserted.isErr()) {
      if (!(upserted.error instanceof EntitlementError)) throw upserted.error;
      return new EntitlementError({
        message: "Upgrade to use indirect rates"
      });
    }
    const result = upserted.value;
    if (result.error) {
      const fieldErrors = indirectRatesFieldErrors(result.error);
      if (fieldErrors) {
        return new ConflictError({
          message: Object.values(fieldErrors)[0]!,
          cause: result.error
        });
      }
    }
    return unwrap(ctx, result);
  }
});

/**
 * List the indirect pools.
 *
 * @remarks
 * Every pool of the company, active or not, in sequence order: the pool's
 * type, base type, applied account and whether it burdens projects.
 *
 * @mcp read
 */
export const getIndirectPools = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Accounting.IndirectPools.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await eeGetIndirectPools(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get an indirect pool with its accounts.
 *
 * @remarks
 * Each account is a Cost or Base account of the pool, with its number, name
 * and any dimension that narrows it.
 *
 * @param id - The indirect pool. See projects_getIndirectPools.
 *
 * @mcp read
 */
export const getIndirectPool = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: Permissions.Accounting.IndirectPools.View,
  async run(ctx, { id }) {
    return unwrap(
      ctx,
      await eeGetIndirectPool(ctx.asCaller.supabase, id, ctx.company.id)
    );
  }
});

/**
 * List the indirect rates of a fiscal year.
 *
 * @remarks
 * One row per pool, period and rate type (Provisional, Target, Final, and
 * Actual from the rate runs). A rate is a fraction: 0.3 is 30 %.
 *
 * @param fiscalYear - The fiscal year, for example 2026.
 *
 * @mcp read
 */
export const getIndirectRates = defineServiceFn({
  input: z.object({ fiscalYear: z.number().int() }),
  permission: Permissions.Accounting.IndirectRates.View,
  async run(ctx, { fiscalYear }) {
    return unwrap(
      ctx,
      await eeGetIndirectRates(ctx.asCaller.supabase, {
        companyId: ctx.company.id,
        fiscalYear
      })
    );
  }
});

/**
 * List the indirect rate runs.
 *
 * @remarks
 * Each period run and year-end true-up, newest first, with the start date
 * of the period it posted into.
 *
 * @mcp read
 */
export const getIndirectRateRuns = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Accounting.IndirectRates.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await eeGetIndirectRateRuns(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Delete an indirect pool.
 *
 * @remarks
 * A pool with rates or burden is refused: deactivate it instead.
 *
 * @param id - The indirect pool. See projects_getIndirectPools.
 *
 * @mcp destructive
 */
export const deleteIndirectPool = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Accounting.IndirectPools.Full,
  async run(ctx, { id }) {
    // A delete that matches no row would answer success.
    const refused = await refuseUnlessOwned(ctx, "indirectPool", { id });
    if (refused) return refused;
    const removed = await Result.tryPromise({
      try: () =>
        eeDeleteIndirectPool(ctx.asCaller.supabase, {
          id,
          companyId: ctx.company.id
        }),
      catch: (error) => error
    });
    if (removed.isErr()) {
      if (!(removed.error instanceof EntitlementError)) throw removed.error;
      return new EntitlementError({
        message: "Upgrade to use indirect rates"
      });
    }
    const deleted = removed.value;
    if (deleted.error) {
      // A refusal of the ee service carries no code: its message is for the person.
      if (!("code" in deleted.error) || !deleted.error.code) {
        return new RuleError({ message: deleted.error.message });
      }
      return unwrap(ctx, deleted);
    }
    return { id };
  }
});

/**
 * Add an account to an indirect pool, as a Cost or Base account.
 *
 * @remarks
 * A project account cannot be a Base account; one account and dimension
 * cell is a Cost account of at most one pool.
 *
 * @param id - The pool account to change. Leave it out to add one. See projects_getIndirectPool.
 * @param indirectPoolId - The indirect pool. See projects_getIndirectPools.
 * @param accountId - The account.
 * @param dimensionId - A dimension that narrows the account. Send it with dimensionValueId, or neither.
 * @param dimensionValueId - The dimension's value. Send it with dimensionId, or neither.
 * @param role - Cost (the pool's cost) or Base (what the pool's rate applies to).
 *
 * @mcp
 */
export const upsertIndirectPoolAccount = defineServiceFn({
  input: indirectPoolAccountValidator,
  permission: Permissions.Accounting.IndirectPools.Edit,
  async run(ctx, input) {
    const upserted = await Result.tryPromise({
      try: () =>
        eeUpsertIndirectPoolAccount(ctx.asCaller.supabase, {
          ...input,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (upserted.isErr()) {
      if (!(upserted.error instanceof EntitlementError)) throw upserted.error;
      return new EntitlementError({
        message: "Upgrade to use indirect rates"
      });
    }
    const result = upserted.value;
    if (result.error) {
      const fieldErrors = indirectRatesFieldErrors(result.error);
      if (fieldErrors) {
        return new ConflictError({
          message: Object.values(fieldErrors)[0]!,
          cause: result.error
        });
      }
      // A refusal of the ee service carries no code: its message is for the person.
      if (!("code" in result.error) || !result.error.code) {
        return new RuleError({ message: result.error.message });
      }
    }
    return unwrap(ctx, result);
  }
});

/**
 * Remove an account from an indirect pool.
 *
 * @param id - The pool account. See projects_getIndirectPool.
 *
 * @mcp destructive
 */
export const deleteIndirectPoolAccount = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Accounting.IndirectPools.Edit,
  async run(ctx, { id }) {
    // A delete that matches no row would answer success.
    const refused = await refuseUnlessOwned(ctx, "indirectPoolAccount", { id });
    if (refused) return refused;
    const removed = await Result.tryPromise({
      try: () =>
        eeDeleteIndirectPoolAccount(ctx.asCaller.supabase, {
          id,
          companyId: ctx.company.id
        }),
      catch: (error) => error
    });
    if (removed.isErr()) {
      if (!(removed.error instanceof EntitlementError)) throw removed.error;
      return new EntitlementError({
        message: "Upgrade to use indirect rates"
      });
    }
    const deleted = removed.value;
    if (deleted.error) return unwrap(ctx, deleted);
    return { id };
  }
});

/**
 * Set an indirect rate of a pool, from a period of a fiscal year onward.
 *
 * @remarks
 * Actual rates come from the rate run: enter a Provisional, Target or Final
 * rate. Writes the rate for each period from `fromPeriod` to 12.
 *
 * @returns The ids of the rate rows written.
 *
 * @param indirectPoolId - The indirect pool. See projects_getIndirectPools.
 * @param fiscalYear - The fiscal year, for example 2026.
 * @param fromPeriod - The first period of the year it applies to, 1 to 12.
 * @param rateType - Provisional, Target or Final.
 * @param rate - A fraction: 0.3 is 30 %.
 *
 * @mcp
 */
export const setIndirectRate = defineServiceFn({
  input: indirectRateEntryValidator,
  permission: Permissions.Accounting.IndirectRates.Edit,
  async run(ctx, input) {
    const rated = await Result.tryPromise({
      try: () =>
        eeSetIndirectRate(ctx.asCaller.supabase, {
          ...input,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (rated.isErr()) {
      if (!(rated.error instanceof EntitlementError)) throw rated.error;
      return new EntitlementError({
        message: "Upgrade to use indirect rates"
      });
    }
    const result = rated.value;
    // A refusal of the ee service carries no code: its message is for the person.
    if (result.error && (!("code" in result.error) || !result.error.code)) {
      return new RuleError({ message: result.error.message });
    }
    const rates = unwrap(ctx, result);
    if (isServiceError(rates)) return rates;
    if (!rates) {
      return new InternalError({
        message: "Failed to save the indirect rates"
      });
    }
    // One row per period from `fromPeriod` on; an object, so the tool does
    // not read as a paged list.
    return { ids: rates.map((rate) => rate.id) };
  }
});

/**
 * Run the indirect rates of a locked period.
 *
 * @remarks
 * Computes the period's indirect rates, the project burden and its billing.
 *
 * @param accountingPeriodId - A Locked accounting period. See accounting_getAccountingPeriods.
 *
 * @mcp
 */
export const runIndirectRatePeriod = defineServiceFn({
  input: z.object({
    accountingPeriodId: z.string().min(1, { message: "Choose a locked period" })
  }),
  permission: Permissions.Accounting.IndirectRates.Edit,
  async run(ctx, { accountingPeriodId }) {
    const computed = await Result.tryPromise({
      try: () =>
        eeRunIndirectRatePeriod(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          accountingPeriodId
        }),
      catch: (error) => error
    });
    if (computed.isErr()) {
      if (!(computed.error instanceof EntitlementError)) throw computed.error;
      return new EntitlementError({
        message: "Upgrade to use indirect rates"
      });
    }
    const result = computed.value;
    if (result.error) return new RuleError({ message: result.error.message });
    return { accountingPeriodId, completed: true as const };
  }
});

/**
 * Run the year-end true-up at Final rates.
 *
 * @remarks
 * The burden catch-up of `fiscalYear` at the Final rate of period 12, posted
 * into the given Locked period, then the burden billing.
 *
 * @param fiscalYear - The fiscal year to true up, for example 2026.
 * @param accountingPeriodId - A Locked accounting period the catch-up posts into. See accounting_getAccountingPeriods.
 *
 * @mcp
 */
export const runFinalTrueUp = defineServiceFn({
  input: z.object({
    fiscalYear: z.number().int({ message: "Choose a fiscal year" }),
    accountingPeriodId: z.string().min(1, { message: "Choose a locked period" })
  }),
  permission: Permissions.Accounting.IndirectRates.Edit,
  async run(ctx, { fiscalYear, accountingPeriodId }) {
    const trueUp = await Result.tryPromise({
      try: () =>
        eeRunFinalTrueUp(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          fiscalYear,
          accountingPeriodId
        }),
      catch: (error) => error
    });
    if (trueUp.isErr()) {
      if (!(trueUp.error instanceof EntitlementError)) throw trueUp.error;
      return new EntitlementError({
        message: "Upgrade to use indirect rates"
      });
    }
    const result = trueUp.value;
    if (result.error) return new RuleError({ message: result.error.message });
    return { accountingPeriodId, fiscalYear, completed: true as const };
  }
});
