// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The MES side of a service job: the Service queue, the job page, the clock.
// Spec: `.ai/specs/implemented/2026-10-22-service-jobs-and-returns.md` (MES, phase 2).

import type { Database, Json } from "@carbon/database";
import { getCompanyTimeZone } from "@carbon/database";
import { classify } from "@carbon/database/database-error";
import { serviceJobStatus } from "@carbon/database/lifecycle";
import { round } from "@carbon/database/precision";
import { storage } from "@carbon/files";
import { datetime } from "@carbon/utils/datetime";
import {
  groupServiceTimeRows,
  isServiceJobLocked,
  manualHoursForDay,
  type ServiceTimeRow,
  type ServiceTimeRowJob
} from "@carbon/utils/service-job";
import { textToRichTextDoc } from "@carbon/utils/tiptap";
import { parseAbsolute } from "@internationalized/date";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { erpPosting } from "#/services/erp";

type Client = SupabaseClient<Database>;

/** A job that is not Completed, Invoiced or Cancelled is open. */
const CLOSED_STATUSES = '("Completed","Invoiced","Cancelled")';

const SERVICE_JOB_CARD_COLUMNS =
  "id, serviceJobId, status, coverage, workSite, priority, problem, dueDate, assignee, locationId, createdAt, customer:customer!serviceJob_customerId_fkey(id, name), item:item!serviceJob_itemId_fkey(id, name), trackedEntity:trackedEntity!serviceJob_trackedEntityId_fkey(id, readableId)" as const;

/** The location's open service jobs, newest first. */
export async function getOpenServiceJobsByLocation(
  client: Client,
  companyId: string,
  locationId: string
) {
  return client
    .from("serviceJob")
    .select(SERVICE_JOB_CARD_COLUMNS)
    .eq("companyId", companyId)
    .eq("locationId", locationId)
    .not("status", "in", CLOSED_STATUSES)
    .order("createdAt", { ascending: false });
}

/**
 * The open jobs the user works on `date` (`YYYY-MM-DD`): an assignment for the
 * user on that day, or the user is the job's lead technician.
 */
export async function getServiceJobsAssignedTo(
  client: Client,
  companyId: string,
  userId: string,
  date: string
) {
  const assignments = await client
    .from("serviceJobAssignment")
    .select("serviceJobId")
    .eq("companyId", companyId)
    .eq("employeeId", userId)
    .eq("scheduledDate", date);
  if (assignments.error) return { data: null, error: assignments.error };

  const jobIds = [
    ...new Set((assignments.data ?? []).map((row) => row.serviceJobId))
  ];
  const assignedTo = `assignee.eq.${userId}`;
  return client
    .from("serviceJob")
    .select(SERVICE_JOB_CARD_COLUMNS)
    .eq("companyId", companyId)
    .or(
      jobIds.length > 0
        ? `${assignedTo},id.in.(${jobIds.join(",")})`
        : assignedTo
    )
    .not("status", "in", CLOSED_STATUSES)
    .order("createdAt", { ascending: false });
}

/** How many service jobs are open at the location: the queue's count. */
export async function getOpenServiceJobsCount(
  client: Client,
  companyId: string,
  locationId: string
) {
  return client
    .from("serviceJob")
    .select("id", { count: "exact", head: true })
    .eq("companyId", companyId)
    .eq("locationId", locationId)
    .not("status", "in", CLOSED_STATUSES);
}

/**
 * The units a serial names, for a new job: sold customer assets and units On
 * Rent (the `customerAssets` view). It matches the serial or a tracked
 * entity id. Pass the system client so rented units show without rental
 * agreement access.
 */
