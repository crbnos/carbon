// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { Database } from "@carbon/database";
import { recordPartialIdTagPrints } from "@carbon/lib/partial-id-tag-print.server";
import { getLogger } from "@carbon/logger";
import { getPrinterApiKey, updatePrintJobStatus } from "@carbon/printing";
import { sendToProxyBox } from "@carbon/printing/printing.server";
import { datetime } from "@carbon/utils/datetime";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NonRetriableError } from "inngest";
import { inngest } from "../../client";

const log = getLogger("jobs", "print-job-deliver");

/** A partial ID tag's print, to record once its printer took the job. */
export type DeliveredTagPrint = {
  companyId: string;
  partialIdTagId: string;
  /** Who asked for the job: the operator, or the Print Manager's user. */
  userId: string;
  printerName: string | null;
  printJobId: string;
};

export const printJobDeliverFunction = inngest.createFunction(
  {
    id: "print-job-deliver",
    retries: 0,
    // A deliver event that arrives twice must not print twice. A reprint is
    // a new print job (`reprintPrintJob`), so no print is lost by the key.
    idempotency: "event.data.printJobId",
    triggers: { event: "carbon/print-job-deliver" }
  },
  async ({ event, step }) => {
    const { printJobId, companyId } = event.data;

    // The record has a step of its own: the delivery step is memoized, so
    // when the record step runs the label is never sent twice.
    const { tagPrint } = await step.run("deliver", () =>
      deliverPrintJob(getCarbonServiceRole(), { printJobId, companyId })
    );

    if (tagPrint) {
      await step.run("record-partial-id-tag-print", () =>
        recordDeliveredTagPrint(getCarbonServiceRole(), tagPrint)
      );
    }

    return { success: true };
  }
);

/**
 * Sends a print job to its printer and marks it completed or failed. Only a
 * queued job is sent, and only by the delivery that moves it from queued to
 * printing: a second delivery of the same job sends nothing and changes
 * nothing. A partial ID tag's job is sent only while the tag is Active: a tag
 * voided or deleted after its job was queued never prints. Returns the tag
 * print to record when the printer took a tag's job; a rejected or timed-out
 * delivery, or one that sent nothing, records nothing. `send` is the ProxyBox
 * call (a stand-in in tests).
 */
