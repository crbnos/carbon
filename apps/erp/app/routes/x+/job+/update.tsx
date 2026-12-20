// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { toResult } from "@carbon/api/service-fn.server";
import { authorize } from "@carbon/auth/auth.server";
import { Result } from "@carbon/database/postgrest";
import { ValidationRefusal } from "@carbon/database/refusal";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";
import type { deadlineTypes } from "~/modules/production/production.models";
import { startBackgroundBulkAction } from "~/utils/table-jobs.server";

// The jobs table's bulk actions and the job properties panel: one field of
// one or more jobs per post. The table's Delete posts `allMatching` in place
// of the ids for every matching job.
const updateForm = z.object({
  ids: zfd.repeatableOfType(z.string()),
  field: z.enum([
    "delete",
    "itemId",
    "deadlineType",
    "dueDate",
    "quantity",
    "scrapQuantity",
    "salesOrderId",
    "salesOrderLineId",
    "customerId",
    "jobId",
    "locationId",
    "storageUnitId",
    "startDate",
    "unitOfMeasureCode",
    "chargeNumber"
  ]),
  value: zfd.text(z.string().optional()),
  allMatching: zfd.text(z.string().optional())
});

const invalid = (message: string) =>
  toResult(Result.err(new ValidationRefusal({ message: message })));

export async function action(args: ActionFunctionArgs) {
  const input = await validator(updateForm).request(args);
  if ("invalid" in input) return input.invalid;
  const { ids, field, value, allMatching } = input.data;

  // Every matching row: the background job deletes the Draft, Planned, Due
  // Today and Overdue jobs (deleteJobs, as for a selection) and skips the rest.
  if (field === "delete") {
    const started = await startBackgroundBulkAction(
      args.request,
      "jobs.delete",
      { allMatching },
      {}
    );
    if (started) return started;
  }

  const job = (await authorize(args.request)).api.production;

  switch (field) {
    case "delete":
      return job.deleteJobs({ ids });
    case "itemId":
      if (!value) return invalid("Invalid form data");
      return job.setJobItem({ ids, itemId: value });
    case "dueDate":
      return job.setJobDeadline({ ids, dueDate: value ?? null });
    case "deadlineType":
      return job.setJobDeadline({
        ids,
        deadlineType: value as (typeof deadlineTypes)[number]
      });
    case "quantity":
    case "scrapQuantity":
      return job.setJobQuantity({ ids, [field]: Number(value) });
    case "salesOrderId":
      // Linking goes through the line; the order alone can only be cleared.
      if (value) return invalid(`Invalid value: ${value} for field: ${field}`);
      return job.setJobSalesOrderLine({ ids, salesOrderLineId: null });
    case "salesOrderLineId":
      return job.setJobSalesOrderLine({ ids, salesOrderLineId: value ?? null });
    case "chargeNumber": {
      // The charge number picker posts "projectId|projectElementId".
      const [projectId = "", projectElementId = ""] = (value ?? "").split("|");
      return job.setJobChargeNumber({
        ids,
        projectId: projectId || null,
        projectElementId: projectElementId || null
      });
    }
    case "jobId":
      if (!value) return invalid("Job ID is required");
      return job.setJobFields({ ids, jobId: value });
    case "locationId":
      if (!value) return invalid("Location is required");
      return job.setJobFields({ ids, locationId: value });
    case "unitOfMeasureCode":
      if (!value) return invalid("Unit of measure is required");
      return job.setJobFields({ ids, unitOfMeasureCode: value });
    case "customerId":
      return job.setJobFields({ ids, customerId: value ?? null });
    case "storageUnitId":
      return job.setJobFields({ ids, storageUnitId: value ?? null });
    case "startDate":
      return job.setJobFields({ ids, startDate: value ?? null });
  }
}
