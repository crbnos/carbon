// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// One printer per document type: it reads what a source document prints and
// returns each document ready to name and render. A new document type is one
// entry in `documentTypePrinters`; the print task needs no change.
//
// This module is .tsx because the built-in renderers render React PDF
// components (ProductLabelPDF, StorageUnitLabelPDF, KanbanLabelPDF).

import type { Database } from "@carbon/database";
import { PICK_LABEL_REFUSALS } from "@carbon/database/pick-labels";
import {
  canHoldPickLabel,
  type PartialIdTagLabelItem,
  resolveLabelLogo
} from "@carbon/documents/labels";
import {
  KanbanLabelPDF,
  ProductLabelPDF,
  StorageUnitLabelPDF
} from "@carbon/documents/pdf";
import { toDocumentTemplate } from "@carbon/documents/template";
import {
  canHoldKanbanLabel,
  generateKanbanLabelZPL,
  generatePickLabelZPL,
  generateProductLabelZPL,
  generateStorageUnitLabelZPL,
  type KanbanLabelItem
} from "@carbon/documents/zpl";
import { ERP_URL, getMESUrl } from "@carbon/env";
import { storage } from "@carbon/files";
import { renderPdfToBuffer } from "@carbon/lib/document-data.server";
import { getCompanyLogoForLabel } from "@carbon/lib/label-company.server";
import { renderPackingSlipPdf } from "@carbon/lib/packing-slip-document.server";
import { renderPartialIdTagLabels } from "@carbon/lib/partial-id-tag-render.server";
import {
  loadPickLabelDocument,
  type PickLabelDocument,
  renderPickLabelPdf
} from "@carbon/lib/pick-label-document.server";
import { renderSalesInvoicePdf } from "@carbon/lib/sales-invoice-document.server";
import { getLogger } from "@carbon/logger";
import {
  type DocumentTypeId,
  getLabelTemplateType,
  type LabelTemplateType
} from "@carbon/printing";
import { renderWithBinderyPress } from "@carbon/printing/printing.server";
import type { LabelSize, ProductLabelItem } from "@carbon/utils/labels";
import { labelSizes, withLabelDpi } from "@carbon/utils/labels";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ReactElement } from "react";
import {
  type KanbanCardItem,
  resolveKanbanData,
  resolvePackingSlipData,
  resolvePartialIdTagData,
  resolveSalesInvoiceData,
  resolveStorageUnitData,
  resolveTrackedEntityData,
  type StorageUnitItem
} from "./resolvers";

type Client = SupabaseClient<Database>;

const log = getLogger("jobs", "print-job");

export type GeneratedContent = {
  content: string;
  contentType: "zpl" | "pdf";
};

/** The printer a document renders for: its format, its media and its dpi. */
export type RenderTarget = {
  format: "zpl" | "pdf";
  mediaSizeId: string;
  dpi: number;
};

/** The source document a print was asked for. */
export type PrintSource = {
  client: Client;
  sourceDocument: string;
  sourceDocumentId: string;
  companyId: string;
};

/** One document of a print, read and ready to render. */
export type PrintableDocument = {
  /** What the Print Manager names it by, after the source's readable id. */
  descriptionParts: string[];
  /** The fields a company's label template prints. */
  templateData: Record<string, unknown>;
  /** The label template slot that replaces the built-in layout, if any. */
  labelTemplateType: LabelTemplateType | null;
  /** The built-in layout. */
  renderBuiltIn: (target: RenderTarget) => Promise<GeneratedContent>;
};

/** What a source document prints for one document type. */
export type PrintableDocuments = {
  documents: PrintableDocument[];
  readableId: string | null;
  /**
   * Why the source has nothing to print, for the Print Manager; null when it
   * has documents, or none and that is no mistake.
   */
  refusal: string | null;
};

type DocumentTypePrinter = (source: PrintSource) => Promise<PrintableDocuments>;

const nothingToPrint: PrintableDocuments = {
  documents: [],
  readableId: null,
  refusal: null
};

const KANBAN_CARD_NAMES: Record<KanbanCardItem["action"], string> = {
  order: "Create",
  start: "Start",
  complete: "Complete"
};

