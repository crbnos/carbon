// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  InternalFailure,
  isServiceError,
  NotFoundRefusal
} from "@carbon/api/refusal";
import { defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, unwrap } from "@carbon/api/service-tools.server";
import { z } from "zod";
import { notifyScheduleInputsChanged } from "~/modules/production/production.service";
import { employeeJobValidator } from "./people.models";
import * as service from "./people.service";

/** Custom field values, as `setCustomFields` reads them off a form. */
const customFieldValues = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()])
);

const shiftInput = z.object({
  name: z.string().trim().min(1, { message: "Name is required" }),
  startTime: z.string().min(1, { message: "Start time is required" }),
  endTime: z.string().min(1, { message: "End time is required" }),
  locationId: z.string().min(1, { message: "Location is required" }),
  monday: z.boolean(),
  tuesday: z.boolean(),
  wednesday: z.boolean(),
  thursday: z.boolean(),
  friday: z.boolean(),
  saturday: z.boolean(),
  sunday: z.boolean(),
  customFields: customFieldValues.optional()
});

/**
 * Create a work shift at a location.
 *
 * @remarks
 * Saves the shift: its name, start and end times, the weekdays it runs and
 * the location. Then marks the company's active jobs as needing a new
 * schedule, because a new shift adds hours to the work centers that run all
 * of the location's shifts. Answers the new shift's `id`.
 *
 * @param startTime - Start of the shift, as a time of day.
 * @param endTime - End of the shift, as a time of day.
 *
 * @mcp
 */
export const createShift = defineServiceFn({
  input: shiftInput,
  permission: { "people.shifts": "Create" },
  async run(ctx, shift) {
    const created = await service.upsertShift(ctx.asCaller.supabase, {
      ...shift,
      companyId: ctx.company.id,
      createdBy: ctx.auditUserId
    });
    if (created.error || !created.data) {
      return new InternalFailure({
        message: "Failed to create shift",
        cause: created.error
      });
    }
    // A new location shift adds hours to every work center that runs all of
    // the location's shifts.
    await notifyScheduleInputsChanged(
      ctx.company.id,
      "shift",
      "Shift added",
      created.data.id
    );
    return { id: created.data.id };
  }
});

/**
 * Change a work shift's name, times, weekdays or location.
 *
 * @remarks
 * Changes the shift with `id`. Then marks the company's active jobs as
 * needing a new schedule, because the hours people can work have changed.
 * Refused when the shift is not the company's.
 *
 * @param id - The shift to change.
 *
 * @mcp
 */