export async function getServiceUnitsBySerial(
  client: Client,
  companyId: string,
  serial: string
) {
  const columns =
    "id, assetType, customerId, customerName, serialNumber, itemName, itemReadableIdWithRevision, laborWarrantyEndDate, partsWarrantyEndDate, rentalAgreementReadableId";
  const [bySerial, byEntity] = await Promise.all([
    client
      .from("customerAssets")
      .select(columns)
      .eq("companyId", companyId)
      .eq("serialNumber", serial),
    client
      .from("customerAssets")
      .select(columns)
      .eq("companyId", companyId)
      .eq("trackedEntityId", serial)
  ]);
  if (bySerial.error) return { data: null, error: bySerial.error };
  if (byEntity.error) return { data: null, error: byEntity.error };
  const units = new Map(
    [...bySerial.data, ...byEntity.data].map((unit) => [unit.id, unit])
  );
  return { data: [...units.values()], error: null };
}

/**
 * The unit a new job is on (the `customerAssets` view): a sold customer asset
 * (`Sale`), or a rental line while it is On Rent (`Rental`). Pass the system
 * client, as the serial lookup does.
 */
export async function getServiceUnit(
  client: Client,
  companyId: string,
  unit: { assetType: "Sale" | "Rental"; id: string }
) {
  return client
    .from("customerAssets")
    .select("id, assetType, customerId, itemId, trackedEntityId")
    .eq("id", unit.id)
    .eq("assetType", unit.assetType)
    .eq("companyId", companyId)
    .maybeSingle();
}

/**
 * The number of the rental agreement a rental line is on. Pass the system
 * client: a technician sees it without rental agreement access.
 */
export async function getRentalAgreementNumber(
  client: Client,
  companyId: string,
  rentalAgreementLineId: string
) {
  return client
    .from("rentalAgreementLine")
    .select("rentalAgreement(rentalAgreementId)")
    .eq("id", rentalAgreementLineId)
    .eq("companyId", companyId)
    .maybeSingle();
}

/** One job, with its customer, asset (and warranty dates), item and serial. */
export async function getServiceJob(
  client: Client,
  companyId: string,
  id: string
) {
  return client
    .from("serviceJob")
    .select(
      "*, customer:customer!serviceJob_customerId_fkey(id, name), customerAsset:customerAsset!serviceJob_customerAssetId_fkey(id, laborWarrantyEndDate, partsWarrantyEndDate), item:item!serviceJob_itemId_fkey(id, readableIdWithRevision, name), trackedEntity:trackedEntity!serviceJob_trackedEntityId_fkey(id, readableId)"
    )
    .eq("id", id)
    .eq("companyId", companyId)
    .maybeSingle();
}

/** A job's time entries, newest first. */
export async function getServiceJobTime(
  client: Client,
  companyId: string,
  serviceJobId: string
) {
  return client
    .from("serviceJobTime")
    .select("id, employeeId, entryDate, startTime, endTime, hours")
    .eq("serviceJobId", serviceJobId)
    .eq("companyId", companyId)
    .order("entryDate", { ascending: false })
    .order("createdAt", { ascending: false });
}

/** A job's parts and charges, in the order they were added. */
export async function getServiceJobItems(
  client: Client,
  companyId: string,
  serviceJobId: string
) {
  return client
    .from("serviceJobItem")
    .select(
      "id, lineType, quantity, unitOfMeasureCode, item:item!serviceJobItem_itemId_fkey(id, name, readableIdWithRevision)"
    )
    .eq("serviceJobId", serviceJobId)
    .eq("companyId", companyId)
    .order("createdAt", { ascending: true });
}

/**
 * Inserts a job a technician opened on the floor: the next `serviceJob`
 * number, In Progress, with the technician as its lead. The caller checks
 * that every id is the company's.
 */
