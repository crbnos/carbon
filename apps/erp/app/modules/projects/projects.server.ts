// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  postTimesheetInput,
  saveTimesheetEntryInput
} from "@carbon/api/postings";
import { CarbonError, defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, run, unwrap } from "@carbon/api/service-tools.server";
import { Constants, getCompanyTimeZone } from "@carbon/database";
import { applyRate } from "@carbon/database/precision";
import { rows } from "@carbon/database/row-schemas";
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
import { EntitlementError } from "@carbon/ee/entitlements.server";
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

export const getProject = defineServiceFn({
  publish: "read",
  title: "Get a project",
  description: "Gets one project of the company, with every column.",
  output: rows.project
    .pick({
      active: true,
      budgetControl: true,
      budgetTolerancePercent: true,
      chargeAtReceipt: true,
      companyId: true,
      costAccountId: true,
      costObjective: true,
      costTreatment: true,
      createdAt: true,
      createdBy: true,
      customerId: true,
      description: true,
      endDate: true,
      fixedAssetClassId: true,
      fixedAssetId: true,
      governmentFurnished: true,
      id: true,
      identifier: true,
      isTemplate: true,
      locationId: true,
      lockPlanAfterMilestoneId: true,
      materialMeasurementPoint: true,
      name: true,
      nextBaselineSequence: true,
      nextChangeRequestSequence: true,
      nextElementSequence: true,
      ownerId: true,
      planningGroupId: true,
      planningPriority: true,
      priority: true,
      projectStock: true,
      restrictCharging: true,
      startDate: true,
      status: true,
      stopWorkDate: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "project" }),
  input: z.object({ projectId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const getProjectSwitcherOptions = defineServiceFn({
  publish: "read",
  title: "Get the projects the project switcher lists",
  description: `The projects the project workspace's switcher lists: id, identifier and
name of the active Standard projects that are not templates, by
identifier, at most 200.`,
  output: z.array(
    rows.project
      .pick({ id: true, identifier: true, name: true })
      .meta({ table: "project" })
  ),
  input: z.object({}),
  permission: { "projects.projects": "View" },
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

export const getProjects = defineServiceFn({
  publish: "read",
  title: "Get the company's projects",
  description: "Lists the active projects of the company.",
  output: z
    .array(
      rows.project
        .pick({
          id: true,
          name: true,
          identifier: true,
          description: true,
          status: true,
          costTreatment: true,
          costAccountId: true,
          customerId: true,
          ownerId: true,
          locationId: true,
          startDate: true,
          endDate: true,
          priority: true,
          isTemplate: true,
          active: true,
          createdAt: true,
          createdBy: true,
          updatedAt: true,
          updatedBy: true
        })
        .meta({ table: "project" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z
      .string()
      .nullable()
      .default(null)
      .describe("Matches the name, identifier or description."),
    status: z
      .array(z.enum(Constants.public.Enums.projectStatus))
      .nullable()
      .optional()
      .describe("Only projects in these statuses."),
    costTreatment: z
      .array(z.enum(Constants.public.Enums.projectCostTreatment))
      .nullable()
      .optional()
      .describe("Only projects with these cost treatments."),
    ownerId: z
      .string()
      .nullable()
      .optional()
      .describe("Only projects this user owns.")
  }),
  permission: { "projects.projects": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getProjects(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const createProject = defineServiceFn({
  publish: true,
  title: "Create a project",
  description: `Creates a Draft project in one transaction: from scratch, as a copy of
\`sourceProjectId\` (its milestones, elements, labels, links and plan lines),
or with the elements of the MIL-STD-881F template \`wbsTemplateKey\`. Under
DCAA timekeeping every project needs a cost objective.`,
  output: z.object({
    projectId: z.string()
  }),
  input: projectValidator.safeExtend({
    sourceProjectId: z.string().optional().describe("The project to copy."),
    wbsTemplateKey: z
      .string()
      .optional()
      .describe("The WBS template to start from.")
  }),
  permission: { "projects.projects": "Create" },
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
        return ctx.error("validation", COST_OBJECTIVE_REQUIRED);
      }
    }

    try {
      const projectId = sourceProjectId
        ? await service.copyProject(ctx.asSystem.pg, {
            ...project,
            companyId,
            userId: ctx.auditUserId,
            sourceProjectId
          })
        : await service.createProject(ctx.asSystem.pg, {
            ...project,
            companyId,
            userId: ctx.auditUserId,
            wbsTemplateKey
          });
      return { projectId };
    } catch (err) {
      return ctx.error(
        "internal",
        "Failed to create the project. Check that its identifier is not in use.",
        err
      );
    }
  }
});

export const updateProject = defineServiceFn({
  publish: true,
  title: "Update the details of a project",
  description: `Saves the project's fields; the identifier is fixed once the project
exists. Under DCAA timekeeping every project needs a cost objective. The
lock milestone must be one of the project's milestones. Project stock is
chosen while Draft only. Only a project with project stock may join a
planning group, and only a group at the project's location. A released
project that becomes Capitalize gets its assets under construction; when
that fails the project is saved and \`warning\` says so.`,
  output: z.union([
    z.object({
      id: z.string(),
      warning: z.string()
    }),
    z.object({
      id: z.string(),
      warning: z.null()
    }),
    z.null()
  ]),
  input: projectValidator.safeExtend({ id: z.string() }),
  permission: { "projects.projects": "Edit" },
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
        return ctx.error("validation", COST_OBJECTIVE_REQUIRED);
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
        return ctx.error("validation", "Choose a milestone of this project");
      }
    }

    // Project stock is chosen while Draft only: after that the switch is
    // disabled, so its absent value never turns it off.
    const current = await service.getProject(client, companyId, projectId);
    if (current.error) {
      return ctx.error("internal", "Failed to load the project", current.error);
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
        return ctx.error(
          "validation",
          "Only a project with project stock can join a group"
        );
      }
      const group = await client
        .from("planningGroup")
        .select("id, locationId")
        .eq("id", planningGroupId)
        .eq("companyId", companyId)
        .maybeSingle();
      if (group.error || !group.data) {
        return ctx.error("validation", "Choose a planning group");
      }
      if (group.data.locationId !== fields.locationId) {
        return ctx.error(
          "validation",
          "The group must be at the project's location"
        );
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
      return ctx.error(
        "internal",
        "Failed to update the project",
        update.error
      );
    }

    // A released project that becomes Capitalize needs its assets under
    // construction before it takes charges.
    if (
      fields.costTreatment === "Capitalize" &&
      current.data.status !== "Draft"
    ) {
      try {
        await service.ensureCapitalAssets(ctx.asSystem.pg, {
          companyId,
          userId: ctx.auditUserId,
          projectId
        });
      } catch (err) {
        logger.error("Failed to create the capital assets", {
          companyId,
          projectId,
          error: err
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
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const result = await service.updateProjectTemplate(ctx.asCaller.supabase, {
      id: input.projectId,
      companyId: ctx.company.id,
      isTemplate: input.isTemplate,
      updatedBy: ctx.auditUserId
    });
    if (result.error) {
      return ctx.error(
        "internal",
        "Failed to change the template flag",
        result.error
      );
    }
    return { id: input.projectId };
  }
});

export const updateProjectStatus = defineServiceFn({
  publish: true,
  title: "Change the status of a project",
  description: `Refuses any status but On Hold while the project has a stop-work order
(use Resume), and a change the project's current status does not allow.
Releasing a capital project first creates its assets under construction.
Closing refuses while the project has an open purchase order line, an
open job, a borrow not paid back, project stock, or (Capitalize) an asset
still under construction. Closing a Contract project moves its Project WIP
that no progress contract line owns to cost of goods sold.`,
  output: z.object({
    projectId: z.string(),
    status: z.enum([
      "Closed",
      "Draft",
      "On Hold",
      "Released",
      "Technically Complete"
    ])
  }),
  input: z.object({
    projectId: z.string(),
    status: z.enum(projectStatuses)
  }),
  permission: { "projects.projects": "Edit" },
  async run(ctx, { projectId, status }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const project = await service.getProject(client, companyId, projectId);
    if (project.error || !project.data) {
      return ctx.error("internal", "Failed to load project", project.error);
    }

    // C16: the building block refuses this too. Asking first means a stopped
    // project creates no capital assets below.
    const stopped = stopWorkStatusRefusal(project.data.stopWorkDate, status);
    if (stopped) return ctx.error("rule", stopped);

    if (!canChangeProjectStatus(project.data.status, status)) {
      return ctx.error(
        "rule",
        `A ${project.data.status} project cannot change to ${status}`
      );
    }

    // A capital project needs its assets under construction before it takes
    // charges. Create them before the status changes: the call is safe to
    // repeat, so a failed status change leaves nothing wrong behind.
    if (status === "Released") {
      try {
        await service.ensureCapitalAssets(ctx.asSystem.pg, {
          companyId,
          userId: ctx.auditUserId,
          projectId
        });
      } catch (err) {
        return ctx.error(
          "internal",
          "Failed to create the assets under construction",
          err
        );
      }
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
    if (updated instanceof CarbonError) return updated;
    return { projectId, status };
  }
});

export const deleteProject = defineServiceFn({
  publish: "destructive",
  title: "Deactivate a project",
  description:
    "Deactivates a project. The row stays so its history still resolves.",
  output: rows.project.pick({ id: true }).meta({ table: "project" }),
  input: z.object({ projectId: z.string() }),
  permission: { "projects.projects": "Full" },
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
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    try {
      const result = await stopWork(ctx.asCaller.supabase, {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        projectId: input.projectId,
        orderDate: input.orderDate
      });
      if (result.error) {
        return "code" in result.error && result.error.code
          ? ctx.error(
              "internal",
              result.error.message ?? "Failed to stop work",
              result.error
            )
          : ctx.error("rule", result.error.message ?? "Failed to stop work");
      }
      return { projectId: input.projectId };
    } catch (err) {
      if (err instanceof EntitlementError) {
        return ctx.error("entitlement", err.message);
      }
      throw err;
    }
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
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const result = await resumeWork(ctx.asCaller.supabase, {
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      projectId: input.projectId
    });
    if (result.error) {
      return "code" in result.error && result.error.code
        ? ctx.error(
            "internal",
            result.error.message ?? "Failed to resume work",
            result.error
          )
        : ctx.error("rule", result.error.message ?? "Failed to resume work");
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
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    try {
      const result = await updateControlSettings(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      });
      if (result.error) {
        return ctx.error(
          "internal",
          "Failed to save the control settings",
          result.error
        );
      }
      return { projectId: input.projectId };
    } catch (err) {
      if (err instanceof EntitlementError) {
        return ctx.error("entitlement", err.message);
      }
      throw err;
    }
  }
});

export const getProjectMembers = defineServiceFn({
  publish: "read",
  title: "Get a project's members",
  description: `Lists the members of a project: the employees who may charge time to it
when it restricts charging.`,
  output: z.array(
    rows.projectMember
      .pick({ projectId: true, userId: true, createdAt: true })
      .extend({
        user: z.object({
          id: z.string(),
          fullName: z.string().nullable(),
          avatarUrl: z.string().nullable()
        })
      })
      .meta({ table: "projectMember" })
  ),
  input: z.object({ projectId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const addProjectMember = defineServiceFn({
  publish: true,
  title: "Add an employee to a project's members",
  description: `The member must be an employee of the company. Adding a member twice
changes nothing.`,
  output: rows.projectMember
    .pick({ projectId: true, userId: true })
    .meta({ table: "projectMember" }),
  input: projectMemberValidator,
  permission: { "projects.projects": "Edit" },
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
      return ctx.error("validation", "Choose an employee of this company");
    }

    const result = await service.addProjectMember(client, {
      projectId: input.projectId,
      userId: input.userId,
      companyId,
      createdBy: ctx.auditUserId
    });
    if (result.error) {
      return ctx.error("internal", "Failed to add the member", result.error);
    }
    return { projectId: input.projectId, userId: input.userId };
  }
});

export const removeProjectMember = defineServiceFn({
  publish: "destructive",
  title: "Remove an employee from a project's members",
  output: rows.projectMember
    .pick({ projectId: true, userId: true })
    .meta({ table: "projectMember" }),
  input: projectMemberValidator,
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const result = await service.removeProjectMember(ctx.asCaller.supabase, {
      projectId: input.projectId,
      userId: input.userId,
      companyId: ctx.company.id
    });
    if (result.error) {
      return ctx.error("internal", "Failed to remove the member", result.error);
    }
    return { projectId: input.projectId, userId: input.userId };
  }
});

export const getChargeNumbers = defineServiceFn({
  publish: "read",
  title: "Get the charge numbers a user can charge",
  description: `Lists what a user can charge: each Released project, and each chargeable
element of a Released project whose state is Unstarted or Started. When
the company requires an element, the project-only rows are left out.`,
  output: z.array(
    z.object({
      value: z.string(),
      projectId: z.string(),
      projectElementId: z.string().nullable(),
      readableId: z.string(),
      name: z.string(),
      projectName: z.string(),
      costTreatment: z.enum([
        "Capitalize",
        "Contract",
        "Expense",
        "Statistical"
      ]),
      projectStock: z.boolean(),
      targetFixedAssetId: z.string().nullable(),
      targetFixedAssetLabel: z.string().nullable(),
      isLeave: z.boolean()
    })
  ),
  input: z.object({}),
  permission: { "projects.projects": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getChargeNumbers(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getProjectStates = defineServiceFn({
  publish: "read",
  title: "Get the company's project states",
  description: `Lists the company's project states in board order. States are
company-wide: every project uses them.`,
  output: z.array(rows.projectState),
  input: z.object({}),
  permission: { "projects.projects": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getProjectStates(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const upsertProjectState = defineServiceFn({
  publish: true,
  title: "Create or update a project state",
  description: `Creates or updates a project state of the company. A new state goes after
the last state. With \`id\` it updates that state, else it creates one.`,
  output: rows.projectState.pick({ id: true }).meta({ table: "projectState" }),
  input: projectStateValidator,
  permission: { "settings.projects": "Edit" },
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
      return result.error.code === "23505"
        ? ctx.error("conflict", "A state with this name already exists")
        : ctx.error("internal", "Failed to save the state", result.error);
    }
    return result.data;
  }
});

export const deleteProjectState = defineServiceFn({
  publish: "destructive",
  title: "Delete a project state",
  description: `Deletes a project state of the company. Refuses when an element of any
project uses the state or when it is the last state of its group. When the
state is its group's default, the next state of the group becomes the
default.`,
  output: rows.projectState.pick({ id: true }).meta({ table: "projectState" }),
  input: z.object({ id: z.string() }),
  permission: { "settings.projects": "Edit" },
  async run(ctx, input) {
    const result = await service.deleteProjectState(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      id: input.id
    });
    if (result.error) return ctx.error("rule", result.error.message);
    return result.data;
  }
});

export const setProjectStateDefault = defineServiceFn({
  publish: true,
  title: "Make a project state the default of its group",
  description: `Makes a state the default of its group, in one transaction. The group's
previous default stops being the default. A new element of the group's
kind takes the default state.`,
  output: rows.projectState.pick({ id: true }).meta({ table: "projectState" }),
  input: z.object({ id: z.string() }),
  permission: { "settings.projects": "Edit" },
  async run(ctx, input) {
    const result = await service.setProjectStateDefault(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      id: input.id,
      updatedBy: ctx.auditUserId
    });
    if (result.error) return ctx.error("rule", result.error.message);
    return result.data;
  }
});

export const getProjectLabels = defineServiceFn({
  publish: "read",
  title: "Get the company's project labels",
  description: "Lists the company's project labels. Labels are company-wide.",
  output: z.array(rows.projectLabel),
  input: z.object({}),
  permission: { "projects.projects": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getProjectLabels(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const upsertProjectLabel = defineServiceFn({
  publish: true,
  title: "Create or update a project label",
  description: `Creates or updates a project label of the company. With \`id\` it updates
that label, else it creates one.`,
  output: rows.projectLabel.pick({ id: true }).meta({ table: "projectLabel" }),
  input: projectLabelValidator,
  permission: { "settings.projects": "Edit" },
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
      return result.error.code === "23505"
        ? ctx.error("conflict", "A label with this name already exists")
        : ctx.error("internal", "Failed to save the label", result.error);
    }
    return result.data;
  }
});

export const deleteProjectLabel = defineServiceFn({
  publish: "destructive",
  title: "Delete a project label",
  description:
    "Deletes a project label of the company. Its element links go with it.",
  output: rows.projectLabel.pick({ id: true }).meta({ table: "projectLabel" }),
  input: z.object({ id: z.string() }),
  permission: { "settings.projects": "Edit" },
  async run(ctx, input) {
    const result = await service.deleteProjectLabel(
      ctx.asCaller.supabase,
      input.id,
      ctx.company.id
    );
    if (result.error) {
      return ctx.error("internal", "Failed to delete the label", result.error);
    }
    return { id: input.id };
  }
});

export const getProjectMilestones = defineServiceFn({
  publish: "read",
  title: "Get a project's milestones",
  description: "Lists the milestones of a project by date.",
  output: z.array(
    rows.projectMilestone
      .pick({
        companyId: true,
        completedAt: true,
        createdAt: true,
        createdBy: true,
        endDate: true,
        id: true,
        name: true,
        projectId: true,
        sortOrder: true,
        startDate: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        description: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      })
      .meta({ table: "projectMilestone" })
  ),
  input: z.object({ projectId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const upsertProjectMilestone = defineServiceFn({
  publish: true,
  title: "Create or update a project milestone",
  description: `Creates or updates a milestone of a project. With \`id\` it updates that
milestone, else it creates one on \`projectId\`.`,
  output: rows.projectMilestone
    .pick({ id: true })
    .meta({ table: "projectMilestone" }),
  input: projectMilestoneValidator.safeExtend({ projectId: z.string() }),
  permission: { "projects.projects": "Edit" },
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
      return ctx.error(
        "internal",
        "Failed to save the milestone",
        result.error
      );
    }
    return result.data;
  }
});

export const completeProjectMilestone = defineServiceFn({
  publish: true,
  title: "Complete a project milestone, or reopen it",
  description: `Completes a milestone now, or reopens it when \`completed\` is false. A
completed milestone writes a baseline of the plan layer. The milestone is
already saved then, so a failed baseline only sets \`baselineFailed\`.`,
  output: rows.projectMilestone
    .pick({ id: true, name: true, projectId: true })
    .extend({
      baselineFailed: z.boolean()
    })
    .meta({ table: "projectMilestone" }),
  input: z.object({ id: z.string(), completed: z.boolean() }),
  permission: { "projects.projects": "Edit" },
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
      return ctx.error(
        "internal",
        "Failed to update the milestone",
        result.error
      );
    }
    if (!input.completed) return { ...result.data, baselineFailed: false };

    try {
      await service.createProjectBaseline(ctx.asSystem.pg, {
        companyId,
        userId: ctx.auditUserId,
        projectId: result.data.projectId,
        name: `${result.data.name} (completed)`,
        source: "Milestone",
        milestoneId: result.data.id
      });
    } catch (err) {
      logger.error("Failed to write the milestone baseline", {
        error: err,
        milestoneId: result.data.id
      });
      return { ...result.data, baselineFailed: true };
    }
    return { ...result.data, baselineFailed: false };
  }
});

export const deleteProjectMilestone = defineServiceFn({
  publish: "destructive",
  title: "Delete a project milestone",
  description:
    "Deletes a milestone of a project. Elements on it lose the milestone.",
  output: rows.projectMilestone
    .pick({ id: true })
    .meta({ table: "projectMilestone" }),
  input: z.object({ id: z.string() }),
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const result = await service.deleteProjectMilestone(
      ctx.asCaller.supabase,
      input.id,
      ctx.company.id
    );
    if (result.error) {
      return ctx.error(
        "internal",
        "Failed to delete the milestone",
        result.error
      );
    }
    return { id: input.id };
  }
});

export const getProjectLedger = defineServiceFn({
  publish: "read",
  title: "Get a project's ledger rows",
  description: `Lists project ledger rows, newest posting first. Filters are the project,
element ids and cost type.`,
  output: z.array(rows.projectLedger).nullable(),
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
  permission: { "projects.projects": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getProjectLedger(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getProjectElementCosts = defineServiceFn({
  publish: "read",
  title: "Get the budget and estimate of every element of a project",
  description: `Lists every element of a project with its budget and estimate at
completion, for the Costs tab. Pages through the rows.`,
  output: z.array(
    rows.projectElement
      .pick({
        id: true,
        parentId: true,
        sortOrder: true,
        readableId: true,
        name: true,
        type: true,
        budget: true,
        estimateAtCompletion: true,
        isPreproduction: true,
        isControlAccount: true
      })
      .meta({ table: "projectElement" })
  ),
  input: z.object({ projectId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const getProjectOpenTimesheetEntries = defineServiceFn({
  publish: "read",
  title: "Get a project's timesheet entries that are not posted",
  description: `Lists the timesheet entries of a project that are not Posted yet, newest
first (at most 500).`,
  output: z.array(
    z.object({
      id: z.string(),
      employeeId: z.string(),
      entryDate: z.string(),
      projectId: z.string(),
      projectElementId: z.string().nullable(),
      laborCategoryId: z.string(),
      workLocationId: z.string().nullable(),
      rdActivityRole: z
        .enum([
          "Direct Research",
          "Direct Supervision",
          "Direct Support",
          "Not Qualified"
        ])
        .nullable(),
      workLocation: z
        .object({
          id: z.string(),
          name: z.string()
        })
        .nullable(),
      hours: z.number(),
      note: z.string().nullable(),
      status: z.enum([
        "Approved",
        "Draft",
        "Pending Employee Review",
        "Posted",
        "Rejected",
        "Submitted"
      ]),
      createdAt: z.string(),
      submittedAt: z.string().nullable(),
      approvedAt: z.string().nullable(),
      rejectionNote: z.string().nullable(),
      costRate: z.number().nullable(),
      reversalOfId: z.string().nullable(),
      correctionReason: z.string().nullable(),
      postedAt: z.string().nullable(),
      project: z.object({
        id: z.string(),
        identifier: z.string().nullable(),
        name: z.string()
      }),
      element: z
        .object({
          id: z.string(),
          readableId: z.string(),
          name: z.string(),
          isLeave: z.boolean()
        })
        .nullable(),
      laborCategory: z.object({
        id: z.string(),
        name: z.string()
      }),
      jobId: z.string().nullable(),
      jobOperationId: z.string().nullable(),
      job: z
        .object({
          id: z.string(),
          jobId: z.string()
        })
        .nullable(),
      jobOperation: z
        .object({
          id: z.string(),
          description: z.string().nullable()
        })
        .nullable()
    })
  ),
  input: z.object({ projectId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const getProjectCostSummary = defineServiceFn({
  publish: "read",
  title: "Get a project's cost summary",
  description: `Gets plan, committed, actual and hours per element of a project, plus one
row with no element for charges to the project itself.`,
  output: z.array(
    z.object({
      actual: z.number(),
      actualHours: z.number(),
      actualUnallowable: z.number(),
      committed: z.number(),
      planLabor: z.number(),
      planMaterial: z.number(),
      planOther: z.number(),
      projectElementId: z.string()
    })
  ),
  input: z.object({ projectId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const getProjectBurdenSummary = defineServiceFn({
  publish: "read",
  title: "Get a project's burden summary",
  description: `Gets the burden of a project per element and indirect pool, with its
unallowable part (government contracting Phase 5b). Empty for a project
the burden run never burdened.`,
  output: z.array(
    z.object({
      amount: z.number(),
      indirectPoolId: z.string(),
      poolName: z.string(),
      projectElementId: z.string(),
      unallowableAmount: z.number()
    })
  ),
  input: z.object({ projectId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const getRdComponents = defineServiceFn({
  publish: "read",
  title: "Get the company's business components",
  description: `The business components of the company (R&D tax): id, readable id, name,
component type and software type.`,
  output: z.array(
    z.object({
      id: z.string(),
      readableId: z.string(),
      name: z.string(),
      rdComponentType: z.string().nullable(),
      rdSoftwareType: z.string().nullable()
    })
  ),
  input: z.object({}),
  permission: { "projects.projects": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getRdComponents(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getRdSection174AReport = defineServiceFn({
  publish: "read",
  title: "Get the §174A report of a tax year",
  description: `The research and experimental cost of the tax year per business component,
split by work country, with a last row of totals. The same figures as the
report page.`,
  output: z.object({
    taxYear: z.number(),
    rows: z.array(
      z.object({
        componentId: z.string(),
        readableId: z.string(),
        name: z.string(),
        domestic: z.number(),
        foreign: z.number(),
        unknown: z.number(),
        burden: z.number(),
        funded: z.number(),
        total: z.number(),
        isTotal: z.boolean()
      })
    )
  }),
  input: z.object({
    taxYear: z
      .number()
      .int()
      .optional()
      .describe(
        "The calendar year in which the tax year starts. Left out, the tax year that holds today."
      )
  }),
  permission: { "projects.reports": "View", "accounting.reporting": "View" },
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

export const getRdForm6765GReport = defineServiceFn({
  publish: "read",
  title: "Get the Form 6765 Section G report of a tax year",
  description: `The qualified research expenses per business component, the officer wages
and the employee estimate. The same figures as the report page.`,
  output: z.object({
    taxYear: z.number(),
    ein: z.string().nullable(),
    rows: z.array(z.unknown()),
    officerWages: z.number(),
    estimatedEmployeeCount: z.number(),
    unknownCountryHours: z.number()
  }),
  input: z.object({
    taxYear: z
      .number()
      .int()
      .optional()
      .describe(
        "The calendar year in which the tax year starts. Left out, the tax year that holds today."
      )
  }),
  permission: { "projects.reports": "View", "accounting.reporting": "View" },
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

export const getLaborDistributionPeriods = defineServiceFn({
  publish: "read",
  title: "Get the accounting periods the labor distribution report offers",
  description:
    "Newest first. It needs the report's permissions, not View on an accounting page.",
  output: z.array(
    z.object({
      id: z.string(),
      endDate: z.string(),
      startDate: z.string()
    })
  ),
  input: z.object({}),
  permission: { "projects.reports": "View", "people.employees": "View" },
  async run(ctx) {
    return service.getLaborDistributionPeriods(ctx.asSystem.pg, {
      companyId: ctx.company.id
    });
  }
});

export const getLaborDistribution = defineServiceFn({
  publish: "read",
  title: "Get the labor distribution of an accounting period",
  description: `One row per employee: the lines by charge number with their dollars by cost
objective, and a total that reconciles hours to timecards and dollars to the
imported payroll.`,
  output: z.array(
    z.object({
      employeeId: z.string().nullable(),
      employeeName: z.string().nullable(),
      lines: z.array(z.unknown()),
      total: z.unknown()
    })
  ),
  input: z.object({
    periodId: z.string().describe("An id from `getLaborDistributionPeriods`.")
  }),
  permission: { "projects.reports": "View", "people.employees": "View" },
  async run(ctx, { periodId }) {
    const rows = await service.getLaborDistributionRows(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      periodId
    });
    if (!rows) {
      return ctx.error("notFound", "The accounting period could not be found");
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
  permission: { "projects.reports": "View" },
  async run(ctx, input) {
    if (!isProjectReportKey(input.reportKey)) {
      return ctx.error("notFound", "The report could not be found");
    }
    const result = await upsertReportPin(ctx.asCaller.supabase, {
      reportKey: `projects:${input.reportKey}`,
      pinned: input.pinned,
      userId: ctx.auditUserId,
      companyId: ctx.company.id
    });
    if (result.error) {
      return ctx.error("internal", "Failed to update pin", result.error);
    }
    return { reportKey: input.reportKey, pinned: input.pinned };
  }
});

export const getProjectBaselines = defineServiceFn({
  publish: "read",
  title: "Get a project's baselines",
  description:
    "Lists the baselines of a project, newest first, without their snapshots.",
  output: z.array(
    rows.projectBaseline
      .pick({
        id: true,
        projectId: true,
        sequence: true,
        name: true,
        source: true,
        milestoneId: true,
        changeRequestId: true,
        formatVersion: true,
        elementCount: true,
        linkCount: true,
        createdBy: true,
        createdAt: true
      })
      .meta({ table: "projectBaseline" })
  ),
  input: z.object({ projectId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const getProjectBaseline = defineServiceFn({
  publish: "read",
  title: "Get a project baseline",
  description: "Loads one baseline with its plan snapshot.",
  output: rows.projectBaseline,
  input: z.object({ id: z.string() }),
  permission: { "projects.projects": "View" },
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
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    try {
      return await service.createProjectBaseline(ctx.asSystem.pg, {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        projectId: input.projectId,
        name: input.name,
        source: "Manual"
      });
    } catch (err) {
      return ctx.error("internal", "Failed to take the baseline", err);
    }
  }
});

export const getProjectChangeRequests = defineServiceFn({
  publish: "read",
  title: "Get a project's change requests",
  description: `Lists the change requests of a project, newest first, with their item
counts.`,
  output: z.array(
    rows.projectChangeRequest
      .pick({
        id: true,
        projectId: true,
        readableId: true,
        title: true,
        status: true,
        submittedAt: true,
        decidedBy: true,
        decidedAt: true,
        appliedAt: true,
        baseBaselineId: true,
        appliedBaselineId: true,
        createdBy: true,
        createdAt: true,
        updatedAt: true
      })
      .extend({
        items: z.array(
          z.object({
            count: z.number()
          })
        )
      })
      .meta({ table: "projectChangeRequest" })
  ),
  input: z.object({ projectId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const getProjectChangeRequest = defineServiceFn({
  publish: "read",
  title: "Get a project change request",
  description:
    "Loads one change request with its title, reason, status and decision.",
  output: rows.projectChangeRequest
    .pick({
      appliedAt: true,
      appliedBaselineId: true,
      baseBaselineId: true,
      companyId: true,
      createdAt: true,
      createdBy: true,
      decidedAt: true,
      decidedBy: true,
      decisionNotes: true,
      id: true,
      projectId: true,
      readableId: true,
      status: true,
      submittedAt: true,
      title: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      reason: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "projectChangeRequest" }),
  input: z.object({ id: z.string() }),
  permission: { "projects.projects": "View" },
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
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const project = await service.getProject(
      ctx.asCaller.supabase,
      companyId,
      input.projectId
    );
    if (project.error || !project.data) {
      return ctx.error("notFound", "Failed to load the project", project.error);
    }
    if (project.data.status === "Closed") {
      return ctx.error("rule", "A Closed project cannot change");
    }

    try {
      return await service.createChangeRequest(ctx.asSystem.pg, {
        companyId,
        userId: ctx.auditUserId,
        projectId: input.projectId,
        title: input.title,
        reason: input.reason
      });
    } catch (err) {
      return ctx.error("internal", "Failed to open the change request", err);
    }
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
  permission: { "projects.projects": "Edit" },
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
      return ctx.error(
        "notFound",
        "The change request does not exist",
        changeRequest.error
      );
    }
    const { status, readableId } = changeRequest.data;
    if (!projectChangeRequestIntentFrom[intent].includes(status)) {
      return ctx.error(
        "conflict",
        `A ${status} change request cannot ${intent}`
      );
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
          return ctx.error("internal", "Failed to submit", items.error);
        }
        if ((items.count ?? 0) === 0) {
          return ctx.error("rule", "Change the plan before you submit");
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
            return ctx.error(
              "internal",
              "Failed to request approval",
              created.error
            );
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
            try {
              await trigger("notify", {
                event: NotificationEvent.ApprovalRequested,
                companyId,
                documentId: notificationDocumentId,
                documentType: "projectChangeRequest",
                recipient: { type: "users", userIds: approverIds },
                from: userId
              });
            } catch (e) {
              logger.error("Failed to trigger approval notification", {
                error: e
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
        if (!moved) return ctx.error("conflict", "Failed to submit");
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
            return ctx.error(
              "forbidden",
              "You do not have permission to approve this request"
            );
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
            return ctx.error(
              "rule",
              result.error.message ?? "Failed to record the decision",
              result.error
            );
          }
          if (
            pendingApproval.requestedBy &&
            pendingApproval.requestedBy !== userId
          ) {
            try {
              await trigger("notify", {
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
              });
            } catch (e) {
              logger.error("Failed to trigger approval decision notification", {
                error: e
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
            return ctx.error("conflict", "Failed to record the decision");
          }
        }
        if (!approved) return { message: `${readableId} rejected` };

        // Applies the Approved change request. A conflict keeps it Approved
        // and lists the rows the live plan changed; the author reopens it.
        try {
          const { applied } = await service.applyChangeRequest(db, {
            companyId,
            userId,
            changeRequestId
          });
          return {
            message: applied
              ? `${readableId} applied`
              : `${readableId} approved`
          };
        } catch (err) {
          if (err instanceof service.ProjectChangeConflictError) {
            return ctx.error(
              "conflict",
              `${readableId} is approved but cannot apply: the current plan changed under ${err.conflicts.length} of its rows. Reopen it to fix them.`,
              err
            );
          }
          if (err instanceof service.ProjectChangeRequestError) {
            return ctx.error(
              "rule",
              `${readableId} is approved but cannot apply: ${err.message}`,
              err
            );
          }
          return ctx.error(
            "internal",
            `${readableId} is approved but failed to apply`,
            err
          );
        }
      }

      case "cancel": {
        if (pendingApproval?.id) {
          const cancelled = await cancelApprovalRequest(
            serviceRole,
            pendingApproval.id,
            userId
          );
          if (cancelled.error) {
            return ctx.error("rule", cancelled.error.message, cancelled.error);
          }
        }
        const moved = await service.setChangeRequestStatus(db, {
          ...scope,
          from: ["Draft", "In Review"],
          to: "Cancelled"
        });
        if (!moved) return ctx.error("conflict", "Failed to cancel");
        return { message: `${readableId} cancelled` };
      }

      case "reopen": {
        try {
          const { dropped } = await service.reopenChangeRequest(db, scope);
          return {
            message:
              dropped > 0
                ? `${readableId} reopened. ${dropped} change(s) no longer fit the current plan and were removed.`
                : `${readableId} reopened`
          };
        } catch (err) {
          if (err instanceof service.ProjectChangeRequestError) {
            return ctx.error("rule", err.message, err);
          }
          return ctx.error(
            "internal",
            err instanceof Error ? err.message : "Failed to reopen",
            err
          );
        }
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
  permission: { "projects.projects": "View" },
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
      return ctx.error(
        "notFound",
        "The change request does not exist",
        changeRequest.error
      );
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
      return ctx.error("internal", "Failed to comment", inserted.error);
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
  permission: { "projects.projects": "Edit" },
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
      return ctx.error(
        "notFound",
        "The change request does not exist",
        changeRequest.error
      );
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
      return ctx.error("notFound", "Failed to resolve the comment");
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
  permission: { "projects.projects": "View" },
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
      return ctx.error(
        "notFound",
        "The change request does not exist",
        changeRequest.error
      );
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
      return ctx.error("internal", "Failed to delete", deleted.error);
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
  permission: { "projects.projects": "View" },
  async run(ctx, input) {
    const result = await service.setProjectChangeRequestView(
      ctx.asCaller.supabase,
      { ...input, companyId: ctx.company.id, userId: ctx.auditUserId }
    );
    if (result.error) {
      return ctx.error("internal", "Failed to save the mark", result.error);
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
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const client = ctx.asCaller.supabase;
    const project = await service.getProject(
      client,
      companyId,
      input.projectId
    );
    if (project.error || !project.data) {
      return ctx.error("notFound", "Failed to load the project", project.error);
    }
    if (project.data.status === "Closed") {
      return ctx.error("rule", "A Closed project cannot change");
    }

    const locked = await service.requireProjectPlanEditable(client, {
      projectId: input.projectId,
      companyId,
      changeRequestId: null
    });
    if (locked) return ctx.error("rule", locked);

    if (input.rows.length === 0) {
      return ctx.error("validation", "The file has no rows");
    }
    // The largest file the import reads.
    if (input.rows.length > 5000) {
      return ctx.error("validation", "The file has more than 5000 rows");
    }

    try {
      return await service.importProjectWbs(ctx.asSystem.pg, {
        companyId,
        userId: ctx.auditUserId,
        projectId: input.projectId,
        rows: input.rows,
        apply: input.apply
      });
    } catch (err) {
      return ctx.error(
        "internal",
        err instanceof Error ? err.message : "Failed to import the WBS",
        err
      );
    }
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
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId: input.projectId, companyId, changeRequestId: null }
    );
    if (locked) return ctx.error("rule", locked);

    try {
      const count = await service.pinProjectWbsCodes(ctx.asSystem.pg, {
        companyId,
        userId: ctx.auditUserId,
        projectId: input.projectId
      });
      return { count };
    } catch (err) {
      return ctx.error("internal", "Failed to pin the WBS codes", err);
    }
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
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId: input.projectId, companyId, changeRequestId: null }
    );
    if (locked) return ctx.error("rule", locked);

    try {
      const count = await service.renumberWbsSubtree(ctx.asSystem.pg, {
        companyId,
        userId: ctx.auditUserId,
        projectId: input.projectId,
        elementId: input.elementId
      });
      return { count };
    } catch (err) {
      return ctx.error("internal", "Failed to renumber the WBS", err);
    }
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

export const getProjectElements = defineServiceFn({
  publish: "read",
  title: "Get a project's elements",
  description: `Lists every element of a project with its state and label ids. Pages
through the rows, because a project can have more than 1000 elements.`,
  output: z.array(
    rows.projectElement
      .pick({
        id: true,
        projectId: true,
        readableId: true,
        sequence: true,
        wbsCode: true,
        type: true,
        parentId: true,
        name: true,
        stateId: true,
        ownerId: true,
        priority: true,
        milestoneId: true,
        startDate: true,
        targetDate: true,
        completedAt: true,
        estimatedHours: true,
        isChargeable: true,
        isUnallowable: true,
        isBusinessComponent: true,
        isControlAccount: true,
        earnedValueTechnique: true,
        budget: true,
        itemId: true,
        sortOrder: true,
        createdAt: true,
        updatedAt: true,
        requirementCategory: true,
        targetOperator: true,
        targetValue: true,
        targetUpperValue: true,
        targetUnit: true,
        verificationMethod: true,
        actualParameterId: true,
        qualityDocumentId: true,
        verdict: true,
        verdictAt: true,
        verdictBy: true,
        parameterValue: true,
        parameterUnit: true,
        parameterSource: true,
        parameterFormula: true,
        parameterItemField: true,
        parameterContingencyPercent: true,
        allocationPercent: true
      })
      .extend({
        state: z.object({
          name: z.string(),
          group: z.enum([
            "Backlog",
            "Cancelled",
            "Completed",
            "Started",
            "Unstarted"
          ]),
          color: z.string()
        }),
        labels: z.array(
          z.object({
            projectLabelId: z.string()
          })
        )
      })
      .meta({ table: "projectElement" })
  ),
  input: z.object({
    projectId: z.string().describe("The project."),
    type: z.array(z.enum(projectElementTypes)).nullish(),
    stateGroup: z.array(z.enum(projectStateGroups)).nullish(),
    ownerId: z.array(z.string()).nullish(),
    milestoneId: z.array(z.string()).nullish(),
    labelId: z.array(z.string()).nullish(),
    search: z
      .string()
      .nullish()
      .describe("Matches the element's name or readable id.")
  }),
  permission: { "projects.projects": "View" },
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

export const getProjectElementDescriptions = defineServiceFn({
  publish: "read",
  title: "Get the descriptions of a project's elements",
  description: `The descriptions of every element of a project, for the Reader. The list
query leaves them out, because a description can be large.`,
  output: z.array(
    z.object({
      id: z.string(),
      description: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.null()
      ])
    })
  ),
  input: z.object({ projectId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const getProjectElement = defineServiceFn({
  publish: "read",
  title: "Get a project element",
  description:
    "Gets one element with its state, owner, milestone, labels and parent.",
  output: rows.projectElement
    .pick({
      actualParameterId: true,
      allocationPercent: true,
      apportionedFactor: true,
      apportionedToElementId: true,
      budget: true,
      companyId: true,
      completedAt: true,
      controlAccountManagerId: true,
      costAccountId: true,
      costTreatment: true,
      costTreatmentEffectiveFrom: true,
      createdAt: true,
      createdBy: true,
      earnedValuePercent: true,
      earnedValueTechnique: true,
      estimateAtCompletion: true,
      estimatedHours: true,
      fixedAssetId: true,
      fixedPrice: true,
      id: true,
      isBilling: true,
      isBusinessComponent: true,
      isChargeable: true,
      isControlAccount: true,
      isFinalAsset: true,
      isLeave: true,
      isPreproduction: true,
      isUnallowable: true,
      itemId: true,
      milestoneId: true,
      name: true,
      ownerId: true,
      parameterContingencyPercent: true,
      parameterFormula: true,
      parameterItemField: true,
      parameterSource: true,
      parameterUnit: true,
      parameterValue: true,
      parentId: true,
      priority: true,
      projectId: true,
      qualityDocumentId: true,
      rdComponentType: true,
      rdSoftwareType: true,
      readableId: true,
      requirementCategory: true,
      sequence: true,
      sortOrder: true,
      startDate: true,
      stateId: true,
      targetDate: true,
      targetOperator: true,
      targetUnit: true,
      targetUpperValue: true,
      targetValue: true,
      trackedEntityId: true,
      type: true,
      updatedAt: true,
      updatedBy: true,
      verdict: true,
      verdictAt: true,
      verdictBy: true,
      verificationMethod: true,
      wbsCode: true
    })
    .extend({
      parent: z
        .object({
          id: z.string(),
          readableId: z.string(),
          name: z.string()
        })
        .nullable(),
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      description: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      state: z.object({
        id: z.string(),
        name: z.string(),
        group: z.enum([
          "Backlog",
          "Cancelled",
          "Completed",
          "Started",
          "Unstarted"
        ]),
        color: z.string()
      }),
      owner: z
        .object({
          id: z.string(),
          fullName: z.string().nullable(),
          avatarUrl: z.string().nullable()
        })
        .nullable(),
      milestone: z
        .object({
          id: z.string(),
          name: z.string(),
          endDate: z.string().nullable()
        })
        .nullable(),
      labels: z.array(
        z.object({
          projectLabelId: z.string()
        })
      ),
      item: z
        .object({
          id: z.string(),
          readableId: z.string(),
          readableIdWithRevision: z.string().nullable(),
          name: z.string(),
          type: z.enum([
            "Consumable",
            "Fixture",
            "Material",
            "Part",
            "Service",
            "Tool"
          ]),
          thumbnailPath: z.string().nullable(),
          itemTrackingType: z.enum([
            "Batch",
            "Inventory",
            "Non-Inventory",
            "Serial"
          ])
        })
        .nullable(),
      trackedEntity: z
        .object({
          id: z.string(),
          readableId: z.string().nullable()
        })
        .nullable()
    })
    .meta({ table: "projectElement" }),
  input: z.object({ id: z.string() }),
  permission: { "projects.projects": "View" },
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

export const createProjectElement = defineServiceFn({
  publish: true,
  title: "Create a project element",
  description: `The project's sequence gives the element its readable id. An empty state
takes the default Unstarted state; an absent \`isChargeable\` the type's
default. With a change request the element goes into it, and its readable
id stays empty until the change request is applied. A locked plan takes a
new element only through a change request; a Closed project takes none.`,
  output: rows.projectElement
    .pick({ id: true, readableId: true })
    .meta({ table: "projectElement" }),
  input: projectElementValidator.safeExtend({
    projectId: z.string(),
    changeRequestId: changeRequestIdField
  }),
  permission: { "projects.projects": "Create" },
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
    if (locked) return ctx.error("rule", locked);

    const project = await service.requireOpenProject(
      ctx,
      projectId,
      "A Closed project cannot take new elements"
    );
    if (project instanceof CarbonError) return project;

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

export const updateProjectElementField = defineServiceFn({
  publish: true,
  title: "Set one field on project elements",
  description: `Sets one field on one or more elements. Moving into a Completed state
stamps \`completedAt\`; moving to any other state clears it. A change to a
field in \`suspectLinkFields\` makes the incoming trace links suspect. With a
change request a plan-layer field goes into it; a progress field always
writes live. A locked plan takes a plan-layer field only through a change
request. A new final asset on a released project gets its asset under
construction.`,
  output: z.object({
    ids: z.array(z.string())
  }),
  input: projectElementFieldUpdateValidator.safeExtend({
    projectId: z.string(),
    changeRequestId: changeRequestIdField
  }),
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const { ids, field, value, projectId } = input;
    const project = await service.requireOpenProject(ctx, projectId);
    if (project instanceof CarbonError) return project;

    const planLayer = isPlanLayerField("projectElement", field);
    const changeRequestId = input.changeRequestId ?? null;
    if (planLayer) {
      // A locked plan takes plan-layer changes only through a change request.
      const locked = await service.requireProjectPlanEditable(
        ctx.asCaller.supabase,
        { projectId, companyId: ctx.company.id, changeRequestId }
      );
      if (locked) return ctx.error("rule", locked);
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
      if (queued instanceof CarbonError) return queued;
      return { ids };
    }

    // The checks above read the named project, so the elements must be its own.
    const own = await service.areElementsOfProject(ctx.asCaller.supabase, {
      ids,
      projectId,
      companyId: ctx.company.id
    });
    if (!own) return ctx.error("validation", "Choose elements of this project");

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
    if (updated instanceof CarbonError) return updated;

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
      if (assets instanceof CarbonError) return assets;
    }
    return { ids };
  }
});

export const updateProjectElementBilling = defineServiceFn({
  publish: true,
  title: "Make project elements billing elements, or stop them being one",
  description: `A billing element is the element a Time & Materials or Cost Plus contract
line bills, with its subtree. Only a Contract project has billing
elements. A branch has one billing element, and an element a contract line
bills stays one. The flag is not a plan-layer field: it always writes live.`,
  output: z.object({
    ids: z.array(z.string())
  }),
  input: z.object({
    projectId: z.string(),
    ids: z.array(z.string().min(1)).min(1, { message: "Choose an element" }),
    isBilling: z.boolean()
  }),
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const project = await service.requireOpenProject(ctx, input.projectId);
    if (project instanceof CarbonError) return project;
    if (input.isBilling && project.costTreatment !== "Contract") {
      return ctx.error(
        "rule",
        "Only a Contract WIP project has billing elements"
      );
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
    if (updated instanceof CarbonError) return updated;
    return { ids: input.ids };
  }
});

export const setProjectElementLabels = defineServiceFn({
  publish: "destructive",
  title: "Replace the labels of a project element",
  description: `Replaces the labels of an element with the given set: labels not in it are
removed. A Closed project cannot change.`,
  output: z.object({
    added: z.array(z.string()),
    removed: z.array(z.string())
  }),
  input: z.object({
    projectId: z.string(),
    projectElementId: z.string(),
    labelIds: z.array(z.string())
  }),
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const project = await service.requireOpenProject(ctx, input.projectId);
    if (project instanceof CarbonError) return project;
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
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const { projectId, elementId, order } = input;
    const parentId = input.parentId || null;
    const changeRequestId = input.changeRequestId ?? null;
    const project = await service.requireOpenProject(ctx, projectId);
    if (project instanceof CarbonError) return project;
    // A locked plan takes plan-layer changes only through a change request.
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId, companyId: ctx.company.id, changeRequestId }
    );
    if (locked) return ctx.error("rule", locked);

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
      if (queued instanceof CarbonError) return queued;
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
    if (sortOrder instanceof CarbonError) return sortOrder;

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
    if (moved instanceof CarbonError) return moved;
    return { elementId };
  }
});

export const updateProjectElementOrder = defineServiceFn({
  publish: true,
  title: "Save the order of sibling project elements",
  description: `Saves the drag-sort order of sibling elements. With a change request the
order goes into it. A locked plan takes a new order only through a change
request.`,
  output: z.object({
    count: z.number()
  }),
  input: z.object({
    projectId: z.string(),
    updates: sortOrderUpdates,
    changeRequestId: changeRequestIdField
  }),
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const { projectId, updates } = input;
    const changeRequestId = input.changeRequestId ?? null;
    const project = await service.requireOpenProject(ctx, projectId);
    if (project instanceof CarbonError) return project;
    // A locked plan takes plan-layer changes only through a change request.
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId, companyId: ctx.company.id, changeRequestId }
    );
    if (locked) return ctx.error("rule", locked);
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
    if (saved instanceof CarbonError) return saved;
    return { count: updates.length };
  }
});

export const deleteProjectElement = defineServiceFn({
  publish: "destructive",
  title: "Delete a project element and its descendants",
  description: `Refuses when the element or a descendant has a project ledger row, a
timesheet entry, a job, a purchase order line or an earned value snapshot,
or is the base of an Apportioned element outside the subtree. With a
change request the delete goes into it, and the apply step refuses it on
the same grounds. A locked plan deletes only through a change request.`,
  output: z.union([
    z.object({
      elementId: z.string(),
      changeRequestId: z.string()
    }),
    z.object({
      elementId: z.string(),
      changeRequestId: z.null()
    }),
    z.null()
  ]),
  input: z.object({
    projectId: z.string(),
    elementId: z.string(),
    changeRequestId: changeRequestIdField
  }),
  permission: { "projects.projects": "Full" },
  async run(ctx, input) {
    const { projectId, elementId } = input;
    const changeRequestId = input.changeRequestId ?? null;
    const project = await service.requireOpenProject(ctx, projectId);
    if (project instanceof CarbonError) return project;
    // A locked plan takes plan-layer changes only through a change request.
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId, companyId: ctx.company.id, changeRequestId }
    );
    if (locked) return ctx.error("rule", locked);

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
      if (queued instanceof CarbonError) return queued;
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
    if (deleted instanceof CarbonError) return deleted;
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
  permission: { "projects.projects": "Edit" },
  async run(ctx, { projectId, ...fields }) {
    const project = await service.requireOpenProject(ctx, projectId);
    if (project instanceof CarbonError) return project;
    try {
      const result = await updateElementEarnedValue(ctx.asCaller.supabase, {
        ...fields,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      });
      if (result.error) {
        // A database failure stays one; the ee function's own refusals
        // carry no code.
        if ("code" in result.error && result.error.code) {
          return unwrap(ctx, result);
        }
        return ctx.error(
          "validation",
          result.error.message ?? "Failed to save the earned value fields"
        );
      }
      return { elementId: fields.elementId };
    } catch (err) {
      if (err instanceof EntitlementError) {
        return ctx.error("entitlement", err.message, err);
      }
      throw err;
    }
  }
});

export const getProjectElementLinks = defineServiceFn({
  publish: "read",
  title: "Get a project's trace links",
  description: `Lists every trace link of a project. Pages through the rows, because a
large project can have more than 1000 links.`,
  output: z.array(rows.projectElementLink),
  input: z.object({ projectId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const upsertProjectElementLink = defineServiceFn({
  publish: true,
  title: "Add a trace link between two project elements",
  description: `Both elements must be in the project, and \`canLink\` decides with the
project's links: a \`feeds\` link is refused, because only a formula save
writes them. With a change request the link goes into it. A locked plan
takes a new link only through a change request.`,
  output: rows.projectElementLink
    .pick({ id: true })
    .meta({ table: "projectElementLink" }),
  input: projectElementLinkValidator.safeExtend({
    projectId: z.string(),
    changeRequestId: changeRequestIdField
  }),
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const { projectId, changeRequestId: crId, ...link } = input;
    const changeRequestId = crId ?? null;
    const project = await service.requireOpenProject(ctx, projectId);
    if (project instanceof CarbonError) return project;
    // A locked plan takes link changes only through a change request.
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId, companyId: ctx.company.id, changeRequestId }
    );
    if (locked) return ctx.error("rule", locked);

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

export const deleteProjectElementLink = defineServiceFn({
  publish: "destructive",
  title: "Delete a trace link",
  description: `A \`feeds\` link belongs to a formula and is refused: edit the formula
instead. With a change request the delete goes into it. A locked plan
deletes a link only through a change request.`,
  output: rows.projectElementLink
    .pick({ id: true })
    .meta({ table: "projectElementLink" }),
  input: z.object({
    projectId: z.string(),
    id: z.string().min(1, { message: "No link selected" }),
    changeRequestId: changeRequestIdField
  }),
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const { projectId, id } = input;
    const changeRequestId = input.changeRequestId ?? null;
    const project = await service.requireOpenProject(ctx, projectId);
    if (project instanceof CarbonError) return project;
    // A locked plan takes link changes only through a change request.
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId, companyId: ctx.company.id, changeRequestId }
    );
    if (locked) return ctx.error("rule", locked);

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
      if (queued instanceof CarbonError) return queued;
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
    if (deleted instanceof CarbonError) return deleted;
    return { id };
  }
});

export const clearSuspectLink = defineServiceFn({
  publish: true,
  title: "Mark a suspect trace link reviewed",
  description: `Clears \`suspectSince\` and records who reviewed it and when. Reviewing is
progress, not a plan change: it writes live, also on a locked plan.`,
  output: z.array(
    z.object({
      id: z.string()
    })
  ),
  input: z.object({
    projectId: z.string(),
    id: z.string().min(1, { message: "No link selected" })
  }),
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const project = await service.requireOpenProject(ctx, input.projectId);
    if (project instanceof CarbonError) return project;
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
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const { projectId } = input;
    const changeRequestId = input.changeRequestId ?? null;
    const project = await service.requireOpenProject(ctx, projectId);
    if (project instanceof CarbonError) return project;
    // A locked plan takes formula changes only through a change request.
    const locked = await service.requireProjectPlanEditable(
      ctx.asCaller.supabase,
      { projectId, companyId: ctx.company.id, changeRequestId }
    );
    if (locked) return ctx.error("rule", locked);
    // A formula rewrites its feeds links, which a change request does not
    // carry yet.
    if (changeRequestId) {
      return ctx.error(
        "rule",
        "A formula cannot change in a change request. Leave the change request to edit it."
      );
    }

    const saved = await service.saveParameterFormula(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      elementId: input.elementId,
      formula: input.formula,
      projectId
    });
    if ("error" in saved) return ctx.error("validation", saved.error);
    return saved;
  }
});

export const getProjectElementComments = defineServiceFn({
  publish: "read",
  title: "Get the comments on a project element",
  description: "Lists the comments on an element, oldest first.",
  output: z.array(
    rows.projectElementComment
      .pick({ id: true, content: true, createdAt: true, updatedAt: true })
      .extend({
        createdBy: z.object({
          id: z.string(),
          fullName: z.string().nullable(),
          avatarUrl: z.string().nullable()
        })
      })
      .meta({ table: "projectElementComment" })
  ),
  input: z.object({ projectElementId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const insertProjectElementComment = defineServiceFn({
  publish: true,
  title: "Add a comment to a project element",
  description: "`content` is the editor's JSON document, as a string.",
  output: rows.projectElementComment
    .pick({ id: true })
    .meta({ table: "projectElementComment" }),
  input: projectElementCommentValidator,
  permission: { "projects.projects": "View" },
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

export const deleteProjectElementComment = defineServiceFn({
  publish: "destructive",
  title: "Delete a comment on a project element",
  description: "Only its author can delete it.",
  output: z.array(
    rows.projectElementComment
      .pick({ id: true })
      .meta({ table: "projectElementComment" })
  ),
  input: z.object({
    id: z.string().min(1, { message: "No comment was given" })
  }),
  permission: { "projects.projects": "View" },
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

export const getProjectElementPlanLines = defineServiceFn({
  publish: "read",
  title: "Get the plan lines of an element",
  description:
    "Gets the material, labor and other-cost plan lines of an element.",
  output: z.object({
    materials: z.array(
      z.object({
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        id: z.string(),
        itemId: z.string(),
        jobId: z.string().nullable(),
        methodType: z.enum([
          "Make to Order",
          "Pull from Inventory",
          "Purchase to Order"
        ]),
        projectElementId: z.string(),
        projectId: z.string(),
        purchaseOrderLineId: z.string().nullable(),
        quantity: z.number(),
        quantityIssued: z.number(),
        requiredDate: z.string().nullable(),
        unitCost: z.number().nullable(),
        unitOfMeasureCode: z.string().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable(),
        item: z.object({
          id: z.string(),
          readableIdWithRevision: z.string().nullable(),
          name: z.string()
        }),
        job: z
          .object({
            id: z.string(),
            jobId: z.string()
          })
          .nullable(),
        purchaseOrderLine: z
          .object({
            id: z.string(),
            purchaseOrder: z.object({
              id: z.string(),
              purchaseOrderId: z.string()
            })
          })
          .nullable()
      })
    ),
    labor: z.array(
      z.object({
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        endDate: z.string().nullable(),
        hours: z.number(),
        id: z.string(),
        laborCategoryId: z.string(),
        projectElementId: z.string(),
        projectId: z.string(),
        startDate: z.string().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable(),
        laborCategory: z.object({
          id: z.string(),
          name: z.string()
        })
      })
    ),
    costs: z.array(
      z.object({
        amount: z.number(),
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        description: z.string(),
        id: z.string(),
        projectElementId: z.string(),
        projectId: z.string(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
    )
  }),
  input: z.object({ projectElementId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const upsertProjectElementMaterial = defineServiceFn({
  publish: true,
  title: "Create or update a material plan line of an element",
  description: `Creates the line when \`id\` is empty, else updates it. Refused while the
project is Closed, and while its plan is locked unless the write goes into
a Draft change request (\`changeRequestId\`), where the line changes instead
of the live plan.`,
  output: rows.projectElementMaterial
    .pick({ id: true })
    .meta({ table: "projectElementMaterial" }),
  input: projectElementMaterialValidator.extend({
    projectId: z.string(),
    changeRequestId: z.string().nullish()
  }),
  permission: { "projects.projects": "Edit" },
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
      return ctx.error("internal", "Failed to save the material", saved.error);
    }
    return { id: saved.data.id };
  }
});

export const deleteProjectElementMaterial = defineServiceFn({
  publish: "destructive",
  title: "Delete a material plan line",
  description: `Refused while the project is Closed, and while its plan is locked unless
the delete goes into a Draft change request (\`changeRequestId\`).`,
  output: rows.projectElementMaterial
    .pick({ id: true })
    .meta({ table: "projectElementMaterial" }),
  input: z.object({
    id: z.string().min(1),
    projectId: z.string(),
    changeRequestId: z.string().nullish()
  }),
  permission: { "projects.projects": "Edit" },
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
      return ctx.error("internal", "Failed to delete the line", deleted.error);
    }
    return { id };
  }
});

export const upsertProjectElementLabor = defineServiceFn({
  publish: true,
  title: "Create or update a labor plan line of an element",
  description: `Creates the line when \`id\` is empty, else updates it. Refused while the
project is Closed, and while its plan is locked unless the write goes into
a Draft change request (\`changeRequestId\`), where the line changes instead
of the live plan.`,
  output: rows.projectElementLabor
    .pick({ id: true })
    .meta({ table: "projectElementLabor" }),
  input: projectElementLaborValidator.extend({
    projectId: z.string(),
    changeRequestId: z.string().nullish()
  }),
  permission: { "projects.projects": "Edit" },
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
      return ctx.error("internal", "Failed to save the labor", saved.error);
    }
    return { id: saved.data.id };
  }
});

export const deleteProjectElementLabor = defineServiceFn({
  publish: "destructive",
  title: "Delete a labor plan line",
  description: `Refused while the project is Closed, and while its plan is locked unless
the delete goes into a Draft change request (\`changeRequestId\`).`,
  output: rows.projectElementLabor
    .pick({ id: true })
    .meta({ table: "projectElementLabor" }),
  input: z.object({
    id: z.string().min(1),
    projectId: z.string(),
    changeRequestId: z.string().nullish()
  }),
  permission: { "projects.projects": "Edit" },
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
      return ctx.error("internal", "Failed to delete the line", deleted.error);
    }
    return { id };
  }
});

export const upsertProjectElementCost = defineServiceFn({
  publish: true,
  title: "Create or update an other-cost plan line of an element",
  description: `Creates the line when \`id\` is empty, else updates it. Refused while the
project is Closed, and while its plan is locked unless the write goes into
a Draft change request (\`changeRequestId\`), where the line changes instead
of the live plan.`,
  output: rows.projectElementCost
    .pick({ id: true })
    .meta({ table: "projectElementCost" }),
  input: projectElementCostValidator.extend({
    projectId: z.string(),
    changeRequestId: z.string().nullish()
  }),
  permission: { "projects.projects": "Edit" },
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
      return ctx.error("internal", "Failed to save the cost", saved.error);
    }
    return { id: saved.data.id };
  }
});

export const deleteProjectElementCost = defineServiceFn({
  publish: "destructive",
  title: "Delete an other-cost plan line",
  description: `Refused while the project is Closed, and while its plan is locked unless
the delete goes into a Draft change request (\`changeRequestId\`).`,
  output: rows.projectElementCost
    .pick({ id: true })
    .meta({ table: "projectElementCost" }),
  input: z.object({
    id: z.string().min(1),
    projectId: z.string(),
    changeRequestId: z.string().nullish()
  }),
  permission: { "projects.projects": "Edit" },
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
      return ctx.error("internal", "Failed to delete the line", deleted.error);
    }
    return { id };
  }
});

export const getProjectItemValues = defineServiceFn({
  publish: "read",
  title: "Get the values a Parameter reads from linked parts",
  description: `The unit cost (\`itemCost\`) and the custom field values of each item, keyed
by item id, then by \`customField.id\`. The custom fields live on the typed
item table (\`part\`, \`material\`, \`tool\`, \`consumable\`), whose \`id\` is the
item's \`readableId\`. Values stay as stored (form data stores strings).`,
  output: z.record(
    z.string(),
    z.object({
      unitCost: z.number().nullable(),
      customFields: z.record(z.string(), z.unknown()).nullable()
    })
  ),
  input: z.object({
    itemIds: z.array(z.string()).describe("The items to read.")
  }),
  permission: { "projects.projects": "View" },
  async run(ctx, input) {
    const values = unwrap(
      ctx,
      await service.getProjectItemValues(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.itemIds
      )
    );
    if (values instanceof CarbonError) return values;
    // A Map does not serialize: the tool returns an object keyed by item id.
    return Object.fromEntries(values);
  }
});

export const getElementHistoryByItem = defineServiceFn({
  publish: "read",
  title: "Get what the elements linked to an item have charged",
  description: `Averaged per element: labor hours, material cost and the last posting date
(\`get_element_history_by_item\`). Only elements with a ledger row count.`,
  output: z.object({
    averageHours: z.number(),
    averageMaterialCost: z.number(),
    elementCount: z.number(),
    lastPostingDate: z.string()
  }),
  input: z.object({ itemId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const getItemNumericCustomFields = defineServiceFn({
  publish: "read",
  title: "Get the Numeric custom fields of an item type",
  description: `The active Numeric custom fields of an item type, for a Parameter's
**Part field**. A type with no typed custom field table has none.`,
  output: z.union([
    z.array(z.unknown()),
    z.array(
      z.object({
        id: z.string(),
        name: z.string()
      })
    ),
    z.null()
  ]),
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
  permission: { "projects.projects": "View" },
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
  permission: { "projects.projects": "Edit" },
  async run(ctx, { projectId, ...data }) {
    try {
      return await service.buildElementsFromPart(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        {
          ...service.toBuildFromPartArgs(data, ctx.company.id, projectId),
          userId: ctx.auditUserId
        }
      );
    } catch (error) {
      return ctx.error(
        "internal",
        getErrorMessage(error, "The elements could not be created"),
        error
      );
    }
  }
});

export const createJobFromMaterial = defineServiceFn({
  publish: true,
  title: "Create a job for a Make to Order plan-line material",
  description: `The job is charged to the material's element. An Expense or Contract
project consumes the job; a Capitalize project builds the element's asset
under construction, so it must be released first. Refused for an item an
unreleased change notice holds, for a Make to Asset item that cannot
complete to the asset, and for a charge number that cannot take the job.
When one part CLIN of a project contract has the same item and bills this
element, the job builds that CLIN's part. The material remembers the job,
so the plan line shows it.

Returns \`jobId\`, the new job.`,
  output: z.object({
    jobId: z.string()
  }),
  input: createJobFromMaterialValidator.extend({
    projectId: z.string().describe("The project of the element."),
    projectElementId: z
      .string()
      .describe("The element the material is a plan line of.")
  }),
  permission: { "production.jobs": "Create", "projects.projects": "View" },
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
      return ctx.error("notFound", "The material is not on this element");
    }
    if (material.data.methodType !== "Make to Order") {
      return ctx.error("rule", "Only a Make to Order material makes a job");
    }
    if (material.data.jobId) {
      return ctx.error("conflict", "This material already has a job");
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

export const createProjectElementJob = defineServiceFn({
  publish: true,
  title: "Create a job for a part on a task, with no plan line yet",
  description: `New Job on a task: a job for a part the company makes, charged to the
element. It adds the element's Make to Order plan line first, so the job's
card shows on the task; that refuses on a locked plan. An Expense or
Contract project consumes the job; a Capitalize project builds the
element's asset under construction. When one part CLIN of a project
contract has the same item and bills this element, the job builds that
CLIN's part. For a plan line that is already there, use
projects_createJobFromMaterial.

Returns \`jobId\`, the new job.`,
  output: z.object({
    jobId: z.string()
  }),
  input: newProjectJobValidator.extend({
    projectId: z.string().describe("The project of the element."),
    projectElementId: z.string().describe("The task the job is charged to.")
  }),
  permission: { "production.jobs": "Create", "projects.projects": "View" },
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
      return ctx.error("notFound", "The part could not be found", item.error);
    }
    if (item.data.type !== "Part" || item.data.replenishmentSystem === "Buy") {
      return ctx.error("rule", "Only a part you make gets a job");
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

export const createPurchaseOrderLineFromMaterial = defineServiceFn({
  publish: true,
  title:
    "Create a purchase order line for a Purchase to Order plan-line material",
  description: `The line is charged to the material's element, on a Draft purchase order
of the supplier (\`purchaseOrderId\`) or a new one at the project's location
(\`purchaseOrderId\` = \`new\`). The quantity is in the plan line's unit and
becomes purchase units through the supplier part's conversion factor,
raised to its minimum order quantity; the price is the supplier part's, else
the item's unit cost, in the order's currency. Refused for a material that
is not Purchase to Order or already has a PO line, and while purchasing is
blocked for the item. The material remembers the line, so the plan line
shows it.

Returns \`purchaseOrderId\`, the order, and \`purchaseOrderLineId\`, the new line.`,
  output: z.object({
    purchaseOrderId: z.string(),
    purchaseOrderLineId: z.string()
  }),
  input: createPurchaseOrderLineFromMaterialValidator.extend({
    projectId: z.string().describe("The project of the element."),
    projectElementId: z
      .string()
      .describe("The element the material is a plan line of.")
  }),
  permission: {
    "purchasing.purchaseOrders": "Create",
    "projects.projects": "View"
  },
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
      return ctx.error("notFound", "The material is not on this element");
    }
    if (material.data.methodType !== "Purchase to Order") {
      return ctx.error(
        "rule",
        "Only a Purchase to Order material makes a PO line"
      );
    }
    if (material.data.purchaseOrderLineId) {
      return ctx.error("conflict", "This material already has a PO line");
    }
    if (supplier.error || !supplier.data) {
      return ctx.error("notFound", "The supplier does not exist");
    }
    const chargeError = await service.chargeNumberError(client, companyId, {
      projectId,
      projectElementId
    });
    if (chargeError) return ctx.error("validation", chargeError.message);

    const itemId = material.data.itemId;
    const terms = await service.getSupplierPartTerms(client, {
      companyId,
      itemId,
      supplierId,
      quantity
    });
    if (terms.purchasingBlocked) {
      return ctx.error("rule", "Purchasing is blocked for this item");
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
      return ctx.error(
        opened.error.category,
        opened.error.message,
        opened.error.cause
      );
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
    if (priced.error) return ctx.error("rule", priced.error.message);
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
      return ctx.error(
        "internal",
        "Failed to create the purchase order line",
        line.error
      );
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
  permission: {
    "purchasing.purchaseOrders": "Create",
    "projects.projects": "View"
  },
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
      return ctx.error("notFound", "The supplier does not exist");
    }
    const chargeError = await service.chargeNumberError(client, companyId, {
      projectId,
      projectElementId,
      assetId: input.lineType === "Fixed Asset" ? input.assetId : null
    });
    if (chargeError) return ctx.error("validation", chargeError.message);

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
      return ctx.error(target.error.category, target.error.message);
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
      return ctx.error(
        opened.error.category,
        opened.error.message,
        opened.error.cause
      );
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
        : await service.checkProjectBudget(ctx.asSystem.pg, client, {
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
      return ctx.error("rule", budget.message);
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
      return ctx.error(
        "internal",
        "Failed to create the purchase order line",
        line.error
      );
    }

    return {
      purchaseOrderId: orderId,
      purchaseOrderLineId: line.data.id,
      budgetWarning: budget?.status === "warn" ? budget.message : null
    };
  }
});

export const getProjectPegs = defineServiceFn({
  publish: "read",
  title: "Get a project's pegs",
  description: `The current pegs, or those current at the end of the day \`asOf\` on the
company's calendar.`,
  output: z.array(z.unknown()),
  input: z.object({
    projectId: z.string(),
    asOf: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe("A date, `YYYY-MM-DD`. Left out, the current pegs.")
  }),
  permission: { "projects.projects": "View" },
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
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    let result: Awaited<ReturnType<typeof pegging.createManualPeg>>;
    try {
      result = await pegging.createManualPeg(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        { ...input, companyId: ctx.company.id, userId: ctx.auditUserId }
      );
    } catch (err) {
      if (!(err instanceof EntitlementError)) throw err;
      return ctx.error("entitlement", "Upgrade to use planning groups", err);
    }
    if (result.error || !result.id) {
      logger.error("Failed to create a manual peg", {
        companyId: ctx.company.id,
        projectId: input.projectId,
        error: result.error
      });
      return ctx.error(
        "rule",
        result.error ?? "The peg has changed. Reload the page."
      );
    }
    return { id: result.id };
  }
});

export const placeProjectAssetsInService = defineServiceFn({
  publish: true,
  title: "Place a capital project's assets under construction in service",
  description: `Capitalizes each selected asset into the in-service class \`toClassId\`
(post-asset-transfer \`capitalizeCip\`), one transfer document per asset, each
in its own transaction: an asset that fails stays under construction, the
others stay capitalized. A final-asset element whose asset went into
service moves, with its descendants, to the default Completed state.
Returns one result per asset, with the refusal of each that failed.`,
  output: z.object({
    results: z.array(
      z.object({
        fixedAssetId: z.string(),
        label: z.string(),
        error: z.string().nullable()
      })
    )
  }),
  input: placeInServiceValidator.extend({ projectId: z.string() }),
  permission: { "projects.projects": "Edit", "accounting.assets": "Create" },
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
    try {
      await service.completeElementSubtrees(db, {
        companyId,
        projectId,
        elementIds: placedElementIds,
        userId: ctx.auditUserId
      });
    } catch (err) {
      logger.error("Failed to complete the placed elements", {
        companyId,
        projectId,
        error: err
      });
    }

    return { results };
  }
});

export const getLaborCategories = defineServiceFn({
  publish: "read",
  title: "List the labor categories of the company",
  description: `Each category carries its cost rates (\`costRate\`, \`billRate\`,
\`effectiveFrom\`). \`search\` matches the name.`,
  output: z
    .array(
      z.object({
        active: z.boolean(),
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        description: z.string().nullable(),
        id: z.string(),
        name: z.string(),
        rdActivityRole: z
          .enum([
            "Direct Research",
            "Direct Supervision",
            "Direct Support",
            "Not Qualified"
          ])
          .nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable(),
        rates: z.array(
          z.object({
            costRate: z.number(),
            billRate: z.number().nullable(),
            effectiveFrom: z.string()
          })
        )
      })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "projects.laborCategories": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getLaborCategories(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, {
          ...input,
          search: input.search ?? null
        }).build() as never
      )
    );
  }
});

export const getLaborCategory = defineServiceFn({
  publish: "read",
  title: "Get one labor category",
  output: rows.laborCategory,
  input: z.object({ id: z.string().min(1) }),
  permission: { "projects.laborCategories": "View" },
  async run(ctx, { id }) {
    return unwrap(
      ctx,
      await service.getLaborCategory(ctx.asCaller.supabase, id, ctx.company.id)
    );
  }
});

export const getLaborCategoriesList = defineServiceFn({
  publish: "read",
  title: "List the active labor categories of the company, for a picker",
  output: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      rdActivityRole: z
        .enum([
          "Direct Research",
          "Direct Supervision",
          "Direct Support",
          "Not Qualified"
        ])
        .nullable()
    })
  ),
  input: z.object({}),
  permission: { "projects.laborCategories": "View" },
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

export const upsertLaborCategory = defineServiceFn({
  publish: true,
  title: "Create or update a labor category",
  description: `With \`id\` it updates that category (needs Edit on Labor Categories); without,
it creates one (needs Create on Labor Categories).`,
  output: rows.laborCategory
    .pick({ id: true })
    .meta({ table: "laborCategory" }),
  input: laborCategoryValidator,
  // Create and update need different permissions: the body decides.
  permission: "employee",
  async run(ctx, { id, ...fields }) {
    if (
      !ctx.can(
        id
          ? { "projects.laborCategories": "Edit" }
          : { "projects.laborCategories": "Create" }
      )
    ) {
      return ctx.error("forbidden", "You do not have permission to do this");
    }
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
      return ctx.error(
        "internal",
        id
          ? "Failed to update the labor category"
          : "Failed to create the labor category",
        result.error
      );
    }
    return { id: result.data.id };
  }
});

export const getLaborCategoryRates = defineServiceFn({
  publish: "read",
  title: "List the cost rates of a labor category, newest first",
  output: z.array(rows.laborCategoryRate),
  input: z.object({ laborCategoryId: z.string().min(1) }),
  permission: { "projects.laborCategories": "View" },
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

export const upsertLaborCategoryRate = defineServiceFn({
  publish: true,
  title: "Create or update a cost rate of a labor category",
  description: `An effective-dated cost rate, with its default bill rate (the price of an
hour on a Time & Materials contract line with no contract rate). With \`id\`
it updates that rate.`,
  output: rows.laborCategoryRate
    .pick({ id: true })
    .meta({ table: "laborCategoryRate" }),
  input: laborCategoryRateValidator,
  permission: { "projects.laborCategories": "Edit" },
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
      return ctx.error("internal", "Failed to save the rate", result.error);
    }
    return { id: result.data.id };
  }
});

export const getTimesheetWeek = defineServiceFn({
  publish: "read",
  title: "Get an employee's timesheet entries between two dates",
  description: `Both dates are inclusive. Each entry has the project, element and labor
category names. Left out, \`employeeId\` is the caller.`,
  output: z.array(
    z.object({
      id: z.string(),
      employeeId: z.string(),
      entryDate: z.string(),
      projectId: z.string(),
      projectElementId: z.string().nullable(),
      laborCategoryId: z.string(),
      workLocationId: z.string().nullable(),
      rdActivityRole: z
        .enum([
          "Direct Research",
          "Direct Supervision",
          "Direct Support",
          "Not Qualified"
        ])
        .nullable(),
      workLocation: z
        .object({
          id: z.string(),
          name: z.string()
        })
        .nullable(),
      hours: z.number(),
      note: z.string().nullable(),
      status: z.enum([
        "Approved",
        "Draft",
        "Pending Employee Review",
        "Posted",
        "Rejected",
        "Submitted"
      ]),
      createdAt: z.string(),
      submittedAt: z.string().nullable(),
      approvedAt: z.string().nullable(),
      rejectionNote: z.string().nullable(),
      costRate: z.number().nullable(),
      reversalOfId: z.string().nullable(),
      correctionReason: z.string().nullable(),
      postedAt: z.string().nullable(),
      project: z.object({
        id: z.string(),
        identifier: z.string().nullable(),
        name: z.string()
      }),
      element: z
        .object({
          id: z.string(),
          readableId: z.string(),
          name: z.string(),
          isLeave: z.boolean()
        })
        .nullable(),
      laborCategory: z.object({
        id: z.string(),
        name: z.string()
      }),
      jobId: z.string().nullable(),
      jobOperationId: z.string().nullable(),
      job: z
        .object({
          id: z.string(),
          jobId: z.string()
        })
        .nullable(),
      jobOperation: z
        .object({
          id: z.string(),
          description: z.string().nullable()
        })
        .nullable()
    })
  ),
  input: z.object({
    employeeId: z.string().min(1).optional(),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  }),
  permission: { "projects.projects": "View" },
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

export const saveTimesheetEntry = defineServiceFn({
  publish: true,
  title: "Save one timesheet entry",
  description: `Runs \`save-timesheet-entry\`: one cell of the grid (employee, date, charge
number, labor category), or a new entry in \`add\` mode. Saving never posts.
Left out, \`employeeId\` is the caller. Another employee's week can be
changed by a user with Edit on Approvals (in DCAA mode the entry then
waits in Pending Employee Review). An empty element,
work location or R&D role is none. A budget overrun never refuses the
entry: it comes back as \`warning\`. An API key needs Edit on Projects.`,
  output: z.object({
    warning: z.string().nullable(),
    entryId: z.string().nullable(),
    status: z
      .enum([
        "Approved",
        "Draft",
        "Pending Employee Review",
        "Posted",
        "Rejected",
        "Submitted"
      ])
      .nullable()
  }),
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
    const keyRefused = refuseKeyWithout(ctx, { "projects.projects": "Edit" });
    if (keyRefused) return keyRefused;

    const employeeId = input.employeeId ?? ctx.auditUserId;
    // Changing a colleague's time is an Approvals action, as RLS on
    // `timesheetEntry` has it; the posting writes as the system.
    if (
      employeeId !== ctx.auditUserId &&
      !ctx.can({ "projects.approvals": "Edit" })
    ) {
      return ctx.error(
        "forbidden",
        "Changing another employee's time needs Edit on Approvals"
      );
    }

    const saved = await run(ctx, "save-timesheet-entry", () =>
      service.saveTimesheetEntry(
        ctx,
        service.saveTimesheetEntryPostingInput({ ...input, employeeId })
      )
    );
    if (saved instanceof CarbonError) return saved;

    // Budget control (Government Contracting 5c): a timesheet only warns.
    const warning = await service.timesheetBudgetWarning(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      {
        companyId: ctx.company.id,
        projectId: input.projectId,
        projectElementId: input.projectElementId,
        laborCategoryId: input.laborCategoryId,
        entryDate: input.entryDate,
        hours: input.hours
      }
    );
    return { ...saved, warning };
  }
});

export const logTimesheetEntry = defineServiceFn({
  publish: true,
  title: "Log time on an element as a new entry for the caller",
  description: `Adds an entry through \`save-timesheet-entry\` (\`add\` mode, so DCAA mode
applies its controls). In Standard mode the entry is Submitted: with
approvals off it posts at once (\`post-timesheet\`), with approvals on it
waits in Approvals. In DCAA mode the entry is Draft until the week is
certified. \`outcome\` says which happened; a failed post leaves the entry
logged and comes back as \`postingError\`. A budget overrun is \`warning\`. An
API key needs Edit on Projects.`,
  output: z.union([
    z.object({
      entryId: z.string(),
      status: z
        .enum([
          "Approved",
          "Draft",
          "Pending Employee Review",
          "Posted",
          "Rejected"
        ])
        .nullable(),
      outcome: z.literal("saved"),
      warning: z.string().nullable(),
      postingError: z.null()
    }),
    z.object({
      entryId: z.string(),
      status: z.literal("Submitted"),
      outcome: z.literal("submitted"),
      warning: z.string().nullable(),
      postingError: z.null()
    }),
    z.object({
      entryId: z.string(),
      status: z.literal("Submitted"),
      outcome: z.literal("posted"),
      warning: z.string().nullable(),
      postingError: z.string().nullable()
    }),
    z.null()
  ]),
  input: logTimeValidator,
  permission: "employee",
  async run(ctx, input) {
    const keyRefused = refuseKeyWithout(ctx, { "projects.projects": "Edit" });
    if (keyRefused) return keyRefused;

    const settings = await getCompanySettings(
      ctx.asCaller.supabase,
      ctx.company.id
    );
    if (settings.error) {
      return ctx.error(
        "internal",
        "Failed to load the company settings",
        settings.error
      );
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
    if (saved instanceof CarbonError) return saved;
    if (!saved.entryId) return ctx.error("internal", "Failed to log the time");
    const entryId = saved.entryId;

    // Budget control (Government Contracting 5c): a timesheet only warns
    // (DCAAM 7641.90).
    const warning = await service.timesheetBudgetWarning(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      {
        companyId: ctx.company.id,
        projectId: input.projectId,
        projectElementId: input.projectElementId,
        laborCategoryId: input.laborCategoryId,
        entryDate: input.entryDate,
        hours: input.hours
      }
    );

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
    if (submitted instanceof CarbonError) return submitted;
    const { entryIds, warnings } = submitted;
    if (entryIds.length === 0) {
      return ctx.error("rule", "This week has no draft hours to submit");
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

export const approveTimesheetEntries = defineServiceFn({
  publish: true,
  title: "Approve Submitted timesheet entries and post them",
  description: `In DCAA mode a labor transfer needs an approver other than the requester;
every entry is checked before any status changes. The approved entries
post at once (\`post-timesheet\`); a failed post leaves them Approved and
comes back as \`postingError\`. Refuses when no entry could be approved.`,
  output: z.object({
    approvedIds: z.array(z.string()),
    postingError: z.string().nullable()
  }),
  input: z.object({ ids: z.array(z.string().min(1)).min(1) }),
  permission: { "projects.approvals": "Edit" },
  async run(ctx, { ids }) {
    const refusal = await service.timesheetApprovalRefusal(
      ctx.asCaller.supabase,
      { companyId: ctx.company.id, approverId: ctx.auditUserId, ids }
    );
    if (refusal) return ctx.error("rule", refusal);

    const approved = await service.approveTimesheetEntries(
      ctx.asCaller.supabase,
      { ids, companyId: ctx.company.id, approvedBy: ctx.auditUserId }
    );
    if (approved.error) {
      return ctx.error(
        "internal",
        "Failed to approve the time",
        approved.error
      );
    }
    const approvedIds = (approved.data ?? []).map((row) => row.id);
    if (approvedIds.length === 0) {
      return ctx.error(
        "conflict",
        "No entry could be approved. Reload the page."
      );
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

export const rejectTimesheetEntries = defineServiceFn({
  publish: true,
  title: "Reject Submitted timesheet entries with a note",
  description: "The employee can edit them again. A note is required.",
  output: z.object({
    rejectedIds: z.array(z.string())
  }),
  input: z.object({
    ids: z.array(z.string().min(1)).min(1),
    note: z.string()
  }),
  permission: { "projects.approvals": "Edit" },
  async run(ctx, input) {
    const note = input.note.trim();
    if (!note) {
      return ctx.error("validation", "A note is required to reject time");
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
      return ctx.error("internal", "Failed to reject the time", rejected.error);
    }
    return { rejectedIds: (rejected.data ?? []).map((row) => row.id) };
  }
});

export const createTimesheetCorrection = defineServiceFn({
  publish: true,
  title: "Correct one of the caller's posted timesheet entries",
  description: `Writes a Submitted reversal of the posted hours and, when \`hours\` is not 0,
a Submitted replacement, both with the reason. A replacement on another
charge number (\`projectId\`, \`projectElementId\`) or labor category is a
labor transfer. In DCAA mode the correction writes one revision on the
original, and a labor transfer always waits for another user's approval.
Otherwise, with approvals off both post at once (\`post-timesheet\`); a failed
post comes back as \`postingError\`. \`outcome\` says which happened. An API key
needs Edit on Projects.`,
  output: z.union([
    z.object({
      outcome: z.literal("transferAwaitingApproval"),
      postingError: z.null(),
      reversalId: z.string(),
      replacementId: z.string().nullable(),
      isTransfer: z.boolean()
    }),
    z.object({
      outcome: z.literal("awaitingApproval"),
      postingError: z.null(),
      reversalId: z.string(),
      replacementId: z.string().nullable(),
      isTransfer: z.boolean()
    }),
    z.object({
      outcome: z.literal("posted"),
      postingError: z.string().nullable(),
      reversalId: z.string(),
      replacementId: z.string().nullable(),
      isTransfer: z.boolean()
    }),
    z.null()
  ]),
  input: timesheetCorrectionValidator,
  permission: "employee",
  async run(ctx, input) {
    const keyRefused = refuseKeyWithout(ctx, { "projects.projects": "Edit" });
    if (keyRefused) return keyRefused;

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
      return ctx.error("notFound", "The timesheet entry does not exist");
    }

    let correction: Awaited<
      ReturnType<typeof service.createTimesheetCorrection>
    >;
    try {
      correction = await service.createTimesheetCorrection(ctx.asSystem.pg, {
        ...input,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      });
    } catch (err) {
      logger.error("Failed to correct a timesheet entry", {
        companyId: ctx.company.id,
        error: err
      });
      return ctx.error(
        "rule",
        err instanceof Error ? err.message : "Failed to correct the entry",
        err
      );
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
    try {
      const acceptedIds = await service.acceptTimesheetReview(ctx.asSystem.pg, {
        companyId: ctx.company.id,
        employeeId: ctx.auditUserId,
        ids,
        userId: ctx.auditUserId
      });
      return { acceptedIds };
    } catch (err) {
      logger.error("Failed to accept timesheet changes", {
        companyId: ctx.company.id,
        error: err
      });
      return ctx.error(
        "rule",
        err instanceof Error ? err.message : "Failed to accept",
        err
      );
    }
  }
});

export const getTimesheetRevisions = defineServiceFn({
  publish: "read",
  title: "List the revisions of one timesheet entry, oldest first",
  description: "Who changed it, when, why, and the fields before and after.",
  output: z.array(
    z.object({
      id: z.string(),
      timesheetEntryId: z.string(),
      employeeId: z.string(),
      revisedBy: z.string(),
      revisedAt: z.string(),
      reason: z.string(),
      before: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.null()
      ]),
      after: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.null()
      ]),
      reviser: z.object({
        id: z.string(),
        fullName: z.string().nullable(),
        avatarUrl: z.string().nullable()
      })
    })
  ),
  input: z.object({ timesheetEntryId: z.string().min(1) }),
  permission: { "projects.approvals": "View" },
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

export const getPendingReviewEntries = defineServiceFn({
  publish: "read",
  title: "List an employee's entries in Pending Employee Review",
  description: `Each entry has its latest revision: the change the employee must accept.
Left out, \`employeeId\` is the caller.`,
  output: z.array(
    z.object({
      revision: z
        .object({
          id: z.string(),
          timesheetEntryId: z.string(),
          employeeId: z.string(),
          revisedBy: z.string(),
          revisedAt: z.string(),
          reason: z.string(),
          before: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ]),
          after: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ]),
          reviser: z.object({
            id: z.string(),
            fullName: z.string().nullable(),
            avatarUrl: z.string().nullable()
          })
        })
        .nullable(),
      id: z.string(),
      entryDate: z.string(),
      hours: z.number(),
      projectId: z.string(),
      projectElementId: z.string().nullable(),
      laborCategoryId: z.string(),
      note: z.string().nullable(),
      project: z.object({
        id: z.string(),
        name: z.string(),
        identifier: z.string().nullable()
      }),
      element: z
        .object({
          id: z.string(),
          readableId: z.string(),
          name: z.string()
        })
        .nullable()
    })
  ),
  input: z.object({ employeeId: z.string().min(1).optional() }),
  permission: { "projects.approvals": "View" },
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

export const getTimesheetApprovalCount = defineServiceFn({
  publish: "read",
  title: "Count the Submitted timesheet entries of the company",
  description: "The items waiting in Projects → Approvals.",
  output: z.object({
    count: z.number()
  }),
  input: z.object({}),
  permission: { "projects.approvals": "View" },
  async run(ctx) {
    const result = await service.getTimesheetApprovalCount(
      ctx.asCaller.supabase,
      ctx.company.id
    );
    if (result.error) {
      return ctx.error(
        "internal",
        "Failed to count the timesheet approvals",
        result.error
      );
    }
    return { count: result.count ?? 0 };
  }
});

export const getTimesheetApprovals = defineServiceFn({
  publish: "read",
  title: "List the Submitted timesheet entries, grouped by employee and week",
  description: `Weeks start on Monday. When \`ownerId\` is set, only entries on projects that
user owns are listed.`,
  output: z.array(
    z.object({
      key: z.string(),
      employeeId: z.string(),
      employee: z.object({
        id: z.string(),
        fullName: z.string().nullable(),
        avatarUrl: z.string().nullable()
      }),
      weekStart: z.string(),
      entries: z.array(z.unknown()),
      totalHours: z.number()
    })
  ),
  input: z.object({ ownerId: z.string().min(1).nullable().optional() }),
  permission: { "projects.approvals": "View" },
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
  permission: { "projects.reports": "View" },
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
    try {
      await Promise.all(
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
      );
    } catch (err) {
      logger.error("Failed to send the missing time reminders", {
        companyId: ctx.company.id,
        employeeIds,
        error: err
      });
      return ctx.error("internal", "Failed to send the reminders", err);
    }
    return { sent: chosen.length };
  }
});

export const updateTimesheetRequired = defineServiceFn({
  publish: true,
  title: "Take an employee out of the Missing Time report, or back in",
  description: `Sets \`timesheetRequired\` on the employee's job record, as Exclude and
Include on Projects → Reports → Missing Time do. An employee with it off
gets no missing time notice and is not counted by the close check.
Refuses an employee with no job record.`,
  output: z.object({
    employeeId: z.string(),
    timesheetRequired: z.boolean()
  }),
  input: z.object({
    employeeId: z.string().min(1).describe("The employee's user id."),
    timesheetRequired: z
      .boolean()
      .describe(
        "False takes the employee out of the report; true puts them back."
      )
  }),
  permission: { "projects.reports": "View", "people.employees": "Edit" },
  async run(ctx, { employeeId, timesheetRequired }) {
    try {
      const updated = await service.updateTimesheetRequired(ctx.asSystem.pg, {
        companyId: ctx.company.id,
        employeeId,
        timesheetRequired,
        updatedBy: ctx.auditUserId
      });
      if (!updated) {
        return ctx.error(
          "rule",
          "Set up the person's job before you change this"
        );
      }
    } catch (err) {
      logger.error("Failed to update timesheetRequired", {
        companyId: ctx.company.id,
        employeeId,
        error: err
      });
      return ctx.error("internal", "Failed to update", err);
    }
    return { employeeId, timesheetRequired };
  }
});

export const createProjectExpense = defineServiceFn({
  publish: true,
  title: "Charge a cost to a project element",
  description: `Inserts a project expense entry and posts it (\`post-project-expense\`: Dr
the project account / Cr the employee payable, one Other Direct ledger row). An entry that
does not post is deleted again, so a refusal leaves nothing behind. Budget
control (Government Contracting 5c): a Block budget refuses the charge, a
Warn budget posts it and returns the overrun as \`budgetWarning\`.

Returns The expense entry's \`id\` and the \`budgetWarning\`.`,
  output: z.object({
    id: z.string(),
    budgetWarning: z.string().nullable()
  }),
  input: projectExpenseValidator,
  permission: { "projects.projects": "Edit" },
  async run(ctx, input) {
    const budget = await service.checkProjectBudget(
      ctx.asSystem.pg,
      ctx.asCaller.supabase,
      {
        companyId: ctx.company.id,
        source: "purchase",
        charges: [
          {
            projectId: input.projectId,
            projectElementId: input.projectElementId,
            amount: input.amount
          }
        ]
      }
    );
    if (budget.status === "block") return ctx.error("rule", budget.message);

    const added = await service.addProjectExpense(ctx, input);
    if ("postingError" in added) return ctx.error("rule", added.postingError);
    return {
      id: added.id,
      budgetWarning: budget.status === "warn" ? budget.message : null
    };
  }
});

export const postProjectIssue = defineServiceFn({
  publish: true,
  title: "Issue stock to a project, or return it",
  description: `Runs \`post-project-issue\`: the stock leaves (or re-enters) inventory at its
carrying cost and the offset posts to the project account. Budget control
(Government Contracting 5c): an Issue charges the item's unit cost to the
element, so a Block budget refuses it and a Warn budget posts it and
returns the overrun as \`budgetWarning\`. A Return is never checked.`,
  output: z.object({
    budgetWarning: z.string().nullable(),
    success: z.boolean(),
    itemLedgerId: z.string(),
    journalId: z.string().nullable(),
    cost: z.number(),
    projectLedgerId: z.string().nullable()
  }),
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
      const budget = await service.checkProjectBudget(
        ctx.asSystem.pg,
        ctx.asCaller.supabase,
        {
          companyId: ctx.company.id,
          source: "issue",
          charges: [
            {
              projectId: input.projectId,
              projectElementId: input.projectElementId ?? null,
              amount: input.quantity * Number(cost?.unitCost ?? 0)
            }
          ]
        }
      );
      if (budget.status === "block") return ctx.error("rule", budget.message);
      if (budget.status === "warn") budgetWarning = budget.message;
    }

    const posted = await run(ctx, "post-project-issue", () =>
      service.postProjectIssue(ctx, service.projectIssuePostingInput(input))
    );
    if (posted instanceof CarbonError) return posted;
    return { ...posted, budgetWarning };
  }
});

export const getProjectBillingElements = defineServiceFn({
  publish: "read",
  title: "Get a project's billing elements",
  description: `Lists the billing elements of one project (\`isBilling\`), for a contract
line's billing element. Only a Contract-treatment project has them.`,
  output: z.array(
    z.object({
      id: z.string(),
      readableId: z.string(),
      name: z.string(),
      type: z.enum([
        "Function",
        "Parameter",
        "Requirement",
        "System",
        "Task",
        "Test Case"
      ]),
      project: z.object({
        costTreatment: z.enum([
          "Capitalize",
          "Contract",
          "Expense",
          "Statistical"
        ])
      })
    })
  ),
  input: z.object({ projectId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const getContractBillableItems = defineServiceFn({
  publish: "read",
  title: "Get the billable items of contract billing lines",
  description: `Lists the billable items of contract billing lines, with the ledger row's
posting date and cost type, and the invoice that billed each one. Filter
by contract line, project or status.`,
  output: z
    .array(
      z.object({
        id: z.string(),
        projectId: z.string(),
        projectElementId: z.string().nullable(),
        projectLedgerId: z.string().nullable(),
        customerContractLineId: z.string().nullable(),
        itemId: z.string().nullable(),
        description: z.string(),
        quantity: z.number(),
        unitPrice: z.number(),
        amount: z.number(),
        status: z.enum(["Billed", "On Hold", "Unbilled", "Written Off"]),
        statusReason: z.string().nullable(),
        reversalOfId: z.string().nullable(),
        salesInvoiceLineId: z.string().nullable(),
        voidedSalesInvoiceId: z.string().nullable(),
        createdAt: z.string(),
        ledger: z
          .object({
            postingDate: z.string(),
            costType: z.enum([
              "Burden",
              "Labor",
              "Machine",
              "Material",
              "Material Variance",
              "Other Direct",
              "Outside Processing",
              "Overhead",
              "Payback Variance",
              "Purchased Service"
            ]),
            documentType: z.string(),
            documentId: z.string(),
            employeeId: z.string().nullable(),
            laborCategoryId: z.string().nullable(),
            quantity: z.number().nullable(),
            amount: z.number()
          })
          .nullable(),
        element: z
          .object({
            id: z.string(),
            readableId: z.string(),
            name: z.string()
          })
          .nullable(),
        project: z.object({
          id: z.string(),
          identifier: z.string().nullable(),
          name: z.string()
        }),
        contractLine: z
          .object({
            id: z.string(),
            customerContractId: z.string(),
            billingMethod: z.enum(["Cost Plus", "Fixed", "Time & Materials"]),
            description: z.string().nullable()
          })
          .nullable(),
        invoiceLine: z
          .object({
            invoiceId: z.string()
          })
          .nullable()
      })
    )
    .nullable(),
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
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getContractBillingLines = defineServiceFn({
  publish: "read",
  title: "Get the Time & Materials and Cost Plus contract lines",
  description: `Lists the Time & Materials and Cost Plus contract lines, of one project or
of the company, with their contract, billing element and funding terms.`,
  output: z.array(
    z.object({
      id: z.string(),
      customerContractId: z.string(),
      projectId: z.string().nullable(),
      projectElementId: z.string().nullable(),
      billingMethod: z.enum(["Cost Plus", "Fixed", "Time & Materials"]),
      revenueMethod: z.enum([
        "Daily",
        "Even Period",
        "Percent Complete",
        "Right to Invoice"
      ]),
      description: z.string().nullable(),
      fundedAmount: z.number().nullable(),
      fundedCost: z.number().nullable(),
      ceilingAmount: z.number().nullable(),
      noticePercent: z.number(),
      startDate: z.string(),
      endDate: z.string().nullable(),
      item: z.object({
        name: z.string()
      }),
      contract: z.object({
        id: z.string(),
        customerContractId: z.string(),
        status: z.enum(["Active", "Draft", "Ended"])
      }),
      element: z
        .object({
          readableId: z.string(),
          name: z.string()
        })
        .nullable()
    })
  ),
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

export const updateProjectBillableItems = defineServiceFn({
  publish: true,
  title: "Review contract billable items",
  description: `Reviews contract billable items before they are billed: hold them with a
reason, release a hold, write them off with a reason, or change one item's
unit price (the amount follows; a "No bill rate" hold is released). Billed
and Written Off items are refused. Each change reaches the audit log
("Billable Item").`,
  output: z.array(
    rows.projectBillableItem
      .pick({ id: true })
      .meta({ table: "projectBillableItem" })
  ),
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

export const getPlanningGroups = defineServiceFn({
  publish: "read",
  title: "Get the planning groups",
  description: `Lists the planning groups of the company, with their location, the
exception project and the count of member projects.`,
  output: z
    .array(
      rows.planningGroup
        .extend({
          location: z.object({
            id: z.string(),
            name: z.string()
          }),
          exceptionProject: z
            .object({
              id: z.string(),
              identifier: z.string().nullable(),
              name: z.string()
            })
            .nullable(),
          members: z.array(
            z.object({
              count: z.number()
            })
          )
        })
        .meta({ table: "planningGroup" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "projects.planningGroups": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPlanningGroups(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getPlanningGroup = defineServiceFn({
  publish: "read",
  title: "Get a planning group",
  output: rows.planningGroup
    .extend({
      location: z.object({
        id: z.string(),
        name: z.string()
      }),
      exceptionProject: z
        .object({
          id: z.string(),
          identifier: z.string().nullable(),
          name: z.string()
        })
        .nullable(),
      members: z.array(
        z.object({
          count: z.number()
        })
      )
    })
    .meta({ table: "planningGroup" }),
  input: z.object({ planningGroupId: z.string() }),
  permission: { "projects.planningGroups": "View" },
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

export const getPlanningGroupsList = defineServiceFn({
  publish: "read",
  title: "Get the active planning groups, for a picker",
  description:
    "Lists the active planning groups of the company: id, name and location.",
  output: z.array(
    rows.planningGroup
      .pick({ id: true, name: true, locationId: true })
      .meta({ table: "planningGroup" })
  ),
  input: z.object({}),
  permission: { "projects.planningGroups": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await utils.getPlanningGroupsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getPlanningGroupMembers = defineServiceFn({
  publish: "read",
  title: "Get the member projects of a planning group",
  description: `Membership is shown on the group, so no project can hoard the group's
stock out of sight.`,
  output: z.array(
    z.object({
      id: z.string(),
      identifier: z.string().nullable(),
      name: z.string(),
      planningPriority: z.number(),
      status: z.enum([
        "Closed",
        "Draft",
        "On Hold",
        "Released",
        "Technically Complete"
      ])
    })
  ),
  input: z.object({ planningGroupId: z.string() }),
  permission: { "projects.planningGroups": "View" },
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

export const upsertPlanningGroup = defineServiceFn({
  publish: true,
  title: "Create or update a planning group",
  description: `Planning groups are a commercial feature (PLANNING_GROUPS). Creating needs
Create on Planning Groups, updating (with \`id\`) Edit on Planning Groups;
an API key needs the same level. Refuses a location of another company and
an exception project without project stock.`,
  output: z
    .object({
      id: z.string()
    })
    .meta({ table: "planningGroup" }),
  input: z
    .object({
      id: z
        .string()
        .optional()
        .describe("The group to update. Left out, a new group."),
      name: z.string().trim().min(1, { message: "Name is required" }),
      locationId: z
        .string()
        .min(1, { message: "Location is required" })
        .describe("The location whose stock the group plans."),
      excessRule: z
        .enum(planningGroupExcessRules)
        .describe(
          "Where supply beyond the members' need goes: `Common Stock`, or `Exception Project`."
        ),
      exceptionProjectId: z
        .string()
        .optional()
        .describe(
          "The project that takes the excess, for `Exception Project`. It needs project stock."
        ),
      priorityRule: z
        .enum(planningGroupPriorityRules)
        .describe(
          "Which member is supplied first: `Earliest Need`, or `Project Priority`."
        ),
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
    const refused = service.refuseWithout(ctx, {
      "projects.planningGroups": id ? "Edit" : "Create"
    });
    if (refused) return refused;
    try {
      const result = id
        ? await eeUpsertPlanningGroup(ctx.asCaller.supabase, {
            ...fields,
            id,
            companyId: ctx.company.id,
            updatedBy: ctx.auditUserId
          })
        : await eeUpsertPlanningGroup(ctx.asCaller.supabase, {
            ...fields,
            companyId: ctx.company.id,
            createdBy: ctx.auditUserId
          });
      // A refusal of the ee service carries no code: its message is for the person.
      if (result.error && !result.error.code) {
        return ctx.error("rule", result.error.message);
      }
      return unwrap(ctx, result);
    } catch (err) {
      if (!(err instanceof EntitlementError)) throw err;
      return ctx.error("entitlement", "Upgrade to use planning groups");
    }
  }
});

export const deletePlanningGroup = defineServiceFn({
  publish: "destructive",
  title: "Delete a planning group",
  description: `It refuses while a project is a member, or a purchase order line or job is
made for the group. Deleting is not plan-gated: a company whose plan lapsed
can still clean up.`,
  output: z.object({
    planningGroupId: z.string()
  }),
  input: z.object({ planningGroupId: z.string() }),
  permission: { "projects.planningGroups": "Full" },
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

export const getProjectStockTransfers = defineServiceFn({
  publish: "read",
  title: "Get the project stock transfers",
  description: `Lists the project stock transfers of the company, newest first. With a
project, only the transfers from or to it.`,
  output: z
    .array(
      rows.projectStockTransfer
        .extend({
          fromProject: z
            .object({
              id: z.string(),
              identifier: z.string().nullable(),
              name: z.string()
            })
            .nullable(),
          toProject: z
            .object({
              id: z.string(),
              identifier: z.string().nullable(),
              name: z.string()
            })
            .nullable()
        })
        .meta({ table: "projectStockTransfer" })
    )
    .nullable(),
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
  permission: { "projects.projects": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getProjectStockTransfers(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getProjectStockTransfer = defineServiceFn({
  publish: "read",
  title: "Get a project stock transfer",
  description: "Loads one project stock transfer with its owners.",
  output: rows.projectStockTransfer
    .extend({
      fromProject: z
        .object({
          id: z.string(),
          identifier: z.string().nullable(),
          name: z.string()
        })
        .nullable(),
      toProject: z
        .object({
          id: z.string(),
          identifier: z.string().nullable(),
          name: z.string()
        })
        .nullable()
    })
    .meta({ table: "projectStockTransfer" }),
  input: z.object({ projectStockTransferId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const getProjectStockTransferLines = defineServiceFn({
  publish: "read",
  title: "Get the lines of a project stock transfer",
  description: "Lists the lines of a project stock transfer, oldest first.",
  output: z.array(
    rows.projectStockTransferLine
      .extend({
        storageUnit: z
          .object({
            id: z.string(),
            name: z.string()
          })
          .nullable(),
        trackedEntity: z
          .object({
            id: z.string(),
            readableId: z.string().nullable()
          })
          .nullable()
      })
      .meta({ table: "projectStockTransferLine" })
  ),
  input: z.object({ projectStockTransferId: z.string() }),
  permission: { "projects.projects": "View" },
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

export const upsertProjectStockTransfer = defineServiceFn({
  publish: true,
  title: "Create or update a project stock transfer",
  description: `Creates a Draft project stock transfer with the next readable id, or
updates a Draft one (without \`id\` it creates). A transfer past Draft is
not changed, and its type never changes. A Payback runs from the borrower
back to the lender, at the borrow's location: it takes its owners and
location from the open borrow it settles, on create and on update. Common
stock is the owner \`common\`.`,
  output: rows.projectStockTransfer
    .pick({ id: true })
    .meta({ table: "projectStockTransfer" }),
  input: projectStockTransferValidator,
  permission: { "projects.projects": "Edit" },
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
          return ctx.error(
            "validation",
            "Select an open borrow to pay back",
            borrow.error
          );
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
      return ctx.error(
        "notFound",
        "Failed to load the transfer",
        current.error
      );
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

export const upsertProjectStockTransferLine = defineServiceFn({
  publish: true,
  title: "Add or change a line of a Draft project stock transfer",
  description:
    "Without `id` the line is added. A transfer past Draft is refused.",
  output: rows.projectStockTransferLine
    .pick({ id: true })
    .meta({ table: "projectStockTransferLine" }),
  input: projectStockTransferLineValidator.extend({
    projectStockTransferId: z.string()
  }),
  permission: { "projects.projects": "Edit" },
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

export const deleteProjectStockTransferLine = defineServiceFn({
  publish: "destructive",
  title: "Remove a line from a Draft project stock transfer",
  description: "A transfer past Draft is refused.",
  output: rows.projectStockTransferLine
    .pick({ id: true })
    .meta({ table: "projectStockTransferLine" }),
  input: z.object({ id: z.string(), projectStockTransferId: z.string() }),
  permission: { "projects.projects": "Edit" },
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
  permission: service.postProjectStockTransferPermission,
  async run(ctx, input) {
    return run(ctx, "post-project-stock-transfer", () =>
      service.postProjectStockTransfer(ctx, input)
    );
  }
});

export const updateProjectStockTransferStatus = defineServiceFn({
  publish: true,
  title: "Approve, post or cancel a project stock transfer",
  description: `\`approve\` approves a Draft transfer: it refuses a transfer without lines,
and moves the government-furnished refusal of posting up to approval.
\`post\` posts an Approved transfer (see \`postProjectStockTransfer\`).
\`cancel\` cancels a Draft or Approved one.`,
  output: z.union([
    z.object({
      id: z.string()
    }),
    z.object({
      success: z.boolean(),
      journalId: z.string().nullable()
    }),
    z.null()
  ]),
  input: z.object({
    id: z.string().describe("The project stock transfer."),
    action: z
      .enum(projectStockTransferActions)
      .describe("`approve`, `post` or `cancel`.")
  }),
  permission: { "projects.projects": "Edit" },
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

export const getProjectBorrows = defineServiceFn({
  publish: "read",
  title: "Get the project borrows",
  description: `Lists the borrows of the company, oldest due first. With a project, the
borrows it owes or lent; with statuses, only those.`,
  output: z.array(
    rows.projectBorrow
      .extend({
        borrower: z.object({
          id: z.string(),
          identifier: z.string().nullable(),
          name: z.string()
        }),
        lender: z.object({
          id: z.string(),
          identifier: z.string().nullable(),
          name: z.string()
        })
      })
      .meta({ table: "projectBorrow" })
  ),
  input: z.object({
    projectId: z.string().nullable().optional(),
    status: z.array(z.enum(projectBorrowStatuses)).nullable().optional(),
    locationId: z
      .string()
      .nullable()
      .optional()
      .describe("Only the borrows at this location."),
    dueBefore: z
      .string()
      .nullable()
      .optional()
      .describe(
        "Only the borrows due before this date (`YYYY-MM-DD`): the overdue ones, when it is today."
      )
  }),
  permission: { "projects.projects": "View" },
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

export const getProjectStockOnHand = defineServiceFn({
  publish: "read",
  title: "Get a project's own stock",
  description: `On-hand per item, location, storage unit and lot, from the project's stripe
of the item ledger. Rows that net to zero drop out.`,
  output: z.array(
    z.object({
      quantity: z.number(),
      itemId: z.string(),
      trackedEntityId: z.string().nullable(),
      locationId: z.string().nullable(),
      storageUnitId: z.string().nullable(),
      storageUnitName: z.string().nullable(),
      trackedEntityReadableId: z.string().nullable()
    })
  ),
  input: z.object({ projectId: z.string() }),
  permission: { "projects.projects": "View" },
  async run(ctx, { projectId }) {
    return service.getProjectStockOnHand(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      projectId
    });
  }
});

export const upsertIndirectPool = defineServiceFn({
  publish: true,
  title: "Create or update an indirect pool",
  description: `Government Contracting is a commercial feature: without it the call is
refused. Creating needs Create on Indirect Pools, updating (with \`id\`)
Edit on Indirect Pools; an API key needs the same level. A duplicate name
or sequence is refused with the field's message.

Returns \`id\`, the pool.`,
  output: z
    .object({
      id: z.string()
    })
    .meta({ table: "indirectPool" }),
  input: z
    .object({
      id: z
        .string()
        .optional()
        .describe("The pool to update. Left out, a new pool."),
      name: z.string().min(1, { message: "Name is required" }),
      poolType: z.enum(indirectPoolTypes),
      sequence: z
        .number()
        .int({ message: "Sequence must be a whole number" })
        .min(1, { message: "Sequence must be 1 or more" })
        .describe(
          "The pool's place in the rate cascade, 1 first. Unique in the company."
        ),
      baseType: z.enum(indirectBaseTypes),
      appliedAccountId: z
        .string()
        .optional()
        .describe(
          "The account applied burden credits, when burden is posted as applied burden."
        ),
      appliesToProjects: z
        .boolean()
        .describe(
          "Whether the pool's rate burdens project cost. A Service Center pool cannot."
        ),
      offsetAbsorbedOverhead: z
        .boolean()
        .describe(
          "Overhead pools only: subtract the overhead projects already absorbed from their burden."
        ),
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
    const refused = service.refuseWithout(ctx, {
      "accounting.indirectPools": input.id ? "Edit" : "Create"
    });
    if (refused) return refused;
    try {
      const result = await eeUpsertIndirectPool(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      });
      if (result.error) {
        const fieldErrors = indirectRatesFieldErrors(result.error);
        if (fieldErrors) {
          return ctx.error(
            "conflict",
            Object.values(fieldErrors)[0]!,
            result.error
          );
        }
      }
      return unwrap(ctx, result);
    } catch (err) {
      if (!(err instanceof EntitlementError)) throw err;
      return ctx.error("entitlement", "Upgrade to use indirect rates");
    }
  }
});

export const getIndirectPools = defineServiceFn({
  publish: "read",
  title: "List the indirect pools",
  description: `Every pool of the company, active or not, in sequence order: the pool's
type, base type, applied account and whether it burdens projects.`,
  output: z.array(
    z
      .object({
        active: z.boolean(),
        appliedAccountId: z.string().nullable(),
        appliesToProjects: z.boolean(),
        baseType: z.enum([
          "Direct Labor Dollars",
          "Direct Labor Hours",
          "Direct Material Dollars",
          "Total Cost Input",
          "Total Labor Dollars",
          "Value Added"
        ]),
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        id: z.string(),
        name: z.string(),
        offsetAbsorbedOverhead: z.boolean(),
        poolType: z.enum([
          "Fringe",
          "G&A",
          "Material Handling",
          "Overhead",
          "Service Center"
        ]),
        sequence: z.number(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
      .meta({ table: "indirectPool" })
  ),
  input: z.object({}),
  permission: { "accounting.indirectPools": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await eeGetIndirectPools(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getIndirectPool = defineServiceFn({
  publish: "read",
  title: "Get an indirect pool with its accounts",
  description: `Each account is a Cost or Base account of the pool, with its number, name
and any dimension that narrows it.`,
  output: z.object({
    active: z.boolean(),
    appliedAccountId: z.string().nullable(),
    appliesToProjects: z.boolean(),
    baseType: z.enum([
      "Direct Labor Dollars",
      "Direct Labor Hours",
      "Direct Material Dollars",
      "Total Cost Input",
      "Total Labor Dollars",
      "Value Added"
    ]),
    companyId: z.string(),
    createdAt: z.string(),
    createdBy: z.string(),
    id: z.string(),
    name: z.string(),
    offsetAbsorbedOverhead: z.boolean(),
    poolType: z.enum([
      "Fringe",
      "G&A",
      "Material Handling",
      "Overhead",
      "Service Center"
    ]),
    sequence: z.number(),
    updatedAt: z.string().nullable(),
    updatedBy: z.string().nullable(),
    accounts: z.array(
      z.object({
        accountId: z.string(),
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        dimensionId: z.string().nullable(),
        dimensionValueId: z.string().nullable(),
        id: z.string(),
        indirectPoolId: z.string(),
        role: z.enum(["Base", "Cost"]),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable(),
        account: z.object({
          name: z.string(),
          number: z.string().nullable()
        }),
        dimension: z
          .object({
            name: z.string()
          })
          .nullable()
      })
    )
  }),
  input: z.object({
    id: z
      .string()
      .min(1)
      .describe("The indirect pool. See projects_getIndirectPools.")
  }),
  permission: { "accounting.indirectPools": "View" },
  async run(ctx, { id }) {
    return unwrap(
      ctx,
      await eeGetIndirectPool(ctx.asCaller.supabase, id, ctx.company.id)
    );
  }
});

export const getIndirectRates = defineServiceFn({
  publish: "read",
  title: "List the indirect rates of a fiscal year",
  description: `One row per pool, period and rate type (Provisional, Target, Final, and
Actual from the rate runs). A rate is a fraction: 0.3 is 30 %.`,
  output: z.array(
    z
      .object({
        baseAmount: z.number().nullable(),
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        fiscalYear: z.number(),
        id: z.string(),
        indirectPoolId: z.string(),
        periodNumber: z.number(),
        periodRate: z.number().nullable(),
        poolCost: z.number().nullable(),
        rateType: z.enum(["Actual", "Final", "Provisional", "Target"]),
        unallowableCost: z.number().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable(),
        ytdRate: z.number()
      })
      .meta({ table: "indirectRate" })
  ),
  input: z.object({
    fiscalYear: z.number().int().describe("The fiscal year, for example 2026.")
  }),
  permission: { "accounting.indirectRates": "View" },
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

export const getIndirectRateRuns = defineServiceFn({
  publish: "read",
  title: "List the indirect rate runs",
  description: `Each period run and year-end true-up, newest first, with the start date
of the period it posted into.`,
  output: z.array(
    z.object({
      accountingPeriodId: z.string(),
      billableItemCount: z.number(),
      billingComputedAt: z.string().nullable(),
      burdenComputedAt: z.string().nullable(),
      burdenRateType: z
        .enum(["Actual", "Final", "Provisional", "Target"])
        .nullable(),
      burdenRowCount: z.number(),
      companyId: z.string(),
      createdAt: z.string(),
      createdBy: z.string(),
      error: z.string().nullable(),
      fiscalYear: z.number(),
      id: z.string(),
      periodNumber: z.number(),
      ratesComputedAt: z.string().nullable(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable(),
      accountingPeriod: z.object({
        startDate: z.string()
      })
    })
  ),
  input: z.object({}),
  permission: { "accounting.indirectRates": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await eeGetIndirectRateRuns(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const deleteIndirectPool = defineServiceFn({
  publish: "destructive",
  title: "Delete an indirect pool",
  description: "A pool with rates or burden is refused: deactivate it instead.",
  output: z
    .object({
      id: z.string()
    })
    .meta({ table: "indirectPool" }),
  input: z.object({
    id: z.string().describe("The indirect pool. See projects_getIndirectPools.")
  }),
  permission: { "accounting.indirectPools": "Full" },
  async run(ctx, { id }) {
    // A delete that matches no row would answer success.
    const refused = await refuseUnlessOwned(ctx, "indirectPool", { id });
    if (refused) return refused;
    try {
      const deleted = await eeDeleteIndirectPool(ctx.asCaller.supabase, {
        id,
        companyId: ctx.company.id
      });
      if (deleted.error) {
        // A refusal of the ee service carries no code: its message is for the person.
        if (!("code" in deleted.error) || !deleted.error.code) {
          return ctx.error("rule", deleted.error.message);
        }
        return unwrap(ctx, deleted);
      }
      return { id };
    } catch (err) {
      if (!(err instanceof EntitlementError)) throw err;
      return ctx.error("entitlement", "Upgrade to use indirect rates");
    }
  }
});

export const upsertIndirectPoolAccount = defineServiceFn({
  publish: true,
  title: "Add an account to an indirect pool, as a Cost or Base account",
  description: `A project account cannot be a Base account; one account and dimension
cell is a Cost account of at most one pool.`,
  output: z
    .object({
      id: z.string()
    })
    .meta({ table: "indirectPoolAccount" }),
  input: indirectPoolAccountValidator,
  permission: { "accounting.indirectPools": "Edit" },
  async run(ctx, input) {
    try {
      const result = await eeUpsertIndirectPoolAccount(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      });
      if (result.error) {
        const fieldErrors = indirectRatesFieldErrors(result.error);
        if (fieldErrors) {
          return ctx.error(
            "conflict",
            Object.values(fieldErrors)[0]!,
            result.error
          );
        }
        // A refusal of the ee service carries no code: its message is for the person.
        if (!("code" in result.error) || !result.error.code) {
          return ctx.error("rule", result.error.message);
        }
      }
      return unwrap(ctx, result);
    } catch (err) {
      if (!(err instanceof EntitlementError)) throw err;
      return ctx.error("entitlement", "Upgrade to use indirect rates");
    }
  }
});

export const deleteIndirectPoolAccount = defineServiceFn({
  publish: "destructive",
  title: "Remove an account from an indirect pool",
  output: z
    .object({
      id: z.string()
    })
    .meta({ table: "indirectPoolAccount" }),
  input: z.object({
    id: z.string().describe("The pool account. See projects_getIndirectPool.")
  }),
  permission: { "accounting.indirectPools": "Edit" },
  async run(ctx, { id }) {
    // A delete that matches no row would answer success.
    const refused = await refuseUnlessOwned(ctx, "indirectPoolAccount", { id });
    if (refused) return refused;
    try {
      const deleted = await eeDeleteIndirectPoolAccount(ctx.asCaller.supabase, {
        id,
        companyId: ctx.company.id
      });
      if (deleted.error) return unwrap(ctx, deleted);
      return { id };
    } catch (err) {
      if (!(err instanceof EntitlementError)) throw err;
      return ctx.error("entitlement", "Upgrade to use indirect rates");
    }
  }
});

export const setIndirectRate = defineServiceFn({
  publish: true,
  title:
    "Set an indirect rate of a pool, from a period of a fiscal year onward",
  description: `Actual rates come from the rate run: enter a Provisional, Target or Final
rate. Writes the rate for each period from \`fromPeriod\` to 12.

Returns The ids of the rate rows written.`,
  output: z.object({
    ids: z.array(z.string())
  }),
  input: indirectRateEntryValidator,
  permission: { "accounting.indirectRates": "Edit" },
  async run(ctx, input) {
    try {
      const result = await eeSetIndirectRate(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      });
      // A refusal of the ee service carries no code: its message is for the person.
      if (result.error && (!("code" in result.error) || !result.error.code)) {
        return ctx.error("rule", result.error.message);
      }
      const rates = unwrap(ctx, result);
      if (rates instanceof CarbonError) return rates;
      if (!rates) {
        return ctx.error("internal", "Failed to save the indirect rates");
      }
      // One row per period from `fromPeriod` on; an object, so the tool does
      // not read as a paged list.
      return { ids: rates.map((rate) => rate.id) };
    } catch (err) {
      if (!(err instanceof EntitlementError)) throw err;
      return ctx.error("entitlement", "Upgrade to use indirect rates");
    }
  }
});

export const runIndirectRatePeriod = defineServiceFn({
  publish: true,
  title: "Run the indirect rates of a locked period",
  description:
    "Computes the period's indirect rates, the project burden and its billing.",
  output: z.object({
    accountingPeriodId: z.string(),
    completed: z.boolean()
  }),
  input: z.object({
    accountingPeriodId: z
      .string()
      .min(1, { message: "Choose a locked period" })
      .describe(
        "A Locked accounting period. See accounting_getAccountingPeriods."
      )
  }),
  permission: { "accounting.indirectRates": "Edit" },
  async run(ctx, { accountingPeriodId }) {
    try {
      const result = await eeRunIndirectRatePeriod(
        ctx.asSystem.pg,
        ctx.asCaller.supabase,
        {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          accountingPeriodId
        }
      );
      if (result.error) return ctx.error("rule", result.error.message);
      return { accountingPeriodId, completed: true as const };
    } catch (err) {
      if (!(err instanceof EntitlementError)) throw err;
      return ctx.error("entitlement", "Upgrade to use indirect rates");
    }
  }
});

export const runFinalTrueUp = defineServiceFn({
  publish: true,
  title: "Run the year-end true-up at Final rates",
  description: `The burden catch-up of \`fiscalYear\` at the Final rate of period 12, posted
into the given Locked period, then the burden billing.`,
  output: z.object({
    accountingPeriodId: z.string(),
    fiscalYear: z.number(),
    completed: z.boolean()
  }),
  input: z.object({
    fiscalYear: z
      .number()
      .int({ message: "Choose a fiscal year" })
      .describe("The fiscal year to true up, for example 2026."),
    accountingPeriodId: z
      .string()
      .min(1, { message: "Choose a locked period" })
      .describe(
        "A Locked accounting period the catch-up posts into. See accounting_getAccountingPeriods."
      )
  }),
  permission: { "accounting.indirectRates": "Edit" },
  async run(ctx, { fiscalYear, accountingPeriodId }) {
    try {
      const result = await eeRunFinalTrueUp(
        ctx.asSystem.pg,
        ctx.asCaller.supabase,
        {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          fiscalYear,
          accountingPeriodId
        }
      );
      if (result.error) return ctx.error("rule", result.error.message);
      return { accountingPeriodId, fiscalYear, completed: true as const };
    } catch (err) {
      if (!(err instanceof EntitlementError)) throw err;
      return ctx.error("entitlement", "Upgrade to use indirect rates");
    }
  }
});
