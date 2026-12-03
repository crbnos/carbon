// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { CarbonError, defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, unwrap } from "@carbon/api/service-tools.server";
import { CONTROLLED_ENVIRONMENT } from "@carbon/auth";
import { logOwnershipTransfer } from "@carbon/auth/auth-events.server";
import { hashApiKey } from "@carbon/auth/auth.server";
import { isCompanyOwner } from "@carbon/auth/company.server";
import { anyOf, ownershipTransferRefusal } from "@carbon/database/access";
import { rows } from "@carbon/database/row-schemas";
import {
  blockSchema,
  COMPANY_MERGE_FIELDS,
  collectSectionIds,
  DOCUMENT_EDIT_TYPES,
  type DocumentBlock,
  type DocumentSettings,
  type DocumentTheme,
  diffDocumentEdit,
  documentSectionPlacementSchema,
  documentSettingsSchema,
  documentTemplateTypeSchema,
  sectionConfigSchema,
  themeSchema,
  unknownVariables,
  validateDocumentEdit,
  validateTemplateText,
  withoutDocumentValues
} from "@carbon/documents/template";
import { PART_NUMBER_DISPLAYS } from "@carbon/documents/utils";
import { integrations as availableIntegrations } from "@carbon/ee";
import {
  getUnmappedRequiredAccounts,
  getUnmappedTaxCodes,
  JOURNAL_ENTRY_SOURCE_TYPES,
  loadReverseChargeCodeIds,
  POSTING_POLICY,
  suggestAccountMatchesWithAI,
  upsertAccountMappings,
  upsertDimensionValueMapping,
  upsertTaxCodeMappings,
  validateDimensionSlots
} from "@carbon/ee/accounting";
import { deleteApiKey, saveApiKey } from "@carbon/ee/api-keys.server";
import {
  disableAuditLog,
  enableAuditLog,
  getArchiveDownloadUrl
} from "@carbon/ee/audit.server";
import { updateConsoleSetting } from "@carbon/ee/console.server";
import { EntitlementError } from "@carbon/ee/entitlements.server";
import { getIntegrationServerHooks } from "@carbon/ee/hooks.server";
import {
  disconnectConnection,
  readConnection,
  renameConnection
} from "@carbon/ee/integrations/connections";
import type { OeeDevice } from "@carbon/ee/oee";
import {
  deleteWorkCenterDevice,
  upsertWorkCenterDevice
} from "@carbon/ee/oee.server";
import { ONSHAPE_V2_INTEGRATION_ID } from "@carbon/ee/onshape";
import { subjectGates } from "@carbon/ee/permission-grants";
import { grantWriteRefusal } from "@carbon/ee/permissions.server";
import { isIntegrationWhitelisted } from "@carbon/ee/plan";
import { companyHasFeature } from "@carbon/ee/plan.server";
import { updateRequireMfaSetting } from "@carbon/ee/two-factor.server";
import { trigger } from "@carbon/jobs";
import {
  getCompanyTemplate,
  getDocumentEdit
} from "@carbon/lib/document-edit.server";
import { getLogger } from "@carbon/logger";
import {
  createPrintJob,
  deleteLabelTemplate,
  deletePrinterRoute,
  getPrinterApiKey,
  getPrintingSettings,
  getPrintJob,
  getPrintJobContent,
  labelTemplateValidator,
  locationPrinterContexts,
  type PrintingSettings,
  printerRouteValidator,
  reprintValidator,
  setContextAssignment,
  setPrinterApiKey,
  updateAssignmentValidator,
  updatePrintingSettings,
  upsertLabelTemplate,
  upsertPrinterRoute
} from "@carbon/printing";
import { invalidatePrinterCache } from "@carbon/printing/printing.server";
import type { JSONContent } from "@carbon/react";
import { getStripeConnectAccountId } from "@carbon/stripe/send-sales-invoice.server";
import { getBillingPortalRedirectUrl } from "@carbon/stripe/stripe.server";
import { formatDateTimeInZone } from "@carbon/utils/date";
import { datetime } from "@carbon/utils/datetime";
import { NOT_APPLIED_CODE } from "@carbon/utils/error-reason";
import { isUniqueViolation } from "@carbon/utils/errors";
import { canResendToPrinter } from "@carbon/utils/labels";
import { unchecked } from "@carbon/utils/object";
import { requireAffected } from "@carbon/utils/require-affected";
import { parseTime } from "@internationalized/date";
import { nanoid } from "nanoid";
import { z } from "zod";
import { plmReleaseControl } from "~/modules/items/items.models";
import { notifyScheduleInputsChanged } from "~/modules/production/production.service";
import { deliveryDateControlTypes } from "~/modules/shared/shared.models";
import {
  getCompanyTimeZone,
  invalidateCompanyTimeZone,
  invokePosting,
  isActiveCompanyEmployee,
  refuseKeyWithout,
  refuseUnlessOwned
} from "~/modules/shared/shared.service";
import { sendMfaRequiredEmails } from "~/services/mfa-email.server";
import * as accountingPostings from "../accounting/accounting.service";
import { fromServerFn, getCustomFieldsSchemas } from "../shared/shared.service";
import { grantsSchema } from "../users/users.models";
import {
  accountMappingEntrySchema,
  apiKeyValidator,
  calculatedShelfLifeInputScopes,
  companyDetailsValidator,
  companyValidator,
  customFieldInputValidator,
  dimensionSlotEntrySchema,
  dimensionValueMappingEntrySchema,
  expiredEntityPolicies,
  incompletePickingListPolicies,
  inheritableInvoiceAutomations,
  kanbanLabelSizes,
  kanbanOutputTypes,
  purchasePriceUpdateTimingTypes,
  returnPickedMaterialTimings,
  serialNumberTimings,
  subsidiaryValidator,
  taxCodeMappingEntrySchema,
  timekeepingControlsModes,
  timesheetTimecardChecks,
  weekNumberings
} from "./settings.models";
import * as service from "./settings.service";
import {
  customFieldNames,
  DOCUMENT_EDIT_RECORDS,
  DOCUMENT_TERMS_FIELD,
  documentEditPermissions
} from "./settings.utils";

const logger = getLogger("erp", "settings");
// ─── Operations (`defineServiceFn`) ─────────────────────────────────────────
// What the routes, the API and MCP all run. A settings page has ONE update
// operation: it takes the page's fields, all optional, and writes the ones
// sent. An absent field keeps its stored value, so one form never blanks a
// neighbouring setting.
const notificationGroup = z.array(z.string().min(1));

const billingAddressInput = z.object({
  name: z.string().nullable().optional(),
  addressLine1: z.string().nullable().optional(),
  addressLine2: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  state: z.string().nullable().optional(),
  postalCode: z.string().nullable().optional(),
  countryCode: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  fax: z.string().nullable().optional(),
  email: z.string().email().nullable().optional()
});
export const updateAccountingSettings = defineServiceFn({
  publish: true,
  title: "Update the accounting settings",
  description: `Writes the fields sent and leaves the rest: whether money shows its
trailing zeros, the fixed-asset tax depreciation (on or off, its rate, and
the deferred tax liability and expense accounts on the company's account
defaults), and the ASC 842 lease policy (the classification thresholds,
the default lessor discount rate and lessee incremental borrowing rate in
percentage points, the short-term lease expedient, and how many days ahead
a lease's owner is reminded). The lease policy applies to later lease
activations only.`,
  output: z.object({
    showCurrencyTrailingZeros: z.boolean().nullable().optional(),
    assetTaxDepreciationEnabled: z.boolean().nullable().optional(),
    assetTaxRate: z.number().nullable().optional(),
    deferredTaxLiabilityAccountId: z.string().nullable().optional(),
    deferredTaxExpenseAccountId: z.string().nullable().optional(),
    leaseMajorPartThresholdPercent: z.number().nullable().optional(),
    leaseSubstantiallyAllThresholdPercent: z.number().nullable().optional(),
    leaseDefaultDiscountRate: z.number().nullable().optional(),
    leaseIncrementalBorrowingRate: z.number().nullable().optional(),
    leaseShortTermExpedient: z.boolean().nullable().optional(),
    leaseReminderDays: z.number().nullable().optional()
  }),
  input: z.object({
    showCurrencyTrailingZeros: z.boolean().optional(),
    assetTaxDepreciationEnabled: z.boolean().optional(),
    assetTaxRate: z.number().min(0).max(100).nullable().optional(),
    deferredTaxLiabilityAccountId: z.string().min(1).optional(),
    deferredTaxExpenseAccountId: z.string().min(1).optional(),
    leaseMajorPartThresholdPercent: z.number().gt(0).max(100).optional(),
    leaseSubstantiallyAllThresholdPercent: z.number().gt(0).max(100).optional(),
    leaseDefaultDiscountRate: z.number().min(0).optional(),
    leaseIncrementalBorrowingRate: z.number().min(0).optional(),
    leaseShortTermExpedient: z.boolean().optional(),
    leaseReminderDays: z.number().int().min(0).optional()
  }),
  permission: { "settings.accounting": "Edit" },
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const {
      deferredTaxLiabilityAccountId,
      deferredTaxExpenseAccountId,
      ...settings
    } = input;

    const saved = await service.saveCompanySettings(
      ctx,
      settings,
      "Failed to update accounting settings"
    );
    if (saved) return saved;

    const accounts = service.sentFields({
      deferredTaxLiabilityAccountId,
      deferredTaxExpenseAccountId
    });
    if (Object.keys(accounts).length > 0) {
      // Accounting → Default Accounts owns the row: written as the system,
      // after this page's permission, for this company only.
      const { error } = await ctx.asSystem.supabase
        .from("accountDefault")
        .update({ ...accounts, updatedBy: ctx.auditUserId })
        .eq("companyId", ctx.company.id);
      if (error) {
        return ctx.error(
          "internal",
          "Failed to update the deferred tax accounts",
          error
        );
      }
    }
    return input;
  }
});

export const writeMissingJournals = defineServiceFn({
  publish: true,
  title:
    "Write the journals the accounting cutover would have written for documents posted without one",
  description: `A company that enabled accounting before the enable wrote journals has
documents posted on or after its cutover with no journal. This runs the
\`journal-legacy-documents\` posting, which journals each of them, and
returns how many documents it journaled. A document that has a journal is
left alone, so a second run journals nothing. Refused before the
accounting cutover.`,
  output: z.object({
    documents: z.number()
  }),
  input: z.object({}),
  permission: {
    "settings.accounting": "Edit",
    "accounting.journalEntries": "Edit"
  },
  async run(ctx) {
    const result = await invokePosting(
      ctx,
      "journal-legacy-documents",
      {},
      accountingPostings.repairLegacyJournals
    );
    if (result.error) {
      return fromServerFn(
        ctx,
        result.error,
        "Failed to write the missing journals"
      );
    }
    const { movementCostRows: _, ...families } = result.data.legacyJournals;
    return {
      documents: Object.values(families).reduce((sum, count) => sum + count, 0)
    };
  }
});

export const updateInventorySettings = defineServiceFn({
  publish: true,
  title: "Update the inventory settings",
  description: `Writes the fields sent and leaves the rest: what a kanban card prints
(label, QR code or URL) and the size its label prints at (a letter sheet of
six, or a 4" x 2" or 3" x 2" thermal label), the shelf-life and expiry policy (the near-expiry
warning in days, null to turn the badges off; the default shelf life of a
new item; which inputs a calculated expiry reads; and what consuming an
expired entity does), whether finishing a picking list with unpicked
material warns or refuses, and when unconsumed picked material is returned
(when the job completes, or when each operation is done), and whether a
new receipt's lines start at a received quantity of 0 instead of the
quantity still to receive, and whether a purchase order receipt numbers
its batches from the purchase order and the day received.`,
  output: z.object({
    kanbanOutput: z.enum(["label", "qrcode", "url"]).nullable().optional(),
    kanbanLabelSize: z
      .enum(["label3x2", "label4x2", "letter"])
      .nullable()
      .optional(),
    inventoryShelfLife: z
      .object({
        nearExpiryWarningDays: z.number().nullable(),
        defaultShelfLifeDays: z.number(),
        calculatedInputScope: z.enum(["AllInputs", "ManagedInputsOnly"]),
        expiredEntityPolicy: z.enum(["Block", "BlockWithOverride", "Warn"])
      })
      .nullable()
      .optional(),
    incompletePickingListPolicy: z
      .enum(["error", "warn"])
      .nullable()
      .optional(),
    returnPickedMaterialTiming: z
      .enum(["job", "operation"])
      .nullable()
      .optional(),
    receiptQuantitiesStartAtZero: z.boolean().nullable().optional(),
    receiptBatchNumbersFromPurchaseOrder: z.boolean().nullable().optional()
  }),
  input: z.object({
    kanbanOutput: z.enum(kanbanOutputTypes).optional(),
    kanbanLabelSize: z.enum(kanbanLabelSizes).optional(),
    inventoryShelfLife: z
      .object({
        nearExpiryWarningDays: z.number().int().min(0).max(365).nullable(),
        defaultShelfLifeDays: z.number().int().min(1).max(3650),
        calculatedInputScope: z.enum(calculatedShelfLifeInputScopes),
        expiredEntityPolicy: z.enum(expiredEntityPolicies)
      })
      .optional(),
    incompletePickingListPolicy: z
      .enum(incompletePickingListPolicies)
      .optional(),
    returnPickedMaterialTiming: z.enum(returnPickedMaterialTimings).optional(),
    receiptQuantitiesStartAtZero: z.boolean().optional(),
    receiptBatchNumbersFromPurchaseOrder: z.boolean().optional()
  }),
  permission: { "settings.inventory": "Edit" },
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const saved = await service.saveCompanySettings(
      ctx,
      input,
      "Failed to update inventory settings"
    );
    return saved ?? input;
  }
});

export const updateInvoicingSettings = defineServiceFn({
  publish: true,
  title: "Update the invoicing settings",
  description: `Writes the fields sent and leaves the rest: what happens to a recurring
invoice when the daily job creates it, the receivables email (the Reply-To
and a CC on automated invoice emails), who is also notified about
invoices, whether documents print the centralized receivables billing
address, that address itself (a null field clears it) and the default CC
on customer emails. "Post and Send via Stripe" is refused until Stripe is
connected in Integrations, or every recurring invoice would be held.`,
  output: z.object({
    invoiceAutomation: z
      .enum([
        "Draft Only",
        "Post",
        "Post and Email",
        "Post and Send via Stripe"
      ])
      .nullable()
      .optional(),
    accountsReceivableEmail: z.string().nullable().optional(),
    invoiceNotificationGroup: z.array(z.string()).nullable().optional(),
    accountsReceivableAddress: z.boolean().nullable().optional(),
    accountsReceivableBillingAddress: z
      .object({
        name: z.string().nullable().optional(),
        addressLine1: z.string().nullable().optional(),
        addressLine2: z.string().nullable().optional(),
        city: z.string().nullable().optional(),
        state: z.string().nullable().optional(),
        postalCode: z.string().nullable().optional(),
        countryCode: z.string().nullable().optional(),
        phone: z.string().nullable().optional(),
        fax: z.string().nullable().optional(),
        email: z.string().nullable().optional()
      })
      .nullable()
      .optional(),
    defaultCustomerCc: z.array(z.string()).nullable().optional()
  }),
  input: z.object({
    invoiceAutomation: z.enum(inheritableInvoiceAutomations).optional(),
    accountsReceivableEmail: z.string().email().nullable().optional(),
    invoiceNotificationGroup: notificationGroup.optional(),
    accountsReceivableAddress: z.boolean().optional(),
    accountsReceivableBillingAddress: billingAddressInput.optional(),
    defaultCustomerCc: z.array(z.string().email()).optional()
  }),
  permission: { "settings.invoicing": "Edit" },
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const { accountsReceivableBillingAddress, ...settings } = input;

    if (
      settings.invoiceAutomation === "Post and Send via Stripe" &&
      !(await getStripeConnectAccountId(ctx.asSystem.supabase, ctx.company.id))
    ) {
      return ctx.error("rule", "Connect Stripe in Integrations first");
    }

    const saved = await service.saveCompanySettings(
      ctx,
      settings,
      "Failed to update invoicing settings"
    );
    if (saved) return saved;

    if (accountsReceivableBillingAddress) {
      // Settings → Company owns the address; this page's permission is the gate.
      const { error } = await ctx.asSystem.supabase
        .from("companyAccountsReceivableBillingAddress")
        .upsert({
          id: ctx.company.id,
          ...service.sentFields(accountsReceivableBillingAddress),
          updatedBy: ctx.auditUserId
        });
      if (error) {
        return ctx.error(
          "internal",
          "Failed to update the accounts receivable billing address",
          error
        );
      }
    }
    return input;
  }
});

export const updateItemsSettings = defineServiceFn({
  publish: true,
  title: "Update the items settings",
  description: `Writes the fields sent and leaves the rest: whether material ids are
generated from their properties, whether material sizes use metric units,
whether item ids may contain lowercase letters, whether the BoM explorer
shows readable ids, how strictly a released revision controls changes
(off, warn or enforce), whether a backflush consumes only from a line's Pull
From storage unit (strict backflush), and whether a strict backflush refuses
to take that storage unit below zero.`,
  output: z.object({
    materialGeneratedIds: z.boolean().nullable().optional(),
    useMetric: z.boolean().nullable().optional(),
    allowLowercaseItemIds: z.boolean().nullable().optional(),
    showBomExplorerReadableId: z.boolean().nullable().optional(),
    requireBackflushStorageUnit: z.boolean().nullable().optional(),
    preventNegativeBackflush: z.boolean().nullable().optional(),
    plmReleaseControl: z.enum(["enforce", "off", "warn"]).nullable().optional()
  }),
  input: z.object({
    materialGeneratedIds: z.boolean().optional(),
    useMetric: z.boolean().optional(),
    allowLowercaseItemIds: z.boolean().optional(),
    showBomExplorerReadableId: z.boolean().optional(),
    requireBackflushStorageUnit: z.boolean().optional(),
    preventNegativeBackflush: z.boolean().optional(),
    plmReleaseControl: z.enum(plmReleaseControl).optional()
  }),
  permission: { "settings.items": "Edit" },
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const saved = await service.saveCompanySettings(
      ctx,
      input,
      "Failed to update items settings"
    );
    return saved ?? input;
  }
});