export const updateShift = defineServiceFn({
  input: shiftInput.extend({ id: z.string().min(1) }),
  // The route gated on create; the write runs under the update policy.
  permission: { "people.shifts": "Edit" },
  async run(ctx, shift) {
    const previous = await ctx.asCaller.supabase
      .from("shift")
      .select("locationId")
      .eq("id", shift.id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (previous.error) {
      return new InternalFailure({
        message: "Failed to update shift",
        cause: previous.error
      });
    }
    const updated = await service.upsertShift(ctx.asCaller.supabase, {
      ...shift,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId
    });
    if (updated.error) {
      return new InternalFailure({
        message: "Failed to update shift",
        cause: updated.error
      });
    }
    if (!updated.data)
      return new NotFoundRefusal({ message: "Shift not found" });
    // A shift moved to another location also changes the hours of the
    // stations it leaves behind, which the shift-scoped notice cannot see.
    const moved =
      previous.data !== null && previous.data.locationId !== shift.locationId;
    await notifyScheduleInputsChanged(
      ctx.company.id,
      moved ? "location" : "shift",
      moved ? "Shift moved to another location" : "Shift hours changed",
      moved ? undefined : shift.id
    );
    return { id: shift.id };
  }
});

/**
 * Change a person's job: title, location, shift, department, manager and time fields.
 *
 * @remarks
 * The project time fields are labor category, FLSA status, officer and
 * timesheet required. Every id is checked against the company, and the
 * person's shift assignment for scheduling is kept in step with the job, in
 * one transaction. Then the company's active jobs are marked as needing a
 * new schedule. Refused when the person, location, shift, department,
 * manager or labor category is not in the company. `locationId`, `isOfficer`
 * and `timesheetRequired` left out keep their stored values.
 *
 * @param employeeId - The person's user id.
 *
 * @mcp
 */
export const updatePersonJob = defineServiceFn({
  input: employeeJobValidator.extend({
    employeeId: z.string().min(1),
    customFields: customFieldValues.optional()
  }),
  permission: { "people.employees": "Edit" },
  async run(ctx, { employeeId, ...job }) {
    const updated = await service.updateEmployeeJob(
      ctx.asSystem.pg,
      employeeId,
      {
        ...job,
        companyId: ctx.company.id,
        updatedBy: ctx.auditUserId
      }
    );
    if (updated.error) {
      return new InternalFailure({
        message: "Failed to update job",
        cause: updated.error
      });
    }
    await notifyScheduleInputsChanged(
      ctx.company.id,
      "employee-shift",
      "Shift assignment changed"
    );
    return { employeeId };
  }
});
// The person timecard page lets anyone with Timecards view clock a person in
// or out (row-level security still asks Create / Edit for someone else's
// entry); adding, changing and deleting an entry state the level the write
// needs. These stay unpublished: an API key with view access must not write
// time.

/** Clock a person in. Refused when they are already clocked in. */
export const clockInPerson = defineServiceFn({
  input: z.object({ employeeId: z.string().min(1) }),
  permission: { "people.timecards": "View" },
  async run(ctx, { employeeId }) {
    const result = await service.clockIn(ctx.asCaller.supabase, {
      employeeId,
      companyId: ctx.company.id,
      createdBy: ctx.auditUserId
    });
    if (result.error)
      return service.timeCardError(ctx, result.error, "Failed to clock in");
    return { employeeId };
  }
});

/** Clock a person out of their open time card entry. */
export const clockOutPerson = defineServiceFn({
  input: z.object({
    employeeId: z.string().min(1),
    note: z.string().optional()
  }),
  permission: { "people.timecards": "View" },
  async run(ctx, { employeeId, note }) {
    const result = await service.clockOut(ctx.asCaller.supabase, {
      employeeId,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId,
      note
    });
    if (result.error) {
      return service.timeCardError(ctx, result.error, "Failed to clock out");
    }
    return { employeeId };
  }
});

/** Add a time card entry for a person. */
export const addPersonTimeCardEntry = defineServiceFn({
  input: z.object({
    employeeId: z.string().min(1),
    clockIn: z.string().min(1),
    clockOut: z.string().optional()
  }),
  permission: { "people.timecards": "Create" },
  async run(ctx, entry) {
    const created = await service.createTimeCardEntry(ctx.asCaller.supabase, {
      employeeId: entry.employeeId,
      companyId: ctx.company.id,
      clockIn: entry.clockIn,
      clockOut: entry.clockOut || null,
      createdBy: ctx.auditUserId
    });
    if (created.error) {
      return new InternalFailure({
        message: "Failed to add entry",
        cause: created.error
      });
    }
    return { id: created.data.id };
  }
});

/** Change a time card entry's times and note. */
export const updatePersonTimeCardEntry = defineServiceFn({
  input: z.object({
    entryId: z.string().min(1),
    clockIn: z.string().min(1),
    clockOut: z.string().optional(),
    note: z.string().optional()
  }),
  permission: { "people.timecards": "Edit" },
  async run(ctx, entry) {
    const updated = await service.updateTimeCardEntry(ctx.asCaller.supabase, {
      entryId: entry.entryId,
      clockIn: entry.clockIn,
      clockOut: entry.clockOut || null,
      note: entry.note || null,
      updatedBy: ctx.auditUserId
    });
    if (updated.error) {
      return new InternalFailure({
        message: "Failed to update entry",
        cause: updated.error
      });
    }
    return { id: entry.entryId };
  }
});

/** Delete a time card entry. */
export const deletePersonTimeCardEntry = defineServiceFn({
  input: z.object({ entryId: z.string().min(1) }),
  permission: { "people.timecards": "Full" },
  async run(ctx, { entryId }) {
    const deleted = await service.deleteTimeCardEntry(
      ctx.asCaller.supabase,
      entryId
    );
    if (deleted.error) {
      return new InternalFailure({
        message: "Failed to delete entry",
        cause: deleted.error
      });
    }
    return { id: entryId };
  }
});

/** Clock the caller in. Refused when they are already clocked in. */
export const clockInSelf = defineServiceFn({
  input: z.object({}),
  permission: "employee",
  async run(ctx) {
    const result = await service.clockIn(ctx.asCaller.supabase, {
      employeeId: ctx.auditUserId,
      companyId: ctx.company.id,
      createdBy: ctx.auditUserId
    });
    if (result.error)
      return service.timeCardError(ctx, result.error, "Failed to clock in");
    return { employeeId: ctx.auditUserId };
  }
});

/**
 * Clock the caller out of their open time card entry, at `clockOut` when
 * given (the "Forgot to clock out?" prompt), else now.
 */
export const clockOutSelf = defineServiceFn({
  input: z.object({
    clockOut: z.string().optional(),
    note: z.string().optional()
  }),
  permission: "employee",
  async run(ctx, { clockOut: at, note }) {
    const result = await service.clockOut(ctx.asCaller.supabase, {
      employeeId: ctx.auditUserId,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId,
      clockOut: at || undefined,
      note: note || undefined
    });
    if (result.error) {
      return service.timeCardError(ctx, result.error, "Failed to clock out");
    }
    return { employeeId: ctx.auditUserId };
  }
});
/**
 * Deactivate a person attribute.
 *
 * @remarks
 * Marks the attribute inactive, so it no longer appears in reads. The stored
 * values stay. Fails when no attribute with `attributeId` can be changed by
 * the caller.
 *
 * @mcp destructive
 */
export const deleteAttribute = defineServiceFn({
  input: z.looseObject({ attributeId: z.string() }),
  permission: { "people.attributes": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteAttribute(
        ctx.asCaller.supabase,
        input.attributeId as never
      )
    );
  }
});

