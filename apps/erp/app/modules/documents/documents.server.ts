// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineServiceFn, refusalOf } from "@carbon/api/service-fn.server";
import { paged, payload, unwrap } from "@carbon/api/service-tools.server";
import { rows } from "@carbon/database/row-schemas";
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
      return ctx.error("internal", "Failed to read the parts", owned.error);
    }
    if (owned.data.length > 0) {
      // Each item needs its own type's page: Tools for a tool.
      const refused = await refusalOf(ctx, itemRule("Edit", { id: "ids" }), {
        ids: owned.data.map((item) => item.id)
      });
      if (refused?.category === "forbidden") {
        return ctx.error(
          "forbidden",
          "Replacing an item's thumbnail needs permission to update the item"
        );
      }
      if (refused) return refused;
      const cleared = await ctx.asCaller.supabase
        .from("item")
        .update({ thumbnailPath: null })
        .eq("modelUploadId", modelUploadId)
        .eq("companyId", companyId);
      if (cleared.error) {
        return ctx.error(
          "internal",
          "Failed to clear the part's thumbnail",
          cleared.error
        );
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
      return ctx.error(
        "internal",
        "Failed to cancel the optimisation",
        cancelled.error
      );
    }

    // The optimise job id is `optimize-<modelUploadId>`, so no run lookup.
    if (ASSEMBLER_SERVICE_URL && cancelled.data.length > 0) {
      await fetch(
        `${ASSEMBLER_SERVICE_URL}/v1/jobs/optimize-${modelUploadId}/cancel`,
        {
          method: "POST",
          headers: ASSEMBLER_SERVICE_API_KEY
            ? { Authorization: `Bearer ${ASSEMBLER_SERVICE_API_KEY}` }
            : {},
          signal: AbortSignal.timeout(5000)
        }
      ).catch((error) => {
        // The row is already Failed. A missed cancel only means the compute
        // finishes and flips it to Success, and that artifact is real.
        logger.warning("Failed to cancel the assembler optimise job", {
          modelUploadId,
          error
        });
      });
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
      return ctx.error(
        "internal",
        "Failed to record the download",
        recorded.error
      );
    }
    return { documentId };
  }
});
export const deleteDocument = defineServiceFn({
  publish: "destructive",
  title: "Delete document",
  output: z.array(rows.document.pick({ id: true }).meta({ table: "document" })),
  input: z.looseObject({ id: z.string() }),
  permission: { documents: "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteDocument(ctx.asCaller.supabase, input.id as never)
    );
  }
});