export async function insertServiceJob(
  client: Client,
  args: {
    customerId: string;
    customerAssetId: string | null;
    rentalAgreementLineId: string | null;
    itemId: string | null;
    trackedEntityId: string | null;
    locationId: string;
    workSite: Database["public"]["Enums"]["serviceWorkSite"];
    coverage: Database["public"]["Enums"]["serviceCoverage"];
    problem: string;
    assignee: string;
    /** The company's `serviceLaborBillRate`, copied onto the job. */
    laborBillRate: number | null;
    companyId: string;
    createdBy: string;
  }
): Promise<{
  data: { id: string; serviceJobId: string } | null;
  error: PostgrestError | null;
}> {
  const sequence = await client.rpc("get_next_sequence", {
    sequence_name: "serviceJob",
    company_id: args.companyId
  });
  if (sequence.error || !sequence.data) {
    return {
      data: null,
      error:
        sequence.error ??
        ({
          message: "Failed to generate the service job number"
        } as PostgrestError)
    };
  }

  return client
    .from("serviceJob")
    .insert({
      serviceJobId: sequence.data,
      status: "In Progress",
      customerId: args.customerId,
      customerAssetId: args.customerAssetId,
      rentalAgreementLineId: args.rentalAgreementLineId,
      itemId: args.itemId,
      trackedEntityId: args.trackedEntityId,
      locationId: args.locationId,
      workSite: args.workSite,
      coverage: args.coverage,
      billingMethod: "Time and Materials",
      laborBillRate: args.laborBillRate,
      priority: "Medium",
      // Typed on the floor as plain text; the job holds rich text.
      problem: textToRichTextDoc(args.problem) as Json | null,
      assignee: args.assignee,
      companyId: args.companyId,
      createdBy: args.createdBy,
      updatedBy: args.createdBy
    })
    .select("id, serviceJobId")
    .single();
}

/**
 * The ERP's refusal of a time entry while the company has no labor cost rate,
 * word for word (`SERVICE_LABOR_COST_RATE_MISSING`).
 */
export const SERVICE_LABOR_COST_RATE_MISSING =
  "Set the labor cost rate in Settings → Service.";

/**
 * The company's service labor rates (Settings → Service), per hour in the
 * base currency: `costRate` posts a time entry's cost, `billRate` is copied
 * onto a new job. Either is null while it is not set.
 */
export async function getServiceLaborRates(client: Client, companyId: string) {
  const settings = await client
    .from("companySettings")
    .select("serviceLaborCostRate, serviceLaborBillRate")
    .eq("id", companyId)
    .maybeSingle();
  const rate = (value: number | null | undefined) =>
    value === null || value === undefined ? null : Number(value);
  return {
    data: {
      costRate: rate(settings.data?.serviceLaborCostRate),
      billRate: rate(settings.data?.serviceLaborBillRate)
    },
    error: settings.error
  };
}

/** The photos and other files of a job, from the company's private bucket. */
export async function getServiceJobFiles(
  client: Client,
  companyId: string,
  serviceJobId: string
) {
  return storage(client)
    .company(companyId)
    .list(`${companyId}/service-job/${serviceJobId}`);
}

/**
 * The employee's running clock, on any job: one at most, by the unique index
 * `serviceJobTime_open_clock_key`.
 */
export async function getRunningServiceClock(
  client: Client,
  args: { employeeId: string; companyId: string }
) {
  return client
    .from("serviceJobTime")
    .select(
      "id, serviceJobId, startTime, serviceJob:serviceJob!serviceJobTime_serviceJobId_fkey(id, serviceJobId)"
    )
    .eq("employeeId", args.employeeId)
    .eq("companyId", args.companyId)
    .not("startTime", "is", null)
    .is("endTime", null)
    .order("startTime", { ascending: false })
    .limit(1)
    .maybeSingle();
}

/** The message for a second Start: the unique index refused the row. */
export const CLOCK_ALREADY_RUNNING =
  "Your clock is already running on another job. Stop it first.";

/** True when an insert hit the one-running-clock-per-employee index. */
export function isRunningClockConflict(error: PostgrestError | null) {
  const failure = classify(error);
  return (
    failure?.kind === "duplicate" &&
    failure.constraint === "serviceJobTime_open_clock_key"
  );
}

/**
 * Starts the employee's clock on a job: a time entry with a start time and no
 * hours yet, dated the company's today.
 */
