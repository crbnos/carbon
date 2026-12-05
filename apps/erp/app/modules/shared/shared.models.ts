// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Constants, type Database } from "@carbon/database";
import { type PageId, pageOfTable } from "@carbon/database/access";
import { fetchAll } from "@carbon/database/fetch-all";
import type {
  BuyPriceBreak,
  CurrencyRate,
  SupplierPriceBreak,
  SupplierPriceMap
} from "@carbon/database/supplier-part-price";
import { adminApprovalApproverIds } from "@carbon/ee/approvals";
import { TiptapText } from "@carbon/files/markdown";
import { photoCapturesSchema } from "@carbon/utils/photo-captures";
import { type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { zfd } from "zod-form-data";

export const chartIntervals = [
  { key: "week", label: "Week" },
  { key: "month", label: "Month" },
  { key: "quarter", label: "Quarter" },
  { key: "year", label: "Year" },
  { key: "custom", label: "Custom" }
];

export { documentTypes } from "@carbon/files";

export const incoterms = [
  "EXW",
  "FCA",
  "FAS",
  "FOB",
  "CPT",
  "CIP",
  "CFR",
  "CIF",
  "DAP",
  "DPU",
  "DDP"
] as const;

export const inspectionStatus = ["Pass", "Fail"] as const;

export const tablesWithTags = [
  "consumable",
  "fixture",
  "job",
  "material",
  "part",
  "service",
  "suggestion",
  "tool"
];

/**
 * Item types that can appear as a BOM/method material component. Tool and
 * Service are intentionally excluded — tools attach to operations
 * (methodOperationTool) and services are billable activities bought or
 * performed; neither is ever consumed as a component.
 */
export const methodItemType = ["Part", "Material", "Consumable"] as const;

/**
 * Item types that can appear as a top-level quote/sales-order/purchase-order/
 * invoice line. Tools and services are bought and sold even though neither is
 * a method component, so this is wider than methodItemType.
 */
export const itemType = [
  "Part",
  "Material",
  "Tool",
  "Consumable",
  "Service"
] as const;

export const months = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December"
] as const;

export const methodOperationOrders = [
  "After Previous",
  "With Previous"
] as const;

export const methodType = [
  "Purchase to Order",
  "Pull from Inventory",
  "Make to Order"
] as const;

/**
 * Delivery date check levels (companySettings / itemPlanning.deliveryDateControl).
 */
export const deliveryDateControlTypes =
  Constants.public.Enums.deliveryDateControl;

export const sourcingType = [
  "Specified",
  "Drop Ship",
  "Ship from Inventory"
] as const;

export const taxExemptionReasons = [
  "Resale",
  "Government",
  "Nonprofit",
  "Agriculture",
  "Industrial",
  "Export",
  "Medical",
  "Educational",
  "Religious",
  "Other"
] as const;

export const validMethodTypesByReplenishment: Record<
  string,
  readonly (typeof methodType)[number][]
> = {
  Buy: ["Pull from Inventory", "Purchase to Order"],
  Make: ["Pull from Inventory", "Make to Order"],
  "Buy and Make": ["Pull from Inventory", "Purchase to Order"]
};

export function getValidMethodTypes(
  replenishmentSystem: string
): readonly (typeof methodType)[number][] {
  return validMethodTypesByReplenishment[replenishmentSystem] ?? [];
}

export const noteValidator = z.object({
  id: zfd.text(z.string().optional()),
  documentId: z.string().min(1),
  note: z.string().min(1, { message: "Note is required" })
});

// The single operation classification, shared by operations (methodOperation /
// quoteOperation / jobOperation) and by processes (process.processType) — one
// Postgres enum backs both so they can never drift. Subcontract logic keys on
// === "Outside Processing"; in-house logic keys on !== "Outside Processing"
// (never an enumeration of the in-house values) so future in-house types inherit
// costing/scheduling/PO behavior unchanged.
// See .ai/specs/implemented/2026-07-20-operation-type-consolidation.md.
export const operationTypes = [
  "Process",
  "Assembly",
  "Inspection",
  "Outside Processing"
] as const;

export type OperationType = (typeof operationTypes)[number];

// Each operation type has exactly one instruction-source pointer: Process →
// procedureId, Assembly → assemblyInstructionId, Inspection →
// inspectionDocumentId. Writes go through this so a stale pointer can't survive
// a type change (sanitize() only nullifies present-undefined keys — it never
// clears an omitted field). See .ai/specs/implemented/2026-07-21-operation-instruction-sources.md.
// The same holds for the work center: Outside Processing runs at the supplier,
// and a work center left over from an in-house type put the operation on the
// MES Work Centers board.
/**
 * A yes/no field. An API caller sends a JSON boolean and a form posts
 * `"true"` / `"false"`; both parse to a boolean. Typed as taking a boolean, so
 * the published API schema says `boolean`: the form's strings are its own.
 */
export const booleanField = () =>
  z.preprocess(
    (value) => (value === "true" ? true : value === "false" ? false : value),
    z.boolean()
  ) as unknown as z.ZodType<boolean, boolean>;

/**
 * A JSON value. A form posts it as text in a hidden field; an API caller sends
 * the value itself. Typed as the value, so the published API schema describes
 * it instead of "anything". Text that is not JSON is left for `schema` to refuse.
 */
export const jsonInput = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => {
    if (typeof value !== "string") return value;
    if (value.trim() === "") return undefined;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }, schema) as unknown as T;

export function normalizeOperationSourceIds<
  T extends {
    operationType?: string;
    procedureId?: string | null;
    assemblyInstructionId?: string | null;
    inspectionDocumentId?: string | null;
    workCenterId?: string | null;
  }
>(operation: T): T {
  // The type's own pointer is written only when the caller sent it (a form
  // clearing it sends the key); a partial update that left it out keeps it.
  const own = <K extends keyof T>(key: K, type: string) =>
    operation.operationType !== type
      ? { [key]: null }
      : key in operation
        ? { [key]: operation[key] || null }
        : {};
  return {
    ...operation,
    ...(operation.operationType === "Outside Processing"
      ? { workCenterId: null }
      : {}),
    ...own("procedureId", "Process"),
    ...own("assemblyInstructionId", "Assembly"),
    ...own("inspectionDocumentId", "Inspection")
  };
}

export const procedureStepType = [
  "Task",
  "Value",
  "Measurement",
  "Checkbox",
  "Timestamp",
  "Person",
  "List",
  "File",
  "Inspection"
] as const;

export const feedbackValidator = z.object({
  feedback: z.string().min(1, { message: "" }),
  attachmentPath: z.string().optional(),
  location: z.string()
});

export const processTypes = [
  "Inside",
  "Outside",
  "Inside and Outside"
] as const;

export const suggestionValidator = z.object({
  suggestion: z.string().min(1, { message: "Suggestion is required" }),
  emoji: z.string().default("💡"),
  attachmentPath: z.string().optional(),
  path: z.string(),
  userId: zfd.text(z.string().optional()),
  sendToCarbon: zfd
    .text(z.string().optional())
    .transform((value) => value === "true")
});

export const oAuthCallbackSchema = z.object({
  code: z.string(),
  state: z.string()
});

/**
 * Coerces whatever a caller sent for a rich-text column into a tiptap document
 * object. Accepts Markdown text, a JSON-encoded document (a form post), or the
 * document itself (an MCP / API JSON body). `format: "text"` stores text as
 * typed instead of reading it as Markdown.
 *
 * Rich-text columns (`internalNotes`, `externalNotes`, step descriptions) are
 * `json`, and they MUST hold an object. A JSON string scalar stored there is
 * read back by supabase-js as a JS string; when the row is later copied through
 * Kysely (quote → sales order, RFQ → quote, quote → revision, method copies)
 * the Postgres driver sends that string as raw text and Postgres rejects it
 * with `invalid input syntax for type json`. The server functions serialise on
 * their side too (`@carbon/database/json`), but the write side must never store the
 * scalar in the first place. Never drops content to `{}`.
 *
 * Returns `any`: the doc is consumed both as a DB Json value and as editor
 * JSONContent, and a narrower type breaks one of the two call sites.
 */
export function toTiptapDoc(
  value: unknown,
  format: "markdown" | "text" = "markdown"
): any {
  return TiptapText(value, { format }).toDocument();
}

/**
 * Optional rich-text field: absent or empty leaves the column untouched,
 * anything else is stored as a tiptap document via `toTiptapDoc`. Declared as
 * `string | object` on the input side so the MCP manifest (which publishes the
 * INPUT schema) tells a caller both shapes are accepted, instead of the bare
 * `{}` a `z.any()` produced.
 */
// A node's `content` must be a list of nodes, at every depth: a document
// whose content was a string reached the editor and RichTextView, which walk
// it as an array.
type TiptapNodeInput = { type: string; content?: TiptapNodeInput[] };
const tiptapNodeInput: z.ZodType<TiptapNodeInput> = z.lazy(() =>
  z.looseObject({
    type: z.string().min(1),
    text: z.string().optional(),
    content: z.array(tiptapNodeInput).optional()
  })
);
const tiptapDocumentInput = z.looseObject({
  type: z.literal("doc"),
  content: z.array(tiptapNodeInput).optional()
});

const tiptapDocInput = (format?: "markdown" | "text") =>
  z
    .union([
      z.string(),
      // A Tiptap document, or `{}` to clear; any other object is refused.
      tiptapDocumentInput,
      z.strictObject({})
    ])
    .transform((value): any =>
      value === "" ? undefined : toTiptapDoc(value, format)
    )
    // `.optional()` LAST so the inferred key is optional (`notes?:`) — placing
    // it before the transform makes zod infer a required key and every caller
    // that omits `notes` stops compiling.
    .optional();

/** Text read as Markdown. */
export const optionalTiptapDoc = tiptapDocInput();

/**
 * Text stored as typed, for a field edited in a plain textarea that reads it
 * back with `TiptapText(…).toString()`: Markdown markers would not survive that
 * round trip (`1. Ship` would come back as `Ship`).
 */
export const optionalPlainTextDoc = tiptapDocInput("text");

/** Required rich text: Markdown, or a Tiptap document. */
export const requiredTiptapDoc = z
  .union([z.string().trim().min(1), tiptapDocumentInput])
  .transform((value): any => toTiptapDoc(value));

/**
 * A List step's options. Blank rows (the empty row "Add option" leaves) are
 * dropped before the step's refine runs, so a trailing empty row never blocks a
 * save and is never stored.
 */
export const stepListValues = z
  .array(z.string())
  .transform((values) => values.filter((value) => value.trim() !== ""))
  .optional();

/**
 * An Inspection step's named photos (`@carbon/utils/photo-captures`). The form
 * posts the whole object as JSON; the step save turns it into what is stored
 * with `stepPhotoCaptures`.
 */
export const stepPhotoCapturesInput = jsonInput(photoCapturesSchema.optional());

export const operationStepValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    operationId: z.string().min(1, { message: "Operation is required" }),
    name: z.string().trim().min(1, { message: "Name is required" }),
    description: z
      .string()
      .min(1, { message: "Description is required" })
      .transform((val): any => toTiptapDoc(val)),
    type: z.enum(procedureStepType, {
      error: "Type is required"
    }),
    unitOfMeasureCode: zfd.text(z.string().optional()),
    minValue: zfd.numeric(z.number().min(0).optional()),
    maxValue: zfd.numeric(z.number().min(0).optional()),
    listValues: stepListValues,
    photoCaptures: stepPhotoCapturesInput,
    sortOrder: zfd.numeric(z.number().min(0).optional())
  })
  .refine(
    (data) => {
      if (data.type === "Measurement") {
        return !!data.unitOfMeasureCode;
      }
      return true;
    },
    {
      message: "Unit of measure is required",
      path: ["unitOfMeasureCode"]
    }
  )
  .refine(
    (data) => {
      if (data.type === "List") {
        return Array.isArray(data.listValues) && data.listValues.length > 0;
      }
      return true;
    },
    {
      message: "List options are required",
      path: ["listValues"]
    }
  )
  .refine(
    (data) => {
      if (data.minValue != null && data.maxValue != null) {
        return data.maxValue >= data.minValue;
      }
      return true;
    },
    {
      message: "Maximum value must be greater than or equal to minimum value",
      path: ["maxValue"]
    }
  );

/**
 * Display sizes for a step reference image, honored in the BOP editor grid and the MES
 * operator view. Kept as a plain const tuple so both the zod enum and the UI reuse it.
 */
export const slideSizes = ["small", "medium", "large"] as const;
export type SlideSize = (typeof slideSizes)[number];

/**
 * A single numbered annotation pin overlaid on a slide image. x/y are fractions (0..1) of
 * the image box so a pin stays put at any rendered size. The pin's number is its position
 * in the array (index + 1); label + color are optional.
 */
export const slideAnnotationValidator = z.object({
  id: z.string(),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  label: z.string().optional(),
  color: z.string().optional(),
  // Optional "smart hotspot" link: the tool (item) this pin points at. Matches an
  // operationTool.toolId, so the MES view can name the tool and badge it with the
  // pin's sequence number. The pin's number (array index + 1) is the fastener order.
  toolId: z.string().optional()
});
export type SlideAnnotation = z.infer<typeof slideAnnotationValidator>;

/**
 * A reference "slide" attached to an operation step — either an image (`imagePath`) or a
 * 3D model (`modelUploadId` → modelUpload; STEP sources are converted to GLB by the
 * assembler service). Authored on the method and copied to job/quote by get-method.
 * A create must carry one of the two; updates may omit both (sanitize() drops absent
 * fields so a caption/size-only save never wipes the content). Pins are image-only.
 * `annotations` arrives over FormData as a JSON string and is parsed into an array here.
 */
export const operationStepSlideValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    stepId: z.string().min(1, { message: "Step is required" }),
    imagePath: zfd.text(z.string().optional()),
    modelUploadId: zfd.text(z.string().optional()),
    caption: zfd.text(z.string().optional()),
    sortOrder: zfd.numeric(z.number().min(0).optional()),
    size: zfd.text(z.enum(slideSizes).optional()),
    // Absent = "not changed" (preserve on update / default on insert); a JSON string (incl.
    // "[]" to clear) = the new pin set. Returning undefined when absent lets sanitize() drop
    // it so a caption/size-only save never wipes existing annotations.
    annotations: zfd.text(z.string().optional()).transform((value, ctx) => {
      if (!value) return undefined;
      try {
        return z.array(slideAnnotationValidator).parse(JSON.parse(value));
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Invalid annotations"
        });
        return z.NEVER;
      }
    })
  })
  .superRefine((slide, ctx) => {
    if (!slide.id && !slide.imagePath && !slide.modelUploadId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "An image or model is required",
        path: ["imagePath"]
      });
    }
  });

export const operationToolValidator = z.object({
  id: zfd.text(z.string().optional()),
  operationId: z.string().min(1, { message: "Operation is required" }),
  toolId: z.string().min(1, { message: "Tool is required" }),
  quantity: zfd.numeric(
    z.number().min(0.000001, { message: "Quantity is required" })
  )
});