export const updateProductionSettings = defineServiceFn({
  publish: true,
  title: "Update the production settings",
  description: `Writes the fields sent and leaves the rest: who is notified when an
inventory or a sales job completes, whether opening an operation starts its
timer, whether the job traveler lists materials and operations, whether
tracked material is pre-selected without a picking list, when a produced
unit draws its serial number (when the job is created, when it is released,
or the first time the unit is worked on, scrapped or received), and whether
one location requires an assigned operator before the scheduler places work
there, whether travelers print at the pick, whether an operation needs its
tracked parts issued before completion, whether releasing a job creates
its picking list, and whether that list picks made parts from stock. The staffing rule lives on the location row and is written for the
company's own location only, so a settings admin without the resources
permission can still set it. Changing it re-plans the location.`,
  output: z.object({
    inventoryJobCompletedNotificationGroup: z
      .array(z.string())
      .nullable()
      .optional(),
    salesJobCompletedNotificationGroup: z
      .array(z.string())
      .nullable()
      .optional(),
    autoStartOperationTimer: z.boolean().nullable().optional(),
    includeMaterialsOnTraveler: z.boolean().nullable().optional(),
    includeOperationsOnTraveler: z.boolean().nullable().optional(),
    autoSelectMaterialWithoutPickingList: z.boolean().nullable().optional(),
    serialNumberTiming: z
      .enum(["jobCreation", "jobRelease", "production"])
      .nullable()
      .optional(),
    travelerLabels: z.boolean().nullable().optional(),
    requireTrackedMaterialsIssued: z.boolean().nullable().optional(),
    autoPickingListOnRelease: z.boolean().nullable().optional(),
    pickMadePartsOnRelease: z.boolean().nullable().optional(),
    locationStaffing: z
      .object({
        locationId: z.string(),
        requiresStaffing: z.boolean()
      })
      .nullable()
      .optional()
  }),
  input: z.object({
    inventoryJobCompletedNotificationGroup: notificationGroup.optional(),
    salesJobCompletedNotificationGroup: notificationGroup.optional(),
    autoStartOperationTimer: z.boolean().optional(),
    includeMaterialsOnTraveler: z.boolean().optional(),
    includeOperationsOnTraveler: z.boolean().optional(),
    autoSelectMaterialWithoutPickingList: z.boolean().optional(),
    serialNumberTiming: z.enum(serialNumberTimings).optional(),
    travelerLabels: z.boolean().optional(),
    requireTrackedMaterialsIssued: z.boolean().optional(),
    autoPickingListOnRelease: z.boolean().optional(),
    pickMadePartsOnRelease: z.boolean().optional(),
    locationStaffing: z
      .object({
        locationId: z.string().min(1),
        requiresStaffing: z.boolean()
      })
      .optional()
  }),
  permission: { "settings.production": "Edit" },
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const { locationStaffing, ...settings } = input;

    const saved = await service.saveCompanySettings(
      ctx,
      settings,
      "Failed to update production settings"
    );
    if (saved) return saved;

    if (locationStaffing) {
      const { locationId, requiresStaffing } = locationStaffing;
      const current = await ctx.asSystem.supabase
        .from("location")
        .select("requiresStaffing")
        .eq("id", locationId)
        .eq("companyId", ctx.company.id)
        .maybeSingle();
      if (current.error) {
        return ctx.error(
          "internal",
          "Failed to update the staffing requirement",
          current.error
        );
      }
      if (current.data === null) {
        return ctx.error("notFound", "Location not found");
      }
      if (current.data.requiresStaffing !== requiresStaffing) {
        const { error } = await requireAffected(
          ctx.asSystem.supabase
            .from("location")
            .update({ requiresStaffing })
            .eq("id", locationId)
            .eq("companyId", ctx.company.id)
            .select("id")
        );
        if (error) {
          return ctx.error(
            "internal",
            "Failed to update the staffing requirement",
            error
          );
        }
        // The scheduler places work only where an operator is manned while
        // this is on, so the location's plan changes either way.
        await notifyScheduleInputsChanged(
          ctx.company.id,
          "location",
          requiresStaffing
            ? "Staffing requirement enabled"
            : "Staffing requirement disabled",
          locationId
        );
      }
    }
    return input;
  }
});

export const updatePurchasingSettings = defineServiceFn({
  publish: true,
  title: "Update the purchasing settings",
  description: `Writes the fields sent and leaves the rest: whether documents print the
centralized payables billing address, that address itself (a null field
clears it), whether a supplier needs a contact with an email before its
documents issue, whether every supplier contact needs an email, whether the
RFQ and supplier quote send dialogs start with every part file ticked,
whether approving a purchase order needs the approver's
signature on file, when a purchase updates the item's price (on invoice post
or on order finalize), whether a receipt updates the supplier lead time,
whether supplier readable ids show, who is notified about supplier quotes,
the default CC on supplier emails, and which part numbers new purchase
order lines print (a supplier's own choice overrides it).`,
  output: z.object({
    accountsPayableAddress: z.boolean().nullable().optional(),
    accountsPayableBillingAddress: z
      .object({
        name: z.string().nullable().optional(),
        addressLine1: z.string().nullable().optional(),
        addressLine2: z.string().nullable().optional(),
        city: z.string().nullable().optional(),
        state: z.string().nullable().optional(),
        postalCode: z.string().nullable().optional(),
        countryCode: z.string().nullable().optional(),
        phone: z.string().nullable().optional(),
        fax: z.string().nullable().optional(),
        email: z.string().nullable().optional()
      })
      .nullable()
      .optional(),
    requireSupplierContactAndLocation: z.boolean().nullable().optional(),
    requireSupplierContactEmail: z.boolean().nullable().optional(),
    includeSupplierPartFiles: z.boolean().nullable().optional(),
    requirePurchaseOrderApprovalSignature: z.boolean().nullable().optional(),
    requirePromisedDateToFinalizePurchaseOrder: z
      .boolean()
      .nullable()
      .optional(),
    purchasePriceUpdateTiming: z
      .enum(["Purchase Invoice Post", "Purchase Order Finalize"])
      .nullable()
      .optional(),
    updateLeadTimesOnReceipt: z.boolean().nullable().optional(),
    showSupplierReadableId: z.boolean().nullable().optional(),
    supplierQuoteNotificationGroup: z.array(z.string()).nullable().optional(),
    defaultSupplierCc: z.array(z.string()).nullable().optional(),
    supplierPartNumberDisplay: z
      .enum(["Ours First", "Ours Only", "Theirs First", "Theirs Only"])
      .nullable()
      .optional()
  }),
  input: z.object({
    accountsPayableAddress: z.boolean().optional(),
    accountsPayableBillingAddress: billingAddressInput.optional(),
    requireSupplierContactAndLocation: z.boolean().optional(),
    requireSupplierContactEmail: z.boolean().optional(),
    includeSupplierPartFiles: z.boolean().optional(),
    requirePurchaseOrderApprovalSignature: z.boolean().optional(),
    requirePromisedDateToFinalizePurchaseOrder: z.boolean().optional(),
    purchasePriceUpdateTiming: z
      .enum(purchasePriceUpdateTimingTypes)
      .optional(),
    updateLeadTimesOnReceipt: z.boolean().optional(),
    showSupplierReadableId: z.boolean().optional(),
    supplierQuoteNotificationGroup: notificationGroup.optional(),
    defaultSupplierCc: z.array(z.string().email()).optional(),
    supplierPartNumberDisplay: z.enum(PART_NUMBER_DISPLAYS).optional()
  }),
  permission: { "settings.purchasing": "Edit" },
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const { accountsPayableBillingAddress, ...settings } = input;

    const saved = await service.saveCompanySettings(
      ctx,
      settings,
      "Failed to update purchasing settings"
    );
    if (saved) return saved;

    if (accountsPayableBillingAddress) {
      // Settings → Company owns the address; this page's permission is the gate.
      const { error } = await ctx.asSystem.supabase
        .from("companyAccountsPayableBillingAddress")
        .update({
          ...service.sentFields(accountsPayableBillingAddress),
          updatedBy: ctx.auditUserId
        })
        .eq("id", ctx.company.id);
      if (error) {
        return ctx.error(
          "internal",
          "Failed to update the accounts payable billing address",
          error
        );
      }
    }
    return input;
  }
});

export const updateQualitySettings = defineServiceFn({
  publish: true,
  title: "Update the quality settings",
  description: `Writes the fields sent and leaves the rest: whether an inspection needs a
second person to sign it off, whether a serial unit with an open issue is on
hold on the shop floor, the sampling standard inspection plans use,
the open-issue target on the quality dashboard, and who is notified when a
gauge goes out of calibration. Then one location's goods-in storage units:
the inspection storage unit received parts wait in, and the rejected
storage unit rejected stock moves to (null clears one). Each must be an
active storage unit at that location. A location is a
resources record: without the resources update permission it is refused.
The location and the company settings are written in one transaction.`,
  output: z.object({
    enforceInspectionFourEyes: z.boolean().nullable().optional(),
    holdUnitsWithOpenIssues: z.boolean().nullable().optional(),
    samplingStandard: z.enum(["ANSI_Z1_4", "ISO_2859_1"]).nullable().optional(),
    qualityIssueTarget: z.number().nullable().optional(),
    gaugeCalibrationExpiredNotificationGroup: z
      .array(z.string())
      .nullable()
      .optional(),
    locationGoodsInStorage: z
      .object({
        locationId: z.string(),
        inspectionStorageUnitId: z.string().nullable().optional(),
        rejectedStorageUnitId: z.string().nullable().optional()
      })
      .nullable()
      .optional()
  }),
  input: z.object({
    enforceInspectionFourEyes: z.boolean().optional(),
    holdUnitsWithOpenIssues: z.boolean().optional(),
    samplingStandard: z.enum(["ANSI_Z1_4", "ISO_2859_1"]).optional(),
    qualityIssueTarget: z.number().int().min(0).optional(),
    gaugeCalibrationExpiredNotificationGroup: notificationGroup.optional(),
    locationGoodsInStorage: z
      .object({
        locationId: z.string().min(1),
        inspectionStorageUnitId: z.string().nullable().optional(),
        rejectedStorageUnitId: z.string().nullable().optional()
      })
      .optional()
  }),
  permission: { "settings.quality": "Edit" },
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const { locationGoodsInStorage: location, ...settings } = input;

    if (location) {
      // The write below runs as the system, so it checks what the location's
      // row-level security (locations edit) would have.
      if (!ctx.can({ "resources.locations": "Edit" })) {
        return ctx.error(
          "forbidden",
          "You do not have permission to change this location"
        );
      }
      const ids = [
        location.inspectionStorageUnitId,
        location.rejectedStorageUnitId
      ].filter((id): id is string => !!id);
      if (ids.length > 0) {
        const units = await ctx.asCaller.supabase
          .from("storageUnit")
          .select("id, locationId, active")
          .eq("companyId", ctx.company.id)
          .in("id", ids);
        if (units.error) {
          return ctx.error(
            "internal",
            "Failed to read storage units",
            units.error
          );
        }
        const unitById = new Map(units.data.map((unit) => [unit.id, unit]));
        if (
          ids.some((id) => unitById.get(id)?.locationId !== location.locationId)
        ) {
          return ctx.error("rule", "Choose a storage unit at this location.");
        }
        if (ids.some((id) => unitById.get(id)?.active !== true)) {
          return ctx.error("rule", "Choose an active storage unit.");
        }
      }
    }

    const saved = await ctx.transaction(async (tx) => {
      if (location) {
        const row = await service.setLocationGoodsInStorage(tx.asSystem.pg, {
          companyId: ctx.company.id,
          locationId: location.locationId,
          inspectionStorageUnitId: location.inspectionStorageUnitId,
          rejectedStorageUnitId: location.rejectedStorageUnitId,
          userId: ctx.auditUserId
        });
        if (!row) return tx.error("notFound", "Location not found");
        if (row === "sameUnit") {
          return tx.error(
            "rule",
            "Use different storage units for inspection and rejected stock."
          );
        }
      }
      const written = await service.saveCompanySettingsIn(
        tx.asSystem.pg,
        ctx.company.id,
        settings
      );
      if (!written) {
        return tx.error("internal", "Failed to update quality settings");
      }
      return input;
    });
    if (saved.error) return saved.error;
    return input;
  }
});

export const updateResourcesSettings = defineServiceFn({
  publish: true,
  title: "Update the resources settings",
  description: `Writes the fields sent and leaves the rest: who is notified about a new
suggestion, and who is notified about a maintenance, quality, operations or
other dispatch.`,
  output: z.object({
    suggestionNotificationGroup: z.array(z.string()).nullable().optional(),
    maintenanceDispatchNotificationGroup: z
      .array(z.string())
      .nullable()
      .optional(),
    qualityDispatchNotificationGroup: z.array(z.string()).nullable().optional(),
    operationsDispatchNotificationGroup: z
      .array(z.string())
      .nullable()
      .optional(),
    otherDispatchNotificationGroup: z.array(z.string()).nullable().optional()
  }),
  input: z.object({
    suggestionNotificationGroup: notificationGroup.optional(),
    maintenanceDispatchNotificationGroup: notificationGroup.optional(),
    qualityDispatchNotificationGroup: notificationGroup.optional(),
    operationsDispatchNotificationGroup: notificationGroup.optional(),
    otherDispatchNotificationGroup: notificationGroup.optional()
  }),
  permission: { "settings.resources": "Edit" },
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const { suggestionNotificationGroup, ...settings } = input;

    // The suggestion group lives on the company row, not its settings.
    // Settings → Company owns that row: written as the system, this company's only.
    if (suggestionNotificationGroup) {
      const { error } = await requireAffected(
        ctx.asSystem.supabase
          .from("company")
          .update({ suggestionNotificationGroup })
          .eq("id", ctx.company.id)
          .select("id")
      );
      if (error) {
        return ctx.error(
          "internal",
          "Failed to update suggestion notifications",
          error
        );
      }
    }

    const saved = await service.saveCompanySettings(
      ctx,
      settings,
      "Failed to update dispatch notifications"
    );
    return saved ?? input;
  }
});

export const updateSalesSettings = defineServiceFn({
  publish: true,
  title: "Update the sales settings",
  description: `Writes the fields sent and leaves the rest: whether a customer needs a
contact and location, whether every customer contact needs an email, whether customer readable ids show, the digital quote
(on or off, who is notified, and whether accepting one asks for a purchase
order), who is notified when an RFQ is ready and when a sales rule is
broken, the default markup per cost category on a quote line, the
level of the delivery date check a sales order line runs (an item's
Planning tab can override it per location), and which part numbers new
quote, sales order, invoice and packing slip lines print (a customer's own
choice overrides it).`,
  output: z.object({
    requireCustomerContactAndLocation: z.boolean().nullable().optional(),
    requireCustomerContactEmail: z.boolean().nullable().optional(),
    showCustomerReadableId: z.boolean().nullable().optional(),
    digitalQuoteEnabled: z.boolean().nullable().optional(),
    digitalQuoteNotificationGroup: z.array(z.string()).nullable().optional(),
    digitalQuoteIncludesPurchaseOrders: z.boolean().nullable().optional(),
    rfqReadyNotificationGroup: z.array(z.string()).nullable().optional(),
    salesRuleNotificationGroup: z.array(z.string()).nullable().optional(),
    deliveryDateControl: z
      .enum(["Capacity", "Lead Time", "None", "Stock"])
      .nullable()
      .optional(),
    quoteLineCategoryMarkups: z
      .object({
        materialCost: z.number(),
        partCost: z.number(),
        toolCost: z.number(),
        consumableCost: z.number(),
        laborCost: z.number(),
        machineCost: z.number(),
        overheadCost: z.number(),
        outsideCost: z.number()
      })
      .nullable()
      .optional(),
    customerPartNumberDisplay: z
      .enum(["Ours First", "Ours Only", "Theirs First", "Theirs Only"])
      .nullable()
      .optional()
  }),
  input: z.object({
    requireCustomerContactAndLocation: z.boolean().optional(),
    requireCustomerContactEmail: z.boolean().optional(),
    showCustomerReadableId: z.boolean().optional(),
    digitalQuoteEnabled: z.boolean().optional(),
    digitalQuoteNotificationGroup: notificationGroup.optional(),
    digitalQuoteIncludesPurchaseOrders: z.boolean().optional(),
    rfqReadyNotificationGroup: notificationGroup.optional(),
    salesRuleNotificationGroup: notificationGroup.optional(),
    deliveryDateControl: z.enum(deliveryDateControlTypes).optional(),
    quoteLineCategoryMarkups: z
      .object({
        materialCost: z.number().min(0),
        partCost: z.number().min(0),
        toolCost: z.number().min(0),
        consumableCost: z.number().min(0),
        laborCost: z.number().min(0),
        machineCost: z.number().min(0),
        overheadCost: z.number().min(0),
        outsideCost: z.number().min(0)
      })
      .optional(),
    customerPartNumberDisplay: z.enum(PART_NUMBER_DISPLAYS).optional()
  }),
  permission: { "settings.sales": "Edit" },
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const saved = await service.saveCompanySettings(
      ctx,
      input,
      "Failed to update sales settings"
    );
    return saved ?? input;
  }
});

/**
 * Update the people settings.
 *
 * @remarks
 * Writes the fields sent and leaves the rest: whether timecards are on, and
 * whether console (kiosk) mode is on. Console mode is a Business plan
 * feature. Turning it on creates the "Console Operator" employee type, and
 * for a signed-in user who has no console PIN yet it generates one: `pin` is
 * returned once and can never be read back. `pinError` says why that PIN
 * could not be created; console mode is on regardless. A key caller gets no
 * PIN.
 */
export const updatePeopleSettings = defineServiceFn({
  input: z.object({
    timeCardEnabled: z.boolean().optional(),
    consoleEnabled: z.boolean().optional()
  }),
  permission: { "settings.people": "Edit" },
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const { consoleEnabled, ...settings } = input;

    const saved = await service.saveCompanySettings(
      ctx,
      settings,
      "Failed to update timecard settings"
    );
    if (saved) return saved;
    if (consoleEnabled === undefined) {
      return { ...input, pin: null, pinError: null };
    }

    const update = await updateConsoleSetting(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      {
        companyId: ctx.company.id,
        consoleEnabled,
        actorId: ctx.auditUserId,
        pinUserId: service.consolePinUserId(ctx.actor)
      }
    );
    const notSet = await grantWriteRefusal(ctx, update.error);
    if (notSet) return notSet;
    return { ...input, pin: update.pin, pinError: update.pinError };
  }
});

export const updateTimeSettings = defineServiceFn({
  publish: true,
  title: "Update the time settings",
  description: `Writes the fields sent and leaves the rest: whether timecards are on, the
timekeeping controls (Standard or DCAA), the entry window in days, the
timecard check on a submitted week (Off, Warn or Block), the
certification texts exempt and non-exempt staff sign at submit (empty
clears one), and the standard weekly hours an exempt employee's week is
diluted to. DCAA is refused without both certification texts, and,
when it turns on, while a Released standard project has no cost
objective.`,
  output: z.object({
    timeCardEnabled: z.boolean().nullable().optional(),
    timekeepingControls: z.enum(["DCAA", "Standard"]).nullable().optional(),
    timesheetEntryWindowDays: z.number().nullable().optional(),
    timesheetTimecardCheck: z
      .enum(["Block", "Off", "Warn"])
      .nullable()
      .optional(),
    certificationTextExempt: z.string().nullable().optional(),
    certificationTextNonExempt: z.string().nullable().optional(),
    standardWeeklyHours: z.number().nullable().optional()
  }),
  input: z.object({
    timeCardEnabled: z.boolean().optional(),
    timekeepingControls: z.enum(timekeepingControlsModes).optional(),
    timesheetEntryWindowDays: z.number().int().min(0).optional(),
    timesheetTimecardCheck: z.enum(timesheetTimecardChecks).optional(),
    certificationTextExempt: z.string().trim().nullable().optional(),
    certificationTextNonExempt: z.string().trim().nullable().optional(),
    standardWeeklyHours: z.number().gt(0).optional()
  }),
  permission: { "settings.time": "Edit" },
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;

    if (input.timekeepingControls === "DCAA") {
      const refusal = await service.dcaaTimekeepingRefusal(ctx, input);
      if (refusal) return refusal;
    }

    const { certificationTextExempt, certificationTextNonExempt, ...rest } =
      input;
    const saved = await service.saveCompanySettings(
      ctx,
      {
        ...rest,
        // An emptied text is cleared, not stored as "".
        ...(certificationTextExempt !== undefined
          ? { certificationTextExempt: certificationTextExempt || null }
          : {}),
        ...(certificationTextNonExempt !== undefined
          ? { certificationTextNonExempt: certificationTextNonExempt || null }
          : {})
      },
      "Failed to save the time settings"
    );
    return saved ?? input;
  }
});