/**
 * Deactivate a person attribute category.
 *
 * @remarks
 * Marks the category inactive, so it no longer appears in reads. Fails when
 * no category with `attributeCategoryId` can be changed by the caller.
 *
 * @mcp destructive
 */
export const deleteAttributeCategory = defineServiceFn({
  input: z.looseObject({ attributeCategoryId: z.string() }),
  permission: { "people.attributes": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteAttributeCategory(
        ctx.asCaller.supabase,
        input.attributeCategoryId as never
      )
    );
  }
});

/**
 * Delete a department.
 *
 * @remarks
 * Removes the department row. Fails when no department with `departmentId`
 * can be deleted by the caller, or when the database refuses the delete.
 *
 * @mcp destructive
 */
export const deleteDepartment = defineServiceFn({
  input: z.looseObject({ departmentId: z.string() }),
  permission: { "people.departments": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteDepartment(
        ctx.asCaller.supabase,
        input.departmentId as never
      )
    );
  }
});

/**
 * Delete a company holiday.
 *
 * @remarks
 * Removes the holiday row, then marks the company's active jobs as needing a
 * new schedule, because the working days changed. Fails when no holiday with
 * `holidayId` can be deleted by the caller.
 *
 * @mcp destructive
 */
export const deleteHoliday = defineServiceFn({
  input: z.looseObject({ holidayId: z.string() }),
  permission: { "people.holidays": "Full" },
  async run(ctx, input) {
    const deleted = unwrap(
      ctx,
      await service.deleteHoliday(
        ctx.asCaller.supabase,
        input.holidayId as never
      )
    );
    if (isServiceError(deleted)) return deleted;
    await notifyScheduleInputsChanged(
      ctx.company.id,
      "location",
      "Company holidays changed"
    );
    return deleted;
  }
});

