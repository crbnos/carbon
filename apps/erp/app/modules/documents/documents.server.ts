// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ForbiddenRefusal, InternalFailure } from "@carbon/api/refusal";
import { defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, unwrap } from "@carbon/api/service-tools.server";
import { Result } from "@carbon/database/postgrest";
import { ASSEMBLER_SERVICE_API_KEY, ASSEMBLER_SERVICE_URL } from "@carbon/env";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import { z } from "zod";
import { itemRule } from "~/modules/items/items.service";
import { refuseUnlessOwned } from "~/modules/shared/shared.service";
import { modelViewDirection } from "./documents.models";
import * as service from "./documents.service";

const logger = getLogger("erp", "documents");
/**
 * Render a model's preview thumbnail again.
 *
 * @remarks
 * The model must be the company's. `direction` is the viewer's camera (model
 * towards camera, Z up); without it the home view is drawn. Any employee may
 * ask: a preview is part of viewing, not part editing. An item's own thumbnail
 * hides the model's, so the call clears it on every item using the model.
 * That replaces the item's thumbnail, which needs Edit on the page of each
 * item's type; without it the call is refused. The render writes the model's
 * new `thumbnailPath` when it lands.
 */
export const regenerateModelThumbnail = defineServiceFn({
  input: z.object({
    modelUploadId: z.string().min(1),
    direction: modelViewDirection.optional()
  }),
  permission: "employee",

  async run(ctx, { modelUploadId, direction }) {
    const missing = await service.findModel(ctx, modelUploadId);
    if (missing) return missing;
    const companyId = ctx.company.id;

    // `get_part_details` prefers `item.thumbnailPath` over the model's, so a
    // part's own thumbnail would mask the new render and come back on reload.
    const owned = await ctx.asCaller.supabase
      .from("item")
      .select("id")
      .eq("modelUploadId", modelUploadId)
      .eq("companyId", companyId)
      .not("thumbnailPath", "is", null);
    if (owned.error) {
      return new InternalFailure({
        message: "Failed to read the parts",
        cause: owned.error
      });
    }
    if (owned.data.length > 0) {
      // Each item needs its own type's page: Tools for a tool.
      const refused = await ctx.check(itemRule("Edit", { id: "ids" }), {
        ids: owned.data.map((item) => item.id)
      });
      if (refused?.category === "forbidden") {
        return new ForbiddenRefusal({
          message:
            "Replacing an item's thumbnail needs permission to update the item"
        });
      }
      if (refused) return refused;
      const cleared = await ctx.asCaller.supabase
        .from("item")
        .update({ thumbnailPath: null })
        .eq("modelUploadId", modelUploadId)
        .eq("companyId", companyId);
      if (cleared.error) {
        return new InternalFailure({
          message: "Failed to clear the part's thumbnail",
          cause: cleared.error
        });
      }
    }

    await trigger("model-thumbnail", {
      modelId: modelUploadId,
      companyId,
      ...(direction && { direction })
    });
    return { modelUploadId };
  }
});

/**
 * Optimise an uploaded model again.
 *
 * @remarks
 * The model must be the company's. The raw file still sits in storage, so
 * nothing is uploaded again. Backs the viewer's Retry (a model with no GLB)
 * and its refresh (`force`): the job skips a model that already optimised,
 * so `force` first resets its status to Queued. The current GLB stays until
 * the new one replaces it. Any employee may ask: the preview optimises on
 * view.
 */
export const optimizeModel = defineServiceFn({
  input: z.object({
    modelUploadId: z.string().min(1),
    force: z.boolean().optional()
  }),
  permission: "employee",

  async run(ctx, { modelUploadId, force = false }) {
    const missing = await service.findModel(ctx, modelUploadId);
    if (missing) return missing;
    const companyId = ctx.company.id;

    if (force) {
      const reset = await ctx.asSystem.supabase
        .from("modelUpload")
        // `updatedAt` too: the stuck-job cleanup reads it, and an old one
        // would mark this live run interrupted.
        .update({
          optimizeStatus: "Queued",
          optimizeError: null,
          updatedAt: datetime.timestamp()
        })
        .eq("id", modelUploadId)
        .eq("companyId", companyId);
      if (reset.error) {
        logger.error("Failed to reset the model's optimise status", {
          modelUploadId,
          error: reset.error
        });
      }
    }

    await trigger("model-optimize", {
      modelUploadId,
      companyId,
      userId: ctx.auditUserId,
      force
    });
    return { modelUploadId };
  }
});

/**
 * Cancel a model's optimisation.
 *
 * @remarks
 * The model must be the company's. A Queued or Processing optimise is marked
 * Failed ("Cancelled by user"), so the viewer settles at once; any other
 * status is left as it is and `cancelled` is false. The assembler's job is
 * then cancelled (best effort): its completion callback fails the waiting
 * run instead of letting it overwrite the row later. Any employee may cancel:
 * the preview is part of viewing.
 */