/** Every document type's printer, by its registry id (`documentTypeRegistry`). */
export const documentTypePrinters: Record<DocumentTypeId, DocumentTypePrinter> =
  {
    productLabel: async ({
      client,
      sourceDocument,
      sourceDocumentId,
      companyId
    }) => {
      const resolved = await resolveTrackedEntityData(
        client,
        sourceDocument,
        sourceDocumentId,
        companyId
      );
      if (!resolved) return nothingToPrint;
      return {
        readableId: resolved.readableId,
        refusal: null,
        documents: resolved.items.map((item) => ({
          descriptionParts: [item.itemId, item.number].filter(Boolean),
          templateData: { ...item },
          labelTemplateType: getLabelTemplateType(
            "productLabel",
            item.trackingType
          ),
          renderBuiltIn: (target) =>
            renderProductLabel(client, companyId, item, target)
        }))
      };
    },

    kanbanCard: async ({ client, sourceDocumentId, companyId }) => {
      const resolved = await resolveKanbanData(client, sourceDocumentId);
      if (!resolved) return nothingToPrint;
      return {
        readableId: resolved.readableId,
        refusal: null,
        documents: resolved.items.map((item) => ({
          descriptionParts: [
            item.itemId,
            KANBAN_CARD_NAMES[item.action]
          ].filter(Boolean),
          templateData: { ...item },
          labelTemplateType: getLabelTemplateType("kanbanCard"),
          renderBuiltIn: (target) =>
            renderKanbanCard(client, companyId, item, target)
        }))
      };
    },

    pickLabel: async ({ client, sourceDocumentId, companyId }) => {
      const read = await loadPickLabelDocument(client, {
        pickingListLineId: sourceDocumentId,
        companyId
      });
      if (read.error) {
        throw new Error("Could not read the picking list line", {
          cause: read.error
        });
      }
      if (read.refusal) {
        return {
          ...nothingToPrint,
          refusal: `No pick label: ${PICK_LABEL_REFUSALS[read.refusal]}`
        };
      }
      const { document } = read;
      return {
        readableId: document.label.pickingListReadableId,
        refusal: null,
        documents: [
          {
            descriptionParts: [
              document.label.jobReadableId,
              document.label.itemReadableId
            ],
            templateData: { ...document.label },
            labelTemplateType: getLabelTemplateType("pickLabel"),
            renderBuiltIn: (target) => renderPickLabel(document, target)
          }
        ]
      };
    },

    storageUnitLabel: async ({ client, sourceDocumentId }) => {
      const resolved = await resolveStorageUnitData(client, sourceDocumentId);
      if (!resolved) return nothingToPrint;
      return {
        readableId: resolved.readableId,
        refusal: null,
        documents: resolved.items.map((item) => ({
          descriptionParts: [],
          templateData: { ...item },
          labelTemplateType: getLabelTemplateType("storageUnitLabel"),
          renderBuiltIn: (target) => renderStorageUnitLabel(item, target)
        }))
      };
    },

    partialIdTag: async ({ client, sourceDocumentId, companyId }) => {
      const resolved = await resolvePartialIdTagData(
        client,
        sourceDocumentId,
        companyId
      );
      if (resolved.refusal) {
        return {
          ...nothingToPrint,
          readableId: resolved.readableId,
          refusal: resolved.refusal
        };
      }
      return {
        readableId: resolved.readableId,
        refusal: null,
        documents: resolved.items.map((item) => ({
          descriptionParts: [
            item.itemReadableId,
            `${item.containerNumber} of ${item.containerCount}`
          ].filter(Boolean),
          templateData: { ...item },
          labelTemplateType: getLabelTemplateType("partialIdTag"),
          renderBuiltIn: (target) =>
            renderPartialIdTag(client, companyId, item, target)
        }))
      };
    },

    packingSlip: async ({ client, sourceDocumentId, companyId }) => {
      const resolved = await resolvePackingSlipData(
        client,
        sourceDocumentId,
        companyId
      );
      return {
        readableId: resolved.readableId,
        refusal: null,
        documents: [
          {
            descriptionParts: [],
            templateData: { ...resolved.pdfProps },
            labelTemplateType: getLabelTemplateType("packingSlip"),
            renderBuiltIn: async ({ format }) => {
              requirePdf(format, "packing slip");
              return pdfContent(await renderPackingSlipPdf(resolved.pdfProps));
            }
          }
        ]
      };
    },

    salesInvoice: async ({ client, sourceDocumentId, companyId }) => {
      const resolved = await resolveSalesInvoiceData(
        client,
        sourceDocumentId,
        companyId
      );
      return {
        readableId: resolved.readableId,
        refusal: null,
        documents: [
          {
            descriptionParts: [],
            templateData: { ...resolved.pdfProps },
            labelTemplateType: getLabelTemplateType("salesInvoice"),
            renderBuiltIn: async ({ format }) => {
              requirePdf(format, "sales invoice");
              return pdfContent(await renderSalesInvoicePdf(resolved.pdfProps));
            }
          }
        ]
      };
    }
  };

