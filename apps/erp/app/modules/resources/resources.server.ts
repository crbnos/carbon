// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  ConflictRefusal,
  ForbiddenRefusal,
  InternalFailure,
  isServiceError,
  NotFoundRefusal,
  refusal,
  RuleRefusal,
  type ServiceError,
  ValidationRefusal
} from "@carbon/api/refusal";
import { defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, unwrap } from "@carbon/api/service-tools.server";
import type { Database, Json } from "@carbon/database";
import { classify } from "@carbon/database/database-error";
import { maintenanceDispatchStatus } from "@carbon/database/lifecycle";
import { Result } from "@carbon/database/postgrest";
import { isUnsafeStoragePath, storage } from "@carbon/files";
import { trigger } from "@carbon/jobs";
import { postSuggestionToCarbonSlack } from "@carbon/lib/slack.server";
import { getLogger } from "@carbon/logger";
import { NotificationEvent } from "@carbon/notifications";
import { datetime } from "@carbon/utils/datetime";
import { NOT_APPLIED_CODE } from "@carbon/utils/error-reason";
import { unchecked } from "@carbon/utils/object";
import { requireAffected } from "@carbon/utils/require-affected";
import { parseAbsolute } from "@internationalized/date";
import { z } from "zod";
import { zfd } from "zod-form-data";
import { notifyScheduleInputsChanged } from "~/modules/production/production.service";
import { getCompany } from "~/modules/settings/settings.service";
import { optionalTiptapDoc } from "~/modules/shared/shared.models";
import {
  invalidateLocationTimeZone,
  refuseUnlessOwned
} from "~/modules/shared/shared.service";
import * as inventoryPostings from "../inventory/inventory.service";
import { invokePosting } from "../shared/shared.service";
import {
  abilityValidator,
  employeeAbilityCellValidator,
  getYouTubeVideoId,
  isMaintenanceDispatchLocked,
  isValidTrainingGuideKey,
  locationValidator,
  maintenanceDispatchEventValidator,
  maintenanceDispatchStatuses,
  maintenanceDispatchValidator,
  maintenanceFailureModeType,
  maintenanceScheduleValidator,
  processValidator,
  trainingAssignmentValidator,
  trainingGuideKeyPrefix,
  workCenterValidator,
  youTubeWatchUrl
} from "./resources.models";
import * as service from "./resources.service";

const logger = getLogger("erp", "resources");

/** The `custom-*` fields of a form, by field id (`setCustomFields`). */
const customFieldsInput = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
  .optional();

// ---------------------------------------------------------------------------
// Abilities
// ---------------------------------------------------------------------------

/**
 * Create the ability for a process.
 *
 * @remarks
 * An ability IS a process's qualification: the process must be this
 * company's, and creating its ability turns `requiresAbility` on for it. The
 * ability is found or created (`ensureProcessAbility`), so a process never
 * gets two. The scheduler is told, because the gate changes the operator pool
 * of every job on the process.
 *
 * @mcp
 */
export const createAbility = defineServiceFn({
  input: abilityValidator,
  permission: { "resources.abilities": "Create" },

  async run(ctx, { processId, recertifyEveryDays }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    // Resources → Processes owns the process: its gate is turned on as the
    // system, after this page's permission, for this company's process only.
    const gated = await ctx.asSystem.supabase
      .from("process")
      .update({ requiresAbility: true, updatedBy: ctx.auditUserId })
      .eq("id", processId)
      .eq("companyId", companyId)
      .select("id");
    if (gated.error) {
      return new InternalFailure({
        message: "Failed to create ability",
        cause: gated.error
      });
    }
    if (gated.data.length === 0) {
      return new NotFoundRefusal({ message: "Process not found" });
    }

    const ability = await service.ensureProcessAbility(client, {
      processId,
      companyId,
      userId: ctx.auditUserId,
      recertifyEveryDays: recertifyEveryDays ?? null
    });
    if (ability.error || !ability.data) {
      return new InternalFailure({
        message: "Failed to create ability",
        cause: ability.error
      });
    }

    await notifyScheduleInputsChanged(
      companyId,
      "ability",
      "Ability created",
      ability.data.id
    );
    return { id: ability.data.id };
  }
});

/**
 * Deactivate an ability so its process no longer requires it.
 *
 * @remarks
 * A soft delete: requirement tables still reference the ability. Deactivating
 * it un-gates any process that required it, so the scheduler is told.
 *
 * @mcp
 */
export const deactivateAbility = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: { "resources.abilities": "Full" },

  async run(ctx, { id }) {
    const deactivated = await service.deleteAbility(
      ctx.asCaller.supabase,
      id,
      false
    );
    if (deactivated.error) {
      return new InternalFailure({
        message: "Failed to deactivate ability",
        cause: deactivated.error
      });
    }

    await notifyScheduleInputsChanged(
      ctx.company.id,
      "ability",
      "Ability deactivated",
      id
    );
    return { id };
  }
});
/**
 * Qualify an employee for an ability.
 *
 * @remarks
 * The ability must be this company's. Without an explicit `expiresAt`, the
 * expiry is the last training date plus the ability's recertification period
 * (none when the ability never expires). An employee already qualified keeps
 * one row, with these dates. The scheduler is told: the operator pool of the
 * ability's process changes.
 *
 * @mcp
 */
export const addEmployeeAbility = defineServiceFn({
  input: employeeAbilityCellValidator,
  permission: { "resources.abilities": "Edit" },

  async run(ctx, input) {
    return service.saveEmployeeAbility(ctx, input, {
      failure: "Failed to add employee to ability",
      reason: "Operator qualification added"
    });
  }
});

/**
 * Update an employee's qualification for an ability.
 *
 * @remarks
 * The same write as `addEmployeeAbility`: the ability must be this company's,
 * and a blank `expiresAt` is worked out from the last training date and the
 * ability's recertification period. The scheduler is told.
 *
 * @mcp
 */
export const updateEmployeeAbility = defineServiceFn({
  input: employeeAbilityCellValidator,
  permission: { "resources.abilities": "Edit" },

  async run(ctx, input) {
    return service.saveEmployeeAbility(ctx, input, {
      failure: "Failed to update employee ability",
      reason: "Operator qualification updated"
    });
  }
});

/**
 * Remove an employee from an ability.
 *
 * @remarks
 * A hard delete of the qualification row, which must belong to `abilityId`.
 * The employee can be added again later. The scheduler is told.
 *
 * @mcp destructive
 */
export const removeEmployeeAbility = defineServiceFn({
  input: z.object({ abilityId: z.string(), employeeAbilityId: z.string() }),
  permission: { "resources.abilities": "Edit" },

  async run(ctx, { abilityId, employeeAbilityId }) {
    const removed = await requireAffected(
      ctx.asCaller.supabase
        .from("employeeAbility")
        .delete()
        .eq("id", employeeAbilityId)
        .eq("abilityId", abilityId)
        .eq("companyId", ctx.company.id)
        .select("id")
    );
    if (removed.error) {
      return new InternalFailure({
        message: "Failed to remove employee from ability",
        cause: removed.error
      });
    }

    await notifyScheduleInputsChanged(
      ctx.company.id,
      "ability",
      "Operator qualification removed",
      abilityId
    );
    return { id: employeeAbilityId };
  }
});

// ---------------------------------------------------------------------------
// Locations
// ---------------------------------------------------------------------------

/**
 * Create a location and return its id.
 *
 * @remarks
 * Saves the location's name, address and time zone. A new location without
 * `planningTimeFenceDays` has no time fence (0).
 *
 * @mcp
 */
export const createLocation = defineServiceFn({
  input: locationValidator.safeExtend({ customFields: customFieldsInput }),
  permission: { "resources.locations": "Create" },

  async run(ctx, { id: _id, ...location }) {
    // a location created with no time fence has none (0)
    const insert = await service.upsertLocation(ctx.asCaller.supabase, {
      ...location,
      companyId: ctx.company.id,
      createdBy: ctx.auditUserId
    });
    if (insert.error || !insert.data) {
      return new InternalFailure({
        message: "Failed to create location.",
        cause: insert.error
      });
    }
    return { id: insert.data.id };
  }
});

/**
 * Change a location's name, address, time zone or time fence.
 *
 * @remarks
 * Changes the location with `id`; refused when none has that id. A
 * `planningTimeFenceDays` left out keeps the stored fence. The location's
 * timezone may change, so its cached timezone is dropped, and a new timezone
 * re-plans the schedule: shifts are local times.
 *
 * @mcp
 */
export const updateLocation = defineServiceFn({
  input: locationValidator.safeExtend({
    id: z.string(),
    customFields: customFieldsInput
  }),
  // The route gated on create; the write runs under the update policy.
  permission: { "resources.locations": "Edit" },

  async run(ctx, { id, ...location }) {
    const previous = await ctx.asCaller.supabase
      .from("location")
      .select("timezone")
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (previous.error) {
      return new InternalFailure({
        message: "Failed to update location.",
        cause: previous.error
      });
    }
    // A caller that sends no time fence (the API, MCP) leaves it as it is.
    const update = await service.upsertLocation(ctx.asCaller.supabase, {
      id,
      ...location,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId
    });
    if (update.error?.code === NOT_APPLIED_CODE) {
      return new NotFoundRefusal({
        message: "The location could not be found"
      });
    }
    if (update.error) {
      return new InternalFailure({
        message: "Failed to update location.",
        cause: update.error
      });
    }

    await invalidateLocationTimeZone(id, ctx.company.id);
    if (
      previous.data !== null &&
      previous.data.timezone !== location.timezone
    ) {
      await notifyScheduleInputsChanged(
        ctx.company.id,
        "location",
        "Location timezone changed",
        id
      );
    }
    return { id };
  }
});

// ---------------------------------------------------------------------------
// Processes
// ---------------------------------------------------------------------------

const processInput = processValidator.safeExtend({
  customFields: customFieldsInput
});

/**
 * Create a process and link its work centers.
 *
 * @remarks
 * Saves the process and links its work centers. When `requiresAbility` is on,
 * the process's ability is created; if that fails, `requiresAbility` is turned
 * off again, so no process gates scheduling on a qualification nobody can
 * hold.
 *
 * @mcp
 */
export const createProcess = defineServiceFn({
  input: processInput,
  permission: { "resources.processes": "Create" },

  async run(ctx, { id: _id, ...process }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const taken = await service.findProcessNamed(
      client,
      companyId,
      process.name
    );
    if (taken.error) {
      return new InternalFailure({
        message: "Failed to create process.",
        cause: taken.error
      });
    }
    if (taken.data) {
      return new ConflictRefusal({
        message: service.processNameTakenMessage(
          process.name,
          taken.data.active
        )
      });
    }
    const insert = await service.insertProcess(client, ctx.asSystem.supabase, {
      ...process,
      companyId,
      createdBy: ctx.auditUserId
    });
    // A duplicate: another request created the same name since the check above.
    if (classify(insert.error)?.kind === "duplicate") {
      return new ConflictRefusal({
        message: service.processNameTakenMessage(process.name)
      });
    }
    if (insert.error || !insert.data?.id) {
      return new InternalFailure({
        message: "Failed to create process.",
        cause: insert.error
      });
    }
    const id = insert.data.id;

    if (process.requiresAbility) {
      // Resources → Abilities owns the ability: written as the system, for
      // the process just created.
      const ability = await service.ensureProcessAbility(
        ctx.asSystem.supabase,
        {
          processId: id,
          companyId,
          userId: ctx.auditUserId
        }
      );
      if (ability.error) {
        // A Create-level caller cannot update the process it made.
        await ctx.asSystem.supabase
          .from("process")
          .update({ requiresAbility: false })
          .eq("id", id)
          .eq("companyId", companyId);
        return new InternalFailure({
          message: "Failed to create process ability.",
          cause: ability.error
        });
      }
    }
    return { id };
  }
});

