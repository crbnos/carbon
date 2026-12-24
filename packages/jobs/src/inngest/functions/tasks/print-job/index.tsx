// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { Database } from "@carbon/database";
import { BINDERY_PRESS_API_KEY } from "@carbon/env";
import type { Events } from "@carbon/lib/events";
import { getLogger } from "@carbon/logger";
import type { DocumentTypeId, PrintJobOrigin } from "@carbon/printing";
import {
  createPrintJob,
  getDocumentType,
  getDocumentTypesForSource,
  getLabelTemplatesForMediaSize,
  getPrinterContextForSource,
  type LabelTemplateType,
  updatePrintJobContent,
  updatePrintJobStatus
} from "@carbon/printing";
import { getCachedPrinterConfig } from "@carbon/printing/printing.server";
import { DEFAULT_LABEL_DPI } from "@carbon/utils/labels";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NonRetriableError, staticSchema } from "inngest";
import { inngest } from "../../../client";

const log = getLogger("jobs", "print-job");

import {
  documentTypePrinters,
  type GeneratedContent,
  type PrintableDocuments,
  renderWithTemplate
} from "./printers";

const DEFAULT_MEDIA_SIZE_ID = "label2x1";

type Payload = {
  sourceDocument: string;
  sourceDocumentId: string;
  companyId: string;
  userId: string;
  locationId?: string;
  workCenterId?: string;
  printerRouteId?: string;
};

export const printJobFunction = inngest.createFunction(
  {
    id: "print-job",
    retries: 0,
    triggers: {
      event: "carbon/print-job",
      schema: staticSchema<Events["carbon/print-job"]["data"]>()
    }
  },
  async ({ event, step }) => {
    const client = getCarbonServiceRole();
    const payload: Payload = event.data;
    const {
      sourceDocument,
      sourceDocumentId,
      companyId,
      userId,
      locationId,
      workCenterId,
      printerRouteId: explicitPrinterRouteId
    } = payload;

    // Everything that writes print jobs runs in ONE step. A step makes Inngest
    // run the function again from the top, so code outside a step runs again:
    // the duplicate guard then saw the job just written and threw, and a
    // kanban's Start and Complete cards (the second label onward of any
    // document) were never printed.
    const { printJobIds, deliverJobIds } = await step.run(
      "create-print-jobs",
      async () => {
        // A printer named by the request is a person's print: it is never a
        // repeat of an automatic one, so only automatic prints are held back.
        const origin: PrintJobOrigin = explicitPrinterRouteId
          ? "manual"
          : "auto";
        if (origin === "auto") {
          const thirtySecondsAgo = new Date(Date.now() - 30_000).toISOString();
          const { count: recentJobCount } = await client
            .from("printJob")
            .select("id", { count: "exact", head: true })
            .eq("sourceDocument", sourceDocument)
            .eq("sourceDocumentId", sourceDocumentId)
            .eq("companyId", companyId)
            .eq("origin", "auto")
            .gte("createdAt", thirtySecondsAgo);

          if (recentJobCount && recentJobCount > 0) {
            throw new NonRetriableError(
              `Print jobs already exist for ${sourceDocument} ${sourceDocumentId}`
            );
          }
        }

        let printerConfig: Awaited<ReturnType<typeof getCachedPrinterConfig>> =
          null;

        if (explicitPrinterRouteId) {
          const { data: route } = await client
            .from("printerRoute")
            .select("id, format, mediaSizeId, dpi, printerUrl")
            .eq("id", explicitPrinterRouteId)
            .eq("companyId", companyId)
            .single();
          if (route) {
            printerConfig = {
              printerRouteId: route.id,
              printerUrl: route.printerUrl,
              format: route.format as "zpl" | "pdf",
              mediaSizeId: route.mediaSizeId,
              dpi: route.dpi,
              autoPrint: true
            };
          }
        } else if (locationId) {
          printerConfig = await getCachedPrinterConfig(
            client,
            companyId,
            locationId,
            getPrinterContextForSource(sourceDocument, workCenterId),
            workCenterId
          );
        }

        // Templates are set per media size, so they apply only to a printer
        // with one; without it every label renders built-in.
        const templates = printerConfig?.mediaSizeId
          ? await getLabelTemplatesForMediaSize(
              client,
              companyId,
              printerConfig.mediaSizeId
            )
          : new Map<LabelTemplateType, string>();

        const documentTypeIds = getDocumentTypesForSource(sourceDocument);
        const allPrintJobIds: string[] = [];
        const allDeliverJobIds: string[] = [];

        for (const documentTypeId of documentTypeIds) {
          const docType = getDocumentType(documentTypeId);
          if (!docType) continue;

          const created = await processDocumentType(client, {
            documentTypeId,
            hasBuiltInRenderer: docType.builtInRenderer !== null,
            sourceDocument,
            sourceDocumentId,
            companyId,
            userId,
            printerUrl: printerConfig?.printerUrl ?? "",
            format: printerConfig?.format ?? docType.defaultFormat,
            mediaSizeId: printerConfig?.mediaSizeId ?? DEFAULT_MEDIA_SIZE_ID,
            // Configs cached before printers had a dpi carry none.
            dpi: printerConfig?.dpi ?? DEFAULT_LABEL_DPI,
            templates,
            origin
          });

          allPrintJobIds.push(...created.printJobIds);
          allDeliverJobIds.push(...created.deliverJobIds);
        }

        return { printJobIds: allPrintJobIds, deliverJobIds: allDeliverJobIds };
      }
    );

    if (deliverJobIds.length > 0) {
      await step.sendEvent(
        "deliver",
        deliverJobIds.map((printJobId) => ({
          name: "carbon/print-job-deliver" as const,
          data: { printJobId, companyId }
        }))
      );
    }

    return { printJobIds, count: printJobIds.length };
  }
);