/** A document drawn by the company's label template in BinderyPress. */
export async function renderWithTemplate(
  templateData: Record<string, unknown>,
  templateId: string,
  apiKey: string,
  format: "zpl" | "pdf"
): Promise<GeneratedContent> {
  const result = await renderWithBinderyPress({
    apiKey,
    templateId,
    data: templateData,
    format
  });

  return {
    content: result.content,
    contentType: result.contentType
  };
}

async function renderProductLabel(
  client: Client,
  companyId: string,
  item: ProductLabelItem,
  { format, mediaSizeId, dpi }: RenderTarget
): Promise<GeneratedContent> {
  const mediaSize = requireMediaSize(mediaSizeId, dpi);
  // Apply the company's tracking-label template + logo, same as the
  // interactive download routes — otherwise queued jobs print a layout
  // that doesn't match what the customizer shows.
  const { template, logo, labelCompany } = await loadProductLabelContext(
    client,
    companyId,
    mediaSize
  );
  if (format === "pdf") {
    return renderPdfContent(
      <ProductLabelPDF
        items={[item]}
        labelSize={mediaSize}
        template={template}
        company={labelCompany}
        logo={logo}
      />
    );
  }
  requireZplCapable(mediaSize);
  return {
    content: generateProductLabelZPL(
      item,
      mediaSize,
      template,
      logo,
      labelCompany
    ),
    contentType: "zpl"
  };
}

async function renderStorageUnitLabel(
  item: StorageUnitItem,
  { format, mediaSizeId, dpi }: RenderTarget
): Promise<GeneratedContent> {
  const mediaSize = requireMediaSize(mediaSizeId, dpi);
  if (format === "pdf") {
    return renderPdfContent(
      <StorageUnitLabelPDF items={[item]} labelSize={mediaSize} />
    );
  }
  requireZplCapable(mediaSize);
  return {
    content: generateStorageUnitLabelZPL(item, mediaSize),
    contentType: "zpl"
  };
}

function requirePdf(format: "zpl" | "pdf", documentName: string): void {
  if (format !== "pdf") {
    throw new Error(
      `A ${documentName} prints on a PDF printer; this printer takes ZPL.`
    );
  }
}

function pdfContent(body: Buffer): GeneratedContent {
  return { content: body.toString("base64"), contentType: "pdf" };
}

function requireMediaSize(mediaSizeId: string, dpi: number): LabelSize {
  const mediaSize = labelSizes.find((s) => s.id === mediaSizeId);
  if (!mediaSize) {
    throw new Error(`Unknown media size ${mediaSizeId}`);
  }
  return withLabelDpi(mediaSize, dpi);
}

/**
 * Resolve the company's tracking-label template + logo for a built-in render.
 * Mirrors the interactive label routes (which use `getDocumentTemplateConfig`
 * + `resolveLabelLogo`) so queued print jobs honor the customizer layout. The
 * jobs package can't import app modules, so it reads the row directly here.
 */
async function loadProductLabelContext(
  client: Client,
  companyId: string,
  labelSize: LabelSize
) {
  const [templateRow, labelCompany] = await Promise.all([
    client
      .from("documentTemplate")
      .select("*")
      .eq("companyId", companyId)
      .eq("documentType", "trackingLabel")
      .maybeSingle(),
    getCompanyLogoForLabel(client, companyId)
  ]);

  const template = toDocumentTemplate(templateRow.data, "trackingLabel");
  const logo = await resolveLabelLogo(labelCompany, template, labelSize);

  return { template, logo, labelCompany };
}

function requireZplCapable(mediaSize: LabelSize): void {
  if (!mediaSize.zpl) {
    throw new Error(`Media size ${mediaSize.id} does not support ZPL`);
  }
}

/**
 * The printer's media at its dpi, for a ZPL label with its own smallest size
 * (`canHold`: a kanban card, a pick label).
 *
 * @throws when the media size is unknown, cannot hold the label, or takes no
 * ZPL, naming the media.
 */
function requireZplLabelMedia(
  labelName: string,
  canHold: (size: LabelSize) => boolean,
  { mediaSizeId, dpi }: RenderTarget
): LabelSize {
  const mediaSize = requireMediaSize(mediaSizeId, dpi);
  if (!canHold(mediaSize)) {
    throw new Error(
      `A ${labelName} needs a label of at least 3" x 2"; this printer's media size is ${mediaSizeId}.`
    );
  }
  requireZplCapable(mediaSize);
  return mediaSize;
}

async function renderPdfContent(
  element: ReactElement
): Promise<GeneratedContent> {
  return pdfContent(await renderPdfToBuffer(element));
}