export const operationParameterValidator = z.object({
  id: zfd.text(z.string().optional()),
  operationId: z.string().min(1, { message: "Operation is required" }),
  key: z.string().min(1, { message: "Key is required" }),
  value: z.string().min(1, { message: "Value is required" })
});

export const savedViewValidator = z.object({
  id: zfd.text(z.string().optional()),
  table: z.string(),
  name: z
    .string()
    .trim()
    .min(1, { message: "A name is required to save a view" }),
  description: z.string().optional(),
  filter: z.string().optional(),
  sort: z.string().optional(),
  state: z.string(),
  type: z.enum(["Public", "Private"])
});

export const savedViewStateValidator = z.object({
  columnOrder: z.array(z.string()),
  columnPinning: z.any(),
  // Views saved before the fix hold a user id for createdBy/updatedBy; the table shows those columns.
  columnVisibility: z.record(
    z.string(),
    z.unknown().transform((visible) => visible !== false)
  ),
  filters: z.array(z.string()).optional(),
  sorts: z.array(z.string()).optional()
});

/**
 * An Inspection operation needs its inspection plan: unlike times, units and
 * rates, nothing can fill it in. Spread into `.refine(...)`.
 */
export const inspectionPlanRequired: [
  (operation: {
    operationType: string;
    inspectionDocumentId?: string;
  }) => boolean,
  { message: string; path: string[] }
] = [
  (operation) =>
    operation.operationType !== "Inspection" ||
    !!operation.inspectionDocumentId,
  { message: "Inspection Plan is required", path: ["inspectionDocumentId"] }
];

export const standardFactorType = [
  "Hours/Piece",
  "Hours/100 Pieces",
  "Hours/1000 Pieces",
  "Minutes/Piece",
  "Minutes/100 Pieces",
  "Minutes/1000 Pieces",
  "Pieces/Hour",
  "Pieces/Minute",
  "Seconds/Piece",
  "Total Hours",
  "Total Minutes"
] as const;

/** A costing break: inventory quantity, base-currency price per inventory unit. */
export type PriceBreak = BuyPriceBreak;

export type { SupplierPriceMap };

/**
 * A supplier part's pricing as the supplier quoted it — per purchase unit, in
 * `currency.currencyCode` — with that currency's current rate.
 */
export type SupplierPartPricing = {
  priceBreaks: SupplierPriceBreak[];
  supplierUnitPrice: number | null;
  currency: CurrencyRate;
};

export type NoteField = "internalNotes" | "externalNotes" | "notes";
type PublicTables = Database["public"]["Tables"];

/**
 * The notes fields a person edits in the app, per table: what `setNotes` may
 * set. Each one is a column of its table (checked below).
 */
export const noteFields = {
  salesRfq: ["internalNotes", "externalNotes"],
  salesRfqLine: ["internalNotes", "externalNotes"],
  quote: ["internalNotes", "externalNotes"],
  quoteLine: ["internalNotes", "externalNotes"],
  salesOrder: ["internalNotes", "externalNotes"],
  salesOrderLine: ["internalNotes", "externalNotes"],
  salesInvoice: ["internalNotes", "externalNotes"],
  salesInvoiceLine: ["internalNotes", "externalNotes"],
  purchasingRfq: ["internalNotes"],
  purchasingRfqLine: ["internalNotes", "externalNotes"],
  supplierQuote: ["internalNotes", "externalNotes"],
  supplierQuoteLine: ["internalNotes", "externalNotes"],
  purchaseOrder: ["internalNotes", "externalNotes"],
  purchaseOrderLine: ["internalNotes", "externalNotes"],
  purchaseInvoice: ["internalNotes"],
  purchaseInvoiceLine: ["internalNotes"],
  receipt: ["internalNotes"],
  shipment: ["internalNotes", "externalNotes"],
  job: ["notes"],
  item: ["notes"],
  fixedAsset: ["notes"],
  pickingList: ["notes"],
  stockTransfer: ["notes"]
} as const satisfies {
  readonly [T in keyof PublicTables]?: readonly (keyof PublicTables[T]["Row"] &
    NoteField)[];
};

export type NoteTable = keyof typeof noteFields;
export const noteTables = Object.keys(noteFields) as [
  NoteTable,
  ...NoteTable[]
];

/** The tables with an `assignee` column: what `assignRecord` may assign. */
export const assignableTables = [
  "changeOrder",
  "changeOrderActionTask",
  "customer",
  "item",
  "job",
  "jobOperation",
  "lease",
  "maintenanceDispatch",
  "nonConformance",
  "nonConformanceActionTask",
  "nonConformanceApprovalTask",
  "nonConformanceReviewer",
  "pickingList",
  "planningAction",
  "procedure",
  "purchaseInvoice",
  "purchaseOrder",
  "purchaseReturnOrder",
  "purchasingRfq",
  "qualityDocument",
  "quote",
  "receipt",
  "riskRegister",
  "salesInvoice",
  "salesOrder",
  "salesOrderShipment",
  "salesReturnOrder",
  "salesRfq",
  "shipment",
  "stockTransfer",
  "supplier",
  "supplierQuote",
  "training"
] as const;

// ─── Admin force delete ───
//
// One Admin asks to delete a document the normal delete refuses, with a
// reason and its number typed; another Admin approves. Purchase orders
// (`purchaseOrderForceDeleteRequest`, purchasing) and the documents below
// (`forceDeleteRequest`, `requestDocumentForceDelete`) share these rules.

export const FORCE_DELETE_MIN_REASON_LENGTH = 10;

export const forceDeleteDocumentTypes = [
  "purchaseInvoice",
  "salesInvoice",
  "receipt",
  "payment"
] as const;

export type ForceDeleteDocumentType = (typeof forceDeleteDocumentTypes)[number];

/** The document's name in messages: "purchase invoice PI000012". */
export const forceDeleteDocumentLabel: Record<ForceDeleteDocumentType, string> =
  {
    purchaseInvoice: "purchase invoice",
    salesInvoice: "sales invoice",
    receipt: "receipt",
    payment: "payment"
  };

export const forceDeleteRequestValidator = z.object({
  intent: z.literal("request"),
  reason: z
    .string()
    .trim()
    .min(FORCE_DELETE_MIN_REASON_LENGTH, {
      message: `Explain why, in at least ${FORCE_DELETE_MIN_REASON_LENGTH} characters`
    }),
  confirmation: z
    .string()
    .trim()
    .min(1, { message: "Type the document number" }),
  approverId: zfd.text(z.string().optional())
});

export const forceDeleteDecisionValidator = z.object({
  intent: z.enum(["approve", "reject", "cancel"]),
  requestId: z.string().min(1, { message: "Request is required" }),
  notes: zfd.text(z.string().optional())
});

/**
 * A request is Approving while an Admin's approval runs: its void commits on
 * its own, so nothing may cancel, reject or approve it again meanwhile.
 */
export const FORCE_DELETE_APPROVING_MESSAGE =
  "Another Admin is approving this force delete right now";

/** Why `userId` cannot approve this request, or null. */
export function forceDeleteApprovalRefusal({
  status,
  requestedBy,
  approverId,
  userId,
  approverIds
}: {
  status: string;
  requestedBy: string;
  approverId: string | null;
  userId: string;
  approverIds: string[];
}): string | null {
  if (status === "Approving") return FORCE_DELETE_APPROVING_MESSAGE;
  if (status !== "Pending") {
    return `This force delete request is ${status.toLowerCase()}`;
  }
  if (
    adminApprovalApproverIds(approverIds, requestedBy, approverId).includes(
      userId
    )
  ) {
    return null;
  }
  if (approverId) {
    return "This force delete was sent to another Admin to approve";
  }
  if (requestedBy === userId) {
    return "You asked for this force delete: another Admin must approve it";
  }
  return "Only one of the account's Admins can approve a force delete";
}

export type ForceDeleteApproval = {
  mode: "others" | "self" | "nobody";
  approvers: { id: string; name: string }[];
  canApprove: boolean;
};

export const NO_FORCE_DELETE_APPROVAL: ForceDeleteApproval = {
  mode: "nobody",
  approvers: [],
  canApprove: false
};

export function forceDeleteApproval(
  names: Map<string, string>,
  requestedBy: string,
  userId: string,
  approverId: string | null = null
): ForceDeleteApproval {
  const ids = adminApprovalApproverIds(
    [...names.keys()],
    requestedBy,
    approverId
  );
  return {
    mode:
      ids.length === 0 ? "nobody" : ids[0] === requestedBy ? "self" : "others",
    approvers: ids.map((id) => ({ id, name: names.get(id) ?? "" })),
    canApprove: ids.includes(userId)
  };
}

export const FORCE_DELETE_UNKNOWN_APPROVER_MESSAGE =
  "Pick one of the Admins who can approve this force delete";

export function forceDeleteNotifiedApproverIds(
  approverIds: string[],
  requestedBy: string,
  approverId: string | undefined
): string[] | null {
  const eligible = adminApprovalApproverIds(approverIds, requestedBy);
  if (!approverId) return eligible;
  return eligible.includes(approverId) ? [approverId] : null;
}

export function forceDeleteStatusRefusal(
  status: string,
  readableId: string
): string | null {
  return status === "Draft"
    ? `${readableId} is a Draft: delete it instead, no approval is needed`
    : null;
}

export const FORCE_DELETE_NO_APPROVER_MESSAGE =
  "Nobody in this account can approve a force delete. Carbon staff do not approve them: one of the company's own Admins must ask";

/**
 * Why `userId` cannot reject or cancel this request, or null. Any Admin may
 * reject it; only the Admin who asked may cancel it.
 */
export function forceDeleteWithdrawRefusal({
  intent,
  status,
  requestedBy,
  userId,
  isAdmin
}: {
  intent: "reject" | "cancel";
  status: string;
  requestedBy: string;
  userId: string;
  isAdmin: boolean;
}): string | null {
  if (status === "Approving") return FORCE_DELETE_APPROVING_MESSAGE;
  if (status !== "Pending") {
    return `This force delete request is ${status.toLowerCase()}`;
  }
  if (!isAdmin) return "Only an Admin can decide a force delete";
  if (intent === "cancel" && requestedBy !== userId) {
    return "Only the Admin who asked can cancel this force delete; reject it instead";
  }
  return null;
}

/** Whether the document's own number was typed to confirm (case and spaces ignored). */
export function isForceDeleteConfirmed(
  confirmation: string,
  readableId: string
): boolean {
  const norm = (s: string) => s.replace(/\s+/g, "").toUpperCase();
  return norm(confirmation) !== "" && norm(confirmation) === norm(readableId);
}

/**
 * The `documentId` of a document force delete notification:
 * "<documentType>:<documentId>:<requestId>", so its link opens the document
 * and its content reads the request after the document is gone.
 */
export function forceDeleteNotificationId(
  documentType: ForceDeleteDocumentType,
  documentId: string,
  requestId: string
): string {
  return `${documentType}:${documentId}:${requestId}`;
}

/**
 * API notes (`.describe()`) for input fields a supplier sees on what we send
 * them. The MCP manifest reads each one through its name, so keep each a plain
 * string literal.
 */
export const itemNameNote =
  "Short description. Printed on returns to suppliers and copied onto new purchase order, RFQ and supplier quote lines, which suppliers see: keep internal notes out.";
export const itemDescriptionNote =
  "Long description. Printed under the item on purchase orders sent to suppliers, including existing ones: keep internal notes out.";
export const purchaseOrderLineDescriptionNote =
  "Printed on the purchase order the supplier receives: keep internal notes out.";
export const purchaseOrderExternalNotesNote =
  "Printed on the purchase order and in its email to the supplier: keep internal notes out.";
export const rfqLineDescriptionNote =
  "Printed on the RFQ the supplier receives: keep internal notes out.";
export const supplierQuoteLineDescriptionNote =
  "Shown to the supplier on the quote page they price: keep internal notes out.";
export const jobOperationDescriptionNote =
  "Printed on the outside-processing purchase order for this operation, which the supplier receives: keep internal notes out.";
export const issueNameNote =
  "Shown to the supplier on the issue's corrective action (SCAR) page: keep internal notes out.";

// CSV imports

// to avoid a circular dependency
const itemReplenishmentSystems = ["Buy", "Make", "Buy and Make"] as const;
// Services are either bought from a supplier (outside processing) or performed
// in-house — they are never both.
const serviceReplenishmentSystems = ["Buy", "Make"] as const;
const itemTrackingTypes = [
  "Inventory",
  "Non-Inventory",
  "Serial",
  "Batch"
] as const;
// Shared so the four-value explanation stays in one place (it had drifted to a
// stale two-value description duplicated across every item type).
const itemTrackingTypeDescription =
  "How the item's stock is tracked: Inventory (stocked and counted), Non-Inventory (not stocked, e.g. services), Batch (tracked by lot), or Serial (tracked per individual unit).";
const supplierStatusTypes = [
  "Active",
  "Inactive",
  "Pending",
  "Rejected"
] as const;

/**
 * Name-only lookups that may be created inline during a CSV import. The value
 * doubles as the lookup's table name; the create-lookup route's zod enum, its
 * permission map, and the import modal's types all derive from this list.
 */
export const creatableLookups = [
  "supplierType",
  "customerType",
  "customerStatus"
] as const;
export type CreatableLookup = (typeof creatableLookups)[number];

/**
 * Rich lookups need more than a name (Net days, carrier, ...), so during a CSV
 * import they are created through their existing form modal, pre-filled with
 * the typed value. Each is the table its form writes, whose page gates it.
 */
export type CreatableForm = "paymentTerm" | "shippingMethod";

/**
 * The company's suppliers for the Supplier column, matched by name or Supplier
 * ID.
 */
const supplierFetcher = async (
  client: SupabaseClient<Database>,
  companyId: string
) => {
  // Every page: a company may have more partners than one response holds.
  const { data, error } = await fetchAll<{
    id: string;
    name: string;
    readableId: string | null;
  }>(() =>
    client
      .from("supplier")
      .select("id, name, readableId")
      .eq("companyId", companyId)
      .order("name")
      .order("id")
  );
  if (error || !data) return { data: null, error };
  // Return name and readableId as separate fields. FieldMappings chooses
  // the display label per the showSupplierReadableId company setting and
  // auto-matches on BOTH name and readableId — so a CSV that references
  // suppliers by name still resolves when readable IDs are hidden.
  return {
    data: data.map((s) => ({
      id: s.id,
      name: s.name,
      readableId: s.readableId ?? undefined
    }))
  };
};

/**
 * The customer counterpart of `supplierFetcher`: matched by name or
 * readableId.
 */