export const updateServiceSettings = defineServiceFn({
  publish: true,
  title: "Update the service settings",
  description: `Writes the fields sent and leaves the rest: the labor cost per hour, which
each service time entry posts its cost at, and the default bill rate per
hour, which a new service job copies. A null rate clears it.`,
  output: z.object({
    serviceLaborCostRate: z.number().nullable().optional(),
    serviceLaborBillRate: z.number().nullable().optional()
  }),
  input: z.object({
    serviceLaborCostRate: z
      .number()
      .min(0)
      .nullable()
      .optional()
      .describe("The labor cost per hour, in the company's base currency."),
    serviceLaborBillRate: z
      .number()
      .min(0)
      .nullable()
      .optional()
      .describe(
        "The default bill rate per hour, in the company's base currency."
      )
  }),
  permission: { "settings.service": "Edit" },
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const saved = await service.saveCompanySettings(
      ctx,
      input,
      "Failed to save the service settings"
    );
    return saved ?? input;
  }
});

export const updateSequenceSettings = defineServiceFn({
  publish: true,
  title: "Update the sequence settings",
  description: `How the \`%{ww}\` token counts weeks in document, serial and batch numbers:
\`iso\` (ISO 8601, the default: weeks start on Monday, and week 1 is the week
with the year's first Thursday) or \`us\` (weeks start on Sunday, and week 1
is the week of 1 January). In a format with \`%{ww}\` and no \`%{mm}\` or
\`%{dd}\`, \`%{yyyy}\` and \`%{yy}\` are the year the week belongs to. Numbers
already issued keep their week.`,
  output: z.object({
    sequenceWeekNumbering: z.enum(["iso", "us"]).nullable().optional()
  }),
  input: z.object({
    sequenceWeekNumbering: z
      .enum(weekNumberings)
      .optional()
      .describe("`iso` or `us`.")
  }),
  permission: { "settings.sequences": "Edit" },
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const saved = await service.saveCompanySettings(
      ctx,
      input,
      "Failed to save the sequence settings"
    );
    return saved ?? input;
  }
});

export const updateProjectSettings = defineServiceFn({
  publish: true,
  title: "Update the project settings",
  description: `Writes the fields sent and leaves the rest: whether timesheets need
approval before they post, and whether every project charge needs an
element.`,
  output: z.object({
    timesheetApprovalRequired: z.boolean().nullable().optional(),
    requireProjectElement: z.boolean().nullable().optional()
  }),
  input: z.object({
    timesheetApprovalRequired: z.boolean().optional(),
    requireProjectElement: z.boolean().optional()
  }),
  permission: { "settings.projects": "Edit" },
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const saved = await service.saveCompanySettings(
      ctx,
      input,
      "Failed to update project settings"
    );
    return saved ?? input;
  }
});

export const updateSecuritySettings = defineServiceFn({
  publish: true,
  title: "Turn the company-wide two-factor requirement on or off",
  description: `Requiring two-factor authentication is a Business plan feature; turning it
off is always allowed, so a downgraded company is never locked out. When it
goes from off to on, every active employee is emailed. It is not announced
when the stored value was already on, when the stored value cannot be read,
or in a controlled environment, where two-factor is mandatory from the day
of deployment.`,
  output: z.object({
    requireMfa: z.boolean()
  }),
  input: z.object({ requireMfa: z.boolean() }),
  permission: { "settings.security": "Edit" },
  async run(ctx, { requireMfa }) {
    // Read first: the switch re-submits on every flip, and a toggle that
    // lands on the value it already had must not re-announce.
    const previous = await ctx.asCaller.supabase
      .from("companySettings")
      .select("requireMfa")
      .eq("id", ctx.company.id)
      .single();

    let update: Awaited<ReturnType<typeof updateRequireMfaSetting>>;
    try {
      // Settings → Company owns companySettings; this page's permission is the gate.
      update = await updateRequireMfaSetting(
        ctx.asSystem.supabase,
        ctx.company.id,
        requireMfa
      );
    } catch (err) {
      if (!(err instanceof EntitlementError)) throw err;
      return ctx.error(
        "entitlement",
        "Upgrade to Business to require two-factor authentication"
      );
    }
    if (update.error) {
      return ctx.error(
        "internal",
        "Failed to update two-factor requirement",
        update.error
      );
    }

    if (
      !CONTROLLED_ENVIRONMENT &&
      requireMfa &&
      previous.data?.requireMfa === false
    ) {
      await sendMfaRequiredEmails(ctx.asSystem.supabase, ctx.company.id);
    }
    return { requireMfa };
  }
});

const employeeOrNone = z.string().min(1).nullable();

export const updatePlanningSettings = defineServiceFn({
  publish: true,
  title: "Update the planning settings",
  description: `Writes the fields sent and leaves the rest. The planning action owner
ladder: the company default responsible employee, one location's
responsible employee, and one item group's at a location (null clears a
rung, so it inherits from the one above). Each employee must be an active
employee of the company. The location's owner is written for the company's
own location only, so a settings admin without the locations permission
can still set it. Then whether purchase orders
the planning pages raise skip approval, the reschedule tolerance in days,
the default planning horizon in days (null for no time fence), the forecast
consumption window in weekly periods back and forward, the time of day
scheduled MRP runs on the company's clock ("HH:MM" or "HH:MM:SS"; null runs
it every 3 hours), and whether the planning grids and demand forecasts head
their weeks by calendar week (ISO 8601 week of the year) rather than
counting from the present week.`,
  output: z.object({
    defaultResponsibleEmployee: z.string().nullable().optional(),
    locationResponsibleEmployee: z
      .object({
        locationId: z.string(),
        responsibleEmployee: z.string().nullable()
      })
      .nullable()
      .optional(),
    itemGroupResponsibleEmployee: z
      .object({
        locationId: z.string(),
        itemPostingGroupId: z.string(),
        responsibleEmployee: z.string().nullable()
      })
      .nullable()
      .optional(),
    skipApprovalForPlanningPurchaseOrders: z.boolean().nullable().optional(),
    useCalendarWeeks: z.boolean().nullable().optional(),
    rescheduleToleranceDays: z.number().nullable().optional(),
    defaultPlanningHorizonDays: z.number().nullable().optional(),
    forecastConsumptionBackwardPeriods: z.number().nullable().optional(),
    forecastConsumptionForwardPeriods: z.number().nullable().optional(),
    mrpRunTime: z.string().nullable().optional()
  }),
  input: z.object({
    defaultResponsibleEmployee: employeeOrNone.optional(),
    locationResponsibleEmployee: z
      .object({
        locationId: z.string().min(1),
        responsibleEmployee: employeeOrNone
      })
      .optional(),
    itemGroupResponsibleEmployee: z
      .object({
        locationId: z.string().min(1),
        itemPostingGroupId: z.string().min(1),
        responsibleEmployee: employeeOrNone
      })
      .optional(),
    skipApprovalForPlanningPurchaseOrders: z.boolean().optional(),
    useCalendarWeeks: z.boolean().optional(),
    rescheduleToleranceDays: z.number().int().min(0).max(365).optional(),
    defaultPlanningHorizonDays: z
      .number()
      .int()
      .min(0)
      .max(3650)
      .nullable()
      .optional(),
    forecastConsumptionBackwardPeriods: z
      .number()
      .int()
      .min(0)
      .max(52)
      .optional(),
    forecastConsumptionForwardPeriods: z
      .number()
      .int()
      .min(0)
      .max(52)
      .optional(),
    mrpRunTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, {
        message: "Choose a time for the daily MRP run"
      })
      .nullable()
      .optional()
  }),
  permission: { "settings.planning": "Edit" },
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const {
      locationResponsibleEmployee: location,
      itemGroupResponsibleEmployee: itemGroup,
      mrpRunTime,
      ...settings
    } = input;

    const employees = [
      settings.defaultResponsibleEmployee,
      location?.responsibleEmployee,
      itemGroup?.responsibleEmployee
    ].filter((id): id is string => !!id);
    for (const employeeId of new Set(employees)) {
      if (
        !(await isActiveCompanyEmployee(
          ctx.asCaller.supabase,
          ctx.company.id,
          employeeId
        ))
      ) {
        return ctx.error("rule", "Choose an employee of this company");
      }
    }

    const saved = await service.saveCompanySettings(
      ctx,
      {
        ...settings,
        mrpRunTime:
          mrpRunTime === undefined
            ? undefined
            : mrpRunTime && parseTime(mrpRunTime).toString()
      },
      "Failed to update planning settings"
    );
    if (saved) return saved;

    if (location) {
      // Resources → Locations owns the row: the planning owner is written as
      // the system, for this company's location only.
      const result = await service.setLocationResponsibleEmployee(
        ctx.asSystem.supabase,
        {
          companyId: ctx.company.id,
          locationId: location.locationId,
          employeeId: location.responsibleEmployee,
          userId: ctx.auditUserId
        }
      );
      if (result.error) {
        return ctx.error(
          "internal",
          "Failed to update location ownership",
          result.error
        );
      }
      // No row back: the location is not this company's.
      if ((result.data?.length ?? 0) === 0) {
        return ctx.error("notFound", "Location not found");
      }
    }

    if (itemGroup) {
      const result = await service.upsertItemPostingGroupResponsibility(
        ctx.asCaller.supabase,
        {
          companyId: ctx.company.id,
          locationId: itemGroup.locationId,
          itemPostingGroupId: itemGroup.itemPostingGroupId,
          employeeId: itemGroup.responsibleEmployee,
          userId: ctx.auditUserId
        }
      );
      if (result.error) {
        return ctx.error(
          "internal",
          "Failed to update item group ownership",
          result.error
        );
      }
    }
    return input;
  }
});
export const getBaseCurrencyChange = defineServiceFn({
  publish: true,
  title: "What a base currency change of a company would do",
  description: `The base currency can change until the company records its first
transaction. \`blockers\` lists why it cannot change now (empty when it can):
\`ledger-has-amounts\`, \`has-documents\`, \`has-stock-or-costs\`,
\`has-fixed-assets\`, \`group-has-data\` (a parent whose group holds data) or
\`accounting-integration\`. A change converts nothing: the counts are the
stored amounts that keep their numbers and are read in the new currency,
and the customers, suppliers and supplier parts set to the current base,
which move to the new one unless \`keepRecordCurrencies\` is sent.`,
  output: z.object({
    itemCosts: z.number(),
    itemPrices: z.number(),
    workCenterRates: z.number(),
    approvalRules: z.number(),
    customers: z.number(),
    suppliers: z.number(),
    supplierParts: z.number(),
    bankAccounts: z.number(),
    baseCurrencyCode: z.string(),
    blockers: z.array(
      z.enum([
        "accounting-integration",
        "group-has-data",
        "has-documents",
        "has-fixed-assets",
        "has-stock-or-costs",
        "ledger-has-amounts"
      ])
    )
  }),
  input: z.object({
    companyId: z
      .string()
      .optional()
      .describe(
        "A company of the caller's group; the caller's own when omitted."
      )
  }),
  permission: { "settings.company": "View" },
  async run(ctx, { companyId }) {
    const id = companyId ?? ctx.company.id;
    if (id !== ctx.company.id) {
      const refused = await service.refuseUnlessCanManageCompanies(ctx);
      if (refused) return refused;
      const inGroup = await ctx.asSystem.supabase
        .from("company")
        .select("id")
        .eq("id", id)
        .eq("companyGroupId", ctx.company.groupId)
        .maybeSingle();
      if (inGroup.error || !inGroup.data) {
        return ctx.error("notFound", "Company not found", inGroup.error);
      }
    }
    return service.getBaseCurrencyChangePreview(ctx.asSystem.pg, id);
  }
});

export const updateCompanyDetails = defineServiceFn({
  publish: true,
  title: "Update the company's details",
  description: `Writes the company's name, address, time zone, base currency, tax and
registration numbers and contact details. The base currency can change
until the company records its first transaction (see
\`getBaseCurrencyChange\`); a change is refused with its reasons after that.
A change converts nothing: stored amounts keep their numbers. In the same
transaction it deletes every exchange-rate override (denominated in the old
base), makes the new base active in the group's currencies, moves the item
price ladders to it and, unless \`keepRecordCurrencies\`, moves the
customers, suppliers, supplier parts and bank accounts set to the old base.
The company's cached time zone is dropped, so a new one applies at once.`,
  output: rows.company.pick({ id: true }).meta({ table: "company" }),
  input: companyDetailsValidator,
  permission: { "settings.company": "Edit" },
  async run(ctx, { keepRecordCurrencies, ...company }) {
    const existing = await ctx.asCaller.supabase
      .from("company")
      .select("baseCurrencyCode")
      .eq("id", ctx.company.id)
      .single();
    // Without the current base the change could not be told apart from a
    // plain save, which would move the base without moving its records.
    if (existing.error || !existing.data) {
      return ctx.error("internal", "Failed to update company", existing.error);
    }

    const baseCurrencyChanged =
      !!company.baseCurrencyCode &&
      existing.data.baseCurrencyCode !== company.baseCurrencyCode;

    if (baseCurrencyChanged) {
      const refused = await service.refuseBaseCurrencyChange(
        ctx,
        ctx.company.id
      );
      if (refused) return refused;
      try {
        await service.updateCompanyWithBaseCurrencyChange(
          ctx.asSystem.pg,
          ctx.company.id,
          { ...company, keepRecordCurrencies, updatedBy: ctx.auditUserId }
        );
      } catch (err) {
        return ctx.error("internal", "Failed to update company", err);
      }
    } else {
      // The base stays out of a plain save: written back, it would undo a
      // change committed after the read above and leave its moves behind.
      const { baseCurrencyCode: _baseCurrencyCode, ...details } = company;
      const update = await service.updateCompany(
        ctx.asCaller.supabase,
        ctx.company.id,
        { ...details, updatedBy: ctx.auditUserId }
      );
      if (update.error) {
        return ctx.error("internal", "Failed to update company", update.error);
      }
    }

    await invalidateCompanyTimeZone(ctx.company.id);
    return { id: ctx.company.id };
  }
});
/**
 * Create a company in a new company group, for the caller.
 *
 * @remarks
 * Inserts the company, seeds it (chart of accounts, sequences, the caller's
 * employee record and permissions), creates its Headquarters location at the
 * company's address and the caller's job there. In a controlled environment
 * audit logging is on from the start. Returns the new company and its group,
 * so the caller can switch to it.
 */
export const createCompany = defineServiceFn({
  input: companyValidator,
  permission: { "settings.companies": "Edit", "users.accounts": "Edit" },
  async run(ctx, company) {
    const client = ctx.asSystem.supabase;
    const inserted = await service.insertCompany(client, company);
    if (inserted.error || !inserted.data?.id) {
      return ctx.error("internal", "Failed to create company", inserted.error);
    }
    const companyId = inserted.data.id;

    const seed = await invokePosting(
      { db: ctx.asSystem.pg, companyId, userId: ctx.auditUserId },
      "seed-company",
      { identityOnly: false },
      service.seedCompany
    );
    if (seed.error) {
      return ctx.error("internal", "Failed to seed company", seed.error);
    }

    const { baseCurrencyCode: _, ...location } = company;
    const headquarters = await service.createHeadquarters(
      ctx,
      companyId,
      location
    );
    if (headquarters) return headquarters;

    const { data } = await client
      .from("company")
      .select("companyGroupId")
      .eq("id", companyId)
      .single();
    return { companyId, companyGroupId: data?.companyGroupId ?? "" };
  }
});

/**
 * Create a company in the caller's company group.
 *
 * @remarks
 * Open to Carbon staff, and to the companies the `multi-company-management`
 * flag turns it on for. A parent is required, and it must be a company of the
 * caller's own group: seeding joins the new company to its parent's group,
 * so a parent from another group would place it inside another tenant. Then
 * as for a new company: insert, seed, the Headquarters location and the
 * caller's job there.
 */
export const createSubsidiary = defineServiceFn({
  input: subsidiaryValidator,
  permission: { "settings.companies": "Create" },
  async run(ctx, subsidiary) {
    const refused = await service.refuseUnlessCanManageCompanies(ctx);
    if (refused) return refused;

    const { id: _, parentCompanyId, ...company } = subsidiary;
    const client = ctx.asSystem.supabase;

    // Without a parent, seeding would start a new company group: that is
    // creating a company, not a subsidiary, and has its own permissions.
    if (!parentCompanyId) {
      return ctx.error("validation", "A subsidiary needs a parent company");
    }
    const parent = await client
      .from("company")
      .select("id")
      .eq("id", parentCompanyId)
      .eq("companyGroupId", ctx.company.groupId)
      .maybeSingle();
    if (parent.error || !parent.data) {
      return ctx.error("notFound", "Parent company not found", parent.error);
    }

    const inserted = await service.insertCompany(client, company);
    if (inserted.error || !inserted.data?.id) {
      return ctx.error("internal", "Failed to create company", inserted.error);
    }
    const companyId = inserted.data.id;

    const seed = await invokePosting(
      { db: ctx.asSystem.pg, companyId, userId: ctx.auditUserId },
      "seed-company",
      { parentCompanyId, identityOnly: false },
      service.seedCompany
    );
    if (seed.error) {
      return ctx.error("internal", "Failed to seed company", seed.error);
    }

    const { baseCurrencyCode: __, ...location } = company;
    const headquarters = await service.createHeadquarters(
      ctx,
      companyId,
      location
    );
    return headquarters ?? { companyId };
  }
});

/**
 * Update a company of the caller's company group.
 *
 * @remarks
 * Open to Carbon staff, and to the companies the `multi-company-management`
 * flag turns it on for. The company and its new parent must both be in the
 * caller's group. Writes the company's details and its parent, then drops its
 * cached time zone. A base-currency change also clears the company's
 * exchange-rate overrides in the same transaction, as `updateCompanyDetails`
 * does: they are denominated in the old base.
 */