export const cancelModelOptimize = defineServiceFn({
  input: z.object({ modelUploadId: z.string().min(1) }),
  permission: "employee",

  async run(ctx, { modelUploadId }) {
    const missing = await service.findModel(ctx, modelUploadId);
    if (missing) return missing;

    // The service role: the RLS UPDATE policy needs an edit permission, and a
    // viewer's cancel would otherwise match no row (the spinner spins on).
    const cancelled = await ctx.asSystem.supabase
      .from("modelUpload")
      .update({ optimizeStatus: "Failed", optimizeError: "Cancelled by user" })
      .eq("id", modelUploadId)
      .eq("companyId", ctx.company.id)
      .in("optimizeStatus", ["Queued", "Processing"])
      .select("id");
    if (cancelled.error) {
      return new InternalFailure({
        message: "Failed to cancel the optimisation",
        cause: cancelled.error
      });
    }

    // The optimise job id is `optimize-<modelUploadId>`, so no run lookup.
    if (ASSEMBLER_SERVICE_URL && cancelled.data.length > 0) {
      const cancelledJob = await Result.tryPromise({
        try: () =>
          fetch(
            `${ASSEMBLER_SERVICE_URL}/v1/jobs/optimize-${modelUploadId}/cancel`,
            {
              method: "POST",
              headers: ASSEMBLER_SERVICE_API_KEY
                ? { Authorization: `Bearer ${ASSEMBLER_SERVICE_API_KEY}` }
                : {},
              signal: AbortSignal.timeout(5000)
            }
          ),
        catch: (error) => error
      });
      if (cancelledJob.isErr()) {
        // The row is already Failed. A missed cancel only means the compute
        // finishes and flips it to Success, and that artifact is real.
        logger.warning("Failed to cancel the assembler optimise job", {
          modelUploadId,
          error: cancelledJob.error
        });
      }
    }

    return { cancelled: cancelled.data.length > 0 };
  }
});

/**
 * Record that the user acting downloaded a document.
 *
 * @remarks
 * Writes the document's "Download" transaction, the same history the document
 * page writes. The document must be the company's. For a caller with no
 * session (a signed download link): the link's own check already proved the
 * user may read the document.
 */
export const recordDocumentDownload = defineServiceFn({
  input: z.object({ documentId: z.string().min(1) }),
  permission: "system",

  async run(ctx, { documentId }) {
    const notOwned = await refuseUnlessOwned(ctx, "document", {
      id: documentId
    });
    if (notOwned) return notOwned;

    const recorded = await ctx.asSystem.supabase
      .from("documentTransaction")
      .insert({
        documentId,
        type: "Download",
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      });
    if (recorded.error) {
      return new InternalFailure({
        message: "Failed to record the download",
        cause: recorded.error
      });
    }
    return { documentId };
  }
});
/**
 * Delete a document's record.
 *
 * @remarks
 * Removes the document row with this `id`. Its labels, favorites and
 * download history go with it. The call does not remove the stored file.
 * It is refused when no document with that `id` is visible to the caller.
 * To keep the record, use `documents_moveDocumentToTrash`.
 *
 * @mcp destructive
 */
export const deleteDocument = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: { documents: "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteDocument(ctx.asCaller.supabase, input.id as never)
    );
  }
});

/**
 * Get one document's record by id.
 *
 * @mcp read
 */
export const getDocument = defineServiceFn({
  input: z.looseObject({ documentId: z.string() }),
  permission: { documents: "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getDocument(
        ctx.asCaller.supabase,
        input.documentId as never
      )
    );
  }
});

/**
 * Get a download link for a document's file.
 *
 * @remarks
 * Returns a `/download/<token>` link on this instance, as the documents list
 * gives each row; the response carries a link, never the file. The document
 * is read as the caller first, so a document the caller cannot see is not
 * found. Opening the link needs no sign-in: it downloads the file and records
 * the download in the document's history. The link expires after `expiresIn`
 * seconds (an hour); ask again for a new one. Each download checks again that
 * the user the link names may read the document: the caller, or for an API
 * key its creator. A document an API key sees but its creator does not opens
 * the "unavailable" page.
 *
 * @mcp read
 */
export const getDocumentDownloadUrl = defineServiceFn({
  input: z.object({ documentId: z.string().min(1) }),
  permission: { documents: "View" },
  async run(ctx, { documentId }) {
    return service.documentDownloadUrl(ctx, documentId);
  }
});

/**
 * List the company's documents.
 *
 * @remarks
 * `active` picks live documents (true) or trashed ones (false). `search`
 * matches name and description. `favorite` keeps the caller's favorites.
 * `recent` orders by last activity.
 *
 * @mcp read
 */