const customerFetcher = async (
  client: SupabaseClient<Database>,
  companyId: string
) => {
  // Every page: a company may have more partners than one response holds.
  const { data, error } = await fetchAll<{
    id: string;
    name: string;
    readableId: string | null;
  }>(() =>
    client
      .from("customer")
      .select("id, name, readableId")
      .eq("companyId", companyId)
      .order("name")
      .order("id")
  );
  if (error || !data) return { data: null, error };
  return {
    data: data.map((c) => ({
      id: c.id,
      name: c.name,
      readableId: c.readableId ?? undefined
    }))
  };
};

// Shared supplier-part import fields. Spread into every item-type entry
// (part / material / tool / fixture / consumable) so a single CSV row can
// optionally create a supplierPart link alongside the item itself. All
// optional — rows without a Supplier column import as items only.
const supplierPartImportFields = {
  supplierId: {
    label: "Supplier",
    required: false,
    type: "enum",
    enumData: {
      description:
        "Optional — link this item to a supplier (match by Supplier ID or name)",
      fetcher: supplierFetcher
    }
  },
  supplierPartId: {
    label: "Supplier Part Number",
    required: false,
    type: "string"
  },
  supplierUnitOfMeasureCode: {
    label: "Supplier Unit of Measure",
    required: false,
    type: "enum",
    enumData: {
      description: "How the supplier sells this part (e.g., BOX)",
      fetcher: async (client: SupabaseClient<Database>, companyId: string) => {
        const { data, error } = await client
          .from("unitOfMeasure")
          .select("name, code")
          .eq("companyId", companyId);
        if (error) return { data: null, error };
        return {
          data: data.map((u) => ({ id: u.code, name: u.name }))
        };
      }
    }
  },
  minimumOrderQuantity: {
    label: "Minimum Order Quantity",
    required: false,
    type: "string"
  },
  orderMultiple: {
    label: "Order Multiple",
    required: false,
    type: "string"
  },
  conversionFactor: {
    label: "Conversion Factor",
    required: false,
    type: "string"
  },
  unitPrice: {
    label: "Supplier Unit Price",
    required: false,
    type: "string"
  }
} as const;

// Item-level purchasing fields. Spread into every real item-type entry
// (part / material / tool / fixture / consumable). These write to the
// item's "itemReplenishment" row (auto-created by the create_item_related_records
// trigger) in the server function's post-pass — the same fields the in-app
// "Purchasing" tab edits.
const itemPurchasingImportFields = {
  leadTime: {
    label: "Lead Time (Days)",
    required: false,
    type: "string"
  }
} as const;

// Item-level cost. Spread into every real item-type entry; written to the
// item's "itemCost" row (auto-created by the create_item_related_records
// trigger) in the server function's post-pass.
const itemCostImportFields = {
  unitCost: {
    label: "Unit Cost",
    required: false,
    type: "string"
  }
} as const;

// Method (BOM/BOP) import — one row-type-multiplexed format (ADR-0002). A single
// CSV may carry six row kinds discriminated by `Row Type`; each non-PART row names
// its parent part explicitly, so multi-level BOMs need no positional Level column.
// The combined `partWithMethod` file is the union of every group below (wide,
// mostly-empty rows); the focused BOM / Operations files carry a subset. Field-level
// `required` here is kept loose because a column's necessity depends on the row kind —
// the authoritative per-row validation lives in the import-csv server function (ADR-0001).
const methodRowTypes = ["PART", "BOM", "BOP", "STEP", "TOOL", "PARAM"] as const;

const unitOfMeasureFetcher = async (
  client: SupabaseClient<Database>,
  companyId: string
) => {
  const { data, error } = await client
    .from("unitOfMeasure")
    .select("name, code")
    .eq("companyId", companyId);
  if (error) return { data: null, error };
  return { data: data.map((u) => ({ name: u.name, id: u.code })) };
};

const materialSubstanceFetcher = async (
  client: SupabaseClient<Database>,
  companyId: string
) => {
  return client
    .from("materialSubstance")
    .select("id, name")
    .or(`companyId.eq.${companyId},companyId.is.null`)
    .order("name");
};

const materialFormFetcher = async (
  client: SupabaseClient<Database>,
  companyId: string
) => {
  return client
    .from("materialForm")
    .select("id, name")
    .or(`companyId.eq.${companyId},companyId.is.null`)
    .order("name");
};

const locationFetcher = async (
  client: SupabaseClient<Database>,
  companyId: string
) => {
  return client
    .from("location")
    .select("id, name")
    .eq("companyId", companyId)
    .order("name");
};

const employeeFetcher = async (
  client: SupabaseClient<Database>,
  companyId: string
) => {
  return client
    .from("employees")
    .select("id, name")
    .eq("companyId", companyId)
    .order("name");
};

const dimensionFetcher = async (
  client: SupabaseClient<Database>,
  companyId: string
) => {
  const company = await client
    .from("company")
    .select("companyGroupId")
    .eq("id", companyId)
    .single();
  if (company.error) return { data: null, error: company.error };
  if (!company.data.companyGroupId) return { data: [], error: null };
  return client
    .from("dimension")
    .select("id, name")
    .eq("companyGroupId", company.data.companyGroupId)
    .eq("active", true)
    .order("name");
};

export const journalEntryImportStatuses = ["Draft", "Posted"] as const;

// Without values a dimension slot tags nothing, so the wizard asks for the
// dimension only when its Value column is mapped.
const journalEntryDimensionField = (slot: number) =>
  ({
    label: `Dimension ${slot}`,
    required: false,
    type: "enum",
    enumData: {
      description: `The dimension that Dimension ${slot} Value tags. Leave the column unmapped and choose the dimension as the Default to tag every line`,
      fetcher: dimensionFetcher,
      askWhenMapped: `dimension${slot}Value`
    }
  }) as const;
const journalEntryDimensionValueField = (slot: number) =>
  ({
    label: `Dimension ${slot} Value`,
    required: false,
    type: "string"
  }) as const;

// The item an import attaches data to, by Part Number + Revision: the
// opening-stock imports and the price, planning and customer-part imports.
const existingItemImportFields = {
  readableId: {
    label: "Part Number",
    required: true,
    type: "string"
  },
  revision: {
    label: "Revision",
    required: false,
    type: "string",
    default: "0"
  }
} as const;

// Opening-stock imports (inventoryQuantity / batchQuantity / serialQuantity).
// Additive only: every row posts one Positive Adjmt. for an existing item.
const stockImportPlacementFields = {
  locationId: {
    label: "Location",
    required: true,
    type: "enum",
    enumData: {
      description: "The location the stock is in — match by location name",
      fetcher: locationFetcher
    }
  },
  storageUnitName: {
    label: "Storage Unit",
    required: false,
    type: "string"
  }
} as const;
const stockImportQuantityField = {
  quantity: {
    label: "Quantity",
    required: true,
    type: "number"
  }
} as const;
const stockImportExpirationField = {
  expirationDate: {
    label: "Expiration Date",
    required: false,
    type: "string"
  }
} as const;
const stockImportCommentField = {
  comment: {
    label: "Comment",
    required: false,
    type: "string"
  }
} as const;

// Row-type discriminator + explicit parent key. Spread into every method entry.
const methodParentKeyFields = {
  rowType: {
    label: "Row Type",
    required: false,
    type: "enum",
    enumData: {
      description:
        "Which kind of row this is: PART, BOM, BOP, STEP, TOOL, or PARAM",
      options: methodRowTypes
    }
  },
  parentId: {
    label: "Parent ID",
    required: false,
    type: "string"
  },
  parentRevision: {
    label: "Parent Revision",
    required: false,
    type: "string",
    default: "0"
  },
  makeMethodVersion: {
    label: "Make Method Version",
    required: false,
    type: "string"
  }
} as const;

// Correlation key for an operation, referenced by its STEP/TOOL/PARAM children.
const methodOpNoField = {
  opNo: {
    label: "Op No",
    required: false,
    type: "string"
  }
} as const;

// BOM line. methodType / sourcingType are intentionally absent — they are derived
// from the component item, never read from the import (PRD / commit #903).
const methodBomFields = {
  componentId: {
    label: "Material ID",
    required: false,
    type: "string"
  },
  componentRevision: {
    label: "Material Revision",
    required: false,
    type: "string",
    default: "0"
  },
  quantity: {
    label: "Quantity",
    required: false,
    type: "number"
  },
  unitOfMeasureCode: {
    label: "Unit of Measure",
    required: false,
    type: "enum",
    enumData: {
      description:
        "The unit of measure of the component. Blank takes the component's own unit",
      fetcher: unitOfMeasureFetcher
    }
  },
  kit: {
    label: "Kit",
    required: false,
    type: "boolean"
  }
} as const;

// BOP operation. In-house operations (anything but Outside Processing) require time
// units; Outside Processing operations carry costing and an optional supplier-process
// link — enforced in the server function, which also normalizes the legacy
// Inside/Outside values from older CSV templates.
const methodBopFields = {
  operationType: {
    label: "Operation Type",
    required: false,
    type: "enum",
    enumData: {
      description:
        "The operation's classification: Process and Assembly run in-house; Outside Processing is subcontracted. Blank takes the process's type. Inspection operations need an Inspection Plan, so add them in the app",
      options: operationTypes
    }
  },
  operationOrder: {
    label: "Operation Order",
    required: false,
    type: "enum",
    enumData: {
      description:
        "Whether the operation runs after the previous one or in parallel with it",
      options: ["After Previous", "With Previous"],
      default: "After Previous"
    }
  },
  process: {
    label: "Process",
    required: false,
    type: "string"
  },
  workCenter: {
    label: "Work Center",
    required: false,
    type: "string"
  },
  operationDescription: {
    label: "Operation Description",
    required: false,
    type: "string"
  },
  setupTime: {
    label: "Setup Time",
    required: false,
    type: "number"
  },
  setupUnit: {
    label: "Setup Unit",
    required: false,
    type: "enum",
    enumData: {
      description: "Time unit for setup (required for Inside operations)",
      options: standardFactorType,
      default: "Total Minutes"
    }
  },
  laborTime: {
    label: "Labor Time",
    required: false,
    type: "number"
  },
  laborUnit: {
    label: "Labor Unit",
    required: false,
    type: "enum",
    enumData: {
      description: "Time unit for labor (required for Inside operations)",
      options: standardFactorType,
      default: "Minutes/Piece"
    }
  },
  machineTime: {
    label: "Machine Time",
    required: false,
    type: "number"
  },
  machineUnit: {
    label: "Machine Unit",
    required: false,
    type: "enum",
    enumData: {
      description: "Time unit for machine (required for Inside operations)",
      options: standardFactorType,
      default: "Minutes/Piece"
    }
  },
  operationUnitCost: {
    label: "Unit Cost",
    required: false,
    type: "number"
  },
  operationMinimumCost: {
    label: "Minimum Cost",
    required: false,
    type: "number"
  },
  operationLeadTime: {
    label: "Lead Time",
    required: false,
    type: "number"
  },
  // Outside Processing only: links the supplier's process for the
  // operation's Process, as the operation form's Supplier field does.
  supplier: {
    label: "Operation Supplier",
    required: false,
    type: "string"
  }
} as const;

// Procedure step under an operation. Measurement steps require a unit of measure;
// List steps require pipe-delimited values — enforced in the server function.
const methodStepFields = {
  stepName: {
    label: "Step Name",
    required: false,
    type: "string"
  },
  stepDescription: {
    label: "Step Description",
    required: false,
    type: "string"
  },
  stepType: {
    label: "Step Type",
    required: false,
    type: "enum",
    enumData: {
      description: "The kind of procedure step",
      options: procedureStepType,
      default: "Task"
    }
  },
  stepRequired: {
    label: "Step Required",
    required: false,
    type: "boolean"
  },
  stepUnitOfMeasureCode: {
    label: "Step Unit of Measure",
    required: false,
    type: "enum",
    enumData: {
      description: "Unit of measure for a Measurement step",
      fetcher: unitOfMeasureFetcher
    }
  },
  stepMinValue: {
    label: "Step Min Value",
    required: false,
    type: "number"
  },
  stepMaxValue: {
    label: "Step Max Value",
    required: false,
    type: "number"
  },
  stepListValues: {
    label: "Step List Values",
    required: false,
    type: "string"
  }
} as const;

// Tool required by an operation, referenced by readable id + revision.
const methodToolFields = {
  toolId: {
    label: "Tool ID",
    required: false,
    type: "string"
  },
  toolRevision: {
    label: "Tool Revision",
    required: false,
    type: "string",
    default: "0"
  },
  toolQuantity: {
    label: "Tool Quantity",
    required: false,
    type: "number"
  }
} as const;

// Process parameter (key/value) on an operation.
const methodParamFields = {
  paramKey: {
    label: "Parameter Key",
    required: false,
    type: "string"
  },
  paramValue: {
    label: "Parameter Value",
    required: false,
    type: "string"
  }
} as const;

// Part import fields, hoisted so the combined `partWithMethod` entry can reuse the
// exact same columns the standalone `part` import uses.
const partImportFields = {
  id: {
    label: "Unique ID",
    required: true,
    type: "string"
  },
  readableId: {
    label: "Part Number",
    required: true,
    type: "string"
  },
  revision: {
    label: "Revision",
    required: true,
    type: "string",
    default: "0"
  },
  name: {
    label: "Description",
    required: true,
    type: "string"
  },
  mpn: {
    label: "MPN",
    required: false,
    type: "string"
  },
  active: {
    label: "Active",
    required: false,
    type: "boolean"
  },
  replenishmentSystem: {
    label: "Replenishment System",
    required: false,
    type: "enum",
    enumData: {
      description:
        "Whether demand for a part should be fulfilled by buying or making",
      options: itemReplenishmentSystems,
      default: "Buy and Make"
    }
  },
  defaultMethodType: {
    label: "Default Method",
    required: false,
    type: "enum",
    enumData: {
      description:
        "How a part should be produced when it is required in production",
      options: methodType,
      default: "Pull from Inventory"
    }
  },
  itemTrackingType: {
    label: "Tracking Type",
    required: false,
    type: "enum",
    enumData: {
      description: itemTrackingTypeDescription,
      options: itemTrackingTypes,
      default: "Inventory"
    }
  },
  unitOfMeasureCode: {
    label: "Unit of Measure",
    required: false,
    type: "enum",
    enumData: {
      description: "The unit of measure of the part",
      fetcher: unitOfMeasureFetcher,
      default: "EA"
    }
  },
  ...supplierPartImportFields,
  ...itemPurchasingImportFields
} as const;