/**
 * Save a process and replace its work centers.
 *
 * @remarks
 * Saves the process and replaces its work centers. Turning `requiresAbility`
 * on creates the process's ability; if that fails, `requiresAbility` goes back
 * to what it was. When `requiresAbility` changes, the scheduler is told, by
 * the process's ability when there is one, else company-wide.
 *
 * @mcp
 */
export const updateProcess = defineServiceFn({
  input: processInput.safeExtend({ id: z.string() }),
  // The route gated on create and wrote under the caller's policies: the
  // process update, and the delete and insert of its work centers, which
  // now run on the system connection.
  permission: { "resources.processes": "Full" },

  async run(ctx, { id, ...process }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const existing = await client
      .from("process")
      .select("requiresAbility")
      .eq("id", id)
      .eq("companyId", companyId)
      .maybeSingle();
    if (existing.error) {
      return new InternalFailure({
        message: "Failed to update process.",
        cause: existing.error
      });
    }
    if (!existing.data)
      return new NotFoundRefusal({ message: "Process not found" });
    const previouslyRequiredAbility = existing.data.requiresAbility ?? false;

    const taken = await service.findProcessNamed(
      client,
      companyId,
      process.name,
      id
    );
    if (taken.error) {
      return new InternalFailure({
        message: "Failed to update process.",
        cause: taken.error
      });
    }
    if (taken.data) {
      return new ConflictRefusal({
        message: service.processNameTakenMessage(
          process.name,
          taken.data.active
        )
      });
    }

    const update = await service.updateProcess(ctx.asSystem.pg, {
      id,
      ...process,
      companyId,
      updatedBy: ctx.auditUserId
    });
    // A duplicate: another request took the name since the check above.
    if (classify(update)?.kind === "duplicate") {
      return new ConflictRefusal({
        message: service.processNameTakenMessage(process.name)
      });
    }
    if (update.error) {
      return new InternalFailure({
        message: "Failed to update process.",
        cause: update.error
      });
    }

    let abilityId: string | undefined;
    if (process.requiresAbility) {
      // Resources → Abilities owns the ability: written as the system, for
      // this company's process (read above).
      const ability = await service.ensureProcessAbility(
        ctx.asSystem.supabase,
        {
          processId: id,
          companyId,
          userId: ctx.auditUserId
        }
      );
      if (ability.error) {
        await client
          .from("process")
          .update({ requiresAbility: previouslyRequiredAbility })
          .eq("id", id)
          .eq("companyId", companyId);
        return new InternalFailure({
          message: "Failed to create process ability.",
          cause: ability.error
        });
      }
      abilityId = ability.data?.id;
    } else if (previouslyRequiredAbility) {
      const ability = await client
        .from("ability")
        .select("id")
        .eq("processId", id)
        .eq("companyId", companyId)
        .maybeSingle();
      abilityId = ability.data?.id;
    }

    const requiresAbility = process.requiresAbility ?? false;
    if (requiresAbility !== previouslyRequiredAbility) {
      // The gate changes for every job with an unfinished operation on this
      // process. Scope the notice to the ability when it resolves; otherwise
      // mark company-wide, so the notice never silently does nothing.
      const reason = requiresAbility
        ? `Process "${process.name}" now requires an ability`
        : `Process "${process.name}" no longer requires an ability`;
      if (abilityId) {
        await notifyScheduleInputsChanged(
          companyId,
          "ability",
          reason,
          abilityId
        );
      } else {
        await notifyScheduleInputsChanged(companyId, "reorder", reason);
      }
    }
    return { id };
  }
});

// ---------------------------------------------------------------------------
// Work centers
// ---------------------------------------------------------------------------

const workCenterInput = workCenterValidator.safeExtend({
  customFields: customFieldsInput
});

/**
 * Create a work center with its processes and shifts.
 *
 * @remarks
 * Saves the work center with its processes and shifts, then tells the
 * scheduler: its hours are new capacity.
 * `oneJobAtATime` makes the shop floor refuse a Machine start while another
 * job's machine time runs on it.
 *
 * @mcp
 */
export const createWorkCenter = defineServiceFn({
  input: workCenterInput,
  // The route gated on update; the inserts run under the create policy.
  permission: { "resources.workCenters": "Edit" },

  async run(ctx, { id: _id, ...workCenter }) {
    const insert = await service.upsertWorkCenter(ctx.asCaller.supabase, {
      ...workCenter,
      companyId: ctx.company.id,
      createdBy: ctx.auditUserId
    });
    if (insert.error || !insert.data?.id) {
      return new InternalFailure({
        message: "Failed to create work center",
        cause: insert.error
      });
    }

    await notifyScheduleInputsChanged(
      ctx.company.id,
      "work-center",
      "Work center hours changed",
      insert.data.id
    );
    return { id: insert.data.id };
  }
});

/**
 * Change a work center and replace its processes and shifts.
 *
 * @remarks
 * Saves the work center and replaces its processes and shifts, then tells
 * the scheduler: its hours may have changed.
 * `oneJobAtATime` makes the shop floor refuse a Machine start while another
 * job's machine time runs on it.
 *
 * @mcp
 */
export const updateWorkCenter = defineServiceFn({
  input: workCenterInput.safeExtend({ id: z.string() }),
  permission: { "resources.workCenters": "Edit" },

  async run(ctx, { id, ...workCenter }) {
    const update = await service.upsertWorkCenter(ctx.asCaller.supabase, {
      id,
      ...workCenter,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return new InternalFailure({
        message: "Failed to update work center",
        cause: update.error
      });
    }

    await notifyScheduleInputsChanged(
      ctx.company.id,
      "work-center",
      "Work center hours changed",
      id
    );
    return { id };
  }
});

/**
 * Put a deactivated work center back on the schedule.
 *
 * @remarks
 * Its hours return to the schedule, so the scheduler is told.
 *
 * @mcp
 */
export const reactivateWorkCenter = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: { "resources.workCenters": "Full" },

  async run(ctx, { id }) {
    const activated = await service.activateWorkCenter(
      ctx.asCaller.supabase,
      id
    );
    if (activated.error) {
      return new InternalFailure({
        message: "Failed to activate work center",
        cause: activated.error
      });
    }

    await notifyScheduleInputsChanged(
      ctx.company.id,
      "work-center",
      "Work center reactivated",
      id
    );
    return { id };
  }
});

/**
 * Take a work center off the schedule without deleting it.
 *
 * @remarks
 * A soft delete (`active: false`): job operations and schedules still
 * reference it. Its hours leave the schedule, so the scheduler is told.
 *
 * @mcp
 */
export const deactivateWorkCenter = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: { "resources.workCenters": "Full" },

  async run(ctx, { id }) {
    const deactivated = await service.deactivateWorkCenter(
      ctx.asCaller.supabase,
      id
    );
    if (deactivated.error) {
      return new InternalFailure({
        message:
          deactivated.error.details || "Failed to deactivate work center",
        cause: deactivated.error
      });
    }

    await notifyScheduleInputsChanged(
      ctx.company.id,
      "work-center",
      "Work center deactivated",
      id
    );
    return { id };
  }
});

/**
 * Delete a work center that nothing references.
 *
 * @remarks
 * Refused while anything references it: operations on a method, quote or
 * job, production events, maintenance, lineside storage units, fixed assets
 * or machine devices. Deactivate it instead. Its process links, shifts and
 * rule assignments go with it, and the scheduler is told.
 *
 * @mcp destructive
 */
export const deleteWorkCenter = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: { "resources.workCenters": "Full" },

  async run(ctx, { id }) {
    const result = await ctx.transaction(async (tx) => {
      const deleted = await service.deleteWorkCenter(tx.asSystem.pg, {
        id,
        companyId: ctx.company.id
      });
      if (!deleted.found)
        return new NotFoundRefusal({ message: "Work center not found" });
      if (!deleted.deleted) {
        return new ConflictRefusal({
          message: service.referencedRefusal("work center", deleted.references)
        });
      }
      return { id };
    });
    if (result.isErr()) return result.error;

    await notifyScheduleInputsChanged(
      ctx.company.id,
      "work-center",
      "Work center deleted",
      id
    );
    return { id };
  }
});

/**
 * What references a work center: the rows that block deleting it.
 */
export const getWorkCenterReferences = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: { "resources.workCenters": "View" },

  async run(ctx, { id }) {
    return service.getWorkCenterReferences(ctx.asSystem.pg, {
      id,
      companyId: ctx.company.id
    });
  }
});

// ---------------------------------------------------------------------------
// Maintenance schedules
// ---------------------------------------------------------------------------

/**
 * Create a preventive maintenance schedule and generate its dispatches.
 *
 * @remarks
 * Then generates its dispatches and next due date now, so it shows on the
 * maintenance displays without waiting for the nightly run.
 *
 * @mcp
 */
export const createMaintenanceSchedule = defineServiceFn({
  input: maintenanceScheduleValidator,
  permission: { "resources.schedules": "Create" },

  async run(ctx, { id: _id, ...schedule }) {
    const insert = await service.upsertMaintenanceSchedule(
      ctx.asCaller.supabase,
      {
        ...schedule,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      }
    );
    if (insert.error || !insert.data?.id) {
      return new InternalFailure({
        message: "Failed to create maintenance schedule",
        cause: insert.error
      });
    }

    await trigger("generate-maintenance", {
      companyId: ctx.company.id,
      scheduleId: insert.data.id
    });
    return { id: insert.data.id };
  }
});

/**
 * Change a preventive maintenance schedule and regenerate its dispatches.
 *
 * @remarks
 * Then generates its dispatches again, so a change of frequency, active or
 * day of week shows on the maintenance displays without waiting for the
 * nightly run.
 *
 * @mcp
 */
export const updateMaintenanceSchedule = defineServiceFn({
  input: maintenanceScheduleValidator.safeExtend({ id: z.string() }),
  permission: { "resources.schedules": "Edit" },

  async run(ctx, { id, ...schedule }) {
    const update = await service.upsertMaintenanceSchedule(
      ctx.asCaller.supabase,
      {
        id,
        ...schedule,
        updatedBy: ctx.auditUserId
      }
    );
    if (update.error) {
      return new InternalFailure({
        message: "Failed to update maintenance schedule",
        cause: update.error
      });
    }

    await trigger("generate-maintenance", {
      companyId: ctx.company.id,
      scheduleId: id
    });
    return { id };
  }
});