export const updateSubsidiaryDetails = defineServiceFn({
  input: subsidiaryValidator.safeExtend({
    id: z.string(),
    keepRecordCurrencies: companyDetailsValidator.shape.keepRecordCurrencies
  }),
  permission: { "settings.companies": "Edit" },
  async run(ctx, { id, keepRecordCurrencies, ...subsidiary }) {
    const refused = await service.refuseUnlessCanManageCompanies(ctx);
    if (refused) return refused;

    const client = ctx.asSystem.supabase;
    const current = await client
      .from("company")
      .select("baseCurrencyCode")
      .eq("id", id)
      .eq("companyGroupId", ctx.company.groupId)
      .maybeSingle();
    if (current.error || !current.data) {
      return ctx.error("notFound", "Company not found", current.error);
    }
    if (subsidiary.parentCompanyId === id) {
      return ctx.error("rule", "A company can't be its own parent");
    }
    if (subsidiary.parentCompanyId) {
      const parent = await client
        .from("company")
        .select("id")
        .eq("id", subsidiary.parentCompanyId)
        .eq("companyGroupId", ctx.company.groupId)
        .maybeSingle();
      if (parent.error || !parent.data) {
        return ctx.error("notFound", "Parent company not found", parent.error);
      }
    }

    if (
      subsidiary.baseCurrencyCode &&
      subsidiary.baseCurrencyCode !== current.data.baseCurrencyCode
    ) {
      const refused = await service.refuseBaseCurrencyChange(ctx, id);
      if (refused) return refused;
      try {
        await service.updateCompanyWithBaseCurrencyChange(
          ctx.asSystem.pg,
          id,
          { ...subsidiary, keepRecordCurrencies, updatedBy: ctx.auditUserId },
          Object.keys(subsidiaryValidator.shape).filter((key) => key !== "id")
        );
      } catch (error) {
        return ctx.error("internal", "Failed to update subsidiary", error);
      }
    } else {
      // As in `updateCompanyDetails`, the base stays out of a plain save.
      // Settings → Company owns `company`: written as the system, in the
      // caller's group only (checked above and in the write).
      const { baseCurrencyCode: _baseCurrencyCode, ...details } = subsidiary;
      const result = await service.updateSubsidiary(
        ctx.asSystem.supabase,
        id,
        ctx.company.groupId,
        { ...details, updatedBy: ctx.auditUserId }
      );
      if (result.error) {
        return ctx.error(
          "internal",
          "Failed to update subsidiary",
          result.error
        );
      }
    }
    await invalidateCompanyTimeZone(id);
    return { id };
  }
});
/**
 * Create or update a printer route.
 *
 * @remarks
 * A printer route is a printer the company prints to: its name, format (ZPL
 * labels or PDF documents), media size, URL and optional API key, and
 * location. With an `id` the company's route is updated, without one a
 * route is created. The API key is kept in Supabase Vault and is write-only:
 * a blank key keeps the saved one, `removeApiKey` clears it. When the key
 * cannot be stored, a route this call created is deleted again, so a retry
 * does not hit the unique name. The cached printer routing is dropped, so the
 * change applies to the next print. Not published: the server POSTs to the
 * URL it saves, so an API caller could aim it at any address.
 */
export const savePrinterRoute = defineServiceFn({
  input: printerRouteValidator,
  permission: { "settings.printing": "Edit" },
  async run(ctx, route) {
    const created = !route.id;
    const result = await upsertPrinterRoute(ctx.asCaller.supabase, {
      id: route.id || undefined,
      companyId: ctx.company.id,
      name: route.name,
      format: route.format,
      mediaSizeId: route.mediaSizeId || null,
      dpi: route.dpi,
      printerUrl: route.printerUrl,
      locationId: route.locationId || null
    });
    if (result.error) {
      return ctx.error(
        "internal",
        "Failed to save printer route",
        result.error
      );
    }

    // The route row is saved even if the key below fails, so drop the cache now.
    await invalidatePrinterCache(ctx.company.id);

    // A key of only whitespace is a blank field: it keeps the saved key.
    const apiKey = route.removeApiKey
      ? null
      : route.apiKey?.trim() || undefined;
    if (apiKey !== undefined) {
      const saved = await setPrinterApiKey(
        ctx.asSystem.supabase,
        ctx.company.id,
        result.data.id,
        apiKey
      );
      if (saved.error) {
        if (created) {
          // System client: a caller who may create routes may not delete them.
          const undone = await deletePrinterRoute(
            ctx.asSystem.supabase,
            result.data.id,
            ctx.company.id
          );
          if (undone.error) {
            logger.warning("Failed to delete a printer route after its key", {
              printerRouteId: result.data.id,
              error: undone.error
            });
          }
        }
        return ctx.error(
          "internal",
          "Failed to save the printer API key",
          saved.error
        );
      }
    }

    return { created };
  }
});

/**
 * Send a test label to a printer route.
 *
 * @remarks
 * Prints one ZPL test label, sized to the route's media, on the company's
 * printer route. Only a ZPL route with a media size can print one. The
 * printer must answer within 10 seconds.
 */
export const testPrinterRoute = defineServiceFn({
  input: z.object({ routeId: z.string().min(1) }),
  permission: { "settings.printing": "Edit" },
  async run(ctx, { routeId }) {
    const { data: route } = await ctx.asCaller.supabase
      .from("printerRoute")
      .select("printerUrl, format, mediaSizeId, dpi, hasApiKey")
      .eq("id", routeId)
      .eq("companyId", ctx.company.id)
      .single();
    if (!route) return ctx.error("notFound", "Printer route not found");

    const timeZone = await getCompanyTimeZone(
      ctx.asCaller.supabase,
      ctx.company.id
    );
    const testLabel = service.generateTestLabel(
      route.format,
      route.mediaSizeId,
      route.dpi,
      formatDateTimeInZone(datetime.timestamp(), timeZone, undefined, {
        dateStyle: "short",
        timeStyle: "short"
      })
    );
    if (!testLabel) {
      return ctx.error(
        "rule",
        "Test print is only supported for ZPL label printers with a media size configured."
      );
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/octet-stream"
    };
    if (route.hasApiKey) {
      const apiKey = await getPrinterApiKey(
        ctx.asSystem.supabase,
        ctx.company.id,
        routeId
      );
      if (apiKey.error) {
        return ctx.error(
          "internal",
          "Failed to read the printer API key",
          apiKey.error
        );
      }
      if (apiKey.data) headers["X-API-Key"] = apiKey.data;
    }

    try {
      const response = await fetch(route.printerUrl, {
        method: "POST",
        headers,
        body: testLabel,
        signal: AbortSignal.timeout(10_000)
      });
      if (!response.ok) {
        return ctx.error(
          "unavailable",
          `Print failed (${response.status} ${response.statusText})`
        );
      }
    } catch (err) {
      return ctx.error(
        "unavailable",
        `Print failed: ${err instanceof Error ? err.message : "Unknown error"}`,
        err
      );
    }
    return { routeId };
  }
});

/**
 * Create or update a label template.
 *
 * @remarks
 * Sets the BinderyPress template a label type prints with on one media size
 * (a 4x2 kanban card, a 2x1 serial label). Every printer loaded with that
 * media size uses it; a label with no template renders built-in. One template
 * per label type and media size: a second is refused as a conflict.
 */
export const saveLabelTemplate = defineServiceFn({
  input: labelTemplateValidator,
  permission: { "settings.printing": "Edit" },
  async run(ctx, { id, ...template }) {
    const result = await upsertLabelTemplate(ctx.asCaller.supabase, {
      ...template,
      id: id || undefined,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (isUniqueViolation(result.error)) {
      return ctx.error(
        "conflict",
        "A template for this label type and media size already exists"
      );
    }
    if (result.error) {
      return ctx.error(
        "internal",
        "Failed to save label template",
        result.error
      );
    }
    return { created: !id };
  }
});

/**
 * Delete a label template. Labels of its type and media size render built-in.
 */
export const removeLabelTemplate = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: { "settings.printing": "Edit" },
  async run(ctx, { id }) {
    const result = await deleteLabelTemplate(
      ctx.asCaller.supabase,
      id,
      ctx.company.id
    );
    if (result.error) {
      return ctx.error(
        "internal",
        "Failed to delete label template",
        result.error
      );
    }
    return { deleted: true };
  }
});

export const removePrinterRoute = defineServiceFn({
  publish: "destructive",
  title: "Delete a printer route",
  description: `Deletes the company's printer route and its API key, then clears it from
every printer assignment that named it (a location's default, each of its
context printers, and its work centers), so no assignment points at a printer that
is gone. The cached printer routing is dropped.`,
  output: rows.printerRoute.pick({ id: true }).meta({ table: "printerRoute" }),
  input: z.object({ id: z.string().min(1) }),
  permission: { "settings.printing": "Edit" },
  async run(ctx, { id }) {
    const client = ctx.asCaller.supabase;
    const result = await deletePrinterRoute(client, id, ctx.company.id);
    if (result.error) {
      return ctx.error(
        "internal",
        "Failed to delete printer route",
        result.error
      );
    }

    // The key of a deleted route can no longer be read; this only tidies it.
    // Only when a row went: RLS can leave the route in place without an error,
    // and its key must stay with it.
    if (result.data?.length) {
      const cleared = await setPrinterApiKey(
        ctx.asSystem.supabase,
        ctx.company.id,
        id,
        null
      );
      if (cleared.error) {
        logger.warning("Failed to delete a printer API key", {
          printerRouteId: id,
          error: cleared.error
        });
      }
    }

    const { data: existing } = await getPrintingSettings(
      client,
      ctx.company.id
    );
    const current = existing?.printing as PrintingSettings | null;
    if (current?.assignments) {
      let dirty = false;
      const assignments = { ...current.assignments };
      for (const [locationId, location] of Object.entries(assignments)) {
        if (!location) continue;
        const next = { ...location };
        if (next.defaultPrinterRouteId === id) {
          next.defaultPrinterRouteId = null;
          dirty = true;
        }
        for (const context of locationPrinterContexts) {
          const assigned = next[context];
          if (assigned?.printerRouteId === id) {
            next[context] = { ...assigned, printerRouteId: null };
            dirty = true;
          }
        }
        if (next.workCenters) {
          const workCenters = { ...next.workCenters };
          for (const [workCenterId, workCenter] of Object.entries(
            workCenters
          )) {
            if (workCenter?.printerRouteId === id) {
              workCenters[workCenterId] = {
                ...workCenter,
                printerRouteId: null
              };
              dirty = true;
            }
          }
          next.workCenters = workCenters;
        }
        assignments[locationId] = next;
      }
      if (dirty) {
        // Settings → Company owns companySettings; this page's permission is the gate.
        await updatePrintingSettings(ctx.asSystem.supabase, ctx.company.id, {
          ...current,
          assignments
        });
      }
    }

    await invalidatePrinterCache(ctx.company.id);
    return { id };
  }
});

export const assignPrinter = defineServiceFn({
  publish: true,
  title: "Assign a printer to a location, one of its contexts or a work center",
  description: `Sets which printer route a location prints to by default, for shipping,
for receiving, or at one of its work centers (\`contextId\` names the work
center), and whether it prints automatically. An empty route clears the
assignment, so the context falls back to the location's default. The
cached printer routing is dropped.`,
  output: z.object({
    locationId: z.string()
  }),
  input: updateAssignmentValidator,
  permission: { "settings.printing": "Edit" },
  async run(ctx, assignment) {
    const client = ctx.asCaller.supabase;
    const { data: existing } = await getPrintingSettings(
      client,
      ctx.company.id
    );
    const current = (existing?.printing as PrintingSettings | null) ?? {
      assignments: {}
    };
    const updated = setContextAssignment(
      current,
      assignment.locationId,
      assignment.context,
      {
        printerRouteId: assignment.printerRouteId || null,
        autoPrint: assignment.autoPrint
      },
      assignment.contextId
    );

    // Settings → Company owns companySettings; this page's permission is the gate.
    const result = await updatePrintingSettings(
      ctx.asSystem.supabase,
      ctx.company.id,
      updated
    );
    if (result.error) {
      return ctx.error(
        "internal",
        "Failed to update the printer assignment",
        result.error
      );
    }
    await invalidatePrinterCache(ctx.company.id);
    return { locationId: assignment.locationId };
  }
});

/**
 * Print a print job again.
 *
 * @remarks
 * Queues a new print job with the company's original job's content, to its
 * printer or to `printerUrl` when given, and starts its delivery. A job still
 * generating has no content and cannot be reprinted, and a ZPL label is
 * refused for another printer at another dpi, which would print it the wrong
 * size. The printer it was printed on always takes it again.
 * Not published: the server POSTs to `printerUrl`, so an API caller could aim
 * it at any address.
 */
export const reprintPrintJob = defineServiceFn({
  input: reprintValidator,
  permission: { "settings.printing": "Edit" },
  async run(ctx, { printJobId, printerUrl }) {
    const client = ctx.asCaller.supabase;
    const [original, originalMeta] = await Promise.all([
      getPrintJobContent(client, printJobId, ctx.company.id),
      getPrintJob(client, printJobId, ctx.company.id)
    ]);
    if (
      original.error ||
      !original.data ||
      originalMeta.error ||
      !originalMeta.data
    ) {
      return ctx.error(
        "notFound",
        "Failed to load print job",
        original.error ?? originalMeta.error
      );
    }
    if (!original.data.content || !original.data.contentType) {
      return ctx.error("rule", "Cannot reprint a job that is still generating");
    }

    // The job keeps only its finished content, not what it was drawn from, so
    // a label for another dpi cannot be redrawn here.
    const targetUrl = printerUrl || originalMeta.data.printerUrl;
    const { data: target } = await client
      .from("printerRoute")
      .select("dpi")
      .eq("printerUrl", targetUrl)
      .eq("companyId", ctx.company.id)
      // The route delivery reads, when several share the URL.
      .order("hasApiKey", { ascending: false })
      .limit(1)
      .maybeSingle();
    // The printer it went to prints the same content the same way again.
    if (
      targetUrl !== originalMeta.data.printerUrl &&
      !canResendToPrinter(
        original.data.contentType,
        original.data.dpi,
        target?.dpi
      )
    ) {
      return ctx.error(
        "rule",
        `This label was printed for a ${original.data.dpi} dpi printer. Print it again from the record to send it to a ${target?.dpi} dpi printer.`
      );
    }

    const job = await createPrintJob(client, {
      companyId: ctx.company.id,
      contentType: original.data.contentType as "zpl" | "pdf",
      content: original.data.content,
      dpi: original.data.dpi,
      printerUrl: targetUrl,
      sourceDocument: originalMeta.data.sourceDocument,
      sourceDocumentId: originalMeta.data.sourceDocumentId,
      sourceDocumentReadableId:
        originalMeta.data.sourceDocumentReadableId ?? undefined,
      description: originalMeta.data.description,
      status: "queued",
      origin: "reprint",
      createdBy: ctx.auditUserId
    });
    if (job.error || !job.data) {
      return ctx.error("internal", "Failed to create reprint", job.error);
    }

    try {
      await trigger("print-job-deliver", {
        printJobId: job.data.id,
        companyId: ctx.company.id
      });
    } catch (err) {
      logger.error("Failed to trigger delivery", {
        companyId: ctx.company.id,
        error: err
      });
    }
    return { printJobId: job.data.id };
  }
});

export const deletePrintJob = defineServiceFn({
  publish: "destructive",
  title: "Delete a print job",
  description: "Deletes the company's print job from the print queue history.",
  output: rows.printJob.pick({ id: true }).meta({ table: "printJob" }),
  input: z.object({ printJobId: z.string().min(1) }),
  permission: { "settings.printing": "Edit" },
  async run(ctx, { printJobId }) {
    const { error } = await requireAffected(
      ctx.asCaller.supabase
        .from("printJob")
        .delete()
        .eq("id", printJobId)
        .eq("companyId", ctx.company.id)
        .select("id")
    );
    if (error) return ctx.error("internal", "Failed to delete job", error);
    return { id: printJobId };
  }
});

/** What a print job printed: its ZPL or PDF content, and the dpi it was drawn for. */
export const viewPrintJobContent = defineServiceFn({
  input: z.object({ printJobId: z.string().min(1) }),
  permission: { "settings.printing": "Edit" },
  async run(ctx, { printJobId }) {
    const content = await getPrintJobContent(
      ctx.asCaller.supabase,
      printJobId,
      ctx.company.id
    );
    if (content.error || !content.data) {
      return ctx.error("notFound", "Failed to load content", content.error);
    }
    return {
      printJobId: content.data.id,
      content: content.data.content,
      contentType: content.data.contentType,
      dpi: content.data.dpi
    };
  }
});

/**
 * Get the editor for one document: the company template, this document's own
 * edits, whether the record is locked, its notes, and its item lines' part
 * number choice.
 */
export const getDocumentEditor = defineServiceFn({
  input: z.object({
    documentType: z.enum(DOCUMENT_EDIT_TYPES),
    documentId: z.string().min(1)
  }),
  permission: { by: "documentType", rules: documentEditPermissions },
  async run(ctx, { documentType, documentId }) {
    const client = ctx.asCaller.supabase;
    const record = await service.getDocumentEditRecord(
      client,
      ctx.company.id,
      documentType,
      documentId
    );
    if (record.error) {
      return ctx.error("internal", "Failed to load the document", record.error);
    }
    if (!record.data) {
      return ctx.error("notFound", "The document could not be found");
    }
    const termsField = DOCUMENT_TERMS_FIELD[documentType];
    const [template, edit, terms, partNumberLines, customFieldSchemas] =
      await Promise.all([
        getCompanyTemplate(client, { companyId: ctx.company.id, documentType }),
        getDocumentEdit(client, {
          companyId: ctx.company.id,
          documentType,
          documentId
        }),
        termsField ? service.getTerms(client, ctx.company.id) : null,
        service.getDocumentPartNumberLines(
          client,
          ctx.company.id,
          documentType,
          documentId
        ),
        // A custom field block's panel names the field it prints.
        getCustomFieldsSchemas(client, {
          companyId: ctx.company.id,
          table: documentType
        })
      ]);
    if (customFieldSchemas.error) {
      return ctx.error(
        "internal",
        "Failed to load the custom fields",
        customFieldSchemas.error
      );
    }
    if (partNumberLines.error) {
      return ctx.error(
        "internal",
        "Failed to load the document's lines",
        partNumberLines.error
      );
    }
    const termsSeed = termsField
      ? ((terms?.data?.[termsField] as JSONContent | null) ?? null)
      : null;
    // The preview's clicks read what the template's sections print.
    const sections = await service.resolveSections(
      client,
      ctx.company.id,
      collectSectionIds(template)
    );
    return {
      ...record.data,
      partNumberDisplay: partNumberLines.data?.summary ?? null,
      partNumberLineCount: partNumberLines.data?.count ?? 0,
      documentType,
      documentId,
      template,
      edit,
      termsSeed,
      sections: Object.values(sections),
      customFields: customFieldNames(customFieldSchemas.data, documentType)
    };
  }
});

/**
 * Save how one document prints: the words, hidden fields and blocks, and Terms
 * that differ from the company template, plus its notes and, when picked, the
 * part numbers every item line prints. Refused once the record is locked; a
 * pick is also refused while the lines' choice cannot change
 * (`partNumberLinesRefusal`).
 */