/**
 * One kanban card, for the item's action (Create, Start or Complete), at the
 * printer's media size when the medium holds one
 * (3" x 2" and up): ZPL for a Zebra, else a one-card PDF. A PDF printer with
 * a smaller or no medium (an office printer) prints the company's Kanban
 * Label Size setting, the letter sheet by default.
 */
async function renderKanbanCard(
  client: Client,
  companyId: string,
  item: KanbanCardItem,
  target: RenderTarget
): Promise<GeneratedContent> {
  const mediaSize = labelSizes.find((s) => s.id === target.mediaSizeId);
  const cardSize =
    mediaSize && canHoldKanbanLabel(mediaSize)
      ? withLabelDpi(mediaSize, target.dpi)
      : undefined;

  const label: KanbanLabelItem = {
    id: item.id,
    kanbanId: item.kanbanId,
    itemName: item.itemName,
    itemReadableId: item.itemId,
    locationName: item.locationName,
    storageUnitName: item.storageUnitName,
    fromStorageUnitName: item.fromStorageUnitName,
    supplierName: item.supplierName,
    quantity: item.quantity,
    replenishmentLevel: item.replenishmentLevel,
    unitOfMeasureCode: item.unitOfMeasureCode
  };

  if (target.format === "zpl") {
    return {
      content: generateKanbanLabelZPL(
        label,
        requireZplLabelMedia("kanban card", canHoldKanbanLabel, target),
        ERP_URL ?? "",
        item.action
      ),
      contentType: "zpl"
    };
  }

  const labelSize = cardSize ?? (await getKanbanLabelSize(client, companyId));

  // Only the letter sheet prints the item thumbnail.
  if (!labelSize && item.thumbnailPath) {
    // Private object paths are prefixed with the owning companyId segment.
    const ownerId = item.thumbnailPath.split("/")[0] ?? "";
    const { data } = await storage(client)
      .company(ownerId)
      .download(item.thumbnailPath);
    if (data) {
      const buffer = Buffer.from(await data.arrayBuffer());
      const ext = item.thumbnailPath.split(".").pop()?.toLowerCase();
      const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "image/png";
      label.thumbnail = `data:${mime};base64,${buffer.toString("base64")}`;
    }
  }

  return renderPdfContent(
    <KanbanLabelPDF
      baseUrl={ERP_URL ?? ""}
      labels={[label]}
      action={item.action}
      labelSize={labelSize}
    />
  );
}

/** One 4x6 partial ID tag, whatever the printer's media: the layout is fixed. */
async function renderPartialIdTag(
  client: Client,
  companyId: string,
  item: PartialIdTagLabelItem,
  { format, dpi }: RenderTarget
): Promise<GeneratedContent> {
  const args = { companyId, labels: [item], baseUrl: getMESUrl(), dpi };
  return format === "pdf"
    ? pdfContent(await renderPartialIdTagLabels(client, { ...args, format }))
    : {
        content: await renderPartialIdTagLabels(client, { ...args, format }),
        contentType: "zpl"
      };
}

/**
 * One pick label. ZPL needs media that can hold one (`canHoldPickLabel`) and
 * prints at the media size; a PDF prints one label on the page
 * `pickLabelPdfPageSize` chooses.
 *
 * @throws when a ZPL printer's media is unknown, cannot hold the label, or
 * takes no ZPL.
 */
async function renderPickLabel(
  document: PickLabelDocument,
  target: RenderTarget
): Promise<GeneratedContent> {
  if (target.format === "zpl") {
    return {
      content: generatePickLabelZPL(
        document.label,
        requireZplLabelMedia("pick label", canHoldPickLabel, target),
        document.settings
      ),
      contentType: "zpl"
    };
  }
  return pdfContent(
    await renderPickLabelPdf(
      document,
      labelSizes.find((s) => s.id === target.mediaSizeId)
    )
  );
}

/**
 * The company's Kanban Label Size; undefined is the letter sheet. A failed
 * read is logged and prints the letter sheet: the card still prints.
 */
async function getKanbanLabelSize(
  client: Client,
  companyId: string
): Promise<LabelSize | undefined> {
  const { data, error } = await client
    .from("companySettings")
    .select("kanbanLabelSize")
    .eq("id", companyId)
    .maybeSingle();
  if (error) {
    log.warning(
      "Could not read the Kanban Label Size; printing the letter sheet",
      {
        companyId,
        error
      }
    );
    return undefined;
  }
  return labelSizes.find((s) => s.id === data?.kanbanLabelSize);
}