// ---------------------------------------------------------------------------
// Maintenance dispatches
// ---------------------------------------------------------------------------
/**
 * Create a maintenance dispatch under the next dispatch number.
 *
 * @remarks
 * Takes the next dispatch number. `content` is the notes document as JSON. A
 * dispatch that takes its work center offline removes hours from the
 * schedule, so the scheduler is told.
 *
 * @mcp
 */
export const createMaintenanceDispatch = defineServiceFn({
  input: maintenanceDispatchValidator.extend({
    content: optionalTiptapDoc
  }),
  permission: { "resources.dispatches": "Create" },

  async run(ctx, input) {
    const content: NonNullable<Json> | undefined = input.content ?? undefined;

    const result = await service.insertMaintenanceDispatch(
      ctx.asCaller.supabase,
      {
        status: input.status,
        priority: input.priority,
        severity: input.severity || undefined,
        source: input.source || undefined,
        oeeImpact: input.oeeImpact || undefined,
        workCenterId: input.workCenterId || undefined,
        locationId: input.locationId,
        assignee: input.assignee || undefined,
        suspectedFailureModeId: input.suspectedFailureModeId || undefined,
        plannedStartTime: input.plannedStartTime || undefined,
        plannedEndTime: input.plannedEndTime || undefined,
        takesWorkCenterOffline: input.takesWorkCenterOffline,
        content,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      }
    );
    if (result.error || !result.data) {
      return new InternalFailure({
        message: "Failed to create maintenance dispatch",
        cause: result.error
      });
    }

    if (input.takesWorkCenterOffline && input.workCenterId) {
      await notifyScheduleInputsChanged(
        ctx.company.id,
        "work-center",
        "Machine downtime changed",
        input.workCenterId
      );
    }
    return result.data;
  }
});

const dispatchValueFields = [
  "priority",
  "severity",
  "source",
  "status",
  "oeeImpact",
  "suspectedFailureModeId",
  "actualFailureModeId",
  "procedureId",
  "workCenterId"
] as const;

const dispatchTimeFields = [
  "plannedStartTime",
  "plannedEndTime",
  "actualStartTime",
  "actualEndTime"
] as const;

// Field changes that can move a work center's downtime window.
const scheduleAffectingFields = new Set<string>([
  "status",
  "oeeImpact",
  "workCenterId",
  ...dispatchTimeFields
]);

/**
 * Set one field on one or more maintenance dispatches.
 *
 * @remarks
 * Refused when any of the dispatches is Completed or Cancelled. An empty
 * value clears the field. Setting the status to In Progress stamps the actual
 * start, and to Completed the actual end. A change to the status, OEE impact,
 * work center or timing of a dispatch that takes its work center offline moves
 * the downtime window, so the scheduler is told for each such work center.
 * Completing closes every open timecard, so their labor is posted; when that
 * fails, the field is still set and `warning` says so.
 *
 * @mcp
 */
export const updateMaintenanceDispatchField = defineServiceFn({
  input: z.object({
    ids: zfd.repeatableOfType(z.string().min(1)),
    field: z.enum([...dispatchValueFields, ...dispatchTimeFields]),
    value: z.string().nullish()
  }),
  permission: { "resources.dispatches": "Edit" },

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const dispatches = await client
      .from("maintenanceDispatch")
      .select("id, status, takesWorkCenterOffline, workCenterId")
      .in("id", ids)
      .eq("companyId", companyId);
    if (dispatches.error) {
      return new InternalFailure({
        message: "Failed to update maintenance dispatch(es)",
        cause: dispatches.error
      });
    }
    if (dispatches.data.some((d) => isMaintenanceDispatchLocked(d.status))) {
      return new RuleRefusal({ message: service.DISPATCH_LOCKED });
    }

    const now = datetime.timestamp();
    const isTime = (dispatchTimeFields as readonly string[]).includes(field);
    let fieldValue = value || null;
    if (isTime && fieldValue) {
      const time = fieldValue;
      const parsed = Result.try({
        try: () => parseAbsolute(time, "UTC").toAbsoluteString(),
        catch: (error) => error
      });
      if (parsed.isErr()) {
        return new ValidationRefusal({
          message: "A time must be an ISO 8601 instant with an offset"
        });
      }
      fieldValue = parsed.value;
    }
    const update: Record<string, string | null> = {
      [field]: fieldValue,
      updatedBy: ctx.auditUserId,
      updatedAt: now
    };
    if (field === "status" && value === "In Progress") {
      update.actualStartTime = now;
    } else if (field === "status" && value === "Completed") {
      update.actualEndTime = now;
    }

    let write = client
      .from("maintenanceDispatch")
      .update(unchecked(update))
      .in("id", ids)
      .eq("companyId", companyId);
    if (field === "status") {
      write = write.in(
        "status",
        maintenanceDispatchStatus.from(
          fieldValue as Database["public"]["Enums"]["maintenanceDispatchStatus"]
        )
      );
    }
    const updated = await write;
    if (updated.error) {
      return new InternalFailure({
        message: "Failed to update maintenance dispatch(es)",
        cause: updated.error
      });
    }

    if (scheduleAffectingFields.has(field)) {
      // A dispatch moved to another work center takes that one down now too.
      await service.notifyDispatchDowntimeChanged(
        client,
        companyId,
        dispatches.data,
        field === "workCenterId" && fieldValue ? [fieldValue] : []
      );
    }

    let warning: string | null = null;
    if (field === "status" && value === "Completed") {
      const postingError = await service.postMaintenanceLabor(
        ctx,
        dispatches.data.map((d) => d.id)
      );
      if (postingError) {
        warning = `Updated, but labor cost did not post: ${postingError}`;
      }
    }
    return { ids, warning };
  }
});

/**
 * Set a maintenance dispatch's status.
 *
 * @remarks
 * Any status the dispatch can move to: a Completed or Cancelled one
 * reopens to Open. In Progress stamps the actual start; Completed and Cancelled clear the
 * assignee; any other status clears the actual end, since the work has not
 * ended (a stale end would let the scheduler book the machine of a reopened
 * dispatch). Completing closes every open timecard, so their labor is posted;
 * when that fails, the status is still set and `warning` says so.
 *
 * @mcp
 */
export const setMaintenanceDispatchStatus = defineServiceFn({
  input: z.object({
    dispatchId: z.string(),
    status: z.enum(maintenanceDispatchStatus.states)
  }),
  permission: { "resources.dispatches": "Edit" },

  async run(ctx, { dispatchId, status }) {
    const update = await ctx.asCaller.supabase
      .from("maintenanceDispatch")
      .update({
        status,
        assignee: ["Completed", "Cancelled"].includes(status)
          ? null
          : undefined,
        actualStartTime:
          status === "In Progress" ? datetime.timestamp() : undefined,
        actualEndTime: ["Completed", "Cancelled"].includes(status)
          ? undefined
          : null,
        updatedBy: ctx.auditUserId
      })
      .eq("id", dispatchId)
      .eq("companyId", ctx.company.id)
      .in("status", maintenanceDispatchStatus.from(status))
      .select("id, takesWorkCenterOffline, workCenterId");
    if (update.error) {
      return new InternalFailure({
        message: "Failed to update dispatch status",
        cause: update.error
      });
    }
    if (update.data.length === 0) {
      const current = await ctx.asCaller.supabase
        .from("maintenanceDispatch")
        .select("status")
        .eq("id", dispatchId)
        .eq("companyId", ctx.company.id)
        .maybeSingle();
      if (current.error) {
        return new InternalFailure({
          message: "Failed to read the dispatch",
          cause: current.error
        });
      }
      if (!current.data)
        return new NotFoundRefusal({ message: "Dispatch not found" });
      return new RuleRefusal({
        message: maintenanceDispatchStatus.refusal(current.data.status, status)
      });
    }

    // The status decides whether an offline dispatch still holds its machine.
    await service.notifyDispatchDowntimeChanged(
      ctx.asCaller.supabase,
      ctx.company.id,
      update.data
    );

    const postingError =
      status === "Completed"
        ? await service.postMaintenanceLabor(ctx, [dispatchId])
        : null;
    return {
      id: dispatchId,
      warning: postingError
        ? "Updated dispatch status, but its labor cost did not post"
        : null
    };
  }
});

/**
 * Add a timecard to a maintenance dispatch.
 *
 * @remarks
 * Refused when the dispatch is Completed or Cancelled. Then the dispatch's
 * labor is posted; when that fails, the timecard is still added and `warning`
 * says so.
 *
 * @mcp
 */
export const createMaintenanceEvent = defineServiceFn({
  input: maintenanceDispatchEventValidator,
  permission: { "resources.dispatches": "Edit" },

  async run(ctx, { id: _id, maintenanceDispatchId, endTime, notes, ...event }) {
    const dispatch = await service.editableDispatch(ctx, maintenanceDispatchId);
    if (isServiceError(dispatch)) return dispatch;
    const refused = await service.refuseForeignTimecard(ctx, event);
    if (refused) return refused;

    const insert = await service.upsertMaintenanceDispatchEvent(
      ctx.asCaller.supabase,
      {
        ...event,
        maintenanceDispatchId,
        endTime: endTime ?? undefined,
        notes: notes ?? undefined,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      }
    );
    if (insert.error || !insert.data) {
      return new InternalFailure({
        message: "Failed to add timecard",
        cause: insert.error
      });
    }

    const postingError = await service.postMaintenanceLabor(ctx, [
      maintenanceDispatchId
    ]);
    return {
      id: insert.data.id,
      warning: postingError
        ? "Timecard added, but its labor cost did not post"
        : null
    };
  }
});

/**
 * Update a timecard of a maintenance dispatch.
 *
 * @remarks
 * The timecard must be the dispatch's, and the dispatch not Completed or
 * Cancelled. Then the dispatch's labor is posted again; when that fails, the
 * timecard is still updated and `warning` says so.
 *
 * @mcp
 */
export const updateMaintenanceEvent = defineServiceFn({
  input: maintenanceDispatchEventValidator.safeExtend({ id: z.string() }),
  permission: { "resources.dispatches": "Edit" },

  async run(ctx, { id, maintenanceDispatchId, ...event }) {
    const dispatch = await service.editableDispatch(ctx, maintenanceDispatchId);
    if (isServiceError(dispatch)) return dispatch;
    const refused = await service.refuseForeignTimecard(ctx, event);
    if (refused) return refused;

    const update = await ctx.asCaller.supabase
      .from("maintenanceDispatchEvent")
      .update({
        employeeId: event.employeeId,
        workCenterId: event.workCenterId,
        startTime: event.startTime,
        endTime: event.endTime ?? null,
        notes: event.notes ?? null,
        updatedBy: ctx.auditUserId
      })
      .eq("id", id)
      .eq("maintenanceDispatchId", maintenanceDispatchId)
      .eq("companyId", ctx.company.id)
      .select("id");
    if (update.error) {
      return new InternalFailure({
        message: "Failed to update timecard",
        cause: update.error
      });
    }
    if (update.data.length === 0) {
      return new NotFoundRefusal({ message: "Timecard not found" });
    }

    const postingError = await service.postMaintenanceLabor(ctx, [
      maintenanceDispatchId
    ]);
    return {
      id,
      warning: postingError
        ? "Timecard updated, but its labor cost did not post"
        : null
    };
  }
});

