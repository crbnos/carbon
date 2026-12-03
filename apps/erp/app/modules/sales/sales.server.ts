// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { CarbonError, defineServiceFn } from "@carbon/api/service-fn.server";
import {
  paged,
  payload,
  run,
  serverFnRefusal,
  unwrap
} from "@carbon/api/service-tools.server";
import type { Json } from "@carbon/database";
import { suggestContractType } from "@carbon/database/contract-schedule";
import { round } from "@carbon/database/precision";
import { rows } from "@carbon/database/row-schemas";
import { getQuoteDisplayId } from "@carbon/documents/pdf";
import { PART_NUMBER_DISPLAYS } from "@carbon/documents/utils";
import { insertAuditLogEntries } from "@carbon/ee/audit.server";
import { defaultUpgradeMessage, resolveRequirement } from "@carbon/ee/plan";
import { generateCostPlusItems } from "@carbon/ee/project-revenue.server";
import {
  deleteEnforcementRule,
  assignSalesRule as eeAssignSalesRule,
  unassignSalesRule as eeUnassignSalesRule,
  upsertEnforcementRule
} from "@carbon/ee/rules.server";
import { safeStorageFileName, storage } from "@carbon/files";
import { supportedModelTypes } from "@carbon/files/cad";
import { TiptapText } from "@carbon/files/markdown";
import { validator } from "@carbon/form";
import { batchTrigger, trigger } from "@carbon/jobs";
import { checkPartyContactRequirement } from "@carbon/lib/party-contact.server";
import { trackWorkEvent } from "@carbon/lib/telemetry";
import { getLogger } from "@carbon/logger";
import { NotificationEvent } from "@carbon/notifications";
import { getStripeConnectAccountId } from "@carbon/stripe/send-sales-invoice.server";
import { colorNames } from "@carbon/utils/color";
import { datetime } from "@carbon/utils/datetime";
import { getErrorMessage } from "@carbon/utils/errors";
import { unchecked } from "@carbon/utils/object";
import { invoiceAutomationPosts } from "@carbon/utils/rental-invoice-plan";
import { requireAffected } from "@carbon/utils/require-affected";
import { breakQuantities } from "@carbon/utils/rules";
import { getSalesOrderStatus } from "@carbon/utils/status";
import { z } from "zod";
import {
  getExchangeRate,
  getTaxCodeInputs,
  resolveLineTaxes
} from "~/modules/accounting/accounting.service";
import {
  decideWrittenLineTax,
  lineTaxForUpsert,
  updatedTaxCodeId
} from "~/modules/accounting/accounting.utils";
import {
  signRecordFileUrl,
  upsertDocument
} from "~/modules/documents/documents.service";
import { stripeCustomerActions } from "~/modules/invoicing/invoicing.models";
import { linkStripeCustomerForBilling } from "~/modules/invoicing/invoicing.service";
import {
  getUnreleasedChangeOrderIssue,
  resolveItemIdFromExtractedText,
  upsertPart
} from "~/modules/items/items.service";
import { getSupplierPriceBreaksForItems } from "~/modules/items/items.utils";
import { runMRP } from "~/modules/production/production.service";
import { createProjectJob } from "~/modules/projects/projects.service";
import {
  deleteIssue,
  getIssueTypesList,
  insertIssue
} from "~/modules/quality/quality.service";
import { postServiceJob } from "~/modules/service/service.service";
import {
  getCompanySettings,
  getNextSequence as getNextSequenceNumber
} from "~/modules/settings/settings.service";
import {
  inspectionPlanRequired,
  optionalTiptapDoc,
  requiredTiptapDoc
} from "~/modules/shared/shared.models";
import {
  getCompanyTimeZone,
  getLocationTimeZone,
  refuseUnlessOwned,
  sendSalesOrderEmail,
  upsertExternalLink
} from "~/modules/shared/shared.service";
import {
  quoteToSalesOrderPermission,
  resolveBuyUnitCost,
  salesRfqToQuotePermission
} from "~/modules/shared/shared.utils";
import { getUserDefaults } from "~/modules/users/users.service";
import { stripSpecialCharacters } from "~/utils/string";
import { sanitize } from "~/utils/supabase";
import { inheritableInvoiceAutomations } from "../settings/settings.models";
import {
  invokeCreate,
  invokePosting,
  setOperationWorkInstruction,
  withOperationStandards
} from "../shared/shared.service";
import {
  baseQuoteOperationValidator,
  contractAmendmentChangeValidator,
  contractDurationOf,
  contractFromSalesOrderValidator,
  contractLaborRateValidator,
  contractLineBuildValidator,
  contractLineFormValues,
  contractLineFundingValidator,
  contractScheduleEditValidator,
  customerContractAmendmentValidator,
  customerContractFundingValidator,
  customerContractLineValidator,
  customerContractTypes,
  customerContractValidator,
  deliveryDateCheckValidator,
  invoiceAutomations,
  isQuoteLocked,
  isSalesOrderLocked,
  isSalesReturnOrderLocked,
  isSalesRfqLocked,
  mergeContractLineChanges,
  projectContractTermDefaults,
  quoteLineValidator,
  quoteMaterialValidator,
  quoteStatusType,
  quoteValidator,
  rentalAgreementContactRowValidator,
  rentalAgreementLineClassificationValidator,
  rentalAgreementValidator,
  salesOrderLineValidator,
  salesOrderShipmentValidator,
  salesOrderStatusType,
  salesOrderValidator,
  salesReturnOrderFromAssetsValidator,
  salesReturnOrderLineValidator,
  salesRFQStatusType,
  salesRfqDragValidator,
  salesRfqValidator,
  salesRuleInputValidator,
  salesRuleUpdateInputValidator,
  selectedLinesValidator
} from "./sales.models";
import { renderQuotePdf, renderSalesReturnOrderPdf } from "./sales.pdf";
import type {
  ContractAmendmentPreview,
  ContractCancellationPreview,
  ContractCancellationResult,
  DraftedRentalInvoice,
  QuoteLinePriceRow
} from "./sales.service";
import * as service from "./sales.service";
import * as utils from "./sales.utils";
import {
  createContractFromSalesOrderPermission,
  reconcileQuantityBreaks
} from "./sales.utils";

const logger = getLogger("erp", "sales-server");
// ---------------------------------------------------------------------------
// Operations (`defineServiceFn`): what the routes, the API and MCP all run
// ---------------------------------------------------------------------------

/** Custom field values, as `setCustomFields` reads them off a form. */
const customFieldValues = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()])
);
// --- Sales RFQs -------------------------------------------------------------

const salesRfqFields = [
  "customerContactId",
  "customerEngineeringContactId",
  "customerId",
  "customerLocationId",
  "customerReference",
  "expirationDate",
  "locationId",
  "rfqDate",
  "salesPersonId"
] as const;

export const createSalesRfq = defineServiceFn({
  publish: true,
  title: "Create a sales RFQ",
  description: `Every customer, contact and location id must belong to this company. The
RFQ is created with its opportunity. Then, optionally: one line per
extracted \`lines\` entry that has a part number or description (each mapped
to an existing item when its text matches one directly), and the file at
\`documentPath\` (an extraction upload) copied onto the opportunity as a
document. A failed line or copy does not fail the RFQ.`,
  output: rows.salesRfq
    .pick({ id: true, rfqId: true })
    .meta({ table: "salesRfq" }),
  input: salesRfqValidator.extend({
    customFields: customFieldValues.optional(),
    lines: z
      .array(
        z.object({
          partNumber: z.coerce.string<string>().nullish(),
          description: z.coerce.string<string>().nullish(),
          quantity: z.coerce.number<number>().nullish()
        })
      )
      .default([]),
    documentPath: z.string().optional()
  }),
  permission: { "sales.rfqs": "Create" },

  async run(ctx, { lines, documentPath, customFields, ...rfq }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    // insertSalesRFQ writes through Kysely, which bypasses RLS.
    const references: [Parameters<typeof refuseUnlessOwned>[1], string?][] = [
      ["customer", rfq.customerId],
      ["customerContact", rfq.customerContactId],
      ["customerContact", rfq.customerEngineeringContactId],
      ["customerLocation", rfq.customerLocationId],
      ["location", rfq.locationId]
    ];
    const refusals = await Promise.all(
      references.map(([table, id]) =>
        id ? refuseUnlessOwned(ctx, table, { id }) : null
      )
    );
    const refused = refusals.find((r) => r !== null);
    if (refused) return refused;

    const result = await service.insertSalesRFQ(client, ctx.asSystem.pg, {
      ...rfq,
      rfqId: rfq.rfqId || undefined,
      companyId,
      createdBy: userId,
      customFields
    });
    if (result.error || !result.data) {
      return ctx.error("internal", "Failed to insert RFQ", result.error);
    }
    const id = result.data.id;

    const extracted = lines.filter(
      (line) => line.partNumber || line.description
    );
    // Map the line up front when the extracted text directly matches an
    // existing record — only lines with no direct match are left unmapped
    // for the review modal.
    const itemIds: (string | null)[] = [];
    for (const line of extracted) {
      itemIds.push(
        await resolveItemIdFromExtractedText(
          client,
          companyId,
          { type: "customer", id: rfq.customerId },
          [line.partNumber, line.description]
        )
      );
    }

    const work: PromiseLike<unknown>[] = [];
    if (extracted.length > 0) {
      work.push(
        client
          .from("salesRfqLine")
          .insert(
            extracted.map((line, index) => ({
              salesRfqId: id,
              customerPartId: line.partNumber || "Unknown",
              itemId: itemIds[index] ?? undefined,
              description: line.description || line.partNumber || "Line Item",
              quantity: [line.quantity || 1],
              unitOfMeasureCode: "EA",
              order: index + 1,
              companyId,
              createdBy: userId,
              customFields: {}
            }))
          )
          .then(({ error }) => {
            if (error) {
              logger.error("Failed to insert extracted RFQ lines", {
                companyId,
                salesRfqId: id,
                error
              });
            }
          })
      );
    }

    if (documentPath) {
      work.push(
        (async () => {
          const created = await service.getSalesRFQ(client, id);
          const opportunityId = created.data?.opportunityId;
          if (!opportunityId) return;
          const basename = documentPath.split("/").pop() || "Extracted_RFQ.pdf";
          const originalFilename = basename.includes("_")
            ? basename.split("_").slice(1).join("_")
            : basename;
          const newStoragePath = `${companyId}/opportunity/${opportunityId}/${stripSpecialCharacters(originalFilename)}`;
          const copied = await storage(client)
            .company(companyId)
            .copy(documentPath, newStoragePath);
          if (copied.error) return;
          await upsertDocument(client, {
            path: newStoragePath,
            name: originalFilename,
            size: 0,
            sourceDocument: "Request for Quote",
            sourceDocumentId: id,
            readGroups: [userId],
            writeGroups: [userId],
            createdBy: userId,
            companyId
          });
        })()
      );
    }
    await Promise.all(work);

    return { id, rfqId: result.data.rfqId };
  }
});

/**
 * Set one field on one or more sales RFQs.
 *
 * @remarks
 * Refused when any of the RFQs is locked. An empty value clears the field.
 */
export const updateSalesRfqField = defineServiceFn({
  input: service.fieldUpdate(salesRfqFields),
  permission: { "sales.rfqs": "Edit" },

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const rfqs = await client
      .from("salesRfq")
      .select("status")
      .in("id", ids)
      .eq("companyId", ctx.company.id);
    if (rfqs.error) {
      return ctx.error("internal", "Failed to load the RFQs", rfqs.error);
    }
    if (rfqs.data.some((rfq) => isSalesRfqLocked(rfq.status))) {
      return ctx.error("rule", "Cannot modify a locked RFQ.");
    }

    const update = await client
      .from("salesRfq")
      .update(
        unchecked({
          [field]: value || null,
          updatedBy: ctx.auditUserId,
          updatedAt: datetime.timestamp()
        })
      )
      .in("id", ids)
      .eq("companyId", ctx.company.id);
    if (update.error) {
      return ctx.error("internal", "Failed to update the RFQs", update.error);
    }
    return { ids };
  }
});

export const setSalesRfqStatus = defineServiceFn({
  publish: true,
  title: "Set a sales RFQ's status",
  description: `Ready for Quote first notifies the company's RFQ-ready group (a failed
notification leaves the status unchanged). Closed clears the assignee.
\`noQuoteReasonId\` records why it was not quoted.`,
  output: rows.salesRfq
    .pick({ id: true, status: true })
    .meta({ table: "salesRfq" }),
  input: z.object({
    id: z.string(),
    status: z.enum(salesRFQStatusType),
    noQuoteReasonId: z.string().nullish()
  }),
  permission: { "sales.rfqs": "Edit" },

  async run(ctx, { id, status, noQuoteReasonId }) {
    const client = ctx.asCaller.supabase;
    const refused = await refuseUnlessOwned(ctx, "salesRfq", { id });
    if (refused) return refused;

    if (status === "Ready for Quote") {
      const settings = await getCompanySettings(client, ctx.company.id);
      const groupIds = settings.data?.rfqReadyNotificationGroup;
      if (Array.isArray(groupIds) && groupIds.length > 0) {
        try {
          await trigger("notify", {
            companyId: ctx.company.id,
            documentId: id,
            event: NotificationEvent.SalesRfqReady,
            recipient: { type: "group", groupIds }
          });
        } catch (err) {
          return ctx.error("internal", "Failed to send notification", err);
        }
      }
    }

    const update = await service.updateSalesRFQStatus(client, {
      id,
      status,
      noQuoteReasonId: noQuoteReasonId ?? null,
      assignee: status === "Closed" ? null : undefined,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return ctx.error("internal", "Failed to update RFQ status", update.error);
    }
    return { id, status };
  }
});

export const convertSalesRfq = defineServiceFn({
  publish: true,
  title: "Convert a sales RFQ to a quote",
  description: `First the sales-rule gate: every RFQ line that names an item is checked as
a quote line. An error, or a warning not \`acknowledged\`, returns
\`violations\` and converts nothing. Then the \`convert\` server function mints
the quote, and every new line that has no prices yet is priced for each of
its quantities by its method (Make to Order from its cost rollup, Pull from
Inventory from the item's price, Purchase to Order from the supplier's).`,
  output: z.union([
    z.object({
      violations: z.array(
        z.object({
          ruleId: z.string(),
          severity: z.enum(["error", "warn"]),
          message: z.string(),
          lineId: z.string().nullable().optional()
        })
      ),
      ruleNames: z.record(z.string(), z.string())
    }),
    z.object({
      quoteId: z.string()
    }),
    z.null()
  ]),
  input: z.object({ id: z.string(), acknowledged: z.boolean().default(false) }),
  permission: salesRfqToQuotePermission,

  async run(ctx, { id, acknowledged }) {
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    // No acknowledgment evidence here: the minted quote's own line checks
    // and finalize/convert gates re-evaluate (and record) everything.
    const gate = await service.salesDocumentGate(ctx, {
      documentType: "salesRfq",
      documentId: id,
      acknowledged
    });
    if (gate.blocked) return gate.blocked;

    const convert = await service.convertSalesRfqToQuote(
      serviceRole,
      ctx.asSystem.pg,
      {
        id,
        companyId,
        userId
      }
    );
    if (convert.error || !convert.data?.convertedId) {
      return ctx.error("internal", "Failed to convert RFQ", convert.error);
    }
    const quoteId = convert.data.convertedId;

    // A Make to Order line whose method was copied is priced already;
    // seeding it again was a duplicate insert the database refused.
    const [newLines, priced] = await Promise.all([
      serviceRole
        .from("quoteLine")
        .select("id, methodType, quantity")
        .eq("quoteId", quoteId)
        .eq("companyId", companyId),
      serviceRole
        .from("quoteLinePrice")
        .select("quoteLineId")
        .eq("quoteId", quoteId)
        .eq("companyId", companyId)
    ]);
    const pricedLineIds = new Set(priced.data?.map((p) => p.quoteLineId));
    await Promise.all(
      (newLines.data ?? [])
        .filter((line) => !pricedLineIds.has(line.id))
        .map((line) => {
          const quantities = line.quantity ?? [1];
          if (quantities.length === 0) return null;
          switch (line.methodType) {
            case "Make to Order":
              return service.calculatePricesForQuantities(
                serviceRole,
                ctx.asSystem.pg,
                quoteId,
                line.id,
                quantities,
                userId
              );
            case "Pull from Inventory":
              return service.resolveQuoteLinePrices(
                serviceRole,
                companyId,
                quoteId,
                line.id,
                quantities,
                userId
              );
            case "Purchase to Order":
              return service.resolvePurchaseToOrderPrices(
                serviceRole,
                companyId,
                quoteId,
                line.id,
                quantities,
                userId
              );
            default:
              return null;
          }
        })
    );

    return { quoteId };
  }
});

/**
 * Attach a dropped file to a sales RFQ line.
 *
 * @remarks
 * With no `lineId`, a new line is created for `customerPartId` first. A 3D
 * model is recorded as a model upload on the line, moved to staging and
 * queued for optimisation; any other file moves to the line's documents.
 */
export const attachSalesRfqFile = defineServiceFn({
  input: salesRfqDragValidator,
  permission: { "sales.rfqs": "Create" },

  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    let lineId = input.lineId;
    if (!lineId) {
      const inserted = await service.upsertSalesRFQLine(client, {
        salesRfqId: input.salesRfqId,
        customerPartId: input.customerPartId,
        quantity: [1],
        unitOfMeasureCode: "EA",
        order: 1,
        description: "",
        companyId,
        createdBy: userId,
        customFields: {}
      });
      if (inserted.error || !inserted.data?.id) {
        return ctx.error(
          "internal",
          "Failed to insert RFQ line",
          inserted.error
        );
      }
      lineId = inserted.data.id;
    }

    const moved = await service.placeDroppedFile(ctx, {
      documentPath: input.path,
      is3DModel: input.is3DModel,
      size: input.size,
      documentFolder: `opportunity-line/${lineId}`,
      setModel: (modelUploadId) =>
        requireAffected(
          client
            .from("salesRfqLine")
            .update({ modelUploadId })
            .eq("id", lineId)
            .eq("companyId", companyId)
            .select("id")
        ),
      lineName: "RFQ line"
    });
    if (moved) return moved;
    return { lineId };
  }
});
export const mapSalesRfqLines = defineServiceFn({
  publish: true,
  title: "Map a sales RFQ's extracted lines to items",
  description: `Each mapping maps its line to \`itemId\`, creates a Make to Order part named
\`createName\` (or reuses the item with that part number), or is ignored.
Every line must be on this RFQ and every item and the customer this
company's. A mapped line with a customer part number also records it as
the customer's part for the item. A line that cannot be mapped does not
stop the others; \`failed\` counts them.`,
  output: z.object({
    failed: z.number()
  }),
  input: z.object({
    rfqId: z.string(),
    customerId: z.string().optional(),
    mappings: z.array(
      z.object({
        lineId: z.string(),
        action: z.enum(["map", "create", "ignore"]),
        itemId: z.string().nullish(),
        createName: z.string().nullish(),
        customerPartId: z.string().nullish(),
        description: z.string().nullish()
      })
    )
  }),
  permission: { "sales.rfqs": "Edit" },

  async run(ctx, { rfqId, customerId, mappings }) {
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    // The customerPartToItem upsert runs as the service role keyed on
    // (customerId, itemId): a foreign pair would overwrite another
    // company's mapping.
    const active = mappings.filter((map) => map.action !== "ignore");
    const lineIds = [...new Set(active.map((map) => map.lineId))];
    const itemIds = [
      ...new Set(active.flatMap((map) => (map.itemId ? [map.itemId] : [])))
    ];
    if (lineIds.length > 0) {
      const lines = await serviceRole
        .from("salesRfqLine")
        .select("id")
        .eq("salesRfqId", rfqId)
        .eq("companyId", companyId)
        .in("id", lineIds);
      if (lines.error || lines.data.length !== lineIds.length) {
        logger.error("RFQ lines not found for mapping", {
          companyId,
          rfqId,
          lineIds,
          error: lines.error
        });
        return ctx.error("notFound", "RFQ line not found");
      }
    }
    if (itemIds.length > 0) {
      const items = await serviceRole
        .from("item")
        .select("id")
        .eq("companyId", companyId)
        .in("id", itemIds);
      if (items.error || items.data.length !== itemIds.length) {
        logger.error("Items not found for RFQ line mapping", {
          companyId,
          rfqId,
          itemIds,
          error: items.error
        });
        return ctx.error("notFound", "Item not found");
      }
    }
    if (customerId) {
      const refused = await refuseUnlessOwned(ctx, "customer", {
        id: customerId
      });
      if (refused) return refused;
    }

    const nameOf = (map: (typeof active)[number]) =>
      (map.createName || map.customerPartId || map.description || "").trim();

    // A part is created once per name, or the item that already has that part
    // number is reused rather than failing on the unique constraint.
    const toCreate = new Map<string, string | undefined>();
    for (const map of active) {
      const name = map.action === "create" ? nameOf(map) : "";
      if (name && !toCreate.has(name)) {
        toCreate.set(name, map.description || undefined);
      }
    }
    const itemIdByName = new Map<string, string>();
    if (toCreate.size > 0) {
      const existing = await serviceRole
        .from("item")
        .select("id, readableId")
        .eq("companyId", companyId)
        .in("readableId", [...toCreate.keys()]);
      if (existing.error) {
        return ctx.error("internal", "Failed to load items", existing.error);
      }
      for (const item of existing.data) {
        if (!itemIdByName.has(item.readableId)) {
          itemIdByName.set(item.readableId, item.id);
        }
      }
    }
    for (const [name, description] of toCreate) {
      if (itemIdByName.has(name)) continue;
      // The service role: the sales-scoped client cannot insert items.
      // upsertPart has no batch form.
      const created = await upsertPart(serviceRole, {
        id: name,
        name,
        revision: "0",
        description,
        replenishmentSystem: "Make",
        defaultMethodType: "Make to Order",
        itemTrackingType: "Inventory",
        unitOfMeasureCode: "EA",
        shelfLifeCalculateFromBom: false,
        companyId,
        createdBy: userId
      });
      if (created.error || !created.data?.id) {
        logger.error("Failed to create part for RFQ line", {
          companyId,
          rfqId,
          readableId: name,
          error: created.error
        });
      } else {
        itemIdByName.set(name, created.data.id);
      }
    }

    let failed = 0;
    const itemIdByLine = new Map<string, string>();
    const customerPartByItem = new Map<string, string>();
    for (const map of active) {
      let itemId = map.itemId;
      if (map.action === "create") {
        const name = nameOf(map);
        if (!name) continue;
        const created = itemIdByName.get(name);
        if (created) itemId = created;
        else failed++;
      }
      if (!itemId) continue;
      itemIdByLine.set(map.lineId, itemId);
      if (map.customerPartId)
        customerPartByItem.set(itemId, map.customerPartId);
    }

    try {
      await service.setSalesRfqLineItems(
        ctx.asSystem.pg,
        companyId,
        userId,
        rfqId,
        [...itemIdByLine].map(([lineId, itemId]) => ({ lineId, itemId }))
      );
    } catch (error) {
      logger.error("Failed to map RFQ lines to items", {
        companyId,
        rfqId,
        error
      });
      return { failed: failed + itemIdByLine.size };
    }

    if (customerId && customerPartByItem.size > 0) {
      // customerPartToItem has no audit columns.
      const customerParts = await serviceRole.from("customerPartToItem").upsert(
        [...customerPartByItem].map(([itemId, customerPartId]) => ({
          customerId,
          customerPartId,
          itemId,
          companyId
        })),
        { onConflict: "customerId,itemId" }
      );
      if (customerParts.error) {
        failed += customerPartByItem.size;
        logger.error("Failed to map customer parts to items", {
          companyId,
          customerId,
          error: customerParts.error
        });
      }
    }

    return { failed };
  }
});

// --- Documents (PDF) --------------------------------------------------------
/** How a document is sent once it is issued. */
const documentNotification = {
  notification: z.enum(["Email", "None"]).optional(),
  customerContact: z.string().optional(),
  cc: z.array(z.string()).optional()
};

// --- Quotes -----------------------------------------------------------------

const quoteFields = [
  "customerId",
  "currencyCode",
  "customerContactId",
  "customerEngineeringContactId",
  "customerLocationId",
  "customerReference",
  "dueDate",
  "estimatorId",
  "expirationDate",
  "locationId",
  "salesPersonId"
] as const;
/** The quote fields whose foreign key names the id alone. */
const quoteFieldReferences: service.FieldReferences = {
  customerContactId: "customerContact",
  customerEngineeringContactId: "customerContact",
  customerLocationId: "customerLocation",
  locationId: "location",
  salesPersonId: "employee",
  estimatorId: "employee"
};
export const updateQuoteField = defineServiceFn({
  publish: true,
  title: "Set one field on one or more quotes",
  description: `Refused when any of the quotes is locked. A new customer on a single quote
brings its currency. A new currency brings today's exchange rate. The
customer cannot be cleared. An empty value clears any other field. A
customer, contact, location or employee must be the company's. Refused when
none of the quotes is the company's.`,
  output: z.object({
    ids: z.array(z.string())
  }),
  input: service.fieldUpdate(quoteFields),
  permission: { "sales.quotes": "Edit" },

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const quotes = await client
      .from("quote")
      .select("status")
      .in("id", ids)
      .eq("companyId", companyId);
    if (quotes.error) {
      return ctx.error("internal", "Failed to load the quotes", quotes.error);
    }
    if (quotes.data.some((quote) => isQuoteLocked(quote.status))) {
      return ctx.error("rule", service.quoteLocked);
    }

    const refused = await service.refuseForeignReference(
      ctx,
      quoteFieldReferences,
      field,
      value
    );
    if (refused) return refused;

    let currencyCode = field === "currencyCode" ? value : null;
    let changes: Record<string, string | number | null> = {
      [field]: value || null
    };
    if (field === "customerId") {
      // The panel's customer field is required, as the column is.
      if (!value) return ctx.error("validation", "Customer is required");
      changes = { customerId: value };
      if (ids.length === 1) {
        const customer = await client
          .from("customer")
          .select("currencyCode")
          .eq("id", value)
          .eq("companyId", companyId)
          .single();
        if (customer.data?.currencyCode) {
          currencyCode = customer.data.currencyCode;
          changes.currencyCode = currencyCode;
        }
      }
    }
    if (currencyCode) {
      const exchangeRate = await getExchangeRate(
        client,
        companyId,
        currencyCode
      );
      if (exchangeRate.error) {
        return ctx.error(
          "internal",
          "Failed to get the exchange rate",
          exchangeRate.error
        );
      }
      changes.exchangeRate = exchangeRate.data;
    }

    const update = await client
      .from("quote")
      .update(
        unchecked({
          ...changes,
          updatedBy: ctx.auditUserId,
          updatedAt: datetime.timestamp()
        })
      )
      .in("id", ids)
      .eq("companyId", companyId)
      .select("id");
    return service.updatedDocuments(ctx, update, {
      field,
      documents: "quotes"
    });
  }
});
export const createQuoteLine = defineServiceFn({
  publish: true,
  title: "Add a line to a quote",
  description: `Refused while the quote is locked. The line is first checked against the
sales rules at every quantity break: an error, or a warning not
\`acknowledged\`, returns \`violations\` and adds nothing. Then the line is
priced by its method: Purchase to Order from the supplier's prices, Pull
from Inventory from the item's price, Make to Order by copying the item's
method and rolling up its cost. When pricing fails the line is kept and
\`warning\` says what failed.

The line's tax: a non-taxable item takes none. Without \`taxCodeId\` the
line takes the quote's default (the ship-to's or the customer's code); an
empty \`taxCodeId\` keeps \`taxPercent\` with no code.`,
  output: z.union([
    z.object({
      violations: z.array(
        z.object({
          ruleId: z.string(),
          severity: z.enum(["error", "warn"]),
          message: z.string(),
          lineId: z.string().nullable().optional()
        })
      ),
      ruleNames: z.record(z.string(), z.string())
    }),
    z.object({
      quoteLineId: z.string(),
      warning: z.string().nullable()
    }),
    z.null()
  ]),
  input: quoteLineValidator.extend({
    taxCodeId: z
      .string()
      .optional()
      .describe(
        "The line's tax code. Omit for the quote's default; empty for none."
      ),
    customFields: customFieldValues.optional(),
    acknowledged: z.boolean().default(false)
  }),
  permission: { "sales.quotes": "Create" },

  async run(ctx, { id: _id, acknowledged, customFields, ...line }) {
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const quoteId = line.quoteId;

    const quote = await service.unlockedQuote(ctx, quoteId);
    if (quote instanceof Error) return quote;

    const configuration = service.parseConfiguration(line.configuration);
    const target = {
      documentType: "quote" as const,
      documentId: quoteId,
      itemId: line.itemId ?? null
    };
    const gate = await service.salesLineGate(ctx, {
      ...target,
      surface: "quoteLine",
      lineId: null,
      quantities: breakQuantities(line.quantity),
      customerId: quote?.customerId ?? null,
      customerLocationId: quote?.customerLocationId ?? null,
      acknowledged
    });
    if (gate.blocked) return gate.blocked;

    const tax = await service.resolveSalesLineTax(
      ctx.asCaller.supabase,
      companyId,
      {
        document: "quote",
        documentId: quoteId,
        lineId: null,
        itemId: line.itemId,
        taxCodeId: line.taxCodeId,
        taxPercent: line.taxPercent
      }
    );
    if (tax.error !== null) return ctx.error("validation", tax.error);

    const created = await service.upsertQuoteLine(serviceRole, {
      ...line,
      ...lineTaxForUpsert(tax.data),
      companyId,
      configuration,
      createdBy: userId,
      customFields
    });
    if (created.error) {
      return ctx.error(
        "internal",
        "Failed to create quote line.",
        created.error
      );
    }
    const quoteLineId = created.data.id;

    // Evidence once the line exists, so it names the line.
    await service.recordSalesLineOutcome(
      ctx,
      { ...target, lineId: quoteLineId },
      "acknowledged",
      gate.check
    );

    const warning = await service.priceNewQuoteLine(ctx, {
      quoteId,
      quoteLineId,
      itemId: line.itemId,
      methodType: line.methodType,
      quantities: line.quantity ?? [1],
      configuration
    });
    return { quoteLineId, warning };
  }
});
export const updateQuoteLine = defineServiceFn({
  publish: true,
  title: "Change a quote line",
  description: `Refused while the quote is locked. The line is first checked against the
sales rules at every quantity break (see \`createQuoteLine\`). Then its
quantity breaks are reconciled: a break no longer offered loses its price,
and a new break of a Make to Order, Pull from Inventory or Purchase to
Order line is priced. The prices are computed before anything is written,
and the line and its prices are saved in one transaction. A non-taxable
item carries no tax, whatever was sent.`,
  output: z.union([
    z.object({
      violations: z.array(
        z.object({
          ruleId: z.string(),
          severity: z.enum(["error", "warn"]),
          message: z.string(),
          lineId: z.string().nullable().optional()
        })
      ),
      ruleNames: z.record(z.string(), z.string())
    }),
    z.object({
      quoteLineId: z.string()
    }),
    z.null()
  ]),
  input: quoteLineValidator.extend({
    id: z.string(),
    customFields: customFieldValues.optional(),
    acknowledged: z.boolean().default(false)
  }),
  permission: { "sales.quotes": "Create" },

  async run(ctx, { id: lineId, acknowledged, customFields, ...line }) {
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const quoteId = line.quoteId;

    // The writes below bypass RLS and key on these ids.
    const refused = await refuseUnlessOwned(ctx, "quoteLine", {
      id: lineId,
      quoteId
    });
    if (refused) return refused;
    const quote = await service.unlockedQuote(ctx, quoteId);
    if (quote instanceof Error) return quote;

    const target = {
      documentType: "quote" as const,
      documentId: quoteId,
      lineId,
      itemId: line.itemId ?? null
    };
    const gate = await service.salesLineGate(ctx, {
      ...target,
      surface: "quoteLine",
      quantities: breakQuantities(line.quantity),
      customerId: quote?.customerId ?? null,
      customerLocationId: quote?.customerLocationId ?? null,
      acknowledged
    });
    if (gate.blocked) return gate.blocked;

    const tax = await service.resolveSalesLineTax(
      ctx.asCaller.supabase,
      companyId,
      {
        document: "quote",
        documentId: quoteId,
        lineId,
        itemId: line.itemId,
        taxCodeId: updatedTaxCodeId(line),
        taxPercent: line.taxPercent
      }
    );
    if (tax.error !== null) return ctx.error("validation", tax.error);
    Object.assign(line, lineTaxForUpsert(tax.data));

    const existing = await serviceRole
      .from("quoteLinePrice")
      .select("quantity")
      .eq("quoteLineId", lineId)
      .eq("companyId", companyId);
    if (existing.error) {
      return ctx.error(
        "internal",
        "Failed to read existing quote line prices",
        existing.error
      );
    }

    // Pruning is unconditional: a break removed from any line would
    // otherwise render as a selectable option on the customer share page.
    const { added, removed } = reconcileQuantityBreaks(
      existing.data.map((p) => p.quantity),
      line.quantity ?? []
    );

    let priceRows: QuoteLinePriceRow[] = [];
    if (added.length > 0) {
      // The stored line still holds the old item: pass the new one.
      const built =
        line.methodType === "Make to Order"
          ? await service.buildMakeToOrderPriceRows(
              serviceRole,
              ctx.asSystem.pg,
              quoteId,
              lineId,
              added,
              userId,
              line.itemId
            )
          : line.methodType === "Pull from Inventory"
            ? await service.buildPullFromInventoryPriceRows(
                serviceRole,
                companyId,
                quoteId,
                lineId,
                added,
                userId,
                line.itemId
              )
            : line.methodType === "Purchase to Order"
              ? await service.buildPurchaseToOrderPriceRows(
                  serviceRole,
                  companyId,
                  quoteId,
                  lineId,
                  added,
                  userId,
                  line.itemId
                )
              : null;
      if (built?.error) {
        return ctx.error(
          "internal",
          `Failed to calculate ${line.methodType} prices for new quantities`,
          built.error
        );
      }
      priceRows = built?.rows ?? [];
    }

    try {
      await service.saveQuoteLineWithPrices(ctx.asSystem.pg, {
        companyId,
        quoteId,
        lineId,
        line: {
          ...sanitize({ ...line, updatedBy: userId }),
          customFields
        },
        removedQuantities: removed,
        priceRows
      });
    } catch (err) {
      // A rollback: nothing was written.
      return ctx.error("internal", "Failed to update quote line", err);
    }

    // Evidence only for a change that landed.
    await service.recordSalesLineOutcome(
      ctx,
      target,
      "acknowledged",
      gate.check
    );
    return { quoteLineId: lineId };
  }
});

export const finalizeAndSendQuote = defineServiceFn({
  publish: true,
  title: "Finalize a quote and send it to the customer",
  description: `In order: the customer must have a reachable contact when the company
requires one; the sales-rule gate re-checks every line (an error, or a
warning not \`acknowledged\`, returns \`violations\` and changes nothing); the
quote gets its share link; its PDF is filed on the opportunity; the quote
is set Sent and its lines Complete. With \`notification\` Email the PDF is
then emailed to \`customerContact\` (and \`cc\`); when that fails the quote is
still Sent and \`warning\` says so. The \`notification\` sent is kept on the
quote (\`sendViaEmail\`: Email true, None false; omitted leaves it), and the
Won drawer starts the order's Send Via from it. \`locale\` formats the PDF.`,
  output: z.union([
    z.object({
      violations: z.array(
        z.object({
          ruleId: z.string(),
          severity: z.enum(["error", "warn"]),
          message: z.string(),
          lineId: z.string().nullable().optional()
        })
      ),
      ruleNames: z.record(z.string(), z.string())
    }),
    z.object({
      quoteId: z.string(),
      warning: z.null()
    }),
    z.object({
      quoteId: z.string(),
      warning: z.string()
    }),
    z.null()
  ]),
  input: z.object({
    quoteId: z.string(),
    acknowledged: z.boolean().default(false),
    emailOrderOnAcceptance: z.boolean().optional(),
    ...documentNotification,
    locale: z.string().default("en-US")
  }),
  permission: { "sales.quotes": "Create" },

  async run(ctx, input) {
    const { quoteId, notification, customerContact, cc, locale } = input;
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    if (notification === "Email" && !customerContact) {
      return ctx.error("validation", "Customer contact is required for email");
    }

    if (
      notification === "Email" &&
      customerContact &&
      !(await service.customerContactHasEmail(
        serviceRole,
        customerContact,
        companyId
      ))
    ) {
      return ctx.error(
        "validation",
        "The customer contact has no email address. Pick another contact, or send without email."
      );
    }

    const refused = await refuseUnlessOwned(ctx, "quote", { id: quoteId });
    if (refused) return refused;
    const quote = await service.getQuote(serviceRole, quoteId);
    if (quote.error) {
      return ctx.error("internal", "Failed to get quote", quote.error);
    }

    // A customer with no reachable contact cannot be created at a connected
    // platform, so its documents are rejected there long after anyone is
    // watching. Refuse at issue time, while the record can still be fixed.
    const contactRequired = await checkPartyContactRequirement(
      serviceRole,
      companyId,
      { kind: "customer", id: quote.data.customerId }
    );
    if (contactRequired) return ctx.error("rule", contactRequired);

    // Before the share link and the PDF, so a blocked quote produces neither.
    const gate = await service.salesDocumentGate(ctx, {
      documentType: "quote",
      documentId: quoteId,
      acknowledged: input.acknowledged
    });
    if (gate.blocked) return gate.blocked;

    const link = await upsertExternalLink(serviceRole, {
      id: quote.data.externalLinkId ?? undefined,
      documentType: "Quote",
      documentId: quoteId,
      customerId: quote.data.customerId,
      expiresAt: quote.data.expirationDate,
      companyId
    });
    if (link.data && quote.data.externalLinkId !== link.data.id) {
      await serviceRole
        .from("quote")
        .update({
          externalLinkId: link.data.id,
          completedDate: datetime.timestamp()
        })
        .eq("id", quoteId)
        .eq("companyId", companyId);
    }

    const pdf = await renderQuotePdf(ctx.asCaller.supabase, {
      id: quoteId,
      companyId,
      companyGroupId: ctx.company.groupId,
      locale
    })
      .then((rendered) =>
        service.attachDocumentPdf(ctx, {
          pdf: rendered,
          identifier: getQuoteDisplayId(quote.data),
          folder: `opportunity/${quote.data.opportunityId}`,
          sourceDocument: "Quote",
          sourceDocumentId: quoteId
        })
      )
      .catch((err: unknown) =>
        ctx.error("internal", "Failed to generate PDF", err)
      );
    if (pdf instanceof Error) return pdf;

    const finalized = await service.finalizeQuote(
      serviceRole,
      quoteId,
      userId,
      companyId,
      {
        emailOrderOnAcceptance: input.emailOrderOnAcceptance,
        notification
      }
    );
    if (finalized.error) {
      return ctx.error("internal", "Failed to finalize quote", finalized.error);
    }

    // Evidence only once the finalize has committed.
    await service.recordSalesRuleOutcome(serviceRole, {
      companyId,
      userId,
      documentType: "quote",
      documentId: quoteId,
      outcome: "acknowledged",
      ...gate.check
    });

    if (notification !== "Email" || !customerContact) {
      return { quoteId, warning: null };
    }
    try {
      await service.emailQuote(ctx, {
        quote: quote.data,
        customerContactId: customerContact,
        cc,
        ...pdf
      });
      return { quoteId, warning: null };
    } catch (err) {
      logger.error("Failed to email the finalized quote", {
        companyId,
        quoteId,
        error: err
      });
      return { quoteId, warning: "Failed to send email" };
    }
  }
});
export const convertQuote = defineServiceFn({
  publish: true,
  title: "Convert a quote to a sales order",
  description: `\`selectedLines\` maps each quote line to the quantity break and prices to
order; a line with quantity 0 is not converted. First the sales-rule gate
re-checks the lines that convert (an error, or a warning not
\`acknowledged\`, returns \`violations\` and converts nothing). Then the
\`convert\` server function creates the order with \`purchaseOrderNumber\`.
Its PDF is filed on the opportunity and, with \`notification\` Email,
emailed to \`customerContact\`; those two never fail the conversion, and a
requested email that was not sent comes back as \`warning\`.`,
  output: z.union([
    z.object({
      violations: z.array(
        z.object({
          ruleId: z.string(),
          severity: z.enum(["error", "warn"]),
          message: z.string(),
          lineId: z.string().nullable().optional()
        })
      ),
      ruleNames: z.record(z.string(), z.string())
    }),
    z.object({
      salesOrderId: z.string(),
      warning: z.string().nullable()
    }),
    z.null()
  ]),
  input: z.object({
    quoteId: z.string(),
    selectedLines: selectedLinesValidator,
    purchaseOrderNumber: z.string().optional(),
    acknowledged: z.boolean().default(false),
    ...documentNotification,
    locale: z.string().default("en-US")
  }),
  permission: quoteToSalesOrderPermission,

  async run(ctx, input) {
    const { quoteId, selectedLines, notification, customerContact } = input;
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const refused = await refuseUnlessOwned(ctx, "quote", { id: quoteId });
    if (refused) return refused;

    if (notification === "Email" && !customerContact) {
      return ctx.error("validation", "Customer contact is required for email");
    }

    if (
      notification === "Email" &&
      customerContact &&
      !(await service.customerContactHasEmail(
        serviceRole,
        customerContact,
        companyId
      ))
    ) {
      return ctx.error(
        "validation",
        "The customer contact has no email address. Pick another contact, or send without email."
      );
    }

    // A deselected line never becomes an order line, so its violations
    // neither block nor leave evidence.
    const gate = await service.salesDocumentGate(ctx, {
      documentType: "quote",
      documentId: quoteId,
      acknowledged: input.acknowledged,
      lineIds: service.convertingLineIds(selectedLines)
    });
    if (gate.blocked) return gate.blocked;

    const convert = await service.convertQuoteToOrder(
      serviceRole,
      ctx.asSystem.pg,
      {
        id: quoteId,
        purchaseOrderNumber: input.purchaseOrderNumber ?? "",
        companyId,
        userId,
        selectedLines
      }
    );
    if (convert.error || !convert.data?.convertedId) {
      return ctx.error(
        "internal",
        getErrorMessage(convert.error, "Failed to convert quote to order"),
        convert.error
      );
    }
    const salesOrderId = convert.data.convertedId;

    // Flags each new line whose promised date fails the check; never stops.
    await service.checkConvertedSalesOrderDeliveryDates(ctx, salesOrderId);

    await service.recordSalesRuleOutcome(serviceRole, {
      companyId,
      userId,
      documentType: "quote",
      documentId: quoteId,
      outcome: "acknowledged",
      ...gate.check
    });

    // Neither the PDF nor the email holds up the new order.
    let warning: string | null = null;
    try {
      const pdf = await service.attachSalesOrderPdf(ctx, {
        salesOrderId,
        locale: input.locale
      });
      if (pdf instanceof Error) throw pdf;
      if (notification === "Email" && customerContact) {
        const sent = await sendSalesOrderEmail({
          salesOrderId,
          companyId,
          companyGroupId: ctx.company.groupId,
          userId,
          recipient: { customerContactId: customerContact },
          cc: input.cc,
          documentFilePath: pdf.documentFilePath,
          fileName: pdf.fileName,
          serviceRole,
          locales: [input.locale]
        });
        if (!sent.success) {
          warning = `Quote converted, but the email was not sent: ${sent.message ?? "unknown error"}`;
        }
      }
    } catch (err) {
      logger.error("Failed to generate PDF or send email after conversion", {
        companyId,
        salesOrderId,
        error: err
      });
      if (notification === "Email") {
        warning = "Quote converted, but the email was not sent";
      }
    }

    return { salesOrderId, warning };
  }
});
/**
 * Configure a Make to Order quote line.
 *
 * @remarks
 * Saves the configuration on the line, clears its prices, copies the item's
 * method for that configuration, then prices its Purchase to Order materials
 * from supplier price breaks (a typed cost is left alone).
 *
 * Not published: no page calls it, and it leaves the line unpriced by the
 * pricing rules. The quote line form saves a configuration through
 * `updateQuoteLine` (`sales_updateQuoteLine`), which prices only the
 * quantity breaks it adds; a retained break keeps its old price. Repricing
 * is a separate step: `repriceQuoteLineFromRules` for the configuration
 * prices, `copyItemMethodToQuoteLine` for the configured method and its
 * cost.
 */
export const configureQuoteLine = defineServiceFn({
  input: z.object({
    quoteId: z.string(),
    lineId: z.string(),
    configuration: z.record(z.string(), z.unknown())
  }),
  permission: { "sales.quotes": "Edit" },

  async run(ctx, { quoteId, lineId, configuration }) {
    const client = ctx.asCaller.supabase;
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const refused = await refuseUnlessOwned(ctx, "quoteLine", {
      id: lineId,
      quoteId
    });
    if (refused) return refused;

    const [updated, quoteLine] = await Promise.all([
      requireAffected(
        client
          .from("quoteLine")
          .update({
            configuration: configuration as Json,
            updatedAt: datetime.timestamp(),
            updatedBy: userId
          })
          .eq("id", lineId)
          .select("id")
      ),
      client.from("quoteLine").select("itemId").eq("id", lineId).single(),
      client.from("quoteLinePrice").delete().eq("quoteLineId", lineId)
    ]);
    if (updated.error) {
      return ctx.error(
        "internal",
        "Failed to update quote line",
        updated.error
      );
    }
    if (quoteLine.error) {
      return ctx.error("internal", "Failed to get quote line", quoteLine.error);
    }

    const method = await service.upsertQuoteLineMethod(
      serviceRole,
      ctx.asSystem.pg,
      {
        quoteId,
        quoteLineId: lineId,
        itemId: quoteLine.data.itemId,
        configuration,
        companyId,
        userId
      }
    );
    if (method.error) {
      return ctx.error(
        "internal",
        "Failed to update quote line method",
        method.error
      );
    }

    const buyMaterials = await serviceRole
      .from("quoteMaterial")
      .select("id, itemId, unitCost, unitCostSource")
      .eq("quoteLineId", lineId)
      .eq("companyId", companyId)
      .eq("methodType", "Purchase to Order");
    const priceMap = await getSupplierPriceBreaksForItems(serviceRole, [
      ...new Set((buyMaterials.data ?? []).map((m) => m.itemId))
    ]);
    const costs = (buyMaterials.data ?? []).flatMap((material) => {
      if (material.unitCostSource === "manual") return [];
      const unitCost = resolveBuyUnitCost(material, 1, priceMap);
      return unitCost === material.unitCost
        ? []
        : [{ id: material.id, unitCost }];
    });
    // The line is configured either way: a cost a refresh misses keeps its
    // last value.
    await service
      .updateQuoteMaterialUnitCosts(ctx.asSystem.pg, companyId, lineId, costs)
      .catch((error: unknown) =>
        logger.error("Failed to refresh quote material costs", {
          companyId,
          quoteLineId: lineId,
          error
        })
      );
    return { lineId };
  }
});

/**
 * Attach a dropped file to a quote line.
 *
 * @remarks
 * With no `lineId`, a Make to Order part is created first, named after the
 * file (its part number and revision read from the name, with a suffix when
 * that revision exists), then a quote line for it with its method. A 3D model
 * becomes the line's (and its item's) model and is queued for optimisation;
 * any other file moves to the line's documents.
 */
export const attachQuoteFile = defineServiceFn({
  input: z.object({
    quoteId: z.string(),
    name: z.string(),
    size: z.number(),
    path: z.string(),
    lineId: z.string().optional()
  }),
  permission: { "sales.quotes": "Create" },

  async run(
    ctx,
    { quoteId, name: fileName, size, path: documentPath, ...input }
  ) {
    const client = ctx.asCaller.supabase;
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;

    // Lines and parts are created with the service role.
    const refused = await refuseUnlessOwned(ctx, "quote", { id: quoteId });
    if (refused) return refused;

    let lineId = input.lineId;
    let partId: string | undefined;
    if (!lineId) {
      const created = await service.createQuoteLineForFile(ctx, {
        quoteId,
        fileName
      });
      if (created instanceof Error) return created;
      ({ lineId, partId } = created);
    } else {
      const existing = await serviceRole
        .from("quoteLine")
        .select("itemId")
        .eq("id", lineId)
        .eq("quoteId", quoteId)
        .eq("companyId", companyId)
        .single();
      if (existing.error || !existing.data) {
        return ctx.error(
          "notFound",
          "Failed to find quote line",
          existing.error
        );
      }
      partId = existing.data.itemId;
    }

    const extension = fileName.split(".").pop();
    const placed = await service.placeDroppedFile(ctx, {
      documentPath,
      is3DModel: !!extension && supportedModelTypes.includes(extension),
      size,
      documentFolder: `opportunity-line/${lineId}`,
      setModel: async (modelUploadId) => {
        // A failed link is logged; the model is still optimised.
        const [lineUpdate] = await Promise.all([
          client.from("quoteLine").update({ modelUploadId }).eq("id", lineId),
          // The item pages own the item, created above with the service role.
          partId
            ? serviceRole
                .from("item")
                .update({ modelUploadId })
                .eq("id", partId)
                .eq("companyId", companyId)
            : null
        ]);
        if (lineUpdate.error) {
          logger.error("Failed to link model to quote line", {
            companyId,
            error: lineUpdate.error
          });
        }
        return { error: null };
      },
      lineName: "quote line"
    });
    if (placed) return placed;
    return { quoteLineId: lineId };
  }
});
// --- Digital quotes (the customer's share link) ------------------------------
/**
 * The customer accepts a sent quote from its share link.
 *
 * @remarks
 * Only while the quote is Sent, with at least one line selected. A sales
 * rule error on a selected line refuses with a neutral message (the customer
 * must never read internal compliance text) and is recorded for the seller;
 * warnings are logged and the order proceeds. The quote converts to a sales
 * order with the customer's name and email, its PDF is filed and (when the
 * quote's `emailOrderOnAcceptance` is on) emailed to the customer and the
 * order's sales person, the company's digital-quote group is notified, and an
 * attached purchase order file is stored on the opportunity (its name, without
 * `.pdf`, is the PO number).
 */
export const acceptDigitalQuote = defineServiceFn({
  input: z.object({
    quoteId: z.string(),
    selectedLines: selectedLinesValidator,
    acceptedBy: z.string(),
    acceptedByEmail: z.string(),
    purchaseOrderFile: z.instanceof(File).optional()
  }),
  permission: "system",

  async run(
    ctx,
    { quoteId, selectedLines, purchaseOrderFile: file, ...input }
  ) {
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const quote = await service.sentQuote(ctx, quoteId);
    if (quote instanceof Error) return quote;

    const accepted = service.convertingLineIds(selectedLines);
    if (accepted.size === 0) {
      return ctx.error("rule", "Select at least one item to accept the quote.");
    }

    // The name becomes a storage key segment on an unauthenticated endpoint.
    const uploadFileName = file ? safeStorageFileName(file.name) : null;
    if (file && !uploadFileName) {
      logger.error("Rejected digital quote upload file name", {
        quoteId,
        companyId,
        fileName: file.name
      });
      return ctx.error("validation", "Invalid file name");
    }
    const purchaseOrderNumber =
      file && file.name.toLowerCase().endsWith(".pdf")
        ? file.name.replace(/\.pdf$/i, "")
        : "";

    // Nobody here may acknowledge a warning: errors refuse, warnings pass.
    const gate = await service.salesDocumentGate(ctx, {
      documentType: "quote",
      documentId: quoteId,
      acknowledged: true,
      lineIds: accepted
    });
    if (gate.blocked) {
      logger.error("Digital quote acceptance blocked by sales rules", {
        quoteId,
        companyId,
        violations: gate.blocked.violations
      });
      return ctx.error(
        "rule",
        "This quote can no longer be accepted online. Please contact your sales representative."
      );
    }
    if (gate.check.violations.length > 0) {
      logger.warning("Digital quote accepted with sales rule warnings", {
        quoteId,
        companyId,
        violations: gate.check.violations
      });
    }

    const convert = await service.convertQuoteToOrder(
      serviceRole,
      ctx.asSystem.pg,
      {
        id: quoteId,
        companyId,
        userId: ctx.auditUserId,
        selectedLines,
        digitalQuoteAcceptedBy: input.acceptedBy,
        digitalQuoteAcceptedByEmail: input.acceptedByEmail,
        purchaseOrderNumber
      }
    );
    if (convert.error) {
      return ctx.error(
        "internal",
        "Failed to convert quote to order",
        convert.error
      );
    }

    const salesOrderId = convert.data?.convertedId;
    if (salesOrderId) {
      await service.checkConvertedSalesOrderDeliveryDates(ctx, salesOrderId);
      // The order stands without its PDF or its email.
      const pdf = await service
        .attachSalesOrderPdf(ctx, {
          salesOrderId,
          locale: "en-US"
        })
        .catch((err: unknown) =>
          err instanceof Error ? err : new Error(String(err))
        );
      if (pdf instanceof Error) {
        logger.error("Failed to generate PDF after digital quote acceptance", {
          companyId,
          salesOrderId,
          error: pdf
        });
      } else if (quote.emailOrderOnAcceptance) {
        await service.emailDigitalQuoteOrder(ctx, {
          salesOrderId,
          acceptedBy: input.acceptedBy,
          acceptedByEmail: input.acceptedByEmail,
          documentFilePath: pdf.documentFilePath,
          fileName: pdf.fileName
        });
      }
    }

    await service.notifyDigitalQuoteResponse(ctx, quoteId);

    if (file && uploadFileName) {
      const purchaseOrderDocumentPath = `${companyId}/opportunity/${quote.opportunityId}/${uploadFileName}`;
      const upload = await storage(serviceRole)
        .company(companyId)
        .upload(purchaseOrderDocumentPath, file);
      if (upload.error) {
        return ctx.error("internal", "Failed to upload file", upload.error);
      }
      const opportunity = await serviceRole
        .from("opportunity")
        .update({ purchaseOrderDocumentPath })
        .eq("id", quote.opportunityId!)
        .eq("companyId", companyId);
      if (opportunity.error) {
        logger.error("Failed to update opportunity", {
          companyId,
          error: opportunity.error
        });
      }
    }

    return { salesOrderId: salesOrderId ?? null };
  }
});

/**
 * The customer rejects a sent quote from its share link.
 *
 * @remarks
 * Only while the quote is Sent: it becomes Lost with the customer's name and
 * email, and the company's digital-quote group is notified.
 */
export const rejectDigitalQuote = defineServiceFn({
  input: z.object({
    quoteId: z.string(),
    rejectedBy: z.string(),
    rejectedByEmail: z.string()
  }),
  permission: "system",

  async run(ctx, { quoteId, rejectedBy, rejectedByEmail }) {
    const quote = await service.sentQuote(ctx, quoteId);
    if (quote instanceof Error) return quote;

    const rejected = await requireAffected(
      ctx.asSystem.supabase
        .from("quote")
        .update({
          status: "Lost",
          digitalQuoteRejectedBy: rejectedBy,
          digitalQuoteRejectedByEmail: rejectedByEmail
        })
        .eq("id", quoteId)
        .eq("companyId", ctx.company.id)
        .select("id")
    );
    if (rejected.error) {
      return ctx.error("internal", "Failed to reject quote", rejected.error);
    }

    await service.notifyDigitalQuoteResponse(ctx, quoteId);
    return { quoteId };
  }
});

// --- Document status ---------------------------------------------------------

/**
 * A status past a document's finalize or confirm gate is checked against the
 * sales rules first: an error-severity rule the document breaks refuses it.
 * Warnings pass (a status change has no acknowledgment step).
 */
const NON_ADVANCING_QUOTE_STATUSES = new Set([
  "Draft",
  "Lost",
  "Cancelled",
  "Expired"
]);
const NON_ADVANCING_SALES_ORDER_STATUSES = new Set([
  "Draft",
  "Needs Approval",
  "Cancelled",
  "Closed"
]);
export const setQuoteStatus = defineServiceFn({
  publish: true,
  title: "Set a quote's status",
  description: `A status past Draft, Lost, Cancelled and Expired is refused when the quote
breaks an error-severity sales rule.`,
  output: rows.quote
    .pick({ quoteId: true, status: true })
    .meta({ table: "quote" }),
  input: z.object({ quoteId: z.string(), status: z.enum(quoteStatusType) }),
  permission: { "sales.quotes": "Edit" },

  async run(ctx, { quoteId, status }) {
    const refused = await refuseUnlessOwned(ctx, "quote", { id: quoteId });
    if (refused) return refused;
    if (!NON_ADVANCING_QUOTE_STATUSES.has(status)) {
      const blocked = await service.advancingStatusRefusal(
        ctx,
        "quote",
        quoteId
      );
      if (blocked) return blocked;
    }
    const update = await service.updateQuoteStatus(ctx.asCaller.supabase, {
      id: quoteId,
      status,
      assignee: undefined,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return ctx.error(
        "internal",
        "Failed to update quote status",
        update.error
      );
    }
    return { quoteId, status };
  }
});

export const updateQuoteDetails = defineServiceFn({
  publish: true,
  title: "Update a quote's details",
  description: `Refused while the quote is locked. A status past Draft, Lost, Cancelled and
Expired is checked against the sales rules as \`quote.setStatus\` does. A new
currency re-reads the exchange rate; a new customer moves the opportunity.`,
  output: rows.quote.pick({ quoteId: true }).meta({ table: "quote" }),
  input: quoteValidator.safeExtend({
    id: z.string(),
    customFields: customFieldValues.optional()
  }),
  permission: { "sales.quotes": "Edit" },

  async run(ctx, { id, customFields, ...quote }) {
    const unlocked = await service.unlockedQuote(ctx, id);
    if (unlocked instanceof CarbonError) return unlocked;
    if (quote.status && !NON_ADVANCING_QUOTE_STATUSES.has(quote.status)) {
      const blocked = await service.advancingStatusRefusal(ctx, "quote", id);
      if (blocked) return blocked;
    }
    const result = await service.updateQuote(ctx.asCaller.supabase, {
      id,
      status: quote.status,
      currencyCode: quote.currencyCode,
      expirationDate: quote.expirationDate || null,
      customerId: quote.customerId,
      customerContactId: quote.customerContactId || null,
      customerLocationId: quote.customerLocationId || null,
      customerEngineeringContactId: quote.customerEngineeringContactId || null,
      customerReference: quote.customerReference || null,
      salesPersonId: quote.salesPersonId || null,
      estimatorId: quote.estimatorId || null,
      locationId: quote.locationId,
      dueDate: quote.dueDate || null,
      digitalQuoteAcceptedBy: quote.digitalQuoteAcceptedBy || null,
      digitalQuoteAcceptedByEmail: quote.digitalQuoteAcceptedByEmail || null,
      notes: quote.notes,
      customFields: customFields as Json | undefined,
      updatedBy: ctx.auditUserId
    });
    if (result.error) {
      return ctx.error("internal", "Failed to update quote", result.error);
    }
    return { quoteId: id };
  }
});

export const setSalesOrderStatus = defineServiceFn({
  publish: true,
  title: "Set a sales order's status",
  description: `Cancelling cancels the order through \`cancelSalesOrder\`: with \`cancelJobIds\`
only those jobs are cancelled (an empty list cancels none), without it every
open job of the order. A status past Draft, Needs Approval, Cancelled and
Closed is refused when the order breaks an error-severity sales rule.
Closing an order clears its assignee.`,
  output: z.union([
    z.object({
      salesOrderId: z.string(),
      status: z.literal("Cancelled"),
      message: z.string()
    }),
    z.object({
      salesOrderId: z.string(),
      status: z.enum([
        "Closed",
        "Completed",
        "Draft",
        "In Progress",
        "Needs Approval",
        "To Invoice",
        "To Ship",
        "To Ship and Invoice"
      ]),
      message: z.string()
    }),
    z.null()
  ]),
  input: z.object({
    salesOrderId: z.string(),
    status: z.enum(salesOrderStatusType),
    cancelJobIds: z.array(z.string()).optional()
  }),
  permission: { "sales.salesOrders": "Edit" },

  async run(ctx, { salesOrderId, status, cancelJobIds }) {
    const refused = await refuseUnlessOwned(ctx, "salesOrder", {
      id: salesOrderId
    });
    if (refused) return refused;

    if (status === "Cancelled") {
      const result = await service.cancelSalesOrder(ctx.asCaller.supabase, {
        id: salesOrderId,
        userId: ctx.auditUserId,
        jobs: cancelJobIds
      });
      if (!result.success) return ctx.error("rule", result.message);
      return { salesOrderId, status, message: result.message };
    }

    if (!NON_ADVANCING_SALES_ORDER_STATUSES.has(status)) {
      const blocked = await service.advancingStatusRefusal(
        ctx,
        "salesOrder",
        salesOrderId
      );
      if (blocked) return blocked;
    }
    const update = await service.updateSalesOrderStatus(ctx.asCaller.supabase, {
      id: salesOrderId,
      status,
      assignee: status === "Closed" ? null : undefined,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return ctx.error(
        "internal",
        "Failed to update sales order status",
        update.error
      );
    }
    return { salesOrderId, status, message: "Updated sales order status" };
  }
});

// --- Sales orders -------------------------------------------------------------

const salesOrderFields = [
  "customerId",
  "currencyCode",
  "customerContactId",
  "customerEngineeringContactId",
  "customerLocationId",
  "customerReference",
  "exchangeRate",
  "expirationDate",
  "locationId",
  "orderDate",
  "salesPersonId",
  "receiptPromisedDate",
  "receiptRequestedDate"
] as const;
/** The sales order fields whose foreign key names the id alone, or that
 *  have none. */
const salesOrderFieldReferences: service.FieldReferences = {
  customerContactId: "customerContact",
  customerEngineeringContactId: "customerContact",
  customerLocationId: "customerLocation",
  locationId: "location",
  salesPersonId: "employee"
};

export const updateSalesOrderField = defineServiceFn({
  publish: true,
  title: "Set one field on one or more sales orders",
  description: `Refused while any of the orders is To Ship and Invoice, To Ship, To
Invoice, Completed, Cancelled or Closed. A new customer on a single
order brings its currency and today's exchange rate; so does a new
currency. The customer cannot be cleared. The requested and promised dates
are the shipment's. An empty value clears any other field. A customer,
contact, location or sales person must be the company's. Refused when none
of the orders is the company's.`,
  output: z.object({
    ids: z.array(z.string())
  }),
  input: service.fieldUpdate(salesOrderFields),
  permission: { "sales.salesOrders": "Edit" },

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const orders = await client
      .from("salesOrder")
      .select("status")
      .in("id", ids)
      .eq("companyId", companyId);
    if (orders.error) {
      return ctx.error("internal", "Failed to load the orders", orders.error);
    }
    if (orders.data.some((order) => isSalesOrderLocked(order.status))) {
      return ctx.error("rule", "Cannot modify a confirmed sales order.");
    }

    const audit = {
      updatedBy: ctx.auditUserId,
      updatedAt: datetime.timestamp()
    };
    const withRate = async (currencyCode: string) => {
      const rate = await getExchangeRate(client, companyId, currencyCode);
      return rate.error
        ? ctx.error("internal", "Failed to get the exchange rate", rate.error)
        : { currencyCode, exchangeRate: rate.data };
    };

    const refused = await service.refuseForeignReference(
      ctx,
      salesOrderFieldReferences,
      field,
      value
    );
    if (refused) return refused;

    let table: "salesOrder" | "salesOrderShipment" = "salesOrder";
    let changes: Record<string, unknown> = { [field]: value || null };
    if (field === "customerId") {
      // The panel's customer field is required, as the column is.
      if (!value) return ctx.error("validation", "Customer is required");
      changes = { customerId: value };
      if (ids.length === 1) {
        const customer = await client
          .from("customer")
          .select("currencyCode")
          .eq("id", value)
          .eq("companyId", companyId)
          .single();
        if (customer.data?.currencyCode) {
          const currency = await withRate(customer.data.currencyCode);
          if (currency instanceof Error) return currency;
          changes = { ...changes, ...currency };
        }
      }
    } else if (field === "currencyCode" && value) {
      const currency = await withRate(value);
      if (currency instanceof Error) return currency;
      changes = currency;
    } else if (
      field === "receiptPromisedDate" ||
      field === "receiptRequestedDate"
    ) {
      table = "salesOrderShipment";
    }

    const update = await client
      .from(table)
      .update(unchecked({ ...changes, ...audit }))
      .in("id", ids)
      .eq("companyId", companyId)
      .select("id");
    return service.updatedDocuments(ctx, update, {
      field,
      documents: "orders"
    });
  }
});

/**
 * Save a sales order's Shipping card: its shipment, and the order's ship-to
 * unless it is a drop shipment. Refused while the order is locked.
 */
export const updateSalesOrderShipping = defineServiceFn({
  input: z.object({
    salesOrderId: z.string(),
    shipping: salesOrderShipmentValidator,
    customFields: z.record(z.string(), z.unknown()).optional()
  }),
  permission: { "sales.salesOrders": "Edit" },

  async run(ctx, { salesOrderId, shipping, customFields }) {
    const order = await ctx.asSystem.supabase
      .from("salesOrder")
      .select("status, customerId")
      .eq("id", salesOrderId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (order.error) {
      return ctx.error("internal", "Failed to load the order", order.error);
    }
    if (!order.data) return ctx.error("notFound", "Sales order not found");
    if (isSalesOrderLocked(order.data.status)) {
      return ctx.error(
        "rule",
        "Cannot modify a locked sales order. Reopen it first."
      );
    }

    // The write below bypasses RLS: every record it points at must be ours.
    const { id: _id, shipToCustomerLocationId, ...shipment } = shipping;
    const refusals = await Promise.all([
      shipment.locationId &&
        refuseUnlessOwned(ctx, "location", { id: shipment.locationId }),
      shipment.shippingMethodId &&
        refuseUnlessOwned(ctx, "shippingMethod", {
          id: shipment.shippingMethodId
        }),
      shipment.customerId &&
        refuseUnlessOwned(ctx, "customer", { id: shipment.customerId }),
      shipment.customerLocationId &&
        refuseUnlessOwned(ctx, "customerLocation", {
          id: shipment.customerLocationId,
          customerId: shipment.customerId ?? ""
        }),
      !shipment.dropShipment &&
        shipToCustomerLocationId &&
        refuseUnlessOwned(ctx, "customerLocation", {
          id: shipToCustomerLocationId,
          customerId: order.data.customerId
        })
    ]);
    const refused = refusals.find((refusal) => refusal);
    if (refused) return refused;

    await service.updateSalesOrderShipping(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      salesOrderId,
      shipping: shipment,
      shipToCustomerLocationId,
      customFields: customFields as Json | undefined
    });
    return { salesOrderId };
  }
});

export const confirmSalesOrder = defineServiceFn({
  publish: true,
  title: "Confirm a sales order",
  description: `In order: the customer must have a reachable contact when the company
requires one; the sales-rule gate re-checks every line (an error, or a
warning not \`acknowledged\`, returns \`violations\` and confirms nothing);
the order's PDF is filed; with \`notification\` Email it is sent to
\`customerContact\` (and \`cc\`). Only then does the order take its status
from its lines, with today as the order date when it had none. MRP then
plans it. A failed PDF or email leaves the order unconfirmed.`,
  output: z.union([
    z.object({
      violations: z.array(
        z.object({
          ruleId: z.string(),
          severity: z.enum(["error", "warn"]),
          message: z.string(),
          lineId: z.string().nullable().optional()
        })
      ),
      ruleNames: z.record(z.string(), z.string())
    }),
    z.object({
      salesOrderId: z.string(),
      status: z.enum([
        "Completed",
        "To Invoice",
        "To Ship",
        "To Ship and Invoice"
      ])
    }),
    z.null()
  ]),
  input: z.object({
    salesOrderId: z.string(),
    acknowledged: z.boolean().default(false),
    ...documentNotification,
    locale: z.string().default("en-US")
  }),
  permission: { "sales.salesOrders": "Create" },

  async run(ctx, input) {
    const { salesOrderId, notification, customerContact } = input;
    const client = ctx.asCaller.supabase;
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const refused = await refuseUnlessOwned(ctx, "salesOrder", {
      id: salesOrderId
    });
    if (refused) return refused;

    if (notification === "Email" && !customerContact) {
      return ctx.error("validation", "Customer contact is required for email");
    }

    if (
      notification === "Email" &&
      customerContact &&
      !(await service.customerContactHasEmail(
        serviceRole,
        customerContact,
        companyId
      ))
    ) {
      return ctx.error(
        "validation",
        "The customer contact has no email address. Pick another contact, or send without email."
      );
    }
    const order = await service.getSalesOrder(serviceRole, salesOrderId);
    if (order.error) {
      return ctx.error("internal", "Failed to get sales order", order.error);
    }

    // Off by default: only for a company that asked for the policy.
    const contactRequired = await checkPartyContactRequirement(
      client,
      companyId,
      { kind: "customer", id: order.data.customerId }
    );
    if (contactRequired) return ctx.error("rule", contactRequired);

    // Before the PDF, so a blocked order does not get one.
    const gate = await service.salesDocumentGate(ctx, {
      documentType: "salesOrder",
      documentId: salesOrderId,
      acknowledged: input.acknowledged
    });
    if (gate.blocked) return gate.blocked;

    const pdf = await service
      .attachSalesOrderPdf(ctx, {
        salesOrderId,
        locale: input.locale
      })
      .catch((err: unknown) =>
        ctx.error("internal", "Failed to generate PDF", err)
      );
    if (pdf instanceof Error) {
      return ctx.error("internal", "Failed to generate PDF", pdf);
    }

    if (notification === "Email") {
      if (!customerContact) {
        return ctx.error("validation", "Customer contact is required");
      }
      const sent = await sendSalesOrderEmail({
        salesOrderId,
        companyId,
        companyGroupId: ctx.company.groupId,
        userId,
        recipient: { customerContactId: customerContact },
        cc: input.cc,
        documentFilePath: pdf.documentFilePath,
        fileName: pdf.fileName,
        serviceRole,
        locales: [input.locale]
      }).catch((err: unknown) => ({
        success: false,
        message: undefined,
        error: err
      }));
      if (!sent.success) {
        return ctx.error("internal", sent.message ?? "Failed to send email");
      }
    }

    const lines = await service.getSalesOrderLines(serviceRole, salesOrderId);
    const { status } = getSalesOrderStatus(lines.data || []);
    const confirmed = await requireAffected(
      client
        .from("salesOrder")
        .update({
          status,
          orderDate:
            order.data.orderDate ??
            datetime
              .today(await getCompanyTimeZone(client, companyId))
              .toString(),
          updatedAt: datetime.timestamp(),
          updatedBy: userId
        })
        .eq("id", salesOrderId)
        .select("id")
    );
    if (confirmed.error) {
      return ctx.error(
        "internal",
        "Failed to confirm sales order",
        confirmed.error
      );
    }

    // Evidence only once the confirm has committed.
    await service.recordSalesRuleOutcome(serviceRole, {
      companyId,
      userId,
      documentType: "salesOrder",
      documentId: salesOrderId,
      outcome: "acknowledged",
      ...gate.check
    });

    await runMRP(serviceRole, ctx.asSystem.pg, {
      type: "salesOrder",
      id: salesOrderId,
      companyId,
      userId
    });

    trackWorkEvent("sales_order_confirmed", {
      companyId,
      userId,
      salesOrderId,
      lineCount: lines.data?.length ?? 0,
      derivedStatus: status,
      emailed: notification === "Email"
    });
    return { salesOrderId, status };
  }
});
export const updateSalesOrderDetails = defineServiceFn({
  publish: true,
  title: "Update a sales order's details",
  description: `Refused while the order is locked. A status past Draft, Needs Approval,
Cancelled and Closed is checked against the sales rules as
\`order.setStatus\` does. A new currency re-reads the exchange rate; a new
customer moves the opportunity.`,
  output: rows.salesOrder
    .pick({ salesOrderId: true })
    .meta({ table: "salesOrder" }),
  input: salesOrderValidator.safeExtend({
    id: z.string(),
    customFields: customFieldValues.optional()
  }),
  permission: { "sales.salesOrders": "Edit" },

  async run(ctx, { id, customFields, ...order }) {
    const locked = await service.unlockedSalesOrder(
      ctx,
      id,
      "Cannot modify a locked sales order. Reopen it first."
    );
    if (locked) return locked;
    if (order.status && !NON_ADVANCING_SALES_ORDER_STATUSES.has(order.status)) {
      const blocked = await service.advancingStatusRefusal(
        ctx,
        "salesOrder",
        id
      );
      if (blocked) return blocked;
    }
    const result = await service.updateSalesOrder(
      ctx.asCaller.supabase,
      {
        id,
        status: order.status,
        currencyCode: order.currencyCode,
        orderDate: order.orderDate,
        customerId: order.customerId,
        customerContactId: order.customerContactId || null,
        customerLocationId: order.customerLocationId || null,
        notes: order.notes,
        customFields: customFields as Json | undefined,
        updatedBy: ctx.auditUserId
      },
      ctx.asSystem.supabase
    );
    if (result.error) {
      return ctx.error("internal", "Failed to update order", result.error);
    }
    return { salesOrderId: id };
  }
});
export const checkSalesOrderLineDeliveryDate = defineServiceFn({
  publish: "read",
  title: "Check whether a sales order line can ship by its promised date",
  description: `Reads the line as the form holds it, before a save, and writes nothing. The
check level comes from the item at the line's location, else the company
(Settings → Sales). Inside the item's cumulative lead time it checks free
stock by week and, at the Capacity level, the shop's schedule. The result
is null when the line is not checked: no item, a Service or Comment line, a
level of None, or a Make to Order line whose job already holds its date.

Returns The check level and, when the line is checked, its status, the
earliest date and the reason.`,
  output: z.object({
    control: z.enum(["Capacity", "Lead Time", "None", "Stock"]),
    result: z
      .object({
        key: z.string(),
        status: z.enum(["Met", "Missed", "Pending"]),
        constraint: z.enum(["Capacity", "Lead Time", "Stock"]).nullable(),
        earliestDate: z.string().nullable(),
        fenceDate: z.string(),
        leadTimeDays: z.number(),
        freeQuantity: z.number().nullable(),
        cause: z.string().nullable()
      })
      .nullable()
  }),
  input: deliveryDateCheckValidator.extend({ salesOrderId: z.string() }),
  permission: { "sales.salesOrders": "View" },

  async run(ctx, input) {
    const refused = await refuseUnlessOwned(ctx, "salesOrder", {
      id: input.salesOrderId
    });
    if (refused) return refused;

    const order = await service.getSalesOrder(
      ctx.asSystem.supabase,
      input.salesOrderId
    );
    if (order.error || !order.data) {
      return ctx.error("notFound", "Failed to load sales order", order.error);
    }

    let quantitySent = 0;
    let hasOpenJob = false;
    if (input.salesOrderLineId) {
      const existing = await service.getSalesOrderLine(
        ctx.asSystem.supabase,
        input.salesOrderLineId
      );
      if (
        existing.error ||
        existing.data.companyId !== ctx.company.id ||
        existing.data.salesOrderId !== input.salesOrderId
      ) {
        return ctx.error(
          "notFound",
          "Failed to load sales order line",
          existing.error
        );
      }
      quantitySent = existing.data.quantitySent ?? 0;
      hasOpenJob = (
        await service.salesOrderLinesWithOpenJobs(ctx, [input.salesOrderLineId])
      ).has(input.salesOrderLineId);
    }

    const key = input.salesOrderLineId ?? "new";
    const locationId = input.locationId || order.data.locationId || null;
    const extraDemand = await service.salesOrderSiblingDemand(ctx, {
      salesOrderId: input.salesOrderId,
      orderStatus: order.data.status,
      orderLocationId: order.data.locationId,
      excludeLineIds: input.salesOrderLineId ? [input.salesOrderLineId] : []
    });
    const { results, controls } = await service.runDeliveryDateCheck(
      ctx,
      [
        {
          key,
          salesOrderLineId: input.salesOrderLineId ?? null,
          salesOrderLineType: input.salesOrderLineType,
          itemId: input.itemId,
          locationId,
          methodType: input.methodType,
          quantity: input.saleQuantity - quantitySent,
          promisedDate: input.promisedDate,
          hasOpenJob
        }
      ],
      { capacity: "run", extraDemand }
    );
    return {
      control: locationId
        ? (controls.get(`${input.itemId}:${locationId}`) ?? "None")
        : "None",
      result: results.get(key) ?? null
    };
  }
});

const salesOrderLineInput = salesOrderLineValidator.safeExtend({
  customFields: customFieldValues.optional(),
  acknowledged: z.boolean().default(false)
});

export const createSalesOrderLine = defineServiceFn({
  publish: true,
  title: "Add a line to a sales order",
  description: `Refused while the order is locked, and for an item a change notice still
holds (an unreleased revision cannot be ordered). A line with an item is
first checked against the sales rules at the order's ship-to: an error,
or a warning not \`acknowledged\`, returns \`violations\` and adds nothing.

The line's tax: a non-taxable item takes none. Without \`taxCodeId\` the
line takes the order's default (the ship-to's or the customer's code); an
empty \`taxCodeId\` keeps \`taxPercent\` with no code.`,
  output: z.union([
    z.object({
      violations: z.array(
        z.object({
          ruleId: z.string(),
          severity: z.enum(["error", "warn"]),
          message: z.string(),
          lineId: z.string().nullable().optional()
        })
      ),
      ruleNames: z.record(z.string(), z.string())
    }),
    z.object({
      salesOrderLineId: z.string()
    }),
    z.null()
  ]),
  input: salesOrderLineInput.safeExtend({
    taxCodeId: z
      .string()
      .optional()
      .describe(
        "The line's tax code. Omit for the order's default; empty for none."
      )
  }),
  permission: { "sales.salesOrders": "Create" },

  async run(ctx, { id: _id, acknowledged, customFields, ...input }) {
    const companyId = ctx.company.id;
    const line = service.withLineTarget(input);
    const locked = await service.unlockedSalesOrder(
      ctx,
      line.salesOrderId,
      "Cannot add lines to a locked sales order. Reopen it first."
    );
    if (locked) return locked;

    // Checked here rather than only in the picker: the API reaches this too.
    if (line.itemId) {
      const unreleased = await getUnreleasedChangeOrderIssue(
        ctx.asSystem.supabase,
        { itemId: line.itemId, companyId }
      );
      if (unreleased) {
        return ctx.error("rule", `${unreleased} It cannot be ordered.`);
      }
    }

    const gate = await service.salesOrderLineGate(ctx, {
      salesOrderId: line.salesOrderId,
      lineId: null,
      itemId: line.itemId,
      quantity: line.saleQuantity,
      acknowledged
    });
    if (gate.blocked) return gate.blocked;

    const tax = await service.resolveSalesLineTax(
      ctx.asCaller.supabase,
      companyId,
      {
        document: "salesOrder",
        documentId: line.salesOrderId,
        lineId: null,
        itemId: line.itemId,
        taxCodeId: line.taxCodeId,
        taxPercent: line.taxPercent
      }
    );
    if (tax.error !== null) return ctx.error("validation", tax.error);

    const deliveryDate = await service.deliveryDateForSave(ctx, {
      salesOrderId: line.salesOrderId,
      lineId: null,
      line
    });
    const created = await service.upsertSalesOrderLine(ctx.asCaller.supabase, {
      ...line,
      ...lineTaxForUpsert(tax.data),
      ...deliveryDate?.columns,
      companyId,
      createdBy: ctx.auditUserId,
      customFields
    });
    if (created.error) {
      return ctx.error(
        "internal",
        "Failed to create sales order line.",
        created.error
      );
    }

    await service.recordSalesLineOutcome(
      ctx,
      {
        documentType: "salesOrder",
        documentId: line.salesOrderId,
        lineId: created.data.id,
        itemId: line.itemId ?? null
      },
      "acknowledged",
      gate.check
    );
    if (deliveryDate) {
      await service.afterDeliveryDateSave(ctx, {
        salesOrderId: line.salesOrderId,
        lineId: created.data.id,
        save: deliveryDate
      });
    }
    return { salesOrderLineId: created.data.id };
  }
});

export const updateSalesOrderLine = defineServiceFn({
  publish: true,
  title: "Change a sales order line",
  description: `Refused while the order is locked. A line with an item is first checked
against the sales rules (see \`createSalesOrderLine\`). A non-taxable item
carries no tax, whatever was sent.`,
  output: z.union([
    z.object({
      violations: z.array(
        z.object({
          ruleId: z.string(),
          severity: z.enum(["error", "warn"]),
          message: z.string(),
          lineId: z.string().nullable().optional()
        })
      ),
      ruleNames: z.record(z.string(), z.string())
    }),
    z.object({
      salesOrderLineId: z.string()
    }),
    z.null()
  ]),
  input: salesOrderLineInput.safeExtend({ id: z.string() }),
  permission: { "sales.salesOrders": "Create" },

  async run(ctx, { id, acknowledged, customFields, ...input }) {
    const line = service.withLineTarget(input);
    // The line must be on the order whose lock state is checked.
    const refused = await refuseUnlessOwned(ctx, "salesOrderLine", {
      id,
      salesOrderId: line.salesOrderId
    });
    if (refused) return refused;
    const locked = await service.unlockedSalesOrder(
      ctx,
      line.salesOrderId,
      "Cannot modify a locked sales order. Reopen it first."
    );
    if (locked) return locked;

    const gate = await service.salesOrderLineGate(ctx, {
      salesOrderId: line.salesOrderId,
      lineId: id,
      itemId: line.itemId,
      quantity: line.saleQuantity,
      acknowledged
    });
    if (gate.blocked) return gate.blocked;

    const tax = await service.resolveSalesLineTax(
      ctx.asCaller.supabase,
      ctx.company.id,
      {
        document: "salesOrder",
        documentId: line.salesOrderId,
        lineId: id,
        itemId: line.itemId,
        taxCodeId: updatedTaxCodeId(line),
        taxPercent: line.taxPercent
      }
    );
    if (tax.error !== null) return ctx.error("validation", tax.error);

    const deliveryDate = await service.deliveryDateForSave(ctx, {
      salesOrderId: line.salesOrderId,
      lineId: id,
      line
    });
    const updated = await service.upsertSalesOrderLine(ctx.asCaller.supabase, {
      id,
      ...line,
      ...lineTaxForUpsert(tax.data),
      ...deliveryDate?.columns,
      updatedBy: ctx.auditUserId,
      customFields
    });
    if (updated.error) {
      return ctx.error(
        "internal",
        "Failed to update sales order line",
        updated.error
      );
    }

    await service.recordSalesLineOutcome(
      ctx,
      {
        documentType: "salesOrder",
        documentId: line.salesOrderId,
        lineId: id,
        itemId: line.itemId ?? null
      },
      "acknowledged",
      gate.check
    );
    if (deliveryDate) {
      await service.afterDeliveryDateSave(ctx, {
        salesOrderId: line.salesOrderId,
        lineId: id,
        save: deliveryDate
      });
    }
    return { salesOrderLineId: id };
  }
});

export const recalculateSalesOrderTaxes = defineServiceFn({
  publish: true,
  title: "Recalculate the tax of every line on a sales order",
  description: `Refused while the order is locked. For use after the order's ship-to or the
customer's tax code changed: each line takes the tax its item gets at the
order's ship-to on the order date. A line is written only when that names a
code or zeroes it (an exempt customer, a non-taxable item); with no code, a
percent typed on the line stands. Comment lines are left alone. The lines
are written in one transaction; \`updated\` counts them.`,
  output: z.object({
    salesOrderId: z.string(),
    updated: z.number()
  }),
  input: z.object({ salesOrderId: z.string() }),
  permission: { "sales.salesOrders": "Edit" },

  async run(ctx, { salesOrderId }) {
    const locked = await service.unlockedSalesOrder(
      ctx,
      salesOrderId,
      "Cannot modify a locked sales order. Reopen it first."
    );
    if (locked) return locked;

    const result = await service.recalculateSalesDocumentTaxes(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        document: "salesOrder",
        documentId: salesOrderId
      }
    );
    if (result.refused) return ctx.error("rule", result.error);
    if (result.error !== null) {
      return ctx.error("internal", "Failed to recalculate taxes", result.error);
    }
    return { salesOrderId, updated: result.data.updated };
  }
});

export const shipSalesOrderLine = defineServiceFn({
  publish: true,
  title: "Create a shipment for one sales order line",
  description: `The line needs a location; the shipment is created there through the
\`create\` server function. A serial job line whose finished units are not
yet in stock there is refused with why.`,
  output: z.object({
    shipmentId: z.string(),
    warnings: z.array(z.string())
  }),
  input: z.object({ salesOrderLineId: z.string() }),
  permission: { "inventory.shipments": "Create" },

  async run(ctx, { salesOrderLineId }) {
    const companyId = ctx.company.id;
    const line = await service.getSalesOrderLine(
      ctx.asSystem.supabase,
      salesOrderLineId
    );
    if (line.error || line.data.companyId !== companyId) {
      return ctx.error(
        "notFound",
        "Failed to get sales order line",
        line.error
      );
    }
    if (!line.data.locationId) {
      return ctx.error(
        "rule",
        "Set a location on this sales order line before creating a shipment"
      );
    }

    const shipment = await invokeCreate(
      { db: ctx.asSystem.pg, companyId, userId: ctx.auditUserId },
      {
        type: "shipmentFromSalesOrderLine",
        locationId: line.data.locationId,
        salesOrderLineId
      }
    );
    if (shipment.error && shipment.error.status < 500) {
      // A refusal (no finished units in stock) is written for the person.
      return serverFnRefusal(ctx, shipment.error);
    }
    if (!shipment.data || shipment.error) {
      return ctx.error("internal", "Failed to create shipment", shipment.error);
    }
    return {
      shipmentId: shipment.data.id,
      warnings: shipment.data.warnings
    };
  }
});

// --- Sales return orders (RMAs) ---------------------------------------------------

const salesReturnOrderFields = [
  "customerId",
  "currencyCode",
  "salesOrderId",
  "customerContactId",
  "customerLocationId",
  "customerReference",
  "expirationDate",
  "locationId",
  "orderDate"
] as const;
/** The return order fields whose foreign key names the id alone. */
const salesReturnOrderFieldReferences: service.FieldReferences = {
  customerId: "customer",
  salesOrderId: "salesOrder",
  customerContactId: "customerContact",
  customerLocationId: "customerLocation",
  locationId: "location"
};

/**
 * Set one field on one or more sales return orders.
 *
 * @remarks
 * Refused when any of them is completed or cancelled. A new customer on a
 * single return order brings its currency and today's exchange rate; so does
 * a new currency (a missing rate refuses rather than writing a stale one). The
 * customer cannot be cleared; an empty value clears any other field. A
 * customer, sales order, contact or location must be the company's. Refused
 * when none of the return orders is the company's.
 */
export const updateSalesReturnOrderField = defineServiceFn({
  input: service.fieldUpdate(salesReturnOrderFields),
  permission: { "sales.returns": "Edit" },

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const orders = await client
      .from("salesReturnOrder")
      .select("status")
      .in("id", ids)
      .eq("companyId", companyId);
    if (orders.error) {
      return ctx.error(
        "internal",
        "Failed to load the return orders",
        orders.error
      );
    }
    if (orders.data.some((order) => isSalesReturnOrderLocked(order.status))) {
      return ctx.error(
        "rule",
        "Cannot modify a completed or cancelled return order."
      );
    }

    const withRate = async (currencyCode: string) => {
      const rate = await getExchangeRate(client, companyId, currencyCode);
      return rate.error
        ? ctx.error("internal", "Failed to get the exchange rate", rate.error)
        : { currencyCode, exchangeRate: rate.data };
    };

    // The panel's customer field is required, as the column is.
    if (field === "customerId" && !value) {
      return ctx.error("validation", "Customer is required");
    }
    const refused = await service.refuseForeignReference(
      ctx,
      salesReturnOrderFieldReferences,
      field,
      value
    );
    if (refused) return refused;

    let changes: Record<string, unknown> = { [field]: value || null };
    if (field === "customerId" && value) {
      changes = { customerId: value };
      if (ids.length === 1) {
        const customer = await client
          .from("customer")
          .select("currencyCode")
          .eq("id", value)
          .eq("companyId", companyId)
          .single();
        if (customer.data?.currencyCode) {
          const currency = await withRate(customer.data.currencyCode);
          if (currency instanceof Error) return currency;
          changes = { ...changes, ...currency };
        }
      }
    } else if (field === "currencyCode" && value) {
      const currency = await withRate(value);
      if (currency instanceof Error) return currency;
      changes = currency;
    }

    const update = await client
      .from("salesReturnOrder")
      .update(
        unchecked({
          ...changes,
          updatedBy: ctx.auditUserId,
          updatedAt: datetime.timestamp()
        })
      )
      .in("id", ids)
      .eq("companyId", companyId)
      .select("id");
    return service.updatedDocuments(ctx, update, {
      field,
      documents: "return orders"
    });
  }
});

export const confirmReturnOrder = defineServiceFn({
  publish: true,
  title: "Confirm a sales return order (RMA)",
  description: `Authorizes the customer to return the goods on its lines: each line's
quantity is checked, under row locks, against what its source document can
still take back, and a line over that refuses the whole confirm. Then the
RMA's PDF is filed on it; when that fails the RMA is still confirmed and
\`warning\` says so. \`locale\` formats the PDF.`,
  output: z.union([
    z.object({
      salesReturnOrderId: z.string(),
      warning: z.string()
    }),
    z.object({
      salesReturnOrderId: z.string(),
      warning: z.null()
    }),
    z.null()
  ]),
  input: z.object({
    salesReturnOrderId: z.string(),
    locale: z.string().default("en-US")
  }),
  permission: { "sales.returns": "Edit" },

  async run(ctx, { salesReturnOrderId: id, locale }) {
    const companyId = ctx.company.id;
    const order = await service.getSalesReturnOrder(ctx.asSystem.supabase, id);
    if (order.error || !order.data) {
      return ctx.error(
        "internal",
        "Failed to load sales return order",
        order.error
      );
    }
    if (order.data.companyId !== companyId) {
      return ctx.error(
        "forbidden",
        "You are not authorized to confirm this return order"
      );
    }

    try {
      await service.confirmSalesReturnOrder(
        ctx.asSystem.pg,
        { id, companyId },
        ctx.auditUserId
      );
    } catch (err) {
      // Its refusals (a quantity over the source's cap) are thrown.
      return ctx.error(
        "rule",
        err instanceof Error ? err.message : "Failed to confirm return order",
        err
      );
    }

    // The RMA is confirmed: a failed PDF does not undo it.
    // Render inside the chain, so a failed render is caught like a failed
    // upload.
    const pdf = await renderSalesReturnOrderPdf(ctx.asCaller.supabase, {
      id,
      companyId,
      companyGroupId: ctx.company.groupId,
      locale
    })
      .then((rendered) =>
        service.attachDocumentPdf(ctx, {
          pdf: rendered,
          identifier: order.data.salesReturnOrderId ?? "",
          folder: `sales-return-order/${id}`,
          sourceDocument: "Sales Return Order",
          sourceDocumentId: id
        })
      )
      .catch((err: unknown) =>
        ctx.error("internal", "Failed to generate PDF", err)
      );
    if (pdf instanceof Error) {
      logger.error("Failed to file the confirmed RMA's PDF", {
        companyId,
        salesReturnOrderId: id,
        error: pdf
      });
      return {
        salesReturnOrderId: id,
        warning: "Return order confirmed, but the PDF could not be generated"
      };
    }
    return { salesReturnOrderId: id, warning: null };
  }
});

export const createReturnOrderLine = defineServiceFn({
  publish: true,
  title: "Add a line to a sales return order (RMA)",
  description: `Only while the RMA is Draft: its quantities are checked against their
sources at Confirm, so a later line would skip that check. A line from a
sales order links the RMA to that order when it has none yet (the first
line's order wins; a link someone set is never replaced).`,
  output: z.object({
    salesReturnOrderLineId: z.string()
  }),
  input: salesReturnOrderLineValidator.extend({
    customFields: customFieldValues.optional()
  }),
  permission: { "sales.returns": "Create" },

  async run(ctx, { id: _id, customFields, ...line }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const orderId = line.salesReturnOrderId;

    const refused = await refuseUnlessOwned(ctx, "salesReturnOrder", {
      id: orderId
    });
    if (refused) return refused;
    const order = await service.getSalesReturnOrder(client, orderId);
    if (isSalesReturnOrderLocked(order.data?.status)) {
      return ctx.error(
        "rule",
        "Cannot add lines to a completed or cancelled return order."
      );
    }
    if (order.data?.status !== "Draft") {
      return ctx.error(
        "rule",
        "Lines can only be added while the return order is Draft"
      );
    }
    const refusedLine = await service.refuseReturnLine(ctx, {
      customerId: order.data.customerId,
      line
    });
    if (refusedLine) return refusedLine;

    const created = await service.upsertSalesReturnOrderLine(client, {
      ...line,
      companyId,
      createdBy: ctx.auditUserId,
      customFields
    });
    if (created.error || !created.data) {
      return ctx.error(
        "internal",
        "Failed to create return order line",
        created.error
      );
    }

    // Best-effort: a failure leaves the manual link available.
    if (!order.data?.salesOrderId && line.salesOrderLineId) {
      const salesOrderLine = await client
        .from("salesOrderLine")
        .select("salesOrderId")
        .eq("id", line.salesOrderLineId)
        .eq("companyId", companyId)
        .maybeSingle();
      if (salesOrderLine.data?.salesOrderId) {
        await client
          .from("salesReturnOrder")
          .update({
            salesOrderId: salesOrderLine.data.salesOrderId,
            updatedBy: ctx.auditUserId
          })
          .eq("id", orderId)
          .eq("companyId", companyId);
      }
    }
    return { salesReturnOrderLineId: created.data.id };
  }
});

export const escalateReturnOrderLine = defineServiceFn({
  publish: true,
  title: "Escalate a sales return order line to a quality Issue",
  description: `Scrap and Rework are quality decisions, so the line gets an Issue for its
received quantity, linked to the line and to its returned entities still
On Hold (expected serials or batches, and those received blind against the
line), and the line records the disposition. Needs a received quantity, an
Issue Type and a location (the RMA's, else the user's). When the line has
an open Issue already, only the disposition changes and that Issue is
returned (\`created\` false), so changing the choice never opens a second
Issue for the same goods. A failure after the Issue is created deletes it
again; a failed disposition write keeps it and \`warning\` says so.`,
  output: z.object({
    issueId: z.string(),
    created: z.boolean(),
    warning: z.string().nullable()
  }),
  input: z.object({
    salesReturnOrderId: z.string(),
    lineId: z.string(),
    disposition: z.enum(["Scrap", "Rework"])
  }),
  permission: { "sales.returns": "Edit", "quality.issues": "Create" },

  async run(ctx, { salesReturnOrderId: id, lineId, disposition }) {
    const client = ctx.asCaller.supabase;
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const [order, line] = await Promise.all([
      service.getSalesReturnOrder(client, id),
      service.getSalesReturnOrderLine(client, lineId)
    ]);
    if (order.error || !order.data) {
      return ctx.error("internal", "Failed to load return order", order.error);
    }
    if (line.error || !line.data) {
      return ctx.error(
        "internal",
        "Failed to load return order line",
        line.error
      );
    }
    if (
      line.data.salesReturnOrderId !== id ||
      order.data.companyId !== companyId
    ) {
      return ctx.error(
        "notFound",
        "This line does not belong to this return order"
      );
    }
    const quantityReceived = Number(line.data.quantityReceived ?? 0);
    if (quantityReceived <= 0) {
      return ctx.error(
        "rule",
        "Cannot set a disposition before any quantity is received"
      );
    }
    const entityIds = await service.returnedOnHoldEntityIds(ctx, {
      id,
      lineId
    });

    const [userDefaults, issueTypes, item, returnReason] = await Promise.all([
      getUserDefaults(client, userId, companyId),
      getIssueTypesList(client, companyId),
      client
        .from("item")
        .select("readableIdWithRevision")
        .eq("id", line.data.itemId)
        .eq("companyId", companyId)
        .single(),
      line.data.returnReasonId
        ? client
            .from("returnReason")
            .select("name")
            .eq("id", line.data.returnReasonId)
            .single()
        : Promise.resolve({ data: null, error: null })
    ]);
    const issueType = issueTypes.data?.[0];
    const locationId =
      order.data.locationId ?? userDefaults.data?.locationId ?? null;
    if (!issueType || !locationId) {
      return ctx.error(
        "rule",
        "Configure at least one Issue Type and a location to escalate this line to an Issue"
      );
    }

    // The disposition select posts on every change: without this, Scrap ->
    // Rework -> Scrap left several open Issues each carrying the full
    // received quantity, written off once per Issue.
    const existingLink = await serviceRole
      .from("nonConformanceSalesReturnOrderLine")
      .select("nonConformanceId, nonConformance(id, nonConformanceId, status)")
      .eq("salesReturnOrderLineId", lineId)
      .eq("companyId", companyId);
    if (existingLink.error) {
      return ctx.error(
        "internal",
        "Failed to check for an existing Issue",
        existingLink.error
      );
    }
    const openLink = existingLink.data.find((row) => {
      const nc = row.nonConformance as { status?: string | null } | null;
      return nc && nc.status !== "Closed";
    });
    if (openLink) {
      await serviceRole
        .from("salesReturnOrderLine")
        .update({
          disposition,
          updatedBy: userId,
          updatedAt: datetime.timestamp()
        })
        .eq("id", lineId)
        .eq("companyId", companyId);
      return {
        issueId: openLink.nonConformanceId,
        created: false,
        warning: null
      };
    }

    const rmaReadableId = order.data.salesReturnOrderId ?? "";
    const itemReadableId =
      item.data?.readableIdWithRevision ?? line.data.itemId;
    const created = await insertIssue(serviceRole, {
      name: [
        "Returned goods",
        rmaReadableId,
        itemReadableId && `— ${itemReadableId}`
      ]
        .filter(Boolean)
        .join(" "),
      description: [
        `Auto-created from sales return order ${rmaReadableId} line ${line.data.lineNumber}.`,
        `Requested disposition: ${disposition}.`,
        returnReason.data?.name
          ? `Return reason: ${returnReason.data.name}.`
          : null
      ]
        .filter(Boolean)
        .join(" "),
      priority: "Medium",
      source: "Internal",
      locationId,
      nonConformanceTypeId: issueType.id,
      openDate: datetime
        .today(await getLocationTimeZone(client, locationId, companyId))
        .toString(),
      quantity: quantityReceived,
      items: [line.data.itemId],
      companyId,
      createdBy: userId
    });
    if (created.error || !created.data) {
      return ctx.error("internal", "Failed to create Issue", created.error);
    }
    const issueId = created.data.id;

    // From here a failure deletes the Issue again: an orphan with no RMA
    // link and a line still Pending is worse than a clean retry.
    const linked = await service.linkIssueToReturnLine(ctx, {
      issueId,
      salesReturnOrderId: id,
      rmaReadableId,
      lineId,
      itemId: line.data.itemId,
      entityIds,
      quantityReceived,
      disposition
    });
    if (linked) {
      await deleteIssue(ctx, issueId);
      return linked;
    }

    const tasks = await invokeCreate(
      { db: ctx.asSystem.pg, companyId, userId },
      { type: "nonConformanceTasks", id: issueId }
    );
    if (tasks.error) {
      await deleteIssue(ctx, issueId);
      return ctx.error("internal", "Failed to create Issue tasks", tasks.error);
    }

    const recorded = await service.setSalesReturnOrderLineDisposition(
      client,
      ctx.asSystem.pg,
      { lineId, companyId, disposition, userId }
    );
    return {
      issueId,
      created: true,
      warning: recorded.error
        ? "Issue created, but failed to update the line's disposition"
        : null
    };
  }
});
export const updateReturnOrderLine = defineServiceFn({
  publish: true,
  title: "Change a sales return order (RMA) line",
  description: `Refused when the RMA is completed or cancelled, and for a line of another
RMA. Once the RMA is confirmed, its quantity, item, unit price, restocking
fee, unit of measure and source links are locked: they were checked
against their sources at Confirm. A field that is sent unchanged, or not
sent, is no change.`,
  output: z.object({
    salesReturnOrderLineId: z.string()
  }),
  input: salesReturnOrderLineValidator.extend({
    id: z.string(),
    customFields: customFieldValues.optional()
  }),
  permission: { "sales.returns": "Edit" },

  async run(ctx, { id: lineId, customFields, ...line }) {
    const client = ctx.asCaller.supabase;
    const orderId = line.salesReturnOrderId;

    const order = await service.getSalesReturnOrder(client, orderId);
    if (isSalesReturnOrderLocked(order.data?.status)) {
      return ctx.error(
        "rule",
        "Cannot modify a completed or cancelled return order."
      );
    }

    const existing = await client
      .from("salesReturnOrderLine")
      .select(
        "salesReturnOrderId, quantity, itemId, unitPrice, restockFeePercent, unitOfMeasureCode, salesOrderLineId, shipmentLineId, salesInvoiceLineId, returnType, customerAssetId, quantityReceived"
      )
      .eq("id", lineId)
      .eq("companyId", ctx.company.id)
      .single();
    if (existing.error || existing.data.salesReturnOrderId !== orderId) {
      return ctx.error(
        "notFound",
        "This line does not belong to this return order"
      );
    }

    // The receipt made a service job of the line's type and asset, so both
    // are fixed once anything is received.
    if (Number(existing.data.quantityReceived) > 0) {
      if (line.returnType && line.returnType !== existing.data.returnType) {
        return ctx.error("rule", "Return type is locked after receipt");
      }
      if (
        line.customerAssetId &&
        line.customerAssetId !== existing.data.customerAssetId
      ) {
        return ctx.error("rule", "Customer asset is locked after receipt");
      }
    }
    if (order.data) {
      const refusedLine = await service.refuseReturnLine(ctx, {
        customerId: order.data.customerId,
        line: {
          ...line,
          returnType: line.returnType ?? existing.data.returnType,
          customerAssetId:
            line.customerAssetId === existing.data.customerAssetId
              ? undefined
              : line.customerAssetId
        }
      });
      if (refusedLine) return refusedLine;
    }

    if (order.data?.status !== "Draft") {
      const current = existing.data;
      const locked: [string, unknown, unknown][] = [
        ["Quantity", Number(line.quantity), Number(current.quantity)],
        ["Item", line.itemId, current.itemId],
        ["Unit price", Number(line.unitPrice), Number(current.unitPrice)],
        [
          "Restocking fee",
          line.restockFeePercent === undefined
            ? undefined
            : Number(line.restockFeePercent),
          Number(current.restockFeePercent)
        ],
        [
          "Unit of measure",
          line.unitOfMeasureCode,
          current.unitOfMeasureCode ?? undefined
        ],
        [
          "Sales order line link",
          line.salesOrderLineId,
          current.salesOrderLineId ?? undefined
        ],
        [
          "Shipment line link",
          line.shipmentLineId,
          current.shipmentLineId ?? undefined
        ],
        [
          "Invoice line link",
          line.salesInvoiceLineId,
          current.salesInvoiceLineId ?? undefined
        ]
      ];
      const changed = locked.find(
        ([, next, now]) => next !== undefined && next !== now
      );
      if (changed) {
        return ctx.error("rule", `${changed[0]} is locked after confirmation`);
      }
    }

    const updated = await service.upsertSalesReturnOrderLine(client, {
      ...line,
      id: lineId,
      updatedBy: ctx.auditUserId,
      customFields
    });
    if (updated.error) {
      return ctx.error(
        "internal",
        "Failed to update return order line",
        updated.error
      );
    }
    return { salesReturnOrderLineId: lineId };
  }
});

export const createReturnOrderLinesFromAssets = defineServiceFn({
  publish: true,
  title: "Add one sales return order (RMA) line per customer asset",
  description: `Only while the RMA is Draft. Each line is one unit of the asset's item and
names the asset. Its return type follows the asset's warranty on the
company's today: Return for Warranty while the labor or parts warranty
runs, else Return for Service. The unit stays the customer's and is never
credited, so the unit price is 0. Refused when an asset is not the RMA
customer's or is on the RMA already. One insert for all the lines.`,
  output: z.object({
    salesReturnOrderLineIds: z.array(z.string())
  }),
  input: salesReturnOrderFromAssetsValidator.extend({
    salesReturnOrderId: z.string().min(1)
  }),
  permission: { "sales.returns": "Create" },

  async run(ctx, { salesReturnOrderId, customerAssetIds }) {
    const refused = await refuseUnlessOwned(ctx, "salesReturnOrder", {
      id: salesReturnOrderId
    });
    if (refused) return refused;
    const today = datetime
      .today(await getCompanyTimeZone(ctx.asSystem.supabase, ctx.company.id))
      .toString();
    return run(ctx, "create-return-order-lines-from-assets", () =>
      service.insertSalesReturnOrderLinesFromAssets(ctx.asSystem.pg, {
        salesReturnOrderId,
        customerAssetIds,
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        today
      })
    );
  }
});

const returnLineInput = z.object({
  salesReturnOrderId: z.string().min(1),
  lineId: z.string().min(1)
});

export const scrapReturnedUnit = defineServiceFn({
  publish: true,
  title: "Scrap the unit of a Return for Service or Return for Warranty line",
  description: `With the customer's consent, or after a no-charge replacement. The line's
disposition becomes Scrap, its serial Scrapped and its customer asset
Returned. The unit was never valued, so nothing posts. Refused before the
line's service job is Completed or Invoiced, and once the unit has shipped
back. The RMA status follows.`,
  output: z.object({
    salesReturnOrderLineId: z.string()
  }),
  input: returnLineInput,
  permission: { "sales.returns": "Edit" },

  async run(ctx, { salesReturnOrderId, lineId }) {
    const refused = await refuseUnlessOwned(ctx, "salesReturnOrder", {
      id: salesReturnOrderId
    });
    if (refused) return refused;
    return run(ctx, "scrap-returned-unit", () =>
      service.scrapServiceReturnLine(ctx.asSystem.pg, {
        salesReturnOrderId,
        lineId,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      })
    );
  }
});

export const replaceReturnedUnit = defineServiceFn({
  publish: true,
  title: "Replace the unit of a Return for Warranty line at no charge",
  description: `For a unit its service job found not repairable: the job must be Completed
with Repairable set to no. Adds a line at unit price 0 that names this RMA
line to the RMA's replacement order while it is Draft, else creates a new
Draft order. When the replacement ships, its cost goes to warranty expense.
The old unit is then scrapped (\`scrapReturnedUnit\`). Returns the sales
order.`,
  output: z.object({
    salesOrderId: z.string()
  }),
  input: returnLineInput,
  permission: { "sales.returns": "Edit", "sales.salesOrders": "Create" },

  async run(ctx, { salesReturnOrderId, lineId }) {
    const refused = await refuseUnlessOwned(ctx, "salesReturnOrder", {
      id: salesReturnOrderId
    });
    if (refused) return refused;
    const client = ctx.asCaller.supabase;
    const [line, job] = await Promise.all([
      client
        .from("salesReturnOrderLine")
        .select("id, returnType, salesReturnOrderId")
        .eq("id", lineId)
        .eq("companyId", ctx.company.id)
        .maybeSingle(),
      client
        .from("serviceJob")
        .select("serviceJobId, status, repairable")
        .eq("salesReturnOrderLineId", lineId)
        .eq("companyId", ctx.company.id)
        .neq("status", "Cancelled")
        .order("createdAt", { ascending: false })
        .limit(1)
        .maybeSingle()
    ]);
    if (line.error || job.error) {
      return ctx.error(
        "internal",
        "Failed to load the return line",
        line.error ?? job.error
      );
    }
    if (!line.data || line.data.salesReturnOrderId !== salesReturnOrderId) {
      return ctx.error(
        "notFound",
        "This line does not belong to this return order"
      );
    }
    if (line.data.returnType !== "Return for Warranty") {
      return ctx.error(
        "rule",
        "Only a Return for Warranty line is replaced at no charge"
      );
    }
    if (job.data?.status !== "Completed" || job.data.repairable !== false) {
      return ctx.error(
        "rule",
        "Complete the service job as not repairable before replacing the unit"
      );
    }

    const replacement = await service.createReplacementSalesOrder(client, {
      salesReturnOrderId,
      companyId: ctx.company.id,
      companyGroupId: ctx.company.groupId,
      userId: ctx.auditUserId,
      lineIds: [lineId]
    });
    if (replacement.error || !replacement.data) {
      return ctx.error(
        "rule",
        replacement.error?.message ?? "Failed to create the replacement"
      );
    }
    await ctx.asSystem.pg
      .transaction()
      .execute((trx) =>
        service.refreshSalesReturnOrderStatus(
          trx,
          salesReturnOrderId,
          ctx.company.id,
          ctx.auditUserId
        )
      );
    return { salesOrderId: replacement.data.id };
  }
});

export const changeReturnLineToService = defineServiceFn({
  publish: true,
  title:
    "Change a Return for Warranty line to Return for Service: the warranty is denied",
  description: `Runs \`post-service-job\` \`set-coverage\` on the line's service job: the job
becomes Billable, and the cost of the parts already issued moves from
warranty expense to the cost of service in one journal. Then the line
becomes Return for Service. Refused before the unit is received (change
the line's return type instead) and once the job is Completed.`,
  output: z.object({
    salesReturnOrderLineId: z.string()
  }),
  input: returnLineInput,
  permission: { "sales.returns": "Edit", "service.jobs": "Edit" },

  async run(ctx, { salesReturnOrderId, lineId }) {
    const refused = await refuseUnlessOwned(ctx, "salesReturnOrder", {
      id: salesReturnOrderId
    });
    if (refused) return refused;
    const args = {
      salesReturnOrderId,
      lineId,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    };
    const job = await run(ctx, "change-return-line-to-service", () =>
      service.warrantyReturnLineJob(ctx.asSystem.pg, args)
    );
    if (job instanceof CarbonError) return job;

    const coverage = await invokePosting(
      ctx,
      "post-service-job",
      {
        action: "set-coverage" as const,
        serviceJobId: job.serviceJobId,
        coverage: "Billable" as const
      },
      postServiceJob
    );
    if (coverage.error) {
      return ctx.error(
        "rule",
        getErrorMessage(coverage.error, "Failed to change the job's coverage")
      );
    }
    return run(ctx, "change-return-line-to-service", () =>
      service.setReturnLineToService(ctx.asSystem.pg, args)
    );
  }
});

// --- Quote methods: materials and operations ---------------------------------

/** Which parts of a method a copy brings. */
const methodParts = z.object({
  billOfMaterial: z.boolean().default(true),
  billOfProcess: z.boolean().default(true),
  parameters: z.boolean().default(true),
  tools: z.boolean().default(true),
  steps: z.boolean().default(true),
  workInstructions: z.boolean().default(true)
});
export const copyItemMethodToQuoteLine = defineServiceFn({
  publish: true,
  title: "Copy an item's method onto a quote line",
  description: `The parts chosen in \`parts\` replace the line's method (with a
configuration, the item's configured method), then the line's quantities
are repriced from it.`,
  output: z.object({
    quoteLineId: z.string()
  }),
  input: z.object({
    quoteId: z.string().min(1),
    quoteLineId: z.string().min(1),
    itemId: z.string(),
    parts: methodParts.default(methodParts.parse({})),
    configuration: z.record(z.string(), z.unknown()).optional()
  }),
  permission: { "sales.quotes": "Edit" },

  async run(ctx, { quoteId, quoteLineId, itemId, parts, configuration }) {
    // The method is written with the service role.
    const refused = await refuseUnlessOwned(ctx, "quoteLine", {
      id: quoteLineId,
      quoteId
    });
    if (refused) return refused;

    const method = await service.upsertQuoteLineMethod(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      {
        itemId,
        quoteId,
        quoteLineId,
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        parts,
        ...(configuration !== undefined ? { configuration } : {})
      }
    );
    if (method.error) {
      return ctx.error(
        "internal",
        "Failed to get quote line method",
        method.error
      );
    }
    const priced = await service.repriceQuoteLine(ctx, {
      quoteId,
      quoteLineId
    });
    if (priced?.error) {
      return ctx.error("internal", "Failed to recalculate quote line prices");
    }
    return { quoteLineId };
  }
});

export const copyQuoteLineMethod = defineServiceFn({
  publish: true,
  title: "Copy another quote line's method onto a quote line",
  description: `\`sourceId\` and \`targetId\` are both \`quoteId:quoteLineId\`. The parts chosen
in \`parts\` are copied, then the target line is repriced with its pricing
rules and configuration prices on top of the copied cost.`,
  output: z.object({
    quoteLineId: z.string()
  }),
  input: z.object({
    sourceId: z.string(),
    targetId: z.string(),
    parts: methodParts.default(methodParts.parse({}))
  }),
  permission: { "sales.quotes": "Edit" },

  async run(ctx, { sourceId, targetId, parts }) {
    const [quoteId, quoteLineId] = targetId.split(":");
    if (!quoteId || !quoteLineId) {
      return ctx.error("validation", "targetId must be quoteId:quoteLineId");
    }
    const refused = await refuseUnlessOwned(ctx, "quoteLine", {
      id: quoteLineId,
      quoteId
    });
    if (refused) return refused;

    const copied = await service.copyQuoteLine(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      {
        type: "quoteLine",
        sourceId,
        targetId,
        ...parts,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      }
    );
    if (copied.error) {
      return ctx.error("internal", "Failed to copy quote line", copied.error);
    }
    const priced = await service.repriceQuoteLine(ctx, {
      quoteId,
      quoteLineId
    });
    if (priced?.error) {
      return ctx.error("internal", "Failed to recalculate quote line prices");
    }
    return { quoteLineId };
  }
});

export const copyItemMethodToQuoteMaterial = defineServiceFn({
  publish: true,
  title: "Copy an item's method onto a quote material's make method",
  description: `\`targetId\` is the material's make method. The parts chosen in \`parts\`
replace it (with a configuration, the item's configured method).`,
  output: z.object({
    quoteMaterialMakeMethodId: z.string()
  }),
  input: z.object({
    sourceId: z.string(),
    targetId: z.string(),
    parts: methodParts.default(methodParts.parse({})),
    configuration: z.record(z.string(), z.unknown()).optional()
  }),
  permission: { "sales.quotes": "Edit" },

  async run(ctx, { sourceId, targetId, parts, configuration }) {
    const method = await service.upsertQuoteMaterialMakeMethod(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      {
        sourceId,
        targetId,
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        parts,
        ...(configuration !== undefined ? { configuration } : {})
      }
    );
    if (method.error) {
      return ctx.error(
        "internal",
        "Failed to insert quote material make method",
        method.error
      );
    }
    return { quoteMaterialMakeMethodId: targetId };
  }
});

const quoteMaterialInput = z.object({
  ...quoteMaterialValidator.shape,
  kit: z.boolean().default(false),
  quoteId: z.string(),
  quoteLineId: z.string(),
  customFields: customFieldValues.optional()
});

export const createQuoteMaterial = defineServiceFn({
  publish: true,
  title: "Add a material to a quote line's method",
  description: `The line, its make method and the operation it is issued to must be this
company's and the line's. A Make to Order material gets the item's method
(when that fails the material is kept and \`warning\` says so). Then the
line is repriced.`,
  output: z.object({
    id: z.string(),
    warning: z.string().nullable()
  }),
  input: quoteMaterialInput.extend({ id: z.string().min(1).optional() }),
  permission: { "sales.quotes": "Create" },

  async run(ctx, { customFields, ...material }) {
    const serviceRole = ctx.asSystem.supabase;
    const { quoteId, quoteLineId } = material;
    const refused = await service.refuseUnlessQuoteMethodRows(ctx, {
      quoteId,
      quoteLineId,
      quoteMakeMethodId: material.quoteMakeMethodId,
      quoteOperationId: material.quoteOperationId
    });
    if (refused) return refused;

    const inserted = await service.upsertQuoteMaterial(serviceRole, {
      ...material,
      companyId: ctx.company.id,
      createdBy: ctx.auditUserId,
      customFields
    });
    if (inserted.error || !inserted.data?.id) {
      return ctx.error(
        "internal",
        "Failed to insert quote material",
        inserted.error
      );
    }
    const id = inserted.data.id;

    let warning: string | null = null;
    if (material.methodType === "Make to Order") {
      const withMethod = await serviceRole
        .from("quoteMaterialWithMakeMethodId")
        .select("*")
        .eq("id", id)
        .eq("companyId", ctx.company.id)
        .single();
      if (withMethod.error) {
        return ctx.error(
          "internal",
          "Failed to get material make method",
          withMethod.error
        );
      }
      const method = await service.upsertQuoteMaterialMakeMethod(
        serviceRole,
        ctx.asSystem.pg,
        {
          sourceId: material.itemId,
          targetId: withMethod.data.quoteMaterialMakeMethodId!,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }
      );
      if (method.error) {
        warning = "Failed to insert quote material make method";
      }
    }

    // A failed method skipped the reprice, as it always has.
    if (!warning) await service.repriceQuoteLine(ctx, { quoteId, quoteLineId });
    return { id, warning };
  }
});

export const updateQuoteMaterial = defineServiceFn({
  publish: true,
  title: "Change a material on a quote line's method",
  description: `The material, its line and the operation it is issued to must be this
company's and the line's. A material never moves to another line. Then the
line is repriced.`,
  output: rows.quoteMaterial
    .pick({ id: true, methodType: true })
    .meta({ table: "quoteMaterial" }),
  input: quoteMaterialInput,
  permission: { "sales.quotes": "Create" },

  async run(ctx, { customFields, ...material }) {
    const { quoteId, quoteLineId } = material;
    const refused =
      (await refuseUnlessOwned(ctx, "quoteMaterial", {
        id: material.id,
        quoteLineId
      })) ??
      (await service.refuseUnlessQuoteMethodRows(ctx, {
        quoteId,
        quoteLineId,
        quoteOperationId: material.quoteOperationId
      }));
    if (refused) return refused;

    const updated = await service.upsertQuoteMaterial(ctx.asSystem.supabase, {
      ...material,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId,
      customFields
    });
    if (updated.error || !updated.data?.id) {
      return ctx.error(
        "internal",
        "Failed to update quote material",
        updated.error
      );
    }
    await service.repriceQuoteLine(ctx, { quoteId, quoteLineId });
    return { id: updated.data.id, methodType: updated.data.methodType };
  }
});

export const deleteQuoteMaterialAndReprice = defineServiceFn({
  publish: "destructive",
  title: "Remove a material from a quote line's method, then reprice the line",
  output: rows.quoteMaterial
    .pick({ id: true })
    .meta({ table: "quoteMaterial" }),
  input: z.object({
    quoteId: z.string(),
    quoteLineId: z.string(),
    id: z.string()
  }),
  permission: { "sales.quotes": "Full" },

  async run(ctx, { quoteId, quoteLineId, id }) {
    const refused =
      (await refuseUnlessOwned(ctx, "quoteLine", {
        id: quoteLineId,
        quoteId
      })) ??
      (await refuseUnlessOwned(ctx, "quoteMaterial", { id, quoteLineId }));
    if (refused) return refused;

    const deleted = await service.deleteQuoteMaterial(
      ctx.asCaller.supabase,
      id
    );
    if (deleted.error) {
      return ctx.error(
        "internal",
        "Failed to delete quote material",
        deleted.error
      );
    }
    await service.repriceQuoteLine(ctx, { quoteId, quoteLineId });
    return { id };
  }
});

/**
 * Remove several materials from a quote line's method, then reprice the line
 * once.
 *
 * @remarks
 * The bill of material's Delete Selected. The line must be this company's;
 * only materials of that line are deleted.
 */
export const deleteQuoteMaterialsAndReprice = defineServiceFn({
  input: z.object({
    quoteId: z.string(),
    quoteLineId: z.string(),
    ids: z.array(z.string()).min(1)
  }),
  permission: { "sales.quotes": "Full" },

  async run(ctx, { quoteId, quoteLineId, ids }) {
    const refused = await refuseUnlessOwned(ctx, "quoteLine", {
      id: quoteLineId,
      quoteId
    });
    if (refused) return refused;

    const deleted = await ctx.asCaller.supabase
      .from("quoteMaterial")
      .delete()
      .in("id", ids)
      .eq("quoteLineId", quoteLineId)
      .eq("companyId", ctx.company.id);
    if (deleted.error) {
      return ctx.error(
        "internal",
        "Failed to delete quote materials",
        deleted.error
      );
    }
    await service.repriceQuoteLine(ctx, { quoteId, quoteLineId });
    return { ids };
  }
});
// The bill of process form requires times, units and rates; the API fills a
// new operation's from its work center or process, and an update leaves out
// what it was not sent.
const quoteOperationFields = baseQuoteOperationValidator.extend({
  quoteId: z.string(),
  quoteLineId: z.string(),
  customFields: customFieldValues.optional()
});
const quoteOperationInput = quoteOperationFields.refine(
  ...inspectionPlanRequired
);
// A new operation's id is optional: the table makes one.
const newQuoteOperationInput = quoteOperationFields
  .extend({ id: z.string().min(1).optional() })
  .refine(...inspectionPlanRequired);

export const createQuoteOperation = defineServiceFn({
  publish: true,
  title: "Add an operation to a quote line's method, then reprice the line",
  description: `The line and its make method must be this company's and the line's. Times,
units and rates left out are filled as the bill of process form fills them:
from the work center, else the process's default standard factor and the
average of its active work centers, with times 0; an outside operation's
minimum cost and lead time come from its supplier process.`,
  output: rows.quoteOperation
    .pick({ id: true })
    .meta({ table: "quoteOperation" }),
  input: newQuoteOperationInput,
  permission: { "sales.quotes": "Create" },

  async run(ctx, { customFields, ...input }) {
    const operation = await withOperationStandards(ctx, input);
    if (operation instanceof CarbonError) return operation;
    const { quoteId, quoteLineId } = operation;
    const refused = await service.refuseUnlessQuoteMethodRows(ctx, {
      quoteId,
      quoteLineId,
      quoteMakeMethodId: operation.quoteMakeMethodId
    });
    if (refused) return refused;

    const inserted = await service.upsertQuoteOperation(ctx.asCaller.supabase, {
      ...operation,
      companyId: ctx.company.id,
      createdBy: ctx.auditUserId,
      customFields
    });
    const row = unwrap(ctx, inserted);
    if (row instanceof CarbonError) return row;
    if (!row) return ctx.error("internal", "Failed to insert quote operation");
    await service.repriceQuoteLine(ctx, { quoteId, quoteLineId });
    return { id: row.id };
  }
});

export const updateQuoteOperation = defineServiceFn({
  publish: true,
  title: "Change an operation on a quote line's method, then reprice the line",
  description: "A field left out keeps its value.",
  output: rows.quoteOperation
    .pick({ id: true })
    .meta({ table: "quoteOperation" }),
  input: quoteOperationInput,
  permission: { "sales.quotes": "Create" },

  async run(ctx, { customFields, ...operation }) {
    const { quoteId, quoteLineId } = operation;
    const refused =
      (await refuseUnlessOwned(ctx, "quoteLine", {
        id: quoteLineId,
        quoteId
      })) ??
      (await refuseUnlessOwned(ctx, "quoteOperation", {
        id: operation.id,
        quoteLineId
      }));
    if (refused) return refused;

    const updated = await service.upsertQuoteOperation(ctx.asCaller.supabase, {
      ...operation,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId,
      // Left out, the custom fields are kept (sanitize writes undefined as null).
      ...(customFields !== undefined && { customFields })
    });
    if (updated.error || !updated.data?.id) {
      return ctx.error(
        "internal",
        "Failed to update quote operation",
        updated.error
      );
    }
    await service.repriceQuoteLine(ctx, { quoteId, quoteLineId });
    return { id: updated.data.id };
  }
});

export const setQuoteOperationWorkInstruction = defineServiceFn({
  publish: true,
  title: "Set the work instruction of a quote operation",
  description: `Replaces the operation's work instruction; the rest of the operation and
the line's price are unchanged.`,
  output: rows.quoteOperation
    .pick({ id: true })
    .meta({ table: "quoteOperation" }),
  input: z.object({
    id: z.string().min(1).describe("The quote operation's id."),
    text: z
      .string()
      .describe(
        "The work instruction as Markdown: headings, **bold**, _italic_, lists, links, quotes and code. Empty text clears it."
      )
  }),
  permission: { "sales.quotes": "Edit" },

  async run(ctx, { id, text }) {
    return setOperationWorkInstruction(ctx, "quoteOperation", id, text);
  }
});

export const deleteQuoteOperationAndReprice = defineServiceFn({
  publish: "destructive",
  title:
    "Remove an operation from a quote line's method, then reprice its line",
  output: rows.quoteOperation
    .pick({ id: true })
    .meta({ table: "quoteOperation" }),
  input: z.object({ id: z.string() }),
  permission: { "sales.quotes": "Full" },

  async run(ctx, { id }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const operation = await client
      .from("quoteOperation")
      .select("quoteId, quoteLineId")
      .eq("id", id)
      .eq("companyId", companyId)
      .single();

    const deleted = await requireAffected(
      client
        .from("quoteOperation")
        .delete()
        .eq("id", id)
        .eq("companyId", companyId)
        .select("id")
    );
    if (deleted.error) {
      return ctx.error(
        "internal",
        "Failed to delete quote operation",
        deleted.error
      );
    }
    if (operation.data) await service.repriceQuoteLine(ctx, operation.data);
    return { id };
  }
});

/**
 * Remove several operations from one quote line's method, then reprice the
 * line once.
 *
 * @remarks
 * The bill of process's Delete Selected. Every operation must belong to the
 * same quote line.
 */
export const deleteQuoteOperationsAndReprice = defineServiceFn({
  input: z.object({ ids: z.array(z.string()).min(1) }),
  permission: { "sales.quotes": "Full" },

  async run(ctx, { ids }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const operations = await client
      .from("quoteOperation")
      .select("quoteId, quoteLineId")
      .in("id", ids)
      .eq("companyId", companyId);
    if (operations.error) {
      return ctx.error(
        "internal",
        "Failed to load the quote operations",
        operations.error
      );
    }
    const lines = new Map(
      operations.data.map((op) => [op.quoteLineId, op.quoteId])
    );
    if (lines.size !== 1) {
      return ctx.error(
        "validation",
        "The operations must belong to one quote line"
      );
    }
    const [[quoteLineId, quoteId]] = lines;

    const deleted = await client
      .from("quoteOperation")
      .delete()
      .in("id", ids)
      .eq("quoteLineId", quoteLineId)
      .eq("companyId", companyId);
    if (deleted.error) {
      return ctx.error(
        "internal",
        "Failed to delete quote operations",
        deleted.error
      );
    }
    await service.repriceQuoteLine(ctx, { quoteId, quoteLineId });
    return { ids };
  }
});

export const createContract = defineServiceFn({
  publish: true,
  title: "Create a Draft contract",
  description: `The contract type, when not sent, is suggested from the customer's other
contracts. The bill-to, invoice contact and address, ship-to and payment
terms the input leaves out come from the customer's invoicing and shipping
defaults. The exchange rate is today's for the currency. The contract is
then set up from its products step.`,
  output: z.object({
    id: z.string()
  }),
  input: customerContractValidator.safeExtend({
    customFields: customFieldValues.optional()
  }),
  permission: { "sales.serviceContracts": "Create" },

  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const {
      id: _id,
      customerContractId: _customerContractId,
      customFields,
      ...posted
    } = input;

    // A project contract runs over its period of performance: no duration (so
    // no term months), and the billing terms its basis fixes. Only the billing
    // frequency is the user's.
    const data =
      posted.billingBasis === "Project"
        ? {
            ...posted,
            ...projectContractTermDefaults,
            billingFrequency:
              posted.billingFrequency ??
              projectContractTermDefaults.billingFrequency,
            duration: undefined,
            renewalUplift: 0
          }
        : posted;

    // Spec decision 17: suggested from the customer's previous contracts, and
    // editable afterwards. A type the input set is kept.
    let contractType = data.contractType;
    if (!contractType) {
      const previous = await service.getCustomerContractStatuses(
        client,
        companyId,
        data.customerId
      );
      if (previous.error) {
        return ctx.error(
          "internal",
          "Failed to read the customer's contracts",
          previous.error
        );
      }
      contractType = suggestContractType(previous.data ?? []);
    }

    const defaults = await service.contractInvoicingDefaults(
      client,
      companyId,
      data.customerId
    );
    const sequence = await getNextSequenceNumber(
      client,
      "customerContract",
      companyId
    );
    if (sequence.error || !sequence.data) {
      return ctx.error(
        "internal",
        "Failed to get the next contract number",
        sequence.error
      );
    }
    // Looked up, never assumed 1.
    const exchangeRate = await getExchangeRate(
      client,
      companyId,
      data.currencyCode
    );
    if (exchangeRate.error || !exchangeRate.data) {
      return ctx.error(
        "internal",
        "Failed to get the exchange rate",
        exchangeRate.error
      );
    }

    const contract = await service.insertContract(client, {
      ...data,
      invoiceCustomerId: data.invoiceCustomerId ?? defaults.invoiceCustomerId,
      invoiceCustomerContactId:
        data.invoiceCustomerContactId ?? defaults.invoiceCustomerContactId,
      invoiceCustomerLocationId:
        data.invoiceCustomerLocationId ?? defaults.invoiceCustomerLocationId,
      shipToCustomerLocationId:
        data.shipToCustomerLocationId ?? defaults.shipToCustomerLocationId,
      paymentTermId: data.paymentTermId ?? defaults.paymentTermId,
      exchangeRate: Number(exchangeRate.data),
      contractType,
      customerContractId: sequence.data,
      companyId,
      createdBy: ctx.auditUserId,
      customFields
    });
    if (contract.error || !contract.data) {
      return ctx.error("internal", "Failed to create contract", contract.error);
    }
    return { id: contract.data.id };
  }
});

/**
 * Create a Draft contract from a sales order's Service lines.
 *
 * @remarks
 * The order keeps the lines, marked invoiced, so the contract bills them
 * instead. Needs Service Contracts Create as well as Sales Orders Edit.
 */
export const createContractFromSalesOrder = defineServiceFn({
  input: contractFromSalesOrderValidator,
  permission: createContractFromSalesOrderPermission,

  async run(ctx, input) {
    try {
      const id = await service.createContractFromSalesOrder(ctx.asSystem.pg, {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        asOf: await service.companyToday(ctx),
        input
      });
      return { id };
    } catch (err) {
      return ctx.error(
        "rule",
        getErrorMessage(err, "Failed to create contract"),
        err
      );
    }
  }
});

export const updateContractTerms = defineServiceFn({
  publish: true,
  title: "Save a Draft contract's terms from its setup",
  description: `Refused once the contract is not a Draft. A new customer brings its own
bill-to, invoice contact and address, ship-to and payment terms; a new
currency brings today's exchange rate. Custom fields the input leaves out
are kept.`,
  output: rows.terms.pick({ id: true }).meta({ table: "terms" }),
  input: customerContractValidator.safeExtend({
    id: z.string(),
    customFields: customFieldValues.optional()
  }),
  permission: { "sales.serviceContracts": "Edit" },

  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const {
      id,
      customerContractId: _customerContractId,
      customFields,
      ...data
    } = input;

    const current = await service.getContract(client, id, companyId);
    if (current.error || current.data?.companyId !== companyId) {
      return ctx.error("notFound", "Contract not found", current.error);
    }

    const invoicing = await service.contractCustomerChange(client, companyId, {
      from: current.data.customerId,
      to: data.customerId
    });

    let exchangeRate: number | undefined;
    if (data.currencyCode !== current.data.currencyCode) {
      const rate = await getExchangeRate(client, companyId, data.currencyCode);
      if (rate.error || !rate.data) {
        return ctx.error(
          "internal",
          "Failed to get the exchange rate",
          rate.error
        );
      }
      exchangeRate = Number(rate.data);
    }

    // Refuses a contract that is no longer a Draft.
    const update = await service.updateContract(client, {
      ...data,
      ...(invoicing ?? {}),
      ...(exchangeRate !== undefined ? { exchangeRate } : {}),
      id,
      updatedBy: ctx.auditUserId,
      customFields: {
        ...((current.data.customFields ?? {}) as Record<string, unknown>),
        ...customFields
      } as Json
    });
    if (update.error) {
      return ctx.error(
        "rule",
        update.error.message || "Failed to update contract",
        update.error
      );
    }
    return { id };
  }
});

/** The terms one contract field can change from its properties panel. */
const contractTermFields = [
  "name",
  "customerId",
  "invoiceCustomerId",
  "invoiceCustomerContactId",
  "invoiceCustomerLocationId",
  "shipToCustomerLocationId",
  "salesPersonId",
  "projectId",
  "customerReference",
  "closeDate",
  "startDate",
  "duration",
  "endDate",
  "renewal",
  "renewalUplift",
  "billingFrequency",
  "billingAlignment",
  "billingTiming",
  "firstInvoiceDate",
  "billedThrough",
  "recognizeRevenueFrom",
  "paymentTermId",
  "currencyCode",
  "notes"
] as const;

export const setContractTerm = defineServiceFn({
  publish: true,
  title: "Set one term of a contract",
  description: `A Draft's terms are checked as a whole (an end date on or after the start,
a custom duration needs an end date), so the stored terms are read, the
one field is swapped in and the whole set is validated and saved. A new
customer brings its own invoicing defaults; a new bill-to clears the
invoice contact and address; an end date makes the term custom; a new
currency brings today's rate. \`notes\` is plain text. An Active contract
changes its terms with Amend: only its notes are set here.`,
  output: rows.terms.pick({ id: true }).meta({ table: "terms" }),
  input: z.object({
    id: z.string(),
    field: z.enum(contractTermFields),
    value: z.string().nullish()
  }),
  permission: { "sales.serviceContracts": "Edit" },

  async run(ctx, { id, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const current = await service.getContract(client, id, companyId);
    if (current.error || current.data?.companyId !== companyId) {
      logger.error("contract not found for update", {
        companyId,
        id,
        error: current.error
      });
      return ctx.error("notFound", "Contract not found");
    }
    const contract = current.data;
    // Notes are a plain textarea read back with `TiptapText(…).toString()`,
    // so they are stored as typed: Markdown would not survive the round trip.
    const notesDoc = value
      ? TiptapText(value, { format: "text" }).toDocument()
      : null;

    if (contract.status !== "Draft") {
      if (field !== "notes") {
        return ctx.error(
          "rule",
          "Only a Draft contract's terms can be edited — use Amend"
        );
      }
      // Notes are not a term: they stay editable after Confirm.
      const update = await service.updateContractNotes(client, {
        id,
        companyId,
        notes: notesDoc,
        updatedBy: userId
      });
      if (update.error) {
        return ctx.error(
          "rule",
          update.error.message || "Failed to update notes",
          update.error
        );
      }
      return { id };
    }

    const terms: Record<(typeof contractTermFields)[number], unknown> = {
      name: contract.name,
      customerId: contract.customerId,
      invoiceCustomerId: contract.invoiceCustomerId,
      invoiceCustomerContactId: contract.invoiceCustomerContactId,
      invoiceCustomerLocationId: contract.invoiceCustomerLocationId,
      shipToCustomerLocationId: contract.shipToCustomerLocationId,
      salesPersonId: contract.salesPersonId,
      projectId: contract.projectId,
      customerReference: contract.customerReference,
      closeDate: contract.closeDate,
      startDate: contract.startDate,
      duration: contractDurationOf({
        endDate: contract.endDate,
        termMonths: contract.termMonths
      }),
      endDate: contract.endDate,
      renewal: contract.renewal,
      // Stored as a fraction; the terms speak percent points.
      renewalUplift: round(Number(contract.renewalUplift ?? 0) * 100),
      billingFrequency: contract.billingFrequency,
      billingAlignment: contract.billingAlignment,
      billingTiming: contract.billingTiming,
      firstInvoiceDate: contract.firstInvoiceDate,
      billedThrough: contract.billedThrough,
      recognizeRevenueFrom: contract.recognizeRevenueFrom,
      paymentTermId: contract.paymentTermId,
      currencyCode: contract.currencyCode,
      // The stored document, re-encoded so the validator keeps it as is.
      notes: contract.notes ? JSON.stringify(contract.notes) : null
    };
    terms[field] =
      field === "notes"
        ? notesDoc
          ? JSON.stringify(notesDoc)
          : null
        : value || null;
    if (field === "endDate") terms.duration = "custom";
    if (field === "customerId") {
      const invoicing = await service.contractCustomerChange(
        client,
        companyId,
        {
          from: contract.customerId,
          to: value ?? null
        }
      );
      if (invoicing) Object.assign(terms, invoicing);
    }
    if (field === "invoiceCustomerId" && value !== contract.invoiceCustomerId) {
      terms.invoiceCustomerContactId = null;
      terms.invoiceCustomerLocationId = null;
    }

    // The same form the new contract form posts, so the same coercion runs.
    const merged = new FormData();
    for (const key of contractTermFields) {
      const term = terms[key];
      if (term !== null && term !== undefined && term !== "") {
        merged.append(key, String(term));
      }
    }
    // Not a term, but the terms service writes it: carried so saving a term
    // never resets the contract to the company's invoicing setting.
    if (contract.invoiceAutomation) {
      merged.append("invoiceAutomation", contract.invoiceAutomation);
    }
    // Not a term either, and never edited here: carried so the validator
    // applies the rules of this contract's basis.
    if (contract.billingBasis) {
      merged.append("billingBasis", contract.billingBasis);
    }
    if (field === "currencyCode" && value && value !== contract.currencyCode) {
      const rate = await getExchangeRate(client, companyId, value);
      if (rate.error) {
        return ctx.error(
          "internal",
          "Failed to get the exchange rate",
          rate.error
        );
      }
      merged.append("exchangeRate", String(rate.data));
    }

    const validation = await validator(customerContractValidator).validate(
      merged
    );
    if (validation.error) {
      return ctx.error(
        "validation",
        Object.values(validation.error.fieldErrors)[0] ??
          "These terms are not valid"
      );
    }
    const {
      id: _id,
      customerContractId: _customerContractId,
      ...data
    } = validation.data;

    const update = await service.updateContract(client, {
      ...data,
      // Not a term: an omitted type is kept.
      contractType: undefined,
      id,
      updatedBy: userId,
      customFields: contract.customFields ?? undefined
    });
    if (update.error) {
      logger.error("contract term update failed", {
        companyId,
        id,
        field,
        error: update.error
      });
      return ctx.error(
        "rule",
        update.error.message || "Failed to update contract",
        update.error
      );
    }
    return { id };
  }
});

export const setContractType = defineServiceFn({
  publish: true,
  title: "Set a contract's type",
  description: "Stays editable while the contract is Active.",
  output: z.object({
    id: z.string()
  }),
  input: z.object({
    id: z.string(),
    contractType: z.enum(customerContractTypes)
  }),
  permission: { "sales.serviceContracts": "Edit" },

  async run(ctx, { id, contractType }) {
    const update = await service.updateContractType(ctx.asCaller.supabase, {
      id,
      companyId: ctx.company.id,
      contractType,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return ctx.error(
        "rule",
        update.error.message || "Failed to update contract type",
        update.error
      );
    }
    return { id };
  }
});

export const setContractInvoiceAutomation = defineServiceFn({
  publish: true,
  title: "Set how a contract's invoices are posted and sent",
  description: `Null is the company's setting. Stripe needs Stripe connected. On a
confirmed contract, a mode that posts (anything but Draft Only, the
company's setting included) needs the invoicing create permission as well,
as confirming does. Post and Email needs an invoice contact email.`,
  output: z.object({
    id: z.string()
  }),
  input: z.object({
    id: z.string(),
    invoiceAutomation: z.enum(inheritableInvoiceAutomations).nullable()
  }),
  permission: { "sales.serviceContracts": "Edit" },

  async run(ctx, { id, invoiceAutomation }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    if (
      invoiceAutomation === "Post and Send via Stripe" &&
      !(await getStripeConnectAccountId(ctx.asSystem.supabase, companyId))
    ) {
      return ctx.error("rule", "Connect Stripe in Integrations first");
    }

    if (invoiceAutomation !== "Draft Only") {
      const current = await service.getContract(client, id, companyId);
      if (current.error || current.data?.companyId !== companyId) {
        return ctx.error("notFound", "Contract not found");
      }
      if (current.data.status !== "Draft") {
        // An unreadable company setting is treated as posting.
        const effective =
          invoiceAutomation ??
          (await getCompanySettings(client, companyId)).data?.invoiceAutomation;
        if (
          effective !== "Draft Only" &&
          !ctx.can({
            "sales.serviceContracts": "Edit",
            "invoicing.salesInvoices": "Create"
          })
        ) {
          return service.forbidden(ctx);
        }
      }
    }

    const update = await service.updateContractInvoiceAutomation(client, {
      id,
      companyId,
      invoiceAutomation,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return ctx.error(
        "rule",
        update.error.message || "Failed to update invoicing",
        update.error
      );
    }
    return { id };
  }
});

export const confirmContract = defineServiceFn({
  publish: true,
  title: "Confirm a Draft contract",
  description: `A contract whose invoices post on their own (any mode but Draft Only)
needs the invoicing create permission as well. Under Post and Send via
Stripe a billing customer with no Stripe customer is linked first, as
\`stripeCustomerAction\` says. The \`post-customer-contract\` server function
then checks the lines, fixes the invoice schedule and revenue plan and
makes the contract Active.`,
  output: z.object({
    id: z.string()
  }),
  input: z.object({
    id: z.string(),
    stripeCustomerAction: z.enum(stripeCustomerActions).optional(),
    stripeCustomerId: z.string().optional(),
    stripeContactEmail: z.string().email().optional()
  }),
  permission: { "sales.serviceContracts": "Edit" },

  async run(ctx, { id, stripeCustomerAction, ...stripe }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const contract = await service.getContract(client, id, companyId);
    if (contract.error || contract.data?.companyId !== companyId) {
      return ctx.error("notFound", "Contract not found", contract.error);
    }
    if (contract.data.status !== "Draft") {
      return ctx.error("conflict", "Only a Draft contract can be confirmed");
    }
    const mode = contract.data.effectiveInvoiceAutomation;
    if (
      mode !== "Draft Only" &&
      !ctx.can({
        "sales.serviceContracts": "Edit",
        "invoicing.salesInvoices": "Create"
      })
    ) {
      return service.forbidden(ctx);
    }

    // The server function re-checks the mapping inside its transaction.
    const billingCustomerId =
      contract.data.invoiceCustomerId ?? contract.data.customerId;
    if (
      mode === "Post and Send via Stripe" &&
      stripeCustomerAction &&
      billingCustomerId
    ) {
      let message: string | null = null;
      try {
        const linked = await linkStripeCustomerForBilling({
          serviceRole: ctx.asSystem.supabase,
          db: ctx.asSystem.pg,
          companyId,
          userId: ctx.auditUserId,
          billingCustomerId,
          customerContactId: contract.data.invoiceCustomerContactId,
          action: stripeCustomerAction,
          stripeCustomerId: stripe.stripeCustomerId,
          contactEmail: stripe.stripeContactEmail
        });
        if (!linked.ok) message = linked.message;
      } catch (err) {
        logger.error("Failed to link the Stripe customer", {
          companyId,
          customerContractId: id,
          billingCustomerId,
          error: err
        });
        message = getErrorMessage(
          err,
          "the Stripe customer could not be linked"
        );
      }
      if (message) {
        return ctx.error("rule", `Contract not confirmed — ${message}`);
      }
    }

    const result = await service.postContract(ctx, {
      type: "confirm",
      customerContractId: id,
      asOf: await service.companyToday(ctx)
    });
    if (result.error) {
      return ctx.error(
        "rule",
        getErrorMessage(result.error, "Failed to confirm the contract"),
        result.error
      );
    }
    return { id };
  }
});

const contractAmendment = customerContractAmendmentValidator.extend({
  changes: z
    .array(contractAmendmentChangeValidator)
    .min(1, { message: "Change at least one line" })
});

export const previewContractAmendment = defineServiceFn({
  publish: true,
  title: "Preview an amendment to an Active contract",
  description: `Runs the amendment the way \`sales.contract.amend\` would and rolls it
back: the adjustments, the next two invoices and the suggested contract
type.`,
  output: z.object({
    effectiveDate: z.string(),
    adjustments: z.array(
      z.object({
        lineId: z.string(),
        periodStart: z.string(),
        periodEnd: z.string(),
        units: z.number(),
        unitPrice: z.number(),
        amount: z.number(),
        isAdjustment: z.boolean()
      })
    ),
    nextInvoices: z.array(
      z.object({
        invoiceDate: z.string(),
        total: z.number(),
        rows: z.array(
          z.object({
            lineId: z.string(),
            periodStart: z.string(),
            periodEnd: z.string(),
            units: z.number(),
            unitPrice: z.number(),
            amount: z.number(),
            isAdjustment: z.boolean()
          })
        )
      })
    ),
    suggestedType: z.enum([
      "Contraction",
      "Existing",
      "Expansion",
      "New Sales",
      "Reactivation"
    ]),
    resetsEditedInvoices: z.number()
  }),
  input: contractAmendment.omit({ reason: true, contractType: true }),
  permission: { "sales.serviceContracts": "Edit" },

  async run(ctx, { customerContractId, amendmentDate, effect, changes }) {
    const result = await service.postContract(ctx, {
      type: "amend",
      customerContractId,
      asOf: await service.companyToday(ctx),
      amendmentDate,
      effect,
      // Neither changes what the amendment does; both are recorded only.
      contractType: "Existing",
      reason: "Preview",
      changes,
      preview: true
    });
    if (result.error) {
      return ctx.error(
        "rule",
        getErrorMessage(result.error, "Failed to preview the amendment"),
        result.error
      );
    }
    return result.data as ContractAmendmentPreview;
  }
});

export const amendContract = defineServiceFn({
  publish: true,
  title: "Amend an Active contract",
  description: `Changes, adds or ends lines from \`amendmentDate\`, recorded with its type
and reason. The \`post-customer-contract\` server function owns every guard
and re-plans the schedule and revenue from the effective date; its
refusal is the message. An added Cost Plus line, or a line moved to
Percent Complete revenue, needs the Project Revenue feature.`,
  output: z.object({
    id: z.string()
  }),
  input: contractAmendment,
  permission: { "sales.serviceContracts": "Edit" },

  async run(ctx, input) {
    const upgrade = await service.projectRevenueRefusal(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.changes.flatMap((change) =>
        change.op === "add"
          ? [change.line]
          : change.op === "change"
            ? [{ revenueMethod: change.revenueMethod }]
            : []
      )
    );
    if (upgrade) return ctx.error("entitlement", upgrade);

    const result = await service.postContract(ctx, {
      type: "amend",
      asOf: await service.companyToday(ctx),
      ...input
    });
    if (result.error) {
      return ctx.error(
        "rule",
        getErrorMessage(result.error, "Failed to amend the contract"),
        result.error
      );
    }
    return { id: input.customerContractId };
  }
});

export const previewContractCancellation = defineServiceFn({
  publish: true,
  title: "Preview cancelling an Active contract",
  description: `Runs the cancellation and rolls it back: the credit available for the
unused time after \`endDate\`.`,
  output: z.object({
    credit: z.number(),
    creditAvailable: z.boolean(),
    removedInvoices: z.number()
  }),
  input: z.object({ customerContractId: z.string(), endDate: z.string() }),
  permission: { "sales.serviceContracts": "Edit" },

  async run(ctx, { customerContractId, endDate }) {
    const result = await service.postContract(ctx, {
      type: "cancel",
      customerContractId,
      asOf: await service.companyToday(ctx),
      endDate,
      // Recorded only; the preview's credit does not depend on either.
      reason: "Preview",
      creditUnusedTime: false,
      preview: true
    });
    if (result.error) {
      return ctx.error(
        "rule",
        getErrorMessage(result.error, "Failed to preview the cancellation"),
        result.error
      );
    }
    const preview = result.data;
    if (
      typeof preview !== "object" ||
      preview === null ||
      !("creditAvailable" in preview) ||
      !("credit" in preview)
    ) {
      return ctx.error("internal", "Failed to preview the cancellation");
    }
    return preview as ContractCancellationPreview;
  }
});

export const cancelContract = defineServiceFn({
  publish: true,
  title: "Cancel an Active contract",
  description: `Ends it at \`endDate\`. With \`creditUnusedTime\` a Draft credit memo is
drafted for the unused time, one per tax rate, which needs the invoicing
create permission as well; \`memoReadableIds\` names them (\`memoReadableId\`
the first).`,
  output: z.object({
    id: z.string(),
    memoReadableId: z.string().nullable(),
    memoReadableIds: z.array(z.string())
  }),
  input: z.object({
    customerContractId: z.string(),
    endDate: z.string(),
    reason: z.string().trim().min(1),
    creditUnusedTime: z.boolean().default(false)
  }),
  permission: { "sales.serviceContracts": "Edit" },

  async run(ctx, input) {
    if (
      input.creditUnusedTime &&
      !ctx.can({
        "sales.serviceContracts": "Edit",
        "invoicing.creditMemos": "Create"
      })
    ) {
      return service.forbidden(ctx);
    }
    const result = await service.postContract(ctx, {
      type: "cancel",
      asOf: await service.companyToday(ctx),
      ...input
    });
    if (result.error) {
      return ctx.error(
        "rule",
        getErrorMessage(result.error, "Failed to cancel the contract"),
        result.error
      );
    }
    const cancelled = result.data as Partial<ContractCancellationResult> | null;
    return {
      id: input.customerContractId,
      memoReadableId: cancelled?.memoReadableId ?? null,
      memoReadableIds: cancelled?.memoReadableIds ?? []
    };
  }
});

export const revertContractCancellation = defineServiceFn({
  publish: true,
  title: "Revert a contract's cancellation",
  description: `Restores the lines, end date and renewal it changed. When the
cancellation drafted a credit memo, it is deleted, which needs the
invoicing delete permission as well (a failed check for one asks for it).`,
  output: z.object({
    id: z.string()
  }),
  input: z.object({ customerContractId: z.string() }),
  permission: { "sales.serviceContracts": "Edit" },

  async run(ctx, { customerContractId }) {
    const memoRows = await ctx.asCaller.supabase
      .from("customerContractInvoiceLine")
      .select("id")
      .eq("customerContractId", customerContractId)
      .eq("companyId", ctx.company.id)
      .not("memoId", "is", null)
      .limit(1);
    if (
      (memoRows.error || memoRows.data.length > 0) &&
      !ctx.can({
        "sales.serviceContracts": "Edit",
        "invoicing.creditMemos": "Full"
      })
    ) {
      return service.forbidden(ctx);
    }

    const result = await service.postContract(ctx, {
      type: "revert-cancellation",
      customerContractId,
      asOf: await service.companyToday(ctx)
    });
    if (result.error) {
      return ctx.error(
        "rule",
        getErrorMessage(result.error, "Failed to revert the cancellation"),
        result.error
      );
    }
    return { id: customerContractId };
  }
});

// --- Rental agreements ------------------------------------------------------
const rentalAgreementInput = rentalAgreementValidator.safeExtend({
  ownershipTransfers: z.boolean().default(false),
  specializedAsset: z.boolean().default(false),
  purchaseOptionReasonablyCertain: z.boolean().default(false),
  customFields: customFieldValues.optional()
});

export const createRentalAgreement = defineServiceFn({
  publish: true,
  title: "Create a Draft rental agreement",
  description: `Takes the next agreement number. With \`fixedAssetId\` (the fleet's Rent)
the unit is added at its monthly rate on file; when that fails the
agreement is kept and \`warning\` says so. \`customerContactId\` is the
primary contact and \`contacts\` the others. The agreement
is then set up from its units step.

Without \`taxCodeId\` the rent lines take the customer's or the rental
site's code on the start date; with no code \`taxPercent\` stands. An empty
\`taxCodeId\` keeps \`taxPercent\` with no code.`,
  output: z.object({
    id: z.string(),
    warning: z.string().nullable()
  }),
  input: rentalAgreementInput.safeExtend({
    fixedAssetId: z.string().optional(),
    taxCodeId: z
      .string()
      .optional()
      .describe(
        "The rent lines' tax code. Omit for the customer's or the rental site's; empty for none."
      )
  }),
  permission: { "sales.rentalAgreements": "Create" },

  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const {
      id: _id,
      rentalAgreementId: _rentalAgreementId,
      fixedAssetId,
      customFields,
      taxCodeId,
      // The contacts are saved through their one writer, which checks them.
      customerContactId: primaryId,
      contacts,
      ...terms
    } = input;
    const data = { ...terms, taxCodeId: taxCodeId || undefined };

    // The rent lines' tax (`decideWrittenLineTax`): a sent code at its rate
    // on the start date; for a caller that sent no code (an empty one is a
    // cleared code), the customer's or the rental site's code. With no code
    // the terms' own percent stands, as before tax codes.
    const [sentCode, party] = await Promise.all([
      getTaxCodeInputs(client, companyId, [taxCodeId]),
      taxCodeId === undefined
        ? resolveLineTaxes(client, companyId, {
            source: "sales",
            customerId: data.customerId,
            customerLocationId: data.customerLocationId,
            date: data.startDate
          })
        : null
    ]);
    const tax = decideWrittenLineTax({
      source: "sales",
      itemTaxable: true,
      sentTaxCodeId: taxCodeId,
      sentTaxPercent: data.taxPercent,
      sentCode: taxCodeId ? (sentCode.data.get(taxCodeId) ?? null) : null,
      partyDecision: party?.data ?? null,
      date: data.startDate
    });
    if (tax.error !== null) return ctx.error("validation", tax.error);
    if (tax.data.taxCodeId !== undefined) {
      data.taxCodeId = tax.data.taxCodeId ?? undefined;
    }
    if (tax.data.taxPercent !== undefined) {
      data.taxPercent = tax.data.taxPercent;
    }

    // Checked before the insert, so a contact refused (another customer's, or
    // a primary contact with no email while invoices are emailed) leaves no
    // agreement behind. A new agreement takes the company's invoicing.
    if (primaryId || contacts?.length) {
      const checked = await service.checkRentalAgreementContacts(
        ctx.asSystem.pg,
        {
          companyId,
          customerId: data.customerId,
          invoiceAutomation: null,
          currentPrimaryId: null,
          primaryId: primaryId ?? null,
          contacts: contacts ?? []
        }
      );
      if (checked.error) {
        return ctx.error("rule", checked.error.message, checked.error);
      }
    }

    const sequence = await getNextSequenceNumber(
      client,
      "rentalAgreement",
      companyId
    );
    if (sequence.error || !sequence.data) {
      return ctx.error(
        "internal",
        "Failed to get the next rental agreement number",
        sequence.error
      );
    }
    const agreement = await service.insertRentalAgreement(client, {
      ...data,
      rentalAgreementId: sequence.data,
      companyId,
      createdBy: ctx.auditUserId,
      customFields
    });
    if (agreement.error || !agreement.data) {
      return ctx.error(
        "internal",
        "Failed to create rental agreement",
        agreement.error
      );
    }
    const id = agreement.data.id;
    // The agreement is kept when what follows fails; each failure says so.
    const warnings: string[] = [];

    if (primaryId || contacts?.length) {
      const saved = await service
        .saveRentalAgreementContacts(ctx.asSystem.pg, {
          rentalAgreementId: id,
          primaryId: primaryId ?? null,
          contacts: contacts ?? [],
          companyId,
          userId: ctx.auditUserId
        })
        .catch((error: unknown) => ({ data: null, error }));
      if (saved.error) {
        logger.error("Failed to add contacts to a new rental agreement", {
          companyId,
          rentalAgreementId: id,
          error: saved.error
        });
        const reason =
          saved.error instanceof Object &&
          "code" in saved.error &&
          String(saved.error.code).startsWith("RENTAL_") &&
          "message" in saved.error
            ? ` (${saved.error.message})`
            : "";
        warnings.push(`its contacts could not be added${reason}`);
      }
    }

    if (fixedAssetId) {
      const line = await service.upsertRentalAgreementLine(client, {
        rentalAgreementId: id,
        fixedAssetId,
        // The planner can change the frequency and rate on the unit.
        rateUnit: "Month",
        companyId,
        createdBy: ctx.auditUserId
      });
      if (line.error) {
        logger.error("Failed to add the unit to a new rental agreement", {
          companyId,
          rentalAgreementId: id,
          error: line.error
        });
        warnings.push("the unit could not be added");
      }
    }
    return {
      id,
      warning: warnings.length
        ? `Agreement created, but ${warnings.join(", and ")}`
        : null
    };
  }
});

// Not `customerContactId`: the primary contact changes only through
// `setRentalAgreementContacts`, which checks it against the customer.
const rentalTermFields = [
  "customerId",
  "customerLocationId",
  "salesPersonId",
  "locationId",
  "startDate",
  "endDate",
  "billingCycle",
  "billingTiming",
  "paymentTermId",
  "currencyCode",
  "depositAmount",
  "taxPercent",
  "taxCodeId",
  "discountRate",
  "ownershipTransfers",
  "specializedAsset",
  "purchaseOptionAmount",
  "purchaseOptionReasonablyCertain",
  "notes"
] as const;

const rentalBooleanTerms = new Set<string>([
  "ownershipTransfers",
  "specializedAsset",
  "purchaseOptionReasonablyCertain"
]);

// Read when each invoice is drafted (the Rental Site is its ship-to), so
// changing them on an Active agreement changes only the invoices not drafted
// yet.
const rentalActiveTerms = new Set<string>([
  "paymentTermId",
  "taxPercent",
  "taxCodeId",
  "customerLocationId"
]);

export const setRentalAgreementTerm = defineServiceFn({
  publish: true,
  title: "Set one term of a rental agreement",
  description: `A Draft agreement takes any term. An Active one takes only the payment
terms, the tax code, the tax percent and the Rental Site: they apply to the
invoices drafted from then on, and invoices already drafted keep theirs.
The Rental Site must be a location of the agreement's customer. The terms are checked as a whole (an end date after the start, a purchase
option reasonably certain needs an end date), so the stored terms are
read, the one field is swapped in and the whole set is validated and
saved. A new customer clears the site and the contacts; a new currency
brings today's rate. While a tax code is set, the rent lines' percent is
the code's rate on the start date (picking the code, editing the percent
or moving the start date); clearing it keeps the percent. The yes/no terms take \`true\` or
\`on\`. Contacts are set with \`setRentalAgreementContacts\`.`,
  output: rows.rentalAgreement
    .pick({ id: true })
    .meta({ table: "rentalAgreement" }),
  input: z.object({
    id: z.string(),
    field: z.enum(rentalTermFields),
    value: z.string().nullish()
  }),
  permission: { "sales.rentalAgreements": "Edit" },

  async run(ctx, { id, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const agreement = await service.ownRentalAgreement(ctx, id);
    if (agreement instanceof Error) return agreement;
    const isActiveTerm =
      agreement.status === "Active" && rentalActiveTerms.has(field);
    if (agreement.status !== "Draft" && !isActiveTerm) {
      return ctx.error(
        "rule",
        agreement.status === "Active"
          ? "Only the payment terms, tax and Rental Site of an Active rental agreement can be changed"
          : "Only a Draft rental agreement's terms can be edited"
      );
    }

    const terms: Record<
      (typeof rentalTermFields)[number] | "customerContactId",
      unknown
    > = {
      customerId: agreement.customerId,
      customerLocationId: agreement.customerLocationId,
      customerContactId: agreement.customerContactId,
      salesPersonId: agreement.salesPersonId,
      locationId: agreement.locationId,
      startDate: agreement.startDate,
      endDate: agreement.endDate,
      billingCycle: agreement.billingCycle,
      billingTiming: agreement.billingTiming,
      paymentTermId: agreement.paymentTermId,
      currencyCode: agreement.currencyCode,
      depositAmount: agreement.depositAmount,
      taxPercent: agreement.taxPercent,
      taxCodeId: agreement.taxCodeId,
      discountRate: agreement.discountRate,
      ownershipTransfers: agreement.ownershipTransfers,
      specializedAsset: agreement.specializedAsset,
      purchaseOptionAmount: agreement.purchaseOptionAmount,
      purchaseOptionReasonablyCertain:
        agreement.purchaseOptionReasonablyCertain,
      notes: agreement.notes
    };
    terms[field] = rentalBooleanTerms.has(field)
      ? value === "on" || value === "true"
      : value || null;
    // A coded agreement's rate is its code's on the start date, as on create
    // (`decideWrittenLineTax`). Clearing the code keeps the rate, which
    // stays editable on its own.
    if (
      terms.taxCodeId &&
      (field === "taxCodeId" || field === "taxPercent" || field === "startDate")
    ) {
      const taxCodeId = String(terms.taxCodeId);
      const codes = await getTaxCodeInputs(client, companyId, [taxCodeId]);
      if (codes.error) {
        return ctx.error(
          "internal",
          "Failed to read the tax code",
          codes.error
        );
      }
      const tax = decideWrittenLineTax({
        source: "sales",
        itemTaxable: true,
        sentTaxCodeId: taxCodeId,
        sentTaxPercent:
          terms.taxPercent === null ? undefined : Number(terms.taxPercent),
        sentCode: codes.data.get(taxCodeId) ?? null,
        partyDecision: null,
        date:
          (terms.startDate as string | null) ??
          (await service.companyToday(ctx)),
        stored: {
          taxCodeId: agreement.taxCodeId,
          taxPercent: agreement.taxPercent
        }
      });
      if (tax.error !== null) return ctx.error("validation", tax.error);
      if (tax.data.taxPercent !== undefined) {
        terms.taxPercent = tax.data.taxPercent;
      }
    }
    // A site and the contacts belong to one customer.
    if (field === "customerId" && value !== agreement.customerId) {
      terms.customerLocationId = null;
      terms.customerContactId = null;
    }

    // The same form the terms form posts, so the same coercion runs.
    const merged = new FormData();
    for (const key of [...rentalTermFields, "customerContactId"] as const) {
      const term = terms[key];
      if (rentalBooleanTerms.has(key)) {
        if (term) merged.append(key, "on");
      } else if (term !== null && term !== undefined && term !== "") {
        merged.append(key, String(term));
      }
    }
    if (field === "currencyCode" && value && value !== agreement.currencyCode) {
      const rate = await getExchangeRate(client, companyId, value);
      if (rate.error) {
        return ctx.error(
          "internal",
          "Failed to get the exchange rate",
          rate.error
        );
      }
      merged.append("exchangeRate", String(rate.data));
    }

    const validation = await validator(rentalAgreementValidator).validate(
      merged
    );
    if (validation.error) {
      return ctx.error(
        "validation",
        Object.values(validation.error.fieldErrors)[0] ??
          "These terms are not valid"
      );
    }
    const {
      id: _id,
      rentalAgreementId: _rentalAgreementId,
      ...data
    } = validation.data;

    // A tax code, its rate, the payment terms and the Rental Site are read
    // when each invoice is drafted; an Active agreement writes only those.
    const update = isActiveTerm
      ? await service.updateRentalAgreementInvoiceTerms(client, {
          id,
          companyId,
          updatedBy: ctx.auditUserId,
          customerId: agreement.customerId ?? "",
          terms:
            field === "paymentTermId"
              ? { paymentTermId: data.paymentTermId ?? null }
              : field === "customerLocationId"
                ? { customerLocationId: data.customerLocationId ?? null }
                : {
                    taxPercent: data.taxPercent,
                    taxCodeId: (terms.taxCodeId as string | null) ?? null
                  }
        })
      : await service.updateRentalAgreement(client, {
          ...data,
          // Stated, so clearing the code (an empty value) writes null.
          taxCodeId: (terms.taxCodeId as string | null) ?? null,
          id,
          companyId,
          updatedBy: ctx.auditUserId,
          customFields: agreement.customFields ?? undefined
        });
    if (update.error) {
      logger.error("rental agreement term update failed", {
        companyId,
        id,
        field,
        error: update.error
      });
      return ctx.error(
        "rule",
        update.error.message || "Failed to update rental agreement",
        update.error
      );
    }
    return { id };
  }
});

export const setRentalInvoiceAutomation = defineServiceFn({
  publish: true,
  title: "Set how a rental agreement's invoices are posted and sent",
  description: `Null is the company's setting. Stays editable while the agreement is
Active. Stripe needs Stripe connected; Post and Email needs a contact
email. Manual: the daily run creates no invoice for the agreement; bill it
with invoiceRentalAgreementPeriods.`,
  output: z.object({
    id: z.string()
  }),
  input: z.object({
    id: z.string(),
    invoiceAutomation: z.enum(invoiceAutomations).nullable()
  }),
  permission: { "sales.rentalAgreements": "Edit" },

  async run(ctx, { id, invoiceAutomation }) {
    if (
      invoiceAutomation === "Post and Send via Stripe" &&
      !(await getStripeConnectAccountId(ctx.asSystem.supabase, ctx.company.id))
    ) {
      return ctx.error("rule", "Connect Stripe in Integrations first");
    }
    const update = await service.updateRentalAgreementInvoiceAutomation(
      ctx.asCaller.supabase,
      {
        id,
        companyId: ctx.company.id,
        invoiceAutomation,
        updatedBy: ctx.auditUserId
      }
    );
    if (update.error) {
      return ctx.error(
        "rule",
        update.error.message || "Failed to update invoicing",
        update.error
      );
    }
    return { id };
  }
});

export const setRentalAgreementContacts = defineServiceFn({
  publish: true,
  title: "Set a rental agreement's contacts",
  description: `The primary contact and the other contacts become exactly what is given.
The primary contact is on every invoice drafted from now on and is the
one emailed; drafted invoices keep theirs. Every contact must belong to the
agreement's customer. A new primary contact needs an email while invoices
are posted and emailed. Works on a Draft or Active agreement.`,
  output: rows.rentalAgreementContact
    .pick({ id: true })
    .meta({ table: "rentalAgreementContact" }),
  input: z.object({
    rentalAgreementId: z.string(),
    primaryId: z
      .string()
      .nullable()
      .describe("The primary contact; null for none."),
    contacts: z
      .array(rentalAgreementContactRowValidator)
      .max(100)
      .describe(
        "The other contacts, each with an optional role (for example Site or Ordered by, at most 50 characters)."
      )
  }),
  permission: { "sales.rentalAgreements": "Edit" },

  async run(ctx, input) {
    const saved = await service.saveRentalAgreementContacts(ctx.asSystem.pg, {
      ...input,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (saved.error) return service.rentalContactError(ctx, saved.error, input);
    return { id: input.rentalAgreementId };
  }
});

export const activateRentalAgreement = defineServiceFn({
  publish: true,
  title: "Activate a Draft rental agreement",
  description: `Needs at least one unit. The \`post-rental-agreement\` server function then
checks every unit, classifies each line (rental or sale), books a sale's
commencement and cuts the first billing periods, in one transaction; its
refusal is the message.`,
  output: rows.rentalAgreement
    .pick({ id: true })
    .meta({ table: "rentalAgreement" }),
  input: z.object({ id: z.string() }),
  permission: { "sales.rentalAgreements": "Edit" },

  async run(ctx, { id }) {
    const agreement = await service.ownRentalAgreement(ctx, id);
    if (agreement instanceof Error) return agreement;
    if (agreement.status !== "Draft") {
      return ctx.error(
        "conflict",
        "Only a Draft rental agreement can be activated"
      );
    }
    if (!agreement.lineCount) {
      return ctx.error("rule", "Add a unit before activating");
    }

    const result = await invokePosting(
      ctx,
      "post-rental-agreement",
      {
        type: "activate",
        rentalAgreementId: id
      },
      service.postRentalAgreement
    );
    if (result.error) {
      return ctx.error(
        "rule",
        getErrorMessage(result.error, "Failed to activate rental agreement"),
        result.error
      );
    }
    return { id };
  }
});

export const setRentalAgreementStatus = defineServiceFn({
  publish: true,
  title: "Close or cancel a rental agreement",
  description: `Close needs every unit back and every period and charge invoiced, and no
open rental shipment or receipt. Cancel needs nothing on rent, sold,
invoiced or recognized, and deletes the Pending lines. The
\`post-rental-agreement\` server function owns the checks; its refusal is
the message.`,
  output: z.object({
    id: z.string(),
    intent: z.enum(["cancel", "close"])
  }),
  input: z.object({ id: z.string(), intent: z.enum(["close", "cancel"]) }),
  permission: { "sales.rentalAgreements": "Edit" },

  async run(ctx, { id, intent }) {
    const agreement = await service.ownRentalAgreement(ctx, id);
    if (agreement instanceof Error) return agreement;

    const result = await invokePosting(
      ctx,
      "post-rental-agreement",
      {
        type: intent,
        rentalAgreementId: id
      },
      service.postRentalAgreement
    );
    if (result.error) {
      return ctx.error(
        "rule",
        getErrorMessage(
          result.error,
          intent === "close"
            ? "Failed to close rental agreement"
            : "Failed to cancel rental agreement"
        ),
        result.error
      );
    }
    return { id, intent };
  }
});

export const releaseRentalUnit = defineServiceFn({
  publish: true,
  title: "Release a Pending unit that never left the yard",
  description: `Its billing stops at \`returnedAt\` and the line is Returned. Refused for a
future date, a line that is not Pending, a unit treated as a sale, and a
unit on an open rental shipment or receipt.`,
  output: z.object({
    rentalAgreementLineId: z.string()
  }),
  input: z.object({
    rentalAgreementId: z.string(),
    rentalAgreementLineId: z.string(),
    returnedAt: z.string().min(1)
  }),
  permission: { "sales.rentalAgreements": "Edit" },

  async run(ctx, input) {
    const result = await invokePosting(
      ctx,
      "post-rental-agreement",
      {
        type: "release",
        ...input
      },
      service.postRentalAgreement
    );
    if (result.error) {
      return ctx.error(
        "rule",
        getErrorMessage(result.error, "Failed to release the unit"),
        result.error
      );
    }
    return { rentalAgreementLineId: input.rentalAgreementLineId };
  }
});

export const deliverRentalUnit = defineServiceFn({
  publish: true,
  title: "Put a rental unit on a shipment to deliver it",
  description: `Adds the unit to the agreement's Draft rental shipment (or creates one);
the shipment is posted from inventory. Only on an Active agreement.`,
  output: z.object({
    shipmentId: z.string()
  }),
  input: z.object({
    rentalAgreementId: z.string(),
    rentalAgreementLineId: z.string()
  }),
  permission: {
    "sales.rentalAgreements": "Edit",
    "inventory.shipments": "Create"
  },

  async run(ctx, input) {
    const result = await invokeCreate(
      {
        db: ctx.asSystem.pg,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      },
      { type: "shipmentFromRentalAgreement", ...input }
    );
    if (result.error || !result.data) {
      return ctx.error(
        "rule",
        getErrorMessage(result.error, "Failed to create the shipment"),
        result.error
      );
    }
    return { shipmentId: result.data.id };
  }
});

export const deliverContractLine = defineServiceFn({
  publish: true,
  title: "Deliver a part CLIN",
  description: `Opens the contract's Draft delivery with this line on it, or makes one
(spec section 10.4): the line at what its jobs completed and it has not
delivered yet. The part moves no stock; its job consumed it to the
project.`,
  output: z.object({
    shipmentId: z.string()
  }),
  input: z.object({
    customerContractId: z.string(),
    customerContractLineId: z.string()
  }),
  permission: {
    "sales.serviceContracts": "Edit",
    "inventory.shipments": "Create"
  },

  async run(ctx, input) {
    const result = await invokeCreate(
      {
        db: ctx.asSystem.pg,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      },
      { type: "shipmentFromCustomerContract", ...input }
    );
    if (result.error || !result.data) {
      return ctx.error(
        "rule",
        getErrorMessage(result.error, "Failed to create the delivery"),
        result.error
      );
    }
    return { shipmentId: result.data.id };
  }
});

export const returnRentalUnit = defineServiceFn({
  publish: true,
  title: "Put a rental unit on a receipt to return it",
  description: `Adds the unit to the agreement's Draft rental receipt (or creates one);
the receipt is posted from inventory. Only on an Active agreement.`,
  output: z.object({
    receiptId: z.string()
  }),
  input: z.object({
    rentalAgreementId: z.string(),
    rentalAgreementLineId: z.string()
  }),
  permission: {
    "sales.rentalAgreements": "Edit",
    "inventory.receipts": "Create"
  },

  async run(ctx, input) {
    const result = await invokeCreate(
      {
        db: ctx.asSystem.pg,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      },
      { type: "receiptFromRentalAgreement", ...input }
    );
    if (result.error || !result.data) {
      return ctx.error(
        "rule",
        getErrorMessage(result.error, "Failed to create the receipt"),
        result.error
      );
    }
    return { receiptId: result.data.id };
  }
});

export const classifyRentalUnit = defineServiceFn({
  publish: true,
  title: "Override how a Draft rental agreement's unit is accounted for",
  description: `Rental or Sale, with a reason, while the agreement is Draft (activation
fixes the treatment). Read and written with the service role, since an
accountant may not see sales; an audit entry is written best-effort.`,
  output: z.object({
    rentalAgreementLineId: z.string(),
    classification: z.enum(["Rental", "Sale"])
  }),
  input: rentalAgreementLineClassificationValidator.extend({
    rentalAgreementId: z.string(),
    rentalAgreementLineId: z.string()
  }),
  permission: { "accounting.revenueRecognition": "Edit" },

  async run(
    ctx,
    {
      rentalAgreementId: id,
      rentalAgreementLineId: lineId,
      classification,
      reason
    }
  ) {
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const fixed = "The classification is fixed once the agreement is activated";

    const [agreement, line] = await Promise.all([
      serviceRole
        .from("rentalAgreement")
        .select("id, status")
        .eq("id", id)
        .eq("companyId", companyId)
        .maybeSingle(),
      serviceRole
        .from("rentalAgreementLine")
        .select(
          "id, lessorClassification, classificationOverride, classificationOverrideReason"
        )
        .eq("id", lineId)
        .eq("rentalAgreementId", id)
        .eq("companyId", companyId)
        .maybeSingle()
    ]);
    if (agreement.error || !agreement.data || line.error || !line.data) {
      return ctx.error(
        "notFound",
        "This unit does not belong to this rental agreement",
        agreement.error ?? line.error
      );
    }
    if (agreement.data.status !== "Draft") return ctx.error("rule", fixed);

    // Activation stamps `classificationInputs`: an agreement activated since
    // the read above matches no row.
    const update = await serviceRole
      .from("rentalAgreementLine")
      .update({
        lessorClassification: classification,
        classificationOverride: true,
        classificationOverrideReason: reason,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .eq("id", lineId)
      .eq("companyId", companyId)
      .is("classificationInputs", null)
      .select("id")
      .maybeSingle();
    if (update.error) {
      return ctx.error(
        "internal",
        "Failed to override the classification",
        update.error
      );
    }
    if (!update.data) return ctx.error("conflict", fixed);

    // Best-effort: a failed audit write never undoes the override.
    try {
      await insertAuditLogEntries(serviceRole, companyId, [
        {
          tableName: "rentalAgreementLine",
          entityType: "rentalAgreement",
          entityId: id,
          recordId: lineId,
          operation: "UPDATE",
          actorId: ctx.auditUserId,
          diff: {
            lessorClassification: {
              old: line.data.lessorClassification,
              new: classification
            },
            classificationOverride: {
              old: line.data.classificationOverride,
              new: true
            },
            classificationOverrideReason: {
              old: line.data.classificationOverrideReason,
              new: reason
            }
          }
        }
      ]);
    } catch (err) {
      logger.error("audit write skipped for a classification override", {
        error: err
      });
    }
    return { rentalAgreementLineId: lineId, classification };
  }
});

export const sellRentalUnit = defineServiceFn({
  publish: true,
  title: "Sell a rental unit to its customer: exercise the purchase option",
  description: `Only for a unit treated as a sale, on rent under an Active agreement with
a purchase option, once per unit, and not before the end of the term
(ending a sale early is a manual journal). Bills the option as a Purchase
Option charge dated today and drafts its invoice; posting that invoice
transfers the unit. An invoice the automation may post is queued for it.`,
  output: z.object({
    invoiceIds: z.array(z.string())
  }),
  input: z.object({
    rentalAgreementId: z.string(),
    rentalAgreementLineId: z.string()
  }),
  permission: {
    "sales.rentalAgreements": "Edit",
    "invoicing.salesInvoices": "Create"
  },

  async run(ctx, { rentalAgreementId: id, rentalAgreementLineId: lineId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const [agreement, line] = await Promise.all([
      service.getRentalAgreement(client, id, companyId),
      service.getRentalAgreementLine(client, lineId, companyId)
    ]);
    if (
      agreement.error ||
      agreement.data?.companyId !== companyId ||
      line.error ||
      line.data.rentalAgreementId !== id
    ) {
      return ctx.error(
        "notFound",
        "This unit does not belong to this rental agreement"
      );
    }

    const amount = agreement.data.purchaseOptionAmount;
    if (
      agreement.data.status !== "Active" ||
      line.data.lessorClassification !== "Sale" ||
      line.data.status !== "On Rent" ||
      !amount
    ) {
      return ctx.error(
        "rule",
        "Only a unit treated as a sale, on rent under an agreement with a purchase option, can be sold"
      );
    }

    const billed = "The purchase option has already been billed";
    const existing = await client
      .from("rentalAgreementCharge")
      .select("id")
      .eq("rentalAgreementLineId", lineId)
      .eq("companyId", companyId)
      .eq("chargeType", "Purchase Option")
      .limit(1);
    if (existing.error) {
      return ctx.error(
        "internal",
        "Failed to check the purchase option",
        existing.error
      );
    }
    if (existing.data.length > 0) return ctx.error("conflict", billed);

    const today = await service.companyToday(ctx);
    // The schedule and the remaining rent run to the end date.
    const endDate = agreement.data.endDate;
    if (endDate && today < endDate) {
      return ctx.error(
        "rule",
        `The purchase option is exercised at the end of the term (${endDate}); ending a rental treated as a sale early is a manual journal`
      );
    }

    const charge = await service.insertRentalPurchaseOptionCharge(client, {
      rentalAgreementLineId: lineId,
      amount,
      chargeDate: today,
      description: "Purchase option exercised",
      taxPercent: agreement.data.taxPercent ?? 0,
      taxCodeId: agreement.data.taxCodeId,
      companyId,
      createdBy: ctx.auditUserId
    });
    if (charge.error) {
      // 23505: a concurrent request billed it first.
      return charge.error.code === "23505"
        ? ctx.error("conflict", billed)
        : ctx.error(
            "internal",
            "Failed to bill the purchase option",
            charge.error
          );
    }

    let invoices: DraftedRentalInvoice[];
    try {
      ({ invoices } = await service.generateRentalInvoicesNow(ctx.asSystem.pg, {
        companyId,
        asOf: today,
        rentalAgreementId: id,
        userId: ctx.auditUserId
      }));
    } catch (err) {
      return ctx.error(
        "internal",
        err instanceof Error
          ? `The purchase option was billed but its invoice was not drafted: ${err.message}`
          : "The purchase option was billed but its invoice was not drafted",
        err
      );
    }

    // Normally on a held charges invoice; anything automatable posts in the
    // background.
    const toAutomate = invoices.filter(
      (invoice) => invoiceAutomationPosts(invoice.mode) && !invoice.holdReason
    );
    if (toAutomate.length > 0) {
      await batchTrigger(
        "invoice-automate",
        toAutomate.map((invoice) => ({
          payload: { companyId, invoiceId: invoice.invoiceId }
        }))
      );
    }
    return { invoiceIds: invoices.map((invoice) => invoice.invoiceId) };
  }
});

/** What "Invoice the next N periods" would draft, rolled back. */
export const previewRentalAgreementInvoice = defineServiceFn({
  input: z.object({
    rentalAgreementId: z.string(),
    periods: z.number().int().min(0)
  }),
  permission: {
    "sales.rentalAgreements": "Edit",
    "invoicing.salesInvoices": "Create"
  },

  run: (ctx, input) =>
    service.earlyRentalInvoice(ctx, input, service.previewEarlyRentalInvoice)
});

export const invoiceRentalAgreementPeriods = defineServiceFn({
  publish: true,
  title: "Invoice the next periods of a rental agreement",
  description: `One Draft invoice for the next N periods of each unit and the unbilled
charges dated today or earlier. Never posted or sent on its own. A fixed
term takes at most the periods left; an open-ended agreement at most 12.
A unit treated as a sale is left out: its periods bill on their due dates.
N = 0 bills the due charges alone, and only when no period is left.
A due early-return credit is drafted on its own Draft credit memo, which
needs permission to create credit memos too: without it the call is
refused and writes nothing. Periods and charges alone do not need it.`,
  input: z.object({
    rentalAgreementId: z.string(),
    periods: z.number().int().min(0),
    fromPeriodStart: z
      .string()
      .nullable()
      .optional()
      .describe(
        "Required when periods > 0: the first period you expect to bill (YYYY-MM-DD), the earliest periodStart of a Pending, non-adjustment billing period (sales_getRentalBillingPeriods) of a unit not treated as a sale. Omit it or send null for charges alone (periods = 0). When another period would be billed first (an earlier call billed it), the call is refused, so a retry never bills later periods."
      )
  }),
  permission: {
    "sales.rentalAgreements": "Edit",
    "invoicing.salesInvoices": "Create"
  },

  run: (ctx, input) =>
    service.earlyRentalInvoice(ctx, input, (db, args) =>
      service.draftEarlyRentalInvoice(db, {
        ...args,
        canDraftCreditMemo: ctx.can({ "invoicing.creditMemos": "Create" })
      })
    )
});

export const copyQuote = defineServiceFn({
  publish: true,
  title: "Copy quote",
  output: z.object({
    success: z.boolean(),
    newQuoteId: z.string().nullable().optional()
  }),
  input: z.looseObject({ sourceId: z.string(), targetId: z.string() }),
  permission: { "sales.quotes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.copyQuote(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).withUser().forUpsert() as never
      )
    );
  }
});

export const createPricingRule = defineServiceFn({
  publish: true,
  title: "Create pricing rule",
  output: rows.pricingRule.pick({ id: true }).meta({ table: "pricingRule" }),
  input: z.looseObject({
    id: z.string().optional(),
    name: z.string().min(1),
    ruleType: z.enum(["Discount", "Markup", "Configuration"]),
    amountType: z.enum(["Percentage", "Fixed"]),
    amount: z.number().min(0),
    minQuantity: z.number().min(0).optional(),
    maxQuantity: z.number().min(0).optional(),
    customerIds: z.array(z.string()).default([]),
    customerTypeIds: z.array(z.string()).default([]),
    itemIds: z.array(z.string()).nullable().default([]),
    itemId: z.string().optional(),
    itemPostingGroupId: z.string().optional(),
    validFrom: z.string().optional(),
    validTo: z.string().optional(),
    priority: z.number().int().min(0).default(0),
    active: z.boolean().optional(),
    configurationPrices: z
      .array(
        z.looseObject({
          key: z.string().min(1),
          value: z.string().nullable(),
          amount: z.number(),
          label: z.string().optional()
        })
      )
      .optional()
  }),
  permission: { "sales.pricingRules": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createPricingRule(
        ctx.asCaller.supabase,
        ctx.company.id,
        ctx.auditUserId,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

export const deleteCustomer = defineServiceFn({
  publish: "destructive",
  title: "Delete customer",
  output: z.array(rows.customer.pick({ id: true }).meta({ table: "customer" })),
  input: z.looseObject({ customerId: z.string() }),
  permission: { "sales.customers": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomer(
        ctx.asCaller.supabase,
        input.customerId as never
      )
    );
  }
});

export const deleteCustomerBankAccount = defineServiceFn({
  publish: "destructive",
  title: "Delete customer bank account",
  output: z.array(
    rows.customerBankAccount
      .pick({ id: true })
      .meta({ table: "customerBankAccount" })
  ),
  input: z.looseObject({ id: z.string() }),
  permission: { "accounting.bankAccounts": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomerBankAccount(
        ctx.asCaller.supabase,
        input.id as never
      )
    );
  }
});

export const getCustomerBankAccounts = defineServiceFn({
  publish: "read",
  title: "Lists a customer's bank accounts",
  output: z.array(
    rows.customerBankAccount
      .pick({
        accountHolderName: true,
        accountNumber: true,
        active: true,
        bankAddress: true,
        bankCode: true,
        bankName: true,
        companyId: true,
        countryCode: true,
        createdAt: true,
        createdBy: true,
        currencyCode: true,
        customerId: true,
        id: true,
        isPrimary: true,
        name: true,
        notes: true,
        swiftBic: true,
        tags: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      })
      .meta({ table: "customerBankAccount" })
  ),
  input: z.looseObject({ customerId: z.string() }),
  permission: { "accounting.bankAccounts": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerBankAccounts(
        ctx.asCaller.supabase,
        input.customerId as never
      )
    );
  }
});

export const createCustomerBankAccount = defineServiceFn({
  publish: true,
  title: "Create a customer bank account",
  description: "Upsert customer bank account",
  output: rows.customerBankAccount
    .pick({ id: true })
    .meta({ table: "customerBankAccount" }),
  input: z.looseObject({
    customerId: z.string().min(1),
    name: z.string().min(1),
    accountHolderName: z.string().optional(),
    bankName: z.string().min(1),
    bankAddress: z.string().min(1),
    countryCode: z.string().min(1),
    currencyCode: z.string().optional(),
    accountNumber: z.string().optional(),
    bankCode: z.string().optional(),
    swiftBic: z.string().optional(),
    notes: z.string().optional(),
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "accounting.bankAccounts": "Create" },
  async run(ctx, input) {
    return await service.upsertCustomerBankAccount(
      ctx.asSystem.pg,
      payload(ctx, input).forCreate() as never
    );
  }
});

export const updateCustomerBankAccount = defineServiceFn({
  publish: true,
  title: "Update a customer bank account",
  description: "Upsert customer bank account",
  output: rows.customerBankAccount
    .pick({ id: true })
    .meta({ table: "customerBankAccount" }),
  input: z
    .looseObject({
      customerId: z.string().min(1),
      name: z.string().min(1),
      accountHolderName: z.string().optional(),
      bankName: z.string().min(1),
      bankAddress: z.string().min(1),
      countryCode: z.string().min(1),
      currencyCode: z.string().optional(),
      accountNumber: z.string().optional(),
      bankCode: z.string().optional(),
      swiftBic: z.string().optional(),
      notes: z.string().optional(),
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "accounting.bankAccounts": "Edit" },
  async run(ctx, input) {
    return await service.upsertCustomerBankAccount(
      ctx.asSystem.pg,
      payload(ctx, input).forUpdate() as never
    );
  }
});

export const deleteCustomerContact = defineServiceFn({
  publish: "destructive",
  title: "Delete customer contact",
  output: rows.customerContact
    .pick({ contactId: true })
    .meta({ table: "customerContact" }),
  input: z.looseObject({
    customerId: z.string(),
    customerContactId: z.string()
  }),
  permission: { "sales.customers": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomerContact(
        ctx.asCaller.supabase,
        input.customerId as never,
        input.customerContactId as never
      )
    );
  }
});

export const deleteCustomerLocation = defineServiceFn({
  publish: "destructive",
  title: "Delete customer location",
  output: z.array(
    rows.customerLocation.pick({ id: true }).meta({ table: "customerLocation" })
  ),
  input: z.looseObject({
    customerId: z.string(),
    customerLocationId: z.string()
  }),
  permission: { "sales.customers": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomerLocation(
        ctx.asCaller.supabase,
        input.customerId as never,
        input.customerLocationId as never
      )
    );
  }
});

export const deleteCustomerStatus = defineServiceFn({
  publish: "destructive",
  title: "Delete customer status",
  output: z.array(
    rows.customerStatus.pick({ id: true }).meta({ table: "customerStatus" })
  ),
  input: z.looseObject({ customerStatusId: z.string() }),
  permission: { "sales.statuses": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomerStatus(
        ctx.asCaller.supabase,
        input.customerStatusId as never
      )
    );
  }
});

export const deleteCustomerType = defineServiceFn({
  publish: "destructive",
  title: "Delete customer type",
  output: z.array(
    rows.customerType.pick({ id: true }).meta({ table: "customerType" })
  ),
  input: z.looseObject({ customerTypeId: z.string() }),
  permission: { "sales.types": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomerType(
        ctx.asCaller.supabase,
        input.customerTypeId as never
      )
    );
  }
});

export const deleteNoQuoteReason = defineServiceFn({
  publish: "destructive",
  title: "Delete no quote reason",
  output: z.array(
    rows.noQuoteReason.pick({ id: true }).meta({ table: "noQuoteReason" })
  ),
  input: z.looseObject({ noQuoteReasonId: z.string() }),
  permission: { "sales.noQuoteReasons": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteNoQuoteReason(
        ctx.asCaller.supabase,
        input.noQuoteReasonId as never
      )
    );
  }
});

export const deletePricingRule = defineServiceFn({
  publish: "destructive",
  title: "Delete pricing rule",
  output: z.array(
    rows.pricingRule.pick({ id: true }).meta({ table: "pricingRule" })
  ),
  input: z.looseObject({ pricingRuleId: z.string() }),
  permission: { "sales.pricingRules": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deletePricingRule(
        ctx.asCaller.supabase,
        input.pricingRuleId as never
      )
    );
  }
});

export const deleteQuote = defineServiceFn({
  publish: "destructive",
  title: "Delete quote",
  output: z.array(rows.quote.pick({ id: true }).meta({ table: "quote" })),
  input: z.looseObject({ quoteId: z.string() }),
  permission: { "sales.quotes": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteQuote(ctx.asCaller.supabase, input.quoteId as never)
    );
  }
});

export const deleteQuoteLine = defineServiceFn({
  publish: "destructive",
  title: "Delete quote line",
  output: z.array(
    rows.quoteLine.pick({ id: true }).meta({ table: "quoteLine" })
  ),
  input: z.looseObject({ quoteLineId: z.string() }),
  permission: { "sales.quotes": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteQuoteLine(
        ctx.asCaller.supabase,
        input.quoteLineId as never
      )
    );
  }
});

export const deleteQuoteOperationStep = defineServiceFn({
  publish: "destructive",
  title: "Delete quote operation step",
  output: z.array(
    rows.quoteOperationStep
      .pick({ id: true })
      .meta({ table: "quoteOperationStep" })
  ),
  input: z.looseObject({ id: z.string() }),
  permission: { "sales.quotes": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteQuoteOperationStep(
        ctx.asCaller.supabase,
        input.id as never
      )
    );
  }
});

export const deleteQuoteOperationParameter = defineServiceFn({
  publish: "destructive",
  title: "Delete quote operation parameter",
  output: z.array(
    rows.quoteOperationParameter
      .pick({ id: true })
      .meta({ table: "quoteOperationParameter" })
  ),
  input: z.looseObject({ id: z.string() }),
  permission: { "sales.quotes": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteQuoteOperationParameter(
        ctx.asCaller.supabase,
        input.id as never
      )
    );
  }
});

export const deleteQuoteOperationTool = defineServiceFn({
  publish: "destructive",
  title: "Delete quote operation tool",
  output: z.array(
    rows.quoteOperationTool
      .pick({ id: true })
      .meta({ table: "quoteOperationTool" })
  ),
  input: z.looseObject({ id: z.string() }),
  permission: { "sales.quotes": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteQuoteOperationTool(
        ctx.asCaller.supabase,
        input.id as never
      )
    );
  }
});

export const deleteSalesOrder = defineServiceFn({
  publish: "destructive",
  title: "Delete sales order",
  output: z.array(
    rows.salesOrder.pick({ id: true }).meta({ table: "salesOrder" })
  ),
  input: z.looseObject({ salesOrderId: z.string() }),
  permission: { "sales.salesOrders": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSalesOrder(
        ctx.asCaller.supabase,
        input.salesOrderId as never
      )
    );
  }
});

export const deleteSalesOrderLine = defineServiceFn({
  publish: "destructive",
  title: "Delete sales order line",
  output: z.array(
    rows.salesOrderLine.pick({ id: true }).meta({ table: "salesOrderLine" })
  ),
  input: z.looseObject({ salesOrderLineId: z.string() }),
  permission: { "sales.salesOrders": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSalesOrderLine(
        ctx.asCaller.supabase,
        input.salesOrderLineId as never
      )
    );
  }
});

export const deleteSalesRFQ = defineServiceFn({
  publish: "destructive",
  title: "Delete sales r f q",
  output: z.array(rows.salesRfq.pick({ id: true }).meta({ table: "salesRfq" })),
  input: z.looseObject({ salesRfqId: z.string() }),
  permission: { "sales.rfqs": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSalesRFQ(
        ctx.asCaller.supabase,
        input.salesRfqId as never
      )
    );
  }
});

export const deleteSalesRFQLine = defineServiceFn({
  publish: "destructive",
  title: "Delete sales r f q line",
  output: z.array(
    rows.salesRfqLine.pick({ id: true }).meta({ table: "salesRfqLine" })
  ),
  input: z.looseObject({ salesRFQLineId: z.string() }),
  permission: { "sales.rfqs": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSalesRFQLine(
        ctx.asCaller.supabase,
        input.salesRFQLineId as never
      )
    );
  }
});

export const duplicatePricingRule = defineServiceFn({
  publish: true,
  title: "Duplicate pricing rule",
  output: rows.pricingRule.pick({ id: true }).meta({ table: "pricingRule" }),
  input: z.looseObject({ id: z.string() }),
  permission: { "sales.pricingRules": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.duplicatePricingRule(
        ctx.asCaller.supabase,
        input.id as never,
        ctx.company.id,
        ctx.auditUserId
      )
    );
  }
});

export const getConfigurationParametersByQuoteLineId = defineServiceFn({
  publish: "read",
  title: "Get configuration parameters by quote line id",
  output: z.object({
    groups: z.array(
      z.object({
        companyId: z.string(),
        id: z.string(),
        isUngrouped: z.boolean(),
        itemId: z.string(),
        name: z.string(),
        sortOrder: z.number()
      })
    ),
    parameters: z.array(
      z.object({
        companyId: z.string(),
        configurationParameterGroupId: z.string().nullable(),
        createdAt: z.string(),
        createdBy: z.string(),
        dataType: z.enum([
          "boolean",
          "date",
          "list",
          "material",
          "numeric",
          "text"
        ]),
        id: z.string(),
        itemId: z.string(),
        key: z.string(),
        label: z.string(),
        listOptions: z.array(z.string()).nullable(),
        materialFormFilterId: z.string().nullable(),
        sortOrder: z.number(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
    )
  }),
  input: z.looseObject({ quoteLineId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return await service.getConfigurationParametersByQuoteLineId(
      ctx.asCaller.supabase,
      input.quoteLineId as never,
      ctx.company.id
    );
  }
});

export const getCustomer = defineServiceFn({
  publish: "read",
  title: "Get customer",
  output: z
    .object({
      accountManagerId: z.string().nullable(),
      assignee: z.string().nullable(),
      companyId: z.string().nullable(),
      createdAt: z.string().nullable(),
      createdBy: z.string().nullable(),
      currencyCode: z.string().nullable(),
      customerStatusId: z.string().nullable(),
      customerTypeId: z.string().nullable(),
      customFields: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      defaultCc: z.array(z.string()).nullable(),
      eori: z.string().nullable(),
      externalId: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      fax: z.string().nullable(),
      id: z.string().nullable(),
      logo: z.string().nullable(),
      name: z.string().nullable(),
      orderCount: z.number().nullable(),
      partNumberDisplay: z
        .enum(["Ours First", "Ours Only", "Theirs First", "Theirs Only"])
        .nullable(),
      phone: z.string().nullable(),
      readableId: z.string().nullable(),
      salesContactId: z.string().nullable(),
      status: z.string().nullable(),
      tags: z.array(z.string()).nullable(),
      taxId: z.string().nullable(),
      taxPercent: z.number().nullable(),
      type: z.string().nullable(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable(),
      vatNumber: z.string().nullable(),
      website: z.string().nullable()
    })
    .meta({ table: "customer" }),
  input: z.looseObject({ customerId: z.string() }),
  permission: { "sales.customers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomer(
        ctx.asCaller.supabase,
        input.customerId as never,
        ctx.company.id
      )
    );
  }
});

export const getCustomerContact = defineServiceFn({
  publish: "read",
  title: "Get customer contact",
  output: rows.customerContact
    .pick({
      companyId: true,
      contactId: true,
      customerId: true,
      customerLocationId: true,
      id: true,
      tags: true,
      userId: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      contact: z.object({
        id: z.string(),
        firstName: z.string().nullable(),
        lastName: z.string().nullable(),
        email: z.string().nullable(),
        mobilePhone: z.string().nullable(),
        homePhone: z.string().nullable(),
        workPhone: z.string().nullable(),
        fax: z.string().nullable(),
        title: z.string().nullable(),
        notes: z.string().nullable()
      })
    })
    .meta({ table: "customerContact" }),
  input: z.looseObject({ customerContactId: z.string() }),
  permission: { "sales.customers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerContact(
        ctx.asCaller.supabase,
        input.customerContactId as never,
        ctx.company.id
      )
    );
  }
});

export const getCustomerContacts = defineServiceFn({
  publish: "read",
  title: "Get customer contacts",
  output: z.array(
    rows.customerContact
      .pick({
        companyId: true,
        contactId: true,
        customerId: true,
        customerLocationId: true,
        id: true,
        tags: true,
        userId: true
      })
      .extend({
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        contact: z.object({
          id: z.string(),
          fullName: z.string().nullable(),
          firstName: z.string().nullable(),
          lastName: z.string().nullable(),
          email: z.string().nullable(),
          mobilePhone: z.string().nullable(),
          homePhone: z.string().nullable(),
          workPhone: z.string().nullable(),
          fax: z.string().nullable(),
          title: z.string().nullable(),
          notes: z.string().nullable()
        }),
        user: z
          .object({
            id: z.string(),
            active: z.boolean().nullable()
          })
          .nullable()
      })
      .meta({ table: "customerContact" })
  ),
  input: z.looseObject({ customerId: z.string() }),
  permission: { "sales.customers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerContacts(
        ctx.asCaller.supabase,
        input.customerId as never,
        ctx.company.id
      )
    );
  }
});

export const getCustomerItemPriceOverride = defineServiceFn({
  publish: "read",
  title: "Get customer item price override",
  output: rows.customerItemPriceOverride
    .pick({
      id: true,
      notes: true,
      validFrom: true,
      validTo: true,
      applyRulesOnTop: true
    })
    .extend({
      quantity: z.number(),
      overridePrice: z.number()
    })
    .meta({ table: "customerItemPriceOverride" }),
  input: z.looseObject({
    customerId: z.string(),
    itemId: z.string(),
    quantity: z.number().optional(),
    date: z.string().optional()
  }),
  permission: { "sales.priceLists": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerItemPriceOverride(
        ctx.asCaller.supabase,
        input.customerId as never,
        input.itemId as never,
        ctx.company.id,
        input.quantity as never,
        input.date as never
      )
    );
  }
});

export const getCustomerLocation = defineServiceFn({
  publish: "read",
  title: "Get customer location",
  output: z
    .object({
      addressId: z.string(),
      companyId: z.string(),
      customerId: z.string(),
      customFields: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      id: z.string(),
      name: z.string(),
      tags: z.array(z.string()).nullable(),
      taxCodeId: z.string().nullable(),
      address: z.object({
        addressLine1: z.string().nullable(),
        addressLine2: z.string().nullable(),
        city: z.string().nullable(),
        country: z
          .object({
            alpha2: z.string(),
            name: z.string()
          })
          .nullable(),
        countryCode: z.string().nullable(),
        id: z.string(),
        postalCode: z.string().nullable(),
        stateProvince: z.string().nullable()
      })
    })
    .meta({ table: "customerLocation" }),
  input: z.looseObject({ customerLocationId: z.string() }),
  permission: { "sales.customers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerLocation(
        ctx.asCaller.supabase,
        input.customerLocationId as never,
        ctx.company.id
      )
    );
  }
});

export const getCustomerLocations = defineServiceFn({
  publish: "read",
  title: "Get customer locations",
  output: z.array(
    z
      .object({
        addressId: z.string(),
        companyId: z.string(),
        customerId: z.string(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        id: z.string(),
        name: z.string(),
        tags: z.array(z.string()).nullable(),
        taxCodeId: z.string().nullable(),
        address: z.object({
          addressLine1: z.string().nullable(),
          addressLine2: z.string().nullable(),
          city: z.string().nullable(),
          country: z
            .object({
              alpha2: z.string(),
              name: z.string()
            })
            .nullable(),
          id: z.string(),
          postalCode: z.string().nullable(),
          stateProvince: z.string().nullable()
        })
      })
      .meta({ table: "customerLocation" })
  ),
  input: z.looseObject({ customerId: z.string() }),
  permission: { "sales.customers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerLocations(
        ctx.asCaller.supabase,
        input.customerId as never,
        ctx.company.id
      )
    );
  }
});

export const getCustomerPayment = defineServiceFn({
  publish: "read",
  title: "Get customer payment",
  output: rows.customerPayment,
  input: z.looseObject({ customerId: z.string() }),
  permission: { "sales.customers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerPayment(
        ctx.asCaller.supabase,
        input.customerId as never,
        ctx.company.id
      )
    );
  }
});

export const getCustomerShipping = defineServiceFn({
  publish: "read",
  title: "Get customer shipping",
  output: rows.customerShipping,
  input: z.looseObject({ customerId: z.string() }),
  permission: { "sales.customers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerShipping(
        ctx.asCaller.supabase,
        input.customerId as never,
        ctx.company.id
      )
    );
  }
});

export const assignCustomerTaxCode = defineServiceFn({
  publish: true,
  title: "Assign a tax code to customers",
  description: `Sets the tax code (\`customerTax.taxCodeId\`) of each customer to one active
tax code of the company (Customers → Assign Tax Code). New sales lines for
these customers default to it, unless a ship-to location has its own.`,
  output: z.object({
    ids: z.array(z.string())
  }),
  input: z.object({
    ids: z.array(z.string()).describe("The customers to update."),
    taxCodeId: z
      .string()
      .min(1, { message: "Select a tax code" })
      .describe("An active tax code of the company.")
  }),
  permission: { "sales.customers": "Edit" },

  async run(ctx, { ids, taxCodeId: value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const [taxCode, customers] = await Promise.all([
      client
        .from("taxCode")
        .select("id")
        .eq("id", value)
        .eq("companyId", companyId)
        .eq("active", true)
        .maybeSingle(),
      client
        .from("customer")
        .select("id")
        .in("id", ids)
        .eq("companyId", companyId)
    ]);
    if (taxCode.error) {
      return ctx.error(
        "internal",
        "Failed to load the tax code",
        taxCode.error
      );
    }
    if (!taxCode.data) return ctx.error("notFound", "Tax code not found");
    if (customers.error) {
      return ctx.error(
        "internal",
        "Failed to load the customers",
        customers.error
      );
    }
    const customerIds = customers.data.map((customer) => customer.id);
    if (customerIds.length === 0) {
      return ctx.error("notFound", "No customers found");
    }

    const update = await service.upsertCustomersTaxCode(ctx.asSystem.supabase, {
      companyId,
      userId: ctx.auditUserId,
      customerIds,
      taxCodeId: taxCode.data.id
    });
    if (update.error) {
      return ctx.error(
        "internal",
        "Failed to update the customers",
        update.error
      );
    }
    return { ids: customerIds };
  }
});

export const getCustomerTax = defineServiceFn({
  publish: "read",
  title: "Get customer tax",
  output: rows.customerTax,
  input: z.looseObject({ customerId: z.string() }),
  permission: { "sales.customers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerTax(
        ctx.asCaller.supabase,
        input.customerId as never,
        ctx.company.id
      )
    );
  }
});

export const getCustomers = defineServiceFn({
  publish: "read",
  title: "Get customers",
  output: z
    .array(
      rows.customers
        .pick({
          id: true,
          readableId: true,
          name: true,
          customerTypeId: true,
          status: true,
          type: true,
          accountManagerId: true,
          tags: true,
          website: true,
          currencyCode: true,
          phone: true,
          fax: true,
          companyId: true,
          createdAt: true,
          createdBy: true,
          updatedAt: true,
          updatedBy: true
        })
        .extend({
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "customer" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "sales.customers": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getCustomers(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getCustomersList = defineServiceFn({
  publish: "read",
  title: "Get customers list",
  output: z.array(
    rows.customer.pick({ id: true, name: true }).meta({ table: "customer" })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: { "sales.customers": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCustomersList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getCustomerStatus = defineServiceFn({
  publish: "read",
  title: "Get customer status",
  output: z
    .object({
      color: z.string().nullable(),
      companyId: z.string(),
      createdAt: z.string(),
      createdBy: z.string(),
      customFields: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      id: z.string(),
      name: z.string(),
      tags: z.array(z.string()).nullable(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable()
    })
    .meta({ table: "customerStatus" }),
  input: z.looseObject({ customerStatusId: z.string() }),
  permission: { "sales.statuses": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerStatus(
        ctx.asCaller.supabase,
        input.customerStatusId as never
      )
    );
  }
});

export const getCustomerStatuses = defineServiceFn({
  publish: "read",
  title: "Get customer statuses",
  output: z.array(
    z
      .object({
        color: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        id: z.string(),
        name: z.string()
      })
      .meta({ table: "customerStatus" })
  ),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: "employee",
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getCustomerStatuses(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getCustomerStatusesList = defineServiceFn({
  publish: "read",
  title: "Get customer statuses list",
  output: z.array(
    z
      .object({
        color: z.string().nullable(),
        id: z.string(),
        name: z.string()
      })
      .meta({ table: "customerStatus" })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCustomerStatusesList(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

export const getCustomerType = defineServiceFn({
  publish: "read",
  title: "Get customer type",
  output: rows.customerType
    .pick({
      companyId: true,
      createdAt: true,
      createdBy: true,
      id: true,
      name: true,
      protected: true,
      tags: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "customerType" }),
  input: z.looseObject({ customerTypeId: z.string() }),
  permission: { "sales.types": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerType(
        ctx.asCaller.supabase,
        input.customerTypeId as never
      )
    );
  }
});

export const getCustomerTypes = defineServiceFn({
  publish: "read",
  title: "Get customer types",
  output: z
    .array(
      rows.customerType
        .pick({
          companyId: true,
          createdAt: true,
          createdBy: true,
          id: true,
          name: true,
          protected: true,
          tags: true,
          updatedAt: true,
          updatedBy: true
        })
        .extend({
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "customerType" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: "employee",
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getCustomerTypes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getCustomerTypesList = defineServiceFn({
  publish: "read",
  title: "Get customer types list",
  output: z.array(
    rows.customerType
      .pick({ id: true, name: true })
      .meta({ table: "customerType" })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: { "sales.types": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCustomerTypesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getExternalSalesOrderLines = defineServiceFn({
  publish: "read",
  title: "Get external sales order lines",
  output: z
    .array(
      z.object({
        customerContactName: z.string(),
        customerEngineeringContactName: z.string(),
        customerId: z.string(),
        customerReference: z.string(),
        jobOperations: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        jobProductionQuantity: z.number(),
        jobQuantityComplete: z.number(),
        jobQuantityShipped: z.number(),
        jobStatus: z.enum([
          "Cancelled",
          "Closed",
          "Completed",
          "Draft",
          "Due Today",
          "In Progress",
          "Overdue",
          "Paused",
          "Planned",
          "Ready"
        ]),
        locationId: z.string(),
        orderDate: z.string(),
        promisedDate: z.string(),
        quantityInvoiced: z.number(),
        quantitySent: z.number(),
        quantityToSend: z.number(),
        readableId: z.string(),
        readableIdWithRevision: z.string(),
        receiptPromisedDate: z.string(),
        receiptRequestedDate: z.string(),
        revision: z.string(),
        saleQuantity: z.number(),
        salesOrderId: z.string(),
        salesOrderStatus: z.enum([
          "Cancelled",
          "Closed",
          "Completed",
          "Confirmed",
          "Draft",
          "In Progress",
          "Invoiced",
          "Needs Approval",
          "To Invoice",
          "To Ship",
          "To Ship and Invoice"
        ]),
        thumbnailPath: z.string(),
        unitOfMeasureCode: z.string(),
        unitPrice: z.number()
      })
    )
    .nullable(),
  input: z.looseObject({
    customerId: z.string(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "sales.salesOrders": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getExternalSalesOrderLines(
        ctx.asCaller.supabase,
        input.customerId as never,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getModelByQuoteLineId = defineServiceFn({
  publish: "read",
  title: "Get model by quote line id",
  input: z.looseObject({ quoteLineId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return await service.getModelByQuoteLineId(
      ctx.asCaller.supabase,
      input.quoteLineId as never
    );
  }
});

export const getNoQuoteReason = defineServiceFn({
  publish: "read",
  title: "Get no quote reason",
  output: rows.noQuoteReason
    .pick({
      companyId: true,
      createdAt: true,
      createdBy: true,
      id: true,
      name: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "noQuoteReason" }),
  input: z.looseObject({ noQuoteReasonId: z.string() }),
  permission: { "sales.noQuoteReasons": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getNoQuoteReason(
        ctx.asCaller.supabase,
        input.noQuoteReasonId as never
      )
    );
  }
});

export const getNoQuoteReasons = defineServiceFn({
  publish: "read",
  title: "Get no quote reasons",
  output: z
    .array(
      rows.noQuoteReason
        .pick({
          companyId: true,
          createdAt: true,
          createdBy: true,
          id: true,
          name: true,
          updatedAt: true,
          updatedBy: true
        })
        .extend({
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "noQuoteReason" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "sales.noQuoteReasons": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getNoQuoteReasons(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getOpportunity = defineServiceFn({
  publish: "read",
  title: "Get opportunity",
  output: z.object({
    id: z.string(),
    companyId: z.string(),
    purchaseOrderDocumentPath: z.string(),
    requestForQuoteDocumentPath: z.string(),
    salesRfqs: z.array(
      z.object({
        assignee: z.string().nullable(),
        companyId: z.string().nullable(),
        completedDate: z.string().nullable(),
        createdAt: z.string().nullable(),
        createdBy: z.string().nullable(),
        customerContactId: z.string().nullable(),
        customerEngineeringContactId: z.string().nullable(),
        customerId: z.string().nullable(),
        customerLocationId: z.string().nullable(),
        customerReference: z.string().nullable(),
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        employeeId: z.string().nullable(),
        expirationDate: z.string().nullable(),
        externalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        id: z.string().nullable(),
        internalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        locationId: z.string().nullable(),
        locationName: z.string().nullable(),
        noQuoteReasonId: z.string().nullable(),
        opportunityId: z.string().nullable(),
        revisionId: z.number().nullable(),
        rfqDate: z.string().nullable(),
        rfqId: z.string().nullable(),
        salesPersonId: z.string().nullable(),
        status: z
          .enum(["Closed", "Draft", "Quoted", "Ready for Quote"])
          .nullable(),
        tags: z.array(z.string()).nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
    ),
    quotes: z.array(
      z.object({
        assignee: z.string().nullable(),
        companyId: z.string().nullable(),
        completedDate: z.string().nullable(),
        completedLines: z.number().nullable(),
        createdAt: z.string().nullable(),
        createdBy: z.string().nullable(),
        currencyCode: z.string().nullable(),
        customerContactId: z.string().nullable(),
        customerEngineeringContactId: z.string().nullable(),
        customerId: z.string().nullable(),
        customerLocationId: z.string().nullable(),
        customerReference: z.string().nullable(),
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        digitalQuoteAcceptedBy: z.string().nullable(),
        digitalQuoteAcceptedByEmail: z.string().nullable(),
        digitalQuoteRejectedBy: z.string().nullable(),
        digitalQuoteRejectedByEmail: z.string().nullable(),
        dueDate: z.string().nullable(),
        estimatorId: z.string().nullable(),
        exchangeRate: z.number().nullable(),
        exchangeRateUpdatedAt: z.string().nullable(),
        expirationDate: z.string().nullable(),
        externalLinkId: z.string().nullable(),
        externalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        id: z.string().nullable(),
        internalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        itemType: z
          .enum([
            "Consumable",
            "Fixture",
            "Material",
            "Part",
            "Service",
            "Tool"
          ])
          .nullable(),
        lines: z.number().nullable(),
        locationId: z.string().nullable(),
        locationName: z.string().nullable(),
        opportunityId: z.string().nullable(),
        quoteId: z.string().nullable(),
        revisionId: z.number().nullable(),
        salesPersonId: z.string().nullable(),
        shippingCost: z.number().nullable(),
        status: z
          .enum([
            "Cancelled",
            "Draft",
            "Expired",
            "Lost",
            "Ordered",
            "Partial",
            "Sent"
          ])
          .nullable(),
        tags: z.array(z.string()).nullable(),
        thumbnailPath: z.string().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable(),
        searchLines: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      })
    ),
    salesOrders: z.array(
      z.object({
        assignee: z.string().nullable(),
        closedAt: z.string().nullable(),
        closedBy: z.string().nullable(),
        companyId: z.string().nullable(),
        completedDate: z.string().nullable(),
        createdAt: z.string().nullable(),
        createdBy: z.string().nullable(),
        currencyCode: z.string().nullable(),
        customerContactId: z.string().nullable(),
        customerEngineeringContactId: z.string().nullable(),
        customerId: z.string().nullable(),
        customerLocationId: z.string().nullable(),
        customerReference: z.string().nullable(),
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        displayStatus: z
          .enum([
            "Cancelled",
            "Closed",
            "Completed",
            "Confirmed",
            "Draft",
            "In Progress",
            "Invoiced",
            "Needs Approval",
            "To Invoice",
            "To Ship",
            "To Ship and Invoice"
          ])
          .nullable(),
        dropShipment: z.boolean().nullable(),
        exchangeRate: z.number().nullable(),
        exchangeRateUpdatedAt: z.string().nullable(),
        externalId: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        externalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        id: z.string().nullable(),
        incoterm: z
          .enum([
            "CFR",
            "CIF",
            "CIP",
            "CPT",
            "DAP",
            "DDP",
            "DPU",
            "EXW",
            "FAS",
            "FCA",
            "FOB"
          ])
          .nullable(),
        incotermLocation: z.string().nullable(),
        internalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        itemType: z
          .enum([
            "Consumable",
            "Fixture",
            "Material",
            "Part",
            "Service",
            "Tool"
          ])
          .nullable(),
        jobs: z
          .array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          )
          .nullable(),
        lines: z
          .array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          )
          .nullable(),
        locationId: z.string().nullable(),
        opportunityId: z.string().nullable(),
        orderDate: z.string().nullable(),
        orderTotal: z.number().nullable(),
        paymentTermId: z.string().nullable(),
        receiptPromisedDate: z.string().nullable(),
        receiptRequestedDate: z.string().nullable(),
        revisionId: z.number().nullable(),
        salesOrderId: z.string().nullable(),
        salesPersonId: z.string().nullable(),
        sentCompleteDate: z.string().nullable(),
        shippingCost: z.number().nullable(),
        shippingMethodId: z.string().nullable(),
        shippingTermName: z.string().nullable(),
        status: z
          .enum([
            "Cancelled",
            "Closed",
            "Completed",
            "Confirmed",
            "Draft",
            "In Progress",
            "Invoiced",
            "Needs Approval",
            "To Invoice",
            "To Ship",
            "To Ship and Invoice"
          ])
          .nullable(),
        thumbnailPath: z.string().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
    )
  }),
  input: z.looseObject({ opportunityId: z.string().nullable() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getOpportunity(
        ctx.asCaller.supabase,
        input.opportunityId as never
      )
    );
  }
});

export const getOpportunityDocuments = defineServiceFn({
  publish: "read",
  title: "Get opportunity documents",
  output: z.array(
    z.object({
      bucket: z.string(),
      name: z.string(),
      id: z.string().nullable(),
      updated_at: z.string().nullable(),
      created_at: z.string().nullable(),
      last_accessed_at: z.string().nullable(),
      metadata: z
        .object({
          eTag: z.string(),
          size: z.number(),
          mimetype: z.string(),
          cacheControl: z.string(),
          lastModified: z.string(),
          contentLength: z.number(),
          httpStatusCode: z.number()
        })
        .nullable(),
      bucket_id: z.string().nullable().optional(),
      owner: z.string().nullable().optional(),
      buckets: z
        .object({
          id: z.string(),
          type: z
            .union([
              z.unknown(),
              z.literal("STANDARD"),
              z.literal("ANALYTICS"),
              z.null()
            ])
            .optional(),
          name: z.string(),
          owner: z.string(),
          file_size_limit: z.number().nullable().optional(),
          allowed_mime_types: z.array(z.string()).nullable().optional(),
          created_at: z.string(),
          updated_at: z.string(),
          public: z.boolean(),
          versioning_status: z
            .enum(["DISABLED", "ENABLED", "SUSPENDED"])
            .nullable()
            .optional()
        })
        .nullable()
        .optional(),
      version: z.string().nullable().optional(),
      archived_at: z.string().nullable().optional(),
      is_delete_marker: z.boolean().nullable().optional(),
      is_versioned: z.boolean().nullable().optional()
    })
  ),
  input: z.looseObject({ opportunityId: z.string() }),
  // Read for an invoice too: a cross-module reader.
  permission: {
    anyOf: [{ "sales.quotes": "View" }, { "invoicing.salesInvoices": "View" }]
  },
  async run(ctx, input) {
    return await service.getOpportunityDocuments(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.opportunityId as never
    );
  }
});

export const getOpportunityLineDocuments = defineServiceFn({
  publish: "read",
  title: "Get opportunity line documents",
  output: z.array(
    z.object({
      bucket: z.string(),
      name: z.string(),
      id: z.string().nullable(),
      updated_at: z.string().nullable(),
      created_at: z.string().nullable(),
      last_accessed_at: z.string().nullable(),
      metadata: z
        .object({
          eTag: z.string(),
          size: z.number(),
          mimetype: z.string(),
          cacheControl: z.string(),
          lastModified: z.string(),
          contentLength: z.number(),
          httpStatusCode: z.number()
        })
        .nullable(),
      bucket_id: z.string().nullable().optional(),
      owner: z.string().nullable().optional(),
      buckets: z
        .object({
          id: z.string(),
          type: z
            .union([
              z.unknown(),
              z.literal("STANDARD"),
              z.literal("ANALYTICS"),
              z.null()
            ])
            .optional(),
          name: z.string(),
          owner: z.string(),
          file_size_limit: z.number().nullable().optional(),
          allowed_mime_types: z.array(z.string()).nullable().optional(),
          created_at: z.string(),
          updated_at: z.string(),
          public: z.boolean(),
          versioning_status: z
            .enum(["DISABLED", "ENABLED", "SUSPENDED"])
            .nullable()
            .optional()
        })
        .nullable()
        .optional(),
      version: z.string().nullable().optional(),
      archived_at: z.string().nullable().optional(),
      is_delete_marker: z.boolean().nullable().optional(),
      is_versioned: z.boolean().nullable().optional()
    })
  ),
  input: z.looseObject({
    lineId: z.string(),
    itemId: z.string().nullable().optional()
  }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return await service.getOpportunityLineDocuments(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.lineId as never,
      input.itemId as never
    );
  }
});

export const getPricingRule = defineServiceFn({
  publish: "read",
  title: "Get pricing rule",
  output: rows.pricingRule
    .pick({
      active: true,
      amount: true,
      amountType: true,
      companyId: true,
      createdAt: true,
      createdBy: true,
      customerIds: true,
      customerTypeIds: true,
      id: true,
      itemIds: true,
      itemPostingGroupId: true,
      maxQuantity: true,
      minQuantity: true,
      name: true,
      priority: true,
      ruleType: true,
      updatedAt: true,
      updatedBy: true,
      validFrom: true,
      validTo: true
    })
    .extend({
      configurationPrices: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "pricingRule" }),
  input: z.looseObject({ id: z.string() }),
  permission: { "sales.pricingRules": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPricingRule(ctx.asCaller.supabase, input.id as never)
    );
  }
});

export const getPricingRules = defineServiceFn({
  publish: "read",
  title: "Get pricing rules",
  output: z
    .array(
      rows.pricingRule
        .pick({
          active: true,
          amount: true,
          amountType: true,
          companyId: true,
          createdAt: true,
          createdBy: true,
          customerIds: true,
          customerTypeIds: true,
          id: true,
          itemIds: true,
          itemPostingGroupId: true,
          maxQuantity: true,
          minQuantity: true,
          name: true,
          priority: true,
          ruleType: true,
          updatedAt: true,
          updatedBy: true,
          validFrom: true,
          validTo: true
        })
        .extend({
          configurationPrices: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "pricingRule" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().optional()
  }),
  permission: { "sales.pricingRules": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPricingRules(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getQuote = defineServiceFn({
  publish: "read",
  title: "Get quote",
  output: rows.quotes
    .pick({
      assignee: true,
      companyId: true,
      completedDate: true,
      completedLines: true,
      createdAt: true,
      createdBy: true,
      currencyCode: true,
      customerContactId: true,
      customerEngineeringContactId: true,
      customerId: true,
      customerLocationId: true,
      customerReference: true,
      digitalQuoteAcceptedBy: true,
      digitalQuoteAcceptedByEmail: true,
      digitalQuoteRejectedBy: true,
      digitalQuoteRejectedByEmail: true,
      dueDate: true,
      estimatorId: true,
      exchangeRate: true,
      exchangeRateUpdatedAt: true,
      expirationDate: true,
      externalLinkId: true,
      id: true,
      itemType: true,
      lines: true,
      locationId: true,
      locationName: true,
      opportunityId: true,
      quoteId: true,
      revisionId: true,
      salesPersonId: true,
      shippingCost: true,
      status: true,
      tags: true,
      thumbnailPath: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      externalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      internalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      searchLines: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "quote" }),
  input: z.looseObject({ quoteId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuote(ctx.asCaller.supabase, input.quoteId as never)
    );
  }
});

export const getQuotes = defineServiceFn({
  publish: "read",
  title: "Get quotes",
  output: z
    .array(
      rows.quotes
        .pick({
          id: true,
          quoteId: true,
          revisionId: true,
          dueDate: true,
          expirationDate: true,
          status: true,
          salesPersonId: true,
          estimatorId: true,
          customerId: true,
          customerReference: true,
          assignee: true,
          companyId: true,
          createdAt: true,
          createdBy: true,
          updatedAt: true,
          updatedBy: true,
          thumbnailPath: true,
          itemType: true,
          locationName: true,
          lines: true,
          completedLines: true
        })
        .extend({
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "quote" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getQuotes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getQuotesList = defineServiceFn({
  publish: "read",
  title: "Get quotes list",
  output: z.array(
    z.object({
      id: z.string(),
      quoteId: z.string(),
      revisionId: z.string()
    })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: { "sales.quotes": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getQuotesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getQuoteCustomerDetails = defineServiceFn({
  publish: "read",
  title: "Get quote customer details",
  output: rows.quoteCustomerDetails,
  input: z.looseObject({ quoteId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteCustomerDetails(
        ctx.asCaller.supabase,
        input.quoteId as never
      )
    );
  }
});

export const getQuoteLine = defineServiceFn({
  publish: "read",
  title: "Get quote line",
  output: z
    .object({
      additionalCharges: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      autodeskUrn: z.string().nullable(),
      companyId: z.string().nullable(),
      configuration: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      createdBy: z.string().nullable(),
      customerPartId: z.string().nullable(),
      customerPartRevision: z.string().nullable(),
      customFields: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      description: z.string().nullable(),
      estimatorId: z.string().nullable(),
      externalNotes: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      id: z.string().nullable(),
      internalNotes: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      itemId: z.string().nullable(),
      itemReadableId: z.string().nullable(),
      itemType: z.string().nullable(),
      locationId: z.string().nullable(),
      methodType: z
        .enum(["Make to Order", "Pull from Inventory", "Purchase to Order"])
        .nullable(),
      modelId: z.string().nullable(),
      modelName: z.string().nullable(),
      modelPath: z.string().nullable(),
      modelSize: z.number().nullable(),
      modelUploadId: z.string().nullable(),
      noQuoteReason: z.string().nullable(),
      partNumberDisplay: z
        .enum(["Ours First", "Ours Only", "Theirs First", "Theirs Only"])
        .nullable(),
      priceTrace: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      pricingRuleId: z.string().nullable(),
      quantity: z.array(z.number()).nullable(),
      quoteId: z.string().nullable(),
      quoteRevisionId: z.number().nullable(),
      sortOrder: z.number().nullable(),
      status: z
        .enum(["Complete", "In Progress", "No Quote", "Not Started"])
        .nullable(),
      tags: z.array(z.string()).nullable(),
      taxCodeId: z.string().nullable(),
      taxPercent: z.number().nullable(),
      thumbnailPath: z.string().nullable(),
      unitCost: z.number().nullable(),
      unitOfMeasureCode: z.string().nullable(),
      unitPricePrecision: z.number().nullable(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable()
    })
    .meta({ table: "quoteLine" }),
  input: z.looseObject({ quoteLineId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteLine(
        ctx.asCaller.supabase,
        input.quoteLineId as never
      )
    );
  }
});

export const getQuoteLinesList = defineServiceFn({
  publish: "read",
  title: "Get quote lines list",
  output: z.array(
    z.object({
      id: z.string(),
      description: z.string(),
      readableIdWithRevision: z.string().nullable()
    })
  ),
  input: z.looseObject({ quoteId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteLinesList(
        ctx.asCaller.supabase,
        input.quoteId as never
      )
    );
  }
});

export const getQuoteMakeMethod = defineServiceFn({
  publish: "read",
  title: "Get quote make method",
  output: rows.quoteMakeMethod
    .pick({
      companyId: true,
      createdAt: true,
      createdBy: true,
      id: true,
      itemId: true,
      parentMaterialId: true,
      quantityPerParent: true,
      quoteId: true,
      quoteLineId: true,
      tags: true,
      updatedAt: true,
      updatedBy: true,
      version: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      itemType: z.enum([
        "Consumable",
        "Fixture",
        "Material",
        "Part",
        "Service",
        "Tool"
      ])
    })
    .meta({ table: "quoteMakeMethod" }),
  input: z.looseObject({ quoteMakeMethodId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteMakeMethod(
        ctx.asCaller.supabase,
        input.quoteMakeMethodId as never
      )
    );
  }
});

export const getRootQuoteMakeMethod = defineServiceFn({
  publish: "read",
  title: "Get root quote make method",
  output: rows.quoteMakeMethod
    .pick({
      companyId: true,
      createdAt: true,
      createdBy: true,
      id: true,
      itemId: true,
      parentMaterialId: true,
      quantityPerParent: true,
      quoteId: true,
      quoteLineId: true,
      tags: true,
      updatedAt: true,
      updatedBy: true,
      version: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      itemType: z.enum([
        "Consumable",
        "Fixture",
        "Material",
        "Part",
        "Service",
        "Tool"
      ])
    })
    .meta({ table: "quoteMakeMethod" }),
  input: z.looseObject({ quoteLineId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRootQuoteMakeMethod(
        ctx.asCaller.supabase,
        input.quoteLineId as never
      )
    );
  }
});

export const getQuoteMethodTrees = defineServiceFn({
  publish: "read",
  title: "Get quote method trees",
  output: z.array(
    z.object({
      id: z.string(),
      data: z.object({
        description: z.string(),
        externalId: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        isRoot: z.boolean(),
        itemId: z.string(),
        itemReadableId: z.string(),
        itemType: z.string(),
        kit: z.boolean(),
        methodMaterialId: z.string(),
        methodType: z.enum([
          "Make to Order",
          "Pull from Inventory",
          "Purchase to Order"
        ]),
        order: z.number(),
        parentMaterialId: z.string(),
        quantity: z.number(),
        quoteId: z.string(),
        quoteLineId: z.string(),
        quoteMakeMethodId: z.string(),
        quoteMaterialMakeMethodId: z.string(),
        replenishmentSystem: z.enum(["Buy", "Buy and Make", "Make"]),
        revision: z.string(),
        storageUnitId: z.string(),
        unitCost: z.number(),
        unitCostSource: z.string(),
        version: z.number()
      }),
      children: z.array(z.record(z.string(), z.unknown()))
    })
  ),
  input: z.looseObject({ quoteId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteMethodTrees(
        ctx.asCaller.supabase,
        input.quoteId as never
      )
    );
  }
});

export const getQuoteLines = defineServiceFn({
  publish: "read",
  title: "Get quote lines",
  output: z.array(
    z
      .object({
        additionalCharges: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        autodeskUrn: z.string().nullable(),
        companyId: z.string().nullable(),
        configuration: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        createdBy: z.string().nullable(),
        customerPartId: z.string().nullable(),
        customerPartRevision: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        description: z.string().nullable(),
        estimatorId: z.string().nullable(),
        externalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        id: z.string().nullable(),
        internalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        itemId: z.string().nullable(),
        itemReadableId: z.string().nullable(),
        itemType: z.string().nullable(),
        locationId: z.string().nullable(),
        methodType: z
          .enum(["Make to Order", "Pull from Inventory", "Purchase to Order"])
          .nullable(),
        modelId: z.string().nullable(),
        modelName: z.string().nullable(),
        modelPath: z.string().nullable(),
        modelSize: z.number().nullable(),
        modelUploadId: z.string().nullable(),
        noQuoteReason: z.string().nullable(),
        partNumberDisplay: z
          .enum(["Ours First", "Ours Only", "Theirs First", "Theirs Only"])
          .nullable(),
        priceTrace: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        pricingRuleId: z.string().nullable(),
        quantity: z.array(z.number()).nullable(),
        quoteId: z.string().nullable(),
        quoteRevisionId: z.number().nullable(),
        sortOrder: z.number().nullable(),
        status: z
          .enum(["Complete", "In Progress", "No Quote", "Not Started"])
          .nullable(),
        tags: z.array(z.string()).nullable(),
        taxCodeId: z.string().nullable(),
        taxPercent: z.number().nullable(),
        thumbnailPath: z.string().nullable(),
        unitCost: z.number().nullable(),
        unitOfMeasureCode: z.string().nullable(),
        unitPricePrecision: z.number().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
      .meta({ table: "quoteLine" })
  ),
  input: z.looseObject({ quoteId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await utils.getQuoteLines(ctx.asCaller.supabase, input.quoteId as never)
    );
  }
});

export const getQuoteByExternalId = defineServiceFn({
  publish: "read",
  title: "Get quote by external id",
  output: z
    .object({
      assignee: z.string().nullable(),
      companyId: z.string(),
      completedDate: z.string().nullable(),
      createdAt: z.string(),
      createdBy: z.string(),
      currencyCode: z.string().nullable(),
      customerContactId: z.string().nullable(),
      customerEngineeringContactId: z.string().nullable(),
      customerId: z.string(),
      customerLocationId: z.string().nullable(),
      customerReference: z.string().nullable(),
      customFields: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      digitalQuoteAcceptedBy: z.string().nullable(),
      digitalQuoteAcceptedByEmail: z.string().nullable(),
      digitalQuoteRejectedBy: z.string().nullable(),
      digitalQuoteRejectedByEmail: z.string().nullable(),
      dueDate: z.string().nullable(),
      emailOrderOnAcceptance: z.boolean(),
      estimatorId: z.string().nullable(),
      exchangeRate: z.number().nullable(),
      exchangeRateUpdatedAt: z.string().nullable(),
      expirationDate: z.string().nullable(),
      externalLinkId: z.string().nullable(),
      externalNotes: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      id: z.string(),
      internalNotes: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      locationId: z.string().nullable(),
      opportunityId: z.string().nullable(),
      quoteId: z.string(),
      revisionId: z.number(),
      salesPersonId: z.string().nullable(),
      sendViaEmail: z.boolean(),
      status: z.enum([
        "Cancelled",
        "Draft",
        "Expired",
        "Lost",
        "Ordered",
        "Partial",
        "Sent"
      ]),
      tags: z.array(z.string()).nullable(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable()
    })
    .meta({ table: "quote" }),
  input: z.looseObject({ externalId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteByExternalId(
        ctx.asCaller.supabase,
        input.externalId as never
      )
    );
  }
});

export const getQuoteLinePrices = defineServiceFn({
  publish: "read",
  title: "Get quote line prices",
  output: z.array(
    rows.quoteLinePrice
      .pick({
        companyId: true,
        convertedNetExtendedPrice: true,
        convertedNetUnitPrice: true,
        convertedShippingCost: true,
        convertedUnitPrice: true,
        createdAt: true,
        createdBy: true,
        discountPercent: true,
        exchangeRate: true,
        leadTime: true,
        netExtendedPrice: true,
        netUnitPrice: true,
        priceSource: true,
        quantity: true,
        quoteId: true,
        quoteLineId: true,
        shippingCost: true,
        unitPrice: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        categoryMarkups: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        priceTrace: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      })
      .meta({ table: "quoteLinePrice" })
  ),
  input: z.looseObject({ quoteLineId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteLinePrices(
        ctx.asCaller.supabase,
        input.quoteLineId as never
      )
    );
  }
});

export const getQuoteLinePricesByQuoteId = defineServiceFn({
  publish: "read",
  title: "Get quote line prices by quote id",
  output: z.array(
    rows.quoteLinePrice
      .pick({
        companyId: true,
        convertedNetExtendedPrice: true,
        convertedNetUnitPrice: true,
        convertedShippingCost: true,
        convertedUnitPrice: true,
        createdAt: true,
        createdBy: true,
        discountPercent: true,
        exchangeRate: true,
        leadTime: true,
        netExtendedPrice: true,
        netUnitPrice: true,
        priceSource: true,
        quantity: true,
        quoteId: true,
        quoteLineId: true,
        shippingCost: true,
        unitPrice: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        categoryMarkups: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        priceTrace: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      })
      .meta({ table: "quoteLinePrice" })
  ),
  input: z.looseObject({ quoteId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await utils.getQuoteLinePricesByQuoteId(
        ctx.asCaller.supabase,
        input.quoteId as never
      )
    );
  }
});

export const getQuoteMaterialsByMethodId = defineServiceFn({
  publish: "read",
  title: "Get quote materials by method id",
  output: z.array(
    rows.quoteMaterial
      .pick({
        companyId: true,
        createdAt: true,
        createdBy: true,
        description: true,
        id: true,
        itemId: true,
        itemType: true,
        kit: true,
        methodType: true,
        order: true,
        productionQuantity: true,
        quantity: true,
        quoteId: true,
        quoteLineId: true,
        quoteMakeMethodId: true,
        quoteOperationId: true,
        scrapQuantity: true,
        storageUnitId: true,
        tags: true,
        unitCost: true,
        unitCostSource: true,
        unitOfMeasureCode: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        item: z.object({
          name: z.string(),
          itemTrackingType: z.enum([
            "Batch",
            "Inventory",
            "Non-Inventory",
            "Serial"
          ]),
          replenishmentSystem: z.enum(["Buy", "Buy and Make", "Make"])
        })
      })
      .meta({ table: "quoteMaterial" })
  ),
  input: z.looseObject({ quoteMakeMethodId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteMaterialsByMethodId(
        ctx.asCaller.supabase,
        input.quoteMakeMethodId as never
      )
    );
  }
});

export const getQuoteOperationsByLine = defineServiceFn({
  publish: "read",
  title: "Get quote operations by line",
  output: z.array(
    rows.quoteOperation
      .pick({
        assemblyInstructionId: true,
        companyId: true,
        createdAt: true,
        createdBy: true,
        description: true,
        id: true,
        inspectionDocumentId: true,
        laborRate: true,
        laborTime: true,
        laborUnit: true,
        machineRate: true,
        machineTime: true,
        machineUnit: true,
        operationLeadTime: true,
        operationMinimumCost: true,
        operationOrder: true,
        operationSupplierProcessId: true,
        operationType: true,
        operationUnitCost: true,
        order: true,
        overheadRate: true,
        procedureId: true,
        processId: true,
        quoteId: true,
        quoteLineId: true,
        quoteMakeMethodId: true,
        setupTime: true,
        setupUnit: true,
        tags: true,
        updatedAt: true,
        updatedBy: true,
        workCenterId: true,
        workInstruction: true
      })
      .extend({
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      })
      .meta({ table: "quoteOperation" })
  ),
  input: z.looseObject({ quoteLineId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteOperationsByLine(
        ctx.asCaller.supabase,
        input.quoteLineId as never
      )
    );
  }
});

export const getQuoteOperationsByMethodId = defineServiceFn({
  publish: "read",
  title: "Get quote operations by method id",
  output: z.array(
    z
      .object({
        assemblyInstructionId: z.string().nullable(),
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        description: z.string().nullable(),
        id: z.string(),
        inspectionDocumentId: z.string().nullable(),
        laborRate: z.number(),
        laborTime: z.number(),
        laborUnit: z.enum([
          "Hours/100 Pieces",
          "Hours/1000 Pieces",
          "Hours/Piece",
          "Minutes/100 Pieces",
          "Minutes/1000 Pieces",
          "Minutes/Piece",
          "Pieces/Hour",
          "Pieces/Minute",
          "Seconds/Piece",
          "Total Hours",
          "Total Minutes"
        ]),
        machineRate: z.number().nullable(),
        machineTime: z.number(),
        machineUnit: z.enum([
          "Hours/100 Pieces",
          "Hours/1000 Pieces",
          "Hours/Piece",
          "Minutes/100 Pieces",
          "Minutes/1000 Pieces",
          "Minutes/Piece",
          "Pieces/Hour",
          "Pieces/Minute",
          "Seconds/Piece",
          "Total Hours",
          "Total Minutes"
        ]),
        operationLeadTime: z.number(),
        operationMinimumCost: z.number(),
        operationOrder: z.enum(["After Previous", "With Previous"]),
        operationSupplierProcessId: z.string().nullable(),
        operationType: z.enum([
          "Assembly",
          "Inspection",
          "Outside Processing",
          "Process"
        ]),
        operationUnitCost: z.number(),
        order: z.number(),
        overheadRate: z.number(),
        procedureId: z.string().nullable(),
        processId: z.string(),
        quoteId: z.string(),
        quoteLineId: z.string(),
        quoteMakeMethodId: z.string().nullable(),
        setupTime: z.number(),
        setupUnit: z.enum([
          "Hours/100 Pieces",
          "Hours/1000 Pieces",
          "Hours/Piece",
          "Minutes/100 Pieces",
          "Minutes/1000 Pieces",
          "Minutes/Piece",
          "Pieces/Hour",
          "Pieces/Minute",
          "Seconds/Piece",
          "Total Hours",
          "Total Minutes"
        ]),
        tags: z.array(z.string()).nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable(),
        workCenterId: z.string().nullable(),
        workInstruction: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        quoteOperationParameter: z.array(
          z.object({
            companyId: z.string(),
            createdAt: z.string(),
            createdBy: z.string(),
            id: z.string(),
            key: z.string(),
            operationId: z.string(),
            updatedAt: z.string().nullable(),
            updatedBy: z.string().nullable(),
            value: z.string()
          })
        ),
        quoteOperationStep: z.array(
          z.object({
            companyId: z.string(),
            createdAt: z.string(),
            createdBy: z.string(),
            description: z
              .union([
                z.record(z.string(), z.unknown().nullable()),
                z.array(z.unknown().nullable()),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable(),
            fileTypes: z.array(z.string()).nullable(),
            id: z.string(),
            listValues: z.array(z.string()).nullable(),
            maxValue: z.number().nullable(),
            minValue: z.number().nullable(),
            name: z.string(),
            operationId: z.string(),
            photoCaptures: z
              .union([
                z.record(z.string(), z.unknown().nullable()),
                z.array(z.unknown().nullable()),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable(),
            required: z.boolean().nullable(),
            sortOrder: z.number(),
            type: z.enum([
              "Checkbox",
              "File",
              "Inspection",
              "List",
              "Measurement",
              "Person",
              "Task",
              "Timestamp",
              "Value"
            ]),
            unitOfMeasureCode: z.string().nullable(),
            updatedAt: z.string().nullable(),
            updatedBy: z.string().nullable()
          })
        ),
        quoteOperationTool: z.array(
          z.object({
            companyId: z.string(),
            createdAt: z.string(),
            createdBy: z.string(),
            id: z.string(),
            operationId: z.string(),
            quantity: z.number(),
            toolId: z.string(),
            updatedAt: z.string(),
            updatedBy: z.string().nullable()
          })
        )
      })
      .meta({ table: "quoteOperation" })
  ),
  input: z.looseObject({ quoteMakeMethodId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteOperationsByMethodId(
        ctx.asCaller.supabase,
        input.quoteMakeMethodId as never
      )
    );
  }
});

export const getQuotePayment = defineServiceFn({
  publish: "read",
  title: "Get quote payment",
  output: z.object({
    companyId: z.string(),
    customFields: z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.record(
        z.string(),
        z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(z.string(), z.unknown()),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      ),
      z.array(
        z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      ),
      z.null()
    ]),
    id: z.string(),
    invoiceCustomerContactId: z.string().nullable(),
    invoiceCustomerId: z.string().nullable(),
    invoiceCustomerLocationId: z.string().nullable(),
    paymentTermId: z.string().nullable(),
    updatedAt: z.string().nullable(),
    updatedBy: z.string().nullable()
  }),
  input: z.looseObject({ quoteId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuotePayment(
        ctx.asCaller.supabase,
        input.quoteId as never
      )
    );
  }
});

export const getQuoteShipment = defineServiceFn({
  publish: "read",
  title: "Get quote shipment",
  output: rows.quoteShipment,
  input: z.looseObject({ quoteId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteShipment(
        ctx.asCaller.supabase,
        input.quoteId as never
      )
    );
  }
});

export const getRelatedPricesForQuoteLine = defineServiceFn({
  publish: "read",
  title: "Get related prices for quote line",
  output: z.object({
    historicalQuoteLinePrices: z
      .array(
        z.object({
          additionalCharges: z
            .union([
              z.record(
                z.string(),
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.array(
                z
                  .union([
                    z.record(z.string(), z.unknown()),
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.string()
            ])
            .nullable(),
          autodeskUrn: z.string().nullable(),
          companyId: z.string().nullable(),
          configuration: z
            .union([
              z.record(
                z.string(),
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.array(
                z
                  .union([
                    z.record(z.string(), z.unknown()),
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.string()
            ])
            .nullable(),
          createdBy: z.string().nullable(),
          customerId: z.string().nullable(),
          customerPartId: z.string().nullable(),
          customerPartRevision: z.string().nullable(),
          customFields: z
            .union([
              z.record(
                z.string(),
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.array(
                z
                  .union([
                    z.record(z.string(), z.unknown()),
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.string()
            ])
            .nullable(),
          description: z.string().nullable(),
          estimatorId: z.string().nullable(),
          externalNotes: z
            .union([
              z.record(
                z.string(),
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.array(
                z
                  .union([
                    z.record(z.string(), z.unknown()),
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.string()
            ])
            .nullable(),
          id: z.string().nullable(),
          internalNotes: z
            .union([
              z.record(
                z.string(),
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.array(
                z
                  .union([
                    z.record(z.string(), z.unknown()),
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.string()
            ])
            .nullable(),
          itemId: z.string().nullable(),
          itemReadableId: z.string().nullable(),
          itemType: z.string().nullable(),
          locationId: z.string().nullable(),
          methodType: z
            .enum(["Make to Order", "Pull from Inventory", "Purchase to Order"])
            .nullable(),
          modelId: z.string().nullable(),
          modelName: z.string().nullable(),
          modelPath: z.string().nullable(),
          modelSize: z.number().nullable(),
          modelUploadId: z.string().nullable(),
          noQuoteReason: z.string().nullable(),
          priceTrace: z
            .union([
              z.record(
                z.string(),
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.array(
                z
                  .union([
                    z.record(z.string(), z.unknown()),
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.string()
            ])
            .nullable(),
          pricingRuleId: z.string().nullable(),
          qty: z.number().nullable(),
          quantity: z.array(z.number()).nullable(),
          quoteCreatedAt: z.string().nullable(),
          quoteId: z.string().nullable(),
          quoteReadableId: z.string().nullable(),
          quoteRevisionId: z.number().nullable(),
          sortOrder: z.number().nullable(),
          status: z
            .enum(["Complete", "In Progress", "No Quote", "Not Started"])
            .nullable(),
          tags: z.array(z.string()).nullable(),
          taxPercent: z.number().nullable(),
          thumbnailPath: z.string().nullable(),
          unitCost: z.number().nullable(),
          unitOfMeasureCode: z.string().nullable(),
          unitPrice: z.number().nullable(),
          unitPricePrecision: z.number().nullable(),
          updatedAt: z.string().nullable(),
          updatedBy: z.string().nullable()
        })
      )
      .nullable(),
    relatedSalesOrderLines: z
      .array(
        z.object({
          accountId: z.string().nullable(),
          addOnCost: z.number().nullable(),
          assetId: z.string().nullable(),
          assetName: z.string().nullable(),
          assetReadableId: z.string().nullable(),
          autodeskUrn: z.string().nullable(),
          companyId: z.string().nullable(),
          configuration: z
            .union([
              z.record(
                z.string(),
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.array(
                z
                  .union([
                    z.record(z.string(), z.unknown()),
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.string()
            ])
            .nullable(),
          convertedAddOnCost: z.number().nullable(),
          convertedNonTaxableAddOnCost: z.number().nullable(),
          convertedShippingCost: z.number().nullable(),
          convertedUnitPrice: z.number().nullable(),
          createdAt: z.string().nullable(),
          createdBy: z.string().nullable(),
          customerId: z.string().nullable(),
          customerPartId: z.string().nullable(),
          customerPartIdFromCustomer: z.string().nullable(),
          customerPartRevision: z.string().nullable(),
          customerPartRevisionFromCustomer: z.string().nullable(),
          customFields: z
            .union([
              z.record(
                z.string(),
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.array(
                z
                  .union([
                    z.record(z.string(), z.unknown()),
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.string()
            ])
            .nullable(),
          deliveryDateCheckedAt: z.string().nullable(),
          deliveryDateConstraint: z
            .enum(["Capacity", "Lead Time", "Stock"])
            .nullable(),
          deliveryDateOverriddenAt: z.string().nullable(),
          deliveryDateOverriddenBy: z.string().nullable(),
          deliveryDateStatus: z.enum(["Met", "Missed", "Pending"]).nullable(),
          description: z.string().nullable(),
          earliestDeliveryDate: z.string().nullable(),
          exchangeRate: z.number().nullable(),
          externalNotes: z
            .union([
              z.record(
                z.string(),
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.array(
                z
                  .union([
                    z.record(z.string(), z.unknown()),
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.string()
            ])
            .nullable(),
          id: z.string().nullable(),
          internalNotes: z
            .union([
              z.record(
                z.string(),
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.array(
                z
                  .union([
                    z.record(z.string(), z.unknown()),
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.string()
            ])
            .nullable(),
          invoicedComplete: z.boolean().nullable(),
          itemId: z.string().nullable(),
          itemReadableId: z.string().nullable(),
          locationId: z.string().nullable(),
          methodType: z
            .enum(["Make to Order", "Pull from Inventory", "Purchase to Order"])
            .nullable(),
          modelId: z.string().nullable(),
          modelName: z.string().nullable(),
          modelPath: z.string().nullable(),
          modelSize: z.number().nullable(),
          modelUploadId: z.string().nullable(),
          nonTaxableAddOnCost: z.number().nullable(),
          orderDate: z.string().nullable(),
          partNumberDisplay: z
            .enum(["Ours First", "Ours Only", "Theirs First", "Theirs Only"])
            .nullable(),
          priceTrace: z
            .union([
              z.record(
                z.string(),
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.array(
                z
                  .union([
                    z.record(z.string(), z.unknown()),
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.string()
            ])
            .nullable(),
          pricingRuleId: z.string().nullable(),
          promisedDate: z.string().nullable(),
          quantityInvoiced: z.number().nullable(),
          quantitySent: z.number().nullable(),
          quantityToInvoice: z.number().nullable(),
          quantityToSend: z.number().nullable(),
          requestedDate: z.string().nullable(),
          saleQuantity: z.number().nullable(),
          salesOrderId: z.string().nullable(),
          salesOrderLineType: z
            .enum([
              "Comment",
              "Consumable",
              "Fixed Asset",
              "Fixture",
              "Material",
              "Part",
              "Service",
              "Tool"
            ])
            .nullable(),
          salesOrderReadableId: z.string().nullable(),
          salesReturnOrderLineId: z.string().nullable(),
          sentComplete: z.boolean().nullable(),
          sentDate: z.string().nullable(),
          serviceEndDate: z.string().nullable(),
          serviceStartDate: z.string().nullable(),
          setupPrice: z.number().nullable(),
          shippingCost: z.number().nullable(),
          sortOrder: z.number().nullable(),
          status: z.enum(["Completed", "In Progress", "Ordered"]).nullable(),
          storageUnitId: z.string().nullable(),
          taxCodeId: z.string().nullable(),
          taxPercent: z.number().nullable(),
          thumbnailPath: z.string().nullable(),
          unitCost: z.number().nullable(),
          unitOfMeasureCode: z.string().nullable(),
          unitPrice: z.number().nullable(),
          updatedAt: z.string().nullable(),
          updatedBy: z.string().nullable()
        })
      )
      .nullable()
  }),
  input: z.looseObject({ itemId: z.string(), quoteId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return await service.getRelatedPricesForQuoteLine(
      ctx.asCaller.supabase,
      input.itemId as never,
      input.quoteId as never
    );
  }
});

export const getSalesDocumentsAssignedToMe = defineServiceFn({
  publish: "read",
  title: "Get sales documents assigned to me",
  description:
    "Only the document types the caller can view: sales orders, quotes and RFQs.",
  output: z.array(
    z.union([
      z.object({
        assignee: z.string().nullable(),
        closedAt: z.string().nullable(),
        closedBy: z.string().nullable(),
        companyId: z.string(),
        completedDate: z.string().nullable(),
        createdAt: z.string(),
        createdBy: z.string(),
        currencyCode: z.string(),
        customerContactId: z.string().nullable(),
        customerEngineeringContactId: z.string().nullable(),
        customerId: z.string(),
        customerLocationId: z.string().nullable(),
        customerReference: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        exchangeRate: z.number().nullable(),
        exchangeRateUpdatedAt: z.string().nullable(),
        externalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        id: z.string(),
        internalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        locationId: z.string().nullable(),
        opportunityId: z.string().nullable(),
        orderDate: z.string().nullable(),
        revisionId: z.number(),
        salesOrderId: z.string(),
        salesPersonId: z.string().nullable(),
        sentCompleteDate: z.string().nullable(),
        status: z.enum([
          "Cancelled",
          "Closed",
          "Completed",
          "Confirmed",
          "Draft",
          "In Progress",
          "Invoiced",
          "Needs Approval",
          "To Invoice",
          "To Ship",
          "To Ship and Invoice"
        ]),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable(),
        type: z.string()
      }),
      z.object({
        assignee: z.string().nullable(),
        companyId: z.string(),
        completedDate: z.string().nullable(),
        createdAt: z.string(),
        createdBy: z.string(),
        currencyCode: z.string().nullable(),
        customerContactId: z.string().nullable(),
        customerEngineeringContactId: z.string().nullable(),
        customerId: z.string(),
        customerLocationId: z.string().nullable(),
        customerReference: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        digitalQuoteAcceptedBy: z.string().nullable(),
        digitalQuoteAcceptedByEmail: z.string().nullable(),
        digitalQuoteRejectedBy: z.string().nullable(),
        digitalQuoteRejectedByEmail: z.string().nullable(),
        dueDate: z.string().nullable(),
        emailOrderOnAcceptance: z.boolean(),
        estimatorId: z.string().nullable(),
        exchangeRate: z.number().nullable(),
        exchangeRateUpdatedAt: z.string().nullable(),
        expirationDate: z.string().nullable(),
        externalLinkId: z.string().nullable(),
        externalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        id: z.string(),
        internalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        locationId: z.string().nullable(),
        opportunityId: z.string().nullable(),
        quoteId: z.string(),
        revisionId: z.number(),
        salesPersonId: z.string().nullable(),
        sendViaEmail: z.boolean(),
        status: z.enum([
          "Cancelled",
          "Draft",
          "Expired",
          "Lost",
          "Ordered",
          "Partial",
          "Sent"
        ]),
        tags: z.array(z.string()).nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable(),
        type: z.string()
      }),
      z.object({
        assignee: z.string().nullable(),
        companyId: z.string(),
        completedDate: z.string().nullable(),
        createdAt: z.string().nullable(),
        createdBy: z.string().nullable(),
        customerContactId: z.string().nullable(),
        customerEngineeringContactId: z.string().nullable(),
        customerId: z.string().nullable(),
        customerLocationId: z.string().nullable(),
        customerReference: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        employeeId: z.string().nullable(),
        expirationDate: z.string().nullable(),
        externalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        id: z.string(),
        internalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        locationId: z.string().nullable(),
        noQuoteReasonId: z.string().nullable(),
        opportunityId: z.string().nullable(),
        revisionId: z.number(),
        rfqDate: z.string(),
        rfqId: z.string(),
        salesPersonId: z.string().nullable(),
        status: z.enum(["Closed", "Draft", "Quoted", "Ready for Quote"]),
        tags: z.array(z.string()).nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable(),
        type: z.string()
      })
    ])
  ),
  input: z.record(z.string(), z.unknown()),
  permission: {
    anyOf: [
      { "sales.salesOrders": "View" },
      { "sales.quotes": "View" },
      { "sales.rfqs": "View" }
    ]
  } as const,
  async run(ctx) {
    const docs = await service.getSalesDocumentsAssignedToMe(
      ctx.asCaller.supabase,
      ctx.auditUserId,
      ctx.company.id
    );
    // RLS reads the whole module, so each type checks its own page.
    const can = {
      salesOrder: ctx.can({ "sales.salesOrders": "View" }),
      quote: ctx.can({ "sales.quotes": "View" }),
      rfq: ctx.can({ "sales.rfqs": "View" })
    };
    return docs.filter((doc) => can[doc.type as keyof typeof can]);
  }
});

export const getSalesOrder = defineServiceFn({
  publish: "read",
  title: "Get sales order",
  output: rows.salesOrders
    .pick({
      assignee: true,
      closedAt: true,
      closedBy: true,
      companyId: true,
      completedDate: true,
      createdAt: true,
      createdBy: true,
      currencyCode: true,
      customerContactId: true,
      customerEngineeringContactId: true,
      customerId: true,
      customerLocationId: true,
      customerReference: true,
      displayStatus: true,
      dropShipment: true,
      exchangeRate: true,
      exchangeRateUpdatedAt: true,
      id: true,
      incoterm: true,
      incotermLocation: true,
      itemType: true,
      jobs: true,
      lines: true,
      locationId: true,
      opportunityId: true,
      orderDate: true,
      orderTotal: true,
      paymentTermId: true,
      receiptPromisedDate: true,
      receiptRequestedDate: true,
      revisionId: true,
      salesOrderId: true,
      salesPersonId: true,
      sentCompleteDate: true,
      shippingCost: true,
      shippingMethodId: true,
      shippingTermName: true,
      status: true,
      thumbnailPath: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      externalId: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      externalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      internalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "salesOrder" }),
  input: z.looseObject({ salesOrderId: z.string() }),
  permission: { "sales.salesOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrder(
        ctx.asCaller.supabase,
        input.salesOrderId as never
      )
    );
  }
});

export const getSalesOrderRelatedItems = defineServiceFn({
  publish: "read",
  title: "Get sales order related items",
  output: z.object({
    jobs: z.array(
      z.object({
        actualTime: z.number().nullable(),
        assignee: z.string().nullable(),
        companyId: z.string(),
        completedDate: z.string().nullable(),
        configuration: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        consumeToProject: z.boolean(),
        createdAt: z.string(),
        createdBy: z.string(),
        customerContractLineId: z.string().nullable(),
        customerId: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        deadlineType: z.enum([
          "ASAP",
          "Hard Deadline",
          "No Deadline",
          "Soft Deadline"
        ]),
        dueDate: z.string().nullable(),
        estimatedTime: z.number().nullable(),
        fixedAssetClassId: z.string().nullable(),
        fixedAssetId: z.string().nullable(),
        id: z.string(),
        itemId: z.string(),
        jobId: z.string(),
        locationId: z.string(),
        modelUploadId: z.string().nullable(),
        notes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        planningGroupId: z.string().nullable(),
        priority: z.number(),
        productionQuantity: z.number().nullable(),
        projectedCompletionAt: z.string().nullable(),
        projectElementId: z.string().nullable(),
        projectId: z.string().nullable(),
        quantity: z.number(),
        quantityComplete: z.number(),
        quantityReceivedToInventory: z.number(),
        quantityShipped: z.number(),
        quoteId: z.string().nullable(),
        quoteLineId: z.string().nullable(),
        receiveToProjectStock: z.boolean(),
        releasedDate: z.string().nullable(),
        salesOrderId: z.string().nullable(),
        salesOrderLineId: z.string().nullable(),
        scheduleOutdatedAt: z.string().nullable(),
        scheduleOutdatedReason: z.string().nullable(),
        scrapQuantity: z.number(),
        secondsToComplete: z.number().nullable(),
        startDate: z.string().nullable(),
        status: z.enum([
          "Cancelled",
          "Closed",
          "Completed",
          "Draft",
          "Due Today",
          "In Progress",
          "Overdue",
          "Paused",
          "Planned",
          "Ready"
        ]),
        storageUnitId: z.string().nullable(),
        tags: z.array(z.string()).nullable(),
        unitOfMeasureCode: z.string(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
    ),
    shipments: z.array(
      z.object({
        assignee: z.string().nullable(),
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        customerId: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        externalDocumentId: z.string().nullable(),
        externalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        id: z.string(),
        internalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        invoiced: z.boolean().nullable(),
        locationId: z.string().nullable(),
        opportunityId: z.string().nullable(),
        postedBy: z.string().nullable(),
        postingDate: z.string().nullable(),
        shipmentId: z.string(),
        shippingMethodId: z.string().nullable(),
        sourceDocument: z
          .enum([
            "Customer Contract",
            "Inbound Transfer",
            "Outbound Transfer",
            "Purchase Invoice",
            "Purchase Order",
            "Purchase Return Order",
            "Rental Agreement",
            "Sales Invoice",
            "Sales Order",
            "Sales Return Order"
          ])
          .nullable(),
        sourceDocumentId: z.string().nullable(),
        sourceDocumentReadableId: z.string().nullable(),
        status: z.enum(["Draft", "Pending", "Posted", "Voided"]),
        supplierId: z.string().nullable(),
        supplierInteractionId: z.string().nullable(),
        tags: z.array(z.string()).nullable(),
        trackingNumber: z.string().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable(),
        shipmentLine: z.array(
          z.object({
            companyId: z.string(),
            createdAt: z.string(),
            createdBy: z.string(),
            customerContractInvoiceLineId: z.string().nullable(),
            fulfillmentId: z.string().nullable(),
            id: z.string(),
            itemId: z.string(),
            lineId: z.string().nullable(),
            locationId: z.string().nullable(),
            orderQuantity: z.number(),
            outstandingQuantity: z.number(),
            partNumberDisplay: z
              .enum(["Ours First", "Ours Only", "Theirs First", "Theirs Only"])
              .nullable(),
            previousInvoiceDate: z.string().nullable(),
            requiresBatchTracking: z.boolean(),
            requiresSerialTracking: z.boolean(),
            serialNumber: z.string().nullable(),
            shipmentId: z.string(),
            shippedQuantity: z.number(),
            storageUnitId: z.string().nullable(),
            unitOfMeasure: z.string(),
            unitPrice: z.number(),
            updatedAt: z.string().nullable(),
            updatedBy: z.string().nullable()
          })
        )
      })
    ),
    invoices: z.array(
      z.object({
        id: z.string(),
        invoiceId: z.string(),
        status: z.enum([
          "Credit Note Issued",
          "Draft",
          "Overdue",
          "Paid",
          "Partially Paid",
          "Pending",
          "Return",
          "Submitted",
          "Voided"
        ])
      })
    ),
    salesReturnOrders: z.array(
      z.object({
        id: z.string(),
        salesReturnOrderId: z.string(),
        status: z.string()
      })
    )
  }),
  input: z.looseObject({ salesOrderId: z.string(), opportunityId: z.string() }),
  permission: { "sales.salesOrders": "View" },
  async run(ctx, input) {
    return await service.getSalesOrderRelatedItems(
      ctx.asCaller.supabase,
      input.salesOrderId as never,
      input.opportunityId as never
    );
  }
});

export const getSalesOrders = defineServiceFn({
  publish: "read",
  title: "Get sales orders",
  output: z
    .array(
      rows.salesOrders
        .pick({
          id: true,
          salesOrderId: true,
          status: true,
          orderDate: true,
          customerId: true,
          customerReference: true,
          assignee: true,
          companyId: true,
          createdAt: true,
          createdBy: true,
          updatedAt: true,
          updatedBy: true,
          locationId: true,
          displayStatus: true,
          thumbnailPath: true,
          itemType: true,
          orderTotal: true,
          jobs: true,
          lines: true,
          paymentTermId: true,
          shippingMethodId: true,
          receiptPromisedDate: true,
          dropShipment: true
        })
        .extend({
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "salesOrder" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    status: z.enum(salesOrderStatusType).nullable().optional(),
    customerId: z.string().nullable().optional()
  }),
  permission: { "sales.salesOrders": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSalesOrders(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getSalesOrdersList = defineServiceFn({
  publish: "read",
  title: "Get sales orders list",
  output: z.array(
    rows.salesOrder
      .pick({ id: true, salesOrderId: true })
      .meta({ table: "salesOrder" })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: { "sales.salesOrders": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getSalesOrdersList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getSalesOrderPayment = defineServiceFn({
  publish: "read",
  title: "Get sales order payment",
  output: rows.salesOrderPayment
    .pick({
      companyId: true,
      id: true,
      invoiceCustomerContactId: true,
      invoiceCustomerId: true,
      invoiceCustomerLocationId: true,
      paymentComplete: true,
      paymentTermId: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "salesOrderPayment" }),
  input: z.looseObject({ salesOrderId: z.string() }),
  permission: { "sales.salesOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderPayment(
        ctx.asCaller.supabase,
        input.salesOrderId as never
      )
    );
  }
});

export const getSalesTerms = defineServiceFn({
  publish: "read",
  title: "Get sales terms",
  output: z.object({
    salesTerms: z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.record(
        z.string(),
        z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(z.string(), z.unknown()),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      ),
      z.array(
        z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      ),
      z.null()
    ])
  }),
  input: z.record(z.string(), z.unknown()),
  permission: { "sales.quotes": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getSalesTerms(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getSalesOrderShipment = defineServiceFn({
  publish: "read",
  title: "Get sales order shipment",
  output: rows.salesOrderShipment
    .pick({
      assignee: true,
      companyId: true,
      customerId: true,
      customerLocationId: true,
      deliveryDate: true,
      dropShipment: true,
      id: true,
      incoterm: true,
      incotermLocation: true,
      locationId: true,
      notes: true,
      receiptPromisedDate: true,
      receiptRequestedDate: true,
      shippingCost: true,
      shippingMethodId: true,
      shippingTermId: true,
      supplierId: true,
      supplierLocationId: true,
      trackingNumber: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "salesOrderShipment" }),
  input: z.looseObject({ salesOrderId: z.string() }),
  permission: { "sales.salesOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderShipment(
        ctx.asCaller.supabase,
        input.salesOrderId as never
      )
    );
  }
});

export const getSalesOrderLines = defineServiceFn({
  publish: "read",
  title: "Get sales order lines",
  output: z.array(
    z
      .object({
        accountId: z.string().nullable(),
        addOnCost: z.number().nullable(),
        assetId: z.string().nullable(),
        assetName: z.string().nullable(),
        assetReadableId: z.string().nullable(),
        autodeskUrn: z.string().nullable(),
        companyId: z.string().nullable(),
        configuration: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        convertedAddOnCost: z.number().nullable(),
        convertedNonTaxableAddOnCost: z.number().nullable(),
        convertedShippingCost: z.number().nullable(),
        convertedUnitPrice: z.number().nullable(),
        createdAt: z.string().nullable(),
        createdBy: z.string().nullable(),
        customerId: z.string().nullable(),
        customerPartId: z.string().nullable(),
        customerPartIdFromCustomer: z.string().nullable(),
        customerPartRevision: z.string().nullable(),
        customerPartRevisionFromCustomer: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        deliveryDateCheckedAt: z.string().nullable(),
        deliveryDateConstraint: z
          .enum(["Capacity", "Lead Time", "Stock"])
          .nullable(),
        deliveryDateOverriddenAt: z.string().nullable(),
        deliveryDateOverriddenBy: z.string().nullable(),
        deliveryDateStatus: z.enum(["Met", "Missed", "Pending"]).nullable(),
        description: z.string().nullable(),
        earliestDeliveryDate: z.string().nullable(),
        exchangeRate: z.number().nullable(),
        externalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        id: z.string().nullable(),
        internalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        invoicedComplete: z.boolean().nullable(),
        itemId: z.string().nullable(),
        itemReadableId: z.string().nullable(),
        locationId: z.string().nullable(),
        methodType: z
          .enum(["Make to Order", "Pull from Inventory", "Purchase to Order"])
          .nullable(),
        modelId: z.string().nullable(),
        modelName: z.string().nullable(),
        modelPath: z.string().nullable(),
        modelSize: z.number().nullable(),
        modelUploadId: z.string().nullable(),
        nonTaxableAddOnCost: z.number().nullable(),
        orderDate: z.string().nullable(),
        partNumberDisplay: z
          .enum(["Ours First", "Ours Only", "Theirs First", "Theirs Only"])
          .nullable(),
        priceTrace: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        pricingRuleId: z.string().nullable(),
        promisedDate: z.string().nullable(),
        quantityInvoiced: z.number().nullable(),
        quantitySent: z.number().nullable(),
        quantityToInvoice: z.number().nullable(),
        quantityToSend: z.number().nullable(),
        requestedDate: z.string().nullable(),
        saleQuantity: z.number().nullable(),
        salesOrderId: z.string().nullable(),
        salesOrderLineType: z
          .enum([
            "Comment",
            "Consumable",
            "Fixed Asset",
            "Fixture",
            "Material",
            "Part",
            "Service",
            "Tool"
          ])
          .nullable(),
        salesOrderReadableId: z.string().nullable(),
        salesReturnOrderLineId: z.string().nullable(),
        sentComplete: z.boolean().nullable(),
        sentDate: z.string().nullable(),
        serviceEndDate: z.string().nullable(),
        serviceStartDate: z.string().nullable(),
        setupPrice: z.number().nullable(),
        shippingCost: z.number().nullable(),
        sortOrder: z.number().nullable(),
        status: z.enum(["Completed", "In Progress", "Ordered"]).nullable(),
        storageUnitId: z.string().nullable(),
        taxCodeId: z.string().nullable(),
        taxPercent: z.number().nullable(),
        thumbnailPath: z.string().nullable(),
        unitCost: z.number().nullable(),
        unitOfMeasureCode: z.string().nullable(),
        unitPrice: z.number().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
      .meta({ table: "salesOrderLine" })
  ),
  input: z.looseObject({ salesOrderId: z.string() }),
  permission: { "sales.salesOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderLines(
        ctx.asCaller.supabase,
        input.salesOrderId as never
      )
    );
  }
});

export const getSalesOrderInvoiceLines = defineServiceFn({
  publish: "read",
  title: "Get sales order invoice lines",
  output: z.array(
    z.object({
      invoiceId: z.string()
    })
  ),
  input: z.looseObject({ salesOrderId: z.string() }),
  permission: { "sales.salesOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderInvoiceLines(
        ctx.asCaller.supabase,
        input.salesOrderId as never
      )
    );
  }
});

export const getSalesOrderInvoicesByIds = defineServiceFn({
  publish: "read",
  title: "Get sales order invoices by ids",
  output: z.array(
    z.object({
      id: z.string().nullable(),
      invoiceTotal: z.number().nullable(),
      balance: z.number().nullable(),
      status: z.string().nullable(),
      currencyCode: z.string().nullable(),
      exchangeRate: z.number().nullable()
    })
  ),
  input: z.looseObject({ invoiceIds: z.array(z.string()) }),
  permission: { "sales.salesOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderInvoicesByIds(
        ctx.asCaller.supabase,
        payload(ctx, input.invoiceIds).build() as never
      )
    );
  }
});

export const getSalesOrderInvoicePaymentsByIds = defineServiceFn({
  publish: "read",
  title: "Get sales order invoice payments by ids",
  output: z.array(
    z.object({
      targetSalesInvoiceId: z.string().nullable(),
      appliedAmount: z.number(),
      payment: z
        .object({
          status: z.string()
        })
        .nullable()
    })
  ),
  input: z.looseObject({ invoiceIds: z.array(z.string()) }),
  permission: { "sales.salesOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderInvoicePaymentsByIds(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input.invoiceIds).build() as never
      )
    );
  }
});

export const getOpenSalesOrderLinesForItem = defineServiceFn({
  publish: "read",
  title:
    "Sales order lines a job can link to: lines for the job's item on sales orders that are still open (not Completed, Invoiced, Cancelled or Closed)",
  output: z.array(
    rows.salesOrderLine
      .pick({ id: true, saleQuantity: true, salesOrderLineType: true })
      .extend({
        salesOrder: z.object({
          id: z.string(),
          salesOrderId: z.string(),
          customerId: z.string(),
          status: z.enum([
            "Cancelled",
            "Closed",
            "Completed",
            "Confirmed",
            "Draft",
            "In Progress",
            "Invoiced",
            "Needs Approval",
            "To Invoice",
            "To Ship",
            "To Ship and Invoice"
          ])
        })
      })
      .meta({ table: "salesOrderLine" })
  ),
  input: z.looseObject({ itemId: z.string() }),
  permission: { "sales.salesOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getOpenSalesOrderLinesForItem(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.itemId as never
      )
    );
  }
});

export const getSalesOrderLine = defineServiceFn({
  publish: "read",
  title: "Get sales order line",
  output: z
    .object({
      accountId: z.string().nullable(),
      addOnCost: z.number().nullable(),
      assetId: z.string().nullable(),
      assetName: z.string().nullable(),
      assetReadableId: z.string().nullable(),
      autodeskUrn: z.string().nullable(),
      companyId: z.string().nullable(),
      configuration: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      convertedAddOnCost: z.number().nullable(),
      convertedNonTaxableAddOnCost: z.number().nullable(),
      convertedShippingCost: z.number().nullable(),
      convertedUnitPrice: z.number().nullable(),
      createdAt: z.string().nullable(),
      createdBy: z.string().nullable(),
      customerId: z.string().nullable(),
      customerPartId: z.string().nullable(),
      customerPartIdFromCustomer: z.string().nullable(),
      customerPartRevision: z.string().nullable(),
      customerPartRevisionFromCustomer: z.string().nullable(),
      customFields: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      deliveryDateCheckedAt: z.string().nullable(),
      deliveryDateConstraint: z
        .enum(["Capacity", "Lead Time", "Stock"])
        .nullable(),
      deliveryDateOverriddenAt: z.string().nullable(),
      deliveryDateOverriddenBy: z.string().nullable(),
      deliveryDateStatus: z.enum(["Met", "Missed", "Pending"]).nullable(),
      description: z.string().nullable(),
      earliestDeliveryDate: z.string().nullable(),
      exchangeRate: z.number().nullable(),
      externalNotes: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      id: z.string().nullable(),
      internalNotes: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      invoicedComplete: z.boolean().nullable(),
      itemId: z.string().nullable(),
      itemReadableId: z.string().nullable(),
      locationId: z.string().nullable(),
      methodType: z
        .enum(["Make to Order", "Pull from Inventory", "Purchase to Order"])
        .nullable(),
      modelId: z.string().nullable(),
      modelName: z.string().nullable(),
      modelPath: z.string().nullable(),
      modelSize: z.number().nullable(),
      modelUploadId: z.string().nullable(),
      nonTaxableAddOnCost: z.number().nullable(),
      orderDate: z.string().nullable(),
      partNumberDisplay: z
        .enum(["Ours First", "Ours Only", "Theirs First", "Theirs Only"])
        .nullable(),
      priceTrace: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      pricingRuleId: z.string().nullable(),
      promisedDate: z.string().nullable(),
      quantityInvoiced: z.number().nullable(),
      quantitySent: z.number().nullable(),
      quantityToInvoice: z.number().nullable(),
      quantityToSend: z.number().nullable(),
      requestedDate: z.string().nullable(),
      saleQuantity: z.number().nullable(),
      salesOrderId: z.string().nullable(),
      salesOrderLineType: z
        .enum([
          "Comment",
          "Consumable",
          "Fixed Asset",
          "Fixture",
          "Material",
          "Part",
          "Service",
          "Tool"
        ])
        .nullable(),
      salesOrderReadableId: z.string().nullable(),
      salesReturnOrderLineId: z.string().nullable(),
      sentComplete: z.boolean().nullable(),
      sentDate: z.string().nullable(),
      serviceEndDate: z.string().nullable(),
      serviceStartDate: z.string().nullable(),
      setupPrice: z.number().nullable(),
      shippingCost: z.number().nullable(),
      sortOrder: z.number().nullable(),
      status: z.enum(["Completed", "In Progress", "Ordered"]).nullable(),
      storageUnitId: z.string().nullable(),
      taxCodeId: z.string().nullable(),
      taxPercent: z.number().nullable(),
      thumbnailPath: z.string().nullable(),
      unitCost: z.number().nullable(),
      unitOfMeasureCode: z.string().nullable(),
      unitPrice: z.number().nullable(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable()
    })
    .meta({ table: "salesOrderLine" }),
  input: z.looseObject({ salesOrderLineId: z.string() }),
  permission: { "sales.salesOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderLine(
        ctx.asCaller.supabase,
        input.salesOrderLineId as never
      )
    );
  }
});

export const getSalesOrderLineShipments = defineServiceFn({
  publish: "read",
  title: "Get sales order line shipments",
  output: z.array(
    z.object({
      companyId: z.string(),
      createdAt: z.string(),
      createdBy: z.string(),
      customerContractInvoiceLineId: z.string().nullable(),
      fulfillmentId: z.string().nullable(),
      id: z.string(),
      itemId: z.string(),
      lineId: z.string().nullable(),
      locationId: z.string().nullable(),
      orderQuantity: z.number(),
      outstandingQuantity: z.number(),
      partNumberDisplay: z
        .enum(["Ours First", "Ours Only", "Theirs First", "Theirs Only"])
        .nullable(),
      previousInvoiceDate: z.string().nullable(),
      requiresBatchTracking: z.boolean(),
      requiresSerialTracking: z.boolean(),
      serialNumber: z.string().nullable(),
      shipmentId: z.string(),
      shippedQuantity: z.number(),
      storageUnitId: z.string().nullable(),
      unitOfMeasure: z.string(),
      unitPrice: z.number(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable(),
      shipment: z.object({
        assignee: z.string().nullable(),
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        customerId: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        externalDocumentId: z.string().nullable(),
        externalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        id: z.string(),
        internalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        invoiced: z.boolean().nullable(),
        locationId: z.string().nullable(),
        opportunityId: z.string().nullable(),
        postedBy: z.string().nullable(),
        postingDate: z.string().nullable(),
        shipmentId: z.string(),
        shippingMethodId: z.string().nullable(),
        sourceDocument: z
          .enum([
            "Customer Contract",
            "Inbound Transfer",
            "Outbound Transfer",
            "Purchase Invoice",
            "Purchase Order",
            "Purchase Return Order",
            "Rental Agreement",
            "Sales Invoice",
            "Sales Order",
            "Sales Return Order"
          ])
          .nullable(),
        sourceDocumentId: z.string().nullable(),
        sourceDocumentReadableId: z.string().nullable(),
        status: z.enum(["Draft", "Pending", "Posted", "Voided"]),
        supplierId: z.string().nullable(),
        supplierInteractionId: z.string().nullable(),
        tags: z.array(z.string()).nullable(),
        trackingNumber: z.string().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      }),
      storageUnit: z
        .object({
          id: z.string(),
          name: z.string()
        })
        .nullable()
    })
  ),
  input: z.looseObject({ salesOrderLineId: z.string() }),
  permission: { "sales.salesOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderLineShipments(
        ctx.asCaller.supabase,
        input.salesOrderLineId as never
      )
    );
  }
});

export const getSalesRFQ = defineServiceFn({
  publish: "read",
  title: "Get sales r f q",
  output: rows.salesRfqs
    .pick({
      assignee: true,
      companyId: true,
      completedDate: true,
      createdAt: true,
      createdBy: true,
      customerContactId: true,
      customerEngineeringContactId: true,
      customerId: true,
      customerLocationId: true,
      customerReference: true,
      employeeId: true,
      expirationDate: true,
      id: true,
      locationId: true,
      locationName: true,
      noQuoteReasonId: true,
      opportunityId: true,
      revisionId: true,
      rfqDate: true,
      rfqId: true,
      salesPersonId: true,
      status: true,
      tags: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      externalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      internalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "salesRfq" }),
  input: z.looseObject({ id: z.string() }),
  permission: { "sales.rfqs": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesRFQ(ctx.asCaller.supabase, input.id as never)
    );
  }
});

export const getSalesRFQs = defineServiceFn({
  publish: "read",
  title: "Get sales r f qs",
  output: z
    .array(
      rows.salesRfqs
        .pick({
          assignee: true,
          companyId: true,
          completedDate: true,
          createdAt: true,
          createdBy: true,
          customerContactId: true,
          customerEngineeringContactId: true,
          customerId: true,
          customerLocationId: true,
          customerReference: true,
          employeeId: true,
          expirationDate: true,
          id: true,
          locationId: true,
          locationName: true,
          noQuoteReasonId: true,
          opportunityId: true,
          revisionId: true,
          rfqDate: true,
          rfqId: true,
          salesPersonId: true,
          status: true,
          tags: true,
          updatedAt: true,
          updatedBy: true
        })
        .extend({
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ]),
          externalNotes: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ]),
          internalNotes: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "salesRfq" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "sales.rfqs": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSalesRFQs(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getSalesRFQLine = defineServiceFn({
  publish: "read",
  title: "Get sales r f q line",
  output: rows.salesRfqLines
    .pick({
      autodeskUrn: true,
      companyId: true,
      createdAt: true,
      createdBy: true,
      customerPartId: true,
      customerPartRevision: true,
      description: true,
      id: true,
      itemId: true,
      itemName: true,
      itemReadableId: true,
      itemType: true,
      methodType: true,
      modelId: true,
      modelName: true,
      modelPath: true,
      modelSize: true,
      modelUploadId: true,
      order: true,
      quantity: true,
      salesRfqId: true,
      tags: true,
      thumbnailPath: true,
      unitOfMeasureCode: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      externalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      internalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "salesRfqLine" }),
  input: z.looseObject({ lineId: z.string() }),
  permission: { "sales.rfqs": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesRFQLine(
        ctx.asCaller.supabase,
        input.lineId as never
      )
    );
  }
});

export const getSalesRFQLines = defineServiceFn({
  publish: "read",
  title: "Get sales r f q lines",
  output: z.array(
    rows.salesRfqLines
      .pick({
        autodeskUrn: true,
        companyId: true,
        createdAt: true,
        createdBy: true,
        customerPartId: true,
        customerPartRevision: true,
        description: true,
        id: true,
        itemId: true,
        itemName: true,
        itemReadableId: true,
        itemType: true,
        methodType: true,
        modelId: true,
        modelName: true,
        modelPath: true,
        modelSize: true,
        modelUploadId: true,
        order: true,
        quantity: true,
        salesRfqId: true,
        tags: true,
        thumbnailPath: true,
        unitOfMeasureCode: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        externalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        internalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      })
      .meta({ table: "salesRfqLine" })
  ),
  input: z.looseObject({ salesRfqId: z.string() }),
  permission: { "sales.rfqs": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesRFQLines(
        ctx.asCaller.supabase,
        input.salesRfqId as never
      )
    );
  }
});

export const insertCustomerContact = defineServiceFn({
  publish: true,
  title: "Insert customer contact",
  output: rows.customerContact
    .pick({ id: true })
    .meta({ table: "customerContact" }),
  input: z.looseObject({
    customerId: z.string(),
    contact: z.looseObject({
      id: z.string().optional(),
      contactId: z.string().optional(),
      firstName: z.string().optional(),
      lastName: z.string().optional(),
      title: z.string().optional(),
      // Blank means no email: stored as NULL, never ''.
      email: z
        .string()
        .trim()
        .transform((v) => v || null)
        .optional(),
      mobilePhone: z.string().optional(),
      homePhone: z.string().optional(),
      workPhone: z.string().optional(),
      notes: z.string().optional(),
      customerLocationId: z.string().optional()
    }),
    customerLocationId: z.string().optional(),
    customFields: z.unknown().optional()
  }),
  permission: { "sales.customers": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertCustomerContact(
        ctx.asSystem.pg,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

export const insertCustomerLocation = defineServiceFn({
  publish: true,
  title: "Insert customer location",
  output: rows.customerLocation
    .pick({ id: true })
    .meta({ table: "customerLocation" }),
  input: z.looseObject({
    customerId: z.string(),
    name: z.string(),
    address: z.looseObject({
      addressLine1: z.string().optional(),
      addressLine2: z.string().optional(),
      city: z.string().optional(),
      stateProvince: z.string().optional(),
      countryCode: z.string().optional(),
      postalCode: z.string().optional()
    }),
    customFields: z.unknown().optional()
  }),
  permission: { "sales.customers": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertCustomerLocation(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

export const resolvePrice = defineServiceFn({
  publish: true,
  title: "Resolve price",
  output: z.object({
    finalPrice: z.number(),
    basePrice: z.number(),
    trace: z.array(
      z.object({
        step: z.string(),
        source: z.string(),
        amount: z.number(),
        adjustment: z.number().nullable().optional(),
        ruleId: z.string().nullable().optional(),
        overrideId: z.string().nullable().optional(),
        label: z.string().nullable().optional()
      })
    )
  }),
  input: z.looseObject({
    customerId: z.string().optional(),
    customerTypeId: z.string().optional(),
    itemId: z.string(),
    itemPostingGroupId: z.string().optional(),
    quantity: z.number(),
    date: z.string().optional(),
    existingBasePrice: z.number().optional(),
    configuration: z.record(z.string(), z.unknown()).nullable().optional()
  }),
  permission: { "sales.salesOrders": "Edit" },
  async run(ctx, input) {
    return await service.resolvePrice(
      ctx.asCaller.supabase,
      ctx.company.id,
      payload(ctx, input).build() as never
    );
  }
});

export const resolvePriceList = defineServiceFn({
  publish: true,
  title: "Resolve price list",
  output: z.object({
    data: z.array(
      z.object({
        itemId: z.string(),
        partId: z.string(),
        itemName: z.string(),
        itemPostingGroupId: z.string().nullable(),
        thumbnailPath: z.string().nullable(),
        basePrice: z.number(),
        resolvedPrice: z.number(),
        isOverridden: z.boolean(),
        source: z.enum([
          "All Override",
          "Base",
          "Override",
          "Rule",
          "Type Override"
        ]),
        trace: z.array(
          z.object({
            step: z.string(),
            source: z.string(),
            amount: z.number(),
            adjustment: z.number().nullable().optional(),
            ruleId: z.string().nullable().optional(),
            overrideId: z.string().nullable().optional(),
            label: z.string().nullable().optional()
          })
        ),
        overrideId: z.string().nullable(),
        overrideQuantity: z.number().nullable(),
        overrideNotes: z.string().nullable(),
        overrideValidFrom: z.string().nullable(),
        overrideValidTo: z.string().nullable()
      })
    ),
    count: z.number()
  }),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    customerId: z.string().optional(),
    customerTypeId: z.string().optional(),
    allCustomers: z
      .boolean()
      .describe("Set true to list the prices set for every customer.")
      .optional(),
    search: z.string().optional(),
    quantity: z.number().optional()
  }),
  permission: { "sales.priceLists": "Edit" },
  async run(ctx, input) {
    const { error, ...result } = await service.resolvePriceList(
      ctx.asCaller.supabase,
      ctx.company.id,
      payload(ctx, input).build() as never
    );
    if (error)
      return ctx.error("internal", "Failed to load the price list", error);
    return result;
  }
});

export const getBaseCatalog = defineServiceFn({
  publish: "read",
  title: "Get base catalog",
  output: z.object({
    data: z.array(
      z.object({
        itemId: z.string(),
        partId: z.string(),
        itemName: z.string(),
        itemPostingGroupId: z.string().nullable(),
        thumbnailPath: z.string().nullable(),
        basePrice: z.number(),
        resolvedPrice: z.number(),
        isOverridden: z.boolean(),
        source: z.enum([
          "All Override",
          "Base",
          "Override",
          "Rule",
          "Type Override"
        ]),
        trace: z.array(
          z.object({
            step: z.string(),
            source: z.string(),
            amount: z.number(),
            adjustment: z.number().nullable().optional(),
            ruleId: z.string().nullable().optional(),
            overrideId: z.string().nullable().optional(),
            label: z.string().nullable().optional()
          })
        ),
        overrideId: z.string().nullable(),
        overrideQuantity: z.number().nullable(),
        overrideNotes: z.string().nullable(),
        overrideValidFrom: z.string().nullable(),
        overrideValidTo: z.string().nullable()
      })
    ),
    count: z.number()
  }),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().optional()
  }),
  permission: { "sales.priceLists": "View" },
  async run(ctx, input) {
    const { error, ...result } = await service.getBaseCatalog(
      ctx.asCaller.supabase,
      ctx.company.id,
      payload(ctx, input).build() as never
    );
    if (error)
      return ctx.error("internal", "Failed to load the catalog", error);
    return result;
  }
});

export const createCustomer = defineServiceFn({
  publish: true,
  title: "Create a customer",
  description: "Upsert customer",
  output: rows.customer.pick({ id: true }).meta({ table: "customer" }),
  input: z.looseObject({
    readableId: z.string().optional(),
    name: z.string().min(1),
    customerStatusId: z.string().optional(),
    customerTypeId: z.string().optional(),
    accountManagerId: z.string().optional(),
    currencyCode: z.string().optional(),
    taxPercent: z.number().min(0).max(1),
    salesContactId: z.string().optional(),
    website: z.string().optional(),
    partNumberDisplay: z
      .enum(PART_NUMBER_DISPLAYS)
      .describe(
        "Which part numbers this customer's new quote, sales order, invoice and packing slip lines print. Null uses the company default."
      )
      .nullable()
      .optional(),
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "sales.customers": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomer(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateCustomer = defineServiceFn({
  publish: true,
  title: "Update a customer",
  description: "Upsert customer",
  output: rows.customer.pick({ id: true }).meta({ table: "customer" }),
  input: z
    .looseObject({
      readableId: z.string().optional(),
      name: z.string().min(1),
      customerStatusId: z.string().optional(),
      customerTypeId: z.string().optional(),
      accountManagerId: z.string().optional(),
      currencyCode: z.string().optional(),
      taxPercent: z.number().min(0).max(1),
      salesContactId: z.string().optional(),
      website: z.string().optional(),
      partNumberDisplay: z
        .enum(PART_NUMBER_DISPLAYS)
        .describe(
          "Which part numbers this customer's new quote, sales order, invoice and packing slip lines print. Null clears the customer's choice, so the company default applies."
        )
        .nullable()
        .optional(),
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "sales.customers": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomer(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const upsertCustomerItemPriceOverride = defineServiceFn({
  publish: "destructive",
  title: "Upsert customer item price override",
  description: `Sets an item's price for one customer (\`customerId\`), one customer type
(\`customerTypeId\`), or every customer (\`allCustomers: true\`). Exactly one
scope is required: a price for every customer replaces the item's list
price on every quote, so it is never the default.`,
  output: rows.customerItemPriceOverride
    .pick({ id: true })
    .meta({ table: "customerItemPriceOverride" }),
  input: z.looseObject({
    id: z.string().optional(),
    customerId: z.string().optional(),
    customerTypeId: z.string().optional(),
    allCustomers: z
      .boolean()
      .describe(
        "Set true to apply the price to every customer. Required when neither customerId nor customerTypeId is sent."
      )
      .optional(),
    itemId: z.string(),
    breaks: z.array(
      z.looseObject({
        id: z.string().optional(),
        quantity: z.number(),
        overridePrice: z.number(),
        active: z.boolean()
      })
    ),
    active: z.boolean(),
    applyRulesOnTop: z.boolean(),
    notes: z.string().optional(),
    validFrom: z.string().optional(),
    validTo: z.string().optional()
  }),
  permission: { "sales.priceLists": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomerItemPriceOverride(
        ctx.asSystem.pg,
        ctx.company.id,
        ctx.auditUserId,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

export const deleteCustomerItemPriceOverride = defineServiceFn({
  publish: "destructive",
  title: "Delete customer item price override",
  output: z.array(
    rows.customerItemPriceOverride
      .pick({ id: true })
      .meta({ table: "customerItemPriceOverride" })
  ),
  input: z.looseObject({ id: z.string() }),
  permission: { "sales.priceLists": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomerItemPriceOverride(
        ctx.asCaller.supabase,
        input.id as never,
        ctx.company.id
      )
    );
  }
});

export const getCustomerItemPriceOverrideById = defineServiceFn({
  publish: "read",
  title: "Get customer item price override by id",
  input: z.looseObject({ id: z.string() }),
  permission: { "sales.priceLists": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerItemPriceOverrideById(
        ctx.asCaller.supabase,
        input.id as never,
        ctx.company.id
      )
    );
  }
});

export const updateCustomerContact = defineServiceFn({
  publish: true,
  title: "Update customer contact",
  output: rows.customerContact
    .pick({ id: true })
    .meta({ table: "customerContact" }),
  input: z.looseObject({
    contactId: z.string(),
    contact: z.looseObject({
      id: z.string().optional(),
      contactId: z.string().optional(),
      firstName: z.string().optional(),
      lastName: z.string().optional(),
      title: z.string().optional(),
      // Blank means no email: stored as NULL, never ''.
      email: z
        .string()
        .trim()
        .transform((v) => v || null)
        .optional(),
      mobilePhone: z.string().optional(),
      homePhone: z.string().optional(),
      workPhone: z.string().optional(),
      notes: z.string().optional(),
      customerLocationId: z.string().optional()
    }),
    customerLocationId: z.string().optional(),
    customFields: z.unknown().optional()
  }),
  permission: { "sales.customers": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateCustomerContact(ctx.asCaller.supabase, {
        ...payload(ctx, input).forUpdate(),
        companyId: ctx.company.id
      } as never)
    );
  }
});

export const updateCustomerLocation = defineServiceFn({
  publish: true,
  title: "Update customer location",
  output: rows.customerLocation
    .pick({ id: true })
    .meta({ table: "customerLocation" }),
  input: z.looseObject({
    addressId: z.string(),
    name: z.string(),
    address: z.looseObject({
      addressLine1: z.string().optional(),
      addressLine2: z.string().optional(),
      city: z.string().optional(),
      stateProvince: z.string().optional(),
      countryCode: z.string().optional(),
      postalCode: z.string().optional()
    }),
    customFields: z.unknown().optional()
  }),
  permission: { "sales.customers": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateCustomerLocation(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const updateCustomerPayment = defineServiceFn({
  publish: true,
  title: "Update customer payment",
  output: z.null(),
  input: z.looseObject({
    customerId: z.string().min(1),
    invoiceCustomerId: z.string().optional(),
    invoiceCustomerLocationId: z.string().optional(),
    invoiceCustomerContactId: z.string().optional(),
    paymentTermId: z.string().optional()
  }),
  permission: { "sales.customers": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateCustomerPayment(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const updateCustomerShipping = defineServiceFn({
  publish: true,
  title: "Update customer shipping",
  output: z.null(),
  input: z.looseObject({
    customerId: z.string().min(1),
    shippingCustomerId: z.string().optional(),
    shippingCustomerLocationId: z.string().optional(),
    shippingCustomerContactId: z.string().optional(),
    shippingMethodId: z.string().optional(),
    incoterm: z
      .enum([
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
      ])
      .optional(),
    incotermLocation: z.string().optional()
  }),
  permission: { "sales.customers": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateCustomerShipping(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const updateCustomerTax = defineServiceFn({
  publish: true,
  title: "Update customer tax",
  output: z.null(),
  input: z.looseObject({
    customerId: z.string().min(1),
    taxId: z.string().optional(),
    vatNumber: z.string().optional(),
    eori: z.string().optional(),
    taxExempt: z.boolean().optional(),
    taxExemptionReason: z
      .enum([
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
      ])
      .nullable()
      .optional(),
    taxExemptionCertificateNumber: z.string().optional(),
    taxExemptionCertificatePath: z.string().nullable().optional()
  }),
  permission: { "sales.customers": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateCustomerTax(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const updatePricingRule = defineServiceFn({
  publish: true,
  title: "Update pricing rule",
  output: rows.pricingRule.pick({ id: true }).meta({ table: "pricingRule" }),
  input: z.looseObject({
    id: z.string(),
    data: z.looseObject({
      id: z.string().optional(),
      name: z.string().min(1).optional(),
      ruleType: z.enum(["Discount", "Markup", "Configuration"]).optional(),
      amountType: z.enum(["Percentage", "Fixed"]).optional(),
      amount: z.number().min(0).optional(),
      minQuantity: z.number().min(0).optional(),
      maxQuantity: z.number().min(0).optional(),
      customerIds: z.array(z.string()).optional(),
      customerTypeIds: z.array(z.string()).optional(),
      itemIds: z.array(z.string()).nullable().optional(),
      itemId: z.string().optional(),
      itemPostingGroupId: z.string().optional(),
      validFrom: z.string().optional(),
      validTo: z.string().optional(),
      priority: z.number().int().min(0).optional(),
      active: z.boolean().optional(),
      configurationPrices: z
        .array(
          z.looseObject({
            key: z.string().min(1),
            value: z.string().nullable(),
            amount: z.number(),
            label: z.string().optional()
          })
        )
        .optional()
    })
  }),
  permission: { "sales.pricingRules": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updatePricingRule(
        ctx.asCaller.supabase,
        input.id as never,
        ctx.auditUserId,
        payload(ctx, input.data).forUpdate() as never
      )
    );
  }
});

export const createCustomerStatus = defineServiceFn({
  publish: true,
  title: "Create a customer status",
  description: "Upsert customer status",
  output: z.array(
    rows.customerStatus.pick({ id: true }).meta({ table: "customerStatus" })
  ),
  input: z.looseObject({
    name: z.string().min(1),
    color: z.enum(colorNames).nullish(),
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "sales.statuses": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomerStatus(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateCustomerStatus = defineServiceFn({
  publish: true,
  title: "Update a customer status",
  description: "Upsert customer status",
  output: z.array(
    rows.customerStatus.pick({ id: true }).meta({ table: "customerStatus" })
  ),
  input: z
    .looseObject({
      name: z.string().min(1),
      color: z.enum(colorNames).nullish(),
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "sales.statuses": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomerStatus(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const createCustomerType = defineServiceFn({
  publish: true,
  title: "Create a customer type",
  description: "Upsert customer type",
  output: z.array(
    rows.customerType.pick({ id: true }).meta({ table: "customerType" })
  ),
  input: z.looseObject({
    name: z.string().min(1),
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "sales.types": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomerType(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateCustomerType = defineServiceFn({
  publish: true,
  title: "Update a customer type",
  description: "Upsert customer type",
  output: z.array(
    rows.customerType.pick({ id: true }).meta({ table: "customerType" })
  ),
  input: z
    .looseObject({
      name: z.string().min(1),
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "sales.types": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomerType(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const createNoQuoteReason = defineServiceFn({
  publish: true,
  title: "Create a no quote reason",
  description: "Upsert no quote reason",
  output: z.array(
    rows.noQuoteReason.pick({ id: true }).meta({ table: "noQuoteReason" })
  ),
  input: z.looseObject({
    name: z.string().min(1),
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "sales.noQuoteReasons": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertNoQuoteReason(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateNoQuoteReason = defineServiceFn({
  publish: true,
  title: "Update a no quote reason",
  description: "Upsert no quote reason",
  output: z.array(
    rows.noQuoteReason.pick({ id: true }).meta({ table: "noQuoteReason" })
  ),
  input: z
    .looseObject({
      name: z.string().min(1),
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "sales.noQuoteReasons": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertNoQuoteReason(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const updateQuoteExchangeRate = defineServiceFn({
  publish: true,
  title: "Update quote exchange rate",
  output: z.array(
    rows.exchangeRate.pick({ id: true }).meta({ table: "exchangeRate" })
  ),
  input: z.looseObject({ id: z.string(), exchangeRate: z.number() }),
  permission: { "sales.quotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateQuoteExchangeRate(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const updateQuoteLinePrecision = defineServiceFn({
  publish: true,
  title: "Update quote line precision",
  input: z.looseObject({
    quoteId: z.string(),
    lineId: z.string(),
    precision: z.number()
  }),
  permission: { "sales.quotes": "Edit" },
  async run(ctx, input) {
    return await service.updateQuoteLinePrecision(
      ctx.asSystem.pg,
      ctx.company.id,
      input.quoteId as never,
      input.lineId as never,
      input.precision as never
    );
  }
});

export const updateSalesOrderExchangeRate = defineServiceFn({
  publish: true,
  title: "Update sales order exchange rate",
  output: z.array(
    rows.exchangeRate.pick({ id: true }).meta({ table: "exchangeRate" })
  ),
  input: z.looseObject({ id: z.string(), exchangeRate: z.number() }),
  permission: { "sales.salesOrders": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSalesOrderExchangeRate(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const updateQuoteMaterialOrder = defineServiceFn({
  publish: true,
  title: "Update quote material order",
  output: z.array(z.null()),
  input: z.looseObject({
    updates: z.array(z.looseObject({ id: z.string(), order: z.number() }))
  }),
  permission: { "sales.quotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      ...(await service.updateQuoteMaterialOrder(
        ctx.asCaller.supabase,
        payload(ctx, input.updates).forUpdate() as never
      ))
    );
  }
});

export const updateQuoteOperationOrder = defineServiceFn({
  publish: true,
  title: "Update quote operation order",
  output: z.array(z.null()),
  input: z.looseObject({
    updates: z.array(z.looseObject({ id: z.string(), order: z.number() }))
  }),
  permission: { "sales.quotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      ...(await service.updateQuoteOperationOrder(
        ctx.asCaller.supabase,
        payload(ctx, input.updates).forUpdate() as never
      ))
    );
  }
});

export const upsertMakeMethodFromQuoteLine = defineServiceFn({
  publish: true,
  title: "Upsert make method from quote line",
  output: z.object({
    success: z.boolean(),
    newQuoteId: z.string().nullable().optional()
  }),
  input: z.looseObject({
    itemId: z.string(),
    quoteId: z.string(),
    quoteLineId: z.string(),
    parts: z
      .looseObject({
        billOfMaterial: z.boolean(),
        billOfProcess: z.boolean(),
        parameters: z.boolean(),
        tools: z.boolean(),
        steps: z.boolean(),
        workInstructions: z.boolean()
      })
      .optional()
  }),
  permission: { "sales.quotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertMakeMethodFromQuoteLine(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).withUser().forUpsert() as never
      )
    );
  }
});

export const upsertMakeMethodFromQuoteMethod = defineServiceFn({
  publish: true,
  title: "Upsert make method from quote method",
  output: z.null(),
  input: z.looseObject({
    sourceId: z.string(),
    targetId: z.string(),
    parts: z
      .looseObject({
        billOfMaterial: z.boolean(),
        billOfProcess: z.boolean(),
        parameters: z.boolean(),
        tools: z.boolean(),
        steps: z.boolean(),
        workInstructions: z.boolean()
      })
      .optional()
  }),
  permission: { "sales.quotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertMakeMethodFromQuoteMethod(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).withUser().forUpsert() as never
      )
    );
  }
});

export const insertQuote = defineServiceFn({
  publish: true,
  title:
    "Create a new quote with all business logic - generates sequence, creates opportunity, resolves payment/shipping defaults from customer",
  description:
    "Create a new quote with all business logic - generates sequence, creates opportunity, resolves payment/shipping defaults from customer. LLM can create a quote with just customerId.",
  output: rows.quote.pick({ id: true, quoteId: true }).meta({ table: "quote" }),
  input: z.looseObject({
    customerId: z.string(),
    quoteId: z.string().optional(),
    locationId: z.string().optional(),
    status: z
      .enum([
        "Draft",
        "Sent",
        "Ordered",
        "Partial",
        "Lost",
        "Cancelled",
        "Expired"
      ])
      .optional(),
    currencyCode: z.string().optional(),
    expirationDate: z.string().optional(),
    customerContactId: z.string().optional(),
    customerLocationId: z.string().optional(),
    customerEngineeringContactId: z.string().optional(),
    customerReference: z.string().optional(),
    salesPersonId: z.string().optional(),
    estimatorId: z.string().optional(),
    dueDate: z.string().optional(),
    opportunityId: z.string().optional(),
    notes: z.string().optional(),
    customFields: z.unknown().optional()
  }),
  permission: { "sales.quotes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertQuote(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().forUpsert() as never
      )
    );
  }
});

export const updateQuoteLineOrder = defineServiceFn({
  publish: true,
  title: "Update quote line order",
  input: z.looseObject({
    quoteId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: { "sales.quotes": "Edit" },
  async run(ctx, input) {
    return await service.updateQuoteLineOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.quoteId as never,
      payload(ctx, input.updates).forUpdate() as never
    );
  }
});

export const upsertQuoteLineAdditionalCharges = defineServiceFn({
  publish: true,
  title: "Upsert quote line additional charges",
  output: z.array(
    rows.quoteLine.pick({ id: true }).meta({ table: "quoteLine" })
  ),
  input: z.looseObject({
    lineId: z.string(),
    update: z.looseObject({
      additionalCharges: z.record(z.string(), z.unknown())
    })
  }),
  permission: { "sales.quotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteLineAdditionalCharges(
        ctx.asCaller.supabase,
        input.lineId as never,
        payload(ctx, input.update).withoutCompany().forUpdate() as never
      )
    );
  }
});

export const upsertQuoteLinePrices = defineServiceFn({
  publish: "destructive",
  title: "Upsert quote line prices",
  input: z.looseObject({
    quoteId: z.string(),
    lineId: z.string(),
    quoteLinePrices: z.array(
      z.looseObject({
        quoteLineId: z.string(),
        unitPrice: z.number(),
        quantity: z.number(),
        leadTime: z.number().optional(),
        discountPercent: z.number().optional(),
        shippingCost: z.number().optional(),
        categoryMarkups: z.record(z.string(), z.unknown()).optional(),
        priceSource: z.enum(["system", "manual"]).optional(),
        priceTrace: z
          .array(
            z.looseObject({
              step: z.string(),
              source: z.string(),
              amount: z.number(),
              adjustment: z.number().optional(),
              ruleId: z.string().optional(),
              overrideId: z.string().optional(),
              label: z.string().optional()
            })
          )
          .nullable()
          .optional()
      })
    )
  }),
  permission: { "sales.quotes": "Edit" },
  async run(ctx, input) {
    return await service.upsertQuoteLinePrices(
      ctx.asSystem.pg,
      ctx.company.id,
      input.quoteId as never,
      input.lineId as never,
      payload(ctx, input.quoteLinePrices).forUpsert() as never
    );
  }
});

export const getQuoteLinePriceTraces = defineServiceFn({
  publish: "read",
  title: "Explains each quantity's price on a quote line",
  output: z.array(
    z.object({
      quantity: z.number(),
      unitPrice: z.number(),
      priceSource: z.enum(["manual", "system"]),
      trace: z
        .array(
          z.object({
            step: z.string(),
            source: z.string(),
            amount: z.number(),
            adjustment: z.number().nullable().optional(),
            ruleId: z.string().nullable().optional(),
            overrideId: z.string().nullable().optional(),
            label: z.string().nullable().optional()
          })
        )
        .nullable(),
      currentTrace: z
        .array(
          z.object({
            step: z.string(),
            source: z.string(),
            amount: z.number(),
            adjustment: z.number().nullable().optional(),
            ruleId: z.string().nullable().optional(),
            overrideId: z.string().nullable().optional(),
            label: z.string().nullable().optional()
          })
        )
        .nullable()
    })
  ),
  input: z.looseObject({ quoteId: z.string(), quoteLineId: z.string() }),
  permission: { "sales.quotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteLinePriceTraces(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.quoteId as never,
        input.quoteLineId as never
      )
    );
  }
});

export const repriceQuoteLineFromRules = defineServiceFn({
  publish: true,
  title:
    "Reprices a quote line's system rows to what today's rules give — the `currentTrace` getQuoteLinePriceTraces shows — storing that trace with the price",
  output: z.null(),
  input: z.looseObject({ quoteId: z.string(), quoteLineId: z.string() }),
  permission: { "sales.quotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.repriceQuoteLineFromRules(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        ctx.company.id,
        input.quoteId as never,
        input.quoteLineId as never,
        ctx.auditUserId
      )
    );
  }
});

export const createQuoteOperationStep = defineServiceFn({
  publish: true,
  title: "Create a quote operation step",
  description: "Upsert quote operation step",
  output: rows.quoteOperationStep
    .pick({ id: true })
    .meta({ table: "quoteOperationStep" }),
  input: z.looseObject({
    operationId: z.string().min(1),
    name: z.string().min(1),
    description: requiredTiptapDoc,
    type: z.enum([
      "Task",
      "Value",
      "Measurement",
      "Checkbox",
      "Timestamp",
      "Person",
      "List",
      "File",
      "Inspection"
    ]),
    unitOfMeasureCode: z.string().optional(),
    minValue: z.number().nullable().optional(),
    maxValue: z.number().nullable().optional(),
    listValues: z.array(z.string()).optional(),
    sortOrder: z.number().min(0).optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional(),
    updatedAt: z.string().optional()
  }),
  permission: { "sales.quotes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteOperationStep(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateQuoteOperationStep = defineServiceFn({
  publish: true,
  title: "Update a quote operation step",
  description: "Upsert quote operation step",
  output: rows.quoteOperationStep
    .pick({ id: true })
    .meta({ table: "quoteOperationStep" }),
  input: z
    .looseObject({
      operationId: z.string().min(1),
      name: z.string().min(1),
      description: requiredTiptapDoc,
      type: z.enum([
        "Task",
        "Value",
        "Measurement",
        "Checkbox",
        "Timestamp",
        "Person",
        "List",
        "File",
        "Inspection"
      ]),
      unitOfMeasureCode: z.string().optional(),
      minValue: z.number().nullable().optional(),
      maxValue: z.number().nullable().optional(),
      listValues: z.array(z.string()).optional(),
      sortOrder: z.number().min(0).optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional(),
      updatedAt: z.string().optional()
    })
    .required({ id: true }),
  permission: { "sales.quotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteOperationStep(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const createQuoteOperationParameter = defineServiceFn({
  publish: true,
  title: "Create a quote operation parameter",
  description: "Upsert quote operation parameter",
  output: rows.quoteOperationParameter
    .pick({ id: true })
    .meta({ table: "quoteOperationParameter" }),
  input: z.looseObject({
    operationId: z.string().min(1),
    key: z.string().min(1),
    value: z.string().min(1),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional(),
    updatedAt: z.string().optional()
  }),
  permission: { "sales.quotes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteOperationParameter(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateQuoteOperationParameter = defineServiceFn({
  publish: true,
  title: "Update a quote operation parameter",
  description: "Upsert quote operation parameter",
  output: rows.quoteOperationParameter
    .pick({ id: true })
    .meta({ table: "quoteOperationParameter" }),
  input: z
    .looseObject({
      operationId: z.string().min(1),
      key: z.string().min(1),
      value: z.string().min(1),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional(),
      updatedAt: z.string().optional()
    })
    .required({ id: true }),
  permission: { "sales.quotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteOperationParameter(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const createQuoteOperationTool = defineServiceFn({
  publish: true,
  title: "Create a quote operation tool",
  description: "Upsert quote operation tool",
  output: rows.quoteOperationTool
    .pick({ id: true })
    .meta({ table: "quoteOperationTool" }),
  input: z.looseObject({
    operationId: z.string().min(1),
    toolId: z.string().min(1),
    quantity: z.number().min(0.000001),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional(),
    updatedAt: z.string().optional()
  }),
  permission: { "sales.quotes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteOperationTool(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateQuoteOperationTool = defineServiceFn({
  publish: true,
  title: "Update a quote operation tool",
  description: "Upsert quote operation tool",
  output: rows.quoteOperationTool
    .pick({ id: true })
    .meta({ table: "quoteOperationTool" }),
  input: z
    .looseObject({
      operationId: z.string().min(1),
      toolId: z.string().min(1),
      quantity: z.number().min(0.000001),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional(),
      updatedAt: z.string().optional()
    })
    .required({ id: true }),
  permission: { "sales.quotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteOperationTool(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const upsertQuotePayment = defineServiceFn({
  publish: true,
  title: "Upsert quote payment",
  output: rows.quotePayment.pick({ id: true }).meta({ table: "quotePayment" }),
  input: z.looseObject({
    id: z.string(),
    invoiceCustomerId: z.string().optional(),
    invoiceCustomerLocationId: z.string().optional(),
    invoiceCustomerContactId: z.string().optional(),
    paymentTermId: z.string().optional(),
    customFields: z.unknown().optional()
  }),
  permission: { "sales.quotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuotePayment(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const upsertQuoteShipment = defineServiceFn({
  publish: true,
  title: "Upsert quote shipment",
  output: rows.quoteShipment
    .pick({ id: true })
    .meta({ table: "quoteShipment" }),
  input: z.looseObject({
    id: z.string(),
    locationId: z.string().optional(),
    shippingMethodId: z.string().optional(),
    receiptRequestedDate: z.string().optional(),
    shippingCost: z.number().optional(),
    incoterm: z
      .enum([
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
      ])
      .optional(),
    incotermLocation: z.string().optional()
  }),
  permission: { "sales.quotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteShipment(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const insertSalesOrder = defineServiceFn({
  publish: true,
  title:
    "Create a new sales order with all business logic - generates sequence, creates opportunity, resolves payment/shipping defaults from customer",
  description:
    "Create a new sales order with all business logic - generates sequence, creates opportunity, resolves payment/shipping defaults from customer. LLM can create a sales order with just customerId.",
  output: rows.salesOrder
    .pick({ id: true, salesOrderId: true })
    .meta({ table: "salesOrder" }),
  input: z.looseObject({
    customerId: z.string(),
    salesOrderId: z.string().optional(),
    locationId: z.string().optional(),
    status: z
      .enum([
        "Draft",
        "In Progress",
        "Needs Approval",
        "To Ship and Invoice",
        "To Ship",
        "To Invoice",
        "Completed",
        "Cancelled",
        "Closed"
      ])
      .optional(),
    currencyCode: z.string().optional(),
    orderDate: z.string().optional(),
    customerContactId: z.string().optional(),
    customerLocationId: z.string().optional(),
    quoteId: z.string().optional(),
    opportunityId: z.string().optional(),
    requestedDate: z.string().optional(),
    promisedDate: z.string().optional(),
    notes: z.string().optional(),
    customerReference: z.string().optional(),
    customerEngineeringContactId: z.string().optional(),
    salesPersonId: z.string().optional(),
    customFields: z.unknown().optional()
  }),
  permission: { "sales.salesOrders": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertSalesOrder(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().forUpsert() as never
      )
    );
  }
});

export const upsertSalesOrderShipment = defineServiceFn({
  publish: true,
  title: "Upsert sales order shipment",
  output: rows.salesOrderShipment
    .pick({ id: true })
    .meta({ table: "salesOrderShipment" }),
  input: z.looseObject({
    id: z.string(),
    locationId: z.string().optional(),
    shippingMethodId: z.string().optional(),
    trackingNumber: z.string(),
    deliveryDate: z.string().optional(),
    receiptRequestedDate: z.string().optional(),
    receiptPromisedDate: z.string().optional(),
    dropShipment: z.boolean().optional(),
    customerId: z.string().optional(),
    customerLocationId: z.string().optional(),
    supplierId: z.string().optional(),
    supplierLocationId: z.string().optional(),
    shippingCost: z.number().optional(),
    notes: z.string().optional(),
    incoterm: z
      .enum([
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
      ])
      .optional(),
    incotermLocation: z.string().optional(),
    customFields: z.unknown().optional()
  }),
  permission: { "sales.salesOrders": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSalesOrderShipment(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const updateSalesOrderLineOrder = defineServiceFn({
  publish: true,
  title: "Update sales order line order",
  input: z.looseObject({
    salesOrderId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: { "sales.salesOrders": "Edit" },
  async run(ctx, input) {
    return await service.updateSalesOrderLineOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.salesOrderId as never,
      payload(ctx, input.updates).forUpdate() as never
    );
  }
});

export const upsertSalesOrderPayment = defineServiceFn({
  publish: true,
  title: "Upsert sales order payment",
  output: rows.salesOrderPayment
    .pick({ id: true })
    .meta({ table: "salesOrderPayment" }),
  input: z.looseObject({
    id: z.string(),
    invoiceCustomerId: z.string().optional(),
    invoiceCustomerLocationId: z.string().optional(),
    invoiceCustomerContactId: z.string().optional(),
    paymentTermId: z.string().optional(),
    paymentComplete: z.boolean().optional(),
    currencyCode: z
      .enum([
        "AFN",
        "AFA",
        "ALL",
        "ALK",
        "DZD",
        "ADP",
        "AOA",
        "AOK",
        "AON",
        "AOR",
        "ARA",
        "ARS",
        "ARM",
        "ARP",
        "ARL",
        "AMD",
        "AWG",
        "AUD",
        "ATS",
        "AZN",
        "AZM",
        "BSD",
        "BHD",
        "BDT",
        "BBD",
        "BYN",
        "BYB",
        "BYR",
        "BEF",
        "BEC",
        "BEL",
        "BZD",
        "BMD",
        "BTN",
        "BOB",
        "BOL",
        "BOV",
        "BOP",
        "BAM",
        "BAD",
        "BAN",
        "BWP",
        "BRC",
        "BRZ",
        "BRE",
        "BRR",
        "BRN",
        "BRB",
        "BRL",
        "GBP",
        "BND",
        "BGL",
        "BGN",
        "BGO",
        "BGM",
        "BUK",
        "BIF",
        "XPF",
        "KHR",
        "CAD",
        "CVE",
        "KYD",
        "XAF",
        "CLE",
        "CLP",
        "CLF",
        "CNX",
        "CNY",
        "CNH",
        "COP",
        "COU",
        "KMF",
        "CDF",
        "CRC",
        "HRD",
        "HRK",
        "CUC",
        "CUP",
        "CYP",
        "CZK",
        "CSK",
        "DKK",
        "DJF",
        "DOP",
        "NLG",
        "XCD",
        "DDM",
        "ECS",
        "ECV",
        "EGP",
        "GQE",
        "ERN",
        "EEK",
        "ETB",
        "EUR",
        "XBA",
        "XEU",
        "XBB",
        "XBC",
        "XBD",
        "FKP",
        "FJD",
        "FIM",
        "FRF",
        "XFO",
        "XFU",
        "GMD",
        "GEK",
        "GEL",
        "DEM",
        "GHS",
        "GHC",
        "GIP",
        "XAU",
        "GRD",
        "GTQ",
        "GWP",
        "GNF",
        "GNS",
        "GYD",
        "HTG",
        "HNL",
        "HKD",
        "HUF",
        "IMP",
        "ISK",
        "ISJ",
        "INR",
        "IDR",
        "IRR",
        "IQD",
        "IEP",
        "ILS",
        "ILP",
        "ILR",
        "ITL",
        "JMD",
        "JPY",
        "JOD",
        "KZT",
        "KES",
        "KWD",
        "KGS",
        "LAK",
        "LVL",
        "LVR",
        "LBP",
        "LSL",
        "LRD",
        "LYD",
        "LTL",
        "LTT",
        "LUL",
        "LUC",
        "LUF",
        "MOP",
        "MKD",
        "MKN",
        "MGA",
        "MGF",
        "MWK",
        "MYR",
        "MVR",
        "MVP",
        "MLF",
        "MTL",
        "MTP",
        "MRU",
        "MRO",
        "MUR",
        "MXV",
        "MXN",
        "MXP",
        "MDC",
        "MDL",
        "MCF",
        "MNT",
        "MAD",
        "MAF",
        "MZE",
        "MZN",
        "MZM",
        "MMK",
        "NAD",
        "NPR",
        "ANG",
        "TWD",
        "NZD",
        "NIO",
        "NIC",
        "NGN",
        "KPW",
        "NOK",
        "OMR",
        "PKR",
        "XPD",
        "PAB",
        "PGK",
        "PYG",
        "PEI",
        "PEN",
        "PES",
        "PHP",
        "XPT",
        "PLN",
        "PLZ",
        "PTE",
        "GWE",
        "QAR",
        "XRE",
        "RHD",
        "RON",
        "ROL",
        "RUB",
        "RUR",
        "RWF",
        "SVC",
        "WST",
        "SAR",
        "RSD",
        "CSD",
        "SCR",
        "SLL",
        "XAG",
        "SGD",
        "SKK",
        "SIT",
        "SBD",
        "SOS",
        "ZAR",
        "ZAL",
        "KRH",
        "KRW",
        "KRO",
        "SSP",
        "SUR",
        "ESP",
        "ESA",
        "ESB",
        "XDR",
        "LKR",
        "SHP",
        "XSU",
        "SDD",
        "SDG",
        "SDP",
        "SRD",
        "SRG",
        "SZL",
        "SEK",
        "CHF",
        "SYP",
        "STN",
        "STD",
        "TVD",
        "TJR",
        "TJS",
        "TZS",
        "XTS",
        "THB",
        "XXX",
        "TPE",
        "TOP",
        "TTD",
        "TND",
        "TRY",
        "TRL",
        "TMT",
        "TMM",
        "USD",
        "USN",
        "USS",
        "UGX",
        "UGS",
        "UAH",
        "UAK",
        "AED",
        "UYW",
        "UYU",
        "UYP",
        "UYI",
        "UZS",
        "VUV",
        "VES",
        "VEB",
        "VEF",
        "VND",
        "VNN",
        "CHE",
        "CHW",
        "XOF",
        "YDD",
        "YER",
        "YUN",
        "YUD",
        "YUM",
        "YUR",
        "ZWN",
        "ZRN",
        "ZRZ",
        "ZMW",
        "ZMK",
        "ZWD",
        "ZWR",
        "ZWL",
        "XUA"
      ])
      .optional(),
    customFields: z.unknown().optional()
  }),
  permission: { "sales.salesOrders": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSalesOrderPayment(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const createSalesRFQ = defineServiceFn({
  publish: true,
  title: "Create a sales rfq",
  description: "Upsert sales r f q",
  output: z.array(rows.salesRfq.pick({ id: true }).meta({ table: "salesRfq" })),
  input: z.looseObject({
    customerLocationId: z.string().optional(),
    customerContactId: z.string().optional(),
    customerEngineeringContactId: z.string().optional(),
    customerId: z.string().min(1),
    customerReference: z.string().optional(),
    expirationDate: z.string().optional(),
    externalNotes: optionalTiptapDoc,
    internalNotes: optionalTiptapDoc,
    locationId: z.string().optional(),
    rfqDate: z.string().min(1),
    status: z.enum(["Draft", "Ready for Quote", "Quoted", "Closed"]).optional(),
    salesPersonId: z.string().optional(),
    rfqId: z.string(),
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "sales.rfqs": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSalesRFQ(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateSalesRFQ = defineServiceFn({
  publish: true,
  title: "Update a sales rfq",
  description: "Upsert sales r f q",
  output: z.array(rows.salesRfq.pick({ id: true }).meta({ table: "salesRfq" })),
  input: z
    .looseObject({
      customerLocationId: z.string().optional(),
      customerContactId: z.string().optional(),
      customerEngineeringContactId: z.string().optional(),
      customerId: z.string().min(1),
      customerReference: z.string().optional(),
      expirationDate: z.string().optional(),
      externalNotes: optionalTiptapDoc,
      internalNotes: optionalTiptapDoc,
      locationId: z.string().optional(),
      rfqDate: z.string().min(1),
      status: z
        .enum(["Draft", "Ready for Quote", "Quoted", "Closed"])
        .optional(),
      salesPersonId: z.string().optional(),
      rfqId: z.string(),
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "sales.rfqs": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSalesRFQ(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never,
        // Sales → Quotes owns the opportunity a customer change follows to.
        ctx.asSystem.supabase
      )
    );
  }
});

export const createSalesRFQLine = defineServiceFn({
  publish: true,
  title: "Create a sales rfqline",
  description: "Upsert sales r f q line",
  output: rows.salesRfqLine.pick({ id: true }).meta({ table: "salesRfqLine" }),
  input: z.looseObject({
    salesRfqId: z.string().min(1),
    customerPartId: z.string().min(1),
    customerPartRevision: z.string().optional(),
    itemId: z.string().optional(),
    description: z.string().optional(),
    quantity: z.array(z.number().min(0.00001)),
    unitOfMeasureCode: z.string().min(1),
    order: z.number().min(0),
    modelUploadId: z.string().optional(),
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "sales.rfqs": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSalesRFQLine(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateSalesRFQLine = defineServiceFn({
  publish: true,
  title: "Update a sales rfqline",
  description: "Upsert sales r f q line",
  output: rows.salesRfqLine.pick({ id: true }).meta({ table: "salesRfqLine" }),
  input: z
    .looseObject({
      salesRfqId: z.string().min(1),
      customerPartId: z.string().min(1),
      customerPartRevision: z.string().optional(),
      itemId: z.string().optional(),
      description: z.string().optional(),
      quantity: z.array(z.number().min(0.00001)),
      unitOfMeasureCode: z.string().min(1),
      order: z.number().min(0),
      modelUploadId: z.string().optional(),
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "sales.rfqs": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSalesRFQLine(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const updateSalesRFQLineOrder = defineServiceFn({
  publish: true,
  title: "Update sales r f q line order",
  input: z.looseObject({
    salesRfqId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: { "sales.rfqs": "Edit" },
  async run(ctx, input) {
    return await service.updateSalesRFQLineOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.salesRfqId as never,
      payload(ctx, input.updates).forUpdate() as never
    );
  }
});

export const getReturnReasons = defineServiceFn({
  publish: "read",
  title: "Get return reasons",
  output: z
    .array(
      rows.returnReason
        .pick({
          companyId: true,
          createdAt: true,
          createdBy: true,
          id: true,
          inventoryValueZero: true,
          name: true,
          updatedAt: true,
          updatedBy: true
        })
        .extend({
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "returnReason" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "sales.returnReasons": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getReturnReasons(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getReturnReasonsList = defineServiceFn({
  publish: "read",
  title: "Get return reasons list",
  output: z.array(
    rows.returnReason
      .pick({ id: true, name: true, inventoryValueZero: true })
      .meta({ table: "returnReason" })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getReturnReasonsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getReturnReason = defineServiceFn({
  publish: "read",
  title: "Get return reason",
  output: rows.returnReason
    .pick({
      companyId: true,
      createdAt: true,
      createdBy: true,
      id: true,
      inventoryValueZero: true,
      name: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "returnReason" }),
  input: z.looseObject({ returnReasonId: z.string() }),
  permission: { "sales.returnReasons": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getReturnReason(
        ctx.asCaller.supabase,
        input.returnReasonId as never
      )
    );
  }
});

export const createReturnReason = defineServiceFn({
  publish: true,
  title: "Create a return reason",
  description: "Upsert return reason",
  output: rows.returnReason.pick({ id: true }).meta({ table: "returnReason" }),
  input: z.looseObject({
    name: z.string().min(1),
    inventoryValueZero: z.boolean().optional(),
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "sales.returnReasons": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertReturnReason(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateReturnReason = defineServiceFn({
  publish: true,
  title: "Update a return reason",
  description: "Upsert return reason",
  output: rows.returnReason.pick({ id: true }).meta({ table: "returnReason" }),
  input: z
    .looseObject({
      name: z.string().min(1),
      inventoryValueZero: z.boolean().optional(),
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "sales.returnReasons": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertReturnReason(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const deleteReturnReason = defineServiceFn({
  publish: "destructive",
  title: "Delete return reason",
  output: z.array(
    rows.returnReason.pick({ id: true }).meta({ table: "returnReason" })
  ),
  input: z.looseObject({ returnReasonId: z.string() }),
  permission: { "sales.returnReasons": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteReturnReason(
        ctx.asCaller.supabase,
        input.returnReasonId as never
      )
    );
  }
});

export const getSalesReturnOrders = defineServiceFn({
  publish: "read",
  title: "Get sales return orders",
  output: z
    .array(
      rows.salesReturnOrders
        .pick({
          assignee: true,
          companyId: true,
          createdAt: true,
          createdBy: true,
          currencyCode: true,
          customerContactId: true,
          customerId: true,
          customerLocationId: true,
          customerReference: true,
          exchangeRate: true,
          expirationDate: true,
          id: true,
          linesCount: true,
          locationId: true,
          orderDate: true,
          quantityAuthorized: true,
          quantityCredited: true,
          quantityReceived: true,
          replacementSalesOrderId: true,
          salesOrderId: true,
          salesReturnOrderId: true,
          status: true,
          updatedAt: true,
          updatedBy: true
        })
        .extend({
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ]),
          externalNotes: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ]),
          internalNotes: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "salesReturnOrder" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
    customerId: z.string().nullable().optional()
  }),
  permission: { "sales.returns": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSalesReturnOrders(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getSalesReturnOrder = defineServiceFn({
  publish: "read",
  title: "Get sales return order",
  output: rows.salesReturnOrders
    .pick({
      assignee: true,
      companyId: true,
      createdAt: true,
      createdBy: true,
      currencyCode: true,
      customerContactId: true,
      customerId: true,
      customerLocationId: true,
      customerReference: true,
      exchangeRate: true,
      expirationDate: true,
      id: true,
      linesCount: true,
      locationId: true,
      orderDate: true,
      quantityAuthorized: true,
      quantityCredited: true,
      quantityReceived: true,
      replacementSalesOrderId: true,
      salesOrderId: true,
      salesReturnOrderId: true,
      status: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      externalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      internalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "salesReturnOrder" }),
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: { "sales.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesReturnOrder(
        ctx.asCaller.supabase,
        input.salesReturnOrderId as never
      )
    );
  }
});

export const getSalesReturnOrderLines = defineServiceFn({
  publish: "read",
  title: "Get sales return order lines",
  output: z.array(
    rows.salesReturnOrderLine
      .pick({
        closedComplete: true,
        companyId: true,
        createdAt: true,
        createdBy: true,
        customerAssetId: true,
        disposition: true,
        id: true,
        itemId: true,
        lineNumber: true,
        problem: true,
        quantity: true,
        quantityReceived: true,
        quantityShipped: true,
        restockFeePercent: true,
        returnReasonId: true,
        returnType: true,
        salesInvoiceLineId: true,
        salesOrderLineId: true,
        salesReturnOrderId: true,
        shipmentLineId: true,
        unitOfMeasureCode: true,
        unitPrice: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        returnReason: z
          .object({
            name: z.string()
          })
          .nullable(),
        item: z.object({
          name: z.string(),
          readableIdWithRevision: z.string().nullable(),
          itemTrackingType: z.enum([
            "Batch",
            "Inventory",
            "Non-Inventory",
            "Serial"
          ]),
          thumbnailPath: z.string().nullable(),
          type: z.enum([
            "Consumable",
            "Fixture",
            "Material",
            "Part",
            "Service",
            "Tool"
          ])
        })
      })
      .meta({ table: "salesReturnOrderLine" })
  ),
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: { "sales.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesReturnOrderLines(
        ctx.asCaller.supabase,
        input.salesReturnOrderId as never,
        ctx.company.id
      )
    );
  }
});

export const getSalesReturnOrderLine = defineServiceFn({
  publish: "read",
  title: "Get sales return order line",
  output: rows.salesReturnOrderLine
    .pick({
      closedComplete: true,
      companyId: true,
      createdAt: true,
      createdBy: true,
      customerAssetId: true,
      disposition: true,
      id: true,
      itemId: true,
      lineNumber: true,
      problem: true,
      quantity: true,
      quantityReceived: true,
      quantityShipped: true,
      restockFeePercent: true,
      returnReasonId: true,
      returnType: true,
      salesInvoiceLineId: true,
      salesOrderLineId: true,
      salesReturnOrderId: true,
      shipmentLineId: true,
      unitOfMeasureCode: true,
      unitPrice: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "salesReturnOrderLine" }),
  input: z.looseObject({ lineId: z.string() }),
  permission: { "sales.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesReturnOrderLine(
        ctx.asCaller.supabase,
        input.lineId as never
      )
    );
  }
});

export const insertSalesReturnOrder = defineServiceFn({
  publish: true,
  title: "Insert sales return order",
  output: rows.salesReturnOrder
    .pick({ id: true, salesReturnOrderId: true })
    .meta({ table: "salesReturnOrder" }),
  input: z.looseObject({
    customerId: z.string(),
    salesReturnOrderId: z.string().optional(),
    orderDate: z.string(),
    customerLocationId: z.string().optional(),
    customerContactId: z.string().optional(),
    customerReference: z.string().optional(),
    locationId: z.string().optional(),
    salesOrderId: z.string().optional(),
    currencyCode: z.string().optional(),
    expirationDate: z.string().optional(),
    assignee: z.string().optional(),
    customFields: z.unknown().optional()
  }),
  permission: { "sales.returns": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertSalesReturnOrder(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().forUpsert() as never
      )
    );
  }
});

export const deleteSalesReturnOrder = defineServiceFn({
  publish: "destructive",
  title: "Delete sales return order",
  output: z.array(
    rows.salesReturnOrder.pick({ id: true }).meta({ table: "salesReturnOrder" })
  ),
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: { "sales.returns": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSalesReturnOrder(
        ctx.asCaller.supabase,
        input.salesReturnOrderId as never
      )
    );
  }
});

export const deleteSalesReturnOrderLine = defineServiceFn({
  publish: "destructive",
  title: "Delete sales return order line",
  output: z.array(
    rows.salesReturnOrderLine
      .pick({ id: true })
      .meta({ table: "salesReturnOrderLine" })
  ),
  input: z.looseObject({ lineId: z.string() }),
  permission: { "sales.returns": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSalesReturnOrderLine(
        ctx.asCaller.supabase,
        input.lineId as never
      )
    );
  }
});

export const getSalesReturnOrderReceipts = defineServiceFn({
  publish: "read",
  title: "Get sales return order receipts",
  output: z.array(
    rows.receipt
      .pick({
        id: true,
        receiptId: true,
        status: true,
        postingDate: true,
        createdAt: true
      })
      .meta({ table: "receipt" })
  ),
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: { "sales.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesReturnOrderReceipts(
        ctx.asCaller.supabase,
        input.salesReturnOrderId as never,
        ctx.company.id
      )
    );
  }
});

export const getSalesReturnOrderCredits = defineServiceFn({
  publish: "read",
  title: "Get sales return order credits",
  output: z.array(
    z.object({
      id: z.string(),
      memoId: z.string(),
      status: z.enum(["Draft", "Posted", "Voided"]),
      amount: z.number(),
      currencyCode: z.string(),
      memoDate: z.string(),
      postingDate: z.string().nullable()
    })
  ),
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: { "sales.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesReturnOrderCredits(
        ctx.asCaller.supabase,
        input.salesReturnOrderId as never,
        ctx.company.id
      )
    );
  }
});

export const getSalesReturnOrderIssues = defineServiceFn({
  publish: "read",
  title: "Get sales return order issues",
  output: z.array(
    z.object({
      id: z.string(),
      salesReturnOrderLineId: z.string(),
      nonConformance: z.object({
        id: z.string(),
        nonConformanceId: z.string(),
        name: z.string(),
        status: z.enum(["Closed", "In Progress", "Registered"])
      })
    })
  ),
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: { "sales.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesReturnOrderIssues(
        ctx.asCaller.supabase,
        input.salesReturnOrderId as never,
        ctx.company.id
      )
    );
  }
});

export const reopenSalesReturnOrder = defineServiceFn({
  publish: true,
  title: "Reopen an RMA to Draft so its lines can be edited again",
  input: z.looseObject({ id: z.string() }),
  permission: { "sales.returns": "Edit" },
  async run(ctx, input) {
    return await service.reopenSalesReturnOrder(
      ctx.asSystem.pg,
      payload(ctx, input).withUser().build() as never
    );
  }
});

export const cancelSalesReturnOrder = defineServiceFn({
  publish: true,
  title: "Cancel sales return order",
  output: rows.salesReturnOrder
    .pick({ id: true })
    .meta({ table: "salesReturnOrder" }),
  input: z.looseObject({ id: z.string() }),
  permission: { "sales.returns": "Edit" },
  async run(ctx, input) {
    return await service.cancelSalesReturnOrder(
      ctx.asSystem.pg,
      payload(ctx, input).withUser().build() as never
    );
  }
});

export const shortCloseSalesReturnOrderLine = defineServiceFn({
  publish: true,
  title:
    'Short-close ("stop expecting") an RMA line — the shortClosePurchaseOrderLine mechanic',
  input: z.looseObject({
    lineId: z.string(),
    salesReturnOrderId: z.string(),
    intent: z.enum(["close", "reopen"])
  }),
  permission: { "sales.returns": "Edit" },
  async run(ctx, input) {
    return await service.shortCloseSalesReturnOrderLine(
      ctx.asSystem.pg,
      payload(ctx, input).withUser().build() as never
    );
  }
});

export const getReturnableLinesForCustomer = defineServiceFn({
  publish: "read",
  title:
    "Returnable shipment lines for a customer, searched + paginated in the database via the get_returnable_shipment_lines RPC",
  output: z.array(
    z.object({
      alreadyReturned: z.number(),
      itemId: z.string(),
      itemName: z.string(),
      itemReadableId: z.string(),
      itemTrackingType: z.string(),
      returnableQuantity: z.number(),
      salesOrderLineId: z.string(),
      salesOrderReadableId: z.string(),
      shipmentLineId: z.string(),
      shipmentReadableId: z.string(),
      shippedQuantity: z.number(),
      totalCount: z.number(),
      unitOfMeasureCode: z.string(),
      unitPrice: z.number()
    })
  ),
  input: z.looseObject({
    customerId: z.string(),
    salesOrderId: z.string().optional(),
    search: z.string().optional(),
    limit: z.number().optional(),
    offset: z.number().optional()
  }),
  permission: { "sales.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getReturnableLinesForCustomer(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.customerId as never,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getShippedTrackedEntitiesForCustomer = defineServiceFn({
  publish: "read",
  title:
    "Serials and batches shipped to a customer, for the lines of a return: consumed tracked entities tagged with one of its posted shipments",
  output: z.array(
    z.object({
      id: z.string(),
      readableId: z.string().nullable(),
      quantity: z.number(),
      status: z.enum([
        "Available",
        "Consumed",
        "On Hold",
        "Rejected",
        "Reserved",
        "Scrapped"
      ]),
      attributes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.null()
      ])
    })
  ),
  input: z.looseObject({ customerId: z.string(), itemId: z.string() }),
  permission: { "sales.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getShippedTrackedEntitiesForCustomer(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.customerId as never,
        input.itemId as never
      )
    );
  }
});

export const getCreditableQuantities = defineServiceFn({
  publish: "read",
  title:
    "Per-line creditable pool = received − already credited, for the Return to Stock lines (a Service or Warranty unit is not credited)",
  output: z.array(
    z.object({
      salesReturnOrderLineId: z.string(),
      lineNumber: z.number(),
      quantityReceived: z.number(),
      quantityCredited: z.number(),
      creditableQuantity: z.number(),
      unitPrice: z.number(),
      restockFeePercent: z.number()
    })
  ),
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: { "sales.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCreditableQuantities(
        ctx.asCaller.supabase,
        input.salesReturnOrderId as never,
        ctx.company.id
      )
    );
  }
});

export const createSalesReturnOrderCredit = defineServiceFn({
  publish: true,
  title:
    "Issue Credit: one AR memo (direction Credit, linked via memo.salesReturnOrderId) + per-line salesReturnOrderCreditLine breakdown",
  output: z.string(),
  input: z.looseObject({
    salesReturnOrderId: z.string(),
    memoDate: z.string(),
    lines: z.array(
      z.looseObject({
        salesReturnOrderLineId: z.string(),
        quantity: z.number()
      })
    )
  }),
  permission: { "invoicing.creditMemos": "Create" },
  async run(ctx, input) {
    return await service.createSalesReturnOrderCredit(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      payload(ctx, input).withGroup().withUser().forUpsert() as never
    );
  }
});

export const createReplacementSalesOrder = defineServiceFn({
  publish: true,
  title:
    "Create a replacement sales order from a return: a Draft order of the Return to Stock lines at their resolved prices, which the user can change. A Service or Warranty line is replaced from its own line (No-charge Replacement), never here",
  description:
    "One replacement per return: calling it again returns the existing order.",
  output: rows.salesOrder.pick({ id: true }).meta({ table: "salesOrder" }),
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: { "sales.salesOrders": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createReplacementSalesOrder(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().withUser().forUpsert() as never,
        ctx.asSystem.supabase
      )
    );
  }
});

export const setSalesReturnOrderLineDisposition = defineServiceFn({
  publish: true,
  title: "Set an RMA line's disposition",
  output: rows.salesReturnOrderLine
    .pick({ id: true })
    .meta({ table: "salesReturnOrderLine" }),
  input: z.looseObject({
    lineId: z.string(),
    disposition: z.enum([
      "Conditional Acceptance",
      "Deviation Accepted",
      "Hold",
      "No Action Required",
      "Pending",
      "Quarantine",
      "Repair",
      "Return to Supplier",
      "Rework",
      "Scrap",
      "Use As Is",
      "Return to Customer"
    ])
  }),
  permission: { "sales.returns": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.setSalesReturnOrderLineDisposition(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).withUser().forUpdate() as never
      )
    );
  }
});

export const createOpportunityDocumentUploadUrl = defineServiceFn({
  publish: true,
  title:
    "Create a presigned upload URL for an opportunity (quote/sales order/RFQ/sales invoice) document",
  output: z.object({
    signedUrl: z.string(),
    token: z.string(),
    path: z.string()
  }),
  input: z.looseObject({ opportunityId: z.string(), name: z.string() }),
  permission: { "sales.quotes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createOpportunityDocumentUploadUrl(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

export const getOpportunityDocumentDownloadUrl = defineServiceFn({
  publish: "read",
  title:
    "Get a signed download URL for an opportunity (quote/sales order/RFQ/sales invoice) document",
  description: `A signed link to a file on the opportunity's Files tab, valid for an hour
(\`expiresIn\`, in seconds). The response carries the link, never the file.
\`name\` is the file's name as \`sales_getOpportunityDocuments\` lists it, or the
name given to \`sales_createOpportunityDocumentUploadUrl\` (an image converted on upload, such as HEIC,
is listed as \`.jpg\` or \`.webp\`). A file that is not
there is not found.`,
  output: z.object({
    path: z.string(),
    signedUrl: z.string(),
    expiresIn: z.number()
  }),
  input: z.object({
    opportunityId: z.string().min(1),
    name: z.string().min(1)
  }),
  permission: {
    anyOf: [{ "sales.quotes": "View" }, { "invoicing.salesInvoices": "View" }]
  },
  async run(ctx, { opportunityId, name }) {
    return signRecordFileUrl(ctx, {
      folder: "opportunity",
      entityId: opportunityId,
      name
    });
  }
});

export const createOpportunityLineDocumentUploadUrl = defineServiceFn({
  publish: true,
  title: "Create a presigned upload URL for an opportunity LINE document",
  output: z.object({
    signedUrl: z.string(),
    token: z.string(),
    path: z.string()
  }),
  input: z.looseObject({ lineId: z.string(), name: z.string() }),
  permission: { "sales.quotes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createOpportunityLineDocumentUploadUrl(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

export const getOpportunityLineDocumentDownloadUrl = defineServiceFn({
  publish: "read",
  title: "Get a signed download URL for an opportunity LINE document",
  description: `A signed link to a file on the line's Files tab, valid for an hour
(\`expiresIn\`, in seconds). The response carries the link, never the file.
\`name\` is the file's name as \`sales_getOpportunityLineDocuments\` lists it, or
the name given to \`sales_createOpportunityLineDocumentUploadUrl\` (an image converted on upload, such as HEIC,
is listed as \`.jpg\` or \`.webp\`). A file that
is not there is not found.`,
  output: z.object({
    path: z.string(),
    signedUrl: z.string(),
    expiresIn: z.number()
  }),
  input: z.object({ lineId: z.string().min(1), name: z.string().min(1) }),
  permission: { "sales.quotes": "View" },
  async run(ctx, { lineId, name }) {
    return signRecordFileUrl(ctx, {
      folder: "opportunity-line",
      entityId: lineId,
      name
    });
  }
});

export const getRentalAgreements = defineServiceFn({
  publish: "read",
  title: "Get rental agreements",
  output: z.array(
    z
      .object({
        activatedAt: z.string().nullable(),
        billingCycle: z
          .enum(["28 Days", "Calendar Month", "Monthly"])
          .nullable(),
        billingTiming: z.enum(["Advance", "Arrears"]).nullable(),
        closedAt: z.string().nullable(),
        companyId: z.string().nullable(),
        createdAt: z.string().nullable(),
        createdBy: z.string().nullable(),
        currencyCode: z.string().nullable(),
        customerContactId: z.string().nullable(),
        customerId: z.string().nullable(),
        customerLocationId: z.string().nullable(),
        customerName: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        depositAmount: z.number().nullable(),
        discountRate: z.number().nullable(),
        effectiveInvoiceAutomation: z
          .enum([
            "Draft Only",
            "Manual",
            "Post",
            "Post and Email",
            "Post and Send via Stripe"
          ])
          .nullable(),
        endDate: z.string().nullable(),
        exchangeRate: z.number().nullable(),
        id: z.string().nullable(),
        invoiceAutomation: z
          .enum([
            "Draft Only",
            "Manual",
            "Post",
            "Post and Email",
            "Post and Send via Stripe"
          ])
          .nullable(),
        lineCount: z.number().nullable(),
        locationId: z.string().nullable(),
        nextDueOn: z.string().nullable(),
        notes: z.string().nullable(),
        onRentCount: z.number().nullable(),
        ownershipTransfers: z.boolean().nullable(),
        paymentTermId: z.string().nullable(),
        purchaseOptionAmount: z.number().nullable(),
        purchaseOptionReasonablyCertain: z.boolean().nullable(),
        rentalAgreementId: z.string().nullable(),
        salesPersonId: z.string().nullable(),
        specializedAsset: z.boolean().nullable(),
        startDate: z.string().nullable(),
        status: z.enum(["Active", "Cancelled", "Closed", "Draft"]).nullable(),
        taxCodeId: z.string().nullable(),
        taxPercent: z.number().nullable(),
        unbilledAmount: z.number().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
      .meta({ table: "rentalAgreement" })
  ),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "sales.rentalAgreements": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getRentalAgreements(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getRentalAgreement = defineServiceFn({
  publish: "read",
  title: "Get rental agreement",
  output: z
    .object({
      activatedAt: z.string().nullable(),
      billingCycle: z.enum(["28 Days", "Calendar Month", "Monthly"]).nullable(),
      billingTiming: z.enum(["Advance", "Arrears"]).nullable(),
      closedAt: z.string().nullable(),
      companyId: z.string().nullable(),
      createdAt: z.string().nullable(),
      createdBy: z.string().nullable(),
      currencyCode: z.string().nullable(),
      customerContactId: z.string().nullable(),
      customerId: z.string().nullable(),
      customerLocationId: z.string().nullable(),
      customerName: z.string().nullable(),
      customFields: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      depositAmount: z.number().nullable(),
      discountRate: z.number().nullable(),
      effectiveInvoiceAutomation: z
        .enum([
          "Draft Only",
          "Manual",
          "Post",
          "Post and Email",
          "Post and Send via Stripe"
        ])
        .nullable(),
      endDate: z.string().nullable(),
      exchangeRate: z.number().nullable(),
      id: z.string().nullable(),
      invoiceAutomation: z
        .enum([
          "Draft Only",
          "Manual",
          "Post",
          "Post and Email",
          "Post and Send via Stripe"
        ])
        .nullable(),
      lineCount: z.number().nullable(),
      locationId: z.string().nullable(),
      nextDueOn: z.string().nullable(),
      notes: z.string().nullable(),
      onRentCount: z.number().nullable(),
      ownershipTransfers: z.boolean().nullable(),
      paymentTermId: z.string().nullable(),
      purchaseOptionAmount: z.number().nullable(),
      purchaseOptionReasonablyCertain: z.boolean().nullable(),
      rentalAgreementId: z.string().nullable(),
      salesPersonId: z.string().nullable(),
      specializedAsset: z.boolean().nullable(),
      startDate: z.string().nullable(),
      status: z.enum(["Active", "Cancelled", "Closed", "Draft"]).nullable(),
      taxCodeId: z.string().nullable(),
      taxPercent: z.number().nullable(),
      unbilledAmount: z.number().nullable(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable()
    })
    .meta({ table: "rentalAgreement" }),
  input: z.looseObject({ rentalAgreementId: z.string() }),
  permission: { "sales.rentalAgreements": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalAgreement(
        ctx.asCaller.supabase,
        input.rentalAgreementId as never,
        ctx.company.id
      )
    );
  }
});

export const deleteRentalAgreement = defineServiceFn({
  publish: "destructive",
  title:
    "Only a Draft agreement can be deleted — an activated one has billing periods and possibly invoices; it is cancelled or closed instead",
  output: rows.rentalAgreement
    .pick({ id: true })
    .meta({ table: "rentalAgreement" }),
  input: z.looseObject({ rentalAgreementId: z.string() }),
  permission: { "sales.rentalAgreements": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteRentalAgreement(
        ctx.asCaller.supabase,
        input.rentalAgreementId as never,
        ctx.company.id
      )
    );
  }
});

export const getRentalAgreementLines = defineServiceFn({
  publish: "read",
  title: "Get rental agreement lines",
  output: z.array(
    rows.rentalAgreementLine
      .pick({
        classificationOverride: true,
        classificationOverrideReason: true,
        commencementJournalId: true,
        companyId: true,
        createdAt: true,
        createdBy: true,
        deliveredAt: true,
        economicLifeMonths: true,
        fairValue: true,
        fixedAssetId: true,
        guaranteedResidualValue: true,
        id: true,
        initialNetInvestment: true,
        itemId: true,
        lessorClassification: true,
        meterIn: true,
        meterOut: true,
        quantity: true,
        rate: true,
        rateUnit: true,
        rentalAgreementId: true,
        returnedAt: true,
        returnNotes: true,
        sellingProfit: true,
        status: true,
        trackedEntityId: true,
        unguaranteedResidualValue: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        classificationInputs: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        fixedAsset: z
          .object({
            id: z.string(),
            fixedAssetId: z.string(),
            name: z.string(),
            serialNumber: z.string().nullable()
          })
          .nullable(),
        item: z.object({
          readableIdWithRevision: z.string().nullable(),
          name: z.string(),
          thumbnailPath: z.string().nullable()
        })
      })
      .meta({ table: "rentalAgreementLine" })
  ),
  input: z.looseObject({ rentalAgreementId: z.string() }),
  permission: { "sales.rentalAgreements": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalAgreementLines(
        ctx.asCaller.supabase,
        input.rentalAgreementId as never,
        ctx.company.id
      )
    );
  }
});

export const getRentalAgreementLine = defineServiceFn({
  publish: "read",
  title: "Get rental agreement line",
  output: rows.rentalAgreementLine
    .pick({
      classificationOverride: true,
      classificationOverrideReason: true,
      commencementJournalId: true,
      companyId: true,
      createdAt: true,
      createdBy: true,
      deliveredAt: true,
      economicLifeMonths: true,
      fairValue: true,
      fixedAssetId: true,
      guaranteedResidualValue: true,
      id: true,
      initialNetInvestment: true,
      itemId: true,
      lessorClassification: true,
      meterIn: true,
      meterOut: true,
      quantity: true,
      rate: true,
      rateUnit: true,
      rentalAgreementId: true,
      returnedAt: true,
      returnNotes: true,
      sellingProfit: true,
      status: true,
      trackedEntityId: true,
      unguaranteedResidualValue: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      classificationInputs: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      fixedAsset: z
        .object({
          id: z.string(),
          fixedAssetId: z.string(),
          name: z.string(),
          serialNumber: z.string().nullable()
        })
        .nullable(),
      item: z.object({
        readableIdWithRevision: z.string().nullable(),
        name: z.string(),
        thumbnailPath: z.string().nullable()
      })
    })
    .meta({ table: "rentalAgreementLine" }),
  input: z.looseObject({ rentalAgreementLineId: z.string() }),
  permission: { "sales.rentalAgreements": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalAgreementLine(
        ctx.asCaller.supabase,
        input.rentalAgreementLineId as never,
        ctx.company.id
      )
    );
  }
});

export const createRentalAgreementLine = defineServiceFn({
  publish: true,
  title: "Create a rental agreement line",
  description:
    "The line's item and serial always come from its fleet unit, never the form, so a line cannot name one unit and bill another's rates",
  output: rows.rentalAgreementLine
    .pick({ id: true })
    .meta({ table: "rentalAgreementLine" }),
  input: z.looseObject({
    rentalAgreementId: z.string().min(1),
    fixedAssetId: z.string().min(1),
    rateUnit: z.enum(["Day", "Week", "Month"]),
    rate: z.number().min(0).optional(),
    fairValue: z.number().min(0).optional(),
    economicLifeMonths: z.number().int().gt(0).optional(),
    guaranteedResidualValue: z.number().min(0).optional(),
    unguaranteedResidualValue: z.number().min(0).optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "sales.rentalAgreements": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertRentalAgreementLine(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateRentalAgreementLine = defineServiceFn({
  publish: true,
  title: "Update a rental agreement line",
  description:
    "The line's item and serial always come from its fleet unit, never the form, so a line cannot name one unit and bill another's rates",
  output: rows.rentalAgreementLine
    .pick({ id: true })
    .meta({ table: "rentalAgreementLine" }),
  input: z
    .looseObject({
      rentalAgreementId: z.string().min(1),
      fixedAssetId: z.string().min(1),
      rateUnit: z.enum(["Day", "Week", "Month"]),
      rate: z.number().min(0).optional(),
      fairValue: z.number().min(0).optional(),
      economicLifeMonths: z.number().int().gt(0).optional(),
      guaranteedResidualValue: z.number().min(0).optional(),
      unguaranteedResidualValue: z.number().min(0).optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "sales.rentalAgreements": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertRentalAgreementLine(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const deleteRentalAgreementLine = defineServiceFn({
  publish: "destructive",
  title:
    "Only from a Draft agreement — an activated line has billing periods behind it; return the unit or cancel the agreement instead",
  output: z.array(
    rows.rentalAgreementLine
      .pick({ id: true })
      .meta({ table: "rentalAgreementLine" })
  ),
  input: z.looseObject({ rentalAgreementLineId: z.string() }),
  permission: { "sales.rentalAgreements": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteRentalAgreementLine(
        ctx.asCaller.supabase,
        input.rentalAgreementLineId as never,
        ctx.company.id
      )
    );
  }
});

export const getRentalAgreementCharges = defineServiceFn({
  publish: "read",
  title: "Every charge on the agreement's lines, with the line's fleet unit",
  output: z.array(
    rows.rentalAgreementCharge
      .extend({
        rentalAgreementLine: z.object({
          id: z.string(),
          rentalAgreementId: z.string(),
          fixedAsset: z
            .object({
              fixedAssetId: z.string(),
              name: z.string()
            })
            .nullable()
        })
      })
      .meta({ table: "rentalAgreementCharge" })
  ),
  input: z.looseObject({ rentalAgreementId: z.string() }),
  permission: { "sales.rentalAgreements": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalAgreementCharges(
        ctx.asCaller.supabase,
        input.rentalAgreementId as never,
        ctx.company.id
      )
    );
  }
});

export const createRentalAgreementCharge = defineServiceFn({
  publish: true,
  title: "Create a rental agreement charge",
  description: `A variable charge (damage, delivery, overage) on one unit of an open agreement.
Without \`taxCodeId\` the charge takes the agreement's code; a code sets
\`taxPercent\` to its rate on the charge date. An empty \`taxCodeId\` keeps
\`taxPercent\` with no code.`,
  output: rows.rentalAgreementCharge
    .pick({ id: true })
    .meta({ table: "rentalAgreementCharge" }),
  input: z.looseObject({
    rentalAgreementLineId: z.string().min(1),
    chargeDate: z.string().min(1),
    description: z.string().min(1),
    amount: z.number(),
    taxPercent: z.number().min(0).max(1),
    taxCodeId: z
      .string()
      .optional()
      .describe("Omit for the agreement's code; empty for none."),
    invoiceSeparately: z.boolean().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "sales.rentalAgreements": "Create" },
  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    let taxCodeId = input.taxCodeId;
    if (taxCodeId === undefined) {
      const line = await client
        .from("rentalAgreementLine")
        .select("rentalAgreement!inner(taxCodeId)")
        .eq("id", input.rentalAgreementLineId)
        .eq("companyId", companyId)
        .single();
      if (line.error) {
        return ctx.error(
          "notFound",
          "Rental agreement line not found",
          line.error
        );
      }
      taxCodeId = line.data.rentalAgreement.taxCodeId ?? "";
    }
    const codes = await getTaxCodeInputs(client, companyId, [taxCodeId]);
    if (codes.error) {
      return ctx.error("internal", "Failed to read the tax code", codes.error);
    }
    const tax = decideWrittenLineTax({
      source: "sales",
      itemTaxable: true,
      sentTaxCodeId: taxCodeId,
      sentTaxPercent: input.taxPercent,
      sentCode: taxCodeId ? (codes.data.get(taxCodeId) ?? null) : null,
      partyDecision: null,
      date: input.chargeDate
    });
    if (tax.error !== null) return ctx.error("validation", tax.error);
    return unwrap(
      ctx,
      await service.upsertRentalAgreementCharge(
        client,
        payload(ctx, { ...input, ...tax.data }).forCreate() as never
      )
    );
  }
});

export const updateRentalAgreementCharge = defineServiceFn({
  publish: true,
  title: "Update a rental agreement charge",
  description:
    "A variable charge (damage, delivery, overage) on one unit of an open agreement",
  output: rows.rentalAgreementCharge
    .pick({ id: true })
    .meta({ table: "rentalAgreementCharge" }),
  input: z
    .looseObject({
      rentalAgreementLineId: z.string().min(1),
      chargeDate: z.string().min(1),
      description: z.string().min(1),
      amount: z.number(),
      taxPercent: z.number().min(0).max(1),
      invoiceSeparately: z.boolean().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "sales.rentalAgreements": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertRentalAgreementCharge(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const deleteRentalAgreementCharge = defineServiceFn({
  publish: "destructive",
  title: "Delete a rental agreement charge",
  description: `Only an open (Draft or Active) agreement's charges can be removed. A charge
that has been invoiced stays: void or delete the invoice first.`,
  output: rows.rentalAgreementCharge
    .pick({ id: true })
    .meta({ table: "rentalAgreementCharge" }),
  input: z.looseObject({ rentalAgreementChargeId: z.string() }),
  permission: { "sales.rentalAgreements": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteRentalAgreementCharge(
        ctx.asCaller.supabase,
        input.rentalAgreementChargeId as never,
        ctx.company.id
      )
    );
  }
});

export const getRentalBillingPeriods = defineServiceFn({
  publish: "read",
  title: "Every billing period of the agreement's lines, oldest first",
  output: z.array(
    rows.rentalBillingPeriod
      .extend({
        rentalAgreementLine: z.object({
          id: z.string(),
          rentalAgreementId: z.string(),
          fixedAsset: z
            .object({
              fixedAssetId: z.string(),
              name: z.string()
            })
            .nullable()
        }),
        memo: z
          .object({
            id: z.string(),
            memoId: z.string(),
            status: z.enum(["Draft", "Posted", "Voided"])
          })
          .nullable()
      })
      .meta({ table: "rentalBillingPeriod" })
  ),
  input: z.looseObject({ rentalAgreementId: z.string() }),
  permission: { "sales.rentalAgreements": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalBillingPeriods(
        ctx.asCaller.supabase,
        input.rentalAgreementId as never,
        ctx.company.id
      )
    );
  }
});

export const getRentableFleetAssets = defineServiceFn({
  publish: "read",
  title: "Fleet units free to put on a new line",
  output: z.array(
    rows.fleetAssets
      .pick({
        id: true,
        fixedAssetId: true,
        name: true,
        serialNumber: true,
        itemId: true,
        itemReadableId: true,
        itemName: true,
        className: true
      })
      .meta({ table: "fixedAsset" })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: { "sales.rentalAgreements": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getRentableFleetAssets(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

export const getItemRentalRate = defineServiceFn({
  publish: "read",
  title: "Get item rental rate",
  output: rows.itemRentalRate,
  input: z.looseObject({ itemId: z.string(), currencyCode: z.string() }),
  permission: { "sales.rentalAgreements": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemRentalRate(
        ctx.asCaller.supabase,
        input.itemId as never,
        ctx.company.id,
        input.currencyCode as never
      )
    );
  }
});

export const upsertItemRentalRate = defineServiceFn({
  publish: true,
  title:
    "One ladder per item and currency: an existing row is replaced in place",
  output: rows.itemRentalRate
    .pick({ id: true })
    .meta({ table: "itemRentalRate" }),
  input: z.looseObject({
    itemId: z.string().min(1),
    currencyCode: z.string().min(1),
    dayRate: z.number().min(0).optional(),
    weekRate: z.number().min(0).optional(),
    monthRate: z.number().min(0).optional()
  }),
  permission: { "sales.rentalAgreements": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertItemRentalRate(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpsert() as never
      )
    );
  }
});

export const getDefaultRentalRates = defineServiceFn({
  publish: "read",
  title:
    "The rate each item starts at on a rental line for this customer, per frequency: the customer's own rate, else its customer type's, else the item's, in effect on `asOf`. Keyed by item id",
  output: z.record(
    z.string(),
    z.object({
      Week: z
        .object({
          rate: z.number(),
          source: z.enum(["Customer", "Customer Type", "Item"])
        })
        .nullable(),
      Month: z
        .object({
          rate: z.number(),
          source: z.enum(["Customer", "Customer Type", "Item"])
        })
        .nullable(),
      Day: z
        .object({
          rate: z.number(),
          source: z.enum(["Customer", "Customer Type", "Item"])
        })
        .nullable()
    })
  ),
  input: z.looseObject({
    customerId: z.string(),
    currencyCode: z.string(),
    asOf: z.string(),
    itemIds: z.array(z.string())
  }),
  permission: { "sales.rentalAgreements": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await utils.getDefaultRentalRates(
        ctx.asCaller.supabase,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getCustomerItemRentalRates = defineServiceFn({
  publish: "read",
  title: "Get customer item rental rates",
  output: z.array(
    rows.customerItemRentalRate
      .extend({
        customer: z
          .object({
            id: z.string(),
            name: z.string()
          })
          .nullable(),
        customerType: z
          .object({
            id: z.string(),
            name: z.string()
          })
          .nullable()
      })
      .meta({ table: "customerItemRentalRate" })
  ),
  input: z.looseObject({ itemId: z.string() }),
  permission: { "sales.rentalAgreements": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerItemRentalRates(
        ctx.asCaller.supabase,
        input.itemId as never,
        ctx.company.id
      )
    );
  }
});

export const getCustomerItemRentalRate = defineServiceFn({
  publish: "read",
  title: "Get customer item rental rate",
  output: rows.customerItemRentalRate,
  input: z.looseObject({ customerItemRentalRateId: z.string() }),
  permission: { "sales.rentalAgreements": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerItemRentalRate(
        ctx.asCaller.supabase,
        input.customerItemRentalRateId as never,
        ctx.company.id
      )
    );
  }
});

export const upsertCustomerItemRentalRate = defineServiceFn({
  publish: true,
  title:
    "One row per customer (or customer type), item and currency — a second row for the same scope is refused by the unique index (23505)",
  output: rows.customerItemRentalRate
    .pick({ id: true })
    .meta({ table: "customerItemRentalRate" }),
  input: z.looseObject({
    id: z.string().optional(),
    itemId: z.string().min(1),
    currencyCode: z.string().min(1),
    customerId: z.string().optional(),
    customerTypeId: z.string().optional(),
    dayRate: z.number().min(0).optional(),
    weekRate: z.number().min(0).optional(),
    monthRate: z.number().min(0).optional(),
    validFrom: z.string().optional(),
    validTo: z.string().optional(),
    notes: z.string().optional()
  }),
  permission: { "sales.rentalAgreements": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomerItemRentalRate(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpsert() as never
      )
    );
  }
});

export const deleteCustomerItemRentalRate = defineServiceFn({
  publish: "destructive",
  title: "Delete customer item rental rate",
  output: z.array(
    rows.customerItemRentalRate
      .pick({ id: true })
      .meta({ table: "customerItemRentalRate" })
  ),
  input: z.looseObject({ customerItemRentalRateId: z.string() }),
  permission: { "sales.rentalAgreements": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomerItemRentalRate(
        ctx.asCaller.supabase,
        input.customerItemRentalRateId as never,
        ctx.company.id
      )
    );
  }
});

export const getRentalAgreementDeposits = defineServiceFn({
  publish: "read",
  title: "Customer payments held against the agreement — deposits and refunds",
  output: z.array(
    z.object({
      id: z.string(),
      paymentId: z.string(),
      paymentType: z.enum(["Disbursement", "Receipt"]),
      status: z.enum(["Draft", "Posted", "Voided"]),
      paymentDate: z.string(),
      totalAmount: z.number(),
      currencyCode: z.string()
    })
  ),
  input: z.looseObject({ rentalAgreementId: z.string() }),
  permission: { "sales.rentalAgreements": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalAgreementDeposits(
        ctx.asCaller.supabase,
        input.rentalAgreementId as never,
        ctx.company.id
      )
    );
  }
});

export const getRentalAgreementRelatedDocuments = defineServiceFn({
  publish: "read",
  title: "Get rental agreement related documents",
  output: z.object({
    shipments: z.array(
      z.object({
        id: z.string(),
        shipmentId: z.string(),
        status: z.enum(["Draft", "Pending", "Posted", "Voided"]),
        postingDate: z.string().nullable(),
        shipmentFixedAssetLine: z.array(
          z.object({
            rentalAgreementLineId: z.string().nullable(),
            shipped: z.boolean()
          })
        )
      })
    ),
    receipts: z.array(
      z.object({
        id: z.string(),
        receiptId: z.string(),
        status: z.enum(["Draft", "Pending", "Posted", "Voided"]),
        postingDate: z.string().nullable(),
        receiptFixedAssetLine: z.array(
          z.object({
            rentalAgreementLineId: z.string().nullable(),
            received: z.boolean()
          })
        )
      })
    )
  }),
  input: z.looseObject({ rentalAgreementId: z.string() }),
  permission: { "sales.rentalAgreements": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalAgreementRelatedDocuments(
        ctx.asCaller.supabase,
        input.rentalAgreementId as never,
        ctx.company.id
      )
    );
  }
});

export const getContracts = defineServiceFn({
  publish: "read",
  title:
    "Lists contracts with their customer, value invoiced to date and next invoice date",
  output: z
    .array(
      z.object({
        id: z.string().nullable(),
        customerContractId: z.string().nullable(),
        name: z.string().nullable(),
        customerId: z.string().nullable(),
        customerName: z.string().nullable(),
        contractType: z
          .enum([
            "Contraction",
            "Existing",
            "Expansion",
            "New Sales",
            "Reactivation"
          ])
          .nullable(),
        status: z.enum(["Active", "Draft", "Ended"]).nullable(),
        contractValue: z.number().nullable(),
        currencyCode: z.string().nullable(),
        endDate: z.string().nullable(),
        invoicedToDate: z.number().nullable(),
        nextInvoiceDate: z.string().nullable(),
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        companyId: z.string().nullable(),
        createdAt: z.string().nullable()
      })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "sales.serviceContracts": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getContracts(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getContract = defineServiceFn({
  publish: "read",
  title:
    "Gets one contract with its customer, value invoiced to date and next invoice date",
  output: z.object({
    billedThrough: z.string().nullable(),
    billingAlignment: z.enum(["Anniversary", "Calendar"]).nullable(),
    billingBasis: z.enum(["Project", "Schedule"]).nullable(),
    billingFrequency: z.enum(["Month", "Quarter", "Week", "Year"]).nullable(),
    billingTiming: z.enum(["Advance", "Arrears"]).nullable(),
    cancellationReason: z.string().nullable(),
    cancelledAt: z.string().nullable(),
    closeDate: z.string().nullable(),
    companyId: z.string().nullable(),
    confirmedAt: z.string().nullable(),
    confirmedBy: z.string().nullable(),
    contractorRetainsRights: z.boolean().nullable(),
    contractType: z
      .enum([
        "Contraction",
        "Existing",
        "Expansion",
        "New Sales",
        "Reactivation"
      ])
      .nullable(),
    contractValue: z.number().nullable(),
    createdAt: z.string().nullable(),
    createdBy: z.string().nullable(),
    currencyCode: z.string().nullable(),
    customerContractId: z.string().nullable(),
    customerId: z.string().nullable(),
    customerName: z.string().nullable(),
    customerReference: z.string().nullable(),
    customFields: z
      .union([
        z.record(
          z.string(),
          z
            .union([
              z.array(
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.record(z.string(), z.unknown()),
              z.string()
            ])
            .nullable()
        ),
        z.array(
          z
            .union([
              z.record(
                z.string(),
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.array(
                z
                  .union([
                    z.record(z.string(), z.unknown()),
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.string()
            ])
            .nullable()
        ),
        z.boolean(),
        z.number(),
        z.string()
      ])
      .nullable(),
    effectiveInvoiceAutomation: z
      .enum([
        "Draft Only",
        "Manual",
        "Post",
        "Post and Email",
        "Post and Send via Stripe"
      ])
      .nullable(),
    endDate: z.string().nullable(),
    endedAt: z.string().nullable(),
    exchangeRate: z.number().nullable(),
    firstInvoiceDate: z.string().nullable(),
    id: z.string().nullable(),
    invoiceAutomation: z
      .enum([
        "Draft Only",
        "Manual",
        "Post",
        "Post and Email",
        "Post and Send via Stripe"
      ])
      .nullable(),
    invoiceCustomerContactId: z.string().nullable(),
    invoiceCustomerId: z.string().nullable(),
    invoiceCustomerLocationId: z.string().nullable(),
    invoicedToDate: z.number().nullable(),
    lineCount: z.number().nullable(),
    name: z.string().nullable(),
    nextInvoiceDate: z.string().nullable(),
    notes: z
      .union([
        z.record(
          z.string(),
          z
            .union([
              z.array(
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.record(z.string(), z.unknown()),
              z.string()
            ])
            .nullable()
        ),
        z.array(
          z
            .union([
              z.record(
                z.string(),
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.array(
                z
                  .union([
                    z.record(z.string(), z.unknown()),
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.string()
            ])
            .nullable()
        ),
        z.boolean(),
        z.number(),
        z.string()
      ])
      .nullable(),
    paymentContingentOnSuccess: z.boolean().nullable(),
    paymentTermId: z.string().nullable(),
    projectId: z.string().nullable(),
    recognizedToDate: z.number().nullable(),
    recognizeRevenueFrom: z.string().nullable(),
    renewal: z.enum(["End", "Renew"]).nullable(),
    renewalUplift: z.number().nullable(),
    researchFunded: z.boolean().nullable(),
    salesOrderId: z.string().nullable(),
    salesPersonId: z.string().nullable(),
    shipToCustomerLocationId: z.string().nullable(),
    startDate: z.string().nullable(),
    status: z.enum(["Active", "Draft", "Ended"]).nullable(),
    termMonths: z.number().nullable(),
    updatedAt: z.string().nullable(),
    updatedBy: z.string().nullable()
  }),
  input: z.looseObject({ customerContractId: z.string() }),
  permission: { "sales.serviceContracts": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getContract(
        ctx.asCaller.supabase,
        input.customerContractId as never,
        ctx.company.id
      )
    );
  }
});

export const getContractLines = defineServiceFn({
  publish: "read",
  title: "Lists a contract's lines with their service items",
  output: z.array(
    z.object({
      amendmentId: z.string().nullable(),
      amendsLineId: z.string().nullable(),
      billingMethod: z.enum(["Cost Plus", "Fixed", "Time & Materials"]),
      ceilingAmount: z.number().nullable(),
      companyId: z.string(),
      createdAt: z.string(),
      createdBy: z.string(),
      customerContractId: z.string(),
      customFields: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(z.unknown().nullable()),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(z.string(), z.unknown().nullable()),
                z.array(z.unknown().nullable()),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      description: z.string().nullable(),
      discountEndsOn: z.string().nullable(),
      discountPercent: z.number(),
      endDate: z.string().nullable(),
      feePercent: z.number().nullable(),
      fundedAmount: z.number().nullable(),
      fundedCost: z.number().nullable(),
      goLiveDate: z.string().nullable(),
      id: z.string(),
      itemId: z.string(),
      lineItemNumber: z.string().nullable(),
      materialHandlingPercent: z.number().nullable(),
      noticePercent: z.number(),
      noticeWindowDays: z.number(),
      parentLineId: z.string().nullable(),
      projectElementId: z.string().nullable(),
      projectId: z.string().nullable(),
      quantity: z.number(),
      rate: z.number(),
      rateUnit: z.enum(["Day", "Month", "Quarter", "Week", "Year"]).nullable(),
      revenueEndDate: z.string().nullable(),
      revenueMethod: z.enum([
        "Daily",
        "Even Period",
        "Percent Complete",
        "Right to Invoice"
      ]),
      revenueStartDate: z.string().nullable(),
      revenueType: z.enum(["One-time", "Recurring"]),
      runOutNoticeFundedCost: z.number().nullable(),
      salesOrderLineId: z.string().nullable(),
      sortOrder: z.number().nullable(),
      startDate: z.string(),
      taxCodeId: z.string().nullable(),
      taxPercent: z.number(),
      thresholdNoticeFundedCost: z.number().nullable(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable(),
      item: z.object({
        name: z.string(),
        readableIdWithRevision: z.string().nullable(),
        type: z.enum([
          "Consumable",
          "Fixture",
          "Material",
          "Part",
          "Service",
          "Tool"
        ])
      })
    })
  ),
  input: z.looseObject({ customerContractId: z.string() }),
  permission: { "sales.serviceContracts": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getContractLines(
        ctx.asCaller.supabase,
        input.customerContractId as never,
        ctx.company.id
      )
    );
  }
});

export const getContractLine = defineServiceFn({
  publish: "read",
  title: "Gets one contract line with its service item",
  output: z.object({
    amendmentId: z.string().nullable(),
    amendsLineId: z.string().nullable(),
    billingMethod: z.enum(["Cost Plus", "Fixed", "Time & Materials"]),
    ceilingAmount: z.number().nullable(),
    companyId: z.string(),
    createdAt: z.string(),
    createdBy: z.string(),
    customerContractId: z.string(),
    customFields: z
      .union([
        z.record(
          z.string(),
          z
            .union([
              z.array(
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.record(z.string(), z.unknown()),
              z.string()
            ])
            .nullable()
        ),
        z.array(
          z
            .union([
              z.record(
                z.string(),
                z
                  .union([
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.record(z.string(), z.unknown()),
                    z.string()
                  ])
                  .nullable()
              ),
              z.array(
                z
                  .union([
                    z.record(z.string(), z.unknown()),
                    z.array(z.unknown()),
                    z.boolean(),
                    z.number(),
                    z.string()
                  ])
                  .nullable()
              ),
              z.boolean(),
              z.number(),
              z.string()
            ])
            .nullable()
        ),
        z.boolean(),
        z.number(),
        z.string()
      ])
      .nullable(),
    description: z.string().nullable(),
    discountEndsOn: z.string().nullable(),
    discountPercent: z.number(),
    endDate: z.string().nullable(),
    feePercent: z.number().nullable(),
    fundedAmount: z.number().nullable(),
    fundedCost: z.number().nullable(),
    goLiveDate: z.string().nullable(),
    id: z.string(),
    itemId: z.string(),
    lineItemNumber: z.string().nullable(),
    materialHandlingPercent: z.number().nullable(),
    noticePercent: z.number(),
    noticeWindowDays: z.number(),
    parentLineId: z.string().nullable(),
    projectElementId: z.string().nullable(),
    projectId: z.string().nullable(),
    quantity: z.number(),
    rate: z.number(),
    rateUnit: z.enum(["Day", "Month", "Quarter", "Week", "Year"]).nullable(),
    revenueEndDate: z.string().nullable(),
    revenueMethod: z.enum([
      "Daily",
      "Even Period",
      "Percent Complete",
      "Right to Invoice"
    ]),
    revenueStartDate: z.string().nullable(),
    revenueType: z.enum(["One-time", "Recurring"]),
    runOutNoticeFundedCost: z.number().nullable(),
    salesOrderLineId: z.string().nullable(),
    sortOrder: z.number().nullable(),
    startDate: z.string(),
    taxCodeId: z.string().nullable(),
    taxPercent: z.number(),
    thresholdNoticeFundedCost: z.number().nullable(),
    updatedAt: z.string().nullable(),
    updatedBy: z.string().nullable(),
    item: z.object({
      name: z.string(),
      readableIdWithRevision: z.string().nullable(),
      type: z.enum([
        "Consumable",
        "Fixture",
        "Material",
        "Part",
        "Service",
        "Tool"
      ])
    }),
    project: z
      .object({
        identifier: z.string().nullable(),
        name: z.string()
      })
      .nullable(),
    projectElement: z
      .object({
        name: z.string(),
        readableId: z.string()
      })
      .nullable()
  }),
  input: z.looseObject({ customerContractLineId: z.string() }),
  permission: { "sales.serviceContracts": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getContractLine(
        ctx.asCaller.supabase,
        input.customerContractLineId as never,
        ctx.company.id
      )
    );
  }
});

export const buildContractLineJob = defineServiceFn({
  publish: true,
  title: "Build a part CLIN: a job for the line's part",
  description: `The job is charged to the task the user picks under the line's project
and linked to the CLIN (spec section 10.2). It consumes to the project and
gets its own Make to Order plan line on the task, so the user sets nothing
but the task, quantity, due date and location. Only a line that names a
part, on an Active contract.`,
  output: z.object({
    jobId: z.string()
  }),
  input: contractLineBuildValidator.extend({
    customerContractId: z.string(),
    customerContractLineId: z.string()
  }),
  permission: { "sales.serviceContracts": "Edit", "production.jobs": "Create" },
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const [line, contract] = await Promise.all([
      service.getContractLine(
        ctx.asCaller.supabase,
        input.customerContractLineId,
        companyId
      ),
      ctx.asCaller.supabase
        .from("customerContract")
        .select("status, billingBasis, projectId")
        .eq("id", input.customerContractId)
        .eq("companyId", companyId)
        .maybeSingle()
    ]);
    if (
      line.error ||
      !contract.data ||
      line.data.customerContractId !== input.customerContractId
    ) {
      return ctx.error(
        "notFound",
        "The line was not found",
        line.error ?? contract.error
      );
    }
    if (line.data.item?.type !== "Part") {
      return ctx.error("rule", "Only a line that names a part is built");
    }
    if (contract.data.status !== "Active") {
      return ctx.error("rule", "Confirm the contract before you build");
    }
    const projectId = line.data.projectId ?? contract.data.projectId;
    if (!projectId) return ctx.error("rule", "The line has no project");

    return createProjectJob(ctx, {
      projectId,
      elementId: input.elementId,
      itemId: line.data.itemId,
      quantity: input.quantity,
      dueDate: input.dueDate,
      locationId: input.locationId,
      customerContractLineId: line.data.id
    });
  }
});

export const getContractInvoiceSchedule = defineServiceFn({
  publish: "read",
  title:
    "Gets a contract's persisted invoice schedule: planned invoices with their lines, and the cancellation credits that sit on a memo instead of an invoice",
  description: `An unedited Draft stores no schedule: \`planned\` then holds the schedule
the contract page shows, planned live from the lines. Each of its invoices
and rows has a \`ref\`, which \`sales_editContractSchedule\` takes in place of
an id. \`planned\` is null once a schedule is stored.`,
  output: z.object({
    invoices: z.array(
      z.object({
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        customerContractId: z.string(),
        id: z.string(),
        invoiceDate: z.string(),
        isEdited: z.boolean(),
        salesInvoiceId: z.string().nullable(),
        status: z.enum(["Billed Externally", "Invoiced", "Planned"]),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable(),
        customerContractInvoiceLine: z.array(
          z.object({
            amount: z.number(),
            companyId: z.string(),
            createdAt: z.string(),
            createdBy: z.string(),
            customerContractId: z.string(),
            customerContractInvoiceId: z.string().nullable(),
            customerContractLineId: z.string(),
            id: z.string(),
            isAdjustment: z.boolean(),
            memoId: z.string().nullable(),
            periodEnd: z.string(),
            periodStart: z.string(),
            salesInvoiceLineId: z.string().nullable(),
            unitPrice: z.number(),
            units: z.number(),
            updatedAt: z.string().nullable(),
            updatedBy: z.string().nullable(),
            voidedSalesInvoiceId: z.string().nullable()
          })
        )
      })
    ),
    credits: z.array(
      z.object({
        amount: z.number(),
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        customerContractId: z.string(),
        customerContractInvoiceId: z.string().nullable(),
        customerContractLineId: z.string(),
        id: z.string(),
        isAdjustment: z.boolean(),
        memoId: z.string().nullable(),
        periodEnd: z.string(),
        periodStart: z.string(),
        salesInvoiceLineId: z.string().nullable(),
        unitPrice: z.number(),
        units: z.number(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable(),
        voidedSalesInvoiceId: z.string().nullable()
      })
    ),
    planned: z
      .array(
        z.object({
          ref: z.string(),
          invoiceDate: z.string(),
          status: z.enum(["Billed Externally", "Planned"]),
          rows: z.array(
            z.object({
              ref: z.string(),
              customerContractLineId: z.string(),
              periodStart: z.string(),
              periodEnd: z.string(),
              units: z.number(),
              unitPrice: z.number(),
              amount: z.number(),
              isAdjustment: z.boolean()
            })
          )
        })
      )
      .nullable()
  }),
  input: z.looseObject({ customerContractId: z.string() }),
  permission: { "sales.serviceContracts": "View" },
  async run(ctx, input) {
    const schedule = await service.getContractInvoiceSchedule(
      ctx.asCaller.supabase,
      input.customerContractId,
      ctx.company.id
    );
    if (schedule.error) {
      return ctx.error(
        "internal",
        "Failed to load the invoice schedule",
        schedule.error
      );
    }
    const planned = await service.plannedContractSchedule(
      ctx,
      input.customerContractId,
      schedule.data.invoices.length
    );
    if (planned.error) {
      return ctx.error(
        "internal",
        "Failed to plan the schedule",
        planned.error
      );
    }
    return { ...schedule.data, planned: planned.data };
  }
});

export const editContractSchedule = defineServiceFn({
  publish: true,
  title: "Edit a Draft contract's invoice schedule",
  description: `One edit, as on the contract's invoice grid: \`move\` an invoice to another
date, \`split\` a row into installments, \`merge\` one invoice into another,
\`moveLine\` a row to another date, \`setAmount\` of one line on one invoice
(0 removes it), \`addInvoice\`, or \`delete\` an invoice. Only Planned invoices
change. The first edit stores the schedule. Money only moves: what a line
no longer invoices is its residual, shown on the contract until it is
placed again or the schedule is reset. An edit that would leave the
schedule with no invoice is refused: reset it instead. An invoice or row
of an unedited Draft is named by its \`ref\` from
sales_getContractInvoiceSchedule.`,
  output: z.object({
    customerContractId: z.string()
  }),
  input: z.object({
    customerContractId: z
      .string()
      .min(1)
      .describe("The Draft contract. See sales_getContracts."),
    edit: contractScheduleEditValidator.describe("The edit, by `intent`.")
  }),
  permission: { "sales.serviceContracts": "Edit" },
  async run(ctx, { customerContractId, edit }) {
    const result = await service.postContract(ctx, {
      type: "edit-schedule",
      customerContractId,
      asOf: await service.companyToday(ctx),
      edit
    });
    if (result.error) {
      return serverFnRefusal(
        ctx,
        result.error,
        "Failed to edit the invoice schedule"
      );
    }
    return { customerContractId };
  }
});

export const resetContractSchedule = defineServiceFn({
  publish: true,
  title: "Reset a Draft contract's invoice schedule",
  description: `Throws the schedule edits away: the schedule is planned from the lines
again.`,
  output: z.object({
    customerContractId: z.string()
  }),
  input: z.object({
    customerContractId: z
      .string()
      .min(1)
      .describe("The Draft contract. See sales_getContracts.")
  }),
  permission: { "sales.serviceContracts": "Edit" },
  async run(ctx, { customerContractId }) {
    const result = await service.postContract(ctx, {
      type: "reset-schedule",
      customerContractId,
      asOf: await service.companyToday(ctx)
    });
    if (result.error) {
      return serverFnRefusal(
        ctx,
        result.error,
        "Failed to reset the invoice schedule"
      );
    }
    return { customerContractId };
  }
});

export const getContractAmendments = defineServiceFn({
  publish: "read",
  title:
    "Lists a contract's amendments, oldest first, with the lines each one added or replaced",
  output: z.array(
    z.object({
      amendmentDate: z.string(),
      companyId: z.string(),
      contractType: z.enum([
        "Contraction",
        "Existing",
        "Expansion",
        "New Sales",
        "Reactivation"
      ]),
      createdAt: z.string(),
      createdBy: z.string(),
      customerContractId: z.string(),
      effect: z.enum(["Change Date", "Next Period"]),
      id: z.string(),
      previousState: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(z.unknown()),
            z.null()
          ])
        ),
        z.null()
      ]),
      reason: z.string(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable(),
      customerContractLine: z.array(
        z.object({
          id: z.string(),
          revenueType: z.enum(["One-time", "Recurring"]),
          itemId: z.string(),
          description: z.string().nullable(),
          quantity: z.number(),
          rate: z.number(),
          rateUnit: z
            .enum(["Day", "Month", "Quarter", "Week", "Year"])
            .nullable(),
          startDate: z.string(),
          endDate: z.string().nullable(),
          amendsLineId: z.string().nullable()
        })
      )
    })
  ),
  input: z.looseObject({ customerContractId: z.string() }),
  permission: { "sales.serviceContracts": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getContractAmendments(
        ctx.asCaller.supabase,
        input.customerContractId as never,
        ctx.company.id
      )
    );
  }
});

export const getCustomerContractStatuses = defineServiceFn({
  publish: "read",
  title:
    "Lists the statuses of a customer's contracts, from which a new contract's type is suggested",
  output: z.array(
    rows.customerContract
      .pick({ status: true })
      .meta({ table: "customerContract" })
  ),
  input: z.looseObject({ customerId: z.string() }),
  permission: { "sales.serviceContracts": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerContractStatuses(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.customerId as never
      )
    );
  }
});

export const createContractLine = defineServiceFn({
  publish: true,
  title: "Create a contract line",
  description: `Adds a line to a Draft contract. On a service contract the item must be a
Service item. To change a line, use sales_updateContractLine.`,
  output: z.object({
    id: z.string()
  }),
  input: z.looseObject({
    customerContractId: z.string().min(1),
    revenueType: z.enum(["One-time", "Recurring"]),
    itemId: z.string().min(1),
    description: z.string().optional(),
    quantity: z.number().gt(0),
    rate: z.number().min(0),
    rateUnit: z.enum(["Day", "Week", "Month", "Quarter", "Year"]).optional(),
    discountPercent: z.number().min(0).max(100),
    discountEndsOn: z.string().optional(),
    taxPercent: z.number().min(0).max(100),
    startDate: z.string().min(1),
    endDate: z.string().optional(),
    goLiveDate: z.string().optional(),
    revenueMethod: z.enum([
      "Daily",
      "Even Period",
      "Right to Invoice",
      "Percent Complete"
    ]),
    revenueStartDate: z.string().optional(),
    revenueEndDate: z.string().optional(),
    projectId: z.string().optional(),
    // The line form's default; left out, the insert failed.
    billingMethod: z
      .enum(["Fixed", "Time & Materials", "Cost Plus"])
      .default("Fixed"),
    id: z
      .string()
      .describe(
        "Ignored: a new line gets its own id. Change a line with sales_updateContractLine."
      )
      .optional()
  }),
  permission: { "sales.serviceContracts": "Create" },
  async run(ctx, input) {
    // Cost Plus and Percent Complete need the project revenue feature.
    const upgrade = await service.projectRevenueRefusal(
      ctx.asCaller.supabase,
      ctx.company.id,
      [input]
    );
    if (upgrade) return ctx.error("entitlement", upgrade);
    const saved = await service.insertContractLine(
      ctx.asCaller.supabase,
      // Written under the contract's lock, so a Confirm cannot commit
      // between the Draft check and the insert.
      ctx.asSystem.pg,
      payload(ctx, input).forCreate() as never
    );
    return service.contractLineWriteResult(ctx, saved);
  }
});

export const updateContractLine = defineServiceFn({
  publish: true,
  title: "Update a contract line",
  description: `Changes a line on a Draft contract. A field left out keeps the line's
value, as a setup grid cell edit does: the billing terms, CLIN number,
funding and tax code included; a null or empty one is cleared. Switching to
One-time drops the rate unit; a Recurring line with none takes the
contract's billing frequency.
The whole line is then checked as the line form checks it. On a service
contract the item must be a Service item. Refused as a conflict when
another save changed the line while this one ran; read it again and resend.`,
  output: z.object({
    id: z.string()
  }),
  input: z
    .looseObject({
      customerContractId: z
        .string()
        .min(1)
        .describe("The line's Draft contract."),
      revenueType: z.enum(["One-time", "Recurring"]),
      itemId: z.string().min(1),
      // Null clears the field, as an emptied grid cell does.
      description: z.string().nullish(),
      quantity: z.number().gt(0),
      rate: z.number().min(0),
      rateUnit: z.enum(["Day", "Week", "Month", "Quarter", "Year"]).nullish(),
      discountPercent: z.number().min(0).max(100),
      discountEndsOn: z.string().nullish(),
      taxPercent: z.number().min(0).max(100),
      startDate: z.string().min(1),
      endDate: z.string().nullish(),
      goLiveDate: z.string().nullish(),
      revenueMethod: z.enum([
        "Daily",
        "Even Period",
        "Right to Invoice",
        "Percent Complete"
      ]),
      revenueStartDate: z.string().nullish(),
      revenueEndDate: z.string().nullish(),
      projectId: z.string().nullish(),
      billingMethod: z
        .enum(["Fixed", "Time & Materials", "Cost Plus"])
        .optional(),
      id: z.string().describe("The line to change. See sales_getContractLines.")
    })
    .partial()
    .required({ id: true, customerContractId: true }),
  permission: { "sales.serviceContracts": "Edit" },
  async run(ctx, { id, customerContractId, ...changes }) {
    const client = ctx.asCaller.supabase;
    const [stored, contract] = await Promise.all([
      service.getContractLine(client, id, ctx.company.id),
      service.getContract(client, customerContractId, ctx.company.id)
    ]);
    if (stored.error || stored.data.customerContractId !== customerContractId) {
      return ctx.error("notFound", "The line was not found", stored.error);
    }
    if (contract.error) {
      return ctx.error(
        "notFound",
        "The contract was not found",
        contract.error
      );
    }
    const values = mergeContractLineChanges(
      contractLineFormValues(stored.data),
      changes,
      contract.data.billingFrequency ?? "Month"
    );
    const merged = customerContractLineValidator.safeParse(values);
    if (!merged.success) {
      // The first issue, as the line form shows it beside its field.
      const issue = merged.error.issues[0];
      return ctx.error(
        "validation",
        issue
          ? `${issue.path.join(".") || "line"}: ${issue.message}`
          : "The line is not valid"
      );
    }
    const { id: _id, ...line } = merged.data;
    // Cost Plus and Percent Complete need the project revenue feature.
    const upgrade = await service.projectRevenueRefusal(
      client,
      ctx.company.id,
      [line]
    );
    if (upgrade) return ctx.error("entitlement", upgrade);
    const saved = await service.updateContractLine(
      client,
      // Written under the contract's lock, so a Confirm cannot commit
      // between the Draft check and the write.
      ctx.asSystem.pg,
      {
        ...line,
        taxCodeId: line.taxCodeId ?? null,
        customerContractId,
        id,
        updatedBy: ctx.auditUserId,
        // Every field left out was taken from `stored`.
        expectedUpdatedAt: stored.data.updatedAt
      }
    );
    return service.contractLineWriteResult(ctx, saved);
  }
});

export const createProjectBillingInvoices = defineServiceFn({
  publish: true,
  title: "Draft a contract's project billing invoices",
  description: `Per Active contract with a started billing line (Time & Materials or Cost
Plus), one Draft invoice for the Unbilled items posted on or before the
latest billing period end that has passed by \`asOf\`, within each line's
funding (\`create-project-billing-invoices\`). A contract that fails is
reported in \`failures\`; the others still draft.`,
  output: z.object({
    invoices: z.array(
      z.object({
        invoiceId: z.string(),
        customerContractId: z.string(),
        mode: z.enum([
          "Draft Only",
          "Manual",
          "Post",
          "Post and Email",
          "Post and Send via Stripe"
        ]),
        holdReason: z.string().nullable()
      })
    ),
    invoiceIds: z.array(z.string()),
    failures: z.array(
      z.object({
        customerContractId: z.string(),
        error: z.string()
      })
    )
  }),
  input: service.createProjectBillingInvoicesInput,
  permission: service.createProjectBillingInvoicesPermission,

  async run(ctx, input) {
    return run(ctx, "create-project-billing-invoices", () =>
      service.createProjectBillingInvoices(ctx, input)
    );
  }
});

export const generateContractBillableItems = defineServiceFn({
  publish: true,
  title: "Generate a contract line's billable items",
  description: `The line's items for the ledger rows posted up to today that have none
yet: work posted before the line existed, or rows the job SQL wrote. A Time
& Materials line runs the T&M backfill (\`generate-contract-billable-items\`);
a Cost Plus line runs the commercial generator, which needs the Project
Revenue feature.`,
  output: z.object({
    generated: z.number()
  }),
  input: z.object({
    customerContractId: z.string(),
    customerContractLineId: z.string()
  }),
  permission: service.generateContractBillableItemsPermission,

  async run(ctx, { customerContractId, customerContractLineId }) {
    const companyId = ctx.company.id;
    const line = await service.getContractLine(
      ctx.asCaller.supabase,
      customerContractLineId,
      companyId
    );
    if (line.error || line.data.customerContractId !== customerContractId) {
      return ctx.error("notFound", "The line was not found", line.error);
    }
    const through = await service.companyToday(ctx);

    if (line.data.billingMethod === "Cost Plus") {
      let result: Awaited<ReturnType<typeof generateCostPlusItems>>;
      try {
        result = await generateCostPlusItems(ctx.asSystem.pg, {
          companyId,
          userId: ctx.auditUserId,
          through,
          customerContractLineId
        });
      } catch (err) {
        logger.error("Failed to generate Cost Plus items", {
          companyId,
          customerContractLineId,
          error: err
        });
        return ctx.error(
          "internal",
          getErrorMessage(err, "Failed to generate billable items"),
          err
        );
      }
      if (result.gated) {
        return ctx.error(
          "entitlement",
          defaultUpgradeMessage(
            resolveRequirement({ feature: "PROJECT_REVENUE" })
          )
        );
      }
      return { generated: result.generated };
    }

    const result = await run(ctx, "generate-contract-billable-items", () =>
      service.generateContractBillableItems(ctx, {
        customerContractLineId,
        through
      })
    );
    if (result instanceof CarbonError) {
      logger.error("Failed to generate billable items", {
        companyId,
        customerContractLineId,
        error: result
      });
    }
    return result;
  }
});

export const updateContractResearchFlags = defineServiceFn({
  publish: true,
  title: "Set a contract's R&D tax flags",
  description: `Tax facts, not terms, so they change in any status. A flag left out keeps
its value. \`researchFunded\` null means the default: funded when the
contract has a Cost Plus or Time & Materials line.`,
  output: z.object({
    id: z.string()
  }),
  input: z.object({
    id: z.string(),
    researchFunded: z.boolean().nullable().optional(),
    paymentContingentOnSuccess: z.boolean().optional(),
    contractorRetainsRights: z.boolean().optional()
  }),
  permission: { "sales.serviceContracts": "Edit" },

  async run(ctx, input) {
    const update = await service.updateContractResearchFlags(
      ctx.asCaller.supabase,
      { ...input, companyId: ctx.company.id, updatedBy: ctx.auditUserId }
    );
    if (update.error) {
      logger.error("contract research flag update failed", {
        companyId: ctx.company.id,
        id: input.id,
        error: update.error
      });
      return ctx.error(
        "rule",
        update.error.message || "Failed to update the research flag",
        update.error
      );
    }
    return { id: input.id };
  }
});

export const getContractFundingActions = defineServiceFn({
  publish: "read",
  title: "List the funding actions of billing lines",
  description: `The contract modifications of Time & Materials and Cost Plus lines, by
funded date.`,
  output: z.union([
    z.array(z.unknown()),
    z.array(
      z.object({
        acrn: z.string(),
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        customerContractLineId: z.string(),
        expiresOn: z.string().nullable(),
        fundedCost: z.number(),
        fundedDate: z.string(),
        fundedFee: z.number(),
        id: z.string(),
        modificationNumber: z.string(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
    ),
    z.null()
  ]),
  input: z.object({ lineIds: z.array(z.string()) }),
  permission: { "sales.serviceContracts": "View" },

  async run(ctx, { lineIds }) {
    return unwrap(
      ctx,
      await service.getContractFundingActions(
        ctx.asCaller.supabase,
        lineIds,
        ctx.company.id
      )
    );
  }
});

export const getContractLaborRates = defineServiceFn({
  publish: "read",
  title: "List the bill rates of a contract line",
  description: "Per labor category and per employee, newest first.",
  output: z.array(
    z.object({
      id: z.string(),
      customerContractLineId: z.string(),
      laborCategoryId: z.string().nullable(),
      employeeId: z.string().nullable(),
      billRate: z.number(),
      effectiveFrom: z.string()
    })
  ),
  input: z.object({ customerContractLineId: z.string() }),
  permission: { "sales.serviceContracts": "View" },

  async run(ctx, { customerContractLineId }) {
    return unwrap(
      ctx,
      await service.getContractLaborRates(
        ctx.asCaller.supabase,
        customerContractLineId,
        ctx.company.id
      )
    );
  }
});

export const upsertContractLaborRate = defineServiceFn({
  publish: true,
  title: "Create or change a bill rate of a contract line",
  description: `For a labor category or an employee. Rates change at any time, also on an
Active contract. Only a Time & Materials line has bill rates.`,
  output: z.object({
    id: z.string()
  }),
  input: contractLaborRateValidator,
  permission: { "sales.serviceContracts": "Edit" },

  async run(ctx, { id, ...rate }) {
    return unwrap(
      ctx,
      await service.upsertContractLaborRate(
        ctx.asCaller.supabase,
        id
          ? {
              ...rate,
              id,
              companyId: ctx.company.id,
              updatedBy: ctx.auditUserId
            }
          : { ...rate, companyId: ctx.company.id, createdBy: ctx.auditUserId }
      )
    );
  }
});

export const deleteContractLaborRate = defineServiceFn({
  publish: "destructive",
  title: "Delete a bill rate of a contract line",
  output: z.object({
    id: z.string()
  }),
  input: z.object({ id: z.string() }),
  permission: { "sales.serviceContracts": "Edit" },

  async run(ctx, { id }) {
    const result = await service.deleteContractLaborRate(
      ctx.asCaller.supabase,
      id,
      ctx.company.id
    );
    if (result.error) {
      return ctx.error(
        "rule",
        result.error.message || "Failed to delete the bill rate",
        result.error
      );
    }
    return { id };
  }
});

export const getContractLineFunding = defineServiceFn({
  publish: "read",
  title: "Get the funding position of billing lines",
  description: `Billed, unbilled, incurred cost and the cost of the last 90 days, on
\`asOf\` (today in the company's timezone when left out).`,
  output: z.union([
    z.array(z.unknown()),
    z.array(
      z.object({
        billed: z.number(),
        customerContractLineId: z.string(),
        incurred: z.number(),
        recentCost: z.number(),
        unbilled: z.number()
      })
    ),
    z.null()
  ]),
  input: z.object({
    lineIds: z.array(z.string()),
    asOf: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
  }),
  permission: { "sales.serviceContracts": "View" },

  async run(ctx, { lineIds, asOf }) {
    return unwrap(
      ctx,
      await service.getContractLineFunding(ctx.asCaller.supabase, {
        companyId: ctx.company.id,
        lineIds,
        asOf: asOf ?? (await service.companyToday(ctx))
      })
    );
  }
});

export const updateContractLineFunding = defineServiceFn({
  publish: true,
  title: "Change the funding of a billing line",
  description: `The funded amount and cost, the ceiling and the notice terms, on a Draft
or Active contract; nothing else on the line changes. In DCAA mode the
funding actions own the funded cost and amount.`,
  output: z.object({
    id: z.string()
  }),
  input: contractLineFundingValidator,
  permission: { "sales.serviceContracts": "Edit" },

  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateContractLineFunding(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id,
        updatedBy: ctx.auditUserId
      })
    );
  }
});

export const upsertContractFunding = defineServiceFn({
  publish: true,
  title: "Add or change a funding action of a billing line",
  description: `A contract modification, on a Draft or Active contract, then the line's
funded totals, in one transaction. Refuses a Fixed line.`,
  output: z.object({
    id: z.string()
  }),
  input: customerContractFundingValidator,
  permission: { "sales.serviceContracts": "Edit" },

  async run(ctx, input) {
    // A refusal the body throws is a `rule` (422); a database failure is
    // `internal`, its text withheld.
    return run(
      ctx,
      "upsert-contract-funding",
      () =>
        service.upsertContractFunding(ctx.asSystem.pg, {
          ...input,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      422
    );
  }
});

export const deleteContractFunding = defineServiceFn({
  publish: "destructive",
  title: "Delete a funding action of a billing line",
  description: `On a Draft or Active contract, then the line's funded totals, in one
transaction. Refuses a Fixed line.`,
  output: z.object({
    id: z.string()
  }),
  input: z.object({
    id: z
      .string()
      .describe("The funding action. See sales_getContractFundingActions.")
  }),
  permission: { "sales.serviceContracts": "Full" },

  async run(ctx, { id }) {
    return run(
      ctx,
      "delete-contract-funding",
      () =>
        service.deleteContractFunding(ctx.asSystem.pg, {
          id,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      422
    );
  }
});

export const getContractProjectBillingInvoices = defineServiceFn({
  publish: "read",
  title: "List a contract's project billing invoices",
  description: `The sales invoices that bill its Time & Materials and Cost Plus lines,
each with the lines' billed total, newest first.`,
  output: z.array(
    z.object({
      amount: z.number(),
      id: z.string(),
      invoiceId: z.string(),
      status: z.enum([
        "Credit Note Issued",
        "Draft",
        "Overdue",
        "Paid",
        "Partially Paid",
        "Pending",
        "Return",
        "Submitted",
        "Voided"
      ]),
      dateIssued: z.string().nullable()
    })
  ),
  input: z.object({ customerContractId: z.string() }),
  permission: { "sales.serviceContracts": "View" },

  async run(ctx, { customerContractId }) {
    return unwrap(
      ctx,
      await service.getContractProjectBillingInvoices(ctx.asCaller.supabase, {
        companyId: ctx.company.id,
        customerContractId
      })
    );
  }
});

export const getProjectBillingBackup = defineServiceFn({
  publish: "read",
  title: "Get the backup of a project billing invoice",
  description: `Every billable item it billed, with the ledger row's posting date, cost
type, employee, labor category, hours and document, and the billing
element. A burden item carries its pool, fiscal year, rate and base.
Reconciles the invoice to the books (DFARS 252.242-7006).`,
  output: z.array(
    z.object({
      id: z.string(),
      description: z.string(),
      quantity: z.number(),
      unitPrice: z.number(),
      amount: z.number(),
      customerContractLineId: z.string().nullable(),
      postingDate: z.string().nullable(),
      fiscalYear: z.number().nullable(),
      burdenRate: z.number().nullable(),
      burdenBase: z.number().nullable(),
      ledger: z
        .object({
          postingDate: z.string(),
          costType: z.enum([
            "Burden",
            "Labor",
            "Machine",
            "Material",
            "Material Variance",
            "Other Direct",
            "Outside Processing",
            "Overhead",
            "Payback Variance",
            "Purchased Service"
          ]),
          documentType: z.string(),
          documentId: z.string(),
          employeeId: z.string().nullable(),
          laborCategoryId: z.string().nullable(),
          quantity: z.number().nullable()
        })
        .nullable(),
      pool: z
        .object({
          name: z.string(),
          baseType: z.enum([
            "Direct Labor Dollars",
            "Direct Labor Hours",
            "Direct Material Dollars",
            "Total Cost Input",
            "Total Labor Dollars",
            "Value Added"
          ])
        })
        .nullable(),
      element: z
        .object({
          readableId: z.string(),
          name: z.string()
        })
        .nullable(),
      invoiceLine: z.object({
        invoiceId: z.string()
      })
    })
  ),
  input: z.object({ salesInvoiceId: z.string() }),
  permission: { "sales.serviceContracts": "View" },

  async run(ctx, { salesInvoiceId }) {
    return unwrap(
      ctx,
      await service.getProjectBillingBackup(ctx.asCaller.supabase, {
        companyId: ctx.company.id,
        salesInvoiceId
      })
    );
  }
});

export const createSalesRule = defineServiceFn({
  publish: true,
  title: "Create a sales rule",
  description: `Needs sales rules (the SALES_RULES feature). The rule is checked when an
item is added to a line on each chosen surface: when the line does not meet
its conditions, an \`error\` rule blocks the line and a \`warn\` rule asks the
person to acknowledge it. With no item types
and no item groups the rule covers every item; \`sales_assignSalesRule\`
pins it to single items as well. A name another sales rule has is refused.`,
  output: z.object({
    id: z.string()
  }),
  input: salesRuleInputValidator,
  permission: { "sales.salesRules": "Create" },

  async run(ctx, input) {
    try {
      return unwrap(
        ctx,
        await upsertEnforcementRule(
          ctx.asCaller.supabase,
          "sales",
          ctx.company.id,
          { ...service.salesRuleRow(input), createdBy: ctx.auditUserId }
        )
      );
    } catch (err) {
      return service.salesRulesEntitlementRefusal(ctx, err);
    }
  }
});

export const updateSalesRule = defineServiceFn({
  publish: true,
  title: "Replace a sales rule",
  description: `Needs sales rules (the SALES_RULES feature). Takes the whole rule, as the
rule form sends it: a field left out takes its default (no description, no
item filters, active).`,
  output: z.object({
    id: z.string()
  }),
  input: salesRuleUpdateInputValidator,
  permission: { "sales.salesRules": "Edit" },

  async run(ctx, { id, ...input }) {
    const refused = await refuseUnlessOwned(ctx, "enforcementRule", {
      id,
      family: "sales"
    });
    if (refused) return refused;
    try {
      return unwrap(
        ctx,
        await upsertEnforcementRule(
          ctx.asCaller.supabase,
          "sales",
          ctx.company.id,
          { ...service.salesRuleRow(input), id, updatedBy: ctx.auditUserId }
        )
      );
    } catch (err) {
      return service.salesRulesEntitlementRefusal(ctx, err);
    }
  }
});

export const deleteSalesRule = defineServiceFn({
  publish: "destructive",
  title: "Delete a sales rule",
  description: `Needs sales rules (the SALES_RULES feature). Its item pins go with it; the
acknowledgements already recorded stay.`,
  output: z.object({
    id: z.string()
  }),
  input: z.object({
    id: z
      .string()
      .min(1)
      .describe(
        "The sales rule. See shared_getEnforcementRules with family sales."
      )
  }),
  permission: { "sales.salesRules": "Full" },

  async run(ctx, { id }) {
    const refused = await refuseUnlessOwned(ctx, "enforcementRule", {
      id,
      family: "sales"
    });
    if (refused) return refused;
    try {
      const deleted = unwrap(
        ctx,
        await deleteEnforcementRule(
          ctx.asCaller.supabase,
          "sales",
          id,
          ctx.company.id
        )
      );
      if (deleted instanceof CarbonError) return deleted;
      return { id };
    } catch (err) {
      return service.salesRulesEntitlementRefusal(ctx, err);
    }
  }
});

export const assignSalesRule = defineServiceFn({
  publish: true,
  title: "Pin a sales rule to an item",
  description: `Needs sales rules (the SALES_RULES feature). The rule then also covers the
item, whatever its item filters say. A pin the item already has is refused.`,
  output: z.object({
    ruleId: z.string(),
    itemId: z.string()
  }),
  input: z.object({
    ruleId: z
      .string()
      .min(1)
      .describe(
        "The sales rule. See shared_getEnforcementRules with family sales."
      ),
    itemId: z.string().min(1).describe("The item.")
  }),
  permission: { "sales.salesRules": "Edit" },

  async run(ctx, { ruleId, itemId }) {
    const foreignRule = await refuseUnlessOwned(ctx, "enforcementRule", {
      id: ruleId,
      family: "sales"
    });
    if (foreignRule) return foreignRule;
    const foreignItem = await refuseUnlessOwned(ctx, "item", { id: itemId });
    if (foreignItem) return foreignItem;
    try {
      const pinned = unwrap(
        ctx,
        await eeAssignSalesRule(ctx.asCaller.supabase, {
          itemId,
          ruleId,
          companyId: ctx.company.id,
          createdBy: ctx.auditUserId
        })
      );
      if (pinned instanceof CarbonError) return pinned;
      return { ruleId, itemId };
    } catch (err) {
      return service.salesRulesEntitlementRefusal(ctx, err);
    }
  }
});

export const unassignSalesRule = defineServiceFn({
  publish: true,
  title: "Remove a sales rule's pin from an item",
  description: `Needs sales rules (the SALES_RULES feature). The rule still covers the item
when its item filters do.`,
  output: z.object({
    ruleId: z.string(),
    itemId: z.string()
  }),
  input: z.object({
    ruleId: z
      .string()
      .min(1)
      .describe(
        "The sales rule. See shared_getEnforcementRules with family sales."
      ),
    itemId: z.string().min(1).describe("The pinned item.")
  }),
  permission: { "sales.salesRules": "Edit" },

  async run(ctx, { ruleId, itemId }) {
    const refused = await refuseUnlessOwned(ctx, "enforcementRule", {
      id: ruleId,
      family: "sales"
    });
    if (refused) return refused;
    const pin = await ctx.asCaller.supabase
      .from("enforcementRuleItemAssignment")
      .select("ruleId")
      .eq("ruleId", ruleId)
      .eq("itemId", itemId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (pin.error) {
      return ctx.error("internal", "Failed to read the pin", pin.error);
    }
    if (!pin.data) {
      return ctx.error("notFound", "The item is not pinned to this rule");
    }
    try {
      const unpinned = unwrap(
        ctx,
        await eeUnassignSalesRule(ctx.asCaller.supabase, {
          itemId,
          ruleId,
          companyId: ctx.company.id
        })
      );
      if (unpinned instanceof CarbonError) return unpinned;
      return { ruleId, itemId };
    } catch (err) {
      return service.salesRulesEntitlementRefusal(ctx, err);
    }
  }
});