// Shared address + payment + incoterm fields. Spread into supplier and
// customer entries — they write to side-tables (supplierLocation/address +
// supplierPayment + supplierShipping; same for customer) in the server
// function's post-pass.
const partnerLocationImportFields = {
  locationName: {
    label: "Location Name",
    required: false,
    type: "string"
  },
  addressLine1: {
    label: "Address Line 1",
    required: false,
    type: "string"
  },
  addressLine2: {
    label: "Address Line 2",
    required: false,
    type: "string"
  },
  city: {
    label: "City",
    required: false,
    type: "string"
  },
  state: {
    label: "State / Region",
    required: false,
    type: "string"
  },
  postalCode: {
    label: "Postal Code",
    required: false,
    type: "string"
  },
  countryCode: {
    label: "Country",
    required: false,
    type: "enum",
    enumData: {
      description: "Country — match by full name (e.g., United States)",
      // `country` is shared reference data that only a signed-in user can
      // read (its RLS policy), so an API key's client reads it as empty.
      reference: true,
      fetcher: async (client: SupabaseClient<Database>, _companyId: string) => {
        const { data, error } = await client
          .from("country")
          .select("alpha2, name");
        if (error) return { data: null, error };
        // address.countryCode is TEXT storing the ISO 3166-1 alpha-2 code
        // (e.g., "US"). The country table's PK is alpha2 since migration
        // 20240928155702_country-codes.sql.
        return {
          data: data.map((c) => ({ id: c.alpha2, name: c.name }))
        };
      }
    }
  }
} as const;

const partnerPaymentImportFields = {
  paymentTermId: {
    label: "Payment Term",
    required: false,
    type: "enum",
    enumData: {
      description: "Payment term (e.g., Net 30)",
      creatableForm: "paymentTerm",
      fetcher: async (client: SupabaseClient<Database>, companyId: string) => {
        return client
          .from("paymentTerm")
          .select("id, name")
          .eq("companyId", companyId)
          .order("name");
      }
    }
  }
} as const;

// Shipping/incoterm fields are supplier-only by design: businesses configure
// these when receiving goods (purchasing/import) but rarely set them on the
// outbound side. customerShipping.incoterm exists in the DB for completeness
// but is set via the in-app form when needed.
const supplierShippingImportFields = {
  shippingMethodId: {
    label: "Shipping Method",
    required: false,
    type: "enum",
    enumData: {
      description: "Carrier / shipping method (e.g., FedEx Ground)",
      creatableForm: "shippingMethod",
      fetcher: async (client: SupabaseClient<Database>, companyId: string) => {
        return client
          .from("shippingMethod")
          .select("id, name")
          .eq("companyId", companyId)
          .order("name");
      }
    }
  },
  incoterm: {
    label: "Incoterm",
    required: false,
    type: "enum",
    enumData: {
      default: "",
      description:
        "International Commercial Term — one of: EXW, FCA, FAS, FOB, CPT, CIP, CFR, CIF, DAP, DPU, DDP",
      options: incoterms
    }
  },
  incotermLocation: {
    label: "Incoterm Location",
    required: false,
    type: "string"
  }
} as const;

// The item planning form's reordering policies, restated here like
// `methodType` above; `imports.models.test.ts` pins them to the items module.
const itemReorderingPolicies = [
  "Manual Reorder",
  "Demand-Based Reorder",
  "Fixed Reorder Quantity",
  "Maximum Quantity"
] as const;

// A customer or supplier location: the location drawer's name and address
// fields. The address columns are the customer and supplier imports' own
// (`partnerLocationImportFields`, so the same CSV headers work), plus the
// phone and fax the drawer also has.
const partnerLocationRecordFields = {
  ...partnerLocationImportFields,
  locationName: {
    label: "Location Name",
    required: true,
    type: "string"
  },
  phone: {
    label: "Phone",
    required: false,
    type: "string"
  },
  fax: {
    label: "Fax",
    required: false,
    type: "string"
  }
} as const;

// Quote import field fragments. Shared across the three quote import modes
// (`quote`, `quoteLine`, `quoteWithLines`). Unlike the master-data imports, the
// quote import executes app-side (`sales.import.server.ts` → insertQuote /
// upsertQuoteLine / upsertQuoteLinePrices) so quote side effects (opportunity,
// payment, shipment, external link) are preserved. Every cell is a plain string
// resolved/validated server-side (customer + part number by readable id/name),
// so the wizard needs no per-value enum-mapping step.
const quoteHeaderImportFields = {
  externalId: { label: "Quote Group", required: false, type: "string" },
  customerId: { label: "Customer", required: false, type: "string" },
  customerReference: {
    label: "Customer Reference",
    required: false,
    type: "string"
  },
  expirationDate: { label: "Expiration Date", required: false, type: "string" },
  dueDate: { label: "Due Date", required: false, type: "string" },
  quoteStatus: { label: "Quote Status", required: false, type: "string" }
} as const;

const quoteLineImportFields = {
  itemReadableId: { label: "Part Number", required: false, type: "string" },
  description: { label: "Description", required: false, type: "string" },
  methodType: { label: "Method Type", required: false, type: "string" },
  unitOfMeasureCode: {
    label: "Unit of Measure",
    required: false,
    type: "string"
  },
  quantity: { label: "Quantity", required: false, type: "string" },
  unitPrice: { label: "Unit Price", required: false, type: "string" },
  discountPercent: {
    label: "Discount Percent",
    required: false,
    type: "string"
  },
  leadTime: { label: "Lead Time", required: false, type: "string" },
  customerPartId: {
    label: "Customer Part Number",
    required: false,
    type: "string"
  },
  lineStatus: { label: "Line Status", required: false, type: "string" }
} as const;

/**
 * The fields each row type of a method file writes, to tell which of a
 * file's defaults a row takes (a PART row takes no operation defaults).
 */
export const methodRowTypeFields: Record<
  (typeof methodRowTypes)[number],
  readonly string[]
> = {
  PART: [
    ...Object.keys(partImportFields),
    ...Object.keys(itemCostImportFields)
  ],
  BOM: Object.keys(methodBomFields),
  BOP: Object.keys(methodBopFields),
  STEP: Object.keys(methodStepFields),
  TOOL: Object.keys(methodToolFields),
  PARAM: Object.keys(methodParamFields)
};