/**
 * Remove a timecard from a maintenance dispatch.
 *
 * @remarks
 * Refused when the dispatch is Completed or Cancelled. Then the dispatch's
 * labor is posted again, which reverses the timecard's cost; when that fails,
 * the timecard is still removed and `warning` says so.
 *
 * @mcp destructive
 */
export const deleteMaintenanceEvent = defineServiceFn({
  input: z.object({ dispatchId: z.string(), eventId: z.string() }),
  permission: { "resources.dispatches": "Full" },

  async run(ctx, { dispatchId, eventId }) {
    const dispatch = await service.editableDispatch(ctx, dispatchId);
    if (isServiceError(dispatch)) return dispatch;

    const removed = await requireAffected(
      ctx.asCaller.supabase
        .from("maintenanceDispatchEvent")
        .delete()
        .eq("id", eventId)
        .eq("maintenanceDispatchId", dispatchId)
        .eq("companyId", ctx.company.id)
        .select("id")
    );
    if (removed.error) {
      return new InternalFailure({
        message: "Failed to delete timecard",
        cause: removed.error
      });
    }

    const postingError = await service.postMaintenanceLabor(ctx, [dispatchId]);
    return {
      id: eventId,
      warning: postingError
        ? "Timecard removed, but its labor cost was not reversed"
        : null
    };
  }
});

/**
 * Start the caller's timer on a maintenance dispatch.
 *
 * @remarks
 * Opens a timecard for the caller on the dispatch's work center, starting
 * now. Refused when the dispatch is Completed or Cancelled, or has no work
 * center.
 *
 * @mcp
 */
export const startMaintenanceEvent = defineServiceFn({
  input: z.object({ dispatchId: z.string() }),
  permission: { "resources.dispatches": "Edit" },

  async run(ctx, { dispatchId }) {
    const dispatch = await service.editableDispatch(ctx, dispatchId);
    if (isServiceError(dispatch)) return dispatch;
    if (!dispatch.workCenterId) {
      return new RuleRefusal({ message: "The dispatch has no work center" });
    }

    const insert = await ctx.asCaller.supabase
      .from("maintenanceDispatchEvent")
      .insert({
        maintenanceDispatchId: dispatchId,
        employeeId: ctx.auditUserId,
        workCenterId: dispatch.workCenterId,
        startTime: datetime.timestamp(),
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      })
      .select("id")
      .single();
    if (insert.error) {
      return new InternalFailure({
        message: "Failed to start event",
        cause: insert.error
      });
    }
    return { id: insert.data.id };
  }
});

/**
 * Stop a running timer on a maintenance dispatch.
 *
 * @remarks
 * Ends the timecard now. Refused when the dispatch is Completed or
 * Cancelled. Then the dispatch's labor is posted; when that fails, the timer
 * is still stopped and `warning` says so.
 *
 * @mcp
 */
export const stopMaintenanceEvent = defineServiceFn({
  input: z.object({ dispatchId: z.string(), eventId: z.string() }),
  permission: { "resources.dispatches": "Edit" },

  async run(ctx, { dispatchId, eventId }) {
    const dispatch = await service.editableDispatch(ctx, dispatchId);
    if (isServiceError(dispatch)) return dispatch;

    const update = await ctx.asCaller.supabase
      .from("maintenanceDispatchEvent")
      .update({ endTime: datetime.timestamp(), updatedBy: ctx.auditUserId })
      .eq("id", eventId)
      .eq("maintenanceDispatchId", dispatchId)
      .eq("companyId", ctx.company.id)
      .select("id");
    if (update.error) {
      return new InternalFailure({
        message: "Failed to stop event",
        cause: update.error
      });
    }
    if (update.data.length === 0)
      return new NotFoundRefusal({ message: "Event not found" });

    const postingError = await service.postMaintenanceLabor(ctx, [dispatchId]);
    return {
      id: eventId,
      warning: postingError
        ? "Event stopped, but its labor cost did not post"
        : null
    };
  }
});

/**
 * Add a spare part to a maintenance dispatch and issue it from stock.
 *
 * @remarks
 * Refused when the dispatch is Completed or Cancelled, or the item is not the
 * company's. A serial or batch part names the tracked entities it takes in
 * `children`, each with a quantity more than 0, in stock at the dispatch's
 * location: each draw must fit in the one storage unit there that holds most
 * of that serial or lot. Any other part takes `quantity` (more than 0) from
 * inventory at the dispatch's location. The stock leaves inventory through the
 * `issue` posting, whose refusal is returned as it is.
 *
 * @returns The new part's id (`id`), with the dispatch and the item. `id` is
 * left out only when the posting did not report it; the part was still issued.
 *
 * @mcp
 */
export const issueMaintenancePart = defineServiceFn({
  input: z.object({
    dispatchId: z.string(),
    itemId: z.string().min(1),
    unitOfMeasureCode: z.string().min(1),
    quantity: z.number().optional(),
    children: z
      .array(
        z.object({
          trackedEntityId: z.string(),
          quantity: z.number().positive()
        })
      )
      .optional()
  }),
  permission: { "resources.dispatches": "Edit" },

  async run(
    ctx,
    { dispatchId, itemId, unitOfMeasureCode, quantity, children }
  ) {
    const total = children
      ? children.reduce((sum, child) => sum + child.quantity, 0)
      : (quantity ?? 0);
    if (total <= 0) {
      return new ValidationRefusal({
        message: "Quantity must be greater than 0"
      });
    }

    const dispatch = await service.editableDispatch(ctx, dispatchId);
    if (isServiceError(dispatch)) return dispatch;
    const owned = await refuseUnlessOwned(ctx, "item", { id: itemId });
    if (owned) return owned;

    const tracked = !!children && children.length > 0;
    const issued = await invokePosting(
      ctx,
      "issue",
      tracked
        ? {
            type: "maintenanceDispatchTrackedEntities" as const,
            maintenanceDispatchId: dispatchId,
            itemId,
            unitOfMeasureCode,
            children
          }
        : {
            type: "maintenanceDispatchInventory" as const,
            maintenanceDispatchId: dispatchId,
            itemId,
            unitOfMeasureCode,
            quantity: total
          },
      inventoryPostings.issueMaterial
    );
    if (issued.error) return unwrap(ctx, issued) as ServiceError;
    const id = issued.data.maintenanceDispatchItemId;
    // The stock has moved: a refusal here would have a retry issue it twice.
    if (typeof id !== "string") {
      logger.error("The issue posting returned no dispatch part id", {
        companyId: ctx.company.id,
        dispatchId,
        itemId
      });
      return { dispatchId, itemId };
    }
    return { id, dispatchId, itemId };
  }
});

/**
 * Remove a spare part from a maintenance dispatch and return it to stock.
 *
 * @remarks
 * The part must be the dispatch's, and the dispatch not Completed or
 * Cancelled. The stock returns to inventory through the `issue` server
 * function.
 *
 * @mcp destructive
 */
