// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The tag route (`x+/partial-id-tags.new.tsx`): the second request of a Log
// completed with partial ID tags on, after the quantity is logged. It saves
// one tag per line and queues their print jobs. It cannot see the logged
// quantity, so it does not check the lines' total.

import type { Database } from "@carbon/database";
import { batchTrigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";
import { data } from "react-router";
import { partialIdTagsValidator } from "#/services/models";
import { insertPartialIdTags } from "#/services/partial-id-tags.service";

const logger = getLogger("mes", "partial-id-tags");

const answer = (message: string, status: 400 | 404 | 422 | 500) =>
  data({ success: false as const, message }, { status });

export async function savePartialIdTags(
  client: SupabaseClient<Database>,
  {
    request,
    companyId,
    userId
  }: { request: Request; companyId: string; userId: string }
) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = undefined;
  }
  const parsed = partialIdTagsValidator.safeParse(body);
  if (!parsed.success) {
    logger.warning("Invalid partial ID tags", {
      companyId,
      issues: parsed.error.issues
    });
    return answer("Invalid partial ID tags", 400);
  }
  const { jobOperationId, trackedEntityId, printerRouteId, lines } =
    parsed.data;

  const operation = await client
    .from("jobOperation")
    .select(
      "id, jobId, jobMakeMethodId, workCenterId, job(locationId), jobMakeMethod(itemId, requiresSerialTracking, requiresBatchTracking, item(unitOfMeasureCode))"
    )
    .eq("id", jobOperationId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (operation.error) {
    logger.error("Failed to read the operation for partial ID tags", {
      companyId,
      jobOperationId,
      error: operation.error
    });
    return answer("Failed to read the operation", 500);
  }
  const op = operation.data;
  if (!op) return answer("Operation not found", 404);

  const makeMethod = op.jobMakeMethod;
  if (makeMethod?.requiresSerialTracking) {
    return answer("Partial ID tags are not for serial-tracked parts", 422);
  }

  let lotId: string | null = null;
  if (trackedEntityId) {
    if (!makeMethod?.requiresBatchTracking) {
      return answer("Only a batch-tracked part names a lot", 422);
    }
    // The lot on the operator's screen, if it is this operation's and still
    // open (as `requestUnit` in `x+/material-request.new.tsx` reads it).
    const { jobMakeMethodId } = op;
    if (!jobMakeMethodId) {
      return answer("The lot is not open on this operation", 422);
    }
    const lot = await client
      .from("trackedEntity")
      .select("id")
      .eq("id", trackedEntityId)
      .eq("companyId", companyId)
      .eq("attributes->>Job Make Method", jobMakeMethodId)
      .not("status", "in", "(Consumed,Scrapped)")
      .maybeSingle();
    if (lot.error) {
      logger.error("Failed to read the lot for partial ID tags", {
        companyId,
        jobOperationId,
        trackedEntityId,
        error: lot.error
      });
      return answer("Failed to read the lot", 500);
    }
    if (!lot.data) return answer("The lot is not open on this operation", 422);
    lotId = lot.data.id;
  }

  const inserted = await insertPartialIdTags(
    client,
    lines.map((line, index) => ({
      companyId,
      jobId: op.jobId,
      jobOperationId: op.id,
      // The operation's part: a sub-assembly operation tags its own part.
      itemId: makeMethod?.itemId ?? null,
      trackedEntityId: lotId,
      quantity: line.quantity,
      unitOfMeasureCode: makeMethod?.item?.unitOfMeasureCode ?? null,
      containerNumber: index + 1,
      containerCount: lines.length,
      remarks: line.remarks?.trim() || null,
      createdBy: userId
    }))
  );
  if (inserted.error) {
    logger.error("Failed to save the partial ID tags", {
      companyId,
      jobOperationId,
      error: inserted.error
    });
    return answer("Failed to save the partial ID tags", 500);
  }
  const tags = [...inserted.data].sort(
    (a, b) => a.containerNumber - b.containerNumber
  );

  // The tags are saved: a print that cannot be queued is reported, never a
  // failure. Reprint from the tag list prints them later.
  let printFailed = false;
  if (printerRouteId) {
    try {
      await batchTrigger(
        "print-job",
        tags.map((tag) => ({
          payload: {
            sourceDocument: "PartialIdTag",
            sourceDocumentId: tag.id,
            companyId,
            userId,
            locationId: op.job?.locationId ?? undefined,
            workCenterId: op.workCenterId ?? undefined,
            printerRouteId
          }
        }))
      );
    } catch (error) {
      logger.error("Failed to queue the partial ID tag print jobs", {
        companyId,
        jobOperationId,
        printerRouteId,
        error
      });
      printFailed = true;
    }
  }

  return {
    success: true as const,
    tags: tags.map(({ id, partialIdTagId }) => ({ id, partialIdTagId })),
    printFailed
  };
}