/**
 * Deactivate a work shift.
 *
 * @remarks
 * Marks the shift inactive, so it no longer appears in shift reads. It does
 * not clear the shift from people already assigned to it. Then marks the
 * company's active jobs as needing a new schedule. Fails when no shift with
 * `shiftId` can be changed by the caller.
 *
 * @mcp destructive
 */
export const deleteShift = defineServiceFn({
  input: z.looseObject({ shiftId: z.string() }),
  permission: { "people.shifts": "Full" },
  async run(ctx, input) {
    const deleted = unwrap(
      ctx,
      await service.deleteShift(ctx.asCaller.supabase, input.shiftId as never)
    );
    if (isServiceError(deleted)) return deleted;
    await notifyScheduleInputsChanged(
      ctx.company.id,
      "shift",
      "Shift removed",
      input.shiftId
    );
    return deleted;
  }
});

/**
 * Get an active person attribute with its category name.
 *
 * @mcp read
 */
export const getAttribute = defineServiceFn({
  input: z.looseObject({ attributeId: z.string() }),
  permission: { "people.attributes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAttribute(
        ctx.asCaller.supabase,
        input.attributeId as never
      )
    );
  }
});

/**
 * List the active attribute categories, each with its active attributes.
 *
 * @remarks
 * Sorted by name. `search` matches the category name.
 *
 * @mcp read
 */
export const getAttributeCategories = defineServiceFn({
  input: z.looseObject({
    search: z.string().nullable().optional(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0)
  }),
  permission: { "people.attributes": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getAttributeCategories(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * Get an attribute category with its active attributes.
 *
 * @param id - The attribute category's id.
 *
 * @mcp read
 */
export const getAttributeCategory = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: { "people.attributes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAttributeCategory(
        ctx.asCaller.supabase,
        input.id as never
      )
    );
  }
});

/**
 * List the data types an attribute can hold.
 *
 * @remarks
 * Each type says whether the value is a boolean, date, number, text, user or
 * file. Pass the type's id as `attributeDataTypeId` to insertAttribute.
 *
 * @mcp read
 */
export const getAttributeDataTypes = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getAttributeDataTypes(ctx.asCaller.supabase)
    );
  }
});

/**
 * Get a department by id.
 *
 * @mcp read
 */
export const getDepartment = defineServiceFn({
  input: z.looseObject({ departmentId: z.string() }),
  permission: { "people.departments": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getDepartment(
        ctx.asCaller.supabase,
        input.departmentId as never
      )
    );
  }
});

/**
 * List every department's id and name, sorted by name.
 *
 * @mcp read
 */
export const getDepartmentsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getDepartmentsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List every department's id, name and parent department id.
 *
 * @remarks
 * Sorted by name. Build the hierarchy from `parentDepartmentId`.
 *
 * @mcp read
 */