/** Writes and renders a print job per document; returns the jobs to send
 *  to a printer (the caller delivers them, outside the step). It records no
 *  print: delivery records a partial ID tag's once its printer takes it
 *  (`print-job-deliver.ts`). Exported for
 *  `tests/integration/mes/partial-id-tag-print.test.ts`. */
export async function processDocumentType(
  client: SupabaseClient<Database>,
  ctx: {
    documentTypeId: DocumentTypeId;
    hasBuiltInRenderer: boolean;
    sourceDocument: string;
    sourceDocumentId: string;
    companyId: string;
    userId: string;
    printerUrl: string;
    format: "zpl" | "pdf";
    mediaSizeId: string;
    dpi: number;
    templates: Map<LabelTemplateType, string>;
    origin: PrintJobOrigin;
  }
): Promise<{ printJobIds: string[]; deliverJobIds: string[] }> {
  const {
    documentTypeId,
    hasBuiltInRenderer,
    sourceDocument,
    sourceDocumentId,
    companyId,
    userId,
    printerUrl,
    format,
    mediaSizeId,
    dpi,
    templates,
    origin
  } = ctx;
  const printJobIds: string[] = [];
  const deliverJobIds: string[] = [];

  let printable: PrintableDocuments;
  try {
    printable = await documentTypePrinters[documentTypeId]({
      client,
      sourceDocument,
      sourceDocumentId,
      companyId
    });
  } catch (resolveError) {
    // Record the failure so the Print Manager shows why nothing printed.
    const message = describeError(resolveError);
    log.error("Could not read {sourceDocument} {sourceDocumentId}", {
      sourceDocument,
      sourceDocumentId,
      error: message
    });
    printJobIds.push(
      ...(await recordFailedPrint(client, {
        companyId,
        printerUrl,
        sourceDocument,
        sourceDocumentId,
        origin,
        userId,
        error: `Could not read the document: ${message}`
      }))
    );
    return { printJobIds, deliverJobIds };
  }

  const { documents, readableId, refusal } = printable;
  if (refusal) {
    // A print asked for and refused: the Print Manager says why.
    log.warning("Nothing to print for {sourceDocument} {sourceDocumentId}", {
      sourceDocument,
      sourceDocumentId,
      refusal
    });
    printJobIds.push(
      ...(await recordFailedPrint(client, {
        companyId,
        printerUrl,
        sourceDocument,
        sourceDocumentId,
        origin,
        userId,
        error: refusal
      }))
    );
    return { printJobIds, deliverJobIds };
  }

  for (const document of documents) {
    const job = await createPrintJob(client, {
      companyId,
      printerUrl,
      sourceDocument,
      sourceDocumentId,
      sourceDocumentReadableId: readableId ?? undefined,
      description: [
        readableId ?? sourceDocumentId,
        ...document.descriptionParts
      ].join(" — "),
      status: "generating",
      origin,
      createdBy: userId
    });

    if (job.error || !job.data) {
      log.error("Failed to create print job", { error: job.error });
      continue;
    }

    const jobId = job.data.id;
    printJobIds.push(jobId);

    const labelType = document.labelTemplateType;
    const templateId = labelType ? templates.get(labelType) : undefined;

    try {
      let content: GeneratedContent;
      // Custom templates are drawn at 203 dpi whatever the printer runs at.
      let renderedDpi: number = DEFAULT_LABEL_DPI;

      if (templateId && BINDERY_PRESS_API_KEY) {
        content = await renderWithTemplate(
          document.templateData,
          templateId,
          BINDERY_PRESS_API_KEY,
          format
        );
      } else if (hasBuiltInRenderer) {
        content = await document.renderBuiltIn({ format, mediaSizeId, dpi });
        renderedDpi = dpi;
      } else {
        await updatePrintJobStatus(client, jobId, companyId, "failed", {
          error: `No built-in renderer for "${documentTypeId}". Add a "${labelType}" label template for media size "${mediaSizeId}".`
        });
        continue;
      }

      const saved = await updatePrintJobContent(
        client,
        jobId,
        companyId,
        content.content,
        content.contentType,
        renderedDpi
      );
      // A job whose label was not saved has nothing to send.
      if (saved.error) {
        log.error("Failed to save the content of job {jobId}", {
          jobId,
          error: saved.error
        });
        await updatePrintJobStatus(client, jobId, companyId, "failed", {
          error: `Could not save the rendered label: ${saved.error.message}`
        });
        continue;
      }

      if (printerUrl) {
        deliverJobIds.push(jobId);
      } else {
        await updatePrintJobStatus(client, jobId, companyId, "completed");
      }
    } catch (renderError) {
      const message =
        renderError instanceof Error
          ? renderError.message
          : String(renderError);
      log.error("Rendering failed for job {jobId}", { jobId, error: message });
      await updatePrintJobStatus(client, jobId, companyId, "failed", {
        error: `Rendering failed: ${message}`
      });
    }
  }

  return { printJobIds, deliverJobIds };
}