export const saveDocumentEdit = defineServiceFn({
  input: z.object({
    documentType: z.enum(DOCUMENT_EDIT_TYPES),
    documentId: z.string().min(1),
    blocks: z.array(blockSchema),
    settings: documentSettingsSchema,
    notes: z.record(z.string(), z.unknown()).nullable().optional(),
    /** Which part numbers every line of the document prints. */
    partNumberDisplay: z.enum(PART_NUMBER_DISPLAYS).optional()
  }),
  permission: { by: "documentType", rules: documentEditPermissions },
  async run(ctx, input) {
    const { documentType, documentId } = input;
    if (
      input.partNumberDisplay !== undefined &&
      !DOCUMENT_EDIT_RECORDS[documentType].partNumberLines
    ) {
      return ctx.error("validation", "This document has no part number choice");
    }
    const client = ctx.asCaller.supabase;
    const record = await service.getDocumentEditRecord(
      client,
      ctx.company.id,
      documentType,
      documentId
    );
    if (record.error) {
      return ctx.error("internal", "Failed to load the document", record.error);
    }
    if (!record.data) {
      return ctx.error("notFound", "The document could not be found");
    }
    if (
      input.partNumberDisplay !== undefined &&
      !record.data.partNumbersShown
    ) {
      return ctx.error("validation", "This document has no part number choice");
    }

    const template = await getCompanyTemplate(client, {
      companyId: ctx.company.id,
      documentType
    });
    const edit = diffDocumentEdit(documentType, template, {
      blocks: input.blocks as DocumentBlock[],
      settings: input.settings as DocumentSettings
    });
    const problems = validateDocumentEdit(documentType, template, edit);
    if (problems.length > 0) {
      return ctx.error(
        "validation",
        problems.map((problem) => problem.message).join("\n")
      );
    }

    const saved = await service.saveDocumentEditRow(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      documentType,
      documentId,
      edit,
      notes: input.notes as JSONContent | null | undefined,
      partNumberDisplay: input.partNumberDisplay,
      userId: ctx.auditUserId
    });
    if (saved === "locked") {
      return ctx.error("rule", "This document is locked.");
    }
    if (typeof saved === "object") return ctx.error("rule", saved.refusal);
    if (saved === "notFound") {
      return ctx.error("notFound", "The document could not be found");
    }
    return { documentId };
  }
});

export const saveDocumentTemplate = defineServiceFn({
  publish: true,
  title: "Save a document's layout",
  description: `Writes the company's template for one document type: its blocks, theme,
settings and the header and footer sections it uses. The logo and header
layout (\`headerConfig\`) is edited with the template but lives on the
company-wide header section, so it is saved onto that section in the same
transaction as the template, with the section's name and content kept, and
applies wherever the header is used. A built-in header section is forked
into the company's own copy.`,
  output: z.object({
    documentType: z.enum([
      "issue",
      "jobTraveler",
      "packingSlip",
      "purchaseOrder",
      "purchaseReturnOrder",
      "purchasingRfq",
      "quote",
      "salesInvoice",
      "salesOrder",
      "salesReturnOrder",
      "stockTransfer",
      "trackingLabel"
    ])
  }),
  input: z.object({
    documentType: documentTemplateTypeSchema,
    blocks: z.array(blockSchema),
    theme: themeSchema,
    settings: documentSettingsSchema,
    headerSectionId: z.string().optional(),
    footerSectionId: z.string().optional(),
    headerConfig: sectionConfigSchema.optional()
  }),
  permission: { "settings.documentTemplates": "Edit" },
  async run(ctx, template) {
    // Changed values belong to one document, never to a company template.
    template.settings.valueEdits = undefined;
    template.blocks = withoutDocumentValues(template.blocks as DocumentBlock[]);
    const { headerConfig, headerSectionId } = template;

    const problems = validateTemplateText({
      documentType: template.documentType,
      blocks: template.blocks as DocumentBlock[],
      settings: template.settings as DocumentSettings
    });
    if (problems.length > 0) {
      return ctx.error(
        "validation",
        problems.map((problem) => problem.message).join("\n")
      );
    }

    let header: Parameters<typeof service.upsertDocumentTemplate>[2];
    if (headerConfig && headerSectionId) {
      const resolved = await service.resolveSections(
        ctx.asCaller.supabase,
        ctx.company.id,
        [headerSectionId]
      );
      const section = resolved[headerSectionId];
      header = {
        id: headerSectionId,
        name: section?.name ?? "Default Header",
        content: (section?.content ?? {
          type: "doc",
          content: []
        }) as JSONContent,
        config: headerConfig as Record<string, unknown>
      };
    }

    // The header layout and the template land together or not at all.
    try {
      await service.upsertDocumentTemplate(
        ctx.asSystem.pg,
        {
          companyId: ctx.company.id,
          documentType: template.documentType,
          blocks: template.blocks as DocumentBlock[],
          theme: template.theme as DocumentTheme,
          settings: template.settings as DocumentSettings,
          headerSectionId: headerSectionId || null,
          footerSectionId: template.footerSectionId || null,
          userId: ctx.auditUserId
        },
        header
      );
    } catch (err) {
      return ctx.error("internal", "Failed to save document layout", err);
    }
    return { documentType: template.documentType };
  }
});

export const saveDocumentSection = defineServiceFn({
  publish: true,
  title: "Create or update a shared document section",
  description: `A section is company-wide rich text placed in a document's header, body or
footer. With an \`id\` the section is updated; editing a built-in section
forks it into the company's own copy under the same id, which then
overrides the built-in everywhere it is used. Without an \`id\` a section is
created.`,
  output: z.object({
    saved: z.boolean()
  }),
  input: z.object({
    id: z.string().optional(),
    name: z.string().min(1),
    placement: documentSectionPlacementSchema,
    content: z.record(z.string(), z.unknown()),
    config: sectionConfigSchema.optional()
  }),
  permission: { "settings.documentTemplates": "Edit" },
  async run(ctx, { id, name, placement, content, config }) {
    // The registration line prints on every document type, so it may use only
    // the company variables every type offers.
    const unknown = unknownVariables(
      config?.registrationNumber ?? "",
      COMPANY_MERGE_FIELDS.map((field) => field.token)
    );
    if (unknown.length > 0) {
      return ctx.error(
        "validation",
        `Registration number: unknown variable ${unknown.map((token) => `{${token}}`).join(", ")}`
      );
    }
    const result = await service.upsertDocumentSection(ctx.asCaller.supabase, {
      id,
      companyId: ctx.company.id,
      name,
      placement,
      content: content as JSONContent,
      config: config as Record<string, unknown> | undefined,
      ...(id ? { updatedBy: ctx.auditUserId } : { createdBy: ctx.auditUserId })
    });
    if (result.error) {
      return ctx.error("internal", "Failed to save section", result.error);
    }
    return { saved: true };
  }
});

export const removeDocumentSection = defineServiceFn({
  publish: "destructive",
  title: "Delete a shared document section",
  description: `Templates refer to their header and footer sections without a foreign
key: a template that used the deleted section renders without it.`,
  output: rows.documentSection
    .pick({ id: true })
    .meta({ table: "documentSection" }),
  input: z.object({ id: z.string().min(1) }),
  permission: { "settings.documentTemplates": "Edit" },
  async run(ctx, { id }) {
    const result = await service.deleteDocumentSection(
      ctx.asCaller.supabase,
      id,
      ctx.company.id
    );
    if (result.error) {
      return ctx.error("internal", "Failed to delete section", result.error);
    }
    return { id };
  }
});

const apiKeyFields = {
  name: apiKeyValidator.shape.name,
  expiresAt: apiKeyValidator.shape.expiresAt,
  /** Requests per minute. Saved on a single-tenant deployment only; Carbon Cloud sets it. */
  rateLimit: z.number().int().min(1).max(1_000_000).optional(),
  /** What the key may do: one level per module or page. */
  grants: grantsSchema
};
/**
 * Create an API key.
 *
 * @remarks
 * Generates the key, stores only its hash and last five characters, and
 * returns the raw key once: it can never be read back. API keys are a
 * Business plan feature.
 */
export const createApiKey = defineServiceFn({
  input: z.object(apiKeyFields),
  // Edit, not Create: the key's grants are written without RLS.
  permission: subjectGates("Edit").key,
  async run(ctx, { name, grants, expiresAt, rateLimit }) {
    const rawKey = `crbn_${nanoid()}`;
    const refused = await grantWriteRefusal(
      ctx,
      saveApiKey(ctx.asCaller.supabase, ctx.asSystem.pg, {
        companyId: ctx.company.id,
        actor: ctx.actor,
        actorId: ctx.auditUserId,
        key: {
          name,
          expiresAt,
          rateLimit,
          keyHash: hashApiKey(rawKey),
          keyPreview: rawKey.slice(-5)
        },
        grants
      })
    );
    return refused ?? { key: rawKey };
  }
});

/**
 * Update an API key's name, grants, expiry and, on a single-tenant
 * deployment, requests per minute.
 *
 * @remarks
 * The key itself never changes. Its cached authentication is dropped, so a
 * narrower grant, an earlier expiry or a new limit applies at once.
 */
export const updateApiKey = defineServiceFn({
  input: z.object({ id: z.string().min(1), ...apiKeyFields }),
  permission: subjectGates("Edit").key,
  async run(ctx, { id, name, grants, expiresAt, rateLimit }) {
    const refused = await grantWriteRefusal(
      ctx,
      saveApiKey(ctx.asCaller.supabase, ctx.asSystem.pg, {
        companyId: ctx.company.id,
        actor: ctx.actor,
        actorId: ctx.auditUserId,
        key: { id, name, expiresAt, rateLimit },
        grants
      })
    );
    return refused ?? { id };
  }
});

/**
 * Delete an API key.
 *
 * @remarks
 * The key stops authenticating at once: its cached authentication is dropped
 * (`deleteApiKey`). Edit on API Keys is enough: the delete runs as the system
 * once the gate passes, and a key that was not deleted is refused.
 */
export const revokeApiKey = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: subjectGates("Edit").key,
  async run(ctx, { id }) {
    const refused = await grantWriteRefusal(
      ctx,
      deleteApiKey(ctx.asCaller.supabase, ctx.asSystem.pg, {
        companyId: ctx.company.id,
        id
      })
    );
    return refused ?? { id };
  }
});

export const deactivateCompanyIntegration = defineServiceFn({
  publish: "destructive",
  title: "Disconnect an integration",
  description: `Marks the company's integration inactive, runs the integration's own
uninstall step (removing its webhooks, for example) and drops its cached
health. Integrations outside the always-available set need the plan's
integrations feature.`,
  output: rows.company
    .pick({ id: true, name: true })
    .meta({ table: "company" }),
  input: z.object({ id: z.string().min(1) }),
  permission: { "settings.integrations": "Edit" },
  async run(ctx, { id }) {
    if (
      !isIntegrationWhitelisted(id) &&
      !(await companyHasFeature(ctx.asCaller.supabase, ctx.company.id, {
        feature: "INTEGRATIONS"
      }))
    ) {
      return ctx.error("entitlement", "Integrations require an upgraded plan");
    }

    const integration = availableIntegrations.find((i) => i.id === id);
    if (!integration) return ctx.error("notFound", "Integration not found");

    const update = await service.deactivateIntegration(ctx.asCaller.supabase, {
      id,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return ctx.error(
        "internal",
        "Failed to disconnect integration",
        update.error
      );
    }

    const hooks = getIntegrationServerHooks(id);
    if (hooks?.onUninstall) await hooks.onUninstall(ctx.company.id);

    await service.invalidateIntegrationHealthCache(id, ctx.company.id);
    return { id, name: integration.name };
  }
});

/**
 * Rename an account connected to a workflow integration.
 *
 * @remarks
 * The name a workflow step's account picker shows. Names are unique per app.
 */
export const renameIntegrationConnection = defineServiceFn({
  input: z.object({ id: z.string().min(1), name: z.string().trim().min(1) }),
  permission: { "settings.integrations": "Edit" },
  async run(ctx, { id, name }) {
    // The table is read-only to API roles, so every write goes through the
    // service role, scoped by the caller's company.
    const connection = await readConnection(
      ctx.asSystem.supabase,
      ctx.company.id,
      id
    );
    if (connection === null) {
      return ctx.error("notFound", "Connection not found");
    }

    const update = await renameConnection(
      ctx.asSystem.supabase,
      ctx.company.id,
      id,
      name,
      ctx.auditUserId
    );
    // Names are unique per app: the unique index refuses a taken one.
    if (update.error?.code === "23505") {
      return ctx.error(
        "conflict",
        "An account is already called that — pick a different name."
      );
    }
    if (update.error) {
      return ctx.error("internal", "Failed to rename connection", update.error);
    }
    return { id };
  }
});

/**
 * Disconnect an account connected to a workflow integration.
 *
 * @remarks
 * Drops the account's token and marks it Revoked. The account stays listed, so
 * a workflow step that uses it says "reconnect" rather than naming an account
 * that is gone.
 */
export const disconnectIntegrationConnection = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: { "settings.integrations": "Edit" },
  async run(ctx, { id }) {
    const connection = await readConnection(
      ctx.asSystem.supabase,
      ctx.company.id,
      id
    );
    if (connection === null) {
      return ctx.error("notFound", "Connection not found");
    }

    try {
      await disconnectConnection(
        ctx.asSystem.supabase,
        ctx.company.id,
        connection.pieceName,
        id,
        ctx.auditUserId
      );
    } catch (err) {
      return ctx.error("internal", "Failed to disconnect", err);
    }

    // The card's badge is cached (five minutes while healthy) and its health is
    // computed from these rows, so without this Settings keeps saying "Healthy"
    // for an account the builder already treats as disconnected.
    await service.invalidateIntegrationHealthCache(
      connection.pieceName,
      ctx.company.id
    );
    return { id };
  }
});

export const enableCompanyAuditLog = defineServiceFn({
  publish: true,
  title: "Turn audit logging on",
  description: `Records every change to the company's audited tables from now on. Audit
logging is a Business plan feature.`,
  output: rows.company
    .pick({ auditLogEnabled: true })
    .meta({ table: "company" }),
  input: z.object({}),
  permission: { "settings.auditLogs": "Edit" },
  async run(ctx) {
    try {
      await enableAuditLog(ctx.asCaller.supabase, ctx.company.id);
    } catch (err) {
      if (err instanceof EntitlementError) {
        return ctx.error(
          "entitlement",
          "Upgrade to Business to enable audit logging"
        );
      }
      return ctx.error("internal", "Failed to enable audit logging", err);
    }
    return { auditLogEnabled: true };
  }
});

export const disableCompanyAuditLog = defineServiceFn({
  publish: "destructive",
  title: "Turn audit logging off",
  description: `Stops recording changes; the log written so far is kept. A controlled
environment cannot turn audit logging off.`,
  output: rows.company
    .pick({ auditLogEnabled: true })
    .meta({ table: "company" }),
  input: z.object({}),
  permission: { "settings.auditLogs": "Edit" },
  async run(ctx) {
    if (CONTROLLED_ENVIRONMENT) {
      return ctx.error(
        "rule",
        "Audit logging cannot be disabled in a controlled environment"
      );
    }
    try {
      await disableAuditLog(ctx.asCaller.supabase, ctx.company.id);
    } catch (err) {
      return ctx.error("internal", "Failed to disable audit logging", err);
    }
    return { auditLogEnabled: false };
  }
});

/** A signed URL that downloads one of the company's audit log archives. */
export const getAuditArchiveDownloadUrl = defineServiceFn({
  input: z.object({ archiveId: z.string().min(1) }),
  permission: { "settings.auditLogs": "Edit" },
  async run(ctx, { archiveId }) {
    try {
      const url = await getArchiveDownloadUrl(
        ctx.asSystem.supabase,
        archiveId,
        ctx.company.id
      );
      return { url };
    } catch (err) {
      return ctx.error("internal", "Failed to generate download URL", err);
    }
  }
});

/** A Stripe billing portal session for the company, for its subscription. */
export const getBillingPortalUrl = defineServiceFn({
  input: z.object({}),
  permission: { "settings.billing": "Edit" },
  async run(ctx) {
    // An API key or a job is never the owner.
    const callerId = ctx.actor.type === "user" ? ctx.actor.userId : null;
    if (!(await isCompanyOwner(ctx.company.id, callerId))) {
      return ctx.error(
        "forbidden",
        "Only the company owner can manage the subscription"
      );
    }
    try {
      const plans = await ctx.asCaller.supabase
        .from("plan")
        .select("stripePriceId")
        .eq("userBasedPricing", true);
      const priceIds = plans.data?.map((plan) => plan.stripePriceId);
      const url = await getBillingPortalRedirectUrl({
        companyId: ctx.company.id,
        priceIds
      });
      return { url };
    } catch (err) {
      return ctx.error("internal", "Failed to access billing portal", err);
    }
  }
});

/**
 * Transfer ownership of the company group to another user.
 *
 * @remarks
 * The owner holds billing and the group's administrative settings. Only the
 * current owner may transfer, to an active employee of a company in the group
 * (`ownershipTransferRefusal`). `companyGroup` has no update policy, so the
 * write runs as the system, for this company's group only.
 */
export const transferCompanyOwnership = defineServiceFn({
  input: z.object({ newOwnerId: z.string().min(1) }),
  permission: { "settings.billing": "Edit" },
  async run(ctx, { newOwnerId }) {
    const callerId = ctx.actor.type === "user" ? ctx.actor.userId : null;
    const transfer = await service.readOwnershipTransfer(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      newOwnerId
    });
    if (!transfer) {
      return ctx.error("notFound", "The company has no group");
    }
    const refusal = ownershipTransferRefusal({
      ownerId: transfer.ownerId,
      callerId,
      newOwnerId,
      newOwnerIsGroupEmployee: transfer.newOwnerIsGroupEmployee
    });
    if (refusal === "notOwner" || !callerId) {
      return ctx.error(
        "forbidden",
        "Only the company owner can transfer ownership"
      );
    }
    if (refusal === "sameOwner") {
      return ctx.error("validation", "Choose another employee as the owner");
    }
    if (refusal === "notEmployee") {
      return ctx.error(
        "validation",
        "The new owner must be an active employee of the company"
      );
    }

    const transferred = await service.setCompanyGroupOwner(ctx.asSystem.pg, {
      groupId: transfer.groupId,
      fromOwnerId: callerId,
      toOwnerId: newOwnerId,
      userId: ctx.auditUserId
    });
    if (!transferred) {
      return ctx.error("conflict", "The company's owner changed meanwhile");
    }
    logOwnershipTransfer({
      actor: callerId,
      companyId: ctx.company.id,
      companyGroupId: transfer.groupId,
      toOwnerId: newOwnerId
    });
    return { ownerId: newOwnerId };
  }
});

/**
 * Set the tags of some records of one table.
 *
 * @remarks
 * Replaces the `tags` of each record. Row-level security decides which
 * records the caller may change.
 */
export const setRecordTags = defineServiceFn({
  input: z.object({
    table: z.string().min(1),
    ids: z.array(z.string()),
    tags: z.array(z.string())
  }),
  permission: "employee",
  async run(ctx, { table, ids, tags }) {
    const { error } = await ctx.asCaller.supabase
      // @ts-expect-error: the table is the caller's, for any taggable record
      .from(table)
      .update(
        unchecked({
          tags,
          updatedBy: ctx.auditUserId,
          updatedAt: datetime.timestamp()
        })
      )
      .in(unchecked("id"), ids);
    if (error) return ctx.error("internal", "Failed to update tags", error);
    return { ids };
  }
});