export async function startServiceClock(
  client: Client,
  args: {
    serviceJobId: string;
    employeeId: string;
    billable: boolean;
    companyId: string;
    createdBy: string;
  }
) {
  const timeZone = await getCompanyTimeZone(client, args.companyId);
  return client
    .from("serviceJobTime")
    .insert({
      serviceJobId: args.serviceJobId,
      employeeId: args.employeeId,
      billable: args.billable,
      entryDate: datetime.today(timeZone).toString(),
      startTime: datetime.timestamp(),
      hours: 0,
      companyId: args.companyId,
      createdBy: args.createdBy
    })
    .select("id")
    .single();
}

/**
 * The hours between two instants, rounded to the internal scale. Never
 * negative: a clock stopped before it started (a skewed device) is 0.
 */
export function clockHours(startTime: string, endTime: string): number {
  const elapsed = parseAbsolute(endTime, "UTC").compare(
    parseAbsolute(startTime, "UTC")
  );
  return Math.max(0, round(elapsed / 3_600_000));
}

/**
 * Stops the employee's running clock: its end time, its hours, and the
 * company's day it started on. Returns the stopped entry, or null when no
 * clock was running.
 */
export async function stopServiceClock(
  client: Client,
  args: { employeeId: string; companyId: string; updatedBy: string }
): Promise<{
  data: { id: string; serviceJobId: string; hours: number } | null;
  error: PostgrestError | null;
}> {
  const running = await getRunningServiceClock(client, args);
  if (running.error) return { data: null, error: running.error };
  if (!running.data?.startTime) return { data: null, error: null };

  const timeZone = await getCompanyTimeZone(client, args.companyId);
  const endTime = datetime.timestamp();
  const hours = clockHours(running.data.startTime, endTime);
  const stopped = await client
    .from("serviceJobTime")
    .update({
      endTime,
      hours,
      entryDate: datetime
        .businessDay(running.data.startTime, timeZone)
        .toString(),
      updatedBy: args.updatedBy,
      updatedAt: endTime
    })
    .eq("id", running.data.id)
    .eq("companyId", args.companyId)
    .is("endTime", null)
    .select("id, serviceJobId, hours")
    .single();
  return stopped;
}

/** Sets a job's status, for the Start of the first clock on an Open job. */
export async function updateServiceJobStatus(
  client: Client,
  args: {
    serviceJobId: string;
    status: Database["public"]["Enums"]["serviceJobStatus"];
    companyId: string;
    updatedBy: string;
  }
) {
  const updated = await client
    .from("serviceJob")
    .update({
      status: args.status,
      updatedBy: args.updatedBy,
      updatedAt: datetime.timestamp()
    })
    .eq("id", args.serviceJobId)
    .eq("companyId", args.companyId)
    .in("status", serviceJobStatus.from(args.status))
    .select("id")
    .maybeSingle();
  if (!updated.error && !updated.data) {
    return {
      data: null,
      error: { message: serviceJobStatus.refusal(null, args.status) }
    };
  }
  return updated;
}

/** The job fields a technician sets from the MES. */
export type ServiceJobTechnicianUpdate = {
  findings?: Json;
  resolution?: Json;
  repairable?: boolean | null;
};

/** Writes the technician's findings, resolution or repairable flag. */
export async function updateServiceJobFields(
  client: Client,
  args: {
    serviceJobId: string;
    companyId: string;
    updatedBy: string;
    values: ServiceJobTechnicianUpdate;
  }
) {
  return client
    .from("serviceJob")
    .update({
      ...args.values,
      updatedBy: args.updatedBy,
      updatedAt: datetime.timestamp()
    })
    .eq("id", args.serviceJobId)
    .eq("companyId", args.companyId)
    .select("id")
    .single();
}

/**
 * Posts the job's time cost in the ERP (`post-service-job`, `post-time`): it
 * reconciles every closed entry's journal with its hours. Idempotent, so call
 * it after any write to the job's time. Callers pass the service role: it
 * follows a write the request already made, which a refusal would orphan.
 */
export async function postServiceJobTime(
  client: Client,
  args: { serviceJobId: string; companyId: string; userId: string }
) {
  return erpPosting(
    "post-service-job",
    { client, companyId: args.companyId, userId: args.userId },
    {
      action: "post-time",
      serviceJobId: args.serviceJobId
    }
  );
}