export const fieldMappings = {
  customer: {
    id: {
      label: "Unique ID",
      required: true,
      type: "string"
    },
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    accountManagerId: {
      label: "Account Manager",
      required: false,
      type: "enum",
      enumData: {
        description:
          "The account manager — match by employee email (e.g. jane@company.com)",
        fetcher: async (
          client: SupabaseClient<Database>,
          companyId: string
        ) => {
          return client
            .from("employees")
            .select("id, name, email, avatarUrl")
            .eq("companyId", companyId)
            .order("name");
        }
      }
    },
    customerStatusId: {
      label: "Status",
      required: false,
      type: "enum",
      enumData: {
        description:
          "The status of the customer (from your configured statuses)",
        creatableLookup: "customerStatus",
        fetcher: async (
          client: SupabaseClient<Database>,
          companyId: string
        ) => {
          return client
            .from("customerStatus")
            .select("id, name")
            .eq("companyId", companyId)
            .order("name");
        }
      }
    },
    customerTypeId: {
      label: "Type",
      required: false,
      type: "enum",
      enumData: {
        description:
          "The category/type of the customer (from your configured types)",
        creatableLookup: "customerType",
        fetcher: async (
          client: SupabaseClient<Database>,
          companyId: string
        ) => {
          return client
            .from("customerType")
            .select("id, name")
            .eq("companyId", companyId)
            .order("name");
        }
      }
    },
    taxCodeId: {
      label: "Tax Code",
      required: false,
      type: "enum",
      enumData: {
        description: "The customer's tax code (from your active tax codes)",
        fetcher: async (
          client: SupabaseClient<Database>,
          companyId: string
        ) => {
          return client
            .from("taxCode")
            .select("id, name")
            .eq("companyId", companyId)
            .eq("active", true)
            .order("name");
        }
      }
    },
    fax: {
      label: "Fax",
      required: false,
      type: "string"
    },
    taxId: {
      label: "Tax ID",
      required: false,
      type: "string"
    },
    currencyCode: {
      label: "Currency Code",
      required: false,
      type: "string"
    },
    website: {
      label: "Website",
      required: false,
      type: "string"
    },
    ...partnerLocationImportFields,
    ...partnerPaymentImportFields
  },
  customerContact: {
    id: {
      label: "Unique ID",
      required: true,
      type: "string"
    },
    companyId: {
      label: "External Company ID",
      required: true,
      type: "string"
    },
    firstName: {
      label: "First Name",
      required: false,
      type: "string"
    },
    lastName: {
      label: "Last Name",
      required: false,
      type: "string"
    },
    email: {
      label: "Email",
      type: "string",
      required: false
    },
    title: {
      label: "Title",
      type: "string",
      required: false
    },
    mobilePhone: {
      label: "Mobile Phone",
      type: "string",
      required: false
    },
    workPhone: {
      label: "Work Phone",
      type: "string",
      required: false
    },
    homePhone: {
      label: "Home Phone",
      type: "string",
      required: false
    },
    fax: {
      label: "Fax",
      type: "string",
      required: false
    },
    notes: {
      label: "Notes",
      type: "string",
      required: false
    }
  },
  supplier: {
    id: {
      label: "Unique ID",
      required: true,
      type: "string"
    },
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    accountManagerId: {
      label: "Account Manager",
      required: false,
      type: "enum",
      enumData: {
        description:
          "The account manager — match by employee email (e.g. jane@company.com)",
        fetcher: async (
          client: SupabaseClient<Database>,
          companyId: string
        ) => {
          return client
            .from("employees")
            .select("id, name, email, avatarUrl")
            .eq("companyId", companyId)
            .order("name");
        }
      }
    },
    supplierStatus: {
      label: "Status",
      required: false,
      type: "enum",
      enumData: {
        default: "",
        description:
          "The status of the supplier — one of: Active, Inactive, Pending, Rejected",
        options: supplierStatusTypes
      }
    },
    supplierTypeId: {
      label: "Type",
      required: false,
      type: "enum",
      enumData: {
        description:
          "The category/type of the supplier (from your configured types)",
        creatableLookup: "supplierType",
        fetcher: async (
          client: SupabaseClient<Database>,
          companyId: string
        ) => {
          return client
            .from("supplierType")
            .select("id, name")
            .eq("companyId", companyId)
            .order("name");
        }
      }
    },
    taxCodeId: {
      label: "Tax Code",
      required: false,
      type: "enum",
      enumData: {
        description: "The supplier's tax code (from your active tax codes)",
        fetcher: async (
          client: SupabaseClient<Database>,
          companyId: string
        ) => {
          return client
            .from("taxCode")
            .select("id, name")
            .eq("companyId", companyId)
            .eq("active", true)
            .order("name");
        }
      }
    },
    phone: {
      label: "Phone",
      required: false,
      type: "string"
    },
    fax: {
      label: "Fax",
      required: false,
      type: "string"
    },
    taxId: {
      label: "Tax ID",
      required: false,
      type: "string"
    },
    currencyCode: {
      label: "Currency Code",
      required: false,
      type: "string"
    },
    website: {
      label: "Website",
      required: false,
      type: "string"
    },
    ...partnerLocationImportFields,
    ...partnerPaymentImportFields,
    ...supplierShippingImportFields
  },
  supplierContact: {
    id: {
      label: "Unique ID",
      required: true,
      type: "string"
    },
    companyId: {
      label: "External Company ID",
      required: true,
      type: "string"
    },
    firstName: {
      label: "First Name",
      required: false,
      type: "string"
    },
    lastName: {
      label: "Last Name",
      required: false,
      type: "string"
    },
    email: {
      label: "Email",
      type: "string",
      required: false
    },
    title: {
      label: "Title",
      type: "string",
      required: false
    },
    mobilePhone: {
      label: "Mobile Phone",
      type: "string",
      required: false
    },
    workPhone: {
      label: "Work Phone",
      type: "string",
      required: false
    },
    homePhone: {
      label: "Home Phone",
      type: "string",
      required: false
    },
    fax: {
      label: "Fax",
      type: "string",
      required: false
    },
    notes: {
      label: "Notes",
      type: "string",
      required: false
    }
  },
  part: {
    ...partImportFields,
    ...itemCostImportFields
  },
  tool: {
    id: {
      label: "Unique ID",
      required: true,
      type: "string"
    },
    readableId: {
      label: "Part Number",
      required: true,
      type: "string"
    },
    revision: {
      label: "Revision",
      required: true,
      type: "string",
      default: "0"
    },
    name: {
      label: "Description",
      required: true,
      type: "string"
    },
    mpn: {
      label: "MPN",
      required: false,
      type: "string"
    },
    active: {
      label: "Active",
      required: false,
      type: "boolean"
    },
    replenishmentSystem: {
      label: "Replenishment System",
      required: false,
      type: "enum",
      enumData: {
        description:
          "Whether demand for a part should be fulfilled by buying or making",
        options: itemReplenishmentSystems,
        default: "Buy and Make"
      }
    },
    defaultMethodType: {
      label: "Default Method",
      required: false,
      type: "enum",
      enumData: {
        description:
          "How a part should be produced when it is required in production",
        options: methodType,
        default: "Purchase to Order"
      }
    },
    itemTrackingType: {
      label: "Tracking Type",
      required: false,
      type: "enum",
      enumData: {
        description: itemTrackingTypeDescription,
        options: itemTrackingTypes,
        default: "Inventory"
      }
    },
    unitOfMeasureCode: {
      label: "Unit of Measure",
      required: false,
      type: "enum",
      enumData: {
        description: "The unit of measure of the part",
        fetcher: async (
          client: SupabaseClient<Database>,
          companyId: string
        ) => {
          const { data, error } = await client
            .from("unitOfMeasure")
            .select("name, code")
            .eq("companyId", companyId);

          if (error) {
            return { data: null, error };
          }

          return {
            data: data.map((item) => ({
              name: item.name,
              id: item.code
            }))
          };
        },
        default: "EA"
      }
    },
    ...supplierPartImportFields,
    ...itemPurchasingImportFields,
    ...itemCostImportFields
  },
  fixture: {
    id: {
      label: "Unique ID",
      required: true,
      type: "string"
    },
    readableId: {
      label: "Part Number",
      required: true,
      type: "string"
    },
    revision: {
      label: "Revision",
      required: true,
      type: "string",
      default: "0"
    },
    name: {
      label: "Description",
      required: true,
      type: "string"
    },
    mpn: {
      label: "MPN",
      required: false,
      type: "string"
    },
    active: {
      label: "Active",
      required: false,
      type: "boolean"
    },
    replenishmentSystem: {
      label: "Replenishment System",
      required: false,
      type: "enum",
      enumData: {
        description:
          "Whether demand for a part should be fulfilled by buying or making",
        options: itemReplenishmentSystems,
        default: "Buy and Make"
      }
    },
    defaultMethodType: {
      label: "Default Method",
      required: false,
      type: "enum",
      enumData: {
        description:
          "How a part should be produced when it is required in production",
        options: methodType,
        default: "Purchase to Order"
      }
    },
    itemTrackingType: {
      label: "Tracking Type",
      required: false,
      type: "enum",
      enumData: {
        description: itemTrackingTypeDescription,
        options: itemTrackingTypes,
        default: "Inventory"
      }
    },
    unitOfMeasureCode: {
      label: "Unit of Measure",
      required: false,
      type: "enum",
      enumData: {
        description: "The unit of measure of the part",
        fetcher: async (
          client: SupabaseClient<Database>,
          companyId: string
        ) => {
          const { data, error } = await client
            .from("unitOfMeasure")
            .select("name, code")
            .eq("companyId", companyId);

          if (error) {
            return { data: null, error };
          }

          return {
            data: data.map((item) => ({
              name: item.name,
              id: item.code
            }))
          };
        },
        default: "EA"
      }
    },
    ...supplierPartImportFields,
    ...itemPurchasingImportFields,
    ...itemCostImportFields
  },
  consumable: {
    id: {
      label: "Unique ID",
      required: true,
      type: "string"
    },
    readableId: {
      label: "Part Number",
      required: true,
      type: "string"
    },
    revision: {
      label: "Revision",
      required: true,
      type: "string",
      default: "0"
    },
    name: {
      label: "Description",
      required: true,
      type: "string"
    },
    mpn: {
      label: "MPN",
      required: false,
      type: "string"
    },
    active: {
      label: "Active",
      required: false,
      type: "boolean"
    },
    replenishmentSystem: {
      label: "Replenishment System",
      required: false,
      type: "enum",
      enumData: {
        description:
          "Whether demand for a part should be fulfilled by buying or making",
        options: itemReplenishmentSystems,
        default: "Buy and Make"
      }
    },
    defaultMethodType: {
      label: "Default Method",
      required: false,
      type: "enum",
      enumData: {
        description:
          "How a part should be produced when it is required in production",
        options: methodType,
        default: "Purchase to Order"
      }
    },
    itemTrackingType: {
      label: "Tracking Type",
      required: false,
      type: "enum",
      enumData: {
        description: itemTrackingTypeDescription,
        options: itemTrackingTypes,
        default: "Inventory"
      }
    },
    unitOfMeasureCode: {
      label: "Unit of Measure",
      required: false,
      type: "enum",
      enumData: {
        description: "The unit of measure of the part",
        fetcher: async (
          client: SupabaseClient<Database>,
          companyId: string
        ) => {
          const { data, error } = await client
            .from("unitOfMeasure")
            .select("name, code")
            .eq("companyId", companyId);

          if (error) {
            return { data: null, error };
          }

          return {
            data: data.map((item) => ({
              name: item.name,
              id: item.code
            }))
          };
        },
        default: "EA"
      }
    },
    ...supplierPartImportFields,
    ...itemPurchasingImportFields,
    ...itemCostImportFields
  },
  service: {
    id: {
      label: "Unique ID",
      required: true,
      type: "string"
    },
    // No Service ID or Revision column: a service is identified by its name,
    // which the edge function uses as its readable id (as `upsertService` does).
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    active: {
      label: "Active",
      required: false,
      type: "boolean"
    },
    replenishmentSystem: {
      label: "Replenishment System",
      required: false,
      type: "enum",
      enumData: {
        description:
          "Whether the service is bought from a supplier (outside processing) or performed in-house",
        options: serviceReplenishmentSystems,
        default: "Buy"
      }
    },
    // No Default Method column: a service is Non-Inventory, so its method is
    // fully determined by the replenishment system and "Pull from Inventory" is
    // not a valid value for it. `ServiceForm` derives it and renders it hidden
    // for the same reason; the server function derives it identically. Offering
    // the column would admit both an invalid method and one that contradicts
    // the replenishment system on the same row.
    // No Unit of Measure column: a service is always counted in Each (EA).
    ...supplierPartImportFields,
    ...itemPurchasingImportFields,
    ...itemCostImportFields
  },
  material: {
    id: {
      label: "Unique ID",
      required: true,
      type: "string"
    },
    readableId: {
      label: "Part Number",
      required: true,
      type: "string"
    },
    revision: {
      label: "Revision",
      required: true,
      type: "string",
      default: "0"
    },
    name: {
      label: "Description",
      required: true,
      type: "string"
    },
    mpn: {
      label: "MPN",
      required: false,
      type: "string"
    },
    active: {
      label: "Active",
      required: false,
      type: "boolean"
    },
    materialSubstanceId: {
      label: "Substance",
      required: true,
      type: "enum",
      enumData: {
        description: "The substance of the material",
        fetcher: async (
          client: SupabaseClient<Database>,
          companyId: string
        ) => {
          return client
            .from("materialSubstance")
            .select("id, name")
            .or(`companyId.eq.${companyId},companyId.is.null`)
            .order("name");
        },
        default: ""
      }
    },
    materialFormId: {
      label: "Form",
      required: false,
      type: "enum",
      enumData: {
        description: "The form of the material",
        fetcher: async (
          client: SupabaseClient<Database>,
          companyId: string
        ) => {
          return client
            .from("materialForm")
            .select("id, name")
            .or(`companyId.eq.${companyId},companyId.is.null`)
            .order("name");
        },
        default: ""
      }
    },
    defaultMethodType: {
      label: "Default Method",
      required: false,
      type: "enum",
      enumData: {
        description:
          "How a part should be produced when it is required in production",
        options: ["Purchase to Order", "Pull from Inventory", "Make to Order"],
        default: "Purchase to Order"
      }
    },
    itemTrackingType: {
      label: "Tracking Type",
      required: false,
      type: "enum",
      enumData: {
        description: itemTrackingTypeDescription,
        options: itemTrackingTypes,
        default: "Inventory"
      }
    },
    finish: {
      label: "Finish",
      type: "string",
      required: false
    },
    grade: {
      label: "Grade",
      type: "string",
      required: false
    },
    dimensions: {
      label: "Dimensions",
      type: "string",
      required: false
    },
    unitOfMeasureCode: {
      label: "Unit of Measure",
      required: false,
      type: "enum",
      enumData: {
        description: "The unit of measure of the part",
        fetcher: async (
          client: SupabaseClient<Database>,
          companyId: string
        ) => {
          const { data, error } = await client
            .from("unitOfMeasure")
            .select("name, code")
            .eq("companyId", companyId);

          if (error) {
            return { data: null, error };
          }

          return {
            data: data.map((item) => ({
              name: item.name,
              id: item.code
            }))
          };
        },
        default: "EA"
      }
    },
    ...supplierPartImportFields,
    ...itemPurchasingImportFields,
    ...itemCostImportFields
  },
  // Focused BOM file — BOM lines against parts that already exist. Every row is a
  // BOM line (rowType defaults to BOM), keyed to its parent part.
  bom: {
    ...methodParentKeyFields,
    parentId: { ...methodParentKeyFields.parentId, required: true },
    ...methodBomFields,
    componentId: { ...methodBomFields.componentId, required: true },
    quantity: { ...methodBomFields.quantity, required: true }
  },
  // Focused Operations file — operations plus their steps/tools/parameters against
  // parts that already exist. Carries every method row type except BOM and PART,
  // so Row Type is required to discriminate BOP / STEP / TOOL / PARAM rows.
  operations: {
    ...methodParentKeyFields,
    rowType: { ...methodParentKeyFields.rowType, required: true },
    parentId: { ...methodParentKeyFields.parentId, required: true },
    ...methodOpNoField,
    ...methodBopFields,
    ...methodStepFields,
    ...methodToolFields,
    ...methodParamFields
  },
  // Combined file — creates parts and their full BOM + BOP together. The union of
  // every row type's columns, so most cells are blank on any given row.
  partWithMethod: {
    ...partImportFields,
    ...itemCostImportFields,
    ...methodParentKeyFields,
    rowType: { ...methodParentKeyFields.rowType, required: true },
    ...methodOpNoField,
    ...methodBomFields,
    ...methodBopFields,
    ...methodStepFields,
    ...methodToolFields,
    ...methodParamFields
  },
  workCenter: {
    id: {
      label: "Unique ID",
      required: true,
      type: "string"
    },
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    description: {
      label: "Description",
      required: true,
      type: "string"
    },
    defaultStandardFactor: {
      label: "Standard Factor",
      required: false,
      type: "enum",
      enumData: {
        description: "The standard factor unit for time tracking",
        options: [
          "Hours/Piece",
          "Hours/100 Pieces",
          "Hours/1000 Pieces",
          "Minutes/Piece",
          "Minutes/100 Pieces",
          "Minutes/1000 Pieces",
          "Pieces/Hour",
          "Pieces/Minute",
          "Seconds/Piece",
          "Total Hours",
          "Total Minutes"
        ],
        default: "Hours/Piece"
      }
    },
    laborRate: {
      label: "Labor Rate",
      required: true,
      type: "number"
    },
    machineRate: {
      label: "Machine Rate",
      required: true,
      type: "number"
    },
    overheadRate: {
      label: "Overhead Rate",
      required: true,
      type: "number"
    },
    locationId: {
      label: "Location",
      required: true,
      type: "enum",
      enumData: {
        description: "The location of the work center",
        fetcher: async (
          client: SupabaseClient<Database>,
          companyId: string
        ) => {
          return client
            .from("location")
            .select("id, name")
            .eq("companyId", companyId)
            .order("name");
        }
      }
    },
    processes: {
      label: "Processes",
      required: false,
      type: "string"
    }
  },
  process: {
    id: {
      label: "Unique ID",
      required: true,
      type: "string"
    },
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    processType: {
      label: "Process Type",
      required: false,
      type: "enum",
      enumData: {
        description:
          "The default operation type for operations using this process: Process, Assembly, and Inspection run in-house; Outside Processing is subcontracted. Legacy Inside/Outside values are normalized on import",
        options: operationTypes,
        default: "Process"
      }
    },
    defaultStandardFactor: {
      label: "Standard Factor",
      required: false,
      type: "enum",
      enumData: {
        description:
          "The standard factor unit for time tracking (required for Inside processes)",
        options: [
          "Hours/Piece",
          "Hours/100 Pieces",
          "Hours/1000 Pieces",
          "Minutes/Piece",
          "Minutes/100 Pieces",
          "Minutes/1000 Pieces",
          "Pieces/Hour",
          "Pieces/Minute",
          "Seconds/Piece",
          "Total Hours",
          "Total Minutes"
        ],
        default: "Hours/Piece"
      }
    },
    completeAllOnScan: {
      label: "Complete All On Scan",
      required: false,
      type: "enum",
      enumData: {
        description:
          "Whether scanning a barcode should complete all operations for this process",
        options: ["true", "false"],
        default: "false"
      }
    }
  },
  storageUnit: {
    id: {
      label: "Unique ID",
      required: true,
      type: "string"
    },
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    locationId: {
      label: "Location",
      required: true,
      type: "enum",
      enumData: {
        description:
          "The location this storage unit belongs to — match by location name",
        fetcher: locationFetcher
      }
    },
    parentName: {
      label: "Parent Storage Unit",
      required: false,
      type: "string"
    },
    storageTypeNames: {
      label: "Storage Types",
      required: false,
      type: "string"
    },
    active: {
      label: "Active",
      required: false,
      type: "boolean"
    },
    nonNettable: {
      label: "Non-nettable",
      required: false,
      type: "boolean"
    }
  },
  unitOfMeasure: {
    code: {
      label: "Code",
      required: true,
      type: "string"
    },
    name: {
      label: "Name",
      required: true,
      type: "string"
    }
  },
  itemPostingGroup: {
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    description: {
      label: "Description",
      required: false,
      type: "string"
    }
  },
  storageType: {
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    nonNettable: {
      label: "Non-nettable",
      required: false,
      type: "boolean"
    }
  },
  scrapReason: {
    name: {
      label: "Name",
      required: true,
      type: "string"
    }
  },
  department: {
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    parentName: {
      label: "Parent Department",
      required: false,
      type: "string"
    }
  },
  payrollPeriodTotal: {
    employeeId: {
      label: "Employee",
      required: true,
      type: "enum",
      enumData: {
        description: "The employee the pay belongs to — match by name",
        fetcher: employeeFetcher
      }
    },
    periodStart: {
      label: "Period Start",
      required: true,
      type: "string"
    },
    periodEnd: {
      label: "Period End",
      required: true,
      type: "string"
    },
    grossWages: {
      label: "Gross Wages",
      required: true,
      type: "number"
    },
    hoursPaid: {
      label: "Hours Paid",
      required: true,
      type: "number"
    }
  },
  journalEntry: {
    journalReference: {
      label: "Journal Reference",
      required: true,
      type: "string"
    },
    postingDate: {
      label: "Posting Date",
      required: true,
      type: "string"
    },
    accountNumber: {
      label: "Account Number",
      required: true,
      type: "string"
    },
    debit: {
      label: "Debit",
      required: false,
      type: "number"
    },
    credit: {
      label: "Credit",
      required: false,
      type: "number"
    },
    description: {
      label: "Line Description",
      required: false,
      type: "string"
    },
    journalDescription: {
      label: "Journal Description",
      required: false,
      type: "string"
    },
    status: {
      label: "Status",
      required: false,
      type: "enum",
      enumData: {
        description:
          "Draft keeps each journal for review, as a new manual journal entry starts; Posted posts it",
        options: journalEntryImportStatuses,
        default: "Draft"
      }
    },
    dimension1: journalEntryDimensionField(1),
    dimension1Value: journalEntryDimensionValueField(1),
    dimension2: journalEntryDimensionField(2),
    dimension2Value: journalEntryDimensionValueField(2),
    dimension3: journalEntryDimensionField(3),
    dimension3Value: journalEntryDimensionValueField(3)
  },
  fixedAsset: {
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    fixedAssetClassId: {
      label: "Asset Class ID",
      required: true,
      type: "string"
    },
    serialNumber: {
      label: "Serial Number",
      required: false,
      type: "string"
    },
    acquisitionCost: {
      label: "Acquisition Cost",
      required: true,
      type: "string"
    },
    acquisitionDate: {
      label: "Acquisition Date",
      required: true,
      type: "string"
    },
    accumulatedDepreciation: {
      label: "Accumulated Depreciation",
      required: false,
      type: "string"
    },
    depreciationMethod: {
      label: "Depreciation Method",
      required: false,
      type: "enum",
      enumData: {
        description: "The depreciation method for this asset",
        options: ["Straight Line", "Declining Balance", "Units of Production"],
        default: "Straight Line"
      }
    },
    usefulLifeMonths: {
      label: "Useful Life (Months)",
      required: false,
      type: "string"
    },
    residualValuePercent: {
      label: "Residual Value %",
      required: false,
      type: "string"
    },
    locationId: {
      label: "Location ID",
      required: false,
      type: "string"
    }
  },
  // Quote header only — creates empty quotes.
  quote: {
    ...quoteHeaderImportFields,
    externalId: { ...quoteHeaderImportFields.externalId, required: true },
    customerId: { ...quoteHeaderImportFields.customerId, required: true }
  },
  // Quote lines (+ pricing) appended to an existing quote, keyed by Quote Number.
  quoteLine: {
    quoteId: { label: "Quote Number", required: true, type: "string" },
    rowType: { label: "Row Type", required: false, type: "string" },
    ...quoteLineImportFields,
    itemReadableId: {
      ...quoteLineImportFields.itemReadableId,
      required: true
    }
  },
  // Combined file — creates quotes with their lines + pricing. Row Type
  // (QUOTE / LINE) discriminates header rows from line rows; blank is inferred
  // from the presence of a Part Number. Rows are grouped by Quote Group.
  quoteWithLines: {
    rowType: { label: "Row Type", required: false, type: "string" },
    ...quoteHeaderImportFields,
    externalId: { ...quoteHeaderImportFields.externalId, required: true },
    ...quoteLineImportFields
  },
  materialSubstance: {
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    code: {
      label: "Code",
      required: true,
      type: "string"
    }
  },
  materialForm: {
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    code: {
      label: "Code",
      required: true,
      type: "string"
    }
  },
  materialFinish: {
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    materialSubstanceId: {
      label: "Substance",
      required: true,
      type: "enum",
      enumData: {
        description:
          "The substance this finish belongs to — match by substance name",
        fetcher: materialSubstanceFetcher,
        default: ""
      }
    }
  },
  materialGrade: {
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    materialSubstanceId: {
      label: "Substance",
      required: true,
      type: "enum",
      enumData: {
        description:
          "The substance this grade belongs to — match by substance name",
        fetcher: materialSubstanceFetcher,
        default: ""
      }
    }
  },
  materialType: {
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    code: {
      label: "Code",
      required: true,
      type: "string"
    },
    materialSubstanceId: {
      label: "Substance",
      required: true,
      type: "enum",
      enumData: {
        description:
          "The substance this type belongs to — match by substance name",
        fetcher: materialSubstanceFetcher,
        default: ""
      }
    },
    materialFormId: {
      label: "Shape",
      required: true,
      type: "enum",
      enumData: {
        description: "The shape this type belongs to — match by shape name",
        fetcher: materialFormFetcher,
        default: ""
      }
    }
  },
  materialDimension: {
    name: {
      label: "Name",
      required: true,
      type: "string"
    },
    materialFormId: {
      label: "Shape",
      required: true,
      type: "enum",
      enumData: {
        description:
          "The shape this dimension belongs to — match by shape name",
        fetcher: materialFormFetcher,
        default: ""
      }
    },
    isMetric: {
      label: "Metric",
      required: false,
      type: "boolean"
    }
  },
  inventoryQuantity: {
    ...existingItemImportFields,
    ...stockImportPlacementFields,
    ...stockImportQuantityField,
    ...stockImportCommentField
  },
  batchQuantity: {
    ...existingItemImportFields,
    ...stockImportPlacementFields,
    batchNumber: {
      label: "Batch Number",
      required: true,
      type: "string"
    },
    ...stockImportQuantityField,
    ...stockImportExpirationField,
    ...stockImportCommentField
  },
  serialQuantity: {
    ...existingItemImportFields,
    ...stockImportPlacementFields,
    serialNumber: {
      label: "Serial Number",
      required: true,
      type: "string"
    },
    ...stockImportExpirationField,
    ...stockImportCommentField
  },
  supplierPartPrice: {
    ...existingItemImportFields,
    supplierId: {
      label: "Supplier",
      required: true,
      type: "enum",
      enumData: {
        description:
          "The supplier the price breaks are from — match by Supplier ID or name",
        fetcher: supplierFetcher
      }
    },
    quantity: {
      label: "Quantity",
      required: true,
      type: "number"
    },
    unitPrice: {
      label: "Unit Price",
      required: true,
      type: "number"
    },
    leadTime: {
      label: "Lead Time (Days)",
      required: false,
      type: "number",
      default: "0"
    }
  },
  itemUnitSalePrice: {
    ...existingItemImportFields,
    unitSalePrice: {
      label: "Unit Sale Price",
      required: true,
      type: "number"
    }
  },
  itemPlanning: {
    ...existingItemImportFields,
    locationId: {
      label: "Location",
      required: true,
      type: "enum",
      enumData: {
        description:
          "The location the planning settings apply to — match by location name",
        fetcher: locationFetcher
      }
    },
    reorderingPolicy: {
      label: "Reordering Policy",
      required: false,
      type: "enum",
      enumData: {
        default: "",
        description:
          "How the item is replenished — one of: Manual Reorder, Demand-Based Reorder, Fixed Reorder Quantity, Maximum Quantity. Blank keeps the current policy",
        options: itemReorderingPolicies
      }
    },
    reorderPoint: {
      label: "Reorder Point",
      required: false,
      type: "number"
    },
    reorderQuantity: {
      label: "Reorder Quantity",
      required: false,
      type: "number"
    },
    demandAccumulationPeriod: {
      label: "Accumulation Period (Weeks)",
      required: false,
      type: "number"
    },
    demandAccumulationSafetyStock: {
      label: "Safety Stock",
      required: false,
      type: "number"
    },
    minimumOrderQuantity: {
      label: "Minimum Order Quantity",
      required: false,
      type: "number"
    },
    maximumOrderQuantity: {
      label: "Maximum Order Quantity",
      required: false,
      type: "number"
    },
    orderMultiple: {
      label: "Order Multiple",
      required: false,
      type: "number"
    },
    maximumInventoryQuantity: {
      label: "Maximum Inventory Quantity",
      required: false,
      type: "number"
    },
    planningHorizonDays: {
      label: "Planning Horizon (Days)",
      required: false,
      type: "number"
    }
  },
  customerPartToItem: {
    ...existingItemImportFields,
    customerId: {
      label: "Customer",
      required: true,
      type: "enum",
      enumData: {
        description: "The customer — match by Customer ID or name",
        fetcher: customerFetcher
      }
    },
    customerPartId: {
      label: "Customer Part Number",
      required: true,
      type: "string"
    },
    customerPartRevision: {
      label: "Customer Part Revision",
      required: false,
      type: "string"
    }
  },
  customerLocation: {
    customerId: {
      label: "Customer",
      required: true,
      type: "enum",
      enumData: {
        description: "The customer — match by Customer ID or name",
        fetcher: customerFetcher
      }
    },
    ...partnerLocationRecordFields
  },
  supplierLocation: {
    supplierId: {
      label: "Supplier",
      required: true,
      type: "enum",
      enumData: {
        description: "The supplier — match by Supplier ID or name",
        fetcher: supplierFetcher
      }
    },
    ...partnerLocationRecordFields
  }
} as const;