export const getDocuments = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    favorite: z.boolean().optional(),
    recent: z.boolean().optional(),
    active: z.boolean()
  }),
  permission: { documents: "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getDocuments(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * List the file extensions in use across the company's documents.
 *
 * @mcp read
 */
export const getDocumentExtensions = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: { documents: "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getDocumentExtensions(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List the caller's own document labels.
 *
 * @remarks
 * Labels are per user: other users' labels are not returned.
 *
 * @mcp read
 */
export const getDocumentLabels = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: { documents: "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getDocumentLabels(ctx.asCaller.supabase, ctx.auditUserId)
    );
  }
});

/**
 * Move a document to the trash.
 *
 * @remarks
 * Soft delete: sets the document with this `id` inactive. The record and
 * file stay, and `documents_restoreDocument` brings it back.
 *
 * @mcp
 */
export const moveDocumentToTrash = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: { documents: "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.moveDocumentToTrash(
        ctx.asCaller.supabase,
        input.id as never,
        ctx.auditUserId
      )
    );
  }
});

/**
 * Restore a trashed document.
 *
 * @remarks
 * Sets the document with this `id` active again.
 *
 * @mcp
 */
export const restoreDocument = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: { documents: "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.restoreDocument(
        ctx.asCaller.supabase,
        input.id as never,
        ctx.auditUserId
      )
    );
  }
});

/**
 * Create a document
 *
 * @remarks
 * Records the document row for a file. To change an existing document, use
 * `documents_updateDocument`. A file on a purchase invoice also needs
 * permission to edit purchase invoices.
 *
 * @mcp
 */
export const createDocument = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(3).max(50),
    extension: z.string().optional(),
    description: z.string().optional(),
    labels: z.array(z.string().min(1).max(50)).optional(),
    readGroups: z.array(z.string().min(1)).min(1),
    writeGroups: z.array(z.string().min(1)).min(1),
    path: z.string().optional(),
    size: z.number().optional(),
    sourceDocument: z
      .enum([
        "Job",
        "Gauge Calibration Record",
        "Issue",
        "Purchase Order",
        "Purchase Invoice",
        "Quote",
        "Request for Quote",
        "Purchasing Request for Quote",
        "Supplier Quote",
        "Sales Order",
        "Sales Invoice",
        "Sales Return Order",
        "Purchase Return Order",
        "Shipment",
        "Supplier",
        "Customer",
        "Part",
        "Material",
        "Tool",
        "Consumable",
        "Service"
      ])
      .optional(),
    sourceDocumentId: z.string().optional()
  }),
  permission: { documents: "Create" },
  async run(ctx, input) {
    const foreign = service.refuseForeignPath(ctx, input.path);
    if (foreign) return foreign;
    const refused = await service.refuseAttach(ctx, input);
    if (refused) return refused;
    const document = unwrap(
      ctx,
      await service.upsertDocument(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
    await service.queueRampAttachmentPush(
      ctx.asSystem.supabase,
      ctx.company.id,
      input.sourceDocument
    );
    return document;
  }
});

/**
 * Update a document
 *
 * @remarks
 * Changes the document with this `id`. Moving a file to a purchase invoice,
 * or changing the file there, also needs permission to edit purchase invoices.
 *
 * @mcp
 */