/**
 * Completes the job in the ERP (`post-service-job`): posts its time to the
 * coverage account.
 */
export async function completeServiceJob(
  client: Client,
  args: {
    serviceJobId: string;
    companyId: string;
    userId: string;
  }
) {
  return erpPosting(
    "post-service-job",
    { client, companyId: args.companyId, userId: args.userId },
    {
      action: "complete",
      serviceJobId: args.serviceJobId
    }
  );
}

// --- My Time ----------------------------------------------------------------

type ServiceJobOfRow = {
  id: string;
  serviceJobId: string;
  status: Database["public"]["Enums"]["serviceJobStatus"];
  customer: { name: string } | null;
};

const serviceJobOf = (serviceJob: ServiceJobOfRow): ServiceTimeRowJob => ({
  id: serviceJob.id,
  serviceJobId: serviceJob.serviceJobId,
  status: serviceJob.status,
  customerName: serviceJob.customer?.name ?? null
});

/**
 * The employee's service week on My Time, as the ERP's: one row per job with
 * time or an assignment in the week (`rows`), and every open job in the
 * company, which **Add** offers (`jobs`): anyone may log time on a job, not
 * only its assignee. Three reads, whatever the number of jobs.
 */
export async function getServiceTimeWeek(
  client: Client,
  args: { companyId: string; employeeId: string; from: string; to: string }
): Promise<{
  rows: ServiceTimeRow[];
  jobs: ServiceTimeRowJob[];
  error: PostgrestError | null;
}> {
  const [time, assignments, openJobs] = await Promise.all([
    client
      .from("serviceJobTime")
      .select(
        "entryDate, hours, startTime, createdAt, serviceJob:serviceJob!serviceJobTime_serviceJobId_fkey!inner(id, serviceJobId, status, customer:customer!serviceJob_customerId_fkey(name))"
      )
      .eq("employeeId", args.employeeId)
      .eq("companyId", args.companyId)
      .gte("entryDate", args.from)
      .lte("entryDate", args.to),
    client
      .from("serviceJobAssignment")
      .select(
        "serviceJob:serviceJob!serviceJobAssignment_serviceJobId_fkey!inner(id, serviceJobId, status, customer:customer!serviceJob_customerId_fkey(name))"
      )
      .eq("employeeId", args.employeeId)
      .eq("companyId", args.companyId)
      .gte("scheduledDate", args.from)
      .lte("scheduledDate", args.to),
    client
      .from("serviceJob")
      .select(
        "id, serviceJobId, status, customer:customer!serviceJob_customerId_fkey(name)"
      )
      .eq("companyId", args.companyId)
      .not("status", "in", CLOSED_STATUSES)
  ]);

  const rows = groupServiceTimeRows(
    (time.data ?? []).map((entry) => ({
      entryDate: entry.entryDate,
      hours: entry.hours,
      startTime: entry.startTime,
      createdAt: entry.createdAt,
      job: serviceJobOf(entry.serviceJob)
    })),
    (assignments.data ?? []).map((assignment) => ({
      job: serviceJobOf(assignment.serviceJob)
    }))
  );

  const jobs = new Map<string, ServiceTimeRowJob>();
  for (const serviceJob of openJobs.data ?? []) {
    if (!isServiceJobLocked(serviceJob.status)) {
      jobs.set(serviceJob.id, serviceJobOf(serviceJob));
    }
  }

  return {
    rows,
    jobs: [...jobs.values()].sort((a, b) =>
      a.serviceJobId.localeCompare(b.serviceJobId)
    ),
    error: time.error ?? assignments.error ?? openJobs.error ?? null
  };
}

/** The ERP's refusal of a closed job, word for word. */
export const SERVICE_JOB_CLOSED =
  "This job is closed. A Completed, Invoiced or Cancelled job cannot change.";

/** The ERP's warning for a total below the day's clock time, word for word. */
export const SERVICE_DAY_HAS_CLOCK_TIME =
  "This day has clock time on the job. Edit it on the job.";