type ImportTarget = readonly [table: string, row?: Record<string, string>];

const item = (type: string): ImportTarget => ["item", { type }];

// The table (and for a shared table, the row) each import writes.
const importTargets: Record<keyof typeof fieldMappings, ImportTarget> = {
  customer: ["customer"],
  customerContact: ["customerContact"],
  supplier: ["supplier"],
  supplierContact: ["supplierContact"],
  part: item("Part"),
  material: item("Material"),
  bom: item("Part"),
  operations: item("Part"),
  partWithMethod: item("Part"),
  tool: item("Tool"),
  // Fixtures sit on the Tools page.
  fixture: item("Tool"),
  consumable: item("Consumable"),
  workCenter: ["workCenter"],
  process: ["process"],
  storageUnit: ["storageUnit"],
  service: item("Service"),
  unitOfMeasure: ["unitOfMeasure"],
  itemPostingGroup: ["itemPostingGroup"],
  storageType: ["storageType"],
  scrapReason: ["scrapReason"],
  department: ["department"],
  payrollPeriodTotal: ["payrollPeriodTotal"],
  journalEntry: ["journal"],
  fixedAsset: ["fixedAsset"],
  materialSubstance: ["materialSubstance"],
  materialForm: ["materialForm"],
  materialFinish: ["materialFinish"],
  materialGrade: ["materialGrade"],
  materialType: ["materialType"],
  materialDimension: ["materialDimension"],
  quote: ["quote"],
  quoteLine: ["quoteLine"],
  quoteWithLines: ["quote"],
  inventoryQuantity: ["itemLedger"],
  batchQuantity: ["itemLedger"],
  serialQuantity: ["itemLedger"],
  // Prices, planning and customer part numbers hang off an item: the import
  // gate and each row's item page decide them (`importAnyOf`, shared.server.ts).
  supplierPartPrice: item("Part"),
  itemUnitSalePrice: item("Part"),
  itemPlanning: item("Part"),
  customerPartToItem: item("Part"),
  customerLocation: ["customerLocation"],
  supplierLocation: ["supplierLocation"]
};

/**
 * The page whose Edit level an import needs: the registry's owner of what it
 * writes (`pageOfTable`). Its RLS insert policy names the same page.
 */
export const importPermissions = Object.fromEntries(
  Object.entries(importTargets).map(([key, [table, row]]) => [
    key,
    pageOfTable(table, row)
  ])
) as Record<keyof typeof fieldMappings, PageId>;

// Quote import validation is intentionally permissive at the mapping layer (every
// cell an optional string); the app-side importer (`sales.import.server.ts`) does
// the authoritative per-row validation (required fields, customer/part resolution,
// duplicate detection), mirroring the method-import philosophy.
const quoteImportSchemaFields = {
  externalId: z.string().optional(),
  quoteId: z.string().optional(),
  rowType: z.string().optional(),
  customerId: z.string().optional(),
  customerReference: z.string().optional(),
  expirationDate: z.string().optional(),
  dueDate: z.string().optional(),
  quoteStatus: z.string().optional(),
  itemReadableId: z.string().optional(),
  description: z.string().optional(),
  methodType: z.string().optional(),
  unitOfMeasureCode: z.string().optional(),
  quantity: z.string().optional(),
  unitPrice: z.string().optional(),
  discountPercent: z.string().optional(),
  leadTime: z.string().optional(),
  customerPartId: z.string().optional(),
  lineStatus: z.string().optional()
};

// Zod fragments for the method imports. Every method cell is an optional string at
// the mapping layer (a column's necessity depends on the row kind); the import-csv
// server function performs the authoritative per-row validation (ADR-0001).
const methodParentKeySchema = {
  rowType: z.string().optional(),
  parentId: z.string().optional(),
  parentRevision: z.string().optional(),
  makeMethodVersion: z.string().optional()
};
const methodBomSchema = {
  componentId: z.string().optional(),
  componentRevision: z.string().optional(),
  quantity: z.string().optional(),
  unitOfMeasureCode: z.string().optional(),
  kit: z.string().optional()
};
const methodOpSchema = {
  opNo: z.string().optional(),
  operationType: z.string().optional(),
  operationOrder: z.string().optional(),
  process: z.string().optional(),
  workCenter: z.string().optional(),
  operationDescription: z.string().optional(),
  setupTime: z.string().optional(),
  setupUnit: z.string().optional(),
  laborTime: z.string().optional(),
  laborUnit: z.string().optional(),
  machineTime: z.string().optional(),
  machineUnit: z.string().optional(),
  operationUnitCost: z.string().optional(),
  operationMinimumCost: z.string().optional(),
  operationLeadTime: z.string().optional(),
  supplier: z.string().optional(),
  stepName: z.string().optional(),
  stepDescription: z.string().optional(),
  stepType: z.string().optional(),
  stepRequired: z.string().optional(),
  stepUnitOfMeasureCode: z.string().optional(),
  stepMinValue: z.string().optional(),
  stepMaxValue: z.string().optional(),
  stepListValues: z.string().optional(),
  toolId: z.string().optional(),
  toolRevision: z.string().optional(),
  toolQuantity: z.string().optional(),
  paramKey: z.string().optional(),
  paramValue: z.string().optional()
};
const methodPartSchema = {
  id: z.string().optional(),
  readableId: z.string().optional(),
  revision: z.string().optional(),
  name: z.string().optional(),
  mpn: z.string().optional(),
  active: z.string().optional(),
  replenishmentSystem: z.string().optional(),
  defaultMethodType: z.string().optional(),
  itemTrackingType: z.string().optional(),
  supplierId: z.string().optional(),
  supplierPartId: z.string().optional(),
  supplierUnitOfMeasureCode: z.string().optional(),
  minimumOrderQuantity: z.string().optional(),
  orderMultiple: z.string().optional(),
  conversionFactor: z.string().optional(),
  unitPrice: z.string().optional(),
  leadTime: z.string().optional(),
  unitCost: z.string().optional()
};

// Zod fragments for the imports onto existing items (opening stock, prices,
// planning, customer parts) and partner locations. The mapping layer only
// checks a column is mapped; the import-csv server function does the per-row
// validation (item resolution, numbers, ISO dates, duplicates).
const existingItemImportSchema = {
  readableId: z
    .string()
    .min(1, { message: "Part Number is required" })
    .describe("The part number of an existing item"),
  revision: z.string().optional().describe("The item revision (defaults to 0)")
};
const partnerLocationRecordSchema = {
  locationName: z
    .string()
    .min(1, { message: "Location Name is required" })
    .describe(
      "The location's name; a location of the same name is updated, ignoring case"
    ),
  addressLine1: z.string().optional().describe("Address line 1"),
  addressLine2: z.string().optional().describe("Address line 2"),
  city: z.string().optional().describe("City"),
  state: z.string().optional().describe("State, province or region"),
  postalCode: z.string().optional().describe("Postal code"),
  countryCode: z
    .string()
    .optional()
    .describe("The country, as its ISO 3166-1 alpha-2 code"),
  phone: z.string().optional().describe("The location's phone number"),
  fax: z.string().optional().describe("The location's fax number")
};
const stockImportPlacementSchema = {
  locationId: z
    .string()
    .min(1, { message: "Location is required" })
    .describe("The location the stock is in"),
  storageUnitName: z
    .string()
    .optional()
    .describe(
      "The name of an existing storage unit in that location (optional)"
    )
};
const stockImportQuantitySchema = {
  quantity: z
    .string()
    .min(1, { message: "Quantity is required" })
    .describe("The quantity to add — a positive number")
};
const stockImportExpirationSchema = {
  expirationDate: z
    .string()
    .optional()
    .describe("The expiration date as YYYY-MM-DD (optional)")
};
const stockImportCommentSchema = {
  comment: z
    .string()
    .optional()
    .describe("A comment stored on the inventory adjustment (optional)")
};

export const importSchemas: Record<
  keyof typeof fieldMappings,
  z.ZodObject<any>
