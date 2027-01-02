// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The tag route (`x+/partial-id-tags.new.tsx`): the second request of a Log
// completed with partial ID tags on, after the quantity is logged. It saves
// one tag per line of the log it names, and queues their print jobs. And the
// tags of a PDF or ZPL download (`file+/partial-id-tag+/`), each recorded as
// printed.

import type { Database } from "@carbon/database";
import { classify } from "@carbon/database/database-error";
import { equals, round } from "@carbon/database/precision";
import type { PartialIdTagLabelItem } from "@carbon/documents/labels";
import { batchTrigger } from "@carbon/jobs";
import { loadPartialIdTagLabels } from "@carbon/lib/partial-id-tag-label.server";
import { recordPartialIdTagPrints } from "@carbon/lib/partial-id-tag-print.server";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";
import { data } from "react-router";
import { partialIdTagsValidator } from "#/services/models";
import { abilityBlockRefusal } from "#/services/operations.service";
import {
  getLogTagCount,
  getPartialIdTagsBySaveKey,
  getTaggedLog,
  insertPartialIdTags
} from "#/services/partial-id-tags.service";
import { MAX_PARTIAL_ID_TAGS } from "#/utils/partialIdTags";

const logger = getLogger("mes", "partial-id-tags");

type Clients = {
  /** The operator's own client: reads the operation and the lot. */
  client: SupabaseClient<Database>;
  /** Inserts the tags. */
  serviceRole: SupabaseClient<Database>;
};

const answer = (message: string, status: 400 | 403 | 404 | 422 | 500) =>
  data({ success: false as const, message }, { status });

/** A request the route refuses: logged as a warning, never a failure. */
const refuse = (
  message: string,
  status: 403 | 404 | 422,
  context: Record<string, unknown>
) => {
  logger.warning("Partial ID tags refused: {message}", { message, ...context });
  return answer(message, status);
};

/** A second set for a log: one log gets one set of tags. */
const ALREADY_TAGGED = "This log is tagged already";

/**
 * Saves one tag per line of a log, then queues their prints. The operation,
 * its part, the lot and the log are read as the operator and checked here:
 * the log is the operator's own Production quantity on this operation, its
 * quantity is the lines' rounded total, and it has no tags yet. The tags are
 * inserted as the service role, because no API caller writes one. The
 * quantities and remarks are as sent. A resent save (its `saveKey`) answers
 * the tags it already saved. Refused under an ability Block, as every
 * production write is.
 *
 * Answers `printFailed`: `false` when the prints were queued (or none was
 * asked for), `true` when they could not be queued, and `null` when a resend
 * answers a save that already committed: this request queued nothing, and it
 * cannot know whether the first one did.
 */