/**
 * My Time: sets an employee's total hours on a job for one day, by the ERP's
 * rules (`setServiceJobDayHours`). The difference from the day's clock
 * entries goes to the day's one manual entry (no clock): saved, added
 * (billable when the job is Billable), or removed at 0. A total below the clock entries writes nothing
 * (`saved: false`) and comes back as `warning`. Refuses a Completed, Invoiced
 * or Cancelled job, a company with no labor cost rate, and a day with two
 * manual entries. The caller posts the job's time cost after a save. Any employee may log
 * time on any open job, as on the clock.
 *
 * `client` is the service role: every read and write is scoped to
 * `companyId` here, which is the ownership check.
 */
export async function saveServiceDayHours(
  client: Client,
  args: {
    companyId: string;
    userId: string;
    employeeId: string;
    serviceJobId: string;
    entryDate: string;
    hours: number;
  }
): Promise<{
  data: { saved: boolean; warning: string | null } | null;
  error: { message: string; cause?: PostgrestError } | null;
}> {
  const refused = (message: string, cause?: PostgrestError) => ({
    data: null,
    error: { message, cause }
  });

  const job = await client
    .from("serviceJob")
    .select("id, status, coverage")
    .eq("id", args.serviceJobId)
    .eq("companyId", args.companyId)
    .maybeSingle();
  if (job.error) {
    return refused("Failed to load the service job", job.error);
  }
  if (!job.data) return refused("Service job not found");
  if (isServiceJobLocked(job.data.status)) return refused(SERVICE_JOB_CLOSED);

  const rates = await getServiceLaborRates(client, args.companyId);
  if (rates.error) {
    return refused("Failed to load the company settings", rates.error);
  }
  if (rates.data.costRate === null) {
    return refused(SERVICE_LABOR_COST_RATE_MISSING);
  }

  const day = await client
    .from("serviceJobTime")
    .select("id, hours, startTime")
    .eq("serviceJobId", job.data.id)
    .eq("companyId", args.companyId)
    .eq("employeeId", args.employeeId)
    .eq("entryDate", args.entryDate)
    .order("createdAt")
    .order("id");
  if (day.error) return refused("Failed to load the day's time", day.error);
  const entries = (day.data ?? []).map((entry) => ({
    id: entry.id,
    hours: Number(entry.hours),
    startTime: entry.startTime
  }));

  const manual = manualHoursForDay(entries, args.hours);
  if (manual === null) {
    return {
      data: { saved: false, warning: SERVICE_DAY_HAS_CLOCK_TIME },
      error: null
    };
  }
  const manualEntries = entries.filter((entry) => !entry.startTime);
  if (manualEntries.length > 1) {
    return refused(
      "This day has more than one entry on the job. Edit it on the job."
    );
  }
  const existing = manualEntries[0];
  const saved = { data: { saved: true, warning: null }, error: null };

  if (manual === 0) {
    if (existing) {
      const deleted = await client
        .from("serviceJobTime")
        .delete()
        .eq("id", existing.id)
        .eq("companyId", args.companyId);
      if (deleted.error) {
        return refused("Failed to save the hours", deleted.error);
      }
    }
    return saved;
  }

  if (existing) {
    const updated = await client
      .from("serviceJobTime")
      .update({
        hours: manual,
        updatedBy: args.userId,
        updatedAt: datetime.timestamp()
      })
      .eq("id", existing.id)
      .eq("companyId", args.companyId);
    if (updated.error) {
      return refused("Failed to save the hours", updated.error);
    }
    return saved;
  }

  const inserted = await client.from("serviceJobTime").insert({
    companyId: args.companyId,
    serviceJobId: job.data.id,
    employeeId: args.employeeId,
    entryDate: args.entryDate,
    hours: manual,
    billable: job.data.coverage === "Billable",
    createdBy: args.userId
  });
  if (inserted.error) {
    return refused("Failed to save the hours", inserted.error);
  }
  return saved;
}