> = {
  customer: z.object({
    id: z
      .string()
      .min(1, { message: "ID is required" })
      .describe(
        "The id of the customer, usually a number or set of alphanumeric characters."
      ),
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe(
        "The name of the customer. Sometimes contains Inc or LLC. Usually a proper noun."
      ),
    accountManagerId: z
      .string()
      .optional()
      .describe("The id of the account manager of the customer"),
    customerStatusId: z
      .string()
      .optional()
      .describe("The id of the customer's status"),
    customerTypeId: z
      .string()
      .optional()
      .describe("The id of the customer's type/category"),
    taxCodeId: z
      .string()
      .optional()
      .describe("The id of the customer's tax code"),
    phone: z.string().optional().describe("The phone number of the customer"),
    fax: z.string().optional().describe("The fax number of the customer"),
    taxId: z
      .string()
      .optional()
      .describe(
        "The tax identification number of the customer. Usually numeric."
      )
      .nullable(),
    currencyCode: z
      .string()
      .optional()
      .describe("The currency code of the customer. Usually a 3-letter code.")
      .nullable(),
    website: z
      .string()
      .optional()
      .describe("The website url. Usually begins with http:// or https://")
      .nullable(),
    locationName: z.string().optional(),
    addressLine1: z.string().optional(),
    addressLine2: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    postalCode: z.string().optional(),
    countryCode: z.string().optional(),
    paymentTermId: z.string().optional()
  }),
  customerContact: z.object({
    id: z
      .string()
      .min(1, { message: "ID is required" })
      .describe(
        "The id of the customer contact, usually a number or set of alphanumeric characters."
      ),
    companyId: z
      .string()
      .min(1, { message: "Company ID is required" })
      .describe("The id of the company the contact belongs to"),
    firstName: z
      .string()
      .describe("The first name of the customer contact")
      .optional(),
    lastName: z
      .string()
      .describe("The last name of the customer contact")
      .optional(),
    email: z.string().optional().describe("The email of the customer contact"),
    title: z.string().optional().describe("The title of the customer contact"),
    mobilePhone: z
      .string()
      .optional()
      .describe("The mobile phone of the customer contact"),
    workPhone: z
      .string()
      .optional()
      .describe("The work phone of the customer contact"),
    homePhone: z
      .string()
      .optional()
      .describe("The home phone of the customer contact"),
    fax: z.string().optional().describe("The fax of the customer contact"),
    notes: z.string().optional().describe("The notes of the customer contact")
  }),
  supplier: z.object({
    id: z
      .string()
      .min(1, { message: "ID is required" })
      .describe(
        "The id of the supplier, usually a number or set of alphanumeric characters."
      ),
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe(
        "The name of the supplier. Sometimes contains Inc or LLC. Usually a proper noun."
      ),
    accountManagerId: z
      .string()
      .optional()
      .describe("The id of the account manager of the supplier"),
    supplierStatus: z
      .string()
      .optional()
      .describe("The status of the supplier"),
    supplierTypeId: z
      .string()
      .optional()
      .describe("The id of the supplier's type/category"),
    taxCodeId: z
      .string()
      .optional()
      .describe("The id of the supplier's tax code"),
    phone: z.string().optional().describe("The phone number of the supplier"),
    fax: z.string().optional().describe("The fax number of the supplier"),
    taxId: z
      .string()
      .optional()
      .describe(
        "The tax identification number of the supplier. Usually numeric."
      )
      .nullable(),
    currencyCode: z
      .string()
      .optional()
      .describe("The currency code of the supplier. Usually a 3-letter code.")
      .nullable(),
    website: z
      .string()
      .optional()
      .describe("The website url. Usually begins with http:// or https://")
      .nullable(),
    locationName: z.string().optional(),
    addressLine1: z.string().optional(),
    addressLine2: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    postalCode: z.string().optional(),
    countryCode: z.string().optional(),
    paymentTermId: z.string().optional(),
    shippingMethodId: z.string().optional(),
    incoterm: z.string().optional(),
    incotermLocation: z.string().optional()
  }),
  supplierContact: z.object({
    id: z
      .string()
      .min(1, { message: "ID is required" })
      .describe(
        "The id of the supplier contact, usually a number or set of alphanumeric characters."
      ),
    companyId: z
      .string()
      .min(1, { message: "Company ID is required" })
      .describe("The id of the company the contact belongs to"),
    firstName: z
      .string()
      .describe("The first name of the supplier contact")
      .optional(),
    lastName: z
      .string()
      .describe("The last name of the supplier contact")
      .optional(),
    email: z.string().optional().describe("The email of the supplier contact"),
    title: z.string().optional().describe("The title of the supplier contact"),
    mobilePhone: z
      .string()
      .optional()
      .describe("The mobile phone of the supplier contact"),
    workPhone: z
      .string()
      .optional()
      .describe("The work phone of the supplier contact"),
    homePhone: z
      .string()
      .optional()
      .describe("The home phone of the supplier contact"),
    fax: z.string().optional().describe("The fax of the supplier contact"),
    notes: z.string().optional().describe("The notes of the supplier contact")
  }),
  part: z.object({
    id: z
      .string()
      .min(1, { message: "ID is required" })
      .describe(
        "The id of the part, usually a number or set of alphanumeric characters."
      ),
    readableId: z
      .string()
      .min(1, { message: "Part Number is required" })
      .describe(
        "The readable id of the part. Usually a number or set of alphanumeric characters."
      ),
    revision: z
      .string()
      .optional()
      .describe(
        'The revision of the part. Defaults to "0" when the column is absent.'
      ),
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The description of the part"),
    mpn: z.string().optional().describe("The manufacturer part number"),
    active: z.string().optional().describe("Whether the part is active"),
    unitOfMeasureCode: z
      .string()
      .optional()
      .describe("The unit of measure of the part"),
    replenishmentSystem: z
      .string()
      .optional()
      .describe("The replenishment system of the part"),
    defaultMethodType: z
      .string()
      .optional()
      .describe("The default method type of the part"),
    itemTrackingType: z
      .string()
      .optional()
      .describe("The item tracking type of the part"),
    supplierId: z.string().optional(),
    supplierPartId: z.string().optional(),
    supplierUnitOfMeasureCode: z.string().optional(),
    minimumOrderQuantity: z.string().optional(),
    orderMultiple: z.string().optional(),
    conversionFactor: z.string().optional(),
    unitPrice: z.string().optional(),
    leadTime: z.string().optional(),
    unitCost: z.string().optional()
  }),
  tool: z.object({
    id: z
      .string()
      .min(1, { message: "ID is required" })
      .describe(
        "The id of the tool, usually a number or set of alphanumeric characters."
      ),
    readableId: z
      .string()
      .min(1, { message: "Part Number is required" })
      .describe(
        "The readable id of the tool. Usually a number or set of alphanumeric characters."
      ),
    revision: z
      .string()
      .optional()
      .describe(
        'The revision of the tool. Defaults to "0" when the column is absent.'
      ),
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The description of the tool"),
    mpn: z
      .string()
      .optional()
      .describe("The manufacturer part number of the tool"),
    active: z.string().optional().describe("Whether the tool is active"),
    unitOfMeasureCode: z
      .string()
      .optional()
      .describe("The unit of measure of the tool"),
    replenishmentSystem: z
      .string()
      .optional()
      .describe("The replenishment system of the tool"),
    defaultMethodType: z
      .string()
      .optional()
      .describe("The default method type of the tool"),
    itemTrackingType: z
      .string()
      .optional()
      .describe("The item tracking type of the tool"),
    supplierId: z.string().optional(),
    supplierPartId: z.string().optional(),
    supplierUnitOfMeasureCode: z.string().optional(),
    minimumOrderQuantity: z.string().optional(),
    orderMultiple: z.string().optional(),
    conversionFactor: z.string().optional(),
    unitPrice: z.string().optional(),
    leadTime: z.string().optional(),
    unitCost: z.string().optional()
  }),
  fixture: z.object({
    id: z
      .string()
      .min(1, { message: "ID is required" })
      .describe(
        "The id of the fixture, usually a number or set of alphanumeric characters."
      ),
    readableId: z
      .string()
      .min(1, { message: "Part Number is required" })
      .describe(
        "The readable id of the fixture. Usually a number or set of alphanumeric characters."
      ),
    revision: z
      .string()
      .optional()
      .describe(
        'The revision of the fixture. Defaults to "0" when the column is absent.'
      ),
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The description of the fixture"),
    mpn: z
      .string()
      .optional()
      .describe("The manufacturer part number of the fixture"),
    active: z.string().optional().describe("Whether the fixture is active"),
    unitOfMeasureCode: z
      .string()
      .optional()
      .describe("The unit of measure of the fixture"),
    replenishmentSystem: z
      .string()
      .optional()
      .describe("The replenishment system of the fixture"),
    defaultMethodType: z
      .string()
      .optional()
      .describe("The default method type of the fixture"),
    itemTrackingType: z
      .string()
      .optional()
      .describe("The item tracking type of the fixture"),
    supplierId: z.string().optional(),
    supplierPartId: z.string().optional(),
    supplierUnitOfMeasureCode: z.string().optional(),
    minimumOrderQuantity: z.string().optional(),
    orderMultiple: z.string().optional(),
    conversionFactor: z.string().optional(),
    unitPrice: z.string().optional(),
    leadTime: z.string().optional(),
    unitCost: z.string().optional()
  }),
  consumable: z.object({
    id: z
      .string()
      .min(1, { message: "ID is required" })
      .describe(
        "The id of the part, usually a number or set of alphanumeric characters."
      ),
    readableId: z
      .string()
      .min(1, { message: "Part Number is required" })
      .describe(
        "The readable id of the part. Usually a number or set of alphanumeric characters."
      ),
    revision: z
      .string()
      .optional()
      .describe(
        'The revision of the consumable. Defaults to "0" when the column is absent.'
      ),
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The description of the part"),
    mpn: z.string().optional().describe("The manufacturer part number"),
    active: z.string().optional().describe("Whether the part is active"),
    unitOfMeasureCode: z
      .string()
      .optional()
      .describe("The unit of measure of the part"),
    replenishmentSystem: z
      .string()
      .optional()
      .describe("The replenishment system of the part"),
    defaultMethodType: z
      .string()
      .optional()
      .describe("The default method type of the part"),
    itemTrackingType: z
      .string()
      .optional()
      .describe("The item tracking type of the part"),
    supplierId: z.string().optional(),
    supplierPartId: z.string().optional(),
    supplierUnitOfMeasureCode: z.string().optional(),
    minimumOrderQuantity: z.string().optional(),
    orderMultiple: z.string().optional(),
    conversionFactor: z.string().optional(),
    unitPrice: z.string().optional(),
    leadTime: z.string().optional(),
    unitCost: z.string().optional()
  }),
  material: z.object({
    id: z
      .string()
      .min(1, { message: "ID is required" })
      .describe(
        "The id of the material, usually a number or set of alphanumeric characters."
      ),
    readableId: z
      .string()
      .min(1, { message: "Part Number is required" })
      .describe(
        "The readable id of the material. Usually a number or set of alphanumeric characters."
      ),
    revision: z
      .string()
      .optional()
      .describe(
        'The revision of the material. Defaults to "0" when the column is absent.'
      ),
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The description of the material"),
    mpn: z
      .string()
      .optional()
      .describe("The manufacturer part number of the material"),
    active: z.string().optional().describe("Whether the material is active"),
    materialSubstanceId: z
      .string()
      .optional()
      .describe("The substance of the material"),
    materialFormId: z.string().optional().describe("The form of the material"),
    defaultMethodType: z
      .string()
      .optional()
      .describe("The default method type of the material"),
    itemTrackingType: z
      .string()
      .optional()
      .describe("The item tracking type of the material"),
    finish: z.string().optional().describe("The finish of the material"),
    grade: z.string().optional().describe("The grade of the material"),
    dimensions: z
      .string()
      .optional()
      .describe("The dimensions of the material"),
    unitOfMeasureCode: z
      .string()
      .optional()
      .describe("The unit of measure of the material"),
    supplierId: z.string().optional(),
    supplierPartId: z.string().optional(),
    supplierUnitOfMeasureCode: z.string().optional(),
    minimumOrderQuantity: z.string().optional(),
    orderMultiple: z.string().optional(),
    conversionFactor: z.string().optional(),
    unitPrice: z.string().optional(),
    leadTime: z.string().optional(),
    unitCost: z.string().optional()
  }),
  bom: z.object({
    ...methodParentKeySchema,
    parentId: z
      .string()
      .min(1, { message: "Parent ID is required" })
      .describe("The readable id of the parent part this BOM line belongs to"),
    ...methodBomSchema,
    componentId: z
      .string()
      .min(1, { message: "Material ID is required" })
      .describe("The readable id of the component consumed by this BOM line"),
    quantity: z
      .string()
      .min(1, { message: "Quantity is required" })
      .describe("The quantity of the component consumed")
  }),
  operations: z.object({
    ...methodParentKeySchema,
    rowType: z
      .string()
      .min(1, { message: "Row Type is required" })
      .describe("BOP, STEP, TOOL, or PARAM"),
    parentId: z
      .string()
      .min(1, { message: "Parent ID is required" })
      .describe("The readable id of the parent part this row belongs to"),
    ...methodOpSchema,
    opNo: z
      .string()
      .min(1, { message: "Op No is required" })
      .describe("The operation number, unique within the parent part")
  }),
  partWithMethod: z.object({
    ...methodPartSchema,
    ...methodParentKeySchema,
    rowType: z
      .string()
      .min(1, { message: "Row Type is required" })
      .describe("PART, BOM, BOP, STEP, TOOL, or PARAM"),
    ...methodBomSchema,
    ...methodOpSchema
  }),
  workCenter: z.object({
    id: z
      .string()
      .min(1, { message: "ID is required" })
      .describe("The unique ID of the work center"),
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The name of the work center"),
    description: z
      .string()
      .min(1, { message: "Description is required" })
      .describe("The description of the work center"),
    defaultStandardFactor: z
      .string()
      .optional()
      .describe("The standard factor unit for time tracking"),
    laborRate: z.string().describe("The labor rate for the work center"),
    machineRate: z.string().describe("The machine rate for the work center"),
    overheadRate: z.string().describe("The overhead rate for the work center"),
    locationId: z
      .string()
      .min(1, { message: "Location is required" })
      .describe("The location ID of the work center"),
    processes: z
      .string()
      .optional()
      .describe(
        "Comma-separated names of the processes the work center runs. A filled cell replaces the work center's processes; a blank one leaves them as they are"
      )
  }),
  process: z.object({
    id: z
      .string()
      .min(1, { message: "ID is required" })
      .describe("The unique ID of the process"),
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The name of the process"),
    processType: z
      .string()
      .optional()
      .describe(
        "Whether the process is Inside (in-house), Outside (outsourced), or both"
      ),
    defaultStandardFactor: z
      .string()
      .optional()
      .describe(
        "The standard factor unit for time tracking (required for Inside processes)"
      ),
    completeAllOnScan: z
      .string()
      .optional()
      .describe(
        "Whether scanning a barcode should complete all operations for this process"
      )
  }),
  storageUnit: z.object({
    id: z
      .string()
      .min(1, { message: "ID is required" })
      .describe(
        "The unique ID of the storage unit, usually a number or set of alphanumeric characters."
      ),
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe(
        "The name/label of the storage unit (e.g. bin, shelf, rack, or zone). Unique within a location."
      ),
    locationId: z
      .string()
      .min(1, { message: "Location is required" })
      .describe("The location ID of the storage unit"),
    parentName: z
      .string()
      .optional()
      .describe(
        "The name of the parent storage unit — must be in the same location"
      ),
    storageTypeNames: z
      .string()
      .optional()
      .describe(
        "Comma-separated storage type names (e.g. Cold Storage, Hazardous)"
      ),
    active: z
      .string()
      .optional()
      .describe("Whether the storage unit is active (true/false)"),
    nonNettable: z
      .string()
      .optional()
      .describe(
        "Whether MRP and picking ignore the stock in the storage unit (true/false). Blank leaves an existing unit's setting unchanged."
      )
  }),
  service: z.object({
    id: z
      .string()
      .min(1, { message: "ID is required" })
      .describe("The unique ID of the service"),
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The name of the service, also used as its service ID"),
    active: z
      .string()
      .optional()
      .describe("Whether the service is active (true/false)"),
    replenishmentSystem: z
      .string()
      .optional()
      .describe(
        "Whether the service is bought from a supplier or performed in-house"
      ),
    supplierId: z
      .string()
      .optional()
      .describe("The supplier that performs the service"),
    supplierPartId: z
      .string()
      .optional()
      .describe("The supplier's own identifier for the service"),
    supplierUnitOfMeasureCode: z
      .string()
      .optional()
      .describe("How the supplier sells the service"),
    minimumOrderQuantity: z
      .string()
      .optional()
      .describe("The minimum order quantity for the service"),
    orderMultiple: z
      .string()
      .optional()
      .describe("The order multiple for the service"),
    conversionFactor: z
      .string()
      .optional()
      .describe("The supplier-to-internal unit conversion factor"),
    unitPrice: z
      .string()
      .optional()
      .describe("The supplier's unit price for the service"),
    leadTime: z
      .string()
      .optional()
      .describe("The lead time in days for the service"),
    unitCost: z.string().optional().describe("The unit cost of the service")
  }),
  unitOfMeasure: z.object({
    code: z
      .string()
      .min(1, { message: "Code is required" })
      .describe("The short code for the unit of measure (e.g. EA, BOX, KG)"),
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The name of the unit of measure")
  }),
  itemPostingGroup: z.object({
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The name of the item posting group"),
    description: z
      .string()
      .optional()
      .describe("The description of the item posting group")
  }),
  storageType: z.object({
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The name of the storage type (e.g. Cold Storage, Hazardous)"),
    nonNettable: z
      .string()
      .optional()
      .describe(
        "Whether every storage unit of this type is non-nettable (true/false)"
      )
  }),
  scrapReason: z.object({
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The name of the scrap reason")
  }),
  department: z.object({
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The name of the department"),
    parentName: z
      .string()
      .optional()
      .describe("The name of the parent department, if any")
  }),
  payrollPeriodTotal: z.object({
    employeeId: z
      .string()
      .min(1, { message: "Employee is required" })
      .describe("The employee the pay belongs to"),
    periodStart: z
      .string()
      .min(1, { message: "Period Start is required" })
      .describe("The first day of the pay period as YYYY-MM-DD"),
    periodEnd: z
      .string()
      .min(1, { message: "Period End is required" })
      .describe("The last day of the pay period as YYYY-MM-DD"),
    grossWages: z
      .string()
      .min(1, { message: "Gross Wages is required" })
      .describe("The gross wages paid for the period — 0 or more"),
    hoursPaid: z
      .string()
      .min(1, { message: "Hours Paid is required" })
      .describe("The hours paid for the period — 0 or more")
  }),
  journalEntry: z.object({
    journalReference: z
      .string()
      .min(1, { message: "Journal Reference is required" })
      .describe(
        "The journal's number or reference in the source system; rows that share it are one journal entry"
      ),
    postingDate: z
      .string()
      .min(1, { message: "Posting Date is required" })
      .describe("The journal's posting date as YYYY-MM-DD"),
    accountNumber: z
      .string()
      .min(1, { message: "Account Number is required" })
      .describe("The number of the account in the chart of accounts"),
    debit: z
      .string()
      .optional()
      .describe("The line's debit amount; a line has a debit or a credit"),
    credit: z
      .string()
      .optional()
      .describe("The line's credit amount; a line has a debit or a credit"),
    description: z
      .string()
      .optional()
      .describe("The line's description or memo"),
    journalDescription: z
      .string()
      .optional()
      .describe("The description of the whole journal entry"),
    status: z
      .string()
      .optional()
      .describe("Draft or Posted: what the journal entry is imported as"),
    dimension1: z
      .string()
      .optional()
      .describe("A dimension the line carries, such as a class or region"),
    dimension1Value: z
      .string()
      .optional()
      .describe("The line's value of Dimension 1, by name"),
    dimension2: z
      .string()
      .optional()
      .describe("A dimension the line carries, such as a class or region"),
    dimension2Value: z
      .string()
      .optional()
      .describe("The line's value of Dimension 2, by name"),
    dimension3: z
      .string()
      .optional()
      .describe("A dimension the line carries, such as a class or region"),
    dimension3Value: z
      .string()
      .optional()
      .describe("The line's value of Dimension 3, by name")
  }),
  fixedAsset: z.object({
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The name of the fixed asset"),
    fixedAssetClassId: z
      .string()
      .min(1, { message: "Asset Class is required" })
      .describe("The ID of the fixed asset class"),
    serialNumber: z
      .string()
      .optional()
      .describe("The serial number of the asset"),
    acquisitionCost: z
      .string()
      .optional()
      .describe("The acquisition cost of the asset"),
    acquisitionDate: z
      .string()
      .optional()
      .describe("The date the asset was acquired (YYYY-MM-DD)"),
    accumulatedDepreciation: z
      .string()
      .optional()
      .describe("The accumulated depreciation to date"),
    depreciationMethod: z
      .string()
      .optional()
      .describe(
        "The depreciation method: Straight Line, Declining Balance, or Units of Production"
      ),
    usefulLifeMonths: z
      .string()
      .optional()
      .describe("The useful life of the asset in months"),
    residualValuePercent: z
      .string()
      .optional()
      .describe("The residual value as a percentage of acquisition cost"),
    locationId: z
      .string()
      .optional()
      .describe("The location ID where the asset is located")
  }),
  materialSubstance: z.object({
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The name of the material substance (e.g. Steel, Aluminum)"),
    code: z
      .string()
      .min(1, { message: "Code is required" })
      .describe("A short code for the substance (e.g. ST, AL)")
  }),
  materialForm: z.object({
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The name of the shape/form (e.g. Sheet, Plate, Round Bar)"),
    code: z
      .string()
      .min(1, { message: "Code is required" })
      .describe("A short code for the shape (e.g. SHT, PL)")
  }),
  materialFinish: z.object({
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The name of the finish"),
    materialSubstanceId: z
      .string()
      .min(1, { message: "Substance is required" })
      .describe("The substance this finish belongs to")
  }),
  materialGrade: z.object({
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The name of the grade"),
    materialSubstanceId: z
      .string()
      .min(1, { message: "Substance is required" })
      .describe("The substance this grade belongs to")
  }),
  materialType: z.object({
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The name of the material type"),
    code: z
      .string()
      .min(1, { message: "Code is required" })
      .describe("A short code for the material type"),
    materialSubstanceId: z
      .string()
      .min(1, { message: "Substance is required" })
      .describe("The substance this type belongs to"),
    materialFormId: z
      .string()
      .min(1, { message: "Shape is required" })
      .describe("The shape this type belongs to")
  }),
  materialDimension: z.object({
    name: z
      .string()
      .min(1, { message: "Name is required" })
      .describe("The name of the dimension"),
    materialFormId: z
      .string()
      .min(1, { message: "Shape is required" })
      .describe("The shape this dimension belongs to"),
    isMetric: z
      .string()
      .optional()
      .describe("Whether the dimension is metric (true/false)")
  }),
  quote: z.object(quoteImportSchemaFields),
  quoteLine: z.object(quoteImportSchemaFields),
  quoteWithLines: z.object(quoteImportSchemaFields),
  inventoryQuantity: z.object({
    ...existingItemImportSchema,
    ...stockImportPlacementSchema,
    ...stockImportQuantitySchema,
    ...stockImportCommentSchema
  }),
  batchQuantity: z.object({
    ...existingItemImportSchema,
    ...stockImportPlacementSchema,
    batchNumber: z
      .string()
      .min(1, { message: "Batch Number is required" })
      .describe("The batch (lot) number the stock is received under"),
    ...stockImportQuantitySchema,
    ...stockImportExpirationSchema,
    ...stockImportCommentSchema
  }),
  serialQuantity: z.object({
    ...existingItemImportSchema,
    ...stockImportPlacementSchema,
    serialNumber: z
      .string()
      .min(1, { message: "Serial Number is required" })
      .describe("The serial number of the unit; each row is one unit"),
    ...stockImportExpirationSchema,
    ...stockImportCommentSchema
  }),
  supplierPartPrice: z.object({
    ...existingItemImportSchema,
    supplierId: z
      .string()
      .min(1, { message: "Supplier is required" })
      .describe("The supplier the price breaks are from"),
    quantity: z
      .string()
      .min(1, { message: "Quantity is required" })
      .describe(
        "The quantity the price applies from — greater than 0, once per item and supplier"
      ),
    unitPrice: z
      .string()
      .min(1, { message: "Unit Price is required" })
      .describe("The unit price at that quantity — greater than 0"),
    leadTime: z
      .string()
      .optional()
      .describe("The lead time in days at that quantity (defaults to 0)")
  }),
  itemUnitSalePrice: z.object({
    ...existingItemImportSchema,
    unitSalePrice: z
      .string()
      .min(1, { message: "Unit Sale Price is required" })
      .describe("The item's unit sale price — 0 or more")
  }),
  itemPlanning: z.object({
    ...existingItemImportSchema,
    locationId: z
      .string()
      .min(1, { message: "Location is required" })
      .describe("The location the planning settings apply to"),
    reorderingPolicy: z
      .string()
      .optional()
      .describe("The reordering policy (blank keeps the current one)"),
    reorderPoint: z
      .string()
      .optional()
      .describe("Reorder point, a whole number"),
    reorderQuantity: z
      .string()
      .optional()
      .describe("Reorder quantity, a whole number"),
    demandAccumulationPeriod: z
      .string()
      .optional()
      .describe("Demand accumulation period in weeks, 1 or more"),
    demandAccumulationSafetyStock: z
      .string()
      .optional()
      .describe("Safety stock quantity"),
    minimumOrderQuantity: z
      .string()
      .optional()
      .describe("Minimum order quantity, a whole number"),
    maximumOrderQuantity: z
      .string()
      .optional()
      .describe("Maximum order quantity, a whole number"),
    orderMultiple: z
      .string()
      .optional()
      .describe("Order multiple, a whole number of 1 or more"),
    maximumInventoryQuantity: z
      .string()
      .optional()
      .describe("Maximum inventory quantity"),
    planningHorizonDays: z
      .string()
      .optional()
      .describe("Planning horizon in days, a whole number")
  }),
  customerPartToItem: z.object({
    ...existingItemImportSchema,
    customerId: z
      .string()
      .min(1, { message: "Customer is required" })
      .describe("The customer"),
    customerPartId: z
      .string()
      .min(1, { message: "Customer Part Number is required" })
      .describe("The customer's part number for the item"),
    customerPartRevision: z
      .string()
      .optional()
      .describe("The customer's revision of that part number (optional)")
  }),
  customerLocation: z.object({
    customerId: z
      .string()
      .min(1, { message: "Customer is required" })
      .describe("The customer the location belongs to"),
    ...partnerLocationRecordSchema
  }),
  supplierLocation: z.object({
    supplierId: z
      .string()
      .min(1, { message: "Supplier is required" })
      .describe("The supplier the location belongs to"),
    ...partnerLocationRecordSchema
  })
} as const;