export const unissueMaintenancePart = defineServiceFn({
  input: z.object({
    dispatchId: z.string(),
    maintenanceDispatchItemId: z.string()
  }),
  permission: { "resources.dispatches": "Full" },

  async run(ctx, { dispatchId, maintenanceDispatchItemId }) {
    const dispatch = await service.editableDispatch(ctx, dispatchId);
    if (isServiceError(dispatch)) return dispatch;

    const item = await ctx.asCaller.supabase
      .from("maintenanceDispatchItem")
      .select("id")
      .eq("id", maintenanceDispatchItemId)
      .eq("maintenanceDispatchId", dispatchId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (item.error) {
      return new InternalFailure({
        message: "Failed to remove item",
        cause: item.error
      });
    }
    if (!item.data) return new NotFoundRefusal({ message: "Item not found" });

    const returned = await invokePosting(
      ctx,
      "issue",
      {
        type: "maintenanceDispatchUnissue",
        maintenanceDispatchItemId
      },
      inventoryPostings.issueMaterial
    );
    if (returned.error) return unwrap(ctx, returned) as ServiceError;
    return { id: maintenanceDispatchItemId };
  }
});

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

/**
 * Submit a suggestion.
 *
 * @remarks
 * Anonymous unless `attributed`. An attachment counts only when it is under
 * the company's `suggestions/` folder. With `sendToCarbon` the suggestion is
 * also posted to Carbon's Slack. The company's suggestion group is notified.
 * Any member of the company may submit, so this is not published.
 */
export const createSuggestion = defineServiceFn({
  input: z.object({
    suggestion: z.string().min(1),
    emoji: z.string(),
    path: z.string(),
    attachmentPath: z.string().optional(),
    attributed: z.boolean(),
    sendToCarbon: z.boolean()
  }),
  permission: "employee",

  async run(ctx, input) {
    const companyId = ctx.company.id;
    const userId = input.attributed ? ctx.auditUserId : null;
    const attachmentPath =
      input.attachmentPath?.startsWith(`${companyId}/suggestions/`) &&
      !isUnsafeStoragePath(input.attachmentPath)
        ? input.attachmentPath
        : null;
    const serviceRole = ctx.asSystem.supabase;

    const insert = await serviceRole
      .from("suggestion")
      .insert([
        {
          suggestion: input.suggestion,
          emoji: input.emoji,
          path: input.path,
          attachmentPath,
          userId,
          companyId
        }
      ])
      .select("id")
      .single();
    if (insert.error) {
      return new InternalFailure({
        message: "Failed to submit suggestion",
        cause: insert.error
      });
    }

    const company = await getCompany(serviceRole, companyId);
    if (input.sendToCarbon) {
      await postSuggestionToCarbonSlack(serviceRole, {
        companyId,
        companyName: company.data?.name,
        suggestion: input.suggestion,
        emoji: input.emoji,
        path: input.path,
        userId,
        attachmentPath
      });
    }

    if (!company.error && company.data?.suggestionNotificationGroup?.length) {
      const groupIds = company.data.suggestionNotificationGroup;
      const notified = await Result.tryPromise({
        try: () =>
          trigger("notify", {
            companyId,
            documentId: insert.data.id,
            event: NotificationEvent.SuggestionResponse,
            recipient: {
              type: "group",
              groupIds
            },
            from: userId ?? ctx.auditUserId
          }),
        catch: (error) => error
      });
      if (notified.isErr()) {
        logger.error("Failed to trigger suggestion notification", {
          companyId,
          error: notified.error
        });
      }
    }
    return { id: insert.data.id };
  }
});

// ---------------------------------------------------------------------------
// Trainings
// ---------------------------------------------------------------------------

const trainingFields = [
  "content",
  "name",
  "status",
  "type",
  "frequency",
  "estimatedDuration",
  "description",
  "grantsAbilityId",
  "guidePath",
  "videoUrl"
] as const;

/**
 * Set one field on one or more trainings.
 *
 * @remarks
 * `content` is the editor's document, as JSON; it needs `resources` update,
 * as the training table's policy does, and every other field `people` update
 * as well. An empty `grantsAbilityId` clears it. `guidePath` is the PDF that
 * replaces the written content: it takes one training, must be a key under
 * that training's folder (empty clears it), and changes only while the
 * training is Draft. `videoUrl` is a YouTube video that replaces the written
 * content the same way: any YouTube link is stored as its watch link. Setting
 * the PDF clears the video and setting the video clears the PDF. Refused when
 * a training is not the company's.
 *
 * @mcp
 */
export const updateTrainingField = defineServiceFn({
  input: z.object({
    ids: zfd.repeatableOfType(z.string().min(1)),
    field: z.enum(trainingFields),
    value: z.string()
  }),
  // The editor wrote its content directly, under the training table's policy;
  // the other fields went through a route gated on people update.
  permission: { "resources.training": "Edit" },

  async run(ctx, { ids, field, value }) {
    if (field !== "content" && !ctx.can({ "people.employees": "Edit" })) {
      return new ForbiddenRefusal({
        message: "You do not have permission to do this"
      });
    }
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const audit = {
      updatedBy: ctx.auditUserId,
      updatedAt: datetime.timestamp()
    };

    if (field === "guidePath" || field === "videoUrl") {
      const [trainingId] = ids;
      const isGuide = field === "guidePath";
      if (ids.length !== 1 || !trainingId) {
        return new ValidationRefusal({
          message: isGuide ? "Invalid guide file" : "Invalid video link"
        });
      }

      // A training's content is one PDF or one video, never both: setting
      // either clears the other.
      let content: { guidePath?: string | null; videoUrl?: string | null };
      if (isGuide) {
        if (
          value !== "" &&
          !isValidTrainingGuideKey(
            value,
            trainingGuideKeyPrefix(companyId, trainingId)
          )
        ) {
          return new ValidationRefusal({ message: "Invalid guide file" });
        }
        content = value
          ? { guidePath: value, videoUrl: null }
          : { guidePath: null };
      } else {
        const videoId = value === "" ? null : getYouTubeVideoId(value);
        if (value !== "" && !videoId) {
          return new ValidationRefusal({
            message: "Enter a YouTube video link"
          });
        }
        content = videoId
          ? { videoUrl: youTubeWatchUrl(videoId), guidePath: null }
          : { videoUrl: null };
      }

      // The guide and the video are the training's content, so they change
      // only while Draft. Filtering the update on status makes the check and
      // the write one step.
      const updated = await client
        .from("training")
        .update({ ...content, ...audit })
        .eq("id", trainingId)
        .eq("companyId", companyId)
        .eq("status", "Draft")
        .select("id");
      if (updated.error) {
        return new InternalFailure({
          message: "Failed to update training",
          cause: updated.error
        });
      }
      if (updated.data.length === 0) {
        return new RuleRefusal({
          message: isGuide
            ? "The guide can only change while the training is Draft"
            : "The video can only change while the training is Draft"
        });
      }
      return { ids };
    }

    let fieldValue: unknown = value;
    if (field === "grantsAbilityId") fieldValue = value || null;
    if (field === "content") {
      const parsed = Result.try({
        try: () => JSON.parse(value),
        catch: (error) => error
      });
      if (parsed.isErr()) {
        return new ValidationRefusal({ message: "Invalid training content" });
      }
      fieldValue = parsed.value;
    }

    const updated = await client
      .from("training")
      .update(unchecked({ [field]: fieldValue, ...audit }))
      .in("id", ids)
      .eq("companyId", companyId)
      .select("id");
    if (updated.error) {
      return new InternalFailure({
        message: "Failed to update training",
        cause: updated.error
      });
    }
    if (updated.data.length < new Set(ids).size) {
      return new NotFoundRefusal({ message: "Training not found" });
    }
    return { ids };
  }
});
/**
 * Assign a training to groups.
 *
 * @remarks
 * An internal assignment names a training of this company; an external one
 * (`isExternal`) has only a name, because it happens in an outside system. A
 * training is assigned once: a second assignment would double every employee
 * in the status views, so edit the existing one instead. The groups of an
 * internal assignment are notified; an outside system notifies for an
 * external one.
 *
 * @mcp
 */
export const createTrainingAssignment = defineServiceFn({
  input: trainingAssignmentValidator,
  permission: { "resources.assignments": "Create" },

  async run(ctx, { isExternal, trainingId, name, groupIds }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    if (!isExternal && trainingId) {
      const refused = await refuseUnlessOwned(ctx, "training", {
        id: trainingId
      });
      if (refused) return refused;
      const existing = await service.getTrainingAssignments(
        client,
        companyId,
        trainingId
      );
      if (existing.error) {
        return new InternalFailure({
          message: "Failed to create assignment",
          cause: existing.error
        });
      }
      if (existing.data.length > 0) {
        return new RuleRefusal({
          message:
            "This training is already assigned. Edit the existing assignment to add more groups or people."
        });
      }
    }

    const insert = await service.upsertTrainingAssignment(client, {
      trainingId: isExternal ? null : trainingId,
      name: isExternal ? name : null,
      groupIds,
      companyId,
      createdBy: ctx.auditUserId
    });
    if (insert.error) {
      return new InternalFailure({
        message: "Failed to create assignment",
        cause: insert.error
      });
    }

    if (!isExternal) {
      await service.notifyTrainingAssignment(ctx, insert.data.id, groupIds);
    }
    return { id: insert.data.id };
  }
});

/**
 * Change a training assignment's groups, or an external one's name.
 *
 * @remarks
 * Internal or external is fixed at creation and read from the stored
 * assignment, never the input. The groups of an internal assignment are
 * notified.
 *
 * @mcp
 */
export const updateTrainingAssignment = defineServiceFn({
  input: trainingAssignmentValidator.safeExtend({ id: z.string() }),
  permission: { "resources.assignments": "Edit" },

  async run(ctx, { id, name, groupIds }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const stored = await service.getTrainingAssignment(client, id);
    if (stored.error || stored.data.companyId !== companyId) {
      return new NotFoundRefusal({
        message: "Training assignment not found",
        cause: stored.error
      });
    }
    const isExternal = stored.data.trainingId === null;

    const update = await service.upsertTrainingAssignment(client, {
      id,
      name: isExternal ? name : null,
      groupIds,
      companyId,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return new InternalFailure({
        message: "Failed to update assignment",
        cause: update.error
      });
    }

    if (!isExternal) await service.notifyTrainingAssignment(ctx, id, groupIds);
    return { id };
  }
});

/**
 * Mark a training assignment complete for an employee, with an optional
 * certificate.
 *
 * @remarks
 * Only an employee in the assignment's groups can complete it: a completion
 * can grant an ability, which gates scheduling. An internal training must be
 * Active. An external assignment may carry a certificate (PDF, PNG or JPG, 10
 * MB). A second completion in the same period counts as already recorded. A
 * granted ability restamps the scheduler. Takes a file, so it is not
 * published: `completeTrainingAssignment` is the same completion without one.
 */
export const completeTrainingAssignmentWithCertificate = defineServiceFn({
  input: z.object({
    trainingAssignmentId: z.string().min(1),
    employeeId: z.string().min(1),
    certificate: z.instanceof(File).optional()
  }),
  permission: { "resources.assignments": "Edit" },

  async run(ctx, { trainingAssignmentId, employeeId, certificate }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const assignment = await service.getTrainingAssignment(
      client,
      trainingAssignmentId
    );
    if (assignment.error || assignment.data.companyId !== companyId) {
      return new NotFoundRefusal({
        message: "Training assignment not found",
        cause: assignment.error
      });
    }

    const recipients = await client.rpc("users_for_groups", {
      groups: assignment.data.groupIds ?? []
    });
    const recipientIds = (recipients.data ?? []) as string[];
    if (recipients.error || !recipientIds.includes(employeeId)) {
      logger.error("Employee is not assigned this training", {
        companyId,
        trainingAssignmentId,
        employeeId,
        error: recipients.error
      });
      return new RuleRefusal({
        message: "This employee is not assigned this training"
      });
    }

    const recorded = await service.recordTrainingCompletion(client, {
      companyId,
      trainingAssignmentId,
      employeeId,
      completedBy: ctx.auditUserId,
      assignment: assignment.data,
      certificate
    });
    if (recorded.error !== null) {
      return refusal(recorded.status === 400 ? "validation" : "internal", {
        message: recorded.error
      });
    }
    return { trainingAssignmentId, employeeId };
  }
});

/**
 * Mark a training assignment complete for an employee.
 *
 * @remarks
 * Only an employee in the assignment's groups can complete it: a completion
 * can grant an ability, which gates scheduling. An internal training must be
 * Active. A second completion in the same period counts as already recorded.
 * A granted ability restamps the scheduler. Records no certificate: attach
 * one in the app.
 *
 * @param trainingAssignmentId - The training assignment. See resources_getTrainingAssignments.
 * @param employeeId - The employee's user id, a member of one of the assignment's groups.
 *
 * @mcp
 */
export const completeTrainingAssignment = defineServiceFn({
  input: z.object({
    trainingAssignmentId: z.string().min(1),
    employeeId: z.string().min(1)
  }),
  permission: { "resources.assignments": "Edit" },

  async run(ctx, input) {
    const completed = await completeTrainingAssignmentWithCertificate(
      ctx,
      input
    );
    return completed.isErr() ? completed.error : completed.value;
  }
});

/**
 * Remove a wrong training completion.
 *
 * @remarks
 * Also deletes its certificate file, which holds employee data nothing points
 * at any more. The employee keeps any ability the completion granted: the
 * grant only adds, and the person may hold the ability for another reason.
 *
 * @mcp destructive
 */
export const uncompleteTrainingAssignment = defineServiceFn({
  input: z.object({ completionId: zfd.numeric(z.number().int().positive()) }),
  permission: { "resources.assignments": "Full" },

  async run(ctx, { completionId }) {
    const companyId = ctx.company.id;
    const removed = await service.deleteTrainingCompletion(
      ctx.asCaller.supabase,
      completionId,
      companyId
    );
    if (removed.error) {
      return new InternalFailure({
        message: "Failed to remove the completion",
        cause: removed.error
      });
    }

    const certificatePaths = (removed.data ?? []).flatMap((row) =>
      row.certificatePath ? [row.certificatePath] : []
    );
    if (certificatePaths.length > 0) {
      const files = await storage(ctx.asCaller.supabase)
        .company(companyId)
        .remove(certificatePaths);
      if (files.error) {
        logger.error("Failed to remove training certificate", {
          companyId,
          completionId,
          error: files.error
        });
      }
    }
    return { completionId };
  }
});
/**
 * Delete a contractor.
 *
 * @remarks
 * Removes the contractor with `contractorId`. Refused when no contractor has
 * that id.
 *
 * @param contractorId - The contractor, which is the supplier contact's id. See resources_getContractors.
 *
 * @mcp destructive
 */
export const deleteContractor = defineServiceFn({
  input: z.looseObject({ contractorId: z.string() }),
  permission: { "resources.abilities": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteContractor(
        ctx.asCaller.supabase,
        input.contractorId as never
      )
    );
  }
});

/**
 * Delete a maintenance failure mode.
 *
 * @remarks
 * Removes the failure mode with `failureModeId`. Refused when none has that
 * id.
 *
 * @mcp destructive
 */
export const deleteFailureMode = defineServiceFn({
  input: z.looseObject({ failureModeId: z.string() }),
  permission: { "resources.failureModes": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteFailureMode(
        ctx.asCaller.supabase,
        input.failureModeId as never
      )
    );
  }
});