export const getDocument = defineServiceFn({
  publish: "read",
  title: "Get document",
  output: rows.documents,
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

export const getDocumentDownloadUrl = defineServiceFn({
  publish: "read",
  title: "Get a download link for a document's file",
  description: `Returns a \`/download/<token>\` link on this instance, as the documents list
gives each row; the response carries a link, never the file. The document
is read as the caller first, so a document the caller cannot see is not
found. Opening the link needs no sign-in: it downloads the file and records
the download in the document's history. The link expires after \`expiresIn\`
seconds (an hour); ask again for a new one. Each download checks again that
the user the link names may read the document: the caller, or for an API
key its creator. A document an API key sees but its creator does not opens
the "unavailable" page.`,
  output: z.object({
    documentId: z.string(),
    name: z.string(),
    url: z.string(),
    expiresIn: z.number()
  }),
  input: z.object({ documentId: z.string().min(1) }),
  permission: { documents: "View" },
  async run(ctx, { documentId }) {
    return service.documentDownloadUrl(ctx, documentId);
  }
});

export const getDocuments = defineServiceFn({
  publish: "read",
  title: "Get documents",
  output: z.array(rows.documents).nullable(),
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

export const getDocumentExtensions = defineServiceFn({
  publish: "read",
  title: "Get document extensions",
  output: z.array(
    z.object({
      extension: z.string()
    })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: { documents: "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getDocumentExtensions(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getDocumentLabels = defineServiceFn({
  publish: "read",
  title: "Get document labels",
  output: z.array(rows.documentLabels),
  input: z.record(z.string(), z.unknown()),
  permission: { documents: "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getDocumentLabels(ctx.asCaller.supabase, ctx.auditUserId)
    );
  }
});

export const moveDocumentToTrash = defineServiceFn({
  publish: true,
  title: "Move document to trash",
  output: z.array(rows.document.pick({ id: true }).meta({ table: "document" })),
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

export const restoreDocument = defineServiceFn({
  publish: true,
  title: "Restore document",
  output: z.array(rows.document.pick({ id: true }).meta({ table: "document" })),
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

export const createDocument = defineServiceFn({
  publish: true,
  title: "Create a document",
  description: `Records the document row for a file. To change an existing document, use
\`documents_updateDocument\`.`,
  output: z.union([
    z.array(
      z.object({
        id: z.string()
      })
    ),
    z.object({
      active: z.boolean(),
      companyId: z.string(),
      createdAt: z.string(),
      createdBy: z.string(),
      description: z.string().nullable(),
      extension: z.string().nullable(),
      id: z.string(),
      name: z.string(),
      path: z.string(),
      readGroups: z.array(z.string()).nullable(),
      size: z.number(),
      sourceDocument: z
        .enum([
          "Consumable",
          "Customer",
          "Fixture",
          "Gauge Calibration Record",
          "Issue",
          "Job",
          "Material",
          "Part",
          "Purchase Invoice",
          "Purchase Order",
          "Purchase Return Order",
          "Purchasing Request for Quote",
          "Quote",
          "Receipt",
          "Request for Quote",
          "Sales Invoice",
          "Sales Order",
          "Sales Return Order",
          "Service",
          "Shipment",
          "Supplier",
          "Supplier Quote",
          "Tool"
        ])
        .nullable(),
      sourceDocumentId: z.string().nullable(),
      type: z.enum([
        "Archive",
        "Audio",
        "Document",
        "Image",
        "Model",
        "Other",
        "PDF",
        "Presentation",
        "Spreadsheet",
        "Text",
        "Video"
      ]),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable(),
      writeGroups: z.array(z.string()).nullable()
    }),
    z.null()
  ]),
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
    return unwrap(
      ctx,
      await service.upsertDocument(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateDocument = defineServiceFn({
  publish: true,
  title: "Update a document",
  description: "Changes the document with this `id`.",
  output: z.union([
    z.array(
      z.object({
        id: z.string()
      })
    ),
    z.object({
      active: z.boolean(),
      companyId: z.string(),
      createdAt: z.string(),
      createdBy: z.string(),
      description: z.string().nullable(),
      extension: z.string().nullable(),
      id: z.string(),
      name: z.string(),
      path: z.string(),
      readGroups: z.array(z.string()).nullable(),
      size: z.number(),
      sourceDocument: z
        .enum([
          "Consumable",
          "Customer",
          "Fixture",
          "Gauge Calibration Record",
          "Issue",
          "Job",
          "Material",
          "Part",
          "Purchase Invoice",
          "Purchase Order",
          "Purchase Return Order",
          "Purchasing Request for Quote",
          "Quote",
          "Receipt",
          "Request for Quote",
          "Sales Invoice",
          "Sales Order",
          "Sales Return Order",
          "Service",
          "Shipment",
          "Supplier",
          "Supplier Quote",
          "Tool"
        ])
        .nullable(),
      sourceDocumentId: z.string().nullable(),
      type: z.enum([
        "Archive",
        "Audio",
        "Document",
        "Image",
        "Model",
        "Other",
        "PDF",
        "Presentation",
        "Spreadsheet",
        "Text",
        "Video"
      ]),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable(),
      writeGroups: z.array(z.string()).nullable()
    }),
    z.null()
  ]),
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
    return unwrap(
      ctx,
      await service.upsertDocument(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const createDocumentUploadUrl = defineServiceFn({
  publish: true,
  title: "Create a presigned upload URL for a document in the company's bucket",
  output: z.object({
    signedUrl: z.string(),
    token: z.string(),
    path: z.string()
  }),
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

export const insertUploadedDocument = defineServiceFn({
  publish: true,
  title: "Register the metadata row for a file already uploaded to storage",
  output: z.union([
    z.array(
      z.object({
        id: z.string()
      })
    ),
    z.object({
      active: z.boolean(),
      companyId: z.string(),
      createdAt: z.string(),
      createdBy: z.string(),
      description: z.string().nullable(),
      extension: z.string().nullable(),
      id: z.string(),
      name: z.string(),
      path: z.string(),
      readGroups: z.array(z.string()).nullable(),
      size: z.number(),
      sourceDocument: z
        .enum([
          "Consumable",
          "Customer",
          "Fixture",
          "Gauge Calibration Record",
          "Issue",
          "Job",
          "Material",
          "Part",
          "Purchase Invoice",
          "Purchase Order",
          "Purchase Return Order",
          "Purchasing Request for Quote",
          "Quote",
          "Receipt",
          "Request for Quote",
          "Sales Invoice",
          "Sales Order",
          "Sales Return Order",
          "Service",
          "Shipment",
          "Supplier",
          "Supplier Quote",
          "Tool"
        ])
        .nullable(),
      sourceDocumentId: z.string().nullable(),
      type: z.enum([
        "Archive",
        "Audio",
        "Document",
        "Image",
        "Model",
        "Other",
        "PDF",
        "Presentation",
        "Spreadsheet",
        "Text",
        "Video"
      ]),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable(),
      writeGroups: z.array(z.string()).nullable()
    }),
    z.null()
  ]),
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
    return unwrap(
      ctx,
      await service.insertUploadedDocument(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

export const updateDocumentFavorite = defineServiceFn({
  publish: true,
  title: "Mark or unmark a document as one of the caller's favorites",
  description:
    "Changes only the caller's own favorites list; the record is unchanged.",
  output: z.null(),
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

export const updateDocumentLabels = defineServiceFn({
  publish: "destructive",
  title: "Update document labels",
  output: z.null(),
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

export const insertDocumentExtraction = defineServiceFn({
  publish: true,
  title: "Insert document extraction",
  output: rows.documentExtraction
    .pick({ id: true, companyId: true })
    .meta({ table: "documentExtraction" }),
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