/** The header cells of a CSV's first row: quote-aware, trimmed, BOM removed. */
export function parseCsvHeader(csv: string): string[] {
  const text = csv.replace(/^﻿/, "");
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      cells.push(cell.trim());
      cell = "";
    } else if (char === "\n" || char === "\r") {
      break;
    } else {
      cell += char;
    }
  }
  cells.push(cell.trim());
  return cells.filter((header) => header.length > 0);
}

/**
 * Column mappings for a CSV whose headers name the table's fields, by key
 * (`readableId`) or by label (`Part Number`, any case). Headers that match no
 * field are returned rather than dropped, so the caller can refuse them
 * instead of silently losing a column. So are labels two fields share (the
 * method file's item and operation Unit Cost), with the keys they could mean.
 */
export function columnMappingsFromHeaders(
  table: CsvImportTable,
  headers: string[]
) {
  const fields = fieldMappings[table] as Record<string, { label: string }>;
  const byLabel = new Map<string, string[]>();
  for (const [key, field] of Object.entries(fields)) {
    const label = field.label.toLowerCase();
    byLabel.set(label, [...(byLabel.get(label) ?? []), key]);
  }
  const columnMappings: Record<string, string> = {};
  const unknownHeaders: string[] = [];
  const ambiguousHeaders: Record<string, string[]> = {};
  for (const header of headers) {
    const keys = Object.hasOwn(fields, header)
      ? [header]
      : byLabel.get(header.toLowerCase());
    if (!keys) {
      unknownHeaders.push(header);
    } else if (keys.length > 1) {
      ambiguousHeaders[header] = keys;
    } else {
      columnMappings[keys[0]!] = header;
    }
  }
  return { columnMappings, unknownHeaders, ambiguousHeaders };
}

/**
 * An enum field's default, unless it is not one of the field's own options:
 * the importer rejects such a value, so it is never offered or sent.
 */
export function enumDefault(enumData?: {
  options?: readonly string[];
  default?: string;
}) {
  const fallback = enumData?.default;
  const options = enumData?.options;
  return fallback && (!options || options.includes(fallback))
    ? fallback
    : undefined;
}

/**
 * The tables the `import-csv` server function accepts (its `table` enum).
 * Quote and fixed-asset imports run through other paths, so they are not here.
 * `journalEntry` is left out: its journals are written through the manual
 * entry's path, outside the import's transaction, so a dry run could not roll
 * them back. Pinned against the server function's list and `fieldMappings` by
 * `imports.models.test.ts`.
 */
export const csvImportTables = [
  "consumable",
  "customer",
  "customerContact",
  "fixture",
  "material",
  "bom",
  "operations",
  "partWithMethod",
  "part",
  "service",
  "supplier",
  "supplierContact",
  "tool",
  "workCenter",
  "process",
  "storageUnit",
  "unitOfMeasure",
  "itemPostingGroup",
  "storageType",
  "scrapReason",
  "department",
  "materialSubstance",
  "materialForm",
  "materialFinish",
  "materialGrade",
  "materialType",
  "materialDimension",
  "inventoryQuantity",
  "batchQuantity",
  "serialQuantity",
  "payrollPeriodTotal",
  "supplierPartPrice",
  "itemUnitSalePrice",
  "itemPlanning",
  "customerPartToItem",
  "customerLocation",
  "supplierLocation"
] as const;

export type CsvImportTable = (typeof csvImportTables)[number];