export async function deliverPrintJob(
  client: SupabaseClient<Database>,
  { printJobId, companyId }: { printJobId: string; companyId: string },
  send: typeof sendToProxyBox = sendToProxyBox
): Promise<{ tagPrint: DeliveredTagPrint | null }> {
  const { data: job, error: jobError } = await client
    .from("printJob")
    .select(
      "id, content, contentType, printerUrl, status, attempts, sourceDocument, sourceDocumentId, createdBy"
    )
    .eq("id", printJobId)
    .eq("companyId", companyId)
    .single();

  if (jobError || !job) {
    throw new NonRetriableError(`Print job not found: ${printJobId}`);
  }

  // Printing, completed or failed: another delivery has had it.
  if (job.status !== "queued") {
    log.info("Print job {printJobId} is {status}: not sent again", {
      printJobId,
      companyId,
      status: job.status
    });
    return { tagPrint: null };
  }

  if (!job.content || !job.contentType) {
    await updatePrintJobStatus(client, printJobId, companyId, "failed", {
      error: "Print job has no content"
    });
    throw new NonRetriableError("Print job has no content");
  }

  const partialIdTagId =
    job.sourceDocument === "PartialIdTag" ? job.sourceDocumentId : null;
  if (partialIdTagId) {
    const refusal = await refusePartialIdTag(client, partialIdTagId, companyId);
    if (refusal) {
      log.warning("Partial ID tag print refused: {refusal}", {
        refusal,
        companyId,
        printJobId,
        partialIdTagId
      });
      await updatePrintJobStatus(client, printJobId, companyId, "failed", {
        error: refusal
      });
      throw new NonRetriableError(refusal);
    }
  }

  const { data: route } = await client
    .from("printerRoute")
    .select("id, name, hasApiKey")
    .eq("printerUrl", job.printerUrl)
    .eq("companyId", companyId)
    // Routes can share a URL; prefer the one with a key over an arbitrary one.
    .order("hasApiKey", { ascending: false })
    .limit(1)
    .maybeSingle();

  let apiKey: string | null = null;
  if (route?.hasApiKey) {
    const { data, error } = await getPrinterApiKey(client, companyId, route.id);
    if (error) {
      await updatePrintJobStatus(client, printJobId, companyId, "failed", {
        error: "Could not read the printer API key"
      });
      throw new NonRetriableError(
        `Could not read the API key of printer route ${route.id}: ${error.message}`
      );
    }
    apiKey = data;
  }

  // The claim: of two deliveries that read the job queued, one moves it on.
  const { data: claimed, error: claimError } = await client
    .from("printJob")
    .update({
      status: "printing",
      attempts: (job.attempts ?? 0) + 1,
      updatedAt: datetime.timestamp()
    })
    .eq("id", printJobId)
    .eq("companyId", companyId)
    .eq("status", "queued")
    .select("id");
  if (claimError) {
    await updatePrintJobStatus(client, printJobId, companyId, "failed", {
      error: "Could not start the delivery"
    });
    throw new NonRetriableError(
      `Could not claim print job ${printJobId}: ${claimError.message}`
    );
  }
  if (!claimed || claimed.length === 0) {
    log.info("Print job {printJobId} was claimed by another delivery", {
      printJobId,
      companyId
    });
    return { tagPrint: null };
  }

  try {
    const content =
      job.contentType === "pdf"
        ? Buffer.from(job.content, "base64")
        : job.content;

    await send({
      url: job.printerUrl,
      apiKey,
      content
    });
  } catch (err) {
    const errorMessage =
      err instanceof Error ? err.message : "Unknown delivery error";

    const isTimeout =
      err instanceof Error &&
      (err.name === "AbortError" ||
        errorMessage.includes("aborted") ||
        errorMessage.includes("timeout"));

    await updatePrintJobStatus(client, printJobId, companyId, "failed", {
      error: errorMessage
    });

    if (isTimeout) {
      // Don't retry on timeout — content was likely already delivered
      // to the print server. Retrying would print duplicate copies.
      throw new NonRetriableError(
        `Delivery timed out — content may have been printed. ${errorMessage}`
      );
    }

    throw err;
  }

  await updatePrintJobStatus(client, printJobId, companyId, "completed");

  return {
    tagPrint: partialIdTagId
      ? {
          companyId,
          partialIdTagId,
          userId: job.createdBy,
          printerName: route?.name ?? null,
          printJobId
        }
      : null
  };
}

/** Why a partial ID tag's job must not print, or null when it may. */
async function refusePartialIdTag(
  client: SupabaseClient<Database>,
  partialIdTagId: string,
  companyId: string
): Promise<string | null> {
  const { data: tag, error } = await client
    .from("partialIdTag")
    .select("status")
    .eq("id", partialIdTagId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (error) return `Could not read the partial ID tag: ${error.message}`;
  // Deleting a job deletes its tags; their print jobs stay.
  if (!tag) return "The partial ID tag no longer exists";
  if (tag.status !== "Active") return "The partial ID tag is void";
  return null;
}

/**
 * Records who printed a tag on which printer, once its printer took the job.
 * A failure is logged and never fails the delivery: the label printed, and
 * its print job still names who asked for it.
 */
export async function recordDeliveredTagPrint(
  client: SupabaseClient<Database>,
  print: DeliveredTagPrint
): Promise<void> {
  const context = {
    companyId: print.companyId,
    partialIdTagId: print.partialIdTagId,
    printJobId: print.printJobId
  };
  try {
    const { error } = await recordPartialIdTagPrints(client, {
      companyId: print.companyId,
      userId: print.userId,
      partialIdTagIds: [print.partialIdTagId],
      output: "Printer",
      printerName: print.printerName,
      printJobId: print.printJobId
    });
    if (error) {
      log.error("Failed to record the partial ID tag print", {
        ...context,
        error
      });
    }
  } catch (error) {
    log.error("Failed to record the partial ID tag print", {
      ...context,
      error
    });
  }
}