export const setRecordCustomFields = defineServiceFn({
  publish: true,
  title: "Set the custom field values of some records of one table",
  description: `Sets the fields sent on each record, as a record's properties panel saves
one field: a field not sent keeps its stored value, so two saves of
different fields of one record both stand, and a null removes a field of
a type that takes null.
Only the company's records change, and row-level security decides which of
them the caller may change. A table that takes no custom fields is refused.
So is a key that is not one of the table's custom fields, and a value its
field's input never sends, unless the records already hold that value,
which the call then leaves as it is. The values each data type takes:
Yes/No "on" or ""; Date a YYYY-MM-DD date or null; List one of the field's
options or null; Numeric a number, a numeric string or null; Text any
string; Link a web address or ""; User, Customer and Supplier an id. A File
field takes none. A call that changes no record is refused. An API key needs
Edit on the page that owns the table (Parts for part, Materials for
material; any item page for a table every item type shares, such as
makeMethod).

Returns The ids of the records changed.`,
  output: z.object({
    ids: z.array(z.string())
  }),
  input: z.object({
    table: z
      .string()
      .min(1)
      .describe(
        "A table with custom fields, such as part, customer, salesOrder or job. See settings_getCustomFieldsTables."
      ),
    ids: z
      .array(z.string())
      .min(1)
      .max(100)
      .describe("The records to change, at most 100."),
    customFields: z
      .record(z.string(), z.unknown())
      .describe(
        "The fields to set, keyed by custom field id. See settings_getCustomFields."
      )
  }),
  permission: "employee",
  async run(ctx, { table, ids, customFields }) {
    const scope = await service.getCustomFieldTableEditScope(
      ctx.asSystem.supabase,
      table
    );
    if (scope.error) {
      return ctx.error(
        "internal",
        "Failed to read the custom field table",
        scope.error
      );
    }
    if (!scope.data) {
      return ctx.error("validation", `${table} has no custom fields`);
    }
    // Row-level security asks Edit on the page that owns the table.
    if (ctx.actor.type === "apiKey" && scope.data.pages.length === 0) {
      return ctx.error(
        "forbidden",
        `No page owns ${table}: an API key cannot change its records`
      );
    }
    const keyRefused = refuseKeyWithout(ctx, {
      anyOf: anyOf(scope.data.pages, "Edit")
    });
    if (keyRefused) return keyRefused;

    const { scopeColumn } = scope.data;
    const scopeId =
      scopeColumn === "companyId" ? ctx.company.id : ctx.company.groupId;

    const fields = await service.getTableCustomFieldTypes(
      ctx.asCaller.supabase,
      table,
      ctx.company.id
    );
    if (fields.error) {
      return ctx.error(
        "internal",
        "Failed to read the custom fields",
        fields.error
      );
    }
    const stored = await service.getRecordsCustomFields(ctx.asCaller.supabase, {
      table,
      ids,
      scopeColumn,
      scopeId
    });
    if (stored.error) {
      return ctx.error("internal", "Failed to read the records", stored.error);
    }
    const { write, notFields, badValues } = service.classifyCustomFieldKeys(
      customFields,
      fields.data ?? [],
      (stored.data ?? []).map((record) => record.customFields)
    );

    const refusals: string[] = [];
    if (notFields.length > 0) {
      refusals.push(`Not a custom field of ${table}: ${notFields.join(", ")}`);
    }
    if (badValues.length > 0) {
      refusals.push(`Not a value these fields take: ${badValues.join(", ")}`);
    }
    if (refusals.length > 0) {
      return ctx.error("validation", refusals.join(". "));
    }

    // A value taken only because every record already holds it is left out
    // of the write, neither set nor cleared: written back, it would undo a
    // save another person made to that field since this caller read it.
    const { data, error } = await service.updateRecordCustomFields(
      ctx.asCaller.supabase,
      {
        table,
        ids,
        scopeColumn,
        scopeId,
        customFields: write,
        updatedBy: ctx.auditUserId
      }
    );
    if (error) {
      return ctx.error("internal", "Failed to update custom fields", error);
    }
    const changed = data ?? [];
    if (changed.length === 0) {
      return ctx.error(
        "notFound",
        "No record was changed: none exists in this company that you can change"
      );
    }
    return { ids: changed.map((row) => row.id) };
  }
});

export const transitionSyncOperations = defineServiceFn({
  publish: true,
  title: "Retry, re-send or skip accounting sync operations",
  description: `"Pending" queues each operation for sync again (retry, re-send);
"Skipped" drops it from the inbox. Each operation's transition is checked
against its current status, and one that cannot move is reported.`,
  output: z.object({
    count: z.number(),
    to: z.enum(["Pending", "Skipped"])
  }),
  input: z.object({
    ids: z
      .array(z.string().min(1))
      .min(1, { message: "No operations selected" })
      .max(500, { message: "Select at most 500 operations at once" }),
    to: z.enum(["Pending", "Skipped"])
  }),
  permission: { "settings.integrations": "Edit" },
  async run(ctx, { ids, to }) {
    const result = await service.transitionSyncOperations(
      ctx.asCaller.supabase,
      { ids, companyId: ctx.company.id, to, userId: ctx.auditUserId }
    );
    if (result.error) {
      return ctx.error(
        "internal",
        "Failed to update sync operations",
        result.error
      );
    }
    if (result.failures.length > 0) {
      logger.warning("Sync operations were not transitioned", {
        companyId: ctx.company.id,
        to,
        failures: result.failures
      });
      return ctx.error(
        "rule",
        result.moved > 0
          ? `Updated ${result.moved} of ${result.moved + result.failures.length} sync operations`
          : "Failed to update sync operation",
        result.failures
      );
    }
    return { count: result.moved, to };
  }
});

/** Propose provider accounts for unmapped Carbon accounts, with AI. Writes nothing. */
export const suggestAccountMappings = defineServiceFn({
  input: z.object({
    accounts: z.array(
      z.object({
        id: z.string().min(1),
        number: z.string().nullable(),
        name: z.string()
      })
    ),
    providerAccounts: z.array(
      z.object({
        id: z.string().min(1),
        code: z.string().nullable().optional(),
        name: z.string().nullable().optional()
      })
    )
  }),
  permission: { "settings.integrations": "Edit" },
  async run(ctx, { accounts, providerAccounts }) {
    const result = await suggestAccountMatchesWithAI({
      accounts,
      providerAccounts
    });
    if (result.error || !result.data) {
      return ctx.error(
        "internal",
        "Failed to suggest account mappings",
        result.error
      );
    }
    return { proposals: result.data };
  }
});

/** Map Carbon accounts to an accounting integration's accounts. */
export const saveAccountMappings = defineServiceFn({
  input: z.object({
    integrationId: z.string().min(1),
    mappings: z
      .array(accountMappingEntrySchema)
      .min(1, { message: "No account mappings to save" })
  }),
  permission: { "settings.integrations": "Edit" },
  async run(ctx, { integrationId, mappings }) {
    const result = await upsertAccountMappings(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      integration: integrationId,
      userId: ctx.auditUserId,
      mappings
    });
    if (result.error) {
      return ctx.error(
        "internal",
        "Failed to save account mappings",
        result.error
      );
    }
    return { count: mappings.length };
  }
});
export const updateDimensionSync = defineServiceFn({
  publish: true,
  title:
    "Set which Carbon dimensions ride along on the journals pushed to an accounting integration",
  description: `Each slot pairs a Carbon dimension with one of the provider's analytics
targets; the slots are checked against the targets the provider declares
and its slot limit. No slots turns dimension sync off. Unmapped values are
warned about or dropped.`,
  output: z.object({
    integrationId: z.string()
  }),
  input: z.object({
    integrationId: z.string().min(1),
    slots: z.array(dimensionSlotEntrySchema),
    onUnmappedDimensionValue: z.enum(["warn", "drop"])
  }),
  permission: { "settings.integrations": "Edit" },
  async run(ctx, { integrationId, slots, onUnmappedDimensionValue }) {
    const providerTargets = await service.getProviderDimensionTargets(
      ctx.asCaller.supabase,
      ctx.company.id,
      integrationId
    );
    if (!providerTargets.supported) {
      return ctx.error(
        "rule",
        "This integration does not support dimension sync"
      );
    }
    // Clearing every slot is always allowed; validating a non-empty config
    // against a failed target fetch would reject every target as unknown.
    if (slots.length > 0 && providerTargets.targetsError) {
      return ctx.error(
        "unavailable",
        "Couldn't load the provider's dimension targets — try again"
      );
    }
    const slotErrors = validateDimensionSlots({
      slots,
      targets: providerTargets.targets,
      maxSlots: providerTargets.maxSlots ?? undefined
    });
    if (slotErrors.length > 0) {
      return ctx.error(
        "rule",
        "Invalid dimension slot configuration",
        slotErrors.join(" ")
      );
    }

    const existing = await service.integrationSettings(ctx, integrationId);
    if (!existing) {
      return ctx.error("notFound", "Failed to load integration settings");
    }
    const postingSync =
      (existing.settings.postingSync as Record<string, unknown> | undefined) ??
      {};

    // The v2 shim-marker keys are deliberately left in place: this does not
    // write the v3 sourceTypes record, so stripping them would make the
    // schema shim lose the stored v2 enabled set on the next read.
    const saved = await service.saveIntegrationMetadata(
      ctx,
      integrationId,
      existing.active ?? true,
      {
        ...existing.metadata,
        settings: {
          ...existing.settings,
          postingSync: {
            ...postingSync,
            dimensionSlots: slots,
            onUnmappedDimensionValue
          }
        }
      },
      "Failed to update dimension sync settings"
    );
    return saved ?? { integrationId };
  }
});

/** Map Carbon dimension values to an accounting integration's analytics values. */
export const saveDimensionValueMappings = defineServiceFn({
  input: z.object({
    integrationId: z.string().min(1),
    mappings: z
      .array(dimensionValueMappingEntrySchema)
      .min(1, { message: "No dimension value mappings to save" })
  }),
  permission: { "settings.integrations": "Edit" },
  async run(ctx, { integrationId, mappings }) {
    const failures: string[] = [];
    // ponytail: one upsert per value, as the match drawer confirms a page of
    // names; a batched upsert in the engine when it confirms thousands.
    for (const mapping of mappings) {
      const result = await upsertDimensionValueMapping(ctx.asSystem.pg, {
        companyId: ctx.company.id,
        integration: integrationId,
        ...mapping,
        userId: ctx.auditUserId
      });
      if (result.error) failures.push(result.error);
    }
    if (failures.length > 0) {
      const succeeded = mappings.length - failures.length;
      return ctx.error(
        succeeded > 0 ? "rule" : "internal",
        succeeded > 0
          ? `Saved ${succeeded} of ${mappings.length} dimension value mappings`
          : mappings.length === 1
            ? "Failed to save dimension value mapping"
            : "Failed to save dimension value mappings",
        failures[0]
      );
    }
    return { count: mappings.length };
  }
});

/**
 * Map Carbon tax codes to an accounting integration's tax rates.
 *
 * @remarks
 * Xero and QuickBooks Online only: each mapping names one tax code (or the
 * "no tax code" fallback), the direction it is used in (sales or purchase)
 * and the provider's rate. The rate must be one the provider offers now; its
 * name and percentage are read from the provider, never from the form. A
 * Reverse Charge code charges no tax on sales, so its sales rate must be 0%.
 * Written all or none.
 */
export const saveTaxCodeMappings = defineServiceFn({
  input: z.object({
    integrationId: z.string().min(1),
    mappings: z
      .array(taxCodeMappingEntrySchema)
      .min(1, { message: "No tax code mappings to save" })
  }),
  permission: { "settings.integrations": "Edit" },
  async run(ctx, { integrationId, mappings }) {
    if (!service.TAX_RATE_MAPPING_PROVIDERS.has(integrationId)) {
      return ctx.error("rule", "This integration does not map tax codes");
    }
    const provider = await service.getProviderTaxRateOptions(
      ctx.asSystem.supabase,
      ctx.company.id,
      integrationId
    );
    if (provider.optionsError) {
      return ctx.error("internal", "Failed to load the provider's tax rates");
    }
    const resolved = mappings.map((mapping) => ({
      mapping,
      option: provider.options.find(
        (option) =>
          option.id === mapping.externalId &&
          option.direction === mapping.direction
      )
    }));
    const unknown = resolved.find(({ option }) => !option);
    if (unknown) {
      return ctx.error(
        "rule",
        `${unknown.mapping.externalId} is not an active ${unknown.mapping.direction} tax rate in the provider`
      );
    }
    const reverseCharge = await loadReverseChargeCodeIds(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      taxCodeIds: mappings
        .filter((m) => m.direction === "sales")
        .map((m) => m.taxCodeId)
    });
    if (
      resolved.some(
        ({ mapping, option }) =>
          mapping.direction === "sales" &&
          reverseCharge.has(mapping.taxCodeId) &&
          option!.rate !== 0
      )
    ) {
      return ctx.error(
        "rule",
        "A Reverse Charge tax code charges no tax on sales. Map its sales use to a 0% rate."
      );
    }
    const result = await upsertTaxCodeMappings(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      integration: integrationId,
      userId: ctx.auditUserId,
      mappings: resolved.map(({ mapping, option }) => ({
        taxCodeId: mapping.taxCodeId,
        direction: mapping.direction,
        externalId: mapping.externalId,
        externalName: option!.name,
        externalRate: option!.rate
      }))
    });
    if (result.error) {
      return ctx.error(
        "internal",
        mappings.length === 1
          ? "Failed to save tax code mapping"
          : "Failed to save tax code mappings",
        result.error
      );
    }
    return { count: mappings.length };
  }
});

export const setIntegrationSyncEnabled = defineServiceFn({
  publish: true,
  title: "Turn an accounting integration's sync on or off",
  description: `A new connection starts with sync off. Turning it on is refused until
every required account is mapped, so the first push cannot park a wall of
unmapped-account warnings. Xero and QuickBooks Online also need a provider
rate for every tax code in each direction it is used in.`,
  output: z.object({
    syncEnabled: z.boolean()
  }),
  input: z.object({
    integrationId: z.string().min(1),
    syncEnabled: z.boolean()
  }),
  permission: { "settings.integrations": "Edit" },
  async run(ctx, { integrationId, syncEnabled }) {
    const existing = await service.integrationSettings(ctx, integrationId);
    if (!existing?.active) {
      return ctx.error("notFound", "Failed to load integration settings");
    }

    if (syncEnabled) {
      const unmapped = await getUnmappedRequiredAccounts(ctx.asSystem.pg, {
        companyId: ctx.company.id,
        integration: integrationId
      });
      if (unmapped.error || !unmapped.data) {
        return ctx.error(
          "internal",
          "Failed to check the account mapping",
          unmapped.error
        );
      }
      if (unmapped.data.length > 0) {
        return ctx.error(
          "rule",
          `Map the remaining ${unmapped.data.length} required account${
            unmapped.data.length === 1 ? "" : "s"
          } before turning on sync`
        );
      }

      // A document whose code has no mapping parks with UNMAPPED_TAX_CODES.
      // Rillet maps no tax codes.
      if (service.TAX_RATE_MAPPING_PROVIDERS.has(integrationId)) {
        const unmappedTaxCodes = await getUnmappedTaxCodes(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          integration: integrationId
        });
        if (unmappedTaxCodes.error || !unmappedTaxCodes.data) {
          return ctx.error(
            "internal",
            "Failed to check the tax code mapping",
            unmappedTaxCodes.error
          );
        }
        const unmappedTaxCodeCount = new Set(
          unmappedTaxCodes.data.map((code) => code.taxCodeId)
        ).size;
        if (unmappedTaxCodeCount > 0) {
          return ctx.error(
            "rule",
            `Map the remaining ${unmappedTaxCodeCount} tax code${
              unmappedTaxCodeCount === 1 ? "" : "s"
            } before turning on sync`
          );
        }
      }
    }

    const saved = await service.saveIntegrationMetadata(
      ctx,
      integrationId,
      existing.active,
      {
        ...existing.metadata,
        settings: { ...existing.settings, syncEnabled }
      },
      "Failed to update sync"
    );
    return saved ?? { syncEnabled };
  }
});

export const updatePostingSync = defineServiceFn({
  publish: true,
  title: "Set how an accounting integration receives postings",
  description: `Posting sync is always on. Each journal-represented source type except
Manual is sent, individually or as a daily summary (\`sourceTypeConfigs\`:
"<source type>|individual" or "|daily-summary"; an unlisted type takes its
default). Receivables, payables, credit memos and supplier credits each go
as documents, as journals or not at all. A posting into a locked provider
period is parked or redated, and \`lockDate\` is the provider's lock date.
Keys this form does not own (the weekly reconciliation's) are kept.`,
  output: z.object({
    integrationId: z.string()
  }),
  input: z.object({
    integrationId: z.string().min(1),
    sourceTypeConfigs: z.array(
      z
        .string()
        .regex(
          /^[^|]+\|(individual|daily-summary)$/,
          "Malformed source-type config"
        )
    ),
    familyAr: z.enum(["documents", "journals", "none"]),
    familyAp: z.enum(["documents", "journals", "none"]),
    familyCreditMemo: z.enum(["documents", "journals", "none"]),
    familySupplierCredit: z.enum(["documents", "journals", "none"]),
    periodLockPolicy: z.enum(["park", "redate"]),
    lockDate: z.string().optional()
  }),
  permission: { "settings.integrations": "Edit" },
  async run(ctx, input) {
    const granularityBySourceType = new Map(
      input.sourceTypeConfigs.map((config) => {
        const separator = config.lastIndexOf("|");
        return [
          config.slice(0, separator),
          config.slice(separator + 1) as "individual" | "daily-summary"
        ] as const;
      })
    );
    const sourceTypes: Record<
      string,
      { enabled: boolean; granularity: "individual" | "daily-summary" }
    > = {};
    for (const sourceType of JOURNAL_ENTRY_SOURCE_TYPES) {
      if (POSTING_POLICY[sourceType].representation !== "journal") continue;
      if (sourceType === "Manual") continue;
      sourceTypes[sourceType] = {
        enabled: true,
        granularity:
          granularityBySourceType.get(sourceType) ??
          POSTING_POLICY[sourceType].defaultGranularity
      };
    }

    const existing = await service.integrationSettings(
      ctx,
      input.integrationId
    );
    if (!existing) {
      return ctx.error("notFound", "Failed to load integration settings");
    }

    // Saving writes the v3 shape: the v2 shim markers (includeManual,
    // consolidation, the legacy sourceTypes array) and the old master
    // `enabled` are dropped, or the schema shim would read the fragment as v2.
    const {
      includeManual: _includeManual,
      consolidation: _consolidation,
      sourceTypes: _legacySourceTypes,
      enabled: _enabled,
      ...postingSync
    } = (existing.settings.postingSync as
      | Record<string, unknown>
      | undefined) ?? {};

    const saved = await service.saveIntegrationMetadata(
      ctx,
      input.integrationId,
      existing.active ?? true,
      {
        ...existing.metadata,
        settings: {
          ...existing.settings,
          postingSync: {
            ...postingSync,
            families: {
              ar: input.familyAr,
              ap: input.familyAp,
              creditMemo: input.familyCreditMemo,
              supplierCredit: input.familySupplierCredit
            },
            sourceTypes,
            periodLockPolicy: input.periodLockPolicy,
            ...(input.lockDate ? { lockDate: input.lockDate } : {})
          }
        }
      },
      "Failed to update posting sync settings"
    );
    return saved ?? { integrationId: input.integrationId };
  }
});

