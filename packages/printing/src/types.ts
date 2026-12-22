// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { LabelDpi } from "@carbon/utils/labels";

export type ContextAssignment = {
  printerRouteId: string | null;
  autoPrint: boolean;
};

export type LocationAssignment = {
  defaultPrinterRouteId: string | null;
  defaultAutoPrint: boolean;
  shipping: ContextAssignment;
  receiving: ContextAssignment;
  inventory: ContextAssignment;
  kanban: ContextAssignment;
  /** Full-page documents (packing slips, invoices); absent on older settings. */
  documents?: ContextAssignment;
  workCenters: Record<string, ContextAssignment>;
};

export type PrintingSettings = {
  assignments: Record<string, LocationAssignment>;
};

export type PrinterRoute = {
  id: string;
  companyId: string;
  locationId: string | null;
  name: string;
  format: "zpl" | "pdf";
  mediaSizeId: string | null;
  dpi: LabelDpi;
  printerUrl: string;
  /** The API key itself is in Supabase Vault and never leaves the server. */
  hasApiKey: boolean;
};

/** A printer as every screen sees it, to pick one: its URL and key stay on the server. */
export type PrinterChoice = Pick<
  PrinterRoute,
  "id" | "name" | "format" | "locationId" | "mediaSizeId" | "dpi"
>;

export type PrintJobStatus =
  | "generating"
  | "queued"
  | "printing"
  | "completed"
  | "failed";
export type PrintJobOrigin = "auto" | "manual" | "reprint";
export type PrintJobContentType = "zpl" | "pdf";

export type PrintJob = {
  id: string;
  companyId: string;
  status: PrintJobStatus;
  contentType: PrintJobContentType | null;
  content: string | null;
  printerUrl: string;
  sourceDocument: string;
  sourceDocumentId: string;
  sourceDocumentReadableId: string | null;
  description: string;
  origin: PrintJobOrigin;
  error: string | null;
  attempts: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string | null;
  updatedBy: string | null;
  completedAt: string | null;
};