export const getDepartmentsTree = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: { "people.departments": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getDepartmentsTree(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get a person's job record: title, location, shift, department and manager.
 *
 * @param employeeId - The person's user id.
 *
 * @mcp read
 */
export const getEmployeeJob = defineServiceFn({
  input: z.looseObject({ employeeId: z.string() }),
  permission: { "people.employees": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getEmployeeJob(
        ctx.asCaller.supabase,
        input.employeeId as never,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a person's summary row from the employee summary view.
 *
 * @param employeeId - The person's user id.
 *
 * @mcp read
 */
export const getEmployeeSummary = defineServiceFn({
  input: z.looseObject({ employeeId: z.string() }),
  permission: { "people.employees": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getEmployeeSummary(
        ctx.asCaller.supabase,
        input.employeeId as never,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a company holiday by id.
 *
 * @mcp read
 */
export const getHoliday = defineServiceFn({
  input: z.looseObject({ holidayId: z.string() }),
  permission: { "people.holidays": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getHoliday(ctx.asCaller.supabase, input.holidayId as never)
    );
  }
});

/**
 * List the company's holidays, earliest date first.
 *
 * @remarks
 * `search` matches the holiday name.
 *
 * @mcp read
 */
export const getHolidays = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "people.holidays": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getHolidays(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * List the years that have company holidays.
 *
 * @mcp read
 */
export const getHolidayYears = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: { "people.holidays": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getHolidayYears(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List the company's people, each with their attribute values.
 *
 * @remarks
 * `search` matches the person's full name. Each person carries `attributes`, keyed by
 * attribute id, with the stored value and its data type.
 *
 * @mcp read
 */
export const getPeople = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "people.employees": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPeople(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * Get an active shift by id.
 *
 * @mcp read
 */
export const getShift = defineServiceFn({
  input: z.looseObject({ shiftId: z.string() }),
  permission: { "people.shifts": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getShift(ctx.asCaller.supabase, input.shiftId as never)
    );
  }
});

/**
 * List the company's active shifts, ordered by location.
 *
 * @remarks
 * `search` matches the shift name.
 *
 * @mcp read
 */
export const getShifts = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "people.shifts": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getShifts(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * List the id and name of active shifts, sorted by name.
 *
 * @param locationId - Only shifts at this location. Null for all locations.
 *
 * @mcp read
 */
export const getShiftsList = defineServiceFn({
  input: z.looseObject({ locationId: z.string().nullable() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getShiftsList(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.locationId as never
      )
    );
  }
});

/**
 * List each person's assigned shift as an employee id and shift id pair.
 *
 * @mcp read
 */
export const getEmployeeShifts = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: { "people.employees": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getEmployeeShifts(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List each person's department as an employee id and department id pair.
 *
 * @mcp read
 */
export const getEmployeeDepartments = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getEmployeeDepartments(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * List a location's active shifts with start time, end time and weekdays.
 *
 * @remarks
 * Sorted by name.
 *
 * @mcp read
 */
export const getShiftsWithTimes = defineServiceFn({
  input: z.looseObject({ locationId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getShiftsWithTimes(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.locationId as never
      )
    );
  }
});

/**
 * Create a person attribute in a category.
 *
 * @remarks
 * The new attribute goes last in its category. Answers the new attribute's
 * `id`.
 *
 * @param attributeDataTypeId - The data type, from getAttributeDataTypes.
 * @param userAttributeCategoryId - The category the attribute belongs to.
 * @param listOptions - The choices, for a list attribute.
 * @param canSelfManage - Whether people may edit their own value.
 *
 * @mcp
 */
export const insertAttribute = defineServiceFn({
  input: z.looseObject({
    name: z.string(),
    attributeDataTypeId: z.number(),
    userAttributeCategoryId: z.string(),
    listOptions: z.array(z.string()).optional(),
    canSelfManage: z.boolean()
  }),
  permission: { "people.attributes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertAttribute(
        ctx.asCaller.supabase,
        payload(ctx, input).withoutCompany().forCreate() as never
      )
    );
  }
});

/**
 * Create a person attribute category.
 *
 * @remarks
 * Answers the new category's `id`.
 *
 *
 * @mcp
 */
export const insertAttributeCategory = defineServiceFn({
  input: z.looseObject({
    name: z.string(),
    emoji: z.string().optional(),
    public: z.boolean()
  }),
  permission: { "people.attributes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertAttributeCategory(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

/**
 * Create a person's job record with a location.
 *
 * @remarks
 * Writes an `employeeJob` row for the person with `id`. Use updatePersonJob
 * to fill in the rest.
 *
 * @param id - The person's user id.
 *
 * @mcp
 */
export const insertEmployeeJob = defineServiceFn({
  input: z.looseObject({ id: z.string(), locationId: z.string() }),
  permission: { "people.employees": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertEmployeeJob(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

/**
 * Change a person attribute's name, list options or self-manage flag.
 *
 * @remarks
 * Changes the attribute with `id`. `listOptions` left out is cleared. Fails
 * when no attribute with `id` can be changed by the caller.
 *
 * @param id - The attribute to change. Required.
 *
 * @mcp
 */
export const updateAttribute = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    name: z.string(),
    listOptions: z.array(z.string()).optional(),
    canSelfManage: z.boolean()
  }),
  permission: { "people.attributes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateAttribute(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

/**
 * Change an attribute category's name, emoji or visibility.
 *
 * @remarks
 * Changes the category with `id`.
 *
 * @mcp
 */
export const updateAttributeCategory = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    name: z.string(),
    emoji: z.string().optional(),
    public: z.boolean()
  }),
  permission: { "people.attributes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateAttributeCategory(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

/**
 * Set the sort order of several attributes.
 *
 * @remarks
 * Writes `sortOrder` on each listed attribute.
 *
 * @param updates - One entry per attribute: its `id` and the new
 *   `sortOrder`.
 *
 * @mcp
 */
export const updateAttributeSortOrder = defineServiceFn({
  input: z.looseObject({
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: { "people.attributes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      ...(await service.updateAttributeSortOrder(
        ctx.asCaller.supabase,
        payload(ctx, input.updates).forUpdate() as never
      ))
    );
  }
});

/**
 * Create a department.
 *
 * @remarks
 * Saves a department with a name and an optional parent department. Answers
 * the new department.
 *
 * @param parentDepartmentId - The department this one sits under.
 *
 * @mcp
 */
export const createDepartment = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    parentDepartmentId: z.string().optional(),
    customFields: z.unknown().optional()
  }),
  permission: { "people.departments": "Create" },
  async run(ctx, input) {
    // A create only creates: an `id` would make the upsert below change
    // an existing record instead.
    const { id: _id, ...fields } = input;
    return unwrap(
      ctx,
      await service.upsertDepartment(
        ctx.asCaller.supabase,
        payload(ctx, fields).forCreate() as never
      )
    );
  }
});

/**
 * Change a department's name or parent.
 *
 * @remarks
 * Changes the department with `id`.
 *
 * @param id - The department to change.
 * @param parentDepartmentId - The department this one sits under.
 *
 * @mcp
 */
export const updateDepartment = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      parentDepartmentId: z.string().optional(),
      customFields: z.unknown().optional(),
      id: z.string().describe("The department to change.").optional()
    })
    .required({ id: true }),
  permission: { "people.departments": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertDepartment(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

/**
 * Create a company holiday.
 *
 * @remarks
 * Saves a holiday with a name and a date. Then marks the company's active
 * jobs as needing a new schedule, because the working days changed.
 *
 * @param id - Leave out. The new holiday gets its own id. Use updateHoliday
 *   to change one.
 * @param date - The day of the holiday, ISO 8601 (YYYY-MM-DD).
 *
 * @mcp
 */
export const createHoliday = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    date: z.string().min(1),
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Leave out. The new holiday gets its own id.")
      .optional()
  }),
  permission: { "people.holidays": "Create" },
  async run(ctx, input) {
    const saved = unwrap(
      ctx,
      await service.upsertHoliday(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
    if (isServiceError(saved)) return saved;
    await notifyScheduleInputsChanged(
      ctx.company.id,
      "location",
      "Company holidays changed"
    );
    return saved;
  }
});

/**
 * Change a company holiday's name or date.
 *
 * @remarks
 * Changes the holiday with `id`, then marks the company's active jobs as
 * needing a new schedule, because the working days changed.
 *
 * @param id - The holiday to change.
 * @param date - The day of the holiday, ISO 8601 (YYYY-MM-DD).
 *
 * @mcp
 */
export const updateHoliday = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      date: z.string().min(1),
      customFields: z.unknown().optional(),
      id: z.string().describe("The holiday to change.").optional()
    })
    .required({ id: true }),
  permission: { "people.holidays": "Edit" },
  async run(ctx, input) {
    const saved = unwrap(
      ctx,
      await service.upsertHoliday(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
    if (isServiceError(saved)) return saved;
    await notifyScheduleInputsChanged(
      ctx.company.id,
      "location",
      "Company holidays changed"
    );
    return saved;
  }
});

/**
 * Add a time card entry for a person.
 *
 * @remarks
 * Answers the new entry's `id`.
 *
 * @param employeeId - The person's user id.
 * @param clockIn - When the person clocked in, as a timestamp.
 * @param clockOut - When the person clocked out. Leave out for an entry that
 *   is still open.
 *
 * @mcp
 */
export const createTimeCardEntry = defineServiceFn({
  input: z.looseObject({
    employeeId: z.string(),
    clockIn: z.string(),
    clockOut: z.string().nullable().optional(),
    note: z.string().nullable().optional()
  }),
  permission: { "people.timecards": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createTimeCardEntry(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

/**
 * Delete a time card entry.
 *
 * @remarks
 * Removes the entry. Fails when no entry with `entryId` can be deleted by
 * the caller.
 *
 * @mcp destructive
 */
export const deleteTimeCardEntry = defineServiceFn({
  input: z.looseObject({ entryId: z.string() }),
  permission: { "people.timecards": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteTimeCardEntry(
        ctx.asCaller.supabase,
        input.entryId as never
      )
    );
  }
});

/**
 * Get a person's open time card entry, the one with no clock-out.
 *
 * @remarks
 * Answers null when the person is not clocked in.
 *
 * @param employeeId - The person's user id.
 *
 * @mcp read
 */
export const getOpenClockEntry = defineServiceFn({
  input: z.looseObject({ employeeId: z.string() }),
  permission: { "people.employees": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getOpenClockEntry(
        ctx.asCaller.supabase,
        input.employeeId as never,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a time card entry by id.
 *
 * @mcp read
 */
export const getTimeCardEntry = defineServiceFn({
  input: z.looseObject({ entryId: z.string() }),
  permission: { "people.timecards": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTimeCardEntry(
        ctx.asCaller.supabase,
        input.entryId as never
      )
    );
  }
});

/**
 * List a person's time card entries, latest clock-in first.
 *
 * @param employeeId - The person's user id.
 * @param from - Only entries that clocked in at or after this time.
 * @param to - Only entries that clocked in at or before this time.
 *
 * @mcp read
 */
export const getTimeCardEntries = defineServiceFn({
  input: z.looseObject({
    employeeId: z.string(),
    from: z.string().optional(),
    to: z.string().optional()
  }),
  permission: { "people.timecards": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTimeCardEntries(
        ctx.asCaller.supabase,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * List the company's time card entries with employee names, latest clock-in first.
 *
 * @remarks
 * `search` matches first or last name.
 *
 * @mcp read
 */
export const getTimecardEntries = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "people.timecards": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getTimecardEntries(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * List the imported payroll totals.
 *
 * @remarks
 * One row per employee and pay period, from the payroll system's export:
 * the gross wages and the hours paid. Newest period first.
 *
 * @mcp read
 */
export const getPayrollPeriodTotals = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0)
  }),
  permission: { "people.payrollTotals": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPayrollPeriodTotals(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * Change a time card entry's clock-in, clock-out or note.
 *
 * @remarks
 * Changes the entry with `entryId`. A field left out is written as null.
 * Fails when no entry with `entryId` can be changed by the caller.
 *
 * @param entryId - The time card entry to change.
 *
 * @mcp
 */
export const updateTimeCardEntry = defineServiceFn({
  input: z.looseObject({
    entryId: z.string(),
    clockIn: z.string().optional(),
    clockOut: z.string().nullable().optional(),
    note: z.string().nullable().optional()
  }),
  permission: { "people.timecards": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateTimeCardEntry(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});