/**
 * Map an OEE integration's device to a work center, or unmap it.
 *
 * @remarks
 * Only a station the current connection reports can be mapped: a list read
 * before the API key changed could name a station the provider does not
 * have, whose mapping would never sync. The stored name, site and time zone
 * are the provider's. No work center unmaps the device. OEE integrations are
 * a commercial feature.
 */
export const saveOeeDeviceMapping = defineServiceFn({
  input: z.object({
    integrationId: z.string().min(1),
    externalDeviceId: z.string().min(1),
    deviceName: z.string().min(1),
    workCenterId: z.string().optional()
  }),
  permission: { "settings.integrations": "Edit" },
  async run(
    ctx,
    { integrationId, externalDeviceId, deviceName, workCenterId }
  ) {
    let device: OeeDevice | undefined;
    if (workCenterId) {
      const provider = await service.listOeeDevices(
        ctx.company.id,
        integrationId
      );
      device = provider.devices.find(
        (candidate) => candidate.externalDeviceId === externalDeviceId
      );
      if (!device) {
        return ctx.error(
          "rule",
          `Failed to save device mapping: ${
            provider.error ?? `${deviceName} is not a station of this provider`
          }`
        );
      }
    }

    let result: { error: string | null };
    try {
      result =
        workCenterId && device
          ? await upsertWorkCenterDevice(
              ctx.asCaller.supabase,
              ctx.asSystem.pg,
              {
                companyId: ctx.company.id,
                userId: ctx.auditUserId,
                integration: integrationId,
                externalDeviceId,
                externalSiteId: device.externalSiteId,
                siteTimezone: device.siteTimezone,
                deviceName: device.name,
                workCenterId
              }
            )
          : await deleteWorkCenterDevice(
              ctx.asCaller.supabase,
              ctx.asSystem.pg,
              {
                companyId: ctx.company.id,
                userId: ctx.auditUserId,
                integration: integrationId,
                externalDeviceId
              }
            );
    } catch (err) {
      if (!(err instanceof EntitlementError)) throw err;
      return ctx.error(
        "entitlement",
        `Failed to save device mapping: ${err.message}`
      );
    }
    if (result.error) {
      return ctx.error(
        "rule",
        `Failed to save device mapping: ${result.error}`
      );
    }
    return { externalDeviceId, workCenterId: workCenterId ?? null };
  }
});
export const getAccountsPayableBillingAddress = defineServiceFn({
  publish: "read",
  title: "Get accounts payable billing address",
  output: rows.companyAccountsPayableBillingAddress,
  input: z.record(z.string(), z.unknown()),
  permission: { "settings.purchasing": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getAccountsPayableBillingAddress(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

export const getAccountsReceivableBillingAddress = defineServiceFn({
  publish: "read",
  title: "Get accounts receivable billing address",
  output: rows.companyAccountsPayableBillingAddress,
  input: z.record(z.string(), z.unknown()),
  permission: { "settings.invoicing": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getAccountsReceivableBillingAddress(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

export const getApiKeys = defineServiceFn({
  publish: true,
  title: "Get api keys",
  output: z.array(
    z
      .object({
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        expiresAt: z.string().nullable(),
        id: z.string(),
        keyHash: z.string(),
        keyPreview: z.string().nullable(),
        lastUsedAt: z.string().nullable(),
        name: z.string(),
        rateLimit: z.number(),
        rateLimitWindow: z.string(),
        scopes: z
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
        updatedBy: z.string().nullable(),
        permission: z.array(
          z.object({
            level: z.enum(["Create", "Edit", "Full", "None", "View"]),
            module: z.enum([
              "Accounting",
              "Documents",
              "Inventory",
              "Invoicing",
              "Items",
              "Messaging",
              "Parts",
              "People",
              "Printing",
              "Production",
              "Projects",
              "Purchasing",
              "Quality",
              "Resources",
              "Sales",
              "Service",
              "Settings",
              "Users",
              "Workflows"
            ]),
            page: z.string().nullable()
          })
        )
      })
      .meta({ table: "apiKey" })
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
  permission: { "settings.apiKeys": "Edit" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getApiKeys(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getCompanies = defineServiceFn({
  publish: "read",
  title: "List the companies the caller belongs to, with their logo URLs",
  output: z.array(rows.companies),
  input: z.record(z.string(), z.unknown()),
  permission: { "settings.companies": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCompanies(ctx.asCaller.supabase, ctx.auditUserId)
    );
  }
});

export const getEmployeeCompanies = defineServiceFn({
  publish: "read",
  title: "The companies a user can enter in the ERP",
  output: z.array(rows.companies),
  input: z.record(z.string(), z.unknown()),
  permission: { "settings.companies": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getEmployeeCompanies(ctx.asCaller.supabase, ctx.auditUserId)
    );
  }
});

export const getIndustries = defineServiceFn({
  publish: "read",
  title: "Get industries",
  output: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      description: z.string().nullable(),
      iconName: z.string().nullable()
    })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: { "settings.company": "View" },
  async run(ctx) {
    return unwrap(ctx, await service.getIndustries(ctx.asCaller.supabase));
  }
});

export const getCompany = defineServiceFn({
  publish: "read",
  title: "Get company",
  output: rows.company,
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCompany(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getCompanySettings = defineServiceFn({
  publish: "read",
  title: "Get company settings",
  output: z
    .object({
      accountingActivatedAt: z.string().nullable(),
      accountingActivatedBy: z.string().nullable(),
      accountingCutoverDate: z.string().nullable(),
      accountingEnabled: z.boolean(),
      accountsPayableAddress: z.boolean().nullable(),
      accountsPayableEmail: z.string().nullable(),
      accountsReceivableAddress: z.boolean().nullable(),
      accountsReceivableEmail: z.string().nullable(),
      allowLowercaseItemIds: z.boolean(),
      assetTaxDepreciationEnabled: z.boolean(),
      assetTaxRate: z.number().nullable(),
      autoPickingListOnRelease: z.boolean(),
      autoSelectMaterialWithoutPickingList: z.boolean(),
      autoStartOperationTimer: z.boolean(),
      burdenRateType: z.enum(["Actual", "Final", "Provisional", "Target"]),
      certificationTextExempt: z.string().nullable(),
      certificationTextNonExempt: z.string().nullable(),
      consoleEnabled: z.boolean(),
      customerPartNumberDisplay: z.enum([
        "Ours First",
        "Ours Only",
        "Theirs First",
        "Theirs Only"
      ]),
      defaultCustomerCc: z.array(z.string()).nullable(),
      defaultPlanningHorizonDays: z.number().nullable(),
      defaultResponsibleEmployee: z.string().nullable(),
      defaultSupplierCc: z.array(z.string()).nullable(),
      deliveryDateControl: z.enum(["Capacity", "Lead Time", "None", "Stock"]),
      digitalQuoteEnabled: z.boolean(),
      digitalQuoteIncludesPurchaseOrders: z.boolean(),
      digitalQuoteNotificationGroup: z.array(z.string()),
      enforceInspectionFourEyes: z.boolean(),
      forecastConsumptionBackwardPeriods: z.number(),
      forecastConsumptionForwardPeriods: z.number(),
      gaugeCalibrationExpiredNotificationGroup: z.array(z.string()),
      holdUnitsWithOpenIssues: z.boolean(),
      id: z.string(),
      includeMaterialsOnTraveler: z.boolean(),
      includeOperationsOnTraveler: z.boolean(),
      includeSupplierPartFiles: z.boolean(),
      incompletePickingListPolicy: z.string(),
      inventoryJobCompletedNotificationGroup: z.array(z.string()),
      inventoryShelfLife: z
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
      invoiceAutomation: z.enum([
        "Draft Only",
        "Manual",
        "Post",
        "Post and Email",
        "Post and Send via Stripe"
      ]),
      invoiceNotificationGroup: z.array(z.string()),
      kanbanLabelSize: z.enum(["label3x2", "label4x2", "letter"]),
      kanbanOutput: z.enum(["label", "qrcode", "url"]),
      lastMrpRunStartedAt: z.string().nullable(),
      leaseDefaultDiscountRate: z.number(),
      leaseIncrementalBorrowingRate: z.number(),
      leaseMajorPartThresholdPercent: z.number(),
      leaseReminderDays: z.number(),
      leaseShortTermExpedient: z.boolean(),
      leaseSubstantiallyAllThresholdPercent: z.number(),
      maintenanceDispatchNotificationGroup: z.array(z.string()).nullable(),
      materialGeneratedIds: z.boolean(),
      mrpRunTime: z.string().nullable(),
      operationsDispatchNotificationGroup: z.array(z.string()).nullable(),
      otherDispatchNotificationGroup: z.array(z.string()).nullable(),
      pickMadePartsOnRelease: z.boolean(),
      plmReleaseControl: z.string(),
      postAppliedBurden: z.boolean(),
      preventNegativeBackflush: z.boolean(),
      printing: z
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
      productLabelSize: z.string().nullable(),
      purchasePriceUpdateTiming: z.enum([
        "Purchase Invoice Post",
        "Purchase Order Finalize"
      ]),
      qualityDispatchNotificationGroup: z.array(z.string()).nullable(),
      qualityIssueTarget: z.number(),
      quoteLineCategoryMarkups: z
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
      receiptBatchNumbersFromPurchaseOrder: z.boolean(),
      receiptQuantitiesStartAtZero: z.boolean(),
      requireBackflushStorageUnit: z.boolean(),
      requireCustomerContactAndLocation: z.boolean(),
      requireCustomerContactEmail: z.boolean(),
      requireMfa: z.boolean(),
      requireProjectElement: z.boolean(),
      requirePromisedDateToFinalizePurchaseOrder: z.boolean(),
      requirePurchaseOrderApprovalSignature: z.boolean(),
      requireSupplierContactAndLocation: z.boolean(),
      requireSupplierContactEmail: z.boolean(),
      requireTrackedMaterialsIssued: z.boolean(),
      rescheduleToleranceDays: z.number(),
      returnPickedMaterialTiming: z.string(),
      rfqReadyNotificationGroup: z.array(z.string()),
      salesJobCompletedNotificationGroup: z.array(z.string()),
      salesRuleNotificationGroup: z.array(z.string()),
      samplingStandard: z.enum(["ANSI_Z1_4", "ISO_2859_1"]),
      sequenceWeekNumbering: z.string(),
      serialNumberTiming: z.string(),
      serviceLaborBillRate: z.number().nullable(),
      serviceLaborCostRate: z.number().nullable(),
      shelfLabelSize: z.string().nullable(),
      showBomExplorerReadableId: z.boolean(),
      showCurrencyTrailingZeros: z.boolean(),
      showCustomerReadableId: z.boolean(),
      showSupplierReadableId: z.boolean(),
      skipApprovalForPlanningPurchaseOrders: z.boolean(),
      standardWeeklyHours: z.number(),
      supplierPartNumberDisplay: z.enum([
        "Ours First",
        "Ours Only",
        "Theirs First",
        "Theirs Only"
      ]),
      supplierQuoteNotificationGroup: z.array(z.string()),
      timeCardEnabled: z.boolean(),
      timekeepingControls: z.enum(["DCAA", "Standard"]),
      timesheetApprovalRequired: z.boolean(),
      timesheetEntryWindowDays: z.number(),
      timesheetTimecardCheck: z.string(),
      travelerLabels: z.boolean(),
      updateLeadTimesOnReceipt: z.boolean(),
      useCalendarWeeks: z.boolean(),
      useMetric: z.boolean()
    })
    .meta({ table: "companySettings" }),
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCompanySettings(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getConfig = defineServiceFn({
  publish: "read",
  title: "Get config",
  output: rows.config,
  input: z.record(z.string(), z.unknown()),
  permission: { "settings.webhooks": "View" },
  async run(ctx) {
    return unwrap(ctx, await service.getConfig(ctx.asCaller.supabase));
  }
});

export const getCurrentSequence = defineServiceFn({
  publish: "read",
  title: "Get current sequence",
  output: z.string(),
  input: z.looseObject({ table: z.string() }),
  permission: { "settings.sequences": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCurrentSequence(
        ctx.asCaller.supabase,
        input.table as never,
        ctx.company.id
      )
    );
  }
});

export const getCustomField = defineServiceFn({
  publish: "read",
  title: "Get custom field",
  output: rows.customField,
  input: z.looseObject({ id: z.string() }),
  permission: { "settings.customFields": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomField(ctx.asCaller.supabase, input.id as never)
    );
  }
});

export const getCustomFields = defineServiceFn({
  publish: "read",
  title: "Get custom fields",
  output: z.object({
    companyId: z.string().nullable(),
    fields: z.union([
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
    module: z
      .enum([
        "Accounting",
        "Documents",
        "Inventory",
        "Invoicing",
        "Items",
        "Messaging",
        "Parts",
        "People",
        "Printing",
        "Production",
        "Projects",
        "Purchasing",
        "Quality",
        "Resources",
        "Sales",
        "Service",
        "Settings",
        "Users",
        "Workflows"
      ])
      .nullable(),
    name: z.string().nullable(),
    table: z.string().nullable()
  }),
  input: z.looseObject({ table: z.string() }),
  permission: { "settings.customFields": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomFields(
        ctx.asCaller.supabase,
        input.table as never,
        ctx.company.id
      )
    );
  }
});

export const createCustomField = defineServiceFn({
  publish: true,
  title: "Create a custom field definition",
  description: `Adds a field to every record of one table, last in its order. A list field
needs at least one option. A name the table already has is refused.`,
  output: z
    .union([
      z.array(
        z.object({
          id: z.string()
        })
      ),
      z.object({
        id: z.string()
      })
    ])
    .nullable(),
  input: customFieldInputValidator,
  permission: { "settings.customFields": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertCustomField(ctx.asCaller.supabase, {
        ...input,
        required: input.required ?? false,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      })
    );
  }
});

export const updateCustomField = defineServiceFn({
  publish: true,
  title: "Change a custom field definition",
  description: `Its table and data type cannot change, as in the field form. A field left
out keeps its value. A List field keeps at least one option. Needs Edit on
Custom Fields: the row's security policy asks it of an update.`,
  output: z
    .object({
      id: z.string()
    })
    .meta({ table: "customField" }),
  input: z.object({
    id: z
      .string()
      .min(1)
      .describe("The custom field. See settings_getCustomField."),
    name: z
      .string()
      .trim()
      .min(1, { message: "Name is required" })
      .optional()
      .describe("The field's label."),
    listOptions: z
      .string()
      .min(1)
      .array()
      .optional()
      .describe("The choices of a List field."),
    tags: z
      .array(z.string())
      .optional()
      .describe("Tags that limit the records it shows on."),
    required: z.boolean().optional().describe("Whether a record needs a value.")
  }),
  // The field form's route requires Create; the row's RLS update needs Edit.
  permission: { "settings.customFields": "Edit" },
  async run(ctx, { id, ...changes }) {
    const stored = await ctx.asCaller.supabase
      .from("customField")
      .select("name, table, dataTypeId, listOptions, tags, required")
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (stored.error) {
      return ctx.error(
        "internal",
        "Failed to read the custom field",
        stored.error
      );
    }
    if (!stored.data) {
      return ctx.error("notFound", "The custom field could not be found");
    }
    const field = customFieldInputValidator.safeParse({
      name: changes.name ?? stored.data.name,
      table: stored.data.table,
      dataTypeId: stored.data.dataTypeId,
      listOptions: changes.listOptions ?? stored.data.listOptions ?? undefined,
      tags: changes.tags ?? stored.data.tags ?? undefined,
      required: changes.required ?? stored.data.required
    });
    if (!field.success) {
      return ctx.error("validation", z.prettifyError(field.error));
    }
    // The merged definition is only validated: the write takes the fields
    // sent, so a field left out keeps what is stored when it runs, not the
    // value read above.
    const updated = await service.upsertCustomField(ctx.asCaller.supabase, {
      ...changes,
      id,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId
    });
    if (updated.error?.code === NOT_APPLIED_CODE) {
      return ctx.error("notFound", "The custom field could not be found");
    }
    if (updated.error) {
      return ctx.error(
        "internal",
        "Failed to update custom field",
        updated.error
      );
    }
    return { id };
  }
});

export const deleteCustomField = defineServiceFn({
  publish: "destructive",
  title: "Delete a custom field definition",
  output: z
    .object({
      id: z.string()
    })
    .meta({ table: "customField" }),
  input: z.object({
    id: z
      .string()
      .min(1)
      .describe("The custom field. See settings_getCustomField.")
  }),
  permission: { "settings.customFields": "Full" },
  async run(ctx, { id }) {
    const deleted = await service.deleteCustomField(
      ctx.asCaller.supabase,
      id,
      ctx.company.id
    );
    if (deleted.error?.code === NOT_APPLIED_CODE) {
      return ctx.error("notFound", "The custom field could not be found");
    }
    if (deleted.error) {
      return ctx.error(
        "internal",
        "Failed to delete custom field",
        deleted.error
      );
    }
    return { id };
  }
});

export const getCustomFieldsTables = defineServiceFn({
  publish: "read",
  title: "Get custom fields tables",
  output: z
    .array(
      z.object({
        companyId: z.string().nullable(),
        fields: z.union([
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
        module: z
          .enum([
            "Accounting",
            "Documents",
            "Inventory",
            "Invoicing",
            "Items",
            "Messaging",
            "Parts",
            "People",
            "Printing",
            "Production",
            "Projects",
            "Purchasing",
            "Quality",
            "Resources",
            "Sales",
            "Service",
            "Settings",
            "Users",
            "Workflows"
          ])
          .nullable(),
        name: z.string().nullable(),
        table: z.string().nullable()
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
  permission: { "settings.customFields": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getCustomFieldsTables(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getIntegration = defineServiceFn({
  publish: "read",
  title: "Get integration",
  output: rows.companyIntegration,
  input: z.looseObject({ id: z.string() }),
  permission: { "settings.integrations": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIntegration(
        ctx.asCaller.supabase,
        input.id as never,
        ctx.company.id
      )
    );
  }
});

export const getKanbanOutputSetting = defineServiceFn({
  publish: "read",
  title: "Get kanban output setting",
  output: z.object({
    kanbanOutput: z.enum(["label", "qrcode", "url"]),
    kanbanLabelSize: z.enum(["label3x2", "label4x2", "letter"])
  }),
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getKanbanOutputSetting(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

export const getNextSequence = defineServiceFn({
  publish: true,
  title: "Takes the next number of a sequence, which advances it",
  output: z.string(),
  input: z.looseObject({ table: z.string() }),
  permission: { "settings.sequences": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getNextSequence(
        ctx.asCaller.supabase,
        input.table as never,
        ctx.company.id
      )
    );
  }
});

export const getPlans = defineServiceFn({
  publish: "read",
  title: "Get plans",
  output: z.array(z.unknown()),
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(ctx, await service.getPlans(ctx.asCaller.supabase));
  }
});

export const getSequence = defineServiceFn({
  publish: "read",
  title: "Get sequence",
  output: rows.sequence,
  input: z.looseObject({ table: z.string() }),
  permission: { "settings.sequences": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSequence(
        ctx.asCaller.supabase,
        input.table as never,
        ctx.company.id
      )
    );
  }
});

export const getSequences = defineServiceFn({
  publish: "read",
  title: "Get sequences",
  output: z.array(rows.sequence).nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "settings.sequences": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSequences(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getSequencesList = defineServiceFn({
  publish: "read",
  title: "Get sequences list",
  output: z.array(rows.sequence.pick({ id: true }).meta({ table: "sequence" })),
  input: z.looseObject({ table: z.string() }),
  permission: { "settings.sequences": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSequencesList(
        ctx.asCaller.supabase,
        input.table as never,
        ctx.company.id
      )
    );
  }
});

export const getItemSerialSequences = defineServiceFn({
  publish: "read",
  title: "Get item serial sequences",
  output: z.array(rows.itemSerialSequences).nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "settings.serialNumbers": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getItemSerialSequences(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getItemSerialSequence = defineServiceFn({
  publish: "read",
  title: "Get item serial sequence",
  output: rows.itemSerialSequences,
  input: z.looseObject({ id: z.string() }),
  permission: { "settings.serialNumbers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemSerialSequence(
        ctx.asCaller.supabase,
        input.id as never,
        ctx.company.id
      )
    );
  }
});

export const createItemSerialSequence = defineServiceFn({
  publish: true,
  title: "Create a item serial sequence",
  description: `Gives an item its serial number sequence, as Settings → Serial Numbers →
New does; numbers are drawn only for serial- or batch-tracked items. A
unit's serial number is the prefix, the counter padded to \`size\` digits,
and the suffix.`,
  output: z
    .union([
      z.array(
        z.object({
          id: z.string()
        })
      ),
      z.object({
        id: z.string()
      })
    ])
    .nullable(),
  input: z.object({
    itemId: z.string().min(1),
    prefix: z.string().optional(),
    suffix: z.string().optional(),
    next: z
      .number()
      .min(0)
      .describe(
        "The last number issued (the form's Current), not the next one: the next unit gets next + step. Send 0 for a new sequence to start at step (1 with a step of 1)."
      ),
    step: z.number().min(1).describe("How much the counter goes up per unit."),
    size: z
      .number()
      .min(1)
      .max(20)
      .describe("The counter's digits, zero-padded."),
    serialNumberTiming: z
      .enum(serialNumberTimings)
      .nullable()
      .optional()
      .describe(
        "When this item's units draw their serial numbers. Omit or null to follow the company setting."
      ),
    printLabelOnCompletion: z
      .boolean()
      .optional()
      .describe(
        "Print the serial label when the job's last operation completes."
      )
  }),
  permission: { "settings.serialNumbers": "Create" },
  async run(ctx, input) {
    // The item reference is not company-scoped in the database, and the
    // insert policy checks only the sequence's own company.
    const refused = await refuseUnlessOwned(ctx, "item", { id: input.itemId });
    if (refused) return refused;
    return unwrap(
      ctx,
      await service.upsertItemSerialSequence(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      })
    );
  }
});

export const updateItemSerialSequence = defineServiceFn({
  publish: true,
  title: "Update a item serial sequence",
  description: `Changes an item's serial number sequence, as its edit form in Settings →
Serial Numbers does. Serial numbers already issued keep their values. A
sequence stays on its item: an \`itemId\` other than its own is refused.`,
  output: rows.itemSerialSequence
    .pick({ id: true })
    .meta({ table: "itemSerialSequence" }),
  input: z.object({
    id: z.string().min(1).describe("The serial sequence to change."),
    itemId: z.string().min(1),
    prefix: z.string().optional(),
    suffix: z.string().optional(),
    next: z
      .number()
      .min(0)
      .describe(
        "The last number issued (the form's Current), not the next one: the next unit gets next + step."
      ),
    step: z.number().min(1).describe("How much the counter goes up per unit."),
    size: z
      .number()
      .min(1)
      .max(20)
      .describe("The counter's digits, zero-padded."),
    serialNumberTiming: z
      .enum(serialNumberTimings)
      .nullable()
      .optional()
      .describe(
        "When this item's units draw their serial numbers. Null follows the company setting. Omitted, a new sequence follows the company setting and an update keeps the current value."
      ),
    printLabelOnCompletion: z
      .boolean()
      .optional()
      .describe(
        "Print the serial label when the job's last operation completes."
      )
  }),
  permission: { "settings.serialNumbers": "Edit" },
  async run(ctx, input) {
    const updated = await service.upsertItemSerialSequence(
      ctx.asCaller.supabase,
      { ...input, companyId: ctx.company.id, updatedBy: ctx.auditUserId }
    );
    // The update matches only the sequence's own item: the edit form shows
    // the item read-only.
    if (updated.error?.code === NOT_APPLIED_CODE) {
      return ctx.error(
        "notFound",
        "No serial sequence with this id is on this item: a sequence stays on its item."
      );
    }
    const rows = unwrap(ctx, updated);
    if (rows instanceof CarbonError) return rows;
    return { id: input.id };
  }
});

export const deleteItemSerialSequence = defineServiceFn({
  publish: "destructive",
  title: "Delete item serial sequence",
  output: z.array(
    rows.itemSerialSequence
      .pick({ id: true })
      .meta({ table: "itemSerialSequence" })
  ),
  input: z.looseObject({ id: z.string() }),
  permission: { "settings.serialNumbers": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteItemSerialSequence(
        ctx.asCaller.supabase,
        input.id as never,
        ctx.company.id
      )
    );
  }
});

export const getSubsidiaries = defineServiceFn({
  publish: "read",
  title: "Get subsidiaries",
  output: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      baseCurrencyCode: z.string(),
      countryCode: z.string().nullable(),
      parentCompanyId: z.string().nullable(),
      isEliminationEntity: z.boolean(),
      active: z.boolean()
    })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: { "settings.companies": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getSubsidiaries(ctx.asCaller.supabase, ctx.company.groupId)
    );
  }
});

export const getSubsidiary = defineServiceFn({
  publish: "read",
  title: "Get subsidiary",
  output: rows.company,
  input: z.record(z.string(), z.unknown()),
  permission: { "settings.companies": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getSubsidiary(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getTerms = defineServiceFn({
  publish: "read",
  title: "Get terms",
  output: rows.terms
    .pick({ id: true, updatedAt: true, updatedBy: true })
    .extend({
      purchasingTerms: z.union([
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
    })
    .meta({ table: "terms" }),
  input: z.record(z.string(), z.unknown()),
  permission: { "settings.documentTemplates": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getTerms(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getDocumentTemplate = defineServiceFn({
  publish: "read",
  title: "Get document template",
  output: rows.documentTemplate,
  input: z.looseObject({
    documentType: documentTemplateTypeSchema
  }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getDocumentTemplate(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.documentType as never
      )
    );
  }
});

export const getDocumentTemplateConfig = defineServiceFn({
  publish: "read",
  title:
    "Load a stored document template as a `DocumentTemplate | null` ready to pass to a PDF (which runs it through `resolveTemplate`)",
  output: z.object({
    formatVersion: z.number(),
    documentType: z.enum([
      "issue",
      "jobTraveler",
      "packingSlip",
      "purchaseOrder",
      "purchaseReturnOrder",
      "purchasingRfq",
      "quote",
      "salesInvoice",
      "salesOrder",
      "salesReturnOrder",
      "stockTransfer",
      "trackingLabel"
    ]),
    blocks: z.array(
      z.union([
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("richText"),
          title: z.string().nullable().optional(),
          content: z.object({
            type: z.string().nullable().optional(),
            attrs: z.record(z.string(), z.unknown()).nullable().optional(),
            content: z
              .array(z.record(z.string(), z.unknown()))
              .nullable()
              .optional(),
            marks: z
              .array(
                z.object({
                  type: z.unknown(),
                  attrs: z.unknown().optional()
                })
              )
              .nullable()
              .optional(),
            text: z.string().nullable().optional()
          })
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("approval"),
          heading: z.string().nullable().optional(),
          showSignature: z.boolean().nullable().optional(),
          content: z
            .object({
              type: z.string().nullable().optional(),
              attrs: z.record(z.string(), z.unknown()).nullable().optional(),
              content: z
                .array(z.record(z.string(), z.unknown()))
                .nullable()
                .optional(),
              marks: z
                .array(
                  z.object({
                    type: z.unknown(),
                    attrs: z.unknown().optional()
                  })
                )
                .nullable()
                .optional(),
              text: z.string().nullable().optional()
            })
            .nullable()
            .optional()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("terms"),
          content: z
            .object({
              type: z.string().nullable().optional(),
              attrs: z.record(z.string(), z.unknown()).nullable().optional(),
              content: z
                .array(z.record(z.string(), z.unknown()))
                .nullable()
                .optional(),
              marks: z
                .array(
                  z.object({
                    type: z.unknown(),
                    attrs: z.unknown().optional()
                  })
                )
                .nullable()
                .optional(),
              text: z.string().nullable().optional()
            })
            .nullable()
            .optional()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("labelLogo"),
          variant: z.enum(["icon", "mark"]),
          monochrome: z.boolean().nullable().optional(),
          crop: z
            .object({
              x: z.number(),
              y: z.number(),
              width: z.number(),
              height: z.number(),
              aspect: z.number()
            })
            .nullable()
            .optional(),
          height: z.number().nullable().optional()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("customField"),
          fieldId: z.string(),
          label: z.string(),
          value: z.string().nullable().optional()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("labelBarcode"),
          symbology: z.enum(["code128", "datamatrix", "pdf417", "qrcode"]),
          value: z.string(),
          placement: z.enum(["center", "full", "right"]),
          height: z.number().nullable().optional()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("field"),
          label: z.string().nullable().optional(),
          value: z.string()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("labelQuantity"),
          label: z.string().nullable().optional()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("labelRevision"),
          label: z.string().nullable().optional()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("labelTracking"),
          label: z.string().nullable().optional()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("watermark"),
          opacity: z.number(),
          placement: z.enum(["bottom", "center", "top"]),
          size: z.number()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("header"),
          options: z
            .object({
              showLogo: z.boolean(),
              logoVariant: z.enum(["icon", "mark"]),
              logoHeight: z.number(),
              logoCrop: z
                .object({
                  x: z.number(),
                  y: z.number(),
                  width: z.number(),
                  height: z.number(),
                  aspect: z.number()
                })
                .nullable()
                .optional(),
              showCompanyDetails: z.boolean(),
              showDocumentTitle: z.boolean(),
              showDocumentId: z.boolean()
            })
            .nullable()
            .optional()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("lineItems"),
          options: z
            .object({
              showThumbnails: z.boolean(),
              zebra: z.boolean(),
              textOverflow: z.enum(["truncate", "wrap"]),
              showSupplierPartId: z.boolean()
            })
            .nullable()
            .optional()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("summary"),
          options: z
            .object({
              taxLabel: z.string()
            })
            .nullable()
            .optional()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("keyValue"),
          title: z.string().nullable().optional(),
          rows: z.array(
            z.object({
              label: z.string(),
              value: z.string()
            })
          )
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("shared"),
          sectionId: z.string()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("operations"),
          showWorkInstructions: z.boolean()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("spacer"),
          variant: z.enum(["divider", "pageBreak", "space"]),
          size: z.number().nullable().optional()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("actionTasks")
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("associations")
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("details")
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("issueDetails")
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("jobDetails")
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("labelEntityId"),
          value: z.string()
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("labelHeading")
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("notes")
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("parties")
        }),
        z.object({
          id: z.string(),
          visible: z.boolean(),
          text: z.record(z.string(), z.string()).nullable().optional(),
          hidden: z.array(z.string()).nullable().optional(),
          type: z.literal("reviewers")
        })
      ])
    ),
    theme: z.object({
      accent: z.string(),
      accentForeground: z.string(),
      heading: z.string(),
      text: z.string()
    }),
    settings: z.object({
      fontFamily: z.enum([
        "Courier",
        "Helvetica",
        "Inter",
        "Lato",
        "Lora",
        "Merriweather",
        "Montserrat",
        "Open Sans",
        "Playfair Display",
        "Roboto",
        "Times-Roman"
      ]),
      showPageNumbers: z.boolean(),
      pageNumberFormat: z.enum(["page", "pageOfTotal"]),
      showRegistrationLine: z.boolean(),
      text: z.record(z.string(), z.string()).nullable().optional(),
      hidden: z.array(z.string()).nullable().optional(),
      valueEdits: z
        .object({
          document: z.record(z.string(), z.string()).nullable().optional(),
          rows: z
            .record(z.string(), z.record(z.string(), z.string()))
            .nullable()
            .optional()
        })
        .nullable()
        .optional()
    }),
    headerSectionId: z.string().nullable(),
    footerSectionId: z.string().nullable()
  }),
  input: z.looseObject({
    documentType: z.enum([
      "purchaseOrder",
      "salesOrder",
      "stockTransfer",
      "salesInvoice",
      "quote",
      "purchaseReturnOrder",
      "salesReturnOrder",
      "issue",
      "packingSlip",
      "jobTraveler",
      "trackingLabel"
    ])
  }),
  permission: { "settings.documentTemplates": "View" },
  async run(ctx, input) {
    return await service.getDocumentTemplateConfig(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.documentType as never
    );
  }
});

export const getDocumentSections = defineServiceFn({
  publish: "read",
  title: "Get document sections",
  output: z.array(rows.documentSection),
  input: z.record(z.string(), z.unknown()),
  permission: { "settings.documentTemplates": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getDocumentSections(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const resolveSections = defineServiceFn({
  publish: true,
  title:
    "Fetch the given section ids and return them keyed by id for rendering",
  output: z.record(
    z.string(),
    z.object({
      id: z.string(),
      name: z.string(),
      placement: z.enum(["body", "footer", "header"]),
      // Rich text is Tiptap JSON, a recursive shape: opaque here.
      content: z.unknown(),
      config: z
        .object({
          showLogo: z.boolean().nullable().optional(),
          logoVariant: z.enum(["icon", "mark"]).nullable().optional(),
          logoHeight: z.number().nullable().optional(),
          logoCrop: z
            .object({
              x: z.number(),
              y: z.number(),
              width: z.number(),
              height: z.number(),
              aspect: z.number()
            })
            .nullable()
            .optional(),
          showCompanyDetails: z.boolean().nullable().optional(),
          showDocumentTitle: z.boolean().nullable().optional(),
          showDocumentId: z.boolean().nullable().optional(),
          showRegistrationLine: z.boolean().nullable().optional(),
          registrationNumber: z.string().nullable().optional()
        })
        .nullable()
        .optional(),
      builtIn: z.boolean().nullable().optional()
    })
  ),
  input: z.looseObject({ ids: z.array(z.string()) }),
  permission: { "settings.documentTemplates": "Edit" },
  async run(ctx, input) {
    return await service.resolveSections(
      ctx.asCaller.supabase,
      ctx.company.id,
      payload(ctx, input.ids).build() as never
    );
  }
});

export const getWebhook = defineServiceFn({
  publish: "read",
  title: "Get webhook",
  output: rows.webhook,
  input: z.looseObject({ id: z.string() }),
  permission: { "settings.webhooks": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getWebhook(ctx.asCaller.supabase, input.id as never)
    );
  }
});

export const getWebhooks = defineServiceFn({
  publish: "read",
  title: "Get webhooks",
  output: z.array(rows.webhook).nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "settings.webhooks": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getWebhooks(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getWebhookTables = defineServiceFn({
  publish: "read",
  title: "Get webhook tables",
  output: z.array(rows.webhookTable),
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(ctx, await service.getWebhookTables(ctx.asCaller.supabase));
  }
});

export const updateSequence = defineServiceFn({
  publish: true,
  title: "Update sequence",
  output: z.null(),
  input: z.looseObject({
    table: z.string(),
    sequence: z.looseObject({
      table: z.string().min(1).optional(),
      prefix: z.string().optional(),
      suffix: z.string().optional(),
      next: z.number().min(0).optional(),
      step: z.number().min(1).optional(),
      size: z.number().min(1).max(20).optional()
    })
  }),
  permission: { "settings.sequences": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSequence(
        ctx.asCaller.supabase,
        input.table as never,
        ctx.company.id,
        payload(ctx, input.sequence).forUpdate() as never
      )
    );
  }
});

/**
 * Detach an item from the Onshape panel
 *
 * @remarks
 * Removes the item's `onshape-v2` link. The item keeps its model, documents
 * and fields. A sync connection's `onshape` row is bill-of-materials import
 * bookkeeping that the BoM Explorer reads, so it is never removed here.
 */
export const detachOnshapeItem = defineServiceFn({
  input: z.object({ itemId: z.string().min(1) }),
  permission: { "parts.parts": "Edit" },
  async run(ctx, { itemId }) {
    const removed = await ctx.asSystem.supabase
      .from("externalIntegrationMapping")
      .delete()
      .eq("companyId", ctx.company.id)
      .eq("integration", ONSHAPE_V2_INTEGRATION_ID)
      .eq("entityType", "item")
      .eq("entityId", itemId)
      .select("id");
    if (removed.error) {
      return ctx.error(
        "internal",
        "Failed to detach from Onshape",
        removed.error
      );
    }
    if (removed.data.length === 0) {
      return ctx.error("notFound", "This item is not linked to Onshape");
    }
    return { itemId };
  }
});

/**
 * Save the Onshape panel's property map
 *
 * @remarks
 * Replaces the property map, the description modes and the push defaults.
 * Answers in the panel's own reply shape.
 */
export const saveOnshapePropertyMap = defineServiceFn({
  input: service.onshapePropertyMapInput,
  permission: { "settings.integrations": "Edit" },
  run: (ctx, input) => service.saveOnshapePropertyMap(ctx, input)
});

/**
 * Push reviewed Onshape parts
 *
 * @remarks
 * Applies a part review from the Onshape panel: creates or adopts items,
 * links them, and queues their model exports. Answers in the panel's own
 * reply shape.
 */
export const pushOnshapePart = defineServiceFn({
  input: service.onshapePartPushInput,
  permission: { "parts.parts": "Edit" },
  run: (ctx, input) => service.pushOnshapePart(ctx, input)
});

/**
 * Push a reviewed Onshape assembly
 *
 * @remarks
 * Applies an assembly review from the Onshape panel: items, bill of material
 * lines per method, links and the model export. Re-pushing replaces the lines
 * an earlier push wrote. Answers in the panel's own reply shape.
 */
export const pushOnshapeAssembly = defineServiceFn({
  input: service.onshapeAssemblyPushInput,
  permission: { "parts.parts": "Full" },
  run: (ctx, input) => service.pushOnshapeAssembly(ctx, input)
});

/**
 * Push a reviewed Onshape release
 *
 * @remarks
 * Applies a release review from the Onshape panel. Carbon's state when it
 * applies outranks the review. Answers in the panel's own reply shape.
 */
export const pushOnshapeRelease = defineServiceFn({
  input: service.onshapeReleasePushInput,
  permission: { "parts.parts": "Full" },
  run: (ctx, input) => service.pushOnshapeRelease(ctx, input)
});