export const updateDocument = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(3).max(50),
      extension: z.string().optional(),
      description: z.string().optional(),
      labels: z.array(z.string().min(1).max(50)).optional(),
      readGroups: z.array(z.string().min(1)).min(1),
      writeGroups: z.array(z.string().min(1)).min(1),
      path: z.string().optional(),
      size: z.number().optional(),
      sourceDocument: z
        .enum([
          "Job",
          "Gauge Calibration Record",
          "Issue",
          "Purchase Order",
          "Purchase Invoice",
          "Quote",
          "Request for Quote",
          "Purchasing Request for Quote",
          "Supplier Quote",
          "Sales Order",
          "Sales Invoice",
          "Sales Return Order",
          "Purchase Return Order",
          "Shipment",
          "Supplier",
          "Customer",
          "Part",
          "Material",
          "Tool",
          "Consumable",
          "Service"
        ])
        .optional(),
      sourceDocumentId: z.string().optional(),
      id: z.string().describe("The document to update.").optional()
    })
    .required({ id: true }),
  permission: { documents: "Edit" },
  async run(ctx, input) {
    const foreign = service.refuseForeignPath(ctx, input.path);
    if (foreign) return foreign;
    const refused = await service.refuseAttach(ctx, input);
    if (refused) return refused;
    return unwrap(
      ctx,
      await service.upsertDocument(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

/**
 * Get a signed URL to upload a document's file.
 *
 * @remarks
 * Creates no record. PUT the file to the returned URL, then call
 * `documents_insertUploadedDocument` with the returned path. An upload to a
 * path that already holds a file replaces it. A `.heic` or `.heif` `name`
 * returns a staged path; registering it converts the image to JPEG.
 *
 * @param folder - Storage folder for the entity, such as `job` or `parts`.
 * @param entityId - Id of the record the file belongs to.
 * @param name - File name, with its extension.
 *
 * @mcp
 */
export const createDocumentUploadUrl = defineServiceFn({
  input: z.looseObject({
    folder: z.string(),
    entityId: z.string(),
    name: z.string()
  }),
  permission: { documents: "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createDocumentUploadUrl(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

/**
 * Create the document record for a file already uploaded to storage.
 *
 * @remarks
 * Second step after `documents_createDocumentUploadUrl`: pass the path it
 * returned. The path must be in the company's folder. Read and write access
 * default to the caller alone. A staged HEIC upload is converted to an image
 * and stored under its real path, and the record names that file. A file on a
 * purchase invoice also needs permission to edit purchase invoices.
 *
 * @param path - Path returned by `documents_createDocumentUploadUrl`.
 * @param size - File size in KB.
 * @param sourceDocument - Kind of record the file belongs to. Used with `sourceDocumentId`.
 * @param sourceDocumentId - Id of that record.
 *
 * @mcp
 */
export const insertUploadedDocument = defineServiceFn({
  input: z.looseObject({
    path: z.string(),
    name: z.string(),
    size: z.number(),
    sourceDocument: z
      .enum([
        "Job",
        "Gauge Calibration Record",
        "Issue",
        "Purchase Order",
        "Purchase Invoice",
        "Quote",
        "Request for Quote",
        "Purchasing Request for Quote",
        "Supplier Quote",
        "Sales Order",
        "Sales Invoice",
        "Sales Return Order",
        "Purchase Return Order",
        "Shipment",
        "Supplier",
        "Customer",
        "Part",
        "Material",
        "Tool",
        "Consumable",
        "Service"
      ])
      .optional(),
    sourceDocumentId: z.string().optional()
  }),
  permission: { documents: "Create" },
  async run(ctx, input) {
    const foreign = service.refuseForeignPath(ctx, input.path);
    if (foreign) return foreign;
    const refused = await service.refuseAttach(ctx, input);
    if (refused) return refused;
    const document = unwrap(
      ctx,
      await service.insertUploadedDocument(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
    await service.queueRampAttachmentPush(
      ctx.asSystem.supabase,
      ctx.company.id,
      input.sourceDocument
    );
    return document;
  }
});

/**
 * Mark or unmark a document as one of the caller's favorites.
 *
 * @remarks
 * Changes only the caller's own favorites list; the record is unchanged.
 *
 * @mcp
 */
export const updateDocumentFavorite = defineServiceFn({
  input: z.looseObject({ id: z.string(), favorite: z.boolean() }),
  permission: { documents: "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateDocumentFavorite(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().build() as never
      )
    );
  }
});

/**
 * Replace the caller's labels on a document.
 *
 * @remarks
 * Labels are per user: this removes the caller's existing labels on the
 * document and adds `labels`. Other users' labels are not touched. An empty
 * list clears the caller's labels. Leaving `labels` out fails.
 *
 * @mcp destructive
 */
export const updateDocumentLabels = defineServiceFn({
  input: z.looseObject({
    documentId: z.string().min(20),
    labels: z.array(z.string().min(1).max(50)).optional()
  }),
  permission: { documents: "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateDocumentLabels(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().build() as never
      )
    );
  }
});

/**
 * Start extracting data from an uploaded document.
 *
 * @remarks
 * Records a document extraction for the file at `storagePath` and queues the
 * extract-document job. If queuing fails, the extraction is marked failed
 * and the error is returned. The path must be in the company's folder.
 *
 * @param storagePath - Storage path of the uploaded file.
 * @param documentType - What the file holds: a purchase invoice or a sales RFQ.
 * @param sourceDocument - Kind of record the extraction feeds.
 * @param sourceDocumentId - Id of that record.
 *
 * @mcp
 */
export const insertDocumentExtraction = defineServiceFn({
  input: z.looseObject({
    storagePath: z.string(),
    documentType: z.enum(["purchaseInvoice", "salesRfq"]),
    sourceDocument: z.string(),
    sourceDocumentId: z.string().optional()
  }),
  permission: { documents: "Create" },
  async run(ctx, input) {
    const foreign = service.refuseForeignPath(ctx, input.storagePath);
    if (foreign) return foreign;
    return unwrap(
      ctx,
      await service.insertDocumentExtraction(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});