export async function savePartialIdTags(
  { client, serviceRole }: Clients,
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
  const {
    saveKey,
    productionQuantityId,
    jobOperationId,
    trackedEntityId,
    printerRouteId,
    lines
  } = parsed.data;

  // A save that committed but whose answer was lost is sent again by Try
  // again with the same key: it answers the tags it saved, never a second set
  // under new numbers. Its prints are not queued again: one may have printed,
  // and Reprint in the tag list prints a lost one. A resend with different
  // lines also answers the first save's tags: the key names the save, and
  // the first one stands.
  const saved = async () => {
    const read = await getPartialIdTagsBySaveKey(serviceRole, {
      companyId,
      saveKey
    });
    if (read.error) {
      logger.error("Failed to read a save's partial ID tags", {
        companyId,
        jobOperationId,
        error: read.error
      });
      return answer("Failed to save the partial ID tags", 500);
    }
    if (read.data.length === 0) return null;
    if (
      read.data.some(
        (tag) =>
          tag.jobOperationId !== jobOperationId ||
          tag.productionQuantityId !== productionQuantityId ||
          tag.createdBy !== userId
      )
    ) {
      return refuse("This save is another log's", 422, {
        companyId,
        jobOperationId
      });
    }
    return {
      success: true as const,
      tags: read.data.map(({ id, partialIdTagId }) => ({ id, partialIdTagId })),
      printFailed: null
    };
  };
  const resent = await saved();
  if (resent) return resent;

  const refusal = {
    companyId,
    jobOperationId,
    productionQuantityId,
    trackedEntityId
  };

  const blocked = await abilityBlockRefusal(serviceRole, {
    operationId: jobOperationId,
    employeeId: userId,
    companyId
  });
  if (blocked) return refuse(blocked, 403, refusal);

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
  if (!op) return refuse("Operation not found", 404, refusal);

  const makeMethod = op.jobMakeMethod;
  if (makeMethod?.requiresSerialTracking) {
    return refuse(
      "Partial ID tags are not for serial-tracked parts",
      422,
      refusal
    );
  }

  // A batch part's tag names its lot: without one, it says nothing of what
  // the container holds.
  if (makeMethod?.requiresBatchTracking && !trackedEntityId) {
    return refuse("Name the batch lot to tag", 422, refusal);
  }

  let lotId: string | null = null;
  if (trackedEntityId) {
    if (!makeMethod?.requiresBatchTracking) {
      return refuse("Only a batch-tracked part names a lot", 422, refusal);
    }
    // The lot on the operator's screen, if it is this operation's and still
    // open (as `requestUnit` in `x+/material-request.new.tsx` reads it).
    const { jobMakeMethodId } = op;
    if (!jobMakeMethodId) {
      return refuse("The lot is not open on this operation", 422, refusal);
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
    if (!lot.data) {
      return refuse("The lot is not open on this operation", 422, refusal);
    }
    lotId = lot.data.id;
  }

  // The log the dialog just recorded. The tags are evidence of it, so they
  // hold what it holds: no more, no less, and only once.
  const log = await getTaggedLog(client, { companyId, productionQuantityId });
  if (log.error) {
    logger.error("Failed to read the log for partial ID tags", {
      companyId,
      jobOperationId,
      productionQuantityId,
      error: log.error
    });
    return answer("Failed to read the log", 500);
  }
  if (!log.data) return refuse("Log not found", 404, refusal);
  if (log.data.type !== "Production") {
    return refuse("Only a completed quantity is tagged", 422, refusal);
  }
  if (log.data.jobOperationId !== op.id) {
    return refuse("The log is another operation's", 422, refusal);
  }
  if (log.data.createdBy !== userId) {
    return refuse("The log is another operator's", 422, refusal);
  }
  const total = round(lines.reduce((sum, line) => sum + line.quantity, 0));
  if (!equals(total, log.data.quantity)) {
    return refuse(
      "The tags do not add up to the logged quantity",
      422,
      refusal
    );
  }
  const tagged = await getLogTagCount(serviceRole, {
    companyId,
    productionQuantityId
  });
  if (tagged.error) {
    logger.error("Failed to read the log's partial ID tags", {
      companyId,
      jobOperationId,
      productionQuantityId,
      error: tagged.error
    });
    return answer("Failed to save the partial ID tags", 500);
  }
  if ((tagged.count ?? 0) > 0) {
    // A resend whose first read came before its own first save committed:
    // that save tagged the log since, so answer its tags, not a refusal.
    const first = await saved();
    if (first) return first;
    return refuse(ALREADY_TAGGED, 422, refusal);
  }

  const inserted = await insertPartialIdTags(
    serviceRole,
    lines.map((line, index) => ({
      companyId,
      jobId: op.jobId,
      jobOperationId: op.id,
      productionQuantityId,
      // The operation's part: a sub-assembly operation tags its own part.
      itemId: makeMethod?.itemId ?? null,
      trackedEntityId: lotId,
      quantity: line.quantity,
      unitOfMeasureCode: makeMethod?.item?.unitOfMeasureCode ?? null,
      containerNumber: index + 1,
      containerCount: lines.length,
      remarks: line.remarks?.trim() || null,
      saveKey,
      createdBy: userId
    }))
  );
  // A save that raced another: a unique key refused it. A resend of the same
  // save (its key) answers the first one's tags; another set for the log is
  // refused, as it would be had it come second.
  if (classify(inserted.error)?.kind === "duplicate") {
    const first = await saved();
    if (first) return first;
    return refuse(ALREADY_TAGGED, 422, refusal);
  }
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
  // failure. The outcome offers their downloads, and the operation view's tag
  // list reprints them.
  let printFailed: boolean | null = false;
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

/**
 * A PDF or ZPL download (`?ids=a,b`, the routes under `file+/partial-id-tag+/`)
 * of the company's Active tags: reads them, makes the file with `render`, then
 * records each tag as downloaded by the operator, as a download leaves no
 * other trace. A print record means the file was made: a failed render
 * records nothing, and a failed record sends no file. Each failure is a logged
 * 500. A void tag is never printed again. Pass the service role, as the print
 * queue reads: a tag prints the job's customer, which an operator without
 * Sales cannot read. So only a signed-in person downloads: an API key, which
 * reaches the route with any grant in the company, is refused with a 403.
 * Every read and write names the company.
 */
export async function makePartialIdTagDownload<File>(
  serviceRole: SupabaseClient<Database>,
  {
    request,
    caller,
    companyId,
    userId,
    output,
    render
  }: {
    request: Request;
    caller: "session" | "apiKey";
    companyId: string;
    userId: string;
    output: "PDF" | "ZPL";
    render: (labels: PartialIdTagLabelItem[]) => Promise<File>;
  }
): Promise<{ file: File } | { refused: Response }> {
  if (caller !== "session") {
    logger.warning("Refused an API key a partial ID tag download", {
      companyId,
      output
    });
    return { refused: new Response("Forbidden", { status: 403 }) };
  }

  const ids = [
    ...new Set(
      (new URL(request.url).searchParams.get("ids") ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean)
    )
  ].slice(0, MAX_PARTIAL_ID_TAGS);

  // The label read throws on a failed query: answer a logged 500, never the
  // database's text.
  let loaded: Awaited<ReturnType<typeof loadPartialIdTagLabels>>;
  try {
    loaded = await loadPartialIdTagLabels(serviceRole, { companyId, ids });
  } catch (error) {
    logger.error("Failed to read the partial ID tag download", {
      companyId,
      output,
      requested: ids.length,
      error
    });
    return {
      refused: new Response("Failed to read the partial ID tags", {
        status: 500
      })
    };
  }

  const labels = loaded
    .filter((label) => label.status === "Active")
    .map(({ status: _status, ...label }) => label);
  if (labels.length === 0) {
    logger.warning("Partial ID tag download refused: no Active tag", {
      companyId,
      output,
      requested: ids.length
    });
    return {
      refused: new Response("No partial ID tags found", { status: 404 })
    };
  }

  let file: File;
  try {
    file = await render(labels);
  } catch (error) {
    logger.error("Failed to make the partial ID tag download", {
      companyId,
      output,
      tags: labels.length,
      error
    });
    return {
      refused: new Response("Failed to make the partial ID tags", {
        status: 500
      })
    };
  }

  const recorded = await recordPartialIdTagPrints(serviceRole, {
    companyId,
    userId,
    partialIdTagIds: labels.map((label) => label.id),
    output
  });
  if (recorded.error) {
    logger.error("Failed to record the partial ID tag download", {
      companyId,
      output,
      error: recorded.error
    });
    return {
      refused: new Response("Failed to record the download", { status: 500 })
    };
  }
  return { file };
}
