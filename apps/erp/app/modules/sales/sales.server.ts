// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, run, unwrap } from "@carbon/api/service-tools.server";
import type { Database, Json } from "@carbon/database";
import { tableReadGate, Permissions } from "@carbon/database/access";
import { suggestContractType } from "@carbon/database/contract-schedule";
import { classify } from "@carbon/database/database-error";
import {
  quoteStatus,
  salesOrderStatus,
  salesRfqStatus
} from "@carbon/database/lifecycle";
import { Result } from "@carbon/database/postgrest";
import { round } from "@carbon/database/precision";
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
import {
  ConflictError,
  EntitlementError,
  ForbiddenError,
  InternalError,
  isServiceError,
  NotFoundError,
  RuleError,
  ValidationError
} from "@carbon/errors";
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
import { patchOf } from "@carbon/utils/object";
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
import { inheritableInvoiceAutomations } from "~/modules/settings/settings.models";
import {
  getCompanySettings,
  getNextSequence as getNextSequenceNumber
} from "~/modules/settings/settings.service";
import {
  IGNORED_LOCALE,
  inspectionPlanRequired,
  optionalTiptapDoc,
  requiredTiptapDoc
} from "~/modules/shared/shared.models";
import { stepResultSpecFields } from "~/modules/shared/shared.models";
import {
  defaultDeliveryDueBy,
  getCompanyTimeZone,
  getLocationTimeZone,
  partyUpdateRefusal,
  refuseUnlessOwned,
  refuseWithoutEmailDelivery,
  sendSalesOrderEmail,
  updatePartyDefaults,
  upsertExternalLink
} from "~/modules/shared/shared.service";
import {
  invokeCreate,
  invokePosting,
  setOperationWorkInstruction,
  withOperationStandards
} from "~/modules/shared/shared.service";
import {
  quoteToSalesOrderPermission,
  resolveBuyUnitCost,
  salesRfqToQuotePermission
} from "~/modules/shared/shared.utils";
import { getUserDefaults } from "~/modules/users/users.service";
import { stripSpecialCharacters } from "~/utils/string";
import { sanitize } from "~/utils/supabase";
import {
  baseQuoteOperationValidator,
  contractAmendmentChangeValidator,
  contractAutomationGate,
  contractDurationOf,
  contractFromSalesOrderValidator,
  contractLaborRateValidator,
  contractLineBuildValidator,
  contractLineFormValues,
  contractLineFundingValidator,
  contractScheduleEditValidator,
  contractTermFields,
  checkBankAccount,
  nullBankCodeOutsideCountry,
  customerContractAmendmentValidator,
  customerContractFundingValidator,
  customerContractLineValidator,
  customerContractTypes,
  customerContractValidator,
  deliveryDateCheckValidator,
  deliveryRowsSchema,
  deliveryScheduleInput,
  invoiceAutomations,
  isQuoteLocked,
  isSalesOrderLocked,
  isSalesReturnOrderLocked,
  isSalesRfqLocked,
  mergeContractLineChanges,
  projectContractTermDefaults,
  quoteDeliveryDateCheckValidator,
  quoteLineAdditionalChargesValidator,
  quoteLineValidator,
  quoteMaterialValidator,
  quoteStatusType,
  quoteValidator,
  rentalAgreementContactRowValidator,
  rentalAgreementLineClassificationValidator,
  rentalAgreementValidator,
  rentalTermFields,
  returnLineEscalateGate,
  salesOrderLineValidator,
  salesOrderShipmentValidator,
  salesOrderStatusType,
  salesOrderValidator,
  salesReturnEscalatedDispositions,
  salesReturnOrderFromAssetsValidator,
  salesReturnOrderLineValidator,
  salesReturnSettableDispositions,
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

/**
 * Create a sales RFQ with its opportunity, and optionally its lines and a document.
 *
 * @remarks
 * Every customer, contact and location id must belong to this company. The
 * RFQ is created with its opportunity. Then, optionally: one line per
 * extracted `lines` entry that has a part number or description (each mapped
 * to an existing item when its text matches one directly), and the file at
 * `documentPath` (an extraction upload) copied onto the opportunity as a
 * document. A failed line or copy does not fail the RFQ.
 *
 * @mcp
 */
export const createSalesRfq = defineServiceFn({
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
  permission: Permissions.Sales.Rfqs.Create,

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
      return new InternalError({
        message: "Failed to insert RFQ",
        cause: result.error
      });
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
  permission: Permissions.Sales.Rfqs.Edit,

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const rfqs = await client
      .from("salesRfq")
      .select("status")
      .in("id", ids)
      .eq("companyId", ctx.company.id);
    if (rfqs.error) {
      return new InternalError({
        message: "Failed to load the RFQs",
        cause: rfqs.error
      });
    }
    if (rfqs.data.some((rfq) => isSalesRfqLocked(rfq.status))) {
      return new RuleError({ message: "Cannot modify a locked RFQ." });
    }

    if (field === "rfqDate" && !value) {
      return new ValidationError({ message: "RFQ date is required" });
    }
    const patch: Database["public"]["Tables"]["salesRfq"]["Update"] = patchOf(
      field,
      value || null
    );
    const update = await client
      .from("salesRfq")
      .update({
        ...patch,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .in("id", ids)
      .eq("companyId", ctx.company.id);
    if (update.error) {
      return new InternalError({
        message: "Failed to update the RFQs",
        cause: update.error
      });
    }
    return { ids };
  }
});

/**
 * Move a sales RFQ to a new status, checking the transition.
 *
 * @remarks
 * Refused when the RFQ cannot move to that status; sales_updateSalesRFQ
 * writes the status without that check. Ready for Quote first notifies the
 * company's RFQ-ready group (a failed notification leaves the status
 * unchanged). Closed clears the assignee. `noQuoteReasonId` records why it
 * was not quoted.
 *
 * @param noQuoteReasonId - Why the RFQ was not quoted. See
 *   sales_getNoQuoteReasons.
 *
 * @mcp
 */
export const setSalesRfqStatus = defineServiceFn({
  input: z.object({
    id: z.string(),
    status: z.enum(salesRFQStatusType),
    noQuoteReasonId: z.string().nullish()
  }),
  permission: Permissions.Sales.Rfqs.Edit,

  async run(ctx, { id, status, noQuoteReasonId }) {
    const client = ctx.asCaller.supabase;
    const refused = await refuseUnlessOwned(ctx, "salesRfq", { id });
    if (refused) return refused;

    if (status === "Ready for Quote") {
      const settings = await getCompanySettings(client, ctx.company.id);
      const groupIds = settings.data?.rfqReadyNotificationGroup;
      if (Array.isArray(groupIds) && groupIds.length > 0) {
        const notified = await Result.tryPromise({
          try: () =>
            trigger("notify", {
              companyId: ctx.company.id,
              documentId: id,
              event: NotificationEvent.SalesRfqReady,
              recipient: { type: "group", groupIds }
            }),
          catch: (cause) =>
            new InternalError({
              message: "Failed to send notification",
              cause
            })
        });
        if (notified.isErr()) return notified.error;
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
      return new InternalError({
        message: "Failed to update RFQ status",
        cause: update.error
      });
    }
    if (update.data.length === 0) {
      const current = await client
        .from("salesRfq")
        .select("status")
        .eq("id", id)
        .eq("companyId", ctx.company.id)
        .maybeSingle();
      if (current.error) {
        return new InternalError({
          message: "Failed to read rfq status",
          cause: current.error
        });
      }
      if (!current.data) return new NotFoundError({ message: "RFQ not found" });
      return new RuleError({
        message: salesRfqStatus.refusal(current.data.status, status)
      });
    }
    return { id, status };
  }
});

/**
 * Convert a sales RFQ to a quote.
 *
 * @remarks
 * First the sales-rule gate: every RFQ line that names an item is checked as
 * a quote line. An error, or a warning not `acknowledged`, returns
 * `violations` and converts nothing. Then the `convert` server function mints
 * the quote, and every new line that has no prices yet is priced for each of
 * its quantities by its method (Make to Order from its cost rollup, Pull from
 * Inventory from the item's price, Purchase to Order from the supplier's).
 *
 * @mcp
 */
export const convertSalesRfq = defineServiceFn({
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

    // A line with no item becomes a new part: that needs Create on Parts.
    const unmatched = await ctx.asSystem.pg
      .selectFrom("salesRfqLine")
      .select("id")
      .where("salesRfqId", "=", id)
      .where("companyId", "=", companyId)
      .where("itemId", "is", null)
      .executeTakeFirst();
    if (unmatched) {
      const lacking = ctx.lacks(Permissions.Parts.Parts.Create);
      if (lacking) return lacking;
    }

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
      return new InternalError({
        message: "Failed to convert RFQ",
        cause: convert.error
      });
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
  permission: Permissions.Sales.Rfqs.Create,

  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    let lineId = input.lineId;
    if (!lineId) {
      const inserted = await service.insertSalesRFQLine(client, {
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
        return new InternalError({
          message: "Failed to insert RFQ line",
          cause: inserted.error
        });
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
/**
 * Map a sales RFQ's extracted lines to items.
 *
 * @remarks
 * Each mapping maps its line to `itemId`, creates a Make to Order part named
 * `createName` (or reuses the item with that part number), or is ignored.
 * Every line must be on this RFQ and every item and the customer this
 * company's. A mapped line with a customer part number also records it as
 * the customer's part for the item. A line that cannot be mapped does not
 * stop the others; `failed` counts them.
 *
 * @mcp
 */
export const mapSalesRfqLines = defineServiceFn({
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
  permission: Permissions.Sales.Rfqs.Edit,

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
        return new NotFoundError({ message: "RFQ line not found" });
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
        return new NotFoundError({ message: "Item not found" });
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
        return new InternalError({
          message: "Failed to load items",
          cause: existing.error
        });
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

    const mapped = await Result.tryPromise({
      try: () =>
        service.setSalesRfqLineItems(
          ctx.asSystem.pg,
          companyId,
          userId,
          rfqId,
          [...itemIdByLine].map(([lineId, itemId]) => ({ lineId, itemId }))
        ),
      catch: (error) => error
    });
    if (mapped.isErr()) {
      logger.error("Failed to map RFQ lines to items", {
        companyId,
        rfqId,
        error: mapped.error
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
  cc: z.array(z.string()).optional(),
  /** Gets a copy the other recipients can't see. */
  bcc: z.array(z.string()).optional()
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
/**
 * Set one field on one or more quotes.
 *
 * @remarks
 * Refused when any of the quotes is locked. A new customer on a single quote
 * brings its currency. A new currency brings today's exchange rate. The
 * customer cannot be cleared. An empty value clears any other field. A
 * customer, contact, location or employee must be the company's. Refused when
 * none of the quotes is the company's.
 *
 * @param ids - The quotes to change. See sales_getQuotes.
 * @param field - The field to set.
 * @param value - The new value: an id, text or a date (YYYY-MM-DD). Empty or null clears the field, except `customerId`, which is required.
 *
 * @mcp
 */
export const updateQuoteField = defineServiceFn({
  input: service.fieldUpdate(quoteFields),
  permission: Permissions.Sales.Quotes.Edit,

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const quotes = await client
      .from("quote")
      .select("status")
      .in("id", ids)
      .eq("companyId", companyId);
    if (quotes.error) {
      return new InternalError({
        message: "Failed to load the quotes",
        cause: quotes.error
      });
    }
    if (quotes.data.some((quote) => isQuoteLocked(quote.status))) {
      return new RuleError({ message: service.quoteLocked });
    }

    const refused = await service.refuseForeignReference(
      ctx,
      quoteFieldReferences,
      field,
      value
    );
    if (refused) return refused;

    let currencyCode = field === "currencyCode" ? value : null;
    let changes: Database["public"]["Tables"]["quote"]["Update"];
    if (field === "customerId") {
      // The panel's customer field is required, as the column is.
      if (!value)
        return new ValidationError({ message: "Customer is required" });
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
    } else {
      changes = patchOf(field, value || null);
    }
    if (currencyCode) {
      const exchangeRate = await getExchangeRate(
        client,
        companyId,
        currencyCode
      );
      if (exchangeRate.error) {
        return new InternalError({
          message: "Failed to get the exchange rate",
          cause: exchangeRate.error
        });
      }
      changes.exchangeRate = exchangeRate.data;
    }

    const update = await client
      .from("quote")
      .update({
        ...changes,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .in("id", ids)
      .eq("companyId", companyId)
      .select("id");
    return service.updatedDocuments(ctx, update, {
      field,
      documents: "quotes"
    });
  }
});
/**
 * Add a line to a quote.
 *
 * @remarks
 * Refused while the quote is locked. The line is first checked against the
 * sales rules at every quantity break: an error, or a warning not
 * `acknowledged`, returns `violations` and adds nothing. Then the line is
 * priced by its method: Purchase to Order from the supplier's prices, Pull
 * from Inventory from the item's price, Make to Order by copying the item's
 * method and rolling up its cost. When pricing fails the line is kept and
 * `warning` says what failed.
 *
 * The line's tax: a non-taxable item takes none. Without `taxCodeId` the
 * line takes the quote's default (the ship-to's or the customer's code); an
 * empty `taxCodeId` keeps `taxPercent` with no code.
 *
 * @param taxCodeId - The line's tax code. Omit for the quote's default; empty
 * for none.
 *
 * @mcp
 */
export const createQuoteLine = defineServiceFn({
  input: quoteLineValidator.extend({
    taxCodeId: z.string().optional(),
    customFields: customFieldValues.optional(),
    acknowledged: z.boolean().default(false)
  }),
  permission: Permissions.Sales.Quotes.Create,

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
    if (tax.error !== null) return new ValidationError({ message: tax.error });

    const created = await service.upsertQuoteLine(serviceRole, {
      ...line,
      ...lineTaxForUpsert(tax.data),
      companyId,
      configuration,
      createdBy: userId,
      customFields
    });
    if (created.error) {
      return new InternalError({
        message: "Failed to create quote line.",
        cause: created.error
      });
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
/**
 * Change a quote line.
 *
 * @remarks
 * Refused while the quote is locked. The line is first checked against the
 * sales rules at every quantity break (see `createQuoteLine`). Then its
 * quantity breaks are reconciled: a break no longer offered loses its price,
 * and a new break of a Make to Order, Pull from Inventory or Purchase to
 * Order line is priced. The prices are computed before anything is written,
 * and the line and its prices are saved in one transaction. A non-taxable
 * item carries no tax, whatever was sent.
 *
 * @mcp
 */
export const updateQuoteLine = defineServiceFn({
  input: quoteLineValidator.extend({
    id: z.string(),
    customFields: customFieldValues.optional(),
    acknowledged: z.boolean().default(false)
  }),
  permission: Permissions.Sales.Quotes.Create,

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
    if (tax.error !== null) return new ValidationError({ message: tax.error });
    Object.assign(line, lineTaxForUpsert(tax.data));

    const existing = await serviceRole
      .from("quoteLinePrice")
      .select("quantity")
      .eq("quoteLineId", lineId)
      .eq("companyId", companyId);
    if (existing.error) {
      return new InternalError({
        message: "Failed to read existing quote line prices",
        cause: existing.error
      });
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
        return new InternalError({
          message: `Failed to calculate ${line.methodType} prices for new quantities`,
          cause: built.error
        });
      }
      priceRows = built?.rows ?? [];
    }

    const saved = await Result.tryPromise({
      try: () =>
        service.saveQuoteLineWithPrices(ctx.asSystem.pg, {
          companyId,
          quoteId,
          lineId,
          line: {
            ...sanitize({ ...line, updatedBy: userId }),
            customFields
          },
          removedQuantities: removed,
          priceRows
        }),
      catch: (error) => error
    });
    if (saved.isErr()) {
      // A rollback: nothing was written.
      return new InternalError({
        message: "Failed to update quote line",
        cause: saved.error
      });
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

/**
 * Finalize a quote and send it to the customer.
 *
 * @remarks
 * In order: the customer must have a reachable contact when the company
 * requires one; the sales-rule gate re-checks every line (an error, or a
 * warning not `acknowledged`, returns `violations` and changes nothing); the
 * quote gets its share link; its PDF is filed on the opportunity; the quote
 * is set Sent and its lines Complete. With `notification` Email the PDF is
 * then emailed to `customerContact` (and `cc`); when that fails the quote is
 * still Sent and `warning` says so. The `notification` sent is kept on the
 * quote (`sendViaEmail`: Email true, None false; omitted leaves it), and the
 * Won drawer starts the order's Send Via from it.
 *
 * @mcp
 */
export const finalizeAndSendQuote = defineServiceFn({
  input: z.object({
    quoteId: z.string(),
    acknowledged: z.boolean().default(false),
    emailOrderOnAcceptance: z.boolean().optional(),
    ...documentNotification,
    locale: z.string().describe(IGNORED_LOCALE).optional()
  }),
  permission: Permissions.Sales.Quotes.Create,

  async run(ctx, input) {
    const { quoteId, notification, customerContact, cc, bcc } = input;
    if (notification === "Email") {
      const noEmail = await refuseWithoutEmailDelivery(ctx);
      if (noEmail) return noEmail;
    }
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    if (notification === "Email" && !customerContact) {
      return new ValidationError({
        message: "Customer contact is required for email"
      });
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
      return new ValidationError({
        message:
          "The customer contact has no email address. Pick another contact, or send without email."
      });
    }

    const refused = await refuseUnlessOwned(ctx, "quote", { id: quoteId });
    if (refused) return refused;
    const quote = await service.getQuote(serviceRole, quoteId);
    if (quote.error) {
      return new InternalError({
        message: "Failed to get quote",
        cause: quote.error
      });
    }
    if (quote.data.status && !quoteStatus.can(quote.data.status, "Sent")) {
      return new RuleError({
        message: quoteStatus.refusal(quote.data.status, "Sent")
      });
    }

    // A customer with no reachable contact cannot be created at a connected
    // platform, so its documents are rejected there long after anyone is
    // watching. Refuse at issue time, while the record can still be fixed.
    const contactRequired = await checkPartyContactRequirement(
      serviceRole,
      companyId,
      { kind: "customer", id: quote.data.customerId }
    );
    if (contactRequired) return new RuleError({ message: contactRequired });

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

    const attached = await Result.tryPromise({
      try: () =>
        renderQuotePdf(ctx.asCaller.supabase, {
          id: quoteId,
          companyId,
          companyGroupId: ctx.company.groupId
        }).then((rendered) =>
          service.attachDocumentPdf(ctx, {
            pdf: rendered,
            identifier: getQuoteDisplayId(quote.data),
            folder: `opportunity/${quote.data.opportunityId}`,
            sourceDocument: "Quote",
            sourceDocumentId: quoteId
          })
        ),
      catch: (cause) =>
        new InternalError({ message: "Failed to generate PDF", cause })
    });
    if (attached.isErr()) return attached.error;
    // A failure it returns already names what failed.
    const pdf = attached.value;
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
      return new InternalError({
        message: "Failed to finalize quote",
        cause: finalized.error
      });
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
    const emailed = await Result.tryPromise({
      try: () =>
        service.emailQuote(ctx, {
          quote: quote.data,
          customerContactId: customerContact,
          cc,
          bcc,
          ...pdf
        }),
      catch: (error) => error
    });
    if (emailed.isErr()) {
      logger.error("Failed to email the finalized quote", {
        companyId,
        quoteId,
        error: emailed.error
      });
      return { quoteId, warning: "Failed to send email" };
    }
    return { quoteId, warning: null };
  }
});
/**
 * Convert a quote to a sales order.
 *
 * @remarks
 * `selectedLines` maps each quote line to the quantity break and prices to
 * order; a line with quantity 0 is not converted. First the sales-rule gate
 * re-checks the lines that convert (an error, or a warning not
 * `acknowledged`, returns `violations` and converts nothing). Then the
 * `convert` server function creates the order with `purchaseOrderNumber`.
 * Its PDF is filed on the opportunity and, with `notification` Email,
 * emailed to `customerContact`; those two never fail the conversion, and a
 * requested email that was not sent comes back as `warning`.
 *
 * @mcp
 */
export const convertQuote = defineServiceFn({
  input: z.object({
    quoteId: z.string(),
    selectedLines: selectedLinesValidator,
    purchaseOrderNumber: z.string().optional(),
    acknowledged: z.boolean().default(false),
    ...documentNotification,
    locale: z.string().describe(IGNORED_LOCALE).optional()
  }),
  permission: quoteToSalesOrderPermission,

  async run(ctx, input) {
    const { quoteId, selectedLines, notification, customerContact } = input;
    if (notification === "Email") {
      const noEmail = await refuseWithoutEmailDelivery(ctx);
      if (noEmail) return noEmail;
    }
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const refused = await refuseUnlessOwned(ctx, "quote", { id: quoteId });
    if (refused) return refused;

    if (notification === "Email" && !customerContact) {
      return new ValidationError({
        message: "Customer contact is required for email"
      });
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
      return new ValidationError({
        message:
          "The customer contact has no email address. Pick another contact, or send without email."
      });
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
      return new InternalError({
        message: getErrorMessage(
          convert.error,
          "Failed to convert quote to order"
        ),
        cause: convert.error
      });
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
    const delivered = await Result.tryPromise({
      try: async () => {
        const pdf = await service.attachSalesOrderPdf(ctx, {
          salesOrderId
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
            bcc: input.bcc,
            documentFilePath: pdf.documentFilePath,
            fileName: pdf.fileName,
            serviceRole
          });
          if (!sent.success) {
            return `Quote converted, but the email was not sent: ${sent.message ?? "unknown error"}`;
          }
        }
        return null;
      },
      catch: (error) => error
    });
    if (delivered.isErr()) {
      logger.error("Failed to generate PDF or send email after conversion", {
        companyId,
        salesOrderId,
        error: delivered.error
      });
      if (notification === "Email") {
        warning = "Quote converted, but the email was not sent";
      }
    } else {
      warning = delivered.value;
    }

    return { salesOrderId, warning };
  }
});
/**
 * Configure a Make to Order quote line.
 *
 * @remarks
 * Saves the configuration on the line, clears its prices, copies the item's
 * method for that configuration (which prices the line at the method's
 * cost), then prices its Purchase to Order materials from supplier price
 * breaks (a typed cost is left alone).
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
  permission: Permissions.Sales.Quotes.Edit,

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
      return new InternalError({
        message: "Failed to update quote line",
        cause: updated.error
      });
    }
    if (quoteLine.error) {
      return new InternalError({
        message: "Failed to get quote line",
        cause: quoteLine.error
      });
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
      return new InternalError({
        message: "Failed to update quote line method",
        cause: method.error
      });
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
    const refreshed = await Result.tryPromise({
      try: () =>
        service.updateQuoteMaterialUnitCosts(
          ctx.asSystem.pg,
          companyId,
          lineId,
          costs
        ),
      catch: (error) => error
    });
    if (refreshed.isErr()) {
      logger.error("Failed to refresh quote material costs", {
        companyId,
        quoteLineId: lineId,
        error: refreshed.error
      });
    }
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
  permission: Permissions.Sales.Quotes.Create,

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
        return new NotFoundError({
          message: "Failed to find quote line",
          cause: existing.error
        });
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
      return new RuleError({
        message: "Select at least one item to accept the quote."
      });
    }

    // The name becomes a storage key segment on an unauthenticated endpoint.
    const uploadFileName = file ? safeStorageFileName(file.name) : null;
    if (file && !uploadFileName) {
      logger.error("Rejected digital quote upload file name", {
        quoteId,
        companyId,
        fileName: file.name
      });
      return new ValidationError({ message: "Invalid file name" });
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
      return new RuleError({
        message:
          "This quote can no longer be accepted online. Please contact your sales representative."
      });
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
      return new InternalError({
        message: "Failed to convert quote to order",
        cause: convert.error
      });
    }

    const salesOrderId = convert.data?.convertedId;
    if (salesOrderId) {
      await service.checkConvertedSalesOrderDeliveryDates(ctx, salesOrderId);
      // The order stands without its PDF or its email.
      const attached = await Result.tryPromise({
        try: () =>
          service.attachSalesOrderPdf(ctx, {
            salesOrderId
          }),
        catch: (error) => error
      });
      if (attached.isErr() || attached.value instanceof Error) {
        logger.error("Failed to generate PDF after digital quote acceptance", {
          companyId,
          salesOrderId,
          error: attached.isErr() ? attached.error : attached.value
        });
      } else if (quote.emailOrderOnAcceptance) {
        await service.emailDigitalQuoteOrder(ctx, {
          salesOrderId,
          acceptedBy: input.acceptedBy,
          acceptedByEmail: input.acceptedByEmail,
          documentFilePath: attached.value.documentFilePath,
          fileName: attached.value.fileName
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
        return new InternalError({
          message: "Failed to upload file",
          cause: upload.error
        });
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

    const rejected = await ctx.asSystem.supabase
      .from("quote")
      .update({
        status: "Lost",
        digitalQuoteRejectedBy: rejectedBy,
        digitalQuoteRejectedByEmail: rejectedByEmail
      })
      .eq("id", quoteId)
      .eq("companyId", ctx.company.id)
      .in("status", quoteStatus.from("Lost", ["Sent"]))
      .select("id");
    if (rejected.error) {
      return new InternalError({
        message: "Failed to reject quote",
        cause: rejected.error
      });
    }
    if (rejected.data.length === 0) {
      return new RuleError({
        message: quoteStatus.refusal(quote.status, "Lost")
      });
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
/**
 * Set a quote's status.
 *
 * @remarks
 * A status past Draft, Lost, Cancelled and Expired is refused when the quote
 * breaks an error-severity sales rule.
 *
 * @mcp
 */
export const setQuoteStatus = defineServiceFn({
  input: z.object({ quoteId: z.string(), status: z.enum(quoteStatusType) }),
  permission: Permissions.Sales.Quotes.Edit,

  async run(ctx, { quoteId, status }) {
    const refused = await refuseUnlessOwned(ctx, "quote", { id: quoteId });
    if (refused) return refused;
    if (!quoteStatus.is("nonAdvancing", status)) {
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
      return new InternalError({
        message: "Failed to update quote status",
        cause: update.error
      });
    }
    if (update.data.length === 0) {
      const current = await ctx.asCaller.supabase
        .from("quote")
        .select("status")
        .eq("id", quoteId)
        .eq("companyId", ctx.company.id)
        .maybeSingle();
      if (current.error) {
        return new InternalError({
          message: "Failed to read quote status",
          cause: current.error
        });
      }
      if (!current.data)
        return new NotFoundError({ message: "Quote not found" });
      return new RuleError({
        message: quoteStatus.refusal(current.data.status, status)
      });
    }
    return { quoteId, status };
  }
});

/**
 * Update a quote's details.
 *
 * @remarks
 * Refused while the quote is locked. A status past Draft, Lost, Cancelled and
 * Expired is checked against the sales rules as `quote.setStatus` does. A new
 * currency re-reads the exchange rate; a new customer moves the opportunity.
 *
 * @mcp
 */
export const updateQuoteDetails = defineServiceFn({
  input: quoteValidator.safeExtend({
    id: z.string(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.Quotes.Edit,

  async run(ctx, { id, customFields, ...quote }) {
    const unlocked = await service.unlockedQuote(ctx, id);
    if (isServiceError(unlocked)) return unlocked;
    if (quote.status && !quoteStatus.is("nonAdvancing", quote.status)) {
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
      customFields: customFields as NonNullable<Json> | undefined,
      updatedBy: ctx.auditUserId
    });
    if (result.error) {
      return new InternalError({
        message: "Failed to update quote",
        cause: result.error
      });
    }
    return { quoteId: id };
  }
});

/**
 * Set a sales order's status.
 *
 * @remarks
 * Cancelling cancels the order through `cancelSalesOrder`: with `cancelJobIds`
 * only those jobs are cancelled (an empty list cancels none), without it every
 * open job of the order. A status past Draft, Needs Approval, Cancelled and
 * Closed is refused when the order breaks an error-severity sales rule.
 * Closing an order clears its assignee.
 *
 * @mcp
 */
export const setSalesOrderStatus = defineServiceFn({
  input: z.object({
    salesOrderId: z.string(),
    status: z.enum(salesOrderStatusType),
    cancelJobIds: z.array(z.string()).optional()
  }),
  permission: Permissions.Sales.SalesOrders.Edit,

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
      if (!result.success) return new RuleError({ message: result.message });
      return { salesOrderId, status, message: result.message };
    }

    if (!salesOrderStatus.is("nonAdvancing", status)) {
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
      return new InternalError({
        message: "Failed to update sales order status",
        cause: update.error
      });
    }
    if (update.data.length === 0) {
      const current = await ctx.asCaller.supabase
        .from("salesOrder")
        .select("status")
        .eq("id", salesOrderId)
        .eq("companyId", ctx.company.id)
        .maybeSingle();
      if (current.error) {
        return new InternalError({
          message: "Failed to read sales order status",
          cause: current.error
        });
      }
      if (!current.data)
        return new NotFoundError({ message: "Sales order not found" });
      return new RuleError({
        message: salesOrderStatus.refusal(current.data.status, status)
      });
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

/**
 * Set one field on one or more sales orders.
 *
 * @remarks
 * Refused while any of the orders is To Ship and Invoice, To Ship, To
 * Invoice, Completed, Cancelled or Closed. A new customer on a single
 * order brings its currency and today's exchange rate; so does a new
 * currency. The customer and currency cannot be cleared. The requested and
 * promised dates are the shipment's. An empty value clears any other field. A customer,
 * contact, location or sales person must be the company's. Refused when none
 * of the orders is the company's.
 *
 * @param ids - The sales orders to change. See sales_getSalesOrders.
 * @param field - The field to set.
 * @param value - The new value: an id, text, a number or a date (YYYY-MM-DD). Empty or null clears the field, except `customerId`, which is required.
 *
 * @mcp
 */
export const updateSalesOrderField = defineServiceFn({
  input: service.fieldUpdate(salesOrderFields),
  permission: Permissions.Sales.SalesOrders.Edit,

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const orders = await client
      .from("salesOrder")
      .select("status")
      .in("id", ids)
      .eq("companyId", companyId);
    if (orders.error) {
      return new InternalError({
        message: "Failed to load the orders",
        cause: orders.error
      });
    }
    if (orders.data.some((order) => isSalesOrderLocked(order.status))) {
      return new RuleError({
        message: "Cannot modify a confirmed sales order."
      });
    }

    const audit = {
      updatedBy: ctx.auditUserId,
      updatedAt: datetime.timestamp()
    };
    const withRate = async (currencyCode: string) => {
      const rate = await getExchangeRate(client, companyId, currencyCode);
      return rate.error
        ? new InternalError({
            message: "Failed to get the exchange rate",
            cause: rate.error
          })
        : { currencyCode, exchangeRate: rate.data };
    };

    const refused = await service.refuseForeignReference(
      ctx,
      salesOrderFieldReferences,
      field,
      value
    );
    if (refused) return refused;

    if (field === "receiptPromisedDate" || field === "receiptRequestedDate") {
      const shipment: Database["public"]["Tables"]["salesOrderShipment"]["Update"] =
        patchOf(field, value || null);
      const update = await client
        .from("salesOrderShipment")
        .update({ ...shipment, ...audit })
        .in("id", ids)
        .eq("companyId", companyId)
        .select("id");
      return service.updatedDocuments(ctx, update, {
        field,
        documents: "orders"
      });
    }

    let changes: Database["public"]["Tables"]["salesOrder"]["Update"];
    if (field === "customerId") {
      // The panel's customer field is required, as the column is.
      if (!value)
        return new ValidationError({ message: "Customer is required" });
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
    } else if (field === "currencyCode") {
      if (!value)
        return new ValidationError({ message: "Currency is required" });
      const currency = await withRate(value);
      if (currency instanceof Error) return currency;
      changes = currency;
    } else if (field === "exchangeRate") {
      const exchangeRate = value?.trim() ? Number(value) : null;
      if (exchangeRate !== null && !Number.isFinite(exchangeRate)) {
        return new ValidationError({
          message: "Exchange rate must be a number"
        });
      }
      changes = { exchangeRate };
    } else {
      changes = patchOf(field, value || null);
    }

    const update = await client
      .from("salesOrder")
      .update({ ...changes, ...audit })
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
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.SalesOrders.Edit,

  async run(ctx, { salesOrderId, shipping, customFields }) {
    const order = await ctx.asSystem.supabase
      .from("salesOrder")
      .select("status, customerId")
      .eq("id", salesOrderId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (order.error) {
      return new InternalError({
        message: "Failed to load the order",
        cause: order.error
      });
    }
    if (!order.data)
      return new NotFoundError({ message: "Sales order not found" });
    if (isSalesOrderLocked(order.data.status)) {
      return new RuleError({
        message: "Cannot modify a locked sales order. Reopen it first."
      });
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
      customFields: customFields as NonNullable<Json> | undefined
    });
    return { salesOrderId };
  }
});

/**
 * Confirm a sales order.
 *
 * @remarks
 * In order: the customer must have a reachable contact when the company
 * requires one; the sales-rule gate re-checks every line (an error, or a
 * warning not `acknowledged`, returns `violations` and confirms nothing);
 * the order's PDF is filed; with `notification` Email it is sent to
 * `customerContact` (and `cc`). Only then does the order take its status
 * from its lines, with today as the order date when it had none. MRP then
 * plans it. A failed PDF or email leaves the order unconfirmed.
 *
 * @mcp
 */
export const confirmSalesOrder = defineServiceFn({
  input: z.object({
    salesOrderId: z.string(),
    acknowledged: z.boolean().default(false),
    ...documentNotification,
    locale: z.string().describe(IGNORED_LOCALE).optional()
  }),
  permission: Permissions.Sales.SalesOrders.Create,

  async run(ctx, input) {
    const { salesOrderId, notification, customerContact } = input;
    if (notification === "Email") {
      const noEmail = await refuseWithoutEmailDelivery(ctx);
      if (noEmail) return noEmail;
    }
    const client = ctx.asCaller.supabase;
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const refused = await refuseUnlessOwned(ctx, "salesOrder", {
      id: salesOrderId
    });
    if (refused) return refused;

    if (notification === "Email" && !customerContact) {
      return new ValidationError({
        message: "Customer contact is required for email"
      });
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
      return new ValidationError({
        message:
          "The customer contact has no email address. Pick another contact, or send without email."
      });
    }
    const order = await service.getSalesOrder(serviceRole, salesOrderId);
    if (order.error) {
      return new InternalError({
        message: "Failed to get sales order",
        cause: order.error
      });
    }

    // Off by default: only for a company that asked for the policy.
    const contactRequired = await checkPartyContactRequirement(
      client,
      companyId,
      { kind: "customer", id: order.data.customerId }
    );
    if (contactRequired) return new RuleError({ message: contactRequired });

    // Before the PDF, so a blocked order does not get one.
    const gate = await service.salesDocumentGate(ctx, {
      documentType: "salesOrder",
      documentId: salesOrderId,
      acknowledged: input.acknowledged
    });
    if (gate.blocked) return gate.blocked;

    const attached = await Result.tryPromise({
      try: () =>
        service.attachSalesOrderPdf(ctx, {
          salesOrderId
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to generate PDF", cause })
    });
    if (attached.isErr()) return attached.error;
    // A failure it returns already names what failed.
    const pdf = attached.value;
    if (pdf instanceof Error) return pdf;

    if (notification === "Email") {
      if (!customerContact) {
        return new ValidationError({
          message: "Customer contact is required"
        });
      }
      const emailed = await Result.tryPromise({
        try: () =>
          sendSalesOrderEmail({
            salesOrderId,
            companyId,
            companyGroupId: ctx.company.groupId,
            userId,
            recipient: { customerContactId: customerContact },
            cc: input.cc,
            bcc: input.bcc,
            documentFilePath: pdf.documentFilePath,
            fileName: pdf.fileName,
            serviceRole
          }),
        catch: (error) => error
      });
      const sent = emailed.isOk()
        ? emailed.value
        : { success: false, message: undefined, error: emailed.error };
      if (!sent.success) {
        return new InternalError({
          message: sent.message ?? "Failed to send email"
        });
      }
    }

    const lines = await service.getSalesOrderLines(serviceRole, salesOrderId);
    const { status } = getSalesOrderStatus(lines.data || []);
    const confirmed = await client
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
      .in("status", salesOrderStatus.from(status))
      .select("id");
    if (confirmed.error) {
      return new InternalError({
        message: "Failed to confirm sales order",
        cause: confirmed.error
      });
    }
    if (confirmed.data.length === 0) {
      return new RuleError({
        message: salesOrderStatus.refusal(order.data.status, status)
      });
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
      userId,
      trigger: "Document",
      triggerReason: `sales order ${order.data.salesOrderId} confirmed`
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
/**
 * Update a sales order's details.
 *
 * @remarks
 * Refused while the order is locked. A status past Draft, Needs Approval,
 * Cancelled and Closed is checked against the sales rules as
 * `order.setStatus` does. A new currency re-reads the exchange rate; a new
 * customer moves the opportunity.
 *
 * @mcp
 */
export const updateSalesOrderDetails = defineServiceFn({
  input: salesOrderValidator.safeExtend({
    id: z.string(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.SalesOrders.Edit,

  async run(ctx, { id, customFields, ...order }) {
    const locked = await service.unlockedSalesOrder(
      ctx,
      id,
      "Cannot modify a locked sales order. Reopen it first."
    );
    if (locked) return locked;
    if (order.status && !salesOrderStatus.is("nonAdvancing", order.status)) {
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
        customFields: customFields as NonNullable<Json> | undefined,
        updatedBy: ctx.auditUserId
      },
      ctx.asSystem.supabase
    );
    if (result.error) {
      return new InternalError({
        message: "Failed to update order",
        cause: result.error
      });
    }
    return { salesOrderId: id };
  }
});
/**
 * Check whether a sales order line can ship by its promised date.
 *
 * @remarks
 * Reads the line as the form holds it, before a save, and writes nothing. The
 * check level comes from the item at the line's location, else the company
 * (Settings → Sales). Inside the item's cumulative lead time it checks free
 * stock by week and, at the Capacity level, the shop's schedule. The result
 * is null when the line is not checked: no item, a Service or Comment line, a
 * level of None, or a Make to Order line whose job already holds its date.
 *
 * @param salesOrderLineId - The line being edited; empty for a new line.
 * @param promisedDate - The date to check, as YYYY-MM-DD.
 * @returns The check level and, when the line is checked, its status, the
 * earliest date and the reason.
 * @mcp read
 */
export const checkSalesOrderLineDeliveryDate = defineServiceFn({
  input: deliveryDateCheckValidator.extend({ salesOrderId: z.string() }),
  permission: Permissions.Sales.SalesOrders.View,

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
      return new NotFoundError({
        message: "Failed to load sales order",
        cause: order.error
      });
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
        return new NotFoundError({
          message: "Failed to load sales order line",
          cause: existing.error
        });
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

/**
 * Check a quote's delivery dates.
 *
 * @remarks
 * Runs the sales order delivery date check on quote lines before the quote is
 * converted, and writes nothing. Each entry is one quantity break of a line,
 * promised on today + its lead time: the date Convert to Order gives the
 * order line. Without a lead time, the break's saved lead time is used. Each
 * break is checked alone, since a quote offers its breaks as alternatives.
 * An entry is left out when its line is not on the quote or its break has no
 * lead time; its result is null when the line ships no item or its level is
 * None.
 *
 * @param entries - The quantity breaks to check, each a quote line, a
 * quantity and, optionally, the lead time in days.
 * @returns Per break: the promised date, the check level and, when checked,
 * its status, the earliest date and the reason.
 * @mcp read
 */
export const checkQuoteDeliveryDates = defineServiceFn({
  input: quoteDeliveryDateCheckValidator,
  permission: Permissions.Sales.Quotes.View,

  async run(ctx, input) {
    const refused = await refuseUnlessOwned(ctx, "quote", {
      id: input.quoteId
    });
    if (refused) return refused;
    return { checks: await service.checkQuoteDeliveryDates(ctx, input) };
  }
});

const salesOrderLineInput = salesOrderLineValidator.safeExtend({
  customFields: customFieldValues.optional(),
  acknowledged: z.boolean().default(false)
});

/**
 * Add a line to a sales order.
 *
 * @remarks
 * Refused while the order is locked, and for an item a change notice still
 * holds (an unreleased revision cannot be ordered). A line with an item is
 * first checked against the sales rules at the order's ship-to: an error,
 * or a warning not `acknowledged`, returns `violations` and adds nothing.
 *
 * The line's tax: a non-taxable item takes none. Without `taxCodeId` the
 * line takes the order's default (the ship-to's or the customer's code); an
 * empty `taxCodeId` keeps `taxPercent` with no code.
 *
 * @param taxCodeId - The line's tax code. Omit for the order's default; empty
 * for none.
 *
 * @mcp
 */
export const createSalesOrderLine = defineServiceFn({
  input: salesOrderLineInput.safeExtend({
    taxCodeId: z.string().optional()
  }),
  permission: Permissions.Sales.SalesOrders.Create,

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
        return new RuleError({
          message: `${unreleased} It cannot be ordered.`
        });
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
    if (tax.error !== null) return new ValidationError({ message: tax.error });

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
      return new InternalError({
        message: "Failed to create sales order line.",
        cause: created.error
      });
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

const deliveryScheduleRowsMessage = `A delivery schedule has ${utils.MIN_DELIVERIES} to ${utils.MAX_DELIVERIES} deliveries.`;

/**
 * Split a sales order line into dated delivery lines.
 *
 * @remarks
 * The line becomes the first delivery and one line is added for each other
 * row: every delivery keeps the line's unit price, and its shipping and
 * add-on costs split by quantity (the rounding difference on the last).
 * `rows` are the deliveries as the user left them; they are written in date
 * order. Their total may differ from the line's quantity, which then changes
 * it, and the order total with it. `frequency`, `startDate` and `endDate`
 * record how the rows were generated.
 *
 * Refused while the order is locked; for a line that is not a part,
 * material, tool, fixture or consumable, or has no quantity; for a line that
 * has shipped or is in a schedule already; and for one a reschedule would
 * keep (`keptDeliveryLineIds`: a job, a shipment, an invoice and so on).
 * Each distinct delivery quantity is checked against the sales rules first:
 * an error, or a warning not `acknowledged`, returns `violations` and changes
 * nothing.
 *
 * @mcp
 */
export const scheduleSalesOrderLineDeliveries = defineServiceFn({
  input: deliveryScheduleInput.extend({
    salesOrderLineId: z.string().min(1),
    rows: deliveryRowsSchema
      .min(utils.MIN_DELIVERIES, { message: deliveryScheduleRowsMessage })
      .max(utils.MAX_DELIVERIES, { message: deliveryScheduleRowsMessage })
  }),
  permission: Permissions.Sales.SalesOrders.Create,

  async run(ctx, input) {
    const line = await ctx.asCaller.supabase
      .from("salesOrderLine")
      .select("salesOrderId, itemId")
      .eq("id", input.salesOrderLineId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (line.error) {
      return new InternalError({
        message: "Failed to load sales order line",
        cause: line.error
      });
    }
    if (!line.data) {
      return new NotFoundError({ message: "Sales order line not found" });
    }
    const locked = await service.unlockedSalesOrder(
      ctx,
      line.data.salesOrderId,
      utils.LOCKED_SALES_ORDER_MESSAGE
    );
    if (locked) return locked;

    const gate = await service.deliveryScheduleGate(ctx, {
      salesOrderId: line.data.salesOrderId,
      itemId: line.data.itemId,
      quantities: input.rows.map((row) => row.quantity),
      acknowledged: input.acknowledged ?? false
    });
    if (gate.blocked) return gate.blocked;

    const written = await ctx.transaction((tx) =>
      service.writeDeliverySchedule(tx.asSystem.pg, {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        target: { salesOrderLineId: input.salesOrderLineId },
        frequency: input.frequency,
        startDate: input.startDate,
        endDate: input.endDate ?? null,
        rows: input.rows
      })
    );
    if (written.isErr()) return written.error;

    await service.afterDeliveryScheduleSave(ctx, {
      salesOrderId: written.value.salesOrderId,
      itemId: line.data.itemId,
      salesOrderLineIds: written.value.salesOrderLineIds,
      quantities: written.value.quantities,
      checks: gate.checks
    });
    return {
      deliveryScheduleId: written.value.deliveryScheduleId,
      salesOrderLineIds: written.value.salesOrderLineIds
    };
  }
});

/**
 * Replace the deliveries of a delivery schedule.
 *
 * @remarks
 * A delivery another record names is kept as it is (`keptDeliveryLineIds`:
 * shipped or invoiced, or on a job, a shipment, an invoice, a contract, a
 * return or a non-conformance). The other deliveries are replaced by `rows`,
 * in date order: updated, then added when there are more rows, or deleted
 * when there are fewer. Their shipping and add-on costs are split again over
 * the new rows. Refused while the order is locked. Sales rules are checked as
 * in `scheduleSalesOrderLineDeliveries`.
 *
 * @mcp destructive
 */
export const rescheduleSalesOrderDeliveries = defineServiceFn({
  input: deliveryScheduleInput.extend({
    deliveryScheduleId: z.string().min(1)
  }),
  permission: Permissions.Sales.SalesOrders.Create,

  async run(ctx, input) {
    const schedule = await ctx.asCaller.supabase
      .from("salesOrderDeliverySchedule")
      .select("salesOrderId, salesOrderLine(itemId)")
      .eq("id", input.deliveryScheduleId)
      .eq("companyId", ctx.company.id)
      .limit(1, { referencedTable: "salesOrderLine" })
      .maybeSingle();
    if (schedule.error) {
      return new InternalError({
        message: "Failed to load delivery schedule",
        cause: schedule.error
      });
    }
    if (!schedule.data) {
      return new NotFoundError({ message: "Delivery schedule not found" });
    }
    const salesOrderId = schedule.data.salesOrderId;
    const itemId = schedule.data.salesOrderLine[0]?.itemId ?? null;
    const locked = await service.unlockedSalesOrder(
      ctx,
      salesOrderId,
      utils.LOCKED_SALES_ORDER_MESSAGE
    );
    if (locked) return locked;

    const gate = await service.deliveryScheduleGate(ctx, {
      salesOrderId,
      itemId,
      quantities: input.rows.map((row) => row.quantity),
      acknowledged: input.acknowledged ?? false
    });
    if (gate.blocked) return gate.blocked;

    const written = await ctx.transaction((tx) =>
      service.writeDeliverySchedule(tx.asSystem.pg, {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        target: { deliveryScheduleId: input.deliveryScheduleId },
        frequency: input.frequency,
        startDate: input.startDate,
        endDate: input.endDate ?? null,
        rows: input.rows
      })
    );
    if (written.isErr()) return written.error;

    await service.afterDeliveryScheduleSave(ctx, {
      salesOrderId,
      itemId,
      salesOrderLineIds: written.value.salesOrderLineIds,
      quantities: written.value.quantities,
      checks: gate.checks
    });
    return {
      deliveryScheduleId: written.value.deliveryScheduleId,
      salesOrderLineIds: written.value.salesOrderLineIds
    };
  }
});

/**
 * Unschedule a delivery schedule.
 *
 * @remarks
 * The delivery lines stay on the order as ordinary lines, with their dates
 * and quantities; only the schedule that grouped them is deleted. Refused
 * while the order is locked.
 *
 * @mcp
 */
export const deleteSalesOrderDeliverySchedule = defineServiceFn({
  input: z.object({ deliveryScheduleId: z.string().min(1) }),
  permission: Permissions.Sales.SalesOrders.Edit,

  async run(ctx, input) {
    const deleted = await ctx.transaction((tx) =>
      service.deleteDeliverySchedule(tx.asSystem.pg, {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        deliveryScheduleId: input.deliveryScheduleId
      })
    );
    if (deleted.isErr()) return deleted.error;
    return { salesOrderId: deleted.value.salesOrderId };
  }
});

/**
 * The delivery schedules of a sales order.
 *
 * @remarks
 * Each schedule has its `frequency`, `startDate` and `endDate`. Its deliveries
 * are the order's lines whose `deliveryScheduleId` is the schedule's id; the
 * schedule total is the sum of their `saleQuantity`. `keptLineIds` are the
 * deliveries a reschedule keeps, as `keptDeliveryLineIds` decides them.
 *
 * @mcp read
 */
export const getSalesOrderDeliverySchedules = defineServiceFn({
  input: z.object({ salesOrderId: z.string().min(1) }),
  permission: Permissions.Sales.SalesOrders.View,

  async run(ctx, input) {
    const schedules = await service.getSalesOrderDeliverySchedules(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.salesOrderId
    );
    if (schedules.error) {
      return new InternalError({
        message: "Failed to load delivery schedules",
        cause: schedules.error
      });
    }
    const kept = await service.keptDeliveryLineIds(
      ctx.asSystem.pg,
      ctx.company.id,
      schedules.data.flatMap((schedule) => schedule.lineIds)
    );
    return schedules.data.map(({ lineIds, ...schedule }) => ({
      ...schedule,
      keptLineIds: lineIds.filter((id) => kept.has(id))
    }));
  }
});

/**
 * The default "ship deliveries due by" date of a sales order.
 *
 * @remarks
 * The last day of the current planning week at the order's location. A
 * shipment from an order with a delivery schedule holds the deliveries due
 * by this date when no `dueBy` is given.
 *
 * @mcp read
 */
export const getSalesOrderShipDueBy = defineServiceFn({
  input: z.object({ salesOrderId: z.string().min(1) }),
  permission: Permissions.Sales.SalesOrders.View,

  async run(ctx, input) {
    const order = await ctx.asCaller.supabase
      .from("salesOrder")
      .select("locationId")
      .eq("id", input.salesOrderId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (order.error) {
      return new InternalError({
        message: "Failed to load sales order",
        cause: order.error
      });
    }
    if (!order.data) {
      return new NotFoundError({ message: "Sales order not found" });
    }
    return {
      dueBy: await defaultDeliveryDueBy(
        ctx.asSystem.pg,
        ctx.company.id,
        order.data.locationId
      )
    };
  }
});

/**
 * Change a sales order line.
 *
 * @remarks
 * Refused while the order is locked. A line with an item is first checked
 * against the sales rules (see `createSalesOrderLine`). A non-taxable item
 * carries no tax, whatever was sent.
 *
 * @mcp
 */
export const updateSalesOrderLine = defineServiceFn({
  input: salesOrderLineInput.safeExtend({ id: z.string() }),
  permission: Permissions.Sales.SalesOrders.Create,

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
    if (tax.error !== null) return new ValidationError({ message: tax.error });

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
      return new InternalError({
        message: "Failed to update sales order line",
        cause: updated.error
      });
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

/**
 * Recalculate the tax of every line on a sales order.
 *
 * @remarks
 * Refused while the order is locked. For use after the order's ship-to or the
 * customer's tax code changed: each line takes the tax its item gets at the
 * order's ship-to on the order date. A line is written only when that names a
 * code or zeroes it (an exempt customer, a non-taxable item); with no code, a
 * percent typed on the line stands. Comment lines are left alone. The lines
 * are written in one transaction; `updated` counts them.
 *
 * @mcp
 */
export const recalculateSalesOrderTaxes = defineServiceFn({
  input: z.object({ salesOrderId: z.string() }),
  permission: Permissions.Sales.SalesOrders.Edit,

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
    if (result.refused) return new RuleError({ message: result.error });
    if (result.error !== null) {
      return new InternalError({
        message: "Failed to recalculate taxes",
        cause: result.error
      });
    }
    return { salesOrderId, updated: result.data.updated };
  }
});

/**
 * Create a shipment for one sales order line.
 *
 * @remarks
 * The line needs a location; the shipment is created there through the
 * `create` server function. A serial job line whose finished units are not
 * yet in stock there is refused with why.
 *
 * @mcp
 */
export const shipSalesOrderLine = defineServiceFn({
  input: z.object({ salesOrderLineId: z.string() }),
  permission: Permissions.Inventory.Shipments.Create,

  async run(ctx, { salesOrderLineId }) {
    const companyId = ctx.company.id;
    const line = await service.getSalesOrderLine(
      ctx.asSystem.supabase,
      salesOrderLineId
    );
    if (line.error || line.data.companyId !== companyId) {
      return new NotFoundError({
        message: "Failed to get sales order line",
        cause: line.error
      });
    }
    if (!line.data.locationId) {
      return new RuleError({
        message:
          "Set a location on this sales order line before creating a shipment"
      });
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
      return shipment.error;
    }
    if (!shipment.data || shipment.error) {
      return new InternalError({
        message: "Failed to create shipment",
        cause: shipment.error
      });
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
  permission: Permissions.Sales.Returns.Edit,

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const orders = await client
      .from("salesReturnOrder")
      .select("status")
      .in("id", ids)
      .eq("companyId", companyId);
    if (orders.error) {
      return new InternalError({
        message: "Failed to load the return orders",
        cause: orders.error
      });
    }
    if (orders.data.some((order) => isSalesReturnOrderLocked(order.status))) {
      return new RuleError({
        message: "Cannot modify a completed or cancelled return order."
      });
    }

    const withRate = async (currencyCode: string) => {
      const rate = await getExchangeRate(client, companyId, currencyCode);
      return rate.error
        ? new InternalError({
            message: "Failed to get the exchange rate",
            cause: rate.error
          })
        : { currencyCode, exchangeRate: rate.data };
    };

    // The panel's customer field is required, as the column is.
    if (field === "customerId" && !value) {
      return new ValidationError({ message: "Customer is required" });
    }
    const refused = await service.refuseForeignReference(
      ctx,
      salesReturnOrderFieldReferences,
      field,
      value
    );
    if (refused) return refused;

    let changes: Database["public"]["Tables"]["salesReturnOrder"]["Update"];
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
    } else if (field === "currencyCode") {
      if (!value)
        return new ValidationError({ message: "Currency is required" });
      const currency = await withRate(value);
      if (currency instanceof Error) return currency;
      changes = currency;
    } else if (field === "orderDate" && !value) {
      return new ValidationError({ message: "Order date is required" });
    } else {
      changes = patchOf(field, value || null);
    }

    const update = await client
      .from("salesReturnOrder")
      .update({
        ...changes,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .in("id", ids)
      .eq("companyId", companyId)
      .select("id");
    return service.updatedDocuments(ctx, update, {
      field,
      documents: "return orders"
    });
  }
});

/**
 * Confirm a sales return order (RMA).
 *
 * @remarks
 * Authorizes the customer to return the goods on its lines: each line's
 * quantity is checked, under row locks, against what its source document can
 * still take back, and a line over that refuses the whole confirm. Then the
 * RMA's PDF is filed on it; when that fails the RMA is still confirmed and
 * `warning` says so.
 *
 * @mcp
 */
export const confirmReturnOrder = defineServiceFn({
  input: z.object({
    salesReturnOrderId: z.string(),
    locale: z.string().describe(IGNORED_LOCALE).optional()
  }),
  permission: Permissions.Sales.Returns.Edit,

  async run(ctx, { salesReturnOrderId: id }) {
    const companyId = ctx.company.id;
    const order = await service.getSalesReturnOrder(ctx.asSystem.supabase, id);
    if (order.error || !order.data) {
      return new InternalError({
        message: "Failed to load sales return order",
        cause: order.error
      });
    }
    if (order.data.companyId !== companyId) {
      return new ForbiddenError({
        message: "You are not authorized to confirm this return order"
      });
    }

    const confirmed = await Result.tryPromise({
      try: () =>
        service.confirmSalesReturnOrder(
          ctx.asSystem.pg,
          { id, companyId },
          ctx.auditUserId
        ),
      catch: (error) => error
    });
    if (confirmed.isErr()) {
      // Its refusals (a quantity over the source's cap) are thrown.
      return new RuleError({
        message: getErrorMessage(
          confirmed.error,
          "Failed to confirm return order"
        ),
        cause: confirmed.error
      });
    }

    // The RMA is confirmed: a failed PDF does not undo it.
    // Render inside the chain, so a failed render is caught like a failed
    // upload.
    const attached = await Result.tryPromise({
      try: () =>
        renderSalesReturnOrderPdf(ctx.asCaller.supabase, {
          id,
          companyId,
          companyGroupId: ctx.company.groupId
        }).then((rendered) =>
          service.attachDocumentPdf(ctx, {
            pdf: rendered,
            identifier: order.data.salesReturnOrderId ?? "",
            folder: `sales-return-order/${id}`,
            sourceDocument: "Sales Return Order",
            sourceDocumentId: id
          })
        ),
      catch: (error) => error
    });
    if (attached.isErr() || attached.value instanceof Error) {
      logger.error("Failed to file the confirmed RMA's PDF", {
        companyId,
        salesReturnOrderId: id,
        error: attached.isErr() ? attached.error : attached.value
      });
      return {
        salesReturnOrderId: id,
        warning: "Return order confirmed, but the PDF could not be generated"
      };
    }
    return { salesReturnOrderId: id, warning: null };
  }
});

/**
 * Add a line to a sales return order (RMA).
 *
 * @remarks
 * Only while the RMA is Draft: its quantities are checked against their
 * sources at Confirm, so a later line would skip that check. A line from a
 * sales order links the RMA to that order when it has none yet (the first
 * line's order wins; a link someone set is never replaced).
 *
 * @mcp
 */
export const createReturnOrderLine = defineServiceFn({
  input: salesReturnOrderLineValidator.extend({
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.Returns.Create,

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
      return new RuleError({
        message: "Cannot add lines to a completed or cancelled return order."
      });
    }
    if (order.data?.status !== "Draft") {
      return new RuleError({
        message: "Lines can only be added while the return order is Draft"
      });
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
      return new InternalError({
        message: "Failed to create return order line",
        cause: created.error
      });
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

/**
 * Escalate a sales return order line to a quality Issue.
 *
 * @remarks
 * Scrap and Rework are quality decisions, so the line gets an Issue for its
 * received quantity, linked to the line and to its returned entities still
 * On Hold (expected serials or batches, and those received blind against the
 * line), and the line records the disposition. Needs a received quantity, an
 * Issue Type and a location (the RMA's, else the user's). When the line has
 * an open Issue already, only the disposition changes and that Issue is
 * returned (`created` false), so changing the choice never opens a second
 * Issue for the same goods. A failure after the Issue is created deletes it
 * again; a failed disposition write keeps it and `warning` says so.
 *
 * @mcp
 */
export const escalateReturnOrderLine = defineServiceFn({
  input: z.object({
    salesReturnOrderId: z.string(),
    lineId: z.string(),
    disposition: z.enum(salesReturnEscalatedDispositions)
  }),
  permission: returnLineEscalateGate,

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
      return new InternalError({
        message: "Failed to load return order",
        cause: order.error
      });
    }
    if (line.error || !line.data) {
      return new InternalError({
        message: "Failed to load return order line",
        cause: line.error
      });
    }
    if (
      line.data.salesReturnOrderId !== id ||
      order.data.companyId !== companyId
    ) {
      return new NotFoundError({
        message: "This line does not belong to this return order"
      });
    }
    const quantityReceived = Number(line.data.quantityReceived ?? 0);
    if (quantityReceived <= 0) {
      return new RuleError({
        message: "Cannot set a disposition before any quantity is received"
      });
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
      return new RuleError({
        message:
          "Configure at least one Issue Type and a location to escalate this line to an Issue"
      });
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
      return new InternalError({
        message: "Failed to check for an existing Issue",
        cause: existingLink.error
      });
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
      return new InternalError({
        message: "Failed to create Issue",
        cause: created.error
      });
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
      return new InternalError({
        message: "Failed to create Issue tasks",
        cause: tasks.error
      });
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
/**
 * Change a sales return order (RMA) line.
 *
 * @remarks
 * Refused when the RMA is completed or cancelled, and for a line of another
 * RMA. Once the RMA is confirmed, its quantity, item, unit price, restocking
 * fee, unit of measure and source links are locked: they were checked
 * against their sources at Confirm. A field that is sent unchanged, or not
 * sent, is no change.
 *
 * @mcp
 */
export const updateReturnOrderLine = defineServiceFn({
  input: salesReturnOrderLineValidator.extend({
    id: z.string(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.Returns.Edit,

  async run(ctx, { id: lineId, customFields, ...line }) {
    const client = ctx.asCaller.supabase;
    const orderId = line.salesReturnOrderId;

    const order = await service.getSalesReturnOrder(client, orderId);
    if (isSalesReturnOrderLocked(order.data?.status)) {
      return new RuleError({
        message: "Cannot modify a completed or cancelled return order."
      });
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
      return new NotFoundError({
        message: "This line does not belong to this return order"
      });
    }

    // The receipt made a service job of the line's type and asset, so both
    // are fixed once anything is received.
    if (Number(existing.data.quantityReceived) > 0) {
      if (line.returnType && line.returnType !== existing.data.returnType) {
        return new RuleError({
          message: "Return type is locked after receipt"
        });
      }
      if (
        line.customerAssetId &&
        line.customerAssetId !== existing.data.customerAssetId
      ) {
        return new RuleError({
          message: "Customer asset is locked after receipt"
        });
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
        return new RuleError({
          message: `${changed[0]} is locked after confirmation`
        });
      }
    }

    const updated = await service.upsertSalesReturnOrderLine(client, {
      ...line,
      id: lineId,
      updatedBy: ctx.auditUserId,
      customFields
    });
    if (updated.error) {
      return new InternalError({
        message: "Failed to update return order line",
        cause: updated.error
      });
    }
    return { salesReturnOrderLineId: lineId };
  }
});

/**
 * Add one sales return order (RMA) line per customer asset.
 *
 * @remarks
 * Only while the RMA is Draft. Each line is one unit of the asset's item and
 * names the asset. Its return type follows the asset's warranty on the
 * company's today: Return for Warranty while the labor or parts warranty
 * runs, else Return for Service. The unit stays the customer's and is never
 * credited, so the unit price is 0. Refused when an asset is not the RMA
 * customer's or is on the RMA already. One insert for all the lines.
 *
 * @mcp
 */
export const createReturnOrderLinesFromAssets = defineServiceFn({
  input: salesReturnOrderFromAssetsValidator.extend({
    salesReturnOrderId: z.string().min(1)
  }),
  permission: Permissions.Sales.Returns.Create,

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

/**
 * Scrap the unit of a Return for Service or Return for Warranty line.
 *
 * @remarks
 * With the customer's consent, or after a no-charge replacement. The line's
 * disposition becomes Scrap, its serial Scrapped and its customer asset
 * Returned. The unit was never valued, so nothing posts. Refused before the
 * line's service job is Completed or Invoiced, and once the unit has shipped
 * back. The RMA status follows.
 *
 * @mcp
 */
export const scrapReturnedUnit = defineServiceFn({
  input: returnLineInput,
  permission: Permissions.Sales.Returns.Edit,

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

/**
 * Replace the unit of a Return for Warranty line at no charge.
 *
 * @remarks
 * For a unit its service job found not repairable: the job must be Completed
 * with Repairable set to no. Adds a line at unit price 0 that names this RMA
 * line to the RMA's replacement order while it is Draft, else creates a new
 * Draft order. When the replacement ships, its cost goes to warranty expense.
 * The old unit is then scrapped (`scrapReturnedUnit`). Returns the sales
 * order.
 *
 * @mcp
 */
export const replaceReturnedUnit = defineServiceFn({
  input: returnLineInput,
  permission: Permissions.all(
    Permissions.Sales.Returns.Edit,
    Permissions.Sales.SalesOrders.Create
  ),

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
      return new InternalError({
        message: "Failed to load the return line",
        cause: line.error ?? job.error
      });
    }
    if (!line.data || line.data.salesReturnOrderId !== salesReturnOrderId) {
      return new NotFoundError({
        message: "This line does not belong to this return order"
      });
    }
    if (line.data.returnType !== "Return for Warranty") {
      return new RuleError({
        message: "Only a Return for Warranty line is replaced at no charge"
      });
    }
    if (job.data?.status !== "Completed" || job.data.repairable !== false) {
      return new RuleError({
        message:
          "Complete the service job as not repairable before replacing the unit"
      });
    }

    const replacement = await service.createReplacementSalesOrder(client, {
      salesReturnOrderId,
      companyId: ctx.company.id,
      companyGroupId: ctx.company.groupId,
      userId: ctx.auditUserId,
      lineIds: [lineId]
    });
    if (replacement.error || !replacement.data) {
      return new RuleError({
        message:
          replacement.error?.message ?? "Failed to create the replacement"
      });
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

/**
 * Change a Return for Warranty line to Return for Service, denying the warranty.
 *
 * @remarks
 * Runs `post-service-job` `set-coverage` on the line's service job: the job
 * becomes Billable, and the cost of the parts already issued moves from
 * warranty expense to the cost of service in one journal. Then the line
 * becomes Return for Service. Refused before the unit is received (change
 * the line's return type instead) and once the job is Completed.
 *
 * @mcp
 */
export const changeReturnLineToService = defineServiceFn({
  input: returnLineInput,
  permission: Permissions.all(
    Permissions.Sales.Returns.Edit,
    Permissions.Service.Jobs.Edit
  ),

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
    if (isServiceError(job)) return job;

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
      return new RuleError({
        message: getErrorMessage(
          coverage.error,
          "Failed to change the job's coverage"
        )
      });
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
/**
 * Copy an item's method onto a quote line.
 *
 * @remarks
 * The parts chosen in `parts` replace the line's method (with a
 * configuration, the item's configured method), then the line's quantities
 * are repriced from it.
 *
 * @mcp
 */
export const copyItemMethodToQuoteLine = defineServiceFn({
  input: z.object({
    quoteId: z.string().min(1),
    quoteLineId: z.string().min(1),
    itemId: z.string(),
    parts: methodParts.default(methodParts.parse({})),
    configuration: z.record(z.string(), z.unknown()).optional()
  }),
  permission: Permissions.Sales.Quotes.Edit,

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
      return new InternalError({
        message: "Failed to get quote line method",
        cause: method.error
      });
    }
    const priced = await service.repriceQuoteLine(ctx, {
      quoteId,
      quoteLineId
    });
    if (priced?.error) {
      return new InternalError({
        message: "Failed to recalculate quote line prices"
      });
    }
    return { quoteLineId };
  }
});

/**
 * Copy another quote line's method onto a quote line.
 *
 * @remarks
 * `sourceId` and `targetId` are both `quoteId:quoteLineId`. The parts chosen
 * in `parts` are copied, then the target line is repriced with its pricing
 * rules and configuration prices on top of the copied cost.
 *
 * @mcp
 */
export const copyQuoteLineMethod = defineServiceFn({
  input: z.object({
    sourceId: z.string(),
    targetId: z.string(),
    parts: methodParts.default(methodParts.parse({}))
  }),
  permission: Permissions.Sales.Quotes.Edit,

  async run(ctx, { sourceId, targetId, parts }) {
    const [quoteId, quoteLineId] = targetId.split(":");
    if (!quoteId || !quoteLineId) {
      return new ValidationError({
        message: "targetId must be quoteId:quoteLineId"
      });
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
      return new InternalError({
        message: "Failed to copy quote line",
        cause: copied.error
      });
    }
    const priced = await service.repriceQuoteLine(ctx, {
      quoteId,
      quoteLineId
    });
    if (priced?.error) {
      return new InternalError({
        message: "Failed to recalculate quote line prices"
      });
    }
    return { quoteLineId };
  }
});

/**
 * Copy an item's method onto a quote material's make method.
 *
 * @remarks
 * `targetId` is the material's make method. The parts chosen in `parts`
 * replace it (with a configuration, the item's configured method).
 *
 * @mcp
 */
export const copyItemMethodToQuoteMaterial = defineServiceFn({
  input: z.object({
    sourceId: z.string(),
    targetId: z.string(),
    parts: methodParts.default(methodParts.parse({})),
    configuration: z.record(z.string(), z.unknown()).optional()
  }),
  permission: Permissions.Sales.Quotes.Edit,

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
      return new InternalError({
        message: "Failed to insert quote material make method",
        cause: method.error
      });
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

/**
 * Add a material to a quote line's method.
 *
 * @remarks
 * The line, its make method and the operation it is issued to must be this
 * company's and the line's. A Make to Order material gets the item's method
 * (when that fails the material is kept and `warning` says so). Then the
 * line is repriced.
 *
 * @mcp
 */
export const createQuoteMaterial = defineServiceFn({
  input: quoteMaterialInput.extend({ id: z.string().min(1).optional() }),
  permission: Permissions.Sales.Quotes.Create,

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
      return new InternalError({
        message: "Failed to insert quote material",
        cause: inserted.error
      });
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
        return new InternalError({
          message: "Failed to get material make method",
          cause: withMethod.error
        });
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

/**
 * Change a material on a quote line's method.
 *
 * @remarks
 * The material, its line and the operation it is issued to must be this
 * company's and the line's. A material never moves to another line. Then the
 * line is repriced.
 *
 * @mcp
 */
export const updateQuoteMaterial = defineServiceFn({
  input: quoteMaterialInput,
  permission: Permissions.Sales.Quotes.Create,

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
      return new InternalError({
        message: "Failed to update quote material",
        cause: updated.error
      });
    }
    await service.repriceQuoteLine(ctx, { quoteId, quoteLineId });
    return { id: updated.data.id, methodType: updated.data.methodType };
  }
});

/**
 * Delete a material of a quote line's method, then reprice the line.
 *
 * @remarks
 * Deletes the material with `id`. Refused when the line is not on the
 * quote or the material is not on the line.
 *
 * @mcp destructive
 */
export const deleteQuoteMaterialAndReprice = defineServiceFn({
  input: z.object({
    quoteId: z.string(),
    quoteLineId: z.string(),
    id: z.string()
  }),
  permission: Permissions.Sales.Quotes.Full,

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
      return new InternalError({
        message: "Failed to delete quote material",
        cause: deleted.error
      });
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
  permission: Permissions.Sales.Quotes.Full,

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
      return new InternalError({
        message: "Failed to delete quote materials",
        cause: deleted.error
      });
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

/**
 * Add an operation to a quote line's method, then reprice the line.
 *
 * @remarks
 * The line and its make method must be this company's and the line's. Times,
 * units and rates left out are filled as the bill of process form fills them:
 * from the work center, else the process's default standard factor and the
 * average of its active work centers, with times 0; an outside operation's
 * minimum cost and lead time come from its supplier process.
 *
 * @mcp
 */
export const createQuoteOperation = defineServiceFn({
  input: newQuoteOperationInput,
  permission: Permissions.Sales.Quotes.Create,

  async run(ctx, { customFields, ...input }) {
    const operation = await withOperationStandards(ctx, input);
    if (isServiceError(operation)) return operation;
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
    if (isServiceError(row)) return row;
    if (!row)
      return new InternalError({
        message: "Failed to insert quote operation"
      });
    await service.repriceQuoteLine(ctx, { quoteId, quoteLineId });
    return { id: row.id };
  }
});

/**
 * Change an operation on a quote line's method, then reprice the line.
 *
 * @remarks
 * A field left out keeps its value.
 *
 * @mcp
 */
export const updateQuoteOperation = defineServiceFn({
  input: quoteOperationInput,
  permission: Permissions.Sales.Quotes.Create,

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
      return new InternalError({
        message: "Failed to update quote operation",
        cause: updated.error
      });
    }
    await service.repriceQuoteLine(ctx, { quoteId, quoteLineId });
    return { id: updated.data.id };
  }
});

/**
 * Set the work instruction of a quote operation.
 *
 * @remarks
 * Replaces the operation's work instruction; the rest of the operation and
 * the line's price are unchanged.
 *
 * @param id - The quote operation's id.
 * @param text - The work instruction as Markdown: headings, **bold**,
 *   _italic_, lists, links, quotes and code. `@[RW-010]` links the part with
 *   that number, as typing `@` in the editor does; `@[ST-050.B]` names a
 *   revision. An unknown number, or a bare number with several revisions, is
 *   refused. Empty text clears it.
 *
 * @mcp
 */
export const setQuoteOperationWorkInstruction = defineServiceFn({
  input: z.object({ id: z.string().min(1), text: z.string() }),
  permission: Permissions.Sales.Quotes.Edit,

  async run(ctx, { id, text }) {
    return setOperationWorkInstruction(ctx, "quoteOperation", id, text);
  }
});

/**
 * Delete an operation of a quote line's method, then reprice the line.
 *
 * @remarks
 * Deletes the operation with `id`, then reprices its line. Fails when no
 * operation has that id.
 *
 * @mcp destructive
 */
export const deleteQuoteOperationAndReprice = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Sales.Quotes.Full,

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
      return new InternalError({
        message: "Failed to delete quote operation",
        cause: deleted.error
      });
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
  permission: Permissions.Sales.Quotes.Full,

  async run(ctx, { ids }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const operations = await client
      .from("quoteOperation")
      .select("quoteId, quoteLineId")
      .in("id", ids)
      .eq("companyId", companyId);
    if (operations.error) {
      return new InternalError({
        message: "Failed to load the quote operations",
        cause: operations.error
      });
    }
    const lines = new Map(
      operations.data.map((op) => [op.quoteLineId, op.quoteId])
    );
    if (lines.size !== 1) {
      return new ValidationError({
        message: "The operations must belong to one quote line"
      });
    }
    const [[quoteLineId, quoteId]] = lines;

    const deleted = await client
      .from("quoteOperation")
      .delete()
      .in("id", ids)
      .eq("quoteLineId", quoteLineId)
      .eq("companyId", companyId);
    if (deleted.error) {
      return new InternalError({
        message: "Failed to delete quote operations",
        cause: deleted.error
      });
    }
    await service.repriceQuoteLine(ctx, { quoteId, quoteLineId });
    return { ids };
  }
});

// --- Contracts --------------------------------------------------------------
/**
 * Create a Draft contract.
 *
 * @remarks
 * The contract type, when not sent, is suggested from the customer's other
 * contracts. The bill-to, invoice contact and address, ship-to and payment
 * terms the input leaves out come from the customer's invoicing and shipping
 * defaults. The exchange rate is today's for the currency. The contract is
 * then set up from its products step.
 *
 * @mcp
 */
export const createContract = defineServiceFn({
  input: customerContractValidator.safeExtend({
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.ServiceContracts.Create,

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

    // Suggested from the customer's previous contracts, and
    // editable afterwards. A type the input set is kept.
    let contractType = data.contractType;
    if (!contractType) {
      const previous = await service.getCustomerContractStatuses(
        client,
        companyId,
        data.customerId
      );
      if (previous.error) {
        return new InternalError({
          message: "Failed to read the customer's contracts",
          cause: previous.error
        });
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
      return new InternalError({
        message: "Failed to get the next contract number",
        cause: sequence.error
      });
    }
    // Looked up, never assumed 1.
    const exchangeRate = await getExchangeRate(
      client,
      companyId,
      data.currencyCode
    );
    if (exchangeRate.error || !exchangeRate.data) {
      return new InternalError({
        message: "Failed to get the exchange rate",
        cause: exchangeRate.error
      });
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
      return new InternalError({
        message: "Failed to create contract",
        cause: contract.error
      });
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
    const created = await Result.tryPromise({
      try: async () =>
        service.createContractFromSalesOrder(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          asOf: await service.companyToday(ctx),
          input
        }),
      catch: (error) => error
    });
    if (created.isErr()) {
      return new RuleError({
        message: getErrorMessage(created.error, "Failed to create contract"),
        cause: created.error
      });
    }
    return { id: created.value };
  }
});

/**
 * Save a Draft contract's terms from its setup.
 *
 * @remarks
 * Refused once the contract is not a Draft. A new customer brings its own
 * bill-to, invoice contact and address, ship-to and payment terms; a new
 * currency brings today's exchange rate. Custom fields the input leaves out
 * are kept.
 *
 * @mcp
 */
export const updateContractTerms = defineServiceFn({
  input: customerContractValidator.safeExtend({
    id: z.string(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.ServiceContracts.Edit,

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
      return new NotFoundError({
        message: "Contract not found",
        cause: current.error
      });
    }

    const invoicing = await service.contractCustomerChange(client, companyId, {
      from: current.data.customerId,
      to: data.customerId
    });

    let exchangeRate: number | undefined;
    if (data.currencyCode !== current.data.currencyCode) {
      const rate = await getExchangeRate(client, companyId, data.currencyCode);
      if (rate.error || !rate.data) {
        return new InternalError({
          message: "Failed to get the exchange rate",
          cause: rate.error
        });
      }
      exchangeRate = Number(rate.data);
    }

    // Refuses a contract that is no longer a Draft.
    const update = await service.updateContract(client, {
      ...data,
      ...(invoicing ?? {}),
      ...(exchangeRate !== undefined ? { exchangeRate } : {}),
      id,
      companyId,
      updatedBy: ctx.auditUserId,
      ...(customFields &&
        Object.keys(customFields).length > 0 && { customFields })
    });
    if (update.error) {
      return new RuleError({
        message: update.error.message || "Failed to update contract",
        cause: update.error
      });
    }
    return { id };
  }
});

/**
 * Set one term of a contract.
 *
 * @remarks
 * A Draft's terms are checked as a whole (an end date on or after the start,
 * a custom duration needs an end date), so the stored terms are read, the
 * one field is swapped in and the whole set is validated and saved. A new
 * customer brings its own invoicing defaults; a new bill-to clears the
 * invoice contact and address; an end date makes the term custom; a new
 * currency brings today's rate. `notes` is plain text. An Active contract
 * changes its terms with Amend: only its notes are set here.
 *
 * @mcp
 */
export const setContractTerm = defineServiceFn({
  input: z.object({
    id: z.string(),
    field: z.enum(contractTermFields),
    value: z.string().nullish()
  }),
  permission: Permissions.Sales.ServiceContracts.Edit,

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
      return new NotFoundError({ message: "Contract not found" });
    }
    const contract = current.data;
    // Notes are a plain textarea read back with `TiptapText(…).toString()`,
    // so they are stored as typed: Markdown would not survive the round trip.
    const notesDoc = value
      ? TiptapText(value, { format: "text" }).toDocument()
      : null;

    if (contract.status !== "Draft") {
      if (field !== "notes") {
        return new RuleError({
          message: "Only a Draft contract's terms can be edited — use Amend"
        });
      }
      // Notes are not a term: they stay editable after Confirm.
      const update = await service.updateContractNotes(client, {
        id,
        companyId,
        notes: notesDoc,
        updatedBy: userId
      });
      if (update.error) {
        return new RuleError({
          message: update.error.message || "Failed to update notes",
          cause: update.error
        });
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
        return new InternalError({
          message: "Failed to get the exchange rate",
          cause: rate.error
        });
      }
      merged.append("exchangeRate", String(rate.data));
    }

    const validation = await validator(customerContractValidator).validate(
      merged
    );
    if (validation.error) {
      return new ValidationError({
        message:
          Object.values(validation.error.fieldErrors)[0] ??
          "These terms are not valid"
      });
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
      companyId,
      updatedBy: userId
    });
    if (update.error) {
      logger.error("contract term update failed", {
        companyId,
        id,
        field,
        error: update.error
      });
      return new RuleError({
        message: update.error.message || "Failed to update contract",
        cause: update.error
      });
    }
    return { id };
  }
});

/**
 * Set a contract's type, also while it is Active.
 *
 * @remarks
 * Stays editable while the contract is Active.
 *
 * @mcp
 */
export const setContractType = defineServiceFn({
  input: z.object({
    id: z.string(),
    contractType: z.enum(customerContractTypes)
  }),
  permission: Permissions.Sales.ServiceContracts.Edit,

  async run(ctx, { id, contractType }) {
    const update = await service.updateContractType(ctx.asCaller.supabase, {
      id,
      companyId: ctx.company.id,
      contractType,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return new RuleError({
        message: update.error.message || "Failed to update contract type",
        cause: update.error
      });
    }
    return { id };
  }
});

/**
 * Set how a contract's invoices are posted and sent.
 *
 * @remarks
 * Null is the company's setting. Stripe needs Stripe connected. On a
 * confirmed contract, a mode that posts (anything but Draft Only, the
 * company's setting included) needs the invoicing create permission as well,
 * as confirming does. Post and Email needs an invoice contact email.
 *
 * @mcp
 */
export const setContractInvoiceAutomation = defineServiceFn({
  input: z.object({
    id: z.string(),
    invoiceAutomation: z.enum(inheritableInvoiceAutomations).nullable()
  }),
  permission: Permissions.Sales.ServiceContracts.Edit,

  async run(ctx, { id, invoiceAutomation }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    if (
      invoiceAutomation === "Post and Send via Stripe" &&
      !(await getStripeConnectAccountId(ctx.asSystem.supabase, companyId))
    ) {
      return new RuleError({
        message: "Connect Stripe in Integrations first"
      });
    }

    if (invoiceAutomation !== "Draft Only") {
      const current = await service.getContract(client, id, companyId);
      if (current.error || current.data?.companyId !== companyId) {
        return new NotFoundError({ message: "Contract not found" });
      }
      if (current.data.status !== "Draft") {
        // An unreadable company setting is treated as posting.
        const effective =
          invoiceAutomation ??
          (await getCompanySettings(client, companyId)).data?.invoiceAutomation;
        if (effective !== "Draft Only") {
          const lacking = ctx.lacks(contractAutomationGate);
          if (lacking) return lacking;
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
      return new RuleError({
        message: update.error.message || "Failed to update invoicing",
        cause: update.error
      });
    }
    return { id };
  }
});

/**
 * Confirm a Draft contract.
 *
 * @remarks
 * A contract whose invoices post on their own (any mode but Draft Only)
 * needs the invoicing create permission as well. Under Post and Send via
 * Stripe a billing customer with no Stripe customer is linked first, as
 * `stripeCustomerAction` says. The `post-customer-contract` server function
 * then checks the lines, fixes the invoice schedule and revenue plan and
 * makes the contract Active.
 *
 * @mcp
 */
export const confirmContract = defineServiceFn({
  input: z.object({
    id: z.string(),
    stripeCustomerAction: z.enum(stripeCustomerActions).optional(),
    stripeCustomerId: z.string().optional(),
    stripeContactEmail: z.string().email().optional()
  }),
  permission: Permissions.Sales.ServiceContracts.Edit,

  async run(ctx, { id, stripeCustomerAction, ...stripe }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const contract = await service.getContract(client, id, companyId);
    if (contract.error || contract.data?.companyId !== companyId) {
      return new NotFoundError({
        message: "Contract not found",
        cause: contract.error
      });
    }
    if (contract.data.status !== "Draft") {
      return new ConflictError({
        message: "Only a Draft contract can be confirmed"
      });
    }
    const mode = contract.data.effectiveInvoiceAutomation;
    if (mode !== "Draft Only") {
      const lacking = ctx.lacks(contractAutomationGate);
      if (lacking) return lacking;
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
      const linking = await Result.tryPromise({
        try: () =>
          linkStripeCustomerForBilling({
            serviceRole: ctx.asSystem.supabase,
            db: ctx.asSystem.pg,
            companyId,
            userId: ctx.auditUserId,
            billingCustomerId,
            customerContactId: contract.data.invoiceCustomerContactId,
            action: stripeCustomerAction,
            stripeCustomerId: stripe.stripeCustomerId,
            contactEmail: stripe.stripeContactEmail
          }),
        catch: (error) => error
      });
      if (linking.isErr()) {
        logger.error("Failed to link the Stripe customer", {
          companyId,
          customerContractId: id,
          billingCustomerId,
          error: linking.error
        });
        message = getErrorMessage(
          linking.error,
          "the Stripe customer could not be linked"
        );
      } else if (!linking.value.ok) {
        message = linking.value.message;
      }
      if (message) {
        return new RuleError({
          message: `Contract not confirmed — ${message}`
        });
      }
    }

    const result = await service.postContract(ctx, {
      type: "confirm",
      customerContractId: id,
      asOf: await service.companyToday(ctx)
    });
    if (result.error) {
      return new RuleError({
        message: getErrorMessage(
          result.error,
          "Failed to confirm the contract"
        ),
        cause: result.error
      });
    }
    return { id };
  }
});

const contractAmendment = customerContractAmendmentValidator.extend({
  changes: z
    .array(contractAmendmentChangeValidator)
    .min(1, { message: "Change at least one line" })
});

/**
 * Preview an amendment to an Active contract.
 *
 * @remarks
 * Runs the amendment the way `sales.contract.amend` would and rolls it
 * back: the adjustments, the next two invoices and the suggested contract
 * type.
 *
 * @mcp
 */
export const previewContractAmendment = defineServiceFn({
  input: contractAmendment.omit({ reason: true, contractType: true }),
  permission: Permissions.Sales.ServiceContracts.Edit,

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
      return new RuleError({
        message: getErrorMessage(
          result.error,
          "Failed to preview the amendment"
        ),
        cause: result.error
      });
    }
    return result.data as ContractAmendmentPreview;
  }
});

/**
 * Amend an Active contract.
 *
 * @remarks
 * Changes, adds or ends lines from `amendmentDate`, recorded with its type
 * and reason. The `post-customer-contract` server function owns every guard
 * and re-plans the schedule and revenue from the effective date; its
 * refusal is the message. An added Cost Plus line, or a line moved to
 * Percent Complete revenue, needs the Project Revenue feature.
 *
 * @mcp
 */
export const amendContract = defineServiceFn({
  input: contractAmendment,
  permission: Permissions.Sales.ServiceContracts.Edit,

  async run(ctx, input) {
    const upgrade = await service.projectRevenueRefusal(
      ctx.company.id,
      input.changes.flatMap((change) =>
        change.op === "add"
          ? [change.line]
          : change.op === "change"
            ? [{ revenueMethod: change.revenueMethod }]
            : []
      )
    );
    if (upgrade) return new EntitlementError({ message: upgrade });

    const result = await service.postContract(ctx, {
      type: "amend",
      asOf: await service.companyToday(ctx),
      ...input
    });
    if (result.error) {
      return new RuleError({
        message: getErrorMessage(result.error, "Failed to amend the contract"),
        cause: result.error
      });
    }
    return { id: input.customerContractId };
  }
});

/**
 * Preview cancelling an Active contract.
 *
 * @remarks
 * Runs the cancellation and rolls it back: the credit available for the
 * unused time after `endDate`.
 *
 * @mcp
 */
export const previewContractCancellation = defineServiceFn({
  input: z.object({ customerContractId: z.string(), endDate: z.string() }),
  permission: Permissions.Sales.ServiceContracts.Edit,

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
      return new RuleError({
        message: getErrorMessage(
          result.error,
          "Failed to preview the cancellation"
        ),
        cause: result.error
      });
    }
    const preview = result.data;
    if (
      typeof preview !== "object" ||
      preview === null ||
      !("creditAvailable" in preview) ||
      !("credit" in preview)
    ) {
      return new InternalError({
        message: "Failed to preview the cancellation"
      });
    }
    return preview as ContractCancellationPreview;
  }
});

/**
 * Cancel an Active contract.
 *
 * @remarks
 * Ends it at `endDate`. With `creditUnusedTime` a Draft credit memo is
 * drafted for the unused time, one per tax rate, which needs the invoicing
 * create permission as well; `memoReadableIds` names them (`memoReadableId`
 * the first).
 *
 * @mcp
 */
export const cancelContract = defineServiceFn({
  input: z.object({
    customerContractId: z.string(),
    endDate: z.string(),
    reason: z.string().trim().min(1),
    creditUnusedTime: z.boolean().default(false)
  }),
  permission: Permissions.Sales.ServiceContracts.Edit,

  async run(ctx, input) {
    if (input.creditUnusedTime) {
      const lacking = ctx.lacks(
        Permissions.all(
          Permissions.Sales.ServiceContracts.Edit,
          Permissions.Invoicing.CreditMemos.Create
        )
      );
      if (lacking) return lacking;
    }
    const result = await service.postContract(ctx, {
      type: "cancel",
      asOf: await service.companyToday(ctx),
      ...input
    });
    if (result.error) {
      return new RuleError({
        message: getErrorMessage(result.error, "Failed to cancel the contract"),
        cause: result.error
      });
    }
    const cancelled = result.data as Partial<ContractCancellationResult> | null;
    return {
      id: input.customerContractId,
      memoReadableId: cancelled?.memoReadableId ?? null,
      memoReadableIds: cancelled?.memoReadableIds ?? []
    };
  }
});

/**
 * Revert a contract's cancellation.
 *
 * @remarks
 * Restores the lines, end date and renewal it changed. When the
 * cancellation drafted a credit memo, it is deleted, which needs the
 * invoicing delete permission as well (a failed check for one asks for it).
 *
 * @mcp
 */
export const revertContractCancellation = defineServiceFn({
  input: z.object({ customerContractId: z.string() }),
  permission: Permissions.Sales.ServiceContracts.Edit,

  async run(ctx, { customerContractId }) {
    const memoRows = await ctx.asCaller.supabase
      .from("customerContractInvoiceLine")
      .select("id")
      .eq("customerContractId", customerContractId)
      .eq("companyId", ctx.company.id)
      .not("memoId", "is", null)
      .limit(1);
    if (memoRows.error || memoRows.data.length > 0) {
      const lacking = ctx.lacks(
        Permissions.all(
          Permissions.Sales.ServiceContracts.Edit,
          Permissions.Invoicing.CreditMemos.Full
        )
      );
      if (lacking) return lacking;
    }

    const result = await service.postContract(ctx, {
      type: "revert-cancellation",
      customerContractId,
      asOf: await service.companyToday(ctx)
    });
    if (result.error) {
      return new RuleError({
        message: getErrorMessage(
          result.error,
          "Failed to revert the cancellation"
        ),
        cause: result.error
      });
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

/**
 * Create a Draft rental agreement.
 *
 * @remarks
 * Takes the next agreement number. With `fixedAssetId` (the fleet's Rent)
 * the unit is added at its monthly rate on file; when that fails the
 * agreement is kept and `warning` says so. `customerContactId` is the
 * primary contact and `contacts` the others. The agreement
 * is then set up from its units step.
 *
 * Without `taxCodeId` the rent lines take the customer's or the rental
 * site's code on the start date; with no code `taxPercent` stands. An empty
 * `taxCodeId` keeps `taxPercent` with no code.
 *
 * @param taxCodeId - The rent lines' tax code. Omit for the customer's or
 * the rental site's; empty for none.
 *
 * @mcp
 */
export const createRentalAgreement = defineServiceFn({
  input: rentalAgreementInput.safeExtend({
    fixedAssetId: z.string().optional(),
    taxCodeId: z.string().optional()
  }),
  permission: Permissions.Sales.RentalAgreements.Create,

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
    if (tax.error !== null) return new ValidationError({ message: tax.error });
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
        return new RuleError({
          message: checked.error.message,
          cause: checked.error
        });
      }
    }

    const sequence = await getNextSequenceNumber(
      client,
      "rentalAgreement",
      companyId
    );
    if (sequence.error || !sequence.data) {
      return new InternalError({
        message: "Failed to get the next rental agreement number",
        cause: sequence.error
      });
    }
    const agreement = await service.insertRentalAgreement(client, {
      ...data,
      rentalAgreementId: sequence.data,
      companyId,
      createdBy: ctx.auditUserId,
      customFields
    });
    if (agreement.error || !agreement.data) {
      return new InternalError({
        message: "Failed to create rental agreement",
        cause: agreement.error
      });
    }
    const id = agreement.data.id;
    // The agreement is kept when what follows fails; each failure says so.
    const warnings: string[] = [];

    if (primaryId || contacts?.length) {
      const saving = await Result.tryPromise({
        try: () =>
          service.saveRentalAgreementContacts(ctx.asSystem.pg, {
            rentalAgreementId: id,
            primaryId: primaryId ?? null,
            contacts: contacts ?? [],
            companyId,
            userId: ctx.auditUserId
          }),
        catch: (error) => error
      });
      const saved = saving.isOk()
        ? saving.value
        : { data: null, error: saving.error };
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

const rentalBooleanTerms = new Set<string>([
  "ownershipTransfers",
  "specializedAsset",
  "purchaseOptionReasonablyCertain"
]);

// Read when each invoice is drafted (the Rental Site is its ship-to), so
// changing them on an Active agreement changes only the invoices not drafted
// yet.
const rentalActiveTerms = [
  "paymentTermId",
  "customerReference",
  "taxPercent",
  "taxCodeId",
  "customerLocationId"
] as const;

/**
 * Set one term of a rental agreement.
 *
 * @remarks
 * A Draft agreement takes any term. An Active one takes only the payment
 * terms, the customer PO, the tax code, the tax percent and the Rental Site: they apply to the
 * invoices drafted from then on, and invoices already drafted keep theirs.
 * The Rental Site must be a location of the agreement's customer. The terms are checked as a whole (an end date after the start, a purchase
 * option reasonably certain needs an end date), so the stored terms are
 * read, the one field is swapped in and the whole set is validated and
 * saved. A new customer clears the site and the contacts; a new currency
 * brings today's rate. While a tax code is set, the rent lines' percent is
 * the code's rate on the start date (picking the code, editing the percent
 * or moving the start date); clearing it keeps the percent. The yes/no terms take `true` or
 * `on`. Contacts are set with `setRentalAgreementContacts`.
 *
 * @mcp
 */
export const setRentalAgreementTerm = defineServiceFn({
  input: z.object({
    id: z.string(),
    field: z.enum(rentalTermFields),
    value: z.string().nullish()
  }),
  permission: Permissions.Sales.RentalAgreements.Edit,

  async run(ctx, { id, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const agreement = await service.ownRentalAgreement(ctx, id);
    if (agreement instanceof Error) return agreement;
    const activeTerm =
      agreement.status === "Active"
        ? rentalActiveTerms.find((term) => term === field)
        : undefined;
    if (agreement.status !== "Draft" && !activeTerm) {
      return new RuleError({
        message:
          agreement.status === "Active"
            ? "Only the payment terms, customer PO, tax and Rental Site of an Active rental agreement can be changed"
            : "Only a Draft rental agreement's terms can be edited"
      });
    }

    const terms: Record<
      (typeof rentalTermFields)[number] | "customerContactId",
      unknown
    > = {
      customerId: agreement.customerId,
      customerReference: agreement.customerReference,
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
        return new InternalError({
          message: "Failed to read the tax code",
          cause: codes.error
        });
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
      if (tax.error !== null)
        return new ValidationError({ message: tax.error });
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
        return new InternalError({
          message: "Failed to get the exchange rate",
          cause: rate.error
        });
      }
      merged.append("exchangeRate", String(rate.data));
    }

    const validation = await validator(rentalAgreementValidator).validate(
      merged
    );
    if (validation.error) {
      return new ValidationError({
        message:
          Object.values(validation.error.fieldErrors)[0] ??
          "These terms are not valid"
      });
    }
    const {
      id: _id,
      rentalAgreementId: _rentalAgreementId,
      ...data
    } = validation.data;

    // A tax code, its rate, the payment terms, the PO and the Rental Site are read
    // when each invoice is drafted; an Active agreement writes only those.
    const activeTermUpdate = (term: (typeof rentalActiveTerms)[number]) => {
      switch (term) {
        case "paymentTermId":
          return { paymentTermId: data.paymentTermId ?? null };
        case "customerReference":
          return { customerReference: data.customerReference ?? null };
        case "customerLocationId":
          return { customerLocationId: data.customerLocationId ?? null };
        case "taxPercent":
        case "taxCodeId":
          return {
            taxPercent: data.taxPercent,
            taxCodeId: (terms.taxCodeId as string | null) ?? null
          };
      }
    };
    const update = activeTerm
      ? await service.updateRentalAgreementInvoiceTerms(client, {
          id,
          companyId,
          updatedBy: ctx.auditUserId,
          customerId: agreement.customerId ?? "",
          terms: activeTermUpdate(activeTerm)
        })
      : await service.updateRentalAgreement(client, {
          ...data,
          // Stated, so clearing the code (an empty value) writes null.
          taxCodeId: (terms.taxCodeId as string | null) ?? null,
          id,
          companyId,
          updatedBy: ctx.auditUserId
        });
    if (update.error) {
      logger.error("rental agreement term update failed", {
        companyId,
        id,
        field,
        error: update.error
      });
      return new RuleError({
        message: update.error.message || "Failed to update rental agreement",
        cause: update.error
      });
    }
    return { id };
  }
});

/**
 * Set how a rental agreement's invoices are posted and sent.
 *
 * @remarks
 * Null is the company's setting. Stays editable while the agreement is
 * Active. Stripe needs Stripe connected; Post and Email needs a contact
 * email. Manual: the daily run creates no invoice for the agreement; bill it
 * with invoiceRentalAgreementPeriods.
 *
 * @mcp
 */
export const setRentalInvoiceAutomation = defineServiceFn({
  input: z.object({
    id: z.string(),
    invoiceAutomation: z.enum(invoiceAutomations).nullable()
  }),
  permission: Permissions.Sales.RentalAgreements.Edit,

  async run(ctx, { id, invoiceAutomation }) {
    if (
      invoiceAutomation === "Post and Send via Stripe" &&
      !(await getStripeConnectAccountId(ctx.asSystem.supabase, ctx.company.id))
    ) {
      return new RuleError({
        message: "Connect Stripe in Integrations first"
      });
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
      return new RuleError({
        message: update.error.message || "Failed to update invoicing",
        cause: update.error
      });
    }
    return { id };
  }
});

/**
 * Set a rental agreement's contacts.
 *
 * @remarks
 * The primary contact and the other contacts become exactly what is given.
 * The primary contact is on every invoice drafted from now on and is the
 * one emailed; drafted invoices keep theirs. Every contact must belong to the
 * agreement's customer. A new primary contact needs an email while invoices
 * are posted and emailed. Works on a Draft or Active agreement.
 *
 * @param primaryId - The primary contact; null for none.
 * @param contacts - The other contacts, each with an optional role (for example Site or Ordered by, at most 50 characters).
 *
 * @mcp
 */
export const setRentalAgreementContacts = defineServiceFn({
  input: z.object({
    rentalAgreementId: z.string(),
    primaryId: z.string().nullable(),
    contacts: z.array(rentalAgreementContactRowValidator).max(100)
  }),
  permission: Permissions.Sales.RentalAgreements.Edit,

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

/**
 * Activate a Draft rental agreement.
 *
 * @remarks
 * Needs at least one unit. The `post-rental-agreement` server function then
 * checks every unit, classifies each line (rental or sale), books a sale's
 * commencement and cuts the first billing periods, in one transaction; its
 * refusal is the message.
 *
 * @mcp
 */
export const activateRentalAgreement = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Sales.RentalAgreements.Edit,

  async run(ctx, { id }) {
    const agreement = await service.ownRentalAgreement(ctx, id);
    if (agreement instanceof Error) return agreement;
    if (agreement.status !== "Draft") {
      return new ConflictError({
        message: "Only a Draft rental agreement can be activated"
      });
    }
    if (!agreement.lineCount) {
      return new RuleError({ message: "Add a unit before activating" });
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
      return new RuleError({
        message: getErrorMessage(
          result.error,
          "Failed to activate rental agreement"
        ),
        cause: result.error
      });
    }
    return { id };
  }
});

/**
 * Close or cancel a rental agreement.
 *
 * @remarks
 * Close needs every unit back and every period and charge invoiced, and no
 * open rental shipment or receipt. Cancel needs an Active agreement with
 * nothing on rent, sold, invoiced or recognized, and deletes the Pending
 * lines; a Draft is deleted instead (sales_deleteRentalAgreement). The
 * `post-rental-agreement` server function owns the checks; its refusal is
 * the message.
 *
 * @mcp
 */
export const setRentalAgreementStatus = defineServiceFn({
  input: z.object({ id: z.string(), intent: z.enum(["close", "cancel"]) }),
  permission: Permissions.Sales.RentalAgreements.Edit,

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
      return new RuleError({
        message: getErrorMessage(
          result.error,
          intent === "close"
            ? "Failed to close rental agreement"
            : "Failed to cancel rental agreement"
        ),
        cause: result.error
      });
    }
    return { id, intent };
  }
});

/**
 * Release a Pending unit that never left the yard.
 *
 * @remarks
 * Its billing stops at `returnedAt` and the line is Returned. Refused for a
 * future date, a line that is not Pending, a unit treated as a sale, and a
 * unit on an open rental shipment or receipt.
 *
 * @mcp
 */
export const releaseRentalUnit = defineServiceFn({
  input: z.object({
    rentalAgreementId: z.string(),
    rentalAgreementLineId: z.string(),
    returnedAt: z.string().min(1)
  }),
  permission: Permissions.Sales.RentalAgreements.Edit,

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
      return new RuleError({
        message: getErrorMessage(result.error, "Failed to release the unit"),
        cause: result.error
      });
    }
    return { rentalAgreementLineId: input.rentalAgreementLineId };
  }
});

/**
 * Put a rental unit on a shipment to deliver it.
 *
 * @remarks
 * Adds the unit to the agreement's Draft rental shipment (or creates one);
 * the shipment is posted from inventory. Only on an Active agreement.
 *
 * @mcp
 */
export const deliverRentalUnit = defineServiceFn({
  input: z.object({
    rentalAgreementId: z.string(),
    rentalAgreementLineId: z.string()
  }),
  permission: Permissions.all(
    Permissions.Sales.RentalAgreements.Edit,
    Permissions.Inventory.Shipments.Create
  ),

  async run(ctx, input) {
    const result = await invokeCreate(
      {
        db: ctx.asSystem.pg,
        companyId: ctx.company.id,
        companyGroupId: ctx.company.groupId,
        userId: ctx.auditUserId
      },
      { type: "shipmentFromRentalAgreement", ...input }
    );
    if (result.error || !result.data) {
      return new RuleError({
        message: getErrorMessage(result.error, "Failed to create the shipment"),
        cause: result.error
      });
    }
    return { shipmentId: result.data.id };
  }
});

/**
 * Deliver a part CLIN.
 *
 * @remarks
 * Opens the contract's Draft delivery with this line on it, or makes one:
 * the line at what its jobs completed and it has not
 * delivered yet. The part moves no stock; its job consumed it to the
 * project.
 *
 * @mcp
 */
export const deliverContractLine = defineServiceFn({
  input: z.object({
    customerContractId: z.string(),
    customerContractLineId: z.string()
  }),
  permission: Permissions.all(
    Permissions.Sales.ServiceContracts.Edit,
    Permissions.Inventory.Shipments.Create
  ),

  async run(ctx, input) {
    const result = await invokeCreate(
      {
        db: ctx.asSystem.pg,
        companyId: ctx.company.id,
        companyGroupId: ctx.company.groupId,
        userId: ctx.auditUserId
      },
      { type: "shipmentFromCustomerContract", ...input }
    );
    if (result.error || !result.data) {
      return new RuleError({
        message: getErrorMessage(result.error, "Failed to create the delivery"),
        cause: result.error
      });
    }
    return { shipmentId: result.data.id };
  }
});

/**
 * Put a rental unit on a receipt to return it.
 *
 * @remarks
 * Adds the unit to the agreement's Draft rental receipt (or creates one);
 * the receipt is posted from inventory. Only on an Active agreement.
 *
 * @mcp
 */
export const returnRentalUnit = defineServiceFn({
  input: z.object({
    rentalAgreementId: z.string(),
    rentalAgreementLineId: z.string()
  }),
  permission: Permissions.all(
    Permissions.Sales.RentalAgreements.Edit,
    Permissions.Inventory.Receipts.Create
  ),

  async run(ctx, input) {
    const result = await invokeCreate(
      {
        db: ctx.asSystem.pg,
        companyId: ctx.company.id,
        companyGroupId: ctx.company.groupId,
        userId: ctx.auditUserId
      },
      { type: "receiptFromRentalAgreement", ...input }
    );
    if (result.error || !result.data) {
      return new RuleError({
        message: getErrorMessage(result.error, "Failed to create the receipt"),
        cause: result.error
      });
    }
    return { receiptId: result.data.id };
  }
});

/**
 * Override how a Draft rental agreement's unit is accounted for.
 *
 * @remarks
 * Rental or Sale, with a reason, while the agreement is Draft (activation
 * fixes the treatment). Read and written with the service role, since an
 * accountant may not see sales; an audit entry is written best-effort.
 *
 * @mcp
 */
export const classifyRentalUnit = defineServiceFn({
  input: rentalAgreementLineClassificationValidator.extend({
    rentalAgreementId: z.string(),
    rentalAgreementLineId: z.string()
  }),
  permission: Permissions.Accounting.RevenueRecognition.Edit,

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
      return new NotFoundError({
        message: "This unit does not belong to this rental agreement",
        cause: agreement.error ?? line.error
      });
    }
    if (agreement.data.status !== "Draft")
      return new RuleError({ message: fixed });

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
      return new InternalError({
        message: "Failed to override the classification",
        cause: update.error
      });
    }
    if (!update.data) return new ConflictError({ message: fixed });

    // Best-effort: a failed audit write never undoes the override.
    const previous = line.data;
    const audited = await Result.tryPromise({
      try: () =>
        insertAuditLogEntries(serviceRole, companyId, [
          {
            tableName: "rentalAgreementLine",
            entityType: "rentalAgreement",
            entityId: id,
            recordId: lineId,
            operation: "UPDATE",
            actorId: ctx.auditUserId,
            diff: {
              lessorClassification: {
                old: previous.lessorClassification,
                new: classification
              },
              classificationOverride: {
                old: previous.classificationOverride,
                new: true
              },
              classificationOverrideReason: {
                old: previous.classificationOverrideReason,
                new: reason
              }
            }
          }
        ]),
      catch: (error) => error
    });
    if (audited.isErr()) {
      logger.error("audit write skipped for a classification override", {
        error: audited.error
      });
    }
    return { rentalAgreementLineId: lineId, classification };
  }
});

/**
 * Sell a rental unit to its customer: exercise the purchase option.
 *
 * @remarks
 * Only for a unit treated as a sale, on rent under an Active agreement with
 * a purchase option, once per unit, and not before the end of the term
 * (ending a sale early is a manual journal). Bills the option as a Purchase
 * Option charge dated today and drafts its invoice; posting that invoice
 * transfers the unit. An invoice the automation may post is queued for it.
 *
 * @mcp
 */
export const sellRentalUnit = defineServiceFn({
  input: z.object({
    rentalAgreementId: z.string(),
    rentalAgreementLineId: z.string()
  }),
  permission: Permissions.all(
    Permissions.Sales.RentalAgreements.Edit,
    Permissions.Invoicing.SalesInvoices.Create
  ),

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
      return new NotFoundError({
        message: "This unit does not belong to this rental agreement"
      });
    }

    const amount = agreement.data.purchaseOptionAmount;
    if (
      agreement.data.status !== "Active" ||
      line.data.lessorClassification !== "Sale" ||
      line.data.status !== "On Rent" ||
      !amount
    ) {
      return new RuleError({
        message:
          "Only a unit treated as a sale, on rent under an agreement with a purchase option, can be sold"
      });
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
      return new InternalError({
        message: "Failed to check the purchase option",
        cause: existing.error
      });
    }
    if (existing.data.length > 0) return new ConflictError({ message: billed });

    const today = await service.companyToday(ctx);
    // The schedule and the remaining rent run to the end date.
    const endDate = agreement.data.endDate;
    if (endDate && today < endDate) {
      return new RuleError({
        message: `The purchase option is exercised at the end of the term (${endDate}); ending a rental treated as a sale early is a manual journal`
      });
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
      // A duplicate: a concurrent request billed it first.
      return classify(charge.error)?.kind === "duplicate"
        ? new ConflictError({ message: billed })
        : new InternalError({
            message: "Failed to bill the purchase option",
            cause: charge.error
          });
    }

    const drafted = await Result.tryPromise({
      try: () =>
        service.generateRentalInvoicesNow(ctx.asSystem.pg, {
          companyId,
          asOf: today,
          rentalAgreementId: id,
          userId: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({
          message:
            "The purchase option was billed but its invoice was not drafted",
          cause
        })
    });
    if (drafted.isErr()) return drafted.error;
    const invoices: DraftedRentalInvoice[] = drafted.value.invoices;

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
  permission: Permissions.all(
    Permissions.Sales.RentalAgreements.Edit,
    Permissions.Invoicing.SalesInvoices.Create
  ),

  run: (ctx, input) =>
    service.earlyRentalInvoice(ctx, input, service.previewEarlyRentalInvoice)
});

/**
 * Draft an invoice for the next periods of a rental agreement.
 *
 * @remarks
 * One Draft invoice for the next N periods of each unit and the unbilled
 * charges dated today or earlier. Under an Invoicing mode that posts, the
 * daily run posts and sends it on its first period's due date (`automateOn`),
 * unless its lines need review as the run's own would; a person may post it
 * sooner. Under Draft Only or Manual it stays a draft. A fixed
 * term takes at most the periods left; an open-ended agreement at most 12.
 * A unit treated as a sale is left out: its periods bill on their due dates.
 * N = 0 bills the due charges alone, and only when no period is left.
 * A due early-return credit is drafted on its own Draft credit memo, which
 * needs permission to create credit memos too: without it the call is
 * refused and writes nothing. Periods and charges alone do not need it.
 *
 * @param fromPeriodStart - Required when periods > 0: the first period you expect to bill (YYYY-MM-DD), the earliest periodStart of a Pending, non-adjustment billing period (sales_getRentalBillingPeriods) of a unit not treated as a sale. Omit it or send null for charges alone (periods = 0). When another period would be billed first (an earlier call billed it), the call is refused, so a retry never bills later periods.
 * @param schedule - Default true: under an Invoicing mode that posts, the daily run posts and sends it on its first period's due date. False leaves it a draft a person posts, held so the run never takes it; under Draft Only or Manual it is a draft either way.
 *
 * @mcp
 */
export const invoiceRentalAgreementPeriods = defineServiceFn({
  input: z.object({
    rentalAgreementId: z.string(),
    periods: z.number().int().min(0),
    fromPeriodStart: z.string().nullable().optional(),
    schedule: z.boolean().optional()
  }),
  permission: Permissions.all(
    Permissions.Sales.RentalAgreements.Edit,
    Permissions.Invoicing.SalesInvoices.Create
  ),

  run: (ctx, input) =>
    service.earlyRentalInvoice(ctx, input, (db, args) =>
      service.draftEarlyRentalInvoice(db, {
        ...args,
        creditMemoRefusal: () =>
          ctx.lacks(Permissions.Invoicing.CreditMemos.Create)
      })
    )
});

/**
 * Copy a quote into a new quote or a new revision of it.
 *
 * @param sourceId - The quote to copy.
 * @param targetId - The same quote id for a new revision; empty for a new
 *   quote.
 *
 * @mcp
 */
export const copyQuote = defineServiceFn({
  input: z.looseObject({ sourceId: z.string(), targetId: z.string() }),
  permission: Permissions.Sales.Quotes.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.copyQuote(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).withUser().forUpsert()
      )
    );
  }
});

/**
 * Create a pricing rule.
 *
 * @remarks
 * A Discount or Markup rule adjusts a price by `amount`, a percentage or a
 * fixed sum per `amountType`; a Configuration rule prices configuration
 * options through `configurationPrices`. The rule covers the customers,
 * customer types and items it names, within its quantity range and dates.
 * It is active unless `active` is false. Returns the new rule's `id`.
 *
 * @param itemIds - The items the rule covers.
 * @param customerTypeIds - The customer types the rule covers.
 *
 * @mcp
 */
export const createPricingRule = defineServiceFn({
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
  permission: Permissions.Sales.PricingRules.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createPricingRule(
        ctx.asCaller.supabase,
        ctx.company.id,
        ctx.auditUserId,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Delete a customer.
 *
 * @remarks
 * Deletes the customer with `customerId`. Fails when no customer has that
 * id.
 *
 * @mcp destructive
 */
export const deleteCustomer = defineServiceFn({
  input: z.looseObject({ customerId: z.string() }),
  permission: Permissions.Sales.Customers.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomer(ctx.asCaller.supabase, input.customerId)
    );
  }
});

/**
 * Delete a customer's bank account.
 *
 * @remarks
 * Deletes the account with `id`. Fails when no account has that id.
 *
 * @mcp destructive
 */
export const deleteCustomerBankAccount = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Accounting.BankAccounts.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomerBankAccount(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List a customer's bank accounts, ordered by name.
 *
 * @mcp read
 */
export const getCustomerBankAccounts = defineServiceFn({
  input: z.looseObject({ customerId: z.string() }),
  permission: Permissions.Accounting.BankAccounts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerBankAccounts(
        ctx.asCaller.supabase,
        input.customerId
      )
    );
  }
});

/**
 * Add a bank account to a customer.
 *
 * @param customerId - The customer the account belongs to.
 * @param countryCode - The bank's country code.
 *
 * @mcp
 */
export const createCustomerBankAccount = defineServiceFn({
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
      customFields: customFieldValues.optional(),
      id: z
        .string()
        .describe("Leave out: the new record gets a generated id.")
        .optional()
    })
    .superRefine(checkBankAccount)
    .transform(nullBankCodeOutsideCountry),
  permission: Permissions.Accounting.BankAccounts.Create,
  async run(ctx, input) {
    return await service.upsertCustomerBankAccount(
      ctx.asSystem.pg,
      payload(ctx, input).forCreate()
    );
  }
});

/**
 * Change the customer bank account with `id`.
 *
 * @param customerId - The customer the account belongs to.
 * @param countryCode - The bank's country code.
 *
 * @mcp
 */
export const updateCustomerBankAccount = defineServiceFn({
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
      customFields: customFieldValues.optional(),
      id: z.string().describe("The record to change.")
    })
    .superRefine(checkBankAccount)
    .transform(nullBankCodeOutsideCountry),
  permission: Permissions.Accounting.BankAccounts.Edit,
  async run(ctx, input) {
    return await service.upsertCustomerBankAccount(
      ctx.asSystem.pg,
      payload(ctx, input).forUpdate()
    );
  }
});

/**
 * Delete a contact of a customer.
 *
 * @remarks
 * Deletes the contact record behind the customer contact
 * `customerContactId`, looked up under `customerId`.
 *
 * @mcp destructive
 */
export const deleteCustomerContact = defineServiceFn({
  input: z.looseObject({
    customerId: z.string(),
    customerContactId: z.string()
  }),
  permission: Permissions.Sales.Customers.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomerContact(
        ctx.asCaller.supabase,
        input.customerId,
        input.customerContactId
      )
    );
  }
});

/**
 * Delete a customer location.
 *
 * @remarks
 * Deletes the location's address record, or the location itself when it
 * has no address. Looked up under `customerId`.
 *
 * @mcp destructive
 */
export const deleteCustomerLocation = defineServiceFn({
  input: z.looseObject({
    customerId: z.string(),
    customerLocationId: z.string()
  }),
  permission: Permissions.Sales.Customers.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomerLocation(
        ctx.asCaller.supabase,
        input.customerId,
        input.customerLocationId
      )
    );
  }
});

/**
 * Delete a customer status.
 *
 * @remarks
 * Deletes the status with `customerStatusId`. Fails when no status has
 * that id.
 *
 * @mcp destructive
 */
export const deleteCustomerStatus = defineServiceFn({
  input: z.looseObject({ customerStatusId: z.string() }),
  permission: Permissions.Sales.Statuses.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomerStatus(
        ctx.asCaller.supabase,
        input.customerStatusId
      )
    );
  }
});

/**
 * Delete a customer type.
 *
 * @remarks
 * Deletes the type with `customerTypeId`. Fails when no type has that id.
 *
 * @mcp destructive
 */
export const deleteCustomerType = defineServiceFn({
  input: z.looseObject({ customerTypeId: z.string() }),
  permission: Permissions.Sales.Types.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomerType(
        ctx.asCaller.supabase,
        input.customerTypeId
      )
    );
  }
});

/**
 * Delete a no-quote reason.
 *
 * @remarks
 * Deletes the reason with `noQuoteReasonId`. Fails when no reason has that
 * id.
 *
 * @mcp destructive
 */
export const deleteNoQuoteReason = defineServiceFn({
  input: z.looseObject({ noQuoteReasonId: z.string() }),
  permission: Permissions.Sales.NoQuoteReasons.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteNoQuoteReason(
        ctx.asCaller.supabase,
        input.noQuoteReasonId
      )
    );
  }
});

/**
 * Delete a pricing rule.
 *
 * @remarks
 * Deletes the rule with `pricingRuleId`. Fails when no rule has that id.
 *
 * @mcp destructive
 */
export const deletePricingRule = defineServiceFn({
  input: z.looseObject({ pricingRuleId: z.string() }),
  permission: Permissions.Sales.PricingRules.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deletePricingRule(
        ctx.asCaller.supabase,
        input.pricingRuleId
      )
    );
  }
});

/**
 * Delete a quote.
 *
 * @remarks
 * Deletes the quote with `quoteId`. Fails when no quote has that id.
 *
 * @mcp destructive
 */
export const deleteQuote = defineServiceFn({
  input: z.looseObject({ quoteId: z.string() }),
  permission: Permissions.Sales.Quotes.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteQuote(ctx.asCaller.supabase, input.quoteId)
    );
  }
});

/**
 * Delete a quote line.
 *
 * @remarks
 * Deletes the line with `quoteLineId`. Fails when no line has that id.
 *
 * @mcp destructive
 */
export const deleteQuoteLine = defineServiceFn({
  input: z.looseObject({ quoteLineId: z.string() }),
  permission: Permissions.Sales.Quotes.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteQuoteLine(ctx.asCaller.supabase, input.quoteLineId)
    );
  }
});

/**
 * Delete a step of a quote operation.
 *
 * @remarks
 * Deletes the step with `id`. Fails when no step has that id.
 *
 * @mcp destructive
 */
export const deleteQuoteOperationStep = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Sales.Quotes.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteQuoteOperationStep(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Delete a parameter of a quote operation.
 *
 * @remarks
 * Deletes the parameter with `id`. Fails when no parameter has that id.
 *
 * @mcp destructive
 */
export const deleteQuoteOperationParameter = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Sales.Quotes.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteQuoteOperationParameter(
        ctx.asCaller.supabase,
        input.id
      )
    );
  }
});

/**
 * Delete a tool of a quote operation.
 *
 * @remarks
 * Deletes the tool with `id`. Fails when no tool has that id.
 *
 * @mcp destructive
 */
export const deleteQuoteOperationTool = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Sales.Quotes.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteQuoteOperationTool(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Delete a sales order.
 *
 * @remarks
 * Deletes the order with `salesOrderId`. Fails when no order has that id.
 *
 * @mcp destructive
 */
export const deleteSalesOrder = defineServiceFn({
  input: z.looseObject({ salesOrderId: z.string() }),
  permission: Permissions.Sales.SalesOrders.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSalesOrder(ctx.asCaller.supabase, input.salesOrderId)
    );
  }
});

/**
 * Delete a sales order line.
 *
 * @remarks
 * Deletes the line with `salesOrderLineId`. Fails when no line has that
 * id.
 *
 * @mcp destructive
 */
export const deleteSalesOrderLine = defineServiceFn({
  input: z.looseObject({ salesOrderLineId: z.string() }),
  permission: Permissions.Sales.SalesOrders.Full,
  async run(ctx, input) {
    const deleted = unwrap(
      ctx,
      await service.deleteSalesOrderLine(
        ctx.asCaller.supabase,
        input.salesOrderLineId
      )
    );
    if (isServiceError(deleted)) return deleted;
    // The last delivery of a schedule takes its schedule with it.
    await service.deleteEmptyDeliverySchedules(ctx.asSystem.pg, ctx.company.id);
    return deleted;
  }
});

/**
 * Delete a sales RFQ.
 *
 * @remarks
 * Deletes the RFQ with `salesRfqId`. Fails when no RFQ has that id.
 *
 * @mcp destructive
 */
export const deleteSalesRFQ = defineServiceFn({
  input: z.looseObject({ salesRfqId: z.string() }),
  permission: Permissions.Sales.Rfqs.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSalesRFQ(ctx.asCaller.supabase, input.salesRfqId)
    );
  }
});

/**
 * Delete a sales RFQ line.
 *
 * @remarks
 * Deletes the line with `salesRFQLineId`. Fails when no line has that id.
 *
 * @mcp destructive
 */
export const deleteSalesRFQLine = defineServiceFn({
  input: z.looseObject({ salesRFQLineId: z.string() }),
  permission: Permissions.Sales.Rfqs.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSalesRFQLine(
        ctx.asCaller.supabase,
        input.salesRFQLineId
      )
    );
  }
});

/**
 * Copy a pricing rule as a new rule named "Copy of" and the original name.
 *
 * @remarks
 * Creates the copy from the rule with `id`.
 *
 * @mcp
 */
export const duplicatePricingRule = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Sales.PricingRules.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.duplicatePricingRule(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id,
        ctx.auditUserId
      )
    );
  }
});

/**
 * Get the configuration parameters and groups of a quote line's item.
 *
 * @remarks
 * Both lists are empty when the line is not found.
 *
 * @mcp read
 */
export const getConfigurationParametersByQuoteLineId = defineServiceFn({
  input: z.looseObject({ quoteLineId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return await service.getConfigurationParametersByQuoteLineId(
      ctx.asCaller.supabase,
      input.quoteLineId,
      ctx.company.id
    );
  }
});

/**
 * Get a customer's full record by id.
 *
 * @mcp read
 */
export const getCustomer = defineServiceFn({
  input: z.looseObject({ customerId: z.string() }),
  permission: Permissions.Sales.Customers.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomer(
        ctx.asCaller.supabase,
        input.customerId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a customer contact with the contact's name, email, phones, title and notes.
 *
 * @mcp read
 */
export const getCustomerContact = defineServiceFn({
  input: z.looseObject({ customerContactId: z.string() }),
  permission: Permissions.Sales.Customers.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerContact(
        ctx.asCaller.supabase,
        input.customerContactId,
        ctx.company.id
      )
    );
  }
});

/**
 * List a customer's contacts with their details and whether each has an active user.
 *
 * @mcp read
 */
export const getCustomerContacts = defineServiceFn({
  input: z.looseObject({ customerId: z.string() }),
  permission: tableReadGate("customerContact"),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerContacts(
        ctx.asCaller.supabase,
        input.customerId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get the active price override of a customer for an item, with its quantity breaks.
 *
 * @remarks
 * Data is null when the customer has no active override for the item, or
 * none applies at the quantity and date.
 *
 * @param quantity - The quantity to price; picks the matching quantity
 *   break.
 * @param date - The day the override's dates are checked against
 *   (YYYY-MM-DD). Today when left out.
 *
 * @mcp read
 */
export const getCustomerItemPriceOverride = defineServiceFn({
  input: z.looseObject({
    customerId: z.string(),
    itemId: z.string(),
    quantity: z.number().optional(),
    date: z.string().optional()
  }),
  permission: Permissions.Sales.PriceLists.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerItemPriceOverride(
        ctx.asCaller.supabase,
        input.customerId,
        input.itemId,
        ctx.company.id,
        input.quantity,
        input.date
      )
    );
  }
});

/**
 * Get a customer location with its address and country.
 *
 * @mcp read
 */
export const getCustomerLocation = defineServiceFn({
  input: z.looseObject({ customerLocationId: z.string() }),
  permission: Permissions.Sales.Customers.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerLocation(
        ctx.asCaller.supabase,
        input.customerLocationId,
        ctx.company.id
      )
    );
  }
});

/**
 * List a customer's locations with their addresses.
 *
 * @mcp read
 */
export const getCustomerLocations = defineServiceFn({
  input: z.looseObject({ customerId: z.string() }),
  permission: tableReadGate("customerLocation"),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerLocations(
        ctx.asCaller.supabase,
        input.customerId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a customer's bill-to and payment term defaults.
 *
 * @mcp read
 */
export const getCustomerPayment = defineServiceFn({
  input: z.looseObject({ customerId: z.string() }),
  permission: Permissions.Sales.Customers.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerPayment(
        ctx.asCaller.supabase,
        input.customerId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a customer's ship-to, shipping method and incoterm defaults.
 *
 * @mcp read
 */
export const getCustomerShipping = defineServiceFn({
  input: z.looseObject({ customerId: z.string() }),
  permission: Permissions.Sales.Customers.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerShipping(
        ctx.asCaller.supabase,
        input.customerId,
        ctx.company.id
      )
    );
  }
});

/**
 * Assign a tax code to customers
 *
 * @remarks
 * Sets the tax code (`customerTax.taxCodeId`) of each customer to one active
 * tax code of the company (Customers → Assign Tax Code). New sales lines for
 * these customers default to it, unless a ship-to location has its own.
 *
 * @param ids - The customers to update.
 * @param taxCodeId - An active tax code of the company.
 *
 * @mcp
 */
export const assignCustomerTaxCode = defineServiceFn({
  input: z.object({
    ids: z.array(z.string()),
    taxCodeId: z.string().min(1, { message: "Select a tax code" })
  }),
  permission: Permissions.Sales.Customers.Edit,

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
      return new InternalError({
        message: "Failed to load the tax code",
        cause: taxCode.error
      });
    }
    if (!taxCode.data)
      return new NotFoundError({ message: "Tax code not found" });
    if (customers.error) {
      return new InternalError({
        message: "Failed to load the customers",
        cause: customers.error
      });
    }
    const customerIds = customers.data.map((customer) => customer.id);
    if (customerIds.length === 0) {
      return new NotFoundError({ message: "No customers found" });
    }

    const update = await service.upsertCustomersTaxCode(ctx.asSystem.supabase, {
      companyId,
      userId: ctx.auditUserId,
      customerIds,
      taxCodeId: taxCode.data.id
    });
    if (update.error) {
      return new InternalError({
        message: "Failed to update the customers",
        cause: update.error
      });
    }
    return { ids: customerIds };
  }
});

/**
 * Get a customer's tax settings: tax ids and exemption.
 *
 * @mcp read
 */
export const getCustomerTax = defineServiceFn({
  input: z.looseObject({ customerId: z.string() }),
  permission: Permissions.Sales.Customers.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerTax(
        ctx.asCaller.supabase,
        input.customerId,
        ctx.company.id
      )
    );
  }
});

/**
 * List customers, paged, with a name search.
 *
 * @remarks
 * `search` matches part of the name.
 *
 * @mcp read
 */
export const getCustomers = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Sales.Customers.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getCustomers(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the id and name of every customer, ordered by name.
 *
 * @mcp read
 */
export const getCustomersList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: tableReadGate("customer"),
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCustomersList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get a customer status by id.
 *
 * @mcp read
 */
export const getCustomerStatus = defineServiceFn({
  input: z.looseObject({ customerStatusId: z.string() }),
  permission: Permissions.Sales.Statuses.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerStatus(
        ctx.asCaller.supabase,
        input.customerStatusId
      )
    );
  }
});

/**
 * List customer statuses with their color, paged, with a name search.
 *
 * @mcp read
 */
export const getCustomerStatuses = defineServiceFn({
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
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the id, name and color of every customer status, ordered by name.
 *
 * @mcp read
 */
export const getCustomerStatusesList = defineServiceFn({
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

/**
 * Get a customer type by id.
 *
 * @mcp read
 */
export const getCustomerType = defineServiceFn({
  input: z.looseObject({ customerTypeId: z.string() }),
  permission: Permissions.Sales.Types.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerType(ctx.asCaller.supabase, input.customerTypeId)
    );
  }
});

/**
 * List customer types, paged, with a name search.
 *
 * @mcp read
 */
export const getCustomerTypes = defineServiceFn({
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
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the id and name of every customer type, ordered by name.
 *
 * @mcp read
 */
export const getCustomerTypesList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Sales.Types.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCustomerTypesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List the sales order lines of a customer's orders, paged, with a search.
 *
 * @mcp read
 */
export const getExternalSalesOrderLines = defineServiceFn({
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
  permission: Permissions.Sales.SalesOrders.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getExternalSalesOrderLines(
        ctx.asCaller.supabase,
        input.customerId,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get the CAD model of a quote line's item.
 *
 * @remarks
 * Null when the line is not found.
 *
 * @mcp read
 */
export const getModelByQuoteLineId = defineServiceFn({
  input: z.looseObject({ quoteLineId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return await service.getModelByQuoteLineId(
      ctx.asCaller.supabase,
      input.quoteLineId
    );
  }
});

/**
 * Get a no-quote reason by id.
 *
 * @mcp read
 */
export const getNoQuoteReason = defineServiceFn({
  input: z.looseObject({ noQuoteReasonId: z.string() }),
  permission: Permissions.Sales.NoQuoteReasons.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getNoQuoteReason(
        ctx.asCaller.supabase,
        input.noQuoteReasonId
      )
    );
  }
});

/**
 * List the reasons for not quoting, paged, with a name search.
 *
 * @mcp read
 */
export const getNoQuoteReasons = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Sales.NoQuoteReasons.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getNoQuoteReasons(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get an opportunity with its related RFQs, quotes and sales orders.
 *
 * @remarks
 * Data is null when `opportunityId` is null.
 *
 * @mcp read
 */
export const getOpportunity = defineServiceFn({
  input: z.looseObject({ opportunityId: z.string().nullable() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getOpportunity(ctx.asCaller.supabase, input.opportunityId)
    );
  }
});

/**
 * List the files on an opportunity.
 *
 * @remarks
 * Returns an empty list when the files cannot be listed.
 *
 * @mcp read
 */
export const getOpportunityDocuments = defineServiceFn({
  input: z.looseObject({ opportunityId: z.string() }),
  // Read for an invoice too: a cross-module reader.
  permission: Permissions.some(
    Permissions.Sales.Quotes.View,
    Permissions.Invoicing.SalesInvoices.View
  ),
  async run(ctx, input) {
    return await service.getOpportunityDocuments(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.opportunityId
    );
  }
});

/**
 * List the files on an opportunity line, with the item's own files when `itemId` is given.
 *
 * @mcp read
 */
export const getOpportunityLineDocuments = defineServiceFn({
  input: z.looseObject({
    lineId: z.string(),
    itemId: z.string().nullable().optional()
  }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return await service.getOpportunityLineDocuments(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.lineId,
      input.itemId
    );
  }
});

/**
 * Get a pricing rule by id.
 *
 * @mcp read
 */
export const getPricingRule = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Sales.PricingRules.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPricingRule(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List pricing rules, paged, with a name search.
 *
 * @mcp read
 */
export const getPricingRules = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().optional()
  }),
  permission: Permissions.Sales.PricingRules.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPricingRules(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a quote's full record by id.
 *
 * @mcp read
 */
export const getQuote = defineServiceFn({
  input: z.looseObject({ quoteId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuote(ctx.asCaller.supabase, input.quoteId)
    );
  }
});

/**
 * List quotes, paged, searching the quote and its lines.
 *
 * @remarks
 * Every word of `search` must occur in the quote or one of its lines.
 *
 * @mcp read
 */
export const getQuotes = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getQuotes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the id, quote number and revision of every quote, newest first.
 *
 * @mcp read
 */
export const getQuotesList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getQuotesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get the customer details held on a quote.
 *
 * @mcp read
 */
export const getQuoteCustomerDetails = defineServiceFn({
  input: z.looseObject({ quoteId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteCustomerDetails(
        ctx.asCaller.supabase,
        input.quoteId
      )
    );
  }
});

/**
 * Get a quote line by id, with its item details.
 *
 * @mcp read
 */
export const getQuoteLine = defineServiceFn({
  input: z.looseObject({ quoteLineId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteLine(ctx.asCaller.supabase, input.quoteLineId)
    );
  }
});

/**
 * List a quote's lines with their descriptions and item readable ids.
 *
 * @mcp read
 */
export const getQuoteLinesList = defineServiceFn({
  input: z.looseObject({ quoteId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteLinesList(ctx.asCaller.supabase, input.quoteId)
    );
  }
});

/**
 * Get a quote make method by id, with its item type.
 *
 * @mcp read
 */
export const getQuoteMakeMethod = defineServiceFn({
  input: z.looseObject({ quoteMakeMethodId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteMakeMethod(
        ctx.asCaller.supabase,
        input.quoteMakeMethodId
      )
    );
  }
});

/**
 * Get the top-level make method of a quote line, with its item type.
 *
 * @mcp read
 */
export const getRootQuoteMakeMethod = defineServiceFn({
  input: z.looseObject({ quoteLineId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRootQuoteMakeMethod(
        ctx.asCaller.supabase,
        input.quoteLineId
      )
    );
  }
});

/**
 * Get the make methods of a quote's lines as nested trees.
 *
 * @mcp read
 */
export const getQuoteMethodTrees = defineServiceFn({
  input: z.looseObject({ quoteId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteMethodTrees(ctx.asCaller.supabase, input.quoteId)
    );
  }
});

/**
 * List a quote's lines in sort order, with their item details.
 *
 * @mcp read
 */
export const getQuoteLines = defineServiceFn({
  input: z.looseObject({ quoteId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await utils.getQuoteLines(ctx.asCaller.supabase, input.quoteId)
    );
  }
});

/**
 * Get a quote by the id of its external share link.
 *
 * @mcp read
 */
export const getQuoteByExternalId = defineServiceFn({
  input: z.looseObject({ externalId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteByExternalId(
        ctx.asCaller.supabase,
        input.externalId
      )
    );
  }
});

/**
 * List the quantity-break prices of a quote line.
 *
 * @mcp read
 */
export const getQuoteLinePrices = defineServiceFn({
  input: z.looseObject({ quoteLineId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteLinePrices(ctx.asCaller.supabase, input.quoteLineId)
    );
  }
});

/**
 * List the quantity-break prices of every line on a quote.
 *
 * @mcp read
 */
export const getQuoteLinePricesByQuoteId = defineServiceFn({
  input: z.looseObject({ quoteId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await utils.getQuoteLinePricesByQuoteId(
        ctx.asCaller.supabase,
        input.quoteId
      )
    );
  }
});

/**
 * List the materials of a quote make method in order, with each item's name and tracking.
 *
 * @mcp read
 */
export const getQuoteMaterialsByMethodId = defineServiceFn({
  input: z.looseObject({ quoteMakeMethodId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteMaterialsByMethodId(
        ctx.asCaller.supabase,
        input.quoteMakeMethodId
      )
    );
  }
});

/**
 * List the operations of a quote line.
 *
 * @mcp read
 */
export const getQuoteOperationsByLine = defineServiceFn({
  input: z.looseObject({ quoteLineId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteOperationsByLine(
        ctx.asCaller.supabase,
        input.quoteLineId
      )
    );
  }
});

/**
 * List the operations of a quote make method in order, with their tools, parameters and steps.
 *
 * @mcp read
 */
export const getQuoteOperationsByMethodId = defineServiceFn({
  input: z.looseObject({ quoteMakeMethodId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteOperationsByMethodId(
        ctx.asCaller.supabase,
        input.quoteMakeMethodId
      )
    );
  }
});

/**
 * Get a quote's bill-to and payment term details.
 *
 * @mcp read
 */
export const getQuotePayment = defineServiceFn({
  input: z.looseObject({ quoteId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuotePayment(ctx.asCaller.supabase, input.quoteId)
    );
  }
});

/**
 * Get a quote's shipping details.
 *
 * @mcp read
 */
export const getQuoteShipment = defineServiceFn({
  input: z.looseObject({ quoteId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteShipment(ctx.asCaller.supabase, input.quoteId)
    );
  }
});

/**
 * List what an item sold or was quoted for before: its earlier quote prices and sales order lines, across revisions.
 *
 * @mcp read
 */
export const getRelatedPricesForQuoteLine = defineServiceFn({
  input: z.looseObject({ itemId: z.string(), quoteId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return await service.getRelatedPricesForQuoteLine(
      ctx.asCaller.supabase,
      input.itemId,
      input.quoteId
    );
  }
});

/**
 * List the sales orders, quotes and RFQs assigned to the caller.
 *
 * @remarks
 * Only the document types the caller can view: sales orders, quotes and
 * RFQs.
 *
 * @mcp read
 */
export const getSalesDocumentsAssignedToMe = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.some(
    Permissions.Sales.SalesOrders.View,
    Permissions.Sales.Quotes.View,
    Permissions.Sales.Rfqs.View
  ),
  async run(ctx) {
    const docs = await service.getSalesDocumentsAssignedToMe(
      ctx.asCaller.supabase,
      ctx.auditUserId,
      ctx.company.id
    );
    // RLS reads the whole module, so each type checks its own page.
    const can = {
      salesOrder: ctx.can(Permissions.Sales.SalesOrders.View),
      quote: ctx.can(Permissions.Sales.Quotes.View),
      rfq: ctx.can(Permissions.Sales.Rfqs.View)
    };
    return docs.filter((doc) => can[doc.type as keyof typeof can]);
  }
});

/**
 * Get a sales order's full record by id.
 *
 * @mcp read
 */
export const getSalesOrder = defineServiceFn({
  input: z.looseObject({ salesOrderId: z.string() }),
  permission: Permissions.Sales.SalesOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrder(ctx.asCaller.supabase, input.salesOrderId)
    );
  }
});

/**
 * List the jobs, shipments, invoices and return orders linked to a sales order.
 *
 * @mcp read
 */
export const getSalesOrderRelatedItems = defineServiceFn({
  input: z.looseObject({ salesOrderId: z.string(), opportunityId: z.string() }),
  permission: Permissions.Sales.SalesOrders.View,
  async run(ctx, input) {
    return await service.getSalesOrderRelatedItems(
      ctx.asCaller.supabase,
      input.salesOrderId,
      input.opportunityId
    );
  }
});

/**
 * List sales orders, paged, searching the order and its lines.
 *
 * @remarks
 * Every word of `search` must occur in the order or one of its lines.
 *
 * @mcp read
 */
export const getSalesOrders = defineServiceFn({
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
  permission: Permissions.Sales.SalesOrders.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSalesOrders(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the id and order number of every sales order.
 *
 * @mcp read
 */
export const getSalesOrdersList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Sales.SalesOrders.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getSalesOrdersList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get a sales order's bill-to and payment term details.
 *
 * @mcp read
 */
export const getSalesOrderPayment = defineServiceFn({
  input: z.looseObject({ salesOrderId: z.string() }),
  permission: Permissions.Sales.SalesOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderPayment(
        ctx.asCaller.supabase,
        input.salesOrderId
      )
    );
  }
});

/**
 * Get the company's sales terms text.
 *
 * @mcp read
 */
export const getSalesTerms = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getSalesTerms(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get a sales order's shipping details.
 *
 * @mcp read
 */
export const getSalesOrderShipment = defineServiceFn({
  input: z.looseObject({ salesOrderId: z.string() }),
  permission: Permissions.Sales.SalesOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderShipment(
        ctx.asCaller.supabase,
        input.salesOrderId
      )
    );
  }
});

/**
 * List a sales order's lines in sort order, with their item details.
 *
 * @mcp read
 */
export const getSalesOrderLines = defineServiceFn({
  input: z.looseObject({ salesOrderId: z.string() }),
  permission: Permissions.Sales.SalesOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderLines(
        ctx.asCaller.supabase,
        input.salesOrderId
      )
    );
  }
});

/**
 * List the invoices that bill a sales order, one row per invoice line.
 *
 * @mcp read
 */
export const getSalesOrderInvoiceLines = defineServiceFn({
  input: z.looseObject({ salesOrderId: z.string() }),
  permission: Permissions.Sales.SalesOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderInvoiceLines(
        ctx.asCaller.supabase,
        input.salesOrderId
      )
    );
  }
});

/**
 * Get the total, balance, status and currency of sales invoices by id.
 *
 * @mcp read
 */
export const getSalesOrderInvoicesByIds = defineServiceFn({
  input: z.looseObject({ invoiceIds: z.array(z.string()) }),
  permission: Permissions.Sales.SalesOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderInvoicesByIds(
        ctx.asCaller.supabase,
        payload(ctx, input.invoiceIds).build()
      )
    );
  }
});

/**
 * List the payments applied to sales invoices, by invoice id.
 *
 * @mcp read
 */
export const getSalesOrderInvoicePaymentsByIds = defineServiceFn({
  input: z.looseObject({ invoiceIds: z.array(z.string()) }),
  permission: Permissions.Sales.SalesOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderInvoicePaymentsByIds(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input.invoiceIds).build()
      )
    );
  }
});

/**
 * List the open sales order lines of an item, newest first, for a job to link to.
 *
 * @remarks
 * Open means the order is not Completed, Invoiced, Cancelled or Closed.
 *
 * @mcp read
 */
export const getOpenSalesOrderLinesForItem = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: Permissions.Sales.SalesOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getOpenSalesOrderLinesForItem(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.itemId
      )
    );
  }
});

/**
 * Get a sales order line by id, with its item details.
 *
 * @mcp read
 */
export const getSalesOrderLine = defineServiceFn({
  input: z.looseObject({ salesOrderLineId: z.string() }),
  permission: Permissions.Sales.SalesOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderLine(
        ctx.asCaller.supabase,
        input.salesOrderLineId
      )
    );
  }
});

/**
 * List the shipment lines that shipped a sales order line, with their shipment and storage unit.
 *
 * @mcp read
 */
export const getSalesOrderLineShipments = defineServiceFn({
  input: z.looseObject({ salesOrderLineId: z.string() }),
  permission: Permissions.Sales.SalesOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesOrderLineShipments(
        ctx.asCaller.supabase,
        input.salesOrderLineId
      )
    );
  }
});

/**
 * Get a sales RFQ's full record by id.
 *
 * @mcp read
 */
export const getSalesRFQ = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Sales.Rfqs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesRFQ(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List sales RFQs, paged, searching the RFQ and its lines.
 *
 * @remarks
 * Every word of `search` must occur in the RFQ or one of its lines.
 *
 * @mcp read
 */
export const getSalesRFQs = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Sales.Rfqs.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSalesRFQs(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a sales RFQ line by id.
 *
 * @mcp read
 */
export const getSalesRFQLine = defineServiceFn({
  input: z.looseObject({ lineId: z.string() }),
  permission: Permissions.Sales.Rfqs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesRFQLine(ctx.asCaller.supabase, input.lineId)
    );
  }
});

/**
 * List an RFQ's lines in order.
 *
 * @mcp read
 */
export const getSalesRFQLines = defineServiceFn({
  input: z.looseObject({ salesRfqId: z.string() }),
  permission: Permissions.Sales.Rfqs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesRFQLines(ctx.asCaller.supabase, input.salesRfqId)
    );
  }
});

/**
 * Add a contact to a customer.
 *
 * @remarks
 * Creates the contact and links it to the customer in one transaction.
 * Refused when the customer is not the company's, when the contact has
 * neither a name nor an email, or when the company requires a customer
 * contact email and none is given.
 *
 * @param customerId - The customer the contact belongs to.
 * @param contact - The person: name, title, email and phone numbers.
 * @param customerLocationId - The customer location the contact is tied
 *   to.
 *
 * @mcp
 */
export const insertCustomerContact = defineServiceFn({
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
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.Customers.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertCustomerContact(
        ctx.asSystem.pg,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Add a location to a customer.
 *
 * @remarks
 * Creates the address first, then the location that points to it.
 *
 * @param customerId - The customer the location belongs to.
 * @param address - The street address.
 *
 * @mcp
 */
export const insertCustomerLocation = defineServiceFn({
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
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.Customers.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertCustomerLocation(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Calculate the unit price of an item for a customer and quantity, with the steps that built it.
 *
 * @remarks
 * Only calculates: it changes nothing. Applies the customer's price
 * overrides and the pricing rules in effect on `date` (today when left
 * out).
 *
 * @param customerTypeId - Used when no customer is given.
 * @param existingBasePrice - A base price to start from instead of the
 *   item's own.
 * @param configuration - The item's configuration choices, for
 *   configuration rules.
 *
 * @mcp
 */
export const resolvePrice = defineServiceFn({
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
  permission: Permissions.Sales.SalesOrders.Edit,
  async run(ctx, input) {
    return await service.resolvePrice(
      ctx.asCaller.supabase,
      ctx.company.id,
      payload(ctx, input).build()
    );
  }
});

/**
 * Calculate the price list of a customer, a customer type or every customer.
 *
 * @remarks
 * Only calculates: it changes nothing. Lists the items that scope prices
 * through its own overrides and the ones it inherits, each at the price it
 * pays today for `quantity` (1 when left out).
 *
 * @param allCustomers - True to list the prices set for every customer.
 * @param quantity - The quantity to price at.
 *
 * @mcp
 */
export const resolvePriceList = defineServiceFn({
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
  permission: Permissions.Sales.PriceLists.Edit,
  async run(ctx, input) {
    const { error, ...result } = await service.resolvePriceList(
      ctx.asCaller.supabase,
      ctx.company.id,
      payload(ctx, input).build()
    );
    if (error)
      return new InternalError({
        message: "Failed to load the price list",
        cause: error
      });
    return result;
  }
});

/**
 * List the active items with their sale price and posting group, paged, with a search.
 *
 * @mcp read
 */
export const getBaseCatalog = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().optional()
  }),
  permission: Permissions.Sales.PriceLists.View,
  async run(ctx, input) {
    const { error, ...result } = await service.getBaseCatalog(
      ctx.asCaller.supabase,
      ctx.company.id,
      payload(ctx, input).build()
    );
    if (error)
      return new InternalError({
        message: "Failed to load the catalog",
        cause: error
      });
    return result;
  }
});

/**
 * Create a customer.
 *
 * @remarks
 * Returns the new customer's `id`, `name`, `website` and `readableId`.
 *
 * @param customerStatusId - The customer's status. See
 *   sales_getCustomerStatuses.
 * @param customerTypeId - The customer's type. See sales_getCustomerTypes.
 * @param accountManagerId - The employee who manages the account.
 * @param taxPercent - The customer's tax rate, a fraction from 0 to 1.
 *
 * @mcp
 */
export const createCustomer = defineServiceFn({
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
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe("Leave out: the new record gets a generated id.")
      .optional()
  }),
  permission: Permissions.Sales.Customers.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomer(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change the customer with `id`.
 *
 * @remarks
 * Returns the customer's `id`. A field left out keeps its value; null clears
 * it. The sales contact must be one of the customer's.
 *
 * @param readableId - Left out or sent unchanged: it cannot be changed after
 *   creation.
 * @param customerStatusId - The customer's status. See
 *   sales_getCustomerStatuses.
 * @param customerTypeId - The customer's type. See sales_getCustomerTypes.
 * @param accountManagerId - The employee who manages the account.
 *
 * @mcp
 */
export const updateCustomer = defineServiceFn({
  input: z
    .looseObject({
      readableId: z.string().optional(),
      name: z.string().trim().min(1, { message: "Name is required" }),
      customerStatusId: z.string().nullable().optional(),
      customerTypeId: z.string().nullable().optional(),
      accountManagerId: z.string().nullable().optional(),
      currencyCode: z.string().nullable().optional(),
      taxPercent: z.number().min(0).max(1),
      salesContactId: z.string().nullable().optional(),
      website: z.string().nullable().optional(),
      partNumberDisplay: z
        .enum(PART_NUMBER_DISPLAYS)
        .describe(
          "Which part numbers this customer's new quote, sales order, invoice and packing slip lines print. Null clears the customer's choice, so the company default applies."
        )
        .nullable()
        .optional(),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The record to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Sales.Customers.Edit,
  async run(ctx, input) {
    const refused = await partyUpdateRefusal(ctx, "customer", input);
    if (refused) return refused;
    return unwrap(
      ctx,
      await service.upsertCustomer(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Set an item's quantity-break prices for a customer, a customer type or every customer.
 *
 * @remarks
 * Creates the override, or changes the one with `id`. Without `id`, an
 * override that already exists for the same item and scope is changed
 * instead of a second one created. Exactly one scope is required:
 * `customerId`, `customerTypeId` or `allCustomers: true`. A price for
 * every customer replaces the item's list price on every quote, so it is
 * never the default.
 * `breaks` is the whole ladder, saved in one transaction. A break with an
 * `id` of this override is changed, a break without one is added, and a
 * break of the override that is not listed in `breaks` is deleted.
 *
 * @param breaks - Every quantity break to keep: a quantity and its
 *   override price.
 * @param applyRulesOnTop - True to apply the pricing rules on top of the
 *   override price.
 * @param allCustomers - True to apply the price to every customer.
 *
 * @mcp destructive
 */
export const upsertCustomerItemPriceOverride = defineServiceFn({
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
  permission: Permissions.Sales.PriceLists.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomerItemPriceOverride(
        ctx.asSystem.pg,
        ctx.company.id,
        ctx.auditUserId,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Delete a customer's price override for an item.
 *
 * @remarks
 * Deletes the override with `id`. Fails when no override has that id.
 *
 * @mcp destructive
 */
export const deleteCustomerItemPriceOverride = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Sales.PriceLists.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomerItemPriceOverride(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a price override by id, with its customer, customer type, item and quantity breaks.
 *
 * @mcp read
 */
export const getCustomerItemPriceOverrideById = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Sales.PriceLists.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerItemPriceOverrideById(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Change a customer contact's details.
 *
 * @remarks
 * A field left out keeps its stored value; null or a blank one clears it.
 * Refused when the contact would have neither a name nor an email, or no email
 * while the company requires one of a customer or supplier it is linked to, or
 * when the location is not one of the customer's.
 *
 * @param contactId - The contact record to change, not the customer
 *   contact link.
 * @param customerContactId - The customer contact link to change, for a
 *   contact linked to several customers. Left out, a location is saved for
 *   its own customer, and custom fields without a location for every one.
 * @param contact - The person: name, title, email and phone numbers.
 *
 * @mcp
 */
export const updateCustomerContact = defineServiceFn({
  input: z.looseObject({
    contactId: z.string(),
    customerContactId: z.string().optional(),
    contact: z.looseObject({
      id: z.string().optional(),
      contactId: z.string().optional(),
      firstName: z.string().nullable().optional(),
      lastName: z.string().nullable().optional(),
      title: z.string().nullable().optional(),
      // Blank means no email: stored as NULL, never ''.
      email: z
        .string()
        .trim()
        .transform((v) => v || null)
        .nullable()
        .optional(),
      mobilePhone: z.string().nullable().optional(),
      homePhone: z.string().nullable().optional(),
      workPhone: z.string().nullable().optional(),
      notes: z.string().nullable().optional()
    }),
    customerLocationId: z.string().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.Customers.Edit,
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const settled = await ctx.transaction((tx) =>
      service.updateCustomerContact(tx.asSystem.pg, companyId, {
        contactId: input.contactId,
        customerContactId: input.customerContactId,
        contact: input.contact,
        customerLocationId: input.customerLocationId,
        customFields: input.customFields
      })
    );
    if (settled.isErr()) return settled.error;
    return (
      settled.value ??
      new NotFoundError({
        message: "No customer contact has this contact id"
      })
    );
  }
});

/**
 * Change a customer location's name and address.
 *
 * @remarks
 * An address field left out keeps its value; null clears it. Returns the
 * location's address id: a new one when the address was shared with another
 * location, which keeps the old one unchanged.
 *
 * @param addressId - The address record of the location, not the
 *   location's own id.
 * @param customerLocationId - The location to change. Needed only when
 *   several customer locations share the address.
 *
 * @mcp
 */
export const updateCustomerLocation = defineServiceFn({
  input: z.looseObject({
    addressId: z.string(),
    customerLocationId: z.string().optional(),
    name: z.string().min(1, { message: "Name is required" }),
    address: z.looseObject({
      addressLine1: z.string().nullable().optional(),
      addressLine2: z.string().nullable().optional(),
      city: z.string().nullable().optional(),
      stateProvince: z.string().nullable().optional(),
      countryCode: z.string().nullable().optional(),
      postalCode: z.string().nullable().optional()
    }),
    taxCodeId: z
      .string()
      .nullable()
      .describe("Left out, the tax code is kept; null clears it.")
      .optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.Customers.Edit,
  async run(ctx, input) {
    const companyId = ctx.company.id;
    // The write runs as the system: the tax code must be this company's.
    if (input.taxCodeId) {
      const taxCode = await ctx.asCaller.supabase
        .from("taxCode")
        .select("id")
        .eq("id", input.taxCodeId)
        .eq("companyId", companyId)
        .maybeSingle();
      if (taxCode.error) return unwrap(ctx, taxCode);
      if (!taxCode.data)
        return new NotFoundError({ message: "Tax code not found" });
    }
    const settled = await ctx.transaction((tx) =>
      service.updateCustomerLocation(tx.asSystem.pg, companyId, {
        addressId: input.addressId,
        customerLocationId: input.customerLocationId,
        name: input.name,
        address: input.address,
        taxCodeId: input.taxCodeId,
        customFields: input.customFields
      })
    );
    if (settled.isErr()) return settled.error;
    return (
      settled.value ??
      new NotFoundError({
        message: "No customer location has this address id"
      })
    );
  }
});

/**
 * Change a customer's bill-to and payment term defaults.
 *
 * @remarks
 * A field left out keeps its value; null clears it. No invoice customer means
 * the customer itself. The location and contact must be the invoice
 * customer's: a new one that is not is refused, and one kept is cleared when
 * the invoice customer changes. A deleted payment term is refused.
 *
 * @param invoiceCustomerId - The customer that is invoiced.
 * @param invoiceCustomerLocationId - The invoiced customer's location.
 * @param invoiceCustomerContactId - The invoiced customer's contact.
 * @param paymentTermId - The payment terms.
 *
 * @mcp
 */
export const updateCustomerPayment = defineServiceFn({
  input: z.looseObject({
    customerId: z.string().min(1),
    invoiceCustomerId: z.string().nullable().optional(),
    invoiceCustomerLocationId: z.string().nullable().optional(),
    invoiceCustomerContactId: z.string().nullable().optional(),
    paymentTermId: z.string().nullable().optional()
  }),
  permission: Permissions.Sales.Customers.Edit,
  async run(ctx, input) {
    return updatePartyDefaults(
      ctx,
      "customerPayment",
      payload(ctx, input).forUpdate()
    );
  }
});

/**
 * Change a customer's ship-to, shipping method and incoterm defaults.
 *
 * @remarks
 * A field left out keeps its value; null clears it. No shipping customer
 * means the customer itself. The location and contact must be the shipping
 * customer's: a new one that is not is refused, and one kept is cleared when
 * the shipping customer changes. A deleted shipping method is refused.
 *
 * @param shippingCustomerId - The customer that is shipped to.
 * @param shippingCustomerLocationId - The shipped-to customer's location.
 * @param shippingCustomerContactId - The shipped-to customer's contact.
 * @param shippingMethodId - The shipping method.
 *
 * @mcp
 */
export const updateCustomerShipping = defineServiceFn({
  input: z.looseObject({
    customerId: z.string().min(1),
    shippingCustomerId: z.string().nullable().optional(),
    shippingCustomerLocationId: z.string().nullable().optional(),
    shippingCustomerContactId: z.string().nullable().optional(),
    shippingMethodId: z.string().nullable().optional(),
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
      .nullable()
      .optional(),
    incotermLocation: z.string().nullable().optional()
  }),
  permission: Permissions.Sales.Customers.Edit,
  async run(ctx, input) {
    return updatePartyDefaults(
      ctx,
      "customerShipping",
      payload(ctx, input).forUpdate()
    );
  }
});

/**
 * Change a customer's tax ids, exemption and default tax code.
 *
 * @remarks
 * A field left out keeps its value; null clears it. Refused when the
 * customer would be tax exempt without a reason.
 *
 * @param taxExempt - True when the customer pays no tax.
 * @param taxExemptionReason - Why the customer is exempt.
 * @param taxExemptionCertificatePath - The stored exemption certificate
 *   file. Null clears it.
 * @param taxCodeId - The customer's default tax code. Null clears it.
 *
 * @mcp
 */
export const updateCustomerTax = defineServiceFn({
  input: z.looseObject({
    customerId: z.string().min(1),
    taxId: z.string().nullable().optional(),
    vatNumber: z.string().nullable().optional(),
    eori: z.string().nullable().optional(),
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
    taxExemptionCertificateNumber: z.string().nullable().optional(),
    taxExemptionCertificatePath: z.string().nullable().optional(),
    taxCodeId: z.string().nullish()
  }),
  permission: Permissions.Sales.Customers.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateCustomerTax(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Change the pricing rule with `id`.
 *
 * @remarks
 * Returns the rule's `id`.
 *
 * @param id - The rule to change.
 * @param data - The fields to change on the rule.
 *
 * @mcp
 */
export const updatePricingRule = defineServiceFn({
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
  permission: Permissions.Sales.PricingRules.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updatePricingRule(
        ctx.asCaller.supabase,
        input.id,
        ctx.auditUserId,
        payload(ctx, input.data).forUpdate()
      )
    );
  }
});

/**
 * Create a customer status.
 *
 * @remarks
 * Returns the new status's `id`.
 *
 * @mcp
 */
export const createCustomerStatus = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    color: z.enum(colorNames).nullish(),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe("Leave out: the new record gets a generated id.")
      .optional()
  }),
  permission: Permissions.Sales.Statuses.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomerStatus(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change the customer status with `id`.
 *
 * @remarks
 * Fails when no status has that id.
 *
 * @mcp
 */
export const updateCustomerStatus = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      color: z.enum(colorNames).nullish(),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The record to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Sales.Statuses.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomerStatus(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create a customer type.
 *
 * @remarks
 * Returns the new type's `id`.
 *
 * @mcp
 */
export const createCustomerType = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe("Leave out: the new record gets a generated id.")
      .optional()
  }),
  permission: Permissions.Sales.Types.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomerType(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change the customer type with `id`.
 *
 * @remarks
 * Fails when no type has that id.
 *
 * @mcp
 */
export const updateCustomerType = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The record to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Sales.Types.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomerType(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create a no-quote reason.
 *
 * @remarks
 * Returns the new reason's `id`.
 *
 * @mcp
 */
export const createNoQuoteReason = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe("Leave out: the new record gets a generated id.")
      .optional()
  }),
  permission: Permissions.Sales.NoQuoteReasons.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertNoQuoteReason(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change the no-quote reason with `id`.
 *
 * @remarks
 * Fails when no reason has that id.
 *
 * @mcp
 */
export const updateNoQuoteReason = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The record to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Sales.NoQuoteReasons.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertNoQuoteReason(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Set the exchange rate of the quote with `id`.
 *
 * @remarks
 * Stamps the time of the change. Fails when no quote has that id.
 *
 * @mcp
 */
export const updateQuoteExchangeRate = defineServiceFn({
  input: z.looseObject({ id: z.string(), exchangeRate: z.number() }),
  permission: Permissions.Sales.Quotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateQuoteExchangeRate(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Set the unit price decimals of a quote line and re-round its prices.
 *
 * @remarks
 * Rewrites the line's prices at the new precision in one transaction; each
 * price keeps its explanation. Fails when the line or its quote is not
 * found.
 *
 * @param precision - The number of decimals of the unit price.
 *
 * @mcp
 */
export const updateQuoteLinePrecision = defineServiceFn({
  input: z.looseObject({
    quoteId: z.string(),
    lineId: z.string(),
    precision: z.number()
  }),
  permission: Permissions.Sales.Quotes.Edit,
  async run(ctx, input) {
    return await service.updateQuoteLinePrecision(
      ctx.asSystem.pg,
      ctx.company.id,
      input.quoteId,
      input.lineId,
      input.precision
    );
  }
});

/**
 * Set the exchange rate of the sales order with `id`.
 *
 * @remarks
 * Stamps the time of the change. Fails when no order has that id.
 *
 * @mcp
 */
export const updateSalesOrderExchangeRate = defineServiceFn({
  input: z.looseObject({ id: z.string(), exchangeRate: z.number() }),
  permission: Permissions.Sales.SalesOrders.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSalesOrderExchangeRate(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Set the order of materials on a quote make method.
 *
 * @param updates - Each material's id and its new `order`.
 *
 * @mcp
 */
export const updateQuoteMaterialOrder = defineServiceFn({
  input: z.looseObject({
    updates: z.array(z.looseObject({ id: z.string(), order: z.number() }))
  }),
  permission: Permissions.Sales.Quotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      ...(await service.updateQuoteMaterialOrder(
        ctx.asCaller.supabase,
        input.updates.map((row) => ({ ...row, updatedBy: ctx.auditUserId }))
      ))
    );
  }
});

/**
 * Set the order of operations on a quote make method.
 *
 * @param updates - Each operation's id and its new `order`.
 *
 * @mcp
 */
export const updateQuoteOperationOrder = defineServiceFn({
  input: z.looseObject({
    updates: z.array(z.looseObject({ id: z.string(), order: z.number() }))
  }),
  permission: Permissions.Sales.Quotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      ...(await service.updateQuoteOperationOrder(
        ctx.asCaller.supabase,
        input.updates.map((row) => ({ ...row, updatedBy: ctx.auditUserId }))
      ))
    );
  }
});

/**
 * Save a quote line's make method onto an item.
 *
 * @remarks
 * Copies the line's method onto the item `itemId`. `parts` picks what is
 * copied.
 *
 * @param itemId - The item that receives the method.
 * @param parts - What to copy: bill of material, bill of process,
 *   parameters, tools, steps and work instructions.
 *
 * @mcp
 */
export const upsertMakeMethodFromQuoteLine = defineServiceFn({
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
  permission: Permissions.Sales.Quotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertMakeMethodFromQuoteLine(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).withUser().forUpsert()
      )
    );
  }
});

/**
 * Save a quote make method onto an item.
 *
 * @remarks
 * Copies the quote make method `sourceId` to `targetId`. `parts` picks
 * what is copied.
 *
 * @param sourceId - The quote make method to copy.
 * @param parts - What to copy: bill of material, bill of process,
 *   parameters, tools, steps and work instructions.
 *
 * @mcp
 */
export const upsertMakeMethodFromQuoteMethod = defineServiceFn({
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
  permission: Permissions.Sales.Quotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertMakeMethodFromQuoteMethod(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).withUser().forUpsert()
      )
    );
  }
});

/**
 * Create a quote for a customer.
 *
 * @remarks
 * Takes the next quote number unless `quoteId` is given. Creates the
 * quote's opportunity unless `opportunityId` is given, and fills the
 * payment and shipping details from the customer's defaults. Only
 * `customerId` is required. Returns `id` and `quoteId`.
 *
 * @param opportunityId - An existing opportunity to attach the quote to.
 *
 * @mcp
 */
export const insertQuote = defineServiceFn({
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
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.Quotes.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertQuote(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().forUpsert()
      )
    );
  }
});

/**
 * Set the sort order of a quote's lines.
 *
 * @remarks
 * All rows are written in one transaction. A line that is not on the quote
 * fails the call and changes nothing.
 *
 * @param updates - Each line's id and its new `sortOrder`.
 *
 * @mcp
 */
export const updateQuoteLineOrder = defineServiceFn({
  input: z.looseObject({
    quoteId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: Permissions.Sales.Quotes.Edit,
  async run(ctx, input) {
    return await service.updateQuoteLineOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.quoteId,
      payload(ctx, input.updates).forUpdate()
    );
  }
});

/**
 * Set the additional charges of a quote line.
 *
 * @remarks
 * Replaces the line's `additionalCharges`. Fails when no line has that id.
 *
 * @param lineId - The quote line to change.
 * @param update - Holds `additionalCharges`, a map of charge to amount.
 *
 * @mcp
 */
export const upsertQuoteLineAdditionalCharges = defineServiceFn({
  input: z.looseObject({
    lineId: z.string(),
    update: z.object({
      additionalCharges: quoteLineAdditionalChargesValidator
    })
  }),
  permission: Permissions.Sales.Quotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteLineAdditionalCharges(
        ctx.asCaller.supabase,
        input.lineId,
        payload(ctx, input.update).withoutCompany().forUpdate()
      )
    );
  }
});

/**
 * Replace every price on a quote line.
 *
 * @remarks
 * Deletes all of the line's prices and inserts `quoteLinePrices` in their
 * place, in one transaction. A quantity break that is not sent loses its
 * price. Fails when the quote or line is not found, or when the quote has
 * no exchange rate.
 *
 * @param lineId - The quote line to reprice.
 * @param quoteLinePrices - The whole set of prices, one entry per quantity
 *   break. Each entry's `priceSource` is `system` for a price from the rules,
 *   `manual` for one typed in.
 *
 * @mcp destructive
 */
export const upsertQuoteLinePrices = defineServiceFn({
  input: z.looseObject({
    quoteId: z.string(),
    lineId: z.string(),
    quoteLinePrices: z.array(
      z.object({
        quoteLineId: z.string(),
        unitPrice: z.number(),
        quantity: z.number(),
        leadTime: z.number().optional(),
        discountPercent: z.number().optional(),
        shippingCost: z.number().optional(),
        categoryMarkups: z.record(z.string(), z.number()).optional(),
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
  permission: Permissions.Sales.Quotes.Edit,
  async run(ctx, input) {
    return await service.upsertQuoteLinePrices(
      ctx.asSystem.pg,
      ctx.company.id,
      input.quoteId,
      input.lineId,
      payload(ctx, input.quoteLinePrices).forUpsert()
    );
  }
});

/**
 * Explains each quantity's price on a quote line
 *
 * @mcp read
 */
export const getQuoteLinePriceTraces = defineServiceFn({
  input: z.looseObject({ quoteId: z.string(), quoteLineId: z.string() }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getQuoteLinePriceTraces(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.quoteId,
        input.quoteLineId
      )
    );
  }
});

/**
 * Reprice a quote line to what today's pricing rules give.
 *
 * @remarks
 * Each quantity break takes the price the rules give now, stored with that
 * explanation (see sales_getQuoteLinePriceTraces); a break the rules do
 * not price keeps its price. The prices are saved as upsertQuoteLinePrices
 * saves them. Refused while the quote is locked.
 *
 * @mcp
 */
export const repriceQuoteLineFromRules = defineServiceFn({
  input: z.looseObject({ quoteId: z.string(), quoteLineId: z.string() }),
  permission: Permissions.Sales.Quotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.repriceQuoteLineFromRules(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        ctx.company.id,
        input.quoteId,
        input.quoteLineId,
        ctx.auditUserId
      )
    );
  }
});

/**
 * Add a step to a quote operation.
 *
 * @param operationId - The quote operation the step belongs to.
 * @param type - What the step records: a task, value, measurement,
 *   checkbox, timestamp, person, list, file or inspection.
 * @param listValues - The choices of a List step.
 *
 * @mcp
 */
export const createQuoteOperationStep = defineServiceFn({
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
    ...stepResultSpecFields,
    sortOrder: z.number().min(0).optional(),
    id: z
      .string()
      .describe("Leave out: the new record gets a generated id.")
      .optional(),
    updatedAt: z.string().optional()
  }),
  permission: Permissions.Sales.Quotes.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteOperationStep(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change the quote operation step with `id`.
 *
 * @param operationId - The quote operation the step belongs to.
 *
 * @mcp
 */
export const updateQuoteOperationStep = defineServiceFn({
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
      ...stepResultSpecFields,
      sortOrder: z.number().min(0).optional(),
      id: z.string().describe("The record to change.").optional(),
      updatedAt: z.string().optional()
    })
    .required({ id: true }),
  permission: Permissions.Sales.Quotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteOperationStep(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Add a key and value parameter to a quote operation.
 *
 * @param operationId - The quote operation the parameter belongs to.
 *
 * @mcp
 */
export const createQuoteOperationParameter = defineServiceFn({
  input: z.looseObject({
    operationId: z.string().min(1),
    key: z.string().min(1),
    value: z.string().min(1),
    id: z
      .string()
      .describe("Leave out: the new record gets a generated id.")
      .optional(),
    updatedAt: z.string().optional()
  }),
  permission: Permissions.Sales.Quotes.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteOperationParameter(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change the quote operation parameter with `id`.
 *
 * @param operationId - The quote operation the parameter belongs to.
 *
 * @mcp
 */
export const updateQuoteOperationParameter = defineServiceFn({
  input: z
    .looseObject({
      operationId: z.string().min(1),
      key: z.string().min(1),
      value: z.string().min(1),
      id: z.string().describe("The record to change.").optional(),
      updatedAt: z.string().optional()
    })
    .required({ id: true }),
  permission: Permissions.Sales.Quotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteOperationParameter(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Add a tool to a quote operation.
 *
 * @param operationId - The quote operation that uses the tool.
 * @param toolId - The tool item to use.
 * @param quantity - How many of the tool the operation needs.
 *
 * @mcp
 */
export const createQuoteOperationTool = defineServiceFn({
  input: z.looseObject({
    operationId: z.string().min(1),
    toolId: z.string().min(1),
    quantity: z.number().min(0.000001),
    id: z
      .string()
      .describe("Leave out: the new record gets a generated id.")
      .optional(),
    updatedAt: z.string().optional()
  }),
  permission: Permissions.Sales.Quotes.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteOperationTool(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change the quote operation tool with `id`.
 *
 * @param operationId - The quote operation that uses the tool.
 * @param toolId - The tool item to use.
 *
 * @mcp
 */
export const updateQuoteOperationTool = defineServiceFn({
  input: z
    .looseObject({
      operationId: z.string().min(1),
      toolId: z.string().min(1),
      quantity: z.number().min(0.000001),
      id: z.string().describe("The record to change.").optional(),
      updatedAt: z.string().optional()
    })
    .required({ id: true }),
  permission: Permissions.Sales.Quotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteOperationTool(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Change a quote's bill-to and payment term details.
 *
 * @remarks
 * The record with `id` is the quote's own id.
 *
 * @param id - The quote.
 *
 * @mcp
 */
export const upsertQuotePayment = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    invoiceCustomerId: z.string().optional(),
    invoiceCustomerLocationId: z.string().optional(),
    invoiceCustomerContactId: z.string().optional(),
    paymentTermId: z.string().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.Quotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuotePayment(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Change a quote's shipping details.
 *
 * @param id - The quote.
 * @param locationId - The location the quote ships from.
 *
 * @mcp
 */
export const upsertQuoteShipment = defineServiceFn({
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
  permission: Permissions.Sales.Quotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertQuoteShipment(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create a sales order for a customer.
 *
 * @remarks
 * Takes the next order number unless `salesOrderId` is given. Creates the
 * order's opportunity unless `opportunityId` is given, and fills the
 * payment and shipping details from the customer's defaults. Only
 * `customerId` is required. Returns `id` and `salesOrderId`.
 *
 * @param quoteId - The quote the order comes from.
 * @param opportunityId - An existing opportunity to attach the order to.
 *
 * @mcp
 */
export const insertSalesOrder = defineServiceFn({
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
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.SalesOrders.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertSalesOrder(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().forUpsert()
      )
    );
  }
});

/**
 * Change a sales order's shipping details.
 *
 * @param id - The sales order.
 * @param dropShipment - True when the supplier ships straight to the
 *   customer.
 *
 * @mcp
 */
export const upsertSalesOrderShipment = defineServiceFn({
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
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.SalesOrders.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSalesOrderShipment(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Set the sort order of a sales order's lines.
 *
 * @remarks
 * All rows are written in one transaction. A line that is not on the order
 * fails the call and changes nothing.
 *
 * @param updates - Each line's id and its new `sortOrder`.
 *
 * @mcp
 */
export const updateSalesOrderLineOrder = defineServiceFn({
  input: z.looseObject({
    salesOrderId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: Permissions.Sales.SalesOrders.Edit,
  async run(ctx, input) {
    return await service.updateSalesOrderLineOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.salesOrderId,
      payload(ctx, input.updates).forUpdate()
    );
  }
});

/**
 * Change a sales order's bill-to and payment term details.
 *
 * @remarks
 * The currency is the order's own and is not changed here.
 *
 * @param id - The sales order.
 *
 * @mcp
 */
export const upsertSalesOrderPayment = defineServiceFn({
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
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.SalesOrders.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSalesOrderPayment(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create a sales RFQ from its header fields only.
 *
 * @remarks
 * Also creates the opportunity the RFQ hangs on. Adds no lines. Use
 * sales_createSalesRfq to add extracted lines and a document in the same
 * call.
 *
 * @param rfqId - The RFQ's number.
 * @param customerEngineeringContactId - The customer's engineering
 *   contact.
 *
 * @mcp
 */
export const createSalesRFQ = defineServiceFn({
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
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe("Leave out: the new record gets a generated id.")
      .optional()
  }),
  permission: Permissions.Sales.Rfqs.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSalesRFQ(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change the header fields of the sales RFQ with `id`.
 *
 * @remarks
 * Send the whole header: `customerId`, `rfqDate` and `rfqId` are required.
 * A new `customerId` moves the RFQ's opportunity to that customer.
 * `status` is written as sent, with no check of the transition and no
 * Ready for Quote notification: use sales_setSalesRfqStatus to change the
 * status.
 *
 * @param rfqId - The RFQ's number.
 * @param customerEngineeringContactId - The customer's engineering
 *   contact.
 *
 * @mcp
 */
export const updateSalesRFQ = defineServiceFn({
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
      customFields: customFieldValues.optional(),
      id: z.string().describe("The record to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Sales.Rfqs.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSalesRFQ(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate(),
        // Sales → Quotes owns the opportunity a customer change follows to.
        ctx.asSystem.supabase
      )
    );
  }
});

/**
 * Add a line to a sales RFQ.
 *
 * @remarks
 * The line goes after the RFQ's last line: its `order` is set to one more
 * than the highest in use, whatever is sent.
 *
 * @param customerPartId - The customer's own part number for the line.
 * @param itemId - The item the line maps to, when known.
 * @param quantity - The quantities to quote, one number per quantity
 *   break.
 * @param modelUploadId - An uploaded CAD model for the line.
 *
 * @mcp
 */
export const createSalesRFQLine = defineServiceFn({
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
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe("Leave out: the new record gets a generated id.")
      .optional()
  }),
  permission: Permissions.Sales.Rfqs.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertSalesRFQLine(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change the sales RFQ line with `id`.
 *
 * @param customerPartId - The customer's own part number for the line.
 * @param itemId - The item the line maps to, when known.
 * @param quantity - The quantities to quote, one number per quantity
 *   break.
 * @param modelUploadId - An uploaded CAD model for the line.
 *
 * @mcp
 */
export const updateSalesRFQLine = defineServiceFn({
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
      customFields: customFieldValues.optional(),
      id: z.string().describe("The record to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Sales.Rfqs.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSalesRFQLine(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Set the sort order of an RFQ's lines.
 *
 * @remarks
 * All rows are written in one transaction. A line that is not on the RFQ
 * fails the call and changes nothing.
 *
 * @param updates - Each line's id and its new `sortOrder`.
 *
 * @mcp
 */
export const updateSalesRFQLineOrder = defineServiceFn({
  input: z.looseObject({
    salesRfqId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: Permissions.Sales.Rfqs.Edit,
  async run(ctx, input) {
    return await service.updateSalesRFQLineOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.salesRfqId,
      payload(ctx, input.updates).forUpdate()
    );
  }
});

/**
 * List return reasons, paged, with a name search.
 *
 * @mcp read
 */
export const getReturnReasons = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Sales.ReturnReasons.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getReturnReasons(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the id, name and inventory-value-zero flag of every return reason, ordered by name.
 *
 * @mcp read
 */
export const getReturnReasonsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getReturnReasonsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get a return reason by id.
 *
 * @mcp read
 */
export const getReturnReason = defineServiceFn({
  input: z.looseObject({ returnReasonId: z.string() }),
  permission: Permissions.Sales.ReturnReasons.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getReturnReason(ctx.asCaller.supabase, input.returnReasonId)
    );
  }
});

/**
 * Create a return reason.
 *
 * @remarks
 * Returns the new reason's `id`.
 *
 * @mcp
 */
export const createReturnReason = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    inventoryValueZero: z.boolean().optional(),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe("Leave out: the new record gets a generated id.")
      .optional()
  }),
  permission: Permissions.Sales.ReturnReasons.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertReturnReason(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change the return reason with `id`.
 *
 * @remarks
 * Returns the reason's `id`.
 *
 * @mcp
 */
export const updateReturnReason = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      inventoryValueZero: z.boolean().optional(),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The record to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Sales.ReturnReasons.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertReturnReason(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Delete a return reason.
 *
 * @remarks
 * Deletes the reason with `returnReasonId`. Fails when no reason has that
 * id.
 *
 * @mcp destructive
 */
export const deleteReturnReason = defineServiceFn({
  input: z.looseObject({ returnReasonId: z.string() }),
  permission: Permissions.Sales.ReturnReasons.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteReturnReason(
        ctx.asCaller.supabase,
        input.returnReasonId
      )
    );
  }
});

/**
 * List sales return orders (RMAs), paged, searching the number and customer reference.
 *
 * @mcp read
 */
export const getSalesReturnOrders = defineServiceFn({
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
  permission: Permissions.Sales.Returns.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSalesReturnOrders(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a sales return order (RMA) by id.
 *
 * @mcp read
 */
export const getSalesReturnOrder = defineServiceFn({
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: Permissions.Sales.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesReturnOrder(
        ctx.asCaller.supabase,
        input.salesReturnOrderId
      )
    );
  }
});

/**
 * List a return order's lines in line order, with their return reason and item.
 *
 * @mcp read
 */
export const getSalesReturnOrderLines = defineServiceFn({
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: Permissions.Sales.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesReturnOrderLines(
        ctx.asCaller.supabase,
        input.salesReturnOrderId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a return order line by id.
 *
 * @mcp read
 */
export const getSalesReturnOrderLine = defineServiceFn({
  input: z.looseObject({ lineId: z.string() }),
  permission: Permissions.Sales.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesReturnOrderLine(ctx.asCaller.supabase, input.lineId)
    );
  }
});

/**
 * Create a sales return order (RMA) for a customer.
 *
 * @remarks
 * Takes the next RMA number unless `salesReturnOrderId` is given. Returns
 * `id` and `salesReturnOrderId`.
 *
 * @param salesOrderId - The sales order the goods came from.
 *
 * @mcp
 */
export const insertSalesReturnOrder = defineServiceFn({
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
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Sales.Returns.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertSalesReturnOrder(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().forUpsert()
      )
    );
  }
});

/**
 * Delete a sales return order (RMA).
 *
 * @remarks
 * Deletes the return order with `salesReturnOrderId`. Fails when none has
 * that id.
 *
 * @mcp destructive
 */
export const deleteSalesReturnOrder = defineServiceFn({
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: Permissions.Sales.Returns.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSalesReturnOrder(
        ctx.asCaller.supabase,
        input.salesReturnOrderId
      )
    );
  }
});

/**
 * Delete a sales return order (RMA) line.
 *
 * @remarks
 * Deletes the line with `lineId`. Fails when none has that id.
 *
 * @mcp destructive
 */
export const deleteSalesReturnOrderLine = defineServiceFn({
  input: z.looseObject({ lineId: z.string() }),
  permission: Permissions.Sales.Returns.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSalesReturnOrderLine(
        ctx.asCaller.supabase,
        input.lineId
      )
    );
  }
});

/**
 * List the receipts posted against a return order, newest first.
 *
 * @mcp read
 */
export const getSalesReturnOrderReceipts = defineServiceFn({
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: Permissions.Sales.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesReturnOrderReceipts(
        ctx.asCaller.supabase,
        input.salesReturnOrderId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the credit memos issued for a return order, newest first.
 *
 * @mcp read
 */
export const getSalesReturnOrderCredits = defineServiceFn({
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: Permissions.Sales.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesReturnOrderCredits(
        ctx.asCaller.supabase,
        input.salesReturnOrderId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the quality issues linked to a return order's lines.
 *
 * @mcp read
 */
export const getSalesReturnOrderIssues = defineServiceFn({
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: Permissions.Sales.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesReturnOrderIssues(
        ctx.asCaller.supabase,
        input.salesReturnOrderId,
        ctx.company.id
      )
    );
  }
});

/**
 * Reopen a return order (RMA) as Draft so its lines can be edited again.
 *
 * @remarks
 * Works from To Receive (undoing Confirm) and from Cancelled. Refused when
 * a receipt exists or any quantity has been received.
 *
 * @mcp
 */
export const reopenSalesReturnOrder = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Sales.Returns.Edit,
  async run(ctx, input) {
    return await service.reopenSalesReturnOrder(
      ctx.asSystem.pg,
      payload(ctx, input).withUser().build()
    );
  }
});

/**
 * Cancel a return order (RMA).
 *
 * @remarks
 * Refused when the order is Completed or Cancelled, when a receipt that is
 * not voided exists (delete or void it first), or when any quantity has
 * been received.
 *
 * @mcp
 */
export const cancelSalesReturnOrder = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Sales.Returns.Edit,
  async run(ctx, input) {
    return await service.cancelSalesReturnOrder(
      ctx.asSystem.pg,
      payload(ctx, input).withUser().build()
    );
  }
});

/**
 * Stop expecting the rest of an RMA line, or expect it again.
 *
 * @remarks
 * The RMA's status then follows its lines, so closing the last open line
 * moves the RMA on: there is no separate Complete action.
 *
 * @param intent - `close` to short-close the line, `reopen` to expect it
 *   again.
 *
 * @mcp
 */
export const shortCloseSalesReturnOrderLine = defineServiceFn({
  input: z.looseObject({
    lineId: z.string(),
    salesReturnOrderId: z.string(),
    intent: z.enum(["close", "reopen"])
  }),
  permission: Permissions.Sales.Returns.Edit,
  async run(ctx, input) {
    return await service.shortCloseSalesReturnOrderLine(
      ctx.asSystem.pg,
      payload(ctx, input).withUser().build()
    );
  }
});

/**
 * List the shipment lines a customer can still return, searched and paged.
 *
 * @remarks
 * Reads the database function get_returnable_shipment_lines. Returns 5
 * rows unless `limit` is sent.
 *
 * @param salesOrderId - Only lines shipped for this sales order.
 * @param search - Narrows the lines by text.
 *
 * @mcp read
 */
export const getReturnableLinesForCustomer = defineServiceFn({
  input: z.looseObject({
    customerId: z.string(),
    salesOrderId: z.string().optional(),
    search: z.string().optional(),
    limit: z.number().optional(),
    offset: z.number().optional()
  }),
  permission: Permissions.Sales.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getReturnableLinesForCustomer(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.customerId,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the serials and batches of an item that were shipped to a customer.
 *
 * @remarks
 * Consumed tracked entities of `itemId` that are tagged with one of the
 * customer's posted shipments. Use it to pick what a return brings back.
 *
 * @mcp read
 */
export const getShippedTrackedEntitiesForCustomer = defineServiceFn({
  input: z.looseObject({ customerId: z.string(), itemId: z.string() }),
  permission: Permissions.Sales.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getShippedTrackedEntitiesForCustomer(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.customerId,
        input.itemId
      )
    );
  }
});

/**
 * Get how much of each Return to Stock line of a return order can still be credited.
 *
 * @remarks
 * Per line: received minus already credited. A Service or Warranty unit is
 * never credited.
 *
 * @mcp read
 */
export const getCreditableQuantities = defineServiceFn({
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: Permissions.Sales.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCreditableQuantities(
        ctx.asCaller.supabase,
        input.salesReturnOrderId,
        ctx.company.id
      )
    );
  }
});

/**
 * Issue credit memos for the received quantities of a return order (RMA).
 *
 * @remarks
 * One memo is made per tax rate: each line takes the code and rate of the
 * invoice line it returns, else of its sales order line. A line can be
 * credited only up to what was received minus what is already credited;
 * Draft memos count, so two drafts cannot credit the same units. Returns
 * the first memo's id; the others share the return order.
 *
 * @param lines - The return order lines to credit and the quantity of
 *   each.
 * @param memoDate - The memo date (YYYY-MM-DD).
 *
 * @mcp
 */
export const createSalesReturnOrderCredit = defineServiceFn({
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
  permission: Permissions.Invoicing.CreditMemos.Create,
  async run(ctx, input) {
    return await service.createSalesReturnOrderCredit(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      payload(ctx, input).withGroup().withUser().forUpsert()
    );
  }
});

/**
 * Create a Draft sales order that replaces the goods of a return order (RMA).
 *
 * @remarks
 * The order holds the return's Return to Stock lines at their resolved
 * prices, which can then be changed. One replacement per return: calling
 * it again returns the existing order. A Service or Warranty line is
 * replaced from its own line (sales_replaceReturnedUnit), never here.
 *
 * @mcp
 */
export const createReplacementSalesOrder = defineServiceFn({
  input: z.looseObject({ salesReturnOrderId: z.string() }),
  permission: Permissions.Sales.SalesOrders.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createReplacementSalesOrder(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().withUser().forUpsert(),
        ctx.asSystem.supabase
      )
    );
  }
});

/**
 * Set the disposition of a return order (RMA) line.
 *
 * @remarks
 * Before anything is received only Pending is allowed. Use As Is also
 * releases the line's returned entities from On Hold to Available and
 * records the genealogy. Scrap and Rework are normally set through
 * sales_escalateReturnOrderLine.
 *
 * @param lineId - The return order line.
 *
 * @remarks
 * Scrap and Rework are not accepted: each opens a quality Issue, so only
 * `escalateReturnOrderLine` sets them.
 *
 * @mcp
 */
export const setSalesReturnOrderLineDisposition = defineServiceFn({
  input: z.looseObject({
    lineId: z.string(),
    disposition: z.enum(salesReturnSettableDispositions)
  }),
  permission: Permissions.Sales.Returns.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.setSalesReturnOrderLineDisposition(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).withUser().forUpdate()
      )
    );
  }
});

/**
 * Create a presigned URL to upload a file to an opportunity.
 *
 * @remarks
 * First step of a two-step upload: PUT the file bytes to the returned
 * `signedUrl`, then call documents_insertUploadedDocument with the
 * returned `path`, the document type as `sourceDocument` and the quote or
 * order id as `sourceDocumentId`.
 *
 * @param opportunityId - The opportunity's id, not the quote's or order's
 *   id.
 * @param name - The file's name.
 *
 * @mcp
 */
export const createOpportunityDocumentUploadUrl = defineServiceFn({
  input: z.looseObject({ opportunityId: z.string(), name: z.string() }),
  permission: Permissions.Sales.Quotes.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createOpportunityDocumentUploadUrl(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Get a signed download URL for an opportunity (quote/sales order/RFQ/sales invoice) document
 *
 * @remarks
 * A signed link to a file on the opportunity's Files tab, valid for an hour
 * (`expiresIn`, in seconds). The response carries the link, never the file.
 * `name` is the file's name as `sales_getOpportunityDocuments` lists it, or the
 * name given to `sales_createOpportunityDocumentUploadUrl` (an image converted on upload, such as HEIC,
 * is listed as `.jpg` or `.webp`). A file that is not
 * there is not found.
 *
 * @mcp read
 */
export const getOpportunityDocumentDownloadUrl = defineServiceFn({
  input: z.object({
    opportunityId: z.string().min(1),
    name: z.string().min(1)
  }),
  permission: Permissions.some(
    Permissions.Sales.Quotes.View,
    Permissions.Invoicing.SalesInvoices.View
  ),
  async run(ctx, { opportunityId, name }) {
    return signRecordFileUrl(ctx, {
      folder: "opportunity",
      entityId: opportunityId,
      name
    });
  }
});

/**
 * Create a presigned URL to upload a file to an opportunity line.
 *
 * @remarks
 * First step of a two-step upload: PUT the file bytes to the returned
 * `signedUrl`, then call documents_insertUploadedDocument with the
 * returned `path`, the line's document type as `sourceDocument` and the
 * line id as `sourceDocumentId`.
 *
 * @param lineId - The opportunity line the file belongs to.
 * @param name - The file's name.
 *
 * @mcp
 */
export const createOpportunityLineDocumentUploadUrl = defineServiceFn({
  input: z.looseObject({ lineId: z.string(), name: z.string() }),
  permission: Permissions.Sales.Quotes.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createOpportunityLineDocumentUploadUrl(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Get a signed download URL for an opportunity LINE document
 *
 * @remarks
 * A signed link to a file on the line's Files tab, valid for an hour
 * (`expiresIn`, in seconds). The response carries the link, never the file.
 * `name` is the file's name as `sales_getOpportunityLineDocuments` lists it, or
 * the name given to `sales_createOpportunityLineDocumentUploadUrl` (an image converted on upload, such as HEIC,
 * is listed as `.jpg` or `.webp`). A file that
 * is not there is not found.
 *
 * @mcp read
 */
export const getOpportunityLineDocumentDownloadUrl = defineServiceFn({
  input: z.object({ lineId: z.string().min(1), name: z.string().min(1) }),
  permission: Permissions.Sales.Quotes.View,
  async run(ctx, { lineId, name }) {
    return signRecordFileUrl(ctx, {
      folder: "opportunity-line",
      entityId: lineId,
      name
    });
  }
});

/**
 * List rental agreements, paged, searching the agreement number and customer name.
 *
 * @mcp read
 */
export const getRentalAgreements = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Sales.RentalAgreements.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getRentalAgreements(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a rental agreement by id.
 *
 * @mcp read
 */
export const getRentalAgreement = defineServiceFn({
  input: z.looseObject({ rentalAgreementId: z.string() }),
  permission: Permissions.Sales.RentalAgreements.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalAgreement(
        ctx.asCaller.supabase,
        input.rentalAgreementId,
        ctx.company.id
      )
    );
  }
});

/**
 * Delete a Draft rental agreement, or a cancelled one that never booked anything.
 *
 * @remarks
 * Refused for an activated agreement (it has billing periods and possibly
 * invoices) and for one holding a deposit that is not voided (deleting would
 * unlink the payment). A Draft with a deposit is cancelled instead
 * (sales_setRentalAgreementStatus).
 *
 * @mcp destructive
 */
export const deleteRentalAgreement = defineServiceFn({
  input: z.looseObject({ rentalAgreementId: z.string() }),
  permission: Permissions.Sales.RentalAgreements.Full,
  async run(ctx, input) {
    const id = input.rentalAgreementId as string;
    const settled = await ctx.transaction(async (tx) => {
      const refusal = await service.deleteRentalAgreement(
        tx.asSystem.pg,
        ctx.company.id,
        id
      );
      if (!refusal) return { id };
      return refusal.category === "notFound"
        ? new NotFoundError({ message: refusal.message })
        : new RuleError({ message: refusal.message });
    });
    return settled.isErr() ? settled.error : settled.value;
  }
});

/**
 * List a rental agreement's lines, with each fleet unit and its item.
 *
 * @mcp read
 */
export const getRentalAgreementLines = defineServiceFn({
  input: z.looseObject({ rentalAgreementId: z.string() }),
  permission: Permissions.Sales.RentalAgreements.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalAgreementLines(
        ctx.asCaller.supabase,
        input.rentalAgreementId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a rental agreement line by id, with its fleet unit and item.
 *
 * @mcp read
 */
export const getRentalAgreementLine = defineServiceFn({
  input: z.looseObject({ rentalAgreementLineId: z.string() }),
  permission: Permissions.Sales.RentalAgreements.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalAgreementLine(
        ctx.asCaller.supabase,
        input.rentalAgreementLineId,
        ctx.company.id
      )
    );
  }
});

/**
 * Add a fleet unit to a Draft rental agreement.
 *
 * @remarks
 * The line's item and serial come from the fleet unit, never from the
 * input, so a line cannot name one unit and bill another's rates. A `rate`
 * left out starts from the customer's rate, else its customer type's, else
 * the item's, for the `rateUnit`. Refused when the agreement is not Draft.
 *
 * @param fixedAssetId - The fleet unit to rent. See
 *   sales_getRentableFleetAssets.
 * @param rateUnit - Whether `rate` is per Day, Week or Month.
 *
 * @mcp
 */
export const createRentalAgreementLine = defineServiceFn({
  input: z.looseObject({
    rentalAgreementId: z.string().min(1),
    fixedAssetId: z.string().min(1),
    rateUnit: z.enum(["Day", "Week", "Month"]),
    rate: z.number().min(0).optional(),
    fairValue: z.number().min(0).optional(),
    economicLifeMonths: z.number().int().gt(0).optional(),
    guaranteedResidualValue: z.number().min(0).optional(),
    unguaranteedResidualValue: z.number().min(0).optional()
  }),
  permission: Permissions.Sales.RentalAgreements.Create,
  async run(ctx, input) {
    // A create only creates: an `id` would make the upsert below change
    // an existing record instead.
    const { id: _id, ...fields } = input;
    return unwrap(
      ctx,
      await service.upsertRentalAgreementLine(
        ctx.asCaller.supabase,
        payload(ctx, fields).forCreate()
      )
    );
  }
});

/**
 * Change the line with `id` on a Draft rental agreement.
 *
 * @remarks
 * The line's item and serial come from the fleet unit, never from the
 * input. Refused when the agreement is not Draft, or when the line belongs
 * to another agreement than `rentalAgreementId`.
 *
 * @param fixedAssetId - The fleet unit on the line.
 * @param rateUnit - Whether `rate` is per Day, Week or Month.
 *
 * @mcp
 */
export const updateRentalAgreementLine = defineServiceFn({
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
      id: z.string().describe("The record to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Sales.RentalAgreements.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertRentalAgreementLine(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Remove a fleet unit from a Draft rental agreement.
 *
 * @remarks
 * Refused on an activated agreement, whose lines have billing periods
 * behind them: return the unit or cancel the agreement instead.
 *
 * @mcp destructive
 */
export const deleteRentalAgreementLine = defineServiceFn({
  input: z.looseObject({ rentalAgreementLineId: z.string() }),
  permission: Permissions.Sales.RentalAgreements.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteRentalAgreementLine(
        ctx.asCaller.supabase,
        input.rentalAgreementLineId,
        ctx.company.id
      )
    );
  }
});

/**
 * Every charge on the agreement's lines, with the line's fleet unit
 *
 * @mcp read
 */
export const getRentalAgreementCharges = defineServiceFn({
  input: z.looseObject({ rentalAgreementId: z.string() }),
  permission: Permissions.Sales.RentalAgreements.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalAgreementCharges(
        ctx.asCaller.supabase,
        input.rentalAgreementId,
        ctx.company.id
      )
    );
  }
});

/**
 * Add a charge to a unit on an open rental agreement.
 *
 * @remarks
 * A variable charge (damage, delivery, overage) on one unit of an open agreement.
 * Without `taxCodeId` the charge takes the agreement's code; a code sets
 * `taxPercent` to its rate on the charge date. An empty `taxCodeId` keeps
 * `taxPercent` with no code.
 *
 * @param taxCodeId - Omit for the agreement's code; empty for none.
 *
 * @mcp
 */
export const createRentalAgreementCharge = defineServiceFn({
  input: z.looseObject({
    rentalAgreementLineId: z.string().min(1),
    chargeDate: z.string().min(1),
    description: z.string().min(1),
    amount: z.number(),
    taxPercent: z.number().min(0).max(1),
    taxCodeId: z.string().optional(),
    invoiceSeparately: z.boolean().optional()
  }),
  permission: Permissions.Sales.RentalAgreements.Create,
  async run(ctx, input) {
    // A create only creates: an `id` would make the upsert below change
    // an existing record instead.
    const { id: _id, ...fields } = input;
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
        return new NotFoundError({
          message: "Rental agreement line not found",
          cause: line.error
        });
      }
      taxCodeId = line.data.rentalAgreement.taxCodeId ?? "";
    }
    const codes = await getTaxCodeInputs(client, companyId, [taxCodeId]);
    if (codes.error) {
      return new InternalError({
        message: "Failed to read the tax code",
        cause: codes.error
      });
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
    if (tax.error !== null) return new ValidationError({ message: tax.error });
    return unwrap(
      ctx,
      await service.upsertRentalAgreementCharge(
        client,
        payload(ctx, { ...fields, ...tax.data }).forCreate()
      )
    );
  }
});

/**
 * Change the charge with `id` on an open rental agreement.
 *
 * @remarks
 * A variable charge (damage, delivery, overage) on one unit of an open agreement
 *
 * @mcp
 */
export const updateRentalAgreementCharge = defineServiceFn({
  input: z
    .looseObject({
      rentalAgreementLineId: z.string().min(1),
      chargeDate: z.string().min(1),
      description: z.string().min(1),
      amount: z.number(),
      taxPercent: z.number().min(0).max(1),
      invoiceSeparately: z.boolean().optional(),
      id: z.string().describe("The record to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Sales.RentalAgreements.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertRentalAgreementCharge(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Delete a charge from an open rental agreement.
 *
 * @remarks
 * Only an open (Draft or Active) agreement's charges can be removed. A charge
 * that has been invoiced stays: void or delete the invoice first.
 *
 * @mcp destructive
 */
export const deleteRentalAgreementCharge = defineServiceFn({
  input: z.looseObject({ rentalAgreementChargeId: z.string() }),
  permission: Permissions.Sales.RentalAgreements.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteRentalAgreementCharge(
        ctx.asCaller.supabase,
        input.rentalAgreementChargeId,
        ctx.company.id
      )
    );
  }
});

/**
 * Every billing period of the agreement's lines, oldest first
 *
 * @mcp read
 */
export const getRentalBillingPeriods = defineServiceFn({
  input: z.looseObject({ rentalAgreementId: z.string() }),
  permission: Permissions.Sales.RentalAgreements.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalBillingPeriods(
        ctx.asCaller.supabase,
        input.rentalAgreementId,
        ctx.company.id
      )
    );
  }
});

/**
 * Fleet units free to put on a new line
 *
 * @mcp read
 */
export const getRentableFleetAssets = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Sales.RentalAgreements.View,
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

/**
 * Get an item's day, week and month rental rates for a currency.
 *
 * @remarks
 * Data is null when the item has no rates in that currency.
 *
 * @mcp read
 */
export const getItemRentalRate = defineServiceFn({
  input: z.looseObject({ itemId: z.string(), currencyCode: z.string() }),
  permission: Permissions.Sales.RentalAgreements.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemRentalRate(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id,
        input.currencyCode
      )
    );
  }
});

/**
 * Set an item's day, week and month rental rates for a currency.
 *
 * @remarks
 * One set of rates per item and currency: an existing set is replaced. A
 * rate left out is cleared.
 *
 * @mcp
 */
export const upsertItemRentalRate = defineServiceFn({
  input: z.looseObject({
    itemId: z.string().min(1),
    currencyCode: z.string().min(1),
    dayRate: z.number().min(0).optional(),
    weekRate: z.number().min(0).optional(),
    monthRate: z.number().min(0).optional()
  }),
  permission: Permissions.Sales.RentalAgreements.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertItemRentalRate(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpsert()
      )
    );
  }
});

/**
 * Get the rental rate each item starts at on a rental line for a customer.
 *
 * @remarks
 * Per frequency: the customer's own rate, else its customer type's, else
 * the item's, in effect on `asOf`. Keyed by item id.
 *
 * @param asOf - The day the rates must be in effect (YYYY-MM-DD).
 *
 * @mcp read
 */
export const getDefaultRentalRates = defineServiceFn({
  input: z.looseObject({
    customerId: z.string(),
    currencyCode: z.string(),
    asOf: z.string(),
    itemIds: z.array(z.string())
  }),
  permission: Permissions.Sales.RentalAgreements.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await utils.getDefaultRentalRates(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the customer-specific rental rates of an item, oldest first, with the customer and customer type.
 *
 * @mcp read
 */
export const getCustomerItemRentalRates = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: Permissions.Sales.RentalAgreements.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerItemRentalRates(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a customer rental rate by id.
 *
 * @mcp read
 */
export const getCustomerItemRentalRate = defineServiceFn({
  input: z.looseObject({ customerItemRentalRateId: z.string() }),
  permission: Permissions.Sales.RentalAgreements.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerItemRentalRate(
        ctx.asCaller.supabase,
        input.customerItemRentalRateId,
        ctx.company.id
      )
    );
  }
});

/**
 * Create or change a customer's rental rate for an item.
 *
 * @remarks
 * Send `id` to change that rate; without it a new rate is created. A rate
 * belongs to one customer, or to one customer type when no `customerId` is
 * given. A second rate for the same customer or type, item and currency is
 * refused. A rate left out is cleared.
 *
 * @param customerTypeId - Used only when no `customerId` is given.
 * @param validFrom - The first day the rate applies (YYYY-MM-DD).
 * @param validTo - The last day the rate applies (YYYY-MM-DD).
 *
 * @mcp
 */
export const upsertCustomerItemRentalRate = defineServiceFn({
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
  permission: Permissions.Sales.RentalAgreements.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomerItemRentalRate(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpsert()
      )
    );
  }
});

/**
 * Delete a customer's rental rate for an item.
 *
 * @remarks
 * Deletes the rate with `customerItemRentalRateId`. Fails when none has
 * that id.
 *
 * @mcp destructive
 */
export const deleteCustomerItemRentalRate = defineServiceFn({
  input: z.looseObject({ customerItemRentalRateId: z.string() }),
  permission: Permissions.Sales.RentalAgreements.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteCustomerItemRentalRate(
        ctx.asCaller.supabase,
        input.customerItemRentalRateId,
        ctx.company.id
      )
    );
  }
});

/**
 * Customer payments held against the agreement — deposits and refunds
 *
 * @mcp read
 */
export const getRentalAgreementDeposits = defineServiceFn({
  input: z.looseObject({ rentalAgreementId: z.string() }),
  permission: Permissions.Sales.RentalAgreements.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalAgreementDeposits(
        ctx.asCaller.supabase,
        input.rentalAgreementId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the shipments and receipts of a rental agreement.
 *
 * @mcp read
 */
export const getRentalAgreementRelatedDocuments = defineServiceFn({
  input: z.looseObject({ rentalAgreementId: z.string() }),
  permission: Permissions.Sales.RentalAgreements.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalAgreementRelatedDocuments(
        ctx.asCaller.supabase,
        input.rentalAgreementId,
        ctx.company.id
      )
    );
  }
});

/**
 * Lists contracts with their customer, value invoiced to date and next invoice date
 *
 * @mcp read
 */
export const getContracts = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Sales.ServiceContracts.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getContracts(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Gets one contract with its customer, value invoiced to date and next invoice date
 *
 * @mcp read
 */
export const getContract = defineServiceFn({
  input: z.looseObject({ customerContractId: z.string() }),
  permission: Permissions.Sales.ServiceContracts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getContract(
        ctx.asCaller.supabase,
        input.customerContractId,
        ctx.company.id
      )
    );
  }
});

/**
 * Lists a contract's lines with their service items
 *
 * @mcp read
 */
export const getContractLines = defineServiceFn({
  input: z.looseObject({ customerContractId: z.string() }),
  permission: Permissions.Sales.ServiceContracts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getContractLines(
        ctx.asCaller.supabase,
        input.customerContractId,
        ctx.company.id
      )
    );
  }
});

/**
 * Gets one contract line with its service item
 *
 * @mcp read
 */
export const getContractLine = defineServiceFn({
  input: z.looseObject({ customerContractLineId: z.string() }),
  permission: Permissions.Sales.ServiceContracts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getContractLine(
        ctx.asCaller.supabase,
        input.customerContractLineId,
        ctx.company.id
      )
    );
  }
});

/**
 * Build a part CLIN: a job for the line's part.
 *
 * @remarks
 * The job is charged to the task the user picks under the line's project
 * and linked to the CLIN. It consumes to the project and
 * gets its own Make to Order plan line on the task, so the user sets nothing
 * but the task, quantity, due date and location. Only a line that names a
 * part, on an Active contract.
 *
 * @mcp
 */
export const buildContractLineJob = defineServiceFn({
  input: contractLineBuildValidator.extend({
    customerContractId: z.string(),
    customerContractLineId: z.string()
  }),
  permission: Permissions.all(
    Permissions.Sales.ServiceContracts.Edit,
    Permissions.Production.Jobs.Create
  ),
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
      return new NotFoundError({
        message: "The line was not found",
        cause: line.error ?? contract.error
      });
    }
    if (line.data.item?.type !== "Part") {
      return new RuleError({
        message: "Only a line that names a part is built"
      });
    }
    if (contract.data.status !== "Active") {
      return new RuleError({
        message: "Confirm the contract before you build"
      });
    }
    const projectId = line.data.projectId ?? contract.data.projectId;
    if (!projectId)
      return new RuleError({ message: "The line has no project" });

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

/**
 * Gets a contract's persisted invoice schedule: planned invoices with their lines, and the cancellation credits that sit on a memo instead of an invoice
 *
 * @remarks
 * An unedited Draft stores no schedule: `planned` then holds the schedule
 * the contract page shows, planned live from the lines. Each of its invoices
 * and rows has a `ref`, which `sales_editContractSchedule` takes in place of
 * an id. `planned` is null once a schedule is stored.
 *
 * @mcp read
 */
export const getContractInvoiceSchedule = defineServiceFn({
  input: z.looseObject({ customerContractId: z.string() }),
  permission: Permissions.Sales.ServiceContracts.View,
  async run(ctx, input) {
    const schedule = await service.getContractInvoiceSchedule(
      ctx.asCaller.supabase,
      input.customerContractId,
      ctx.company.id
    );
    if (schedule.error) {
      return new InternalError({
        message: "Failed to load the invoice schedule",
        cause: schedule.error
      });
    }
    const planned = await service.plannedContractSchedule(
      ctx,
      input.customerContractId,
      schedule.data.invoices.length
    );
    if (planned.error) {
      return new InternalError({
        message: "Failed to plan the schedule",
        cause: planned.error
      });
    }
    return { ...schedule.data, planned: planned.data };
  }
});

/**
 * Edit a Draft contract's invoice schedule.
 *
 * @remarks
 * One edit, as on the contract's invoice grid: `move` an invoice to another
 * date, `split` a row into installments, `merge` one invoice into another,
 * `moveLine` a row to another date, `setAmount` of one line on one invoice
 * (0 removes it), `addInvoice`, or `delete` an invoice. Only Planned invoices
 * change. The first edit stores the schedule. Money only moves: what a line
 * no longer invoices is its residual, shown on the contract until it is
 * placed again or the schedule is reset. An edit that would leave the
 * schedule with no invoice is refused: reset it instead. An invoice or row
 * of an unedited Draft is named by its `ref` from
 * sales_getContractInvoiceSchedule.
 *
 * @param customerContractId - The Draft contract. See sales_getContracts.
 * @param edit - The edit, by `intent`.
 *
 * @mcp
 */
export const editContractSchedule = defineServiceFn({
  input: z.object({
    customerContractId: z.string().min(1),
    edit: contractScheduleEditValidator
  }),
  permission: Permissions.Sales.ServiceContracts.Edit,
  async run(ctx, { customerContractId, edit }) {
    const result = await service.postContract(ctx, {
      type: "edit-schedule",
      customerContractId,
      asOf: await service.companyToday(ctx),
      edit
    });
    if (result.error) {
      return result.error.category === "internal"
        ? new InternalError({
            message: "Failed to edit the invoice schedule",
            cause: result.error
          })
        : result.error;
    }
    return { customerContractId };
  }
});

/**
 * Reset a Draft contract's invoice schedule.
 *
 * @remarks
 * Throws the schedule edits away: the schedule is planned from the lines
 * again.
 *
 * @param customerContractId - The Draft contract. See sales_getContracts.
 *
 * @mcp
 */
export const resetContractSchedule = defineServiceFn({
  input: z.object({ customerContractId: z.string().min(1) }),
  permission: Permissions.Sales.ServiceContracts.Edit,
  async run(ctx, { customerContractId }) {
    const result = await service.postContract(ctx, {
      type: "reset-schedule",
      customerContractId,
      asOf: await service.companyToday(ctx)
    });
    if (result.error) {
      return result.error.category === "internal"
        ? new InternalError({
            message: "Failed to reset the invoice schedule",
            cause: result.error
          })
        : result.error;
    }
    return { customerContractId };
  }
});

/**
 * Lists a contract's amendments, oldest first, with the lines each one added or replaced
 *
 * @mcp read
 */
export const getContractAmendments = defineServiceFn({
  input: z.looseObject({ customerContractId: z.string() }),
  permission: Permissions.Sales.ServiceContracts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getContractAmendments(
        ctx.asCaller.supabase,
        input.customerContractId,
        ctx.company.id
      )
    );
  }
});

/**
 * Lists the statuses of a customer's contracts, from which a new contract's type is suggested
 *
 * @mcp read
 */
export const getCustomerContractStatuses = defineServiceFn({
  input: z.looseObject({ customerId: z.string() }),
  permission: Permissions.Sales.ServiceContracts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomerContractStatuses(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.customerId
      )
    );
  }
});

/**
 * Add a line to a Draft contract.
 *
 * @remarks
 * Adds a line to a Draft contract. On a service contract the item must be a
 * Service item. To change a line, use sales_updateContractLine.
 *
 * @mcp
 */
export const createContractLine = defineServiceFn({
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
  permission: Permissions.Sales.ServiceContracts.Create,
  async run(ctx, input) {
    // Cost Plus and Percent Complete need the project revenue feature.
    const upgrade = await service.projectRevenueRefusal(ctx.company.id, [
      input
    ]);
    if (upgrade) return new EntitlementError({ message: upgrade });
    const saved = await service.insertContractLine(
      ctx.asCaller.supabase,
      // Written under the contract's lock, so a Confirm cannot commit
      // between the Draft check and the insert.
      ctx.asSystem.pg,
      payload(ctx, input).forCreate()
    );
    return service.contractLineWriteResult(ctx, saved);
  }
});

/**
 * Change a line on a Draft contract.
 *
 * @remarks
 * Changes a line on a Draft contract. A field left out keeps the line's
 * value, as a setup grid cell edit does: the billing terms, CLIN number,
 * funding and tax code included; a null or empty one is cleared. Switching to
 * One-time drops the rate unit; a Recurring line with none takes the
 * contract's billing frequency.
 * The whole line is then checked as the line form checks it. On a service
 * contract the item must be a Service item. Refused as a conflict when
 * another save changed the line while this one ran; read it again and resend.
 *
 * @param id - The line to change. See sales_getContractLines.
 * @param customerContractId - The line's Draft contract.
 *
 * @mcp
 */
export const updateContractLine = defineServiceFn({
  input: z
    .looseObject({
      customerContractId: z.string().min(1),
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
      id: z.string()
    })
    .partial()
    .required({ id: true, customerContractId: true }),
  permission: Permissions.Sales.ServiceContracts.Edit,
  async run(ctx, { id, customerContractId, ...changes }) {
    const client = ctx.asCaller.supabase;
    const [stored, contract] = await Promise.all([
      service.getContractLine(client, id, ctx.company.id),
      service.getContract(client, customerContractId, ctx.company.id)
    ]);
    if (stored.error || stored.data.customerContractId !== customerContractId) {
      return new NotFoundError({
        message: "The line was not found",
        cause: stored.error
      });
    }
    if (contract.error) {
      return new NotFoundError({
        message: "The contract was not found",
        cause: contract.error
      });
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
      return new ValidationError({
        message: issue
          ? `${issue.path.join(".") || "line"}: ${issue.message}`
          : "The line is not valid"
      });
    }
    const { id: _id, ...line } = merged.data;
    // Cost Plus and Percent Complete need the project revenue feature.
    const upgrade = await service.projectRevenueRefusal(ctx.company.id, [line]);
    if (upgrade) return new EntitlementError({ message: upgrade });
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

/**
 * Draft a contract's project billing invoices.
 *
 * @remarks
 * Per Active contract with a started billing line (Time & Materials or Cost
 * Plus), one Draft invoice for the Unbilled items posted on or before the
 * latest billing period end that has passed by `asOf`, within each line's
 * funding (`create-project-billing-invoices`). A contract that fails is
 * reported in `failures`; the others still draft.
 *
 * @param asOf - The day to bill up to, `YYYY-MM-DD` in the company's timezone.
 * @param customerContractId - Draft one contract only.
 *
 * @mcp
 */
export const createProjectBillingInvoices = defineServiceFn({
  input: service.createProjectBillingInvoicesInput,
  permission: service.createProjectBillingInvoicesPermission,

  async run(ctx, input) {
    return run(ctx, "create-project-billing-invoices", () =>
      service.createProjectBillingInvoices(ctx, input)
    );
  }
});

/**
 * Generate a contract line's billable items.
 *
 * @remarks
 * The line's items for the ledger rows posted up to today that have none
 * yet: work posted before the line existed, or rows the job SQL wrote. A Time
 * & Materials line runs the T&M backfill (`generate-contract-billable-items`);
 * a Cost Plus line runs the commercial generator, which needs the Project
 * Revenue feature.
 *
 * @mcp
 */
export const generateContractBillableItems = defineServiceFn({
  input: z.object({
    customerContractId: z.string(),
    customerContractLineId: z.string()
  }),
  permission: Permissions.Sales.ServiceContracts.Edit,

  async run(ctx, { customerContractId, customerContractLineId }) {
    const companyId = ctx.company.id;
    const line = await service.getContractLine(
      ctx.asCaller.supabase,
      customerContractLineId,
      companyId
    );
    if (line.error || line.data.customerContractId !== customerContractId) {
      return new NotFoundError({
        message: "The line was not found",
        cause: line.error
      });
    }
    const through = await service.companyToday(ctx);

    if (line.data.billingMethod === "Cost Plus") {
      const generating = await Result.tryPromise({
        try: () =>
          generateCostPlusItems(ctx.asSystem.pg, {
            companyId,
            userId: ctx.auditUserId,
            through,
            customerContractLineId
          }),
        catch: (error) => error
      });
      if (generating.isErr()) {
        logger.error("Failed to generate Cost Plus items", {
          companyId,
          customerContractLineId,
          error: generating.error
        });
        return new InternalError({
          message: "Failed to generate billable items",
          cause: generating.error
        });
      }
      const result = generating.value;
      if (result.gated) {
        return new EntitlementError({
          message: defaultUpgradeMessage(
            resolveRequirement({ feature: "PROJECT_REVENUE" })
          )
        });
      }
      return { generated: result.generated };
    }

    const result = await run(ctx, "generate-contract-billable-items", () =>
      service.generateContractBillableItems(ctx, {
        customerContractLineId,
        through
      })
    );
    if (isServiceError(result)) {
      logger.error("Failed to generate billable items", {
        companyId,
        customerContractLineId,
        error: result
      });
    }
    return result;
  }
});

// ---------------------------------------------------------------------------
// Project contracts: research flags, funding, bill rates, billing invoices

/**
 * Set a contract's R&D tax flags.
 *
 * @remarks
 * Tax facts, not terms, so they change in any status. A flag left out keeps
 * its value. `researchFunded` null means the default: funded when the
 * contract has a Cost Plus or Time & Materials line.
 *
 * @mcp
 */
export const updateContractResearchFlags = defineServiceFn({
  input: z.object({
    id: z.string(),
    researchFunded: z.boolean().nullable().optional(),
    paymentContingentOnSuccess: z.boolean().optional(),
    contractorRetainsRights: z.boolean().optional()
  }),
  permission: Permissions.Sales.ServiceContracts.Edit,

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
      return new RuleError({
        message: update.error.message || "Failed to update the research flag",
        cause: update.error
      });
    }
    return { id: input.id };
  }
});

/**
 * List the funding actions of billing lines.
 *
 * @remarks
 * The contract modifications of Time & Materials and Cost Plus lines, by
 * funded date.
 *
 * @mcp read
 */
export const getContractFundingActions = defineServiceFn({
  input: z.object({ lineIds: z.array(z.string()) }),
  permission: Permissions.Sales.ServiceContracts.View,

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

/**
 * List the bill rates of a contract line.
 *
 * @remarks
 * Per labor category and per employee, newest first.
 *
 * @mcp read
 */
export const getContractLaborRates = defineServiceFn({
  input: z.object({ customerContractLineId: z.string() }),
  permission: Permissions.Sales.ServiceContracts.View,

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

/**
 * Create or change a bill rate of a contract line.
 *
 * @remarks
 * For a labor category or an employee. Rates change at any time, also on an
 * Active contract. Only a Time & Materials line has bill rates.
 *
 * @mcp
 */
export const upsertContractLaborRate = defineServiceFn({
  input: contractLaborRateValidator,
  permission: Permissions.Sales.ServiceContracts.Edit,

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

/**
 * Delete a bill rate of a contract line.
 *
 * @mcp destructive
 */
export const deleteContractLaborRate = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Sales.ServiceContracts.Edit,

  async run(ctx, { id }) {
    const result = await service.deleteContractLaborRate(
      ctx.asCaller.supabase,
      id,
      ctx.company.id
    );
    if (result.error) {
      return new RuleError({
        message: result.error.message || "Failed to delete the bill rate",
        cause: result.error
      });
    }
    return { id };
  }
});

/**
 * Get the funding position of billing lines.
 *
 * @remarks
 * Billed, unbilled, incurred cost and the cost of the last 90 days, on
 * `asOf` (today in the company's timezone when left out).
 *
 * @mcp read
 */
export const getContractLineFunding = defineServiceFn({
  input: z.object({
    lineIds: z.array(z.string()),
    asOf: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
  }),
  permission: Permissions.Sales.ServiceContracts.View,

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

/**
 * Change the funding of a billing line.
 *
 * @remarks
 * The funded amount and cost, the ceiling and the notice terms, on a Draft
 * or Active contract; nothing else on the line changes. In DCAA mode the
 * funding actions own the funded cost and amount.
 *
 * @mcp
 */
export const updateContractLineFunding = defineServiceFn({
  input: contractLineFundingValidator,
  permission: Permissions.Sales.ServiceContracts.Edit,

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

/**
 * Add or change a funding action of a billing line.
 *
 * @remarks
 * A contract modification, on a Draft or Active contract, then the line's
 * funded totals, in one transaction. Refuses a Fixed line.
 *
 * @param id - The funding action to change. Leave it out to add one. See sales_getContractFundingActions.
 * @param customerContractLineId - The Time & Materials or Cost Plus line. See sales_getContractLines.
 * @param modificationNumber - The contract modification that funds it.
 * @param fundedDate - When it was funded (YYYY-MM-DD).
 * @param acrn - The accounting classification reference number: 2 capital letters or digits.
 * @param fundedCost - The cost it funds, in the contract currency.
 * @param fundedFee - The fee it funds, in the contract currency.
 * @param expiresOn - When the funds expire (YYYY-MM-DD).
 *
 * @mcp
 */
export const upsertContractFunding = defineServiceFn({
  input: customerContractFundingValidator,
  permission: Permissions.Sales.ServiceContracts.Edit,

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

/**
 * Delete a funding action of a billing line.
 *
 * @remarks
 * On a Draft or Active contract, then the line's funded totals, in one
 * transaction. Refuses a Fixed line.
 *
 * @param id - The funding action. See sales_getContractFundingActions.
 *
 * @mcp destructive
 */
export const deleteContractFunding = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: Permissions.Sales.ServiceContracts.Full,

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

/**
 * List a contract's project billing invoices.
 *
 * @remarks
 * The sales invoices that bill its Time & Materials and Cost Plus lines,
 * each with the lines' billed total, newest first.
 *
 * @mcp read
 */
export const getContractProjectBillingInvoices = defineServiceFn({
  input: z.object({ customerContractId: z.string() }),
  permission: Permissions.Sales.ServiceContracts.View,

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

/**
 * Get the backup of a project billing invoice.
 *
 * @remarks
 * Every billable item it billed, with the ledger row's posting date, cost
 * type, employee, labor category, hours and document, and the billing
 * element. A burden item carries its pool, fiscal year, rate and base.
 * Reconciles the invoice to the books (DFARS 252.242-7006).
 *
 * @mcp read
 */
export const getProjectBillingBackup = defineServiceFn({
  input: z.object({ salesInvoiceId: z.string() }),
  permission: Permissions.Sales.ServiceContracts.View,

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

// --- Sales rules (SALES_RULES, @carbon/ee) -----------------------------------

/**
 * Create a sales rule.
 *
 * @remarks
 * Needs sales rules (the SALES_RULES feature). The rule is checked when an
 * item is added to a line on each chosen surface: when the line does not meet
 * its conditions, an `error` rule blocks the line and a `warn` rule asks the
 * person to acknowledge it. With no item types
 * and no item groups the rule covers every item; `sales_assignSalesRule`
 * pins it to single items as well. A name another sales rule has is refused.
 *
 * @param name - The rule's name, unique among sales rules.
 * @param description - What the rule is for.
 * @param message - What the person sees when the rule fires. `{token}` puts a value in, for example `{customer.location.countryCode}`.
 * @param severity - error blocks the line; warn asks for an acknowledgement.
 * @param filteredItemTypes - The item types it covers (Part, Material, Tool, Consumable, Service). Left out with no item groups: every item.
 * @param filteredItemGroupIds - The item groups it covers. See items_getItemPostingGroups.
 * @param filteredItemMatchAll - true: an item must match both the types and the groups. Default false: either.
 * @param active - Default true.
 * @param surfaces - Where it is checked: quoteLine, salesOrderLine, salesInvoiceLine.
 * @param conditionAst - What a line must meet; the rule fires when it does not. `kind` all, any or none of `conditions` must hold. Each condition is `{ field, op, value }`, for example `{ field: "customer.location.countryCode", op: "in", value: ["US"] }` for US ship-to only. Fields: item.type, item.replenishmentSystem, item.itemTrackingType, item.itemPostingGroupId, transaction.quantity, customer.customerTypeId, customer.customerStatusId, customer.location.countryCode (the ship-to country, ISO alpha-2), item.customFields.<key>, customer.customFields.<key>. Operators: eq, neq, in, notIn, isSet, isNotSet, and gt, lt for a number.
 *
 * @mcp
 */
export const createSalesRule = defineServiceFn({
  input: salesRuleInputValidator,
  permission: Permissions.Sales.SalesRules.Create,

  async run(ctx, input) {
    const created = await Result.tryPromise({
      try: async () =>
        unwrap(
          ctx,
          await upsertEnforcementRule(
            ctx.asCaller.supabase,
            "sales",
            ctx.company.id,
            { ...service.salesRuleRow(input), createdBy: ctx.auditUserId }
          )
        ),
      catch: (error) => error
    });
    if (created.isErr()) {
      return service.salesRulesEntitlementRefusal(ctx, created.error);
    }
    return created.value;
  }
});

/**
 * Replace a sales rule.
 *
 * @remarks
 * Needs sales rules (the SALES_RULES feature). Takes the whole rule, as the
 * rule form sends it: a field left out takes its default (no description, no
 * item filters, active).
 *
 * @param id - The sales rule. See shared_getEnforcementRules with family sales.
 * @param name - The rule's name, unique among sales rules.
 * @param description - What the rule is for.
 * @param message - What the person sees when the rule fires. `{token}` puts a value in, for example `{customer.location.countryCode}`.
 * @param severity - error blocks the line; warn asks for an acknowledgement.
 * @param filteredItemTypes - The item types it covers (Part, Material, Tool, Consumable, Service). Left out with no item groups: every item.
 * @param filteredItemGroupIds - The item groups it covers. See items_getItemPostingGroups.
 * @param filteredItemMatchAll - true: an item must match both the types and the groups. Default false: either.
 * @param active - Default true.
 * @param surfaces - Where it is checked: quoteLine, salesOrderLine, salesInvoiceLine.
 * @param conditionAst - What a line must meet, as for sales_createSalesRule.
 *
 * @mcp
 */
export const updateSalesRule = defineServiceFn({
  input: salesRuleUpdateInputValidator,
  permission: Permissions.Sales.SalesRules.Edit,

  async run(ctx, { id, ...input }) {
    const refused = await refuseUnlessOwned(ctx, "enforcementRule", {
      id,
      family: "sales"
    });
    if (refused) return refused;
    const updated = await Result.tryPromise({
      try: async () =>
        unwrap(
          ctx,
          await upsertEnforcementRule(
            ctx.asCaller.supabase,
            "sales",
            ctx.company.id,
            { ...service.salesRuleRow(input), id, updatedBy: ctx.auditUserId }
          )
        ),
      catch: (error) => error
    });
    if (updated.isErr()) {
      return service.salesRulesEntitlementRefusal(ctx, updated.error);
    }
    return updated.value;
  }
});

/**
 * Delete a sales rule.
 *
 * @remarks
 * Needs sales rules (the SALES_RULES feature). Its item pins go with it; the
 * acknowledgements already recorded stay.
 *
 * @param id - The sales rule. See shared_getEnforcementRules with family sales.
 *
 * @mcp destructive
 */
export const deleteSalesRule = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: Permissions.Sales.SalesRules.Full,

  async run(ctx, { id }) {
    const refused = await refuseUnlessOwned(ctx, "enforcementRule", {
      id,
      family: "sales"
    });
    if (refused) return refused;
    const deleting = await Result.tryPromise({
      try: async () =>
        unwrap(
          ctx,
          await deleteEnforcementRule(
            ctx.asCaller.supabase,
            "sales",
            id,
            ctx.company.id
          )
        ),
      catch: (error) => error
    });
    if (deleting.isErr()) {
      return service.salesRulesEntitlementRefusal(ctx, deleting.error);
    }
    const deleted = deleting.value;
    if (isServiceError(deleted)) return deleted;
    return { id };
  }
});

/**
 * Pin a sales rule to an item.
 *
 * @remarks
 * Needs sales rules (the SALES_RULES feature). The rule then also covers the
 * item, whatever its item filters say. A pin the item already has is refused.
 *
 * @param ruleId - The sales rule. See shared_getEnforcementRules with family sales.
 * @param itemId - The item.
 *
 * @mcp
 */
export const assignSalesRule = defineServiceFn({
  input: z.object({ ruleId: z.string().min(1), itemId: z.string().min(1) }),
  permission: Permissions.Sales.SalesRules.Edit,

  async run(ctx, { ruleId, itemId }) {
    const foreignRule = await refuseUnlessOwned(ctx, "enforcementRule", {
      id: ruleId,
      family: "sales"
    });
    if (foreignRule) return foreignRule;
    const foreignItem = await refuseUnlessOwned(ctx, "item", { id: itemId });
    if (foreignItem) return foreignItem;
    const pinning = await Result.tryPromise({
      try: async () =>
        unwrap(
          ctx,
          await eeAssignSalesRule(ctx.asCaller.supabase, {
            itemId,
            ruleId,
            companyId: ctx.company.id,
            createdBy: ctx.auditUserId
          })
        ),
      catch: (error) => error
    });
    if (pinning.isErr()) {
      return service.salesRulesEntitlementRefusal(ctx, pinning.error);
    }
    const pinned = pinning.value;
    if (isServiceError(pinned)) return pinned;
    return { ruleId, itemId };
  }
});

/**
 * Remove a sales rule's pin from an item.
 *
 * @remarks
 * Needs sales rules (the SALES_RULES feature). The rule still covers the item
 * when its item filters do.
 *
 * @param ruleId - The sales rule. See shared_getEnforcementRules with family sales.
 * @param itemId - The pinned item.
 *
 * @mcp
 */
export const unassignSalesRule = defineServiceFn({
  input: z.object({ ruleId: z.string().min(1), itemId: z.string().min(1) }),
  permission: Permissions.Sales.SalesRules.Edit,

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
      return new InternalError({
        message: "Failed to read the pin",
        cause: pin.error
      });
    }
    if (!pin.data) {
      return new NotFoundError({
        message: "The item is not pinned to this rule"
      });
    }
    const unpinning = await Result.tryPromise({
      try: async () =>
        unwrap(
          ctx,
          await eeUnassignSalesRule(ctx.asCaller.supabase, {
            itemId,
            ruleId,
            companyId: ctx.company.id
          })
        ),
      catch: (error) => error
    });
    if (unpinning.isErr()) {
      return service.salesRulesEntitlementRefusal(ctx, unpinning.error);
    }
    const unpinned = unpinning.value;
    if (isServiceError(unpinned)) return unpinned;
    return { ruleId, itemId };
  }
});