/**
 * Delete a location.
 *
 * @remarks
 * Removes the location with `locationId`. Refused when none has that id.
 *
 * @mcp destructive
 */
export const deleteLocation = defineServiceFn({
  input: z.looseObject({ locationId: z.string() }),
  permission: { "resources.locations": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteLocation(
        ctx.asCaller.supabase,
        input.locationId as never
      )
    );
  }
});

/**
 * Delete a maintenance dispatch
 *
 * @remarks
 * Refused when the dispatch is Completed or Cancelled, as the dispatch page's
 * Delete is. Its timecards, parts, comments and work centers are deleted with
 * it. A part's stock is not returned: remove the part first
 * (`resources_unissueMaintenancePart`).
 *
 * @mcp destructive
 */
export const deleteMaintenanceDispatch = defineServiceFn({
  input: z.looseObject({ dispatchId: z.string() }),
  permission: { "resources.dispatches": "Full" },
  async run(ctx, input) {
    const dispatch = await service.editableDispatch(ctx, input.dispatchId);
    if (isServiceError(dispatch)) return dispatch;
    const deleted = await service.deleteMaintenanceDispatch(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.dispatchId
    );
    if (deleted.error) {
      return new InternalFailure({
        message: "Failed to delete the dispatch",
        cause: deleted.error
      });
    }
    if (deleted.data.length === 0) {
      return new ConflictRefusal({
        message:
          "The dispatch was completed, cancelled or deleted since it was read"
      });
    }
    return deleted.data;
  }
});

/**
 * Delete a preventive maintenance schedule.
 *
 * @remarks
 * Removes the schedule with `scheduleId`. Refused when none has that id.
 *
 * @mcp destructive
 */
export const deleteMaintenanceSchedule = defineServiceFn({
  input: z.looseObject({ scheduleId: z.string() }),
  permission: { "resources.schedules": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteMaintenanceSchedule(
        ctx.asCaller.supabase,
        input.scheduleId as never
      )
    );
  }
});

/**
 * Delete a partner.
 *
 * @remarks
 * Removes the partner with `partnerId`. Refused when none has that id.
 *
 * @param partnerId - The partner, which is the supplier location's id. See resources_getPartners.
 *
 * @mcp destructive
 */
export const deletePartner = defineServiceFn({
  input: z.looseObject({ partnerId: z.string() }),
  permission: { "resources.abilities": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deletePartner(
        ctx.asCaller.supabase,
        input.partnerId as never
      )
    );
  }
});

/**
 * Reactivate a deactivated process.
 *
 * @remarks
 * Sets the process active. Nothing else changes. Refused when no process has
 * that id.
 *
 * @mcp
 */
export const activateProcess = defineServiceFn({
  input: z.looseObject({ processId: z.string() }),
  permission: { "resources.processes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.activateProcess(
        ctx.asCaller.supabase,
        input.processId as never
      )
    );
  }
});

/**
 * Deactivate a process without deleting it.
 *
 * @remarks
 * Sets the process inactive. Nothing else changes. Refused when no process
 * has that id.
 *
 * @mcp
 */
export const processDeactivate = defineServiceFn({
  input: z.looseObject({ processId: z.string() }),
  permission: { "resources.processes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.processDeactivate(
        ctx.asCaller.supabase,
        input.processId as never
      )
    );
  }
});

/**
 * Delete a process that nothing references.
 *
 * @remarks
 * Refused while anything references it: operations on a method, quote or
 * job, procedures, trainings, issue actions, supplier processes, shelf life
 * rules, or employees, contractors, partners and work centers holding its
 * ability. Deactivate it instead. Its work center links go with it.
 *
 * @mcp destructive
 */
export const deleteProcess = defineServiceFn({
  input: z.object({ processId: z.string() }),
  permission: { "resources.processes": "Full" },
  async run(ctx, { processId }) {
    const result = await ctx.transaction(async (tx) => {
      const deleted = await service.deleteProcess(tx.asSystem.pg, {
        id: processId,
        companyId: ctx.company.id
      });
      if (!deleted.found)
        return new NotFoundRefusal({ message: "Process not found" });
      if (!deleted.deleted) {
        return new ConflictRefusal({
          message: service.referencedRefusal("process", deleted.references)
        });
      }
      return { processId };
    });
    if (result.isErr()) return result.error;
    return { processId };
  }
});

/**
 * What references a process: the rows that block deleting it.
 */
export const getProcessReferences = defineServiceFn({
  input: z.object({ processId: z.string() }),
  permission: { "resources.processes": "View" },
  async run(ctx, { processId }) {
    return service.getProcessReferences(ctx.asSystem.pg, {
      id: processId,
      companyId: ctx.company.id
    });
  }
});

/**
 * Deactivate a shift.
 *
 * @remarks
 * A soft delete: sets the shift inactive and leaves its rows in place.
 * Refused when no shift has that id.
 *
 * @mcp destructive
 */
export const deleteShift = defineServiceFn({
  input: z.looseObject({ shiftId: z.string() }),
  permission: { "people.shifts": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteShift(ctx.asCaller.supabase, input.shiftId as never)
    );
  }
});

/**
 * Delete a suggestion.
 *
 * @remarks
 * Removes the suggestion with `suggestionId`. Refused when none has that id.
 *
 * @mcp destructive
 */
export const deleteSuggestion = defineServiceFn({
  input: z.looseObject({ suggestionId: z.string() }),
  permission: { "resources.suggestions": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSuggestion(
        ctx.asCaller.supabase,
        input.suggestionId as never
      )
    );
  }
});

/**
 * Delete a training.
 *
 * @remarks
 * Removes the training with `trainingId`. Refused when none has that id.
 *
 * @mcp destructive
 */
export const deleteTraining = defineServiceFn({
  input: z.looseObject({ trainingId: z.string() }),
  permission: { "resources.training": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteTraining(
        ctx.asCaller.supabase,
        input.trainingId as never
      )
    );
  }
});

/**
 * Delete a training assignment.
 *
 * @remarks
 * Removes the assignment with `assignmentId`. Refused when none has that id.
 *
 * @mcp destructive
 */
export const deleteTrainingAssignment = defineServiceFn({
  input: z.looseObject({ assignmentId: z.string() }),
  permission: { "resources.assignments": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteTrainingAssignment(
        ctx.asCaller.supabase,
        input.assignmentId as never
      )
    );
  }
});

/**
 * Delete a question of a training.
 *
 * @remarks
 * Removes the question with `trainingQuestionId`. Refused when the company
 * has none with that id.
 *
 * @mcp destructive
 */
export const deleteTrainingQuestion = defineServiceFn({
  input: z.looseObject({ trainingQuestionId: z.string() }),
  permission: { "resources.training": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteTrainingQuestion(
        ctx.asCaller.supabase,
        input.trainingQuestionId as never,
        ctx.company.id
      )
    );
  }
});

/**
 * List the active abilities with each employee qualified for them.
 *
 * @remarks
 * Each ability carries its qualified employees and their expiry dates.
 * Sorted by name.
 *
 * @param search - Part of the ability's name, which is its process's name.
 *
 * @mcp read
 */
export const getAbilities = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "resources.abilities": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getAbilities(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * List the id and name of every active ability, sorted by name.
 *
 * @mcp read
 */
export const getAbilitiesList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: { "resources.abilities": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getAbilitiesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get one active ability with its employee qualifications.
 *
 * @remarks
 * Each qualification has the employee, the last training date and the
 * expiry.
 *
 * @param abilityId - The ability. See resources_getAbilities.
 *
 * @mcp read
 */
export const getAbility = defineServiceFn({
  input: z.looseObject({ abilityId: z.string() }),
  permission: { "resources.abilities": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAbility(ctx.asCaller.supabase, input.abilityId as never)
    );
  }
});

/**
 * Get one contractor by its supplier contact id.
 *
 * @param contractorId - The contractor, which is the supplier contact's id. See resources_getContractors.
 *
 * @mcp read
 */
export const getContractor = defineServiceFn({
  input: z.looseObject({ contractorId: z.string() }),
  permission: { "resources.abilities": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getContractor(
        ctx.asCaller.supabase,
        input.contractorId as never
      )
    );
  }
});

/**
 * List the active contractors, sorted by last name.
 *
 * @param search - Part of the contractor's name or email.
 *
 * @mcp read
 */
export const getContractors = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "resources.abilities": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getContractors(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * List an employee's ability qualifications.
 *
 * @remarks
 * Each row has the dates and the ability's curve, shadow weeks and process
 * name.
 *
 * @param employeeId - The employee's user id.
 *
 * @mcp read
 */
export const getEmployeeAbilities = defineServiceFn({
  input: z.looseObject({ employeeId: z.string() }),
  permission: { "resources.abilities": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getEmployeeAbilities(
        ctx.asCaller.supabase,
        input.employeeId as never,
        ctx.company.id
      )
    );
  }
});

/**
 * Get one employee ability qualification.
 *
 * @param employeeAbilityId - The qualification's id, not the ability's. See resources_getEmployeeAbilities.
 *
 * @mcp read
 */
export const getEmployeeAbility = defineServiceFn({
  input: z.looseObject({ employeeAbilityId: z.string() }),
  permission: { "resources.abilities": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getEmployeeAbility(
        ctx.asCaller.supabase,
        input.employeeAbilityId as never
      )
    );
  }
});

/**
 * Get one maintenance failure mode.
 *
 * @mcp read
 */
export const getFailureMode = defineServiceFn({
  input: z.looseObject({ failureModeId: z.string() }),
  permission: { "resources.failureModes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getFailureMode(
        ctx.asCaller.supabase,
        input.failureModeId as never
      )
    );
  }
});

/**
 * List the maintenance failure modes, sorted by name.
 *
 * @param search - Part of the failure mode's name.
 *
 * @mcp read
 */
export const getFailureModes = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "resources.failureModes": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getFailureModes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * List the id and name of every failure mode, sorted by name.
 *
 * @mcp read
 */
export const getFailureModesList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getFailureModesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get one location with its address and time zone.
 *
 * @mcp read
 */
export const getLocation = defineServiceFn({
  input: z.looseObject({ locationId: z.string() }),
  permission: { "resources.locations": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLocation(
        ctx.asCaller.supabase,
        input.locationId as never
      )
    );
  }
});

/**
 * List the company's locations, sorted by name.
 *
 * @param search - Part of the location's name.
 *
 * @mcp read
 */
export const getLocations = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: "employee",
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getLocations(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * List the id, name and time zone of every location.
 *
 * @mcp read
 */
export const getLocationsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getLocationsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get one maintenance dispatch with its assignee, failure modes, schedule and procedure.
 *
 * @mcp read
 */
export const getMaintenanceDispatch = defineServiceFn({
  input: z.looseObject({ dispatchId: z.string() }),
  permission: { "resources.dispatches": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaintenanceDispatch(
        ctx.asCaller.supabase,
        input.dispatchId as never
      )
    );
  }
});