/**
 * An error's message, with its cause's when it has one: a failed read's
 * database error says why the read failed.
 */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause;
  const causeMessage =
    cause instanceof Error
      ? cause.message
      : typeof cause === "object" && cause !== null && "message" in cause
        ? String(cause.message)
        : null;
  return causeMessage ? `${error.message}: ${causeMessage}` : error.message;
}

/** One failed print job for the source, so the Print Manager shows why nothing printed. */
async function recordFailedPrint(
  client: SupabaseClient<Database>,
  failure: {
    companyId: string;
    printerUrl: string;
    sourceDocument: string;
    sourceDocumentId: string;
    origin: PrintJobOrigin;
    userId: string;
    error: string;
  }
): Promise<string[]> {
  const job = await createPrintJob(client, {
    companyId: failure.companyId,
    printerUrl: failure.printerUrl,
    sourceDocument: failure.sourceDocument,
    sourceDocumentId: failure.sourceDocumentId,
    description: failure.sourceDocumentId,
    origin: failure.origin,
    createdBy: failure.userId
  });
  if (!job.data) {
    log.error("Failed to record a failed print job", { error: job.error });
    return [];
  }
  await updatePrintJobStatus(client, job.data.id, failure.companyId, "failed", {
    error: failure.error
  });
  return [job.data.id];
}