/**
 * List the comments on a maintenance dispatch, newest first.
 *
 * @mcp read
 */
export const getMaintenanceDispatchComments = defineServiceFn({
  input: z.looseObject({ dispatchId: z.string() }),
  permission: { "resources.dispatches": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaintenanceDispatchComments(
        ctx.asCaller.supabase,
        input.dispatchId as never
      )
    );
  }
});

/**
 * List the timecards of a maintenance dispatch, newest first.
 *
 * @remarks
 * Each timecard has its start and end, duration, notes, employee and work
 * center.
 *
 * @mcp read
 */
export const getMaintenanceDispatchEvents = defineServiceFn({
  input: z.looseObject({ dispatchId: z.string() }),
  permission: { "resources.dispatches": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaintenanceDispatchEvents(
        ctx.asCaller.supabase,
        input.dispatchId as never
      )
    );
  }
});

/**
 * List the spare parts issued to a maintenance dispatch.
 *
 * @remarks
 * Each part has its quantity, unit cost and total cost.
 *
 * @mcp read
 */
export const getMaintenanceDispatchItems = defineServiceFn({
  input: z.looseObject({ dispatchId: z.string() }),
  permission: { "resources.dispatches": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaintenanceDispatchItems(
        ctx.asCaller.supabase,
        input.dispatchId as never
      )
    );
  }
});

/**
 * List the maintenance dispatches at one location, newest first.
 *
 * @param locationId - The location. See resources_getLocations.
 * @param search - Part of the dispatch number.
 * @param status - Keep only the dispatches in this status.
 *
 * @mcp read
 */
export const getMaintenanceDispatchesByLocation = defineServiceFn({
  input: z.looseObject({
    locationId: z.string(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    status: z.enum(maintenanceDispatchStatuses).optional()
  }),
  permission: { "resources.dispatches": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getMaintenanceDispatchesByLocation(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.locationId as never,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * Get one preventive maintenance schedule with its work center.
 *
 * @mcp read
 */
export const getMaintenanceSchedule = defineServiceFn({
  input: z.looseObject({ scheduleId: z.string() }),
  permission: { "resources.schedules": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaintenanceSchedule(
        ctx.asCaller.supabase,
        input.scheduleId as never
      )
    );
  }
});

/**
 * List the preventive maintenance schedules at one location, sorted by name.
 *
 * @param locationId - The location. See resources_getLocations.
 * @param search - Part of the schedule's name.
 * @param active - True lists active schedules only, false inactive ones only; left out, both.
 *
 * @mcp read
 */
export const getMaintenanceSchedulesByLocation = defineServiceFn({
  input: z.looseObject({
    locationId: z.string(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    active: z.boolean().optional()
  }),
  permission: { "resources.schedules": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getMaintenanceSchedulesByLocation(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.locationId as never,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * List an employee's pending and overdue trainings, overdue first.
 *
 * @remarks
 * Leaves out external assignments, which an admin completes.
 *
 * @param employeeId - The employee's user id.
 *
 * @mcp read
 */
export const getOutstandingTrainingsForUser = defineServiceFn({
  input: z.looseObject({ employeeId: z.string() }),
  permission: { "resources.assignments": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getOutstandingTrainingsForUser(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.employeeId as never
      )
    );
  }
});

/**
 * List an employee's status on every training assignment.
 *
 * @remarks
 * Overdue first, then Pending, Not Required and Completed.
 *
 * @param employeeId - The employee's user id.
 *
 * @mcp read
 */
export const getTrainingAssignmentStatusForEmployee = defineServiceFn({
  input: z.looseObject({ employeeId: z.string() }),
  permission: { "resources.assignments": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTrainingAssignmentStatusForEmployee(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.employeeId as never
      )
    );
  }
});

/**
 * Get one partner for an ability.
 *
 * @param partnerId - The supplier location's id. See resources_getPartners.
 * @param abilityId - The ability. See resources_getAbilities.
 *
 * @mcp read
 */
export const getPartner = defineServiceFn({
  input: z.looseObject({ partnerId: z.string(), abilityId: z.string() }),
  permission: { "resources.abilities": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPartner(
        ctx.asCaller.supabase,
        input.partnerId as never,
        input.abilityId as never
      )
    );
  }
});

/**
 * Get one partner by its supplier location.
 *
 * @param partnerId - The supplier location's id. See resources_getPartners.
 *
 * @mcp read
 */
export const getPartnerBySupplierId = defineServiceFn({
  input: z.looseObject({ partnerId: z.string() }),
  permission: { "resources.abilities": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPartnerBySupplierId(
        ctx.asCaller.supabase,
        input.partnerId as never
      )
    );
  }
});

/**
 * List the active partners, sorted by supplier name.
 *
 * @param search - Part of the supplier's name.
 *
 * @mcp read
 */
export const getPartners = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "resources.abilities": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPartners(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * Get one process.
 *
 * @mcp read
 */
export const getProcess = defineServiceFn({
  input: z.looseObject({ processId: z.string() }),
  permission: { "resources.processes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getProcess(ctx.asCaller.supabase, input.processId as never)
    );
  }
});

/**
 * List the company's processes, sorted by name.
 *
 * @param search - Part of the process's name.
 *
 * @mcp read
 */
export const getProcesses = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "resources.processes": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getProcesses(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * List the id, name, type and active flag of every process.
 *
 * @remarks
 * Active processes only unless `includeInactive` is true. Sorted by name.
 *
 * @param includeInactive - True also lists inactive processes.
 *
 * @mcp read
 */
export const getProcessesList = defineServiceFn({
  input: z.looseObject({ includeInactive: z.boolean().optional() }),
  permission: "employee",
  async run(ctx, { includeInactive }) {
    return unwrap(
      ctx,
      await service.getProcessesList(ctx.asCaller.supabase, ctx.company.id, {
        includeInactive
      })
    );
  }
});

/**
 * Get one suggestion.
 *
 * @mcp read
 */
export const getSuggestion = defineServiceFn({
  input: z.looseObject({ suggestionId: z.string() }),
  permission: { "resources.suggestions": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSuggestion(
        ctx.asCaller.supabase,
        input.suggestionId as never
      )
    );
  }
});

/**
 * List the suggestions, newest first.
 *
 * @param search - Part of the suggestion's text.
 *
 * @mcp read
 */
export const getSuggestions = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "resources.suggestions": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSuggestions(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * Get one training with its questions.
 *
 * @param id - The training. See resources_getTrainings.
 *
 * @mcp read
 */
export const getTraining = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: { "resources.training": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTraining(ctx.asCaller.supabase, input.id as never)
    );
  }
});

/**
 * Get one training assignment with its training.
 *
 * @mcp read
 */
export const getTrainingAssignment = defineServiceFn({
  input: z.looseObject({ assignmentId: z.string() }),
  permission: { "resources.assignments": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTrainingAssignment(
        ctx.asCaller.supabase,
        input.assignmentId as never
      )
    );
  }
});

/**
 * Get a training assignment with the training's content and questions.
 *
 * @remarks
 * Returns the assignment with the training's content, guide, video and
 * questions.
 *
 * @mcp read
 */
export const getTrainingAssignmentForCompletion = defineServiceFn({
  input: z.looseObject({ assignmentId: z.string() }),
  permission: { "resources.assignments": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTrainingAssignmentForCompletion(
        ctx.asCaller.supabase,
        input.assignmentId as never
      )
    );
  }
});

/**
 * List the training assignments, with each training's name and frequency.
 *
 * @param trainingId - Only the assignments of this training.
 *
 * @mcp read
 */
export const getTrainingAssignments = defineServiceFn({
  input: z.looseObject({ trainingId: z.string().optional() }),
  permission: { "resources.assignments": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTrainingAssignments(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.trainingId as never
      )
    );
  }
});

/**
 * List each employee's status on each training assignment.
 *
 * @remarks
 * Status is Completed, Pending, Overdue or Not Required. Sorted by employee
 * name unless sorted otherwise.
 *
 * @param trainingId - Only this training.
 * @param trainingAssignmentId - Only this assignment.
 * @param status - Only rows with this status.
 * @param search - Part of the training's or employee's name.
 *
 * @mcp read
 */
export const getTrainingAssignmentStatus = defineServiceFn({
  input: z.looseObject({
    trainingId: z.string().optional(),
    trainingAssignmentId: z.string().optional(),
    status: z
      .enum(["Completed", "Pending", "Overdue", "Not Required"])
      .optional(),
    search: z.string().optional()
  }),
  permission: { "resources.assignments": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTrainingAssignmentStatus(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * Get completion counts for each training assignment.
 *
 * @remarks
 * Each row has the assigned, completed, pending and overdue counts and the
 * completion percentage of one assignment.
 *
 * @mcp read
 */
export const getTrainingAssignmentSummary = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: { "resources.assignments": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getTrainingAssignmentSummary(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * List the trainings, sorted by name.
 *
 * @param search - Part of the training's name.
 *
 * @mcp read
 */
export const getTrainings = defineServiceFn({
  input: z.looseObject({
    search: z.string().nullable().optional(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0)
  }),
  permission: { "resources.training": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getTrainings(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * List the id, name and status of every active training.
 *
 * @mcp read
 */
export const getTrainingsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getTrainingsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get one active work center with its shifts.
 *
 * @remarks
 * Includes its processes, `alwaysOn` flag and the ids of its operating
 * shifts.
 *
 * @param id - The work center. See resources_getWorkCenters.
 *
 * @mcp read
 */
export const getWorkCenter = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: { "resources.workCenters": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getWorkCenter(ctx.asCaller.supabase, input.id as never)
    );
  }
});

/**
 * List the work centers, sorted by name.
 *
 * @param search - Part of the work center's name.
 *
 * @mcp read
 */
export const getWorkCenters = defineServiceFn({
  input: z.looseObject({
    search: z.string().nullable().optional(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0)
  }),
  permission: { "resources.workCenters": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getWorkCenters(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * List the active work centers at one location, with blocking status.
 *
 * @remarks
 * Each work center says whether a maintenance dispatch currently blocks it
 * (`isBlocked`) and which one.
 *
 * @param locationId - The location. See resources_getLocations.
 *
 * @mcp read
 */
export const getWorkCentersByLocation = defineServiceFn({
  input: z.looseObject({ locationId: z.string() }),
  permission: { "resources.workCenters": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getWorkCentersByLocation(
        ctx.asCaller.supabase,
        input.locationId as never
      )
    );
  }
});

/**
 * List every active work center, sorted by name.
 *
 * @mcp read
 */
export const getWorkCentersList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: { "resources.workCenters": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getWorkCentersList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List every active work center, with whether maintenance blocks it.
 *
 * @remarks
 * Each row says whether a maintenance dispatch currently blocks the work
 * center and which one.
 *
 * @mcp read
 */
export const getWorkCentersListWithBlockingStatus = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: { "resources.workCenters": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getWorkCentersListWithBlockingStatus(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * List the active processes that do not have an ability yet.
 *
 * @remarks
 * Leaves out Outside Processing, which runs at a supplier and needs no
 * operator ability.
 *
 * @mcp read
 */
export const getProcessesWithoutAbility = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: { "resources.processes": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getProcessesWithoutAbility(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * Change how often an ability must be renewed.
 *
 * @remarks
 * Sets `recertifyEveryDays` on the ability with `id`. The name is not
 * stored: it comes from the ability's process. Refused when no ability has
 * that id.
 *
 * @param id - The ability. See resources_getAbilities.
 * @param ability - The fields to change: recertifyEveryDays (days between renewals; null for none).
 *
 * @mcp
 */
export const updateAbility = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    ability: z.looseObject({
      name: z.string().optional(),
      recertifyEveryDays: z.number().nullable().optional()
    })
  }),
  permission: { "resources.abilities": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateAbility(
        ctx.asCaller.supabase,
        input.id as never,
        payload(ctx, input.ability).forUpdate() as never
      )
    );
  }
});

/**
 * Set the emoji on a suggestion.
 *
 * @remarks
 * Refused when no suggestion has that id.
 *
 * @mcp
 */
export const updateSuggestionEmoji = defineServiceFn({
  input: z.looseObject({ suggestionId: z.string(), emoji: z.string() }),
  permission: { "resources.suggestions": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSuggestionEmoji(
        ctx.asCaller.supabase,
        input.suggestionId as never,
        input.emoji as never
      )
    );
  }
});

/**
 * Set the sort order of training questions.
 *
 * @remarks
 * Sets `sortOrder` on each question listed, one update per question and not
 * in one transaction. Questions not listed keep theirs.
 *
 * @param updates - The questions to move, each with its id and new sort order.
 *
 * @mcp
 */
export const updateTrainingQuestionOrder = defineServiceFn({
  input: z.looseObject({
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: { "resources.training": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      ...(await service.updateTrainingQuestionOrder(
        ctx.asCaller.supabase,
        payload(ctx, input.updates).forUpdate() as never
      ))
    );
  }
});

/**
 * Create a contractor from a supplier contact.
 *
 * @remarks
 * Creates a contractor under `id`, which is the supplier contact's id, with
 * its `hoursPerWeek` and optional `abilities`. Only inserts: an id that
 * already exists is an error.
 *
 * @mcp destructive
 */
export const createContractor = defineServiceFn({
  input: z.looseObject({
    id: z
      .string()
      .describe(
        "The new contractor's id, which is the supplier contact's id. Refused if a contractor already has it."
      ),
    hoursPerWeek: z.number().optional(),
    abilities: z
      .array(z.string())
      .optional()
      .describe("The abilities to give the contractor, by ability id."),
    customFields: z.unknown().optional()
  }),
  permission: { "resources.abilities": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertContractor(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

/**
 * Change a contractor's hours and abilities.
 *
 * @remarks
 * Changes the contractor with `id`; refused when none has that id. When
 * `abilities` is sent it replaces the contractor's abilities (the old ones
 * are deleted and these are inserted); left out, they are kept.
 *
 * @mcp destructive
 */
export const updateContractor = defineServiceFn({
  input: z.looseObject({
    id: z
      .string()
      .describe("The contractor to change; refused if it does not exist."),
    hoursPerWeek: z.number().optional(),
    abilities: z
      .array(z.string())
      .optional()
      .describe(
        "Replaces the contractor's abilities when sent; left out, they are kept."
      ),
    customFields: z.unknown().optional()
  }),
  permission: { "resources.abilities": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertContractor(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

/**
 * Create a maintenance failure mode.
 *
 * @remarks
 * Saves a name and a type (Maintenance, Quality, Operations or Other).
 *
 * @mcp
 */
export const createFailureMode = defineServiceFn({
  input: z.object({
    name: z.string().min(1),
    type: z.enum(maintenanceFailureModeType)
  }),
  permission: { "resources.failureModes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertFailureMode(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      })
    );
  }
});

/**
 * Change a maintenance failure mode's name and type.
 *
 * @remarks
 * Changes the failure mode with `id`; refused when none has that id.
 *
 * @mcp
 */
export const updateFailureMode = defineServiceFn({
  input: z.object({
    id: z.string().min(1).describe("The failure mode to change."),
    name: z.string().min(1),
    type: z.enum(maintenanceFailureModeType)
  }),
  permission: { "resources.failureModes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertFailureMode(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id,
        updatedBy: ctx.auditUserId
      })
    );
  }
});

/**
 * Add a comment to a maintenance dispatch.
 *
 * @remarks
 * Refused when the dispatch is Completed or Cancelled.
 *
 * @mcp
 */
export const createMaintenanceDispatchComment = defineServiceFn({
  input: z.object({
    maintenanceDispatchId: z.string().min(1),
    comment: z.string().min(1)
  }),
  // The dispatch's comment box shows only with Edit on resources.dispatches.
  permission: { "resources.dispatches": "Edit" },
  async run(ctx, input) {
    const dispatch = await service.editableDispatch(
      ctx,
      input.maintenanceDispatchId
    );
    if (isServiceError(dispatch)) return dispatch;
    return unwrap(
      ctx,
      await service.insertMaintenanceDispatchComment(ctx.asCaller.supabase, {
        maintenanceDispatchId: input.maintenanceDispatchId,
        comment: input.comment,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      })
    );
  }
});

/**
 * Issue an untracked spare part from stock to a maintenance dispatch.
 *
 * @remarks
 * The same as `issueMaintenancePart` with a `quantity`: refused when the
 * dispatch is Completed or Cancelled, and the stock leaves inventory at the
 * dispatch's location, at its cost. A serial or batch part is issued with
 * `issueMaintenancePart`, which names its tracked entities.
 *
 * @returns The new part's id.
 *
 * @mcp
 */
export const createMaintenanceDispatchItem = defineServiceFn({
  input: z.object({
    maintenanceDispatchId: z.string().min(1),
    itemId: z.string().min(1),
    quantity: z.number().min(1),
    unitOfMeasureCode: z.string().min(1)
  }),
  permission: { "resources.dispatches": "Edit" },
  async run(
    ctx,
    { maintenanceDispatchId, itemId, quantity, unitOfMeasureCode }
  ) {
    const issued = await issueMaintenancePart(ctx, {
      dispatchId: maintenanceDispatchId,
      itemId,
      unitOfMeasureCode,
      quantity
    });
    if (issued.isErr()) return issued.error;
    return { id: issued.value.id };
  }
});

/**
 * Create a partner from a supplier location.
 *
 * @remarks
 * Creates a partner under `id`, which is the supplier location's id.
 * `hoursPerWeek` is required. Only inserts: an id that already exists is an
 * error.
 *
 * @mcp
 */
export const createPartner = defineServiceFn({
  input: z.looseObject({
    id: z
      .string()
      .min(1)
      .describe(
        "The new partner's id, which is the supplier location's id. Refused if a partner already has it."
      ),
    hoursPerWeek: z.number().min(0),
    customFields: z.unknown().optional()
  }),
  permission: { "resources.abilities": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertPartner(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

/**
 * Change a partner's weekly hours.
 *
 * @remarks
 * Changes the partner with `id`; refused when none has that id.
 * `hoursPerWeek` is required.
 *
 * @mcp
 */
export const updatePartner = defineServiceFn({
  input: z
    .looseObject({
      id: z
        .string()
        .min(1)
        .describe("The partner to change; refused if it does not exist."),
      hoursPerWeek: z.number().min(0),
      customFields: z.unknown().optional()
    })
    .required({ id: true }),
  permission: { "resources.abilities": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertPartner(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

/**
 * Create a training.
 *
 * @remarks
 * Saves a training with its `name`, its written `content` (the editor's
 * document) and the ability it grants on completion (`grantsAbilityId`).
 * Returns the new id.
 *
 * @mcp
 */
export const createTraining = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    content: optionalTiptapDoc,
    grantsAbilityId: z.string().optional()
  }),
  permission: { "resources.training": "Create" },
  async run(ctx, input) {
    // A create only creates: an `id` would make the upsert below change
    // an existing record instead.
    const { id: _id, ...fields } = input;
    return unwrap(
      ctx,
      await service.upsertTraining(
        ctx.asCaller.supabase,
        payload(ctx, fields).forCreate() as never
      )
    );
  }
});

/**
 * Change a training's name, content and granted ability.
 *
 * @remarks
 * Changes the training with `id`; refused when none has that id.
 *
 * @mcp
 */
export const updateTraining = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      content: optionalTiptapDoc,
      grantsAbilityId: z.string().optional(),
      id: z
        .string()
        .describe("The training to change; refused if it does not exist.")
        .optional()
    })
    .required({ id: true }),
  permission: { "resources.training": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertTraining(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

/**
 * Add a question to a training.
 *
 * @remarks
 * Adds a question to `trainingId`. `type` decides which fields apply:
 * `options` and `correctAnswers` for MultipleChoice and MultipleAnswers,
 * `correctBoolean` for TrueFalse, `matchingPairs` (a JSON string) for
 * MatchingPairs, and `correctNumber` with `tolerance` for Numerical. Returns
 * the new id.
 *
 * @mcp
 */
export const createTrainingQuestion = defineServiceFn({
  input: z.looseObject({
    trainingId: z.string().min(1),
    question: z.string().min(1),
    type: z.enum([
      "MultipleChoice",
      "TrueFalse",
      "MultipleAnswers",
      "MatchingPairs",
      "Numerical"
    ]),
    sortOrder: z.number().min(0).optional(),
    required: z.boolean().optional(),
    options: z.array(z.string()).optional(),
    correctAnswers: z.union([z.string(), z.array(z.string())]).optional(),
    correctBoolean: z.union([z.boolean(), z.string()]).optional(),
    matchingPairs: z.string().optional(),
    correctNumber: z.number().optional(),
    tolerance: z.number().min(0).optional()
  }),
  permission: { "resources.training": "Create" },
  async run(ctx, input) {
    // A create only creates: an `id` would make the upsert below change
    // an existing record instead.
    const { id: _id, ...fields } = input;
    return unwrap(
      ctx,
      await service.upsertTrainingQuestion(
        ctx.asCaller.supabase,
        payload(ctx, fields).forCreate() as never
      )
    );
  }
});

/**
 * Change a question of a training.
 *
 * @remarks
 * Changes the question with `id`; refused when none has that id. The fields
 * are those of `createTrainingQuestion`.
 *
 * @mcp
 */
export const updateTrainingQuestion = defineServiceFn({
  input: z
    .looseObject({
      trainingId: z.string().min(1),
      question: z.string().min(1),
      type: z.enum([
        "MultipleChoice",
        "TrueFalse",
        "MultipleAnswers",
        "MatchingPairs",
        "Numerical"
      ]),
      sortOrder: z.number().min(0).optional(),
      required: z.boolean().optional(),
      options: z.array(z.string()).optional(),
      correctAnswers: z.union([z.string(), z.array(z.string())]).optional(),
      correctBoolean: z.union([z.boolean(), z.string()]).optional(),
      matchingPairs: z.string().optional(),
      correctNumber: z.number().optional(),
      tolerance: z.number().min(0).optional(),
      id: z
        .string()
        .describe(
          "The training question to change; refused if it does not exist."
        )
        .optional()
    })
    .required({ id: true }),
  permission: { "resources.training": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertTrainingQuestion(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});
