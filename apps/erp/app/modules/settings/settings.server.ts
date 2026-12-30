// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, unwrap } from "@carbon/api/service-tools.server";
import { CONTROLLED_ENVIRONMENT } from "@carbon/auth";
import { logOwnershipTransfer } from "@carbon/auth/auth-events.server";
import { hashApiKey } from "@carbon/auth/auth.server";
import { isCompanyOwner } from "@carbon/auth/company.server";
import {
  anyOf,
  ownershipTransferRefusal,
  Permissions
} from "@carbon/database/access";
import { classify } from "@carbon/database/database-error";
import { Result } from "@carbon/database/postgrest";
import { getCompanySandbox } from "@carbon/database/sandbox";
import {
  blockSchema,
  COMPANY_MERGE_FIELDS,
  collectSectionIds,
  DOCUMENT_EDIT_TYPES,
  type DocumentBlock,
  type DocumentSettings,
  type DocumentTheme,
  diffDocumentEdit,
  documentEditTemplateType,
  documentSectionPlacementSchema,
  documentSettingsSchema,
  documentTemplateTypeSchema,
  sectionConfigSchema,
  themeSchema,
  unknownVariables,
  validateDocumentEdit,
  validateTemplateText,
  withoutDefaultTexts,
  withoutDocumentValues
} from "@carbon/documents/template";
import {
  formatOverridesSchema,
  PART_NUMBER_DISPLAYS
} from "@carbon/documents/utils";
import {
  integrations as availableIntegrations,
  getIntegrationIdsByRole
} from "@carbon/ee";
import {
  clearAccountMappings,
  clearDimensionValueMappings,
  clearTaxCodeMappings,
  getUnmappedRequiredAccounts,
  getUnmappedTaxCodes,
  loadReverseChargeCodeIds,
  POSTING_POLICY,
  POSTING_SYNC_SETTINGS_SOURCES,
  resolvePostingSyncSettings,
  suggestAccountMatchesWithAI,
  supportsDailyJournalSummaries,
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
import { getIntegrationServerHooks } from "@carbon/ee/hooks.server";
import {
  disconnectConnection,
  readConnection,
  renameConnection
} from "@carbon/ee/integrations/connections";
import {
  MOUNT_ENTITY_TYPES,
  MOUNT_INTEGRATION_ID,
  mountNcSwitchRefusal
} from "@carbon/ee/mount";
import {
  updateMountNcSync,
  updateMountPushOnChange
} from "@carbon/ee/mount.server";
import type { OeeDevice } from "@carbon/ee/oee";
import {
  deleteWorkCenterDevice,
  upsertWorkCenterDevice
} from "@carbon/ee/oee.server";
import { ONSHAPE_V2_INTEGRATION_ID } from "@carbon/ee/onshape";
import { subjectGates } from "@carbon/ee/permission-grants";
import { isIntegrationWhitelisted } from "@carbon/ee/plan";
import { companyHasFeature } from "@carbon/ee/plan.server";
import { updateRequireMfaSetting } from "@carbon/ee/two-factor.server";
import {
  ConflictError,
  EntitlementError,
  ForbiddenError,
  InternalError,
  isServiceError,
  NotFoundError,
  RuleError,
  refusal,
  type ServiceError,
  UnavailableError,
  ValidationError,
  withFailureMessage
} from "@carbon/errors";
import { trigger } from "@carbon/jobs";
import {
  getCompanyFormats,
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
import { canResendToPrinter } from "@carbon/utils/labels";
import { requireAffected } from "@carbon/utils/require-affected";
import { parseTime } from "@internationalized/date";
import { nanoid } from "nanoid";
import { z } from "zod";
import * as accountingPostings from "~/modules/accounting/accounting.service";
import { plmReleaseControl } from "~/modules/items/items.models";
import {
  notifyScheduleInputsChanged,
  replanAfterChange,
  requestMrpRun
} from "~/modules/production/production.service";
import { deliveryDateControlTypes } from "~/modules/shared/shared.models";
import {
  getCompanyTimeZone,
  invalidateCompanyTimeZone,
  invokePosting,
  isActiveCompanyEmployee,
  refuseKeyWithout,
  refuseUnlessOwned
} from "~/modules/shared/shared.service";
import { getCustomFieldsSchemas } from "~/modules/shared/shared.service";
import { grantsSchema } from "~/modules/users/users.models";
import { sendMfaRequiredEmails } from "~/services/mfa-email.server";
import {
  accountMappingChangesRefinement,
  accountMappingRefSchema,
  accountMappingEntrySchema,
  apiKeyValidator,
  calculatedShelfLifeInputScopes,
  companyDetailsValidator,
  companyValidator,
  customFieldInputValidator,
  dimensionSlotEntrySchema,
  dimensionValueMappingChangesRefinement,
  dimensionValueMappingEntrySchema,
  dimensionValueRefSchema,
  expiredEntityPolicies,
  incompletePickingListPolicies,
  inheritableInvoiceAutomations,
  kanbanLabelSizes,
  kanbanOutputTypes,
  postingSourceConfig,
  purchasePriceUpdateTimingTypes,
  returnPickedMaterialTimings,
  sandboxRecipientsValidator,
  serialNumberTimings,
  stepOrderPolicies,
  subsidiaryValidator,
  taggableTables,
  taxCodeMappingChangesRefinement,
  taxCodeMappingEntrySchema,
  taxCodeMappingRefSchema,
  timekeepingControlsModes,
  timesheetTimecardChecks,
  weekNumberings,
  weekStartDays
} from "./settings.models";
import * as service from "./settings.service";
import {
  customFieldNames,
  DOCUMENT_EDIT_RECORDS,
  DOCUMENT_TERMS_FIELD,
  documentCustomFieldTables,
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
/**
 * Change the accounting settings: money display, tax depreciation and lease policy.
 *
 * @remarks
 * Writes the fields sent and leaves the rest: whether money shows its
 * trailing zeros, the fixed-asset tax depreciation (on or off, its rate, and
 * the deferred tax liability and expense accounts on the company's account
 * defaults), and the ASC 842 lease policy (the classification thresholds,
 * the default lessor discount rate and lessee incremental borrowing rate in
 * percentage points, the short-term lease expedient, and how many days ahead
 * a lease's owner is reminded). The lease policy applies to later lease
 * activations only.
 *
 * @mcp
 */
export const updateAccountingSettings = defineServiceFn({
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
  permission: Permissions.Settings.Accounting.Edit,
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
        return new InternalError({
          message: "Failed to update the deferred tax accounts",
          cause: error
        });
      }
    }
    return input;
  }
});

/**
 * Write the journals the accounting cutover would have written for documents posted without one.
 *
 * @remarks
 * A company that enabled accounting before the enable wrote journals has
 * documents posted on or after its cutover with no journal. This runs the
 * `journal-legacy-documents` posting, which journals each of them, and
 * returns how many documents it journaled. A document that has a journal is
 * left alone, so a second run journals nothing. Refused before the
 * accounting cutover.
 *
 * @mcp
 */
export const writeMissingJournals = defineServiceFn({
  input: z.object({}),
  permission: Permissions.all(
    Permissions.Settings.Accounting.Edit,
    Permissions.Accounting.JournalEntries.Edit
  ),
  async run(ctx) {
    const result = await invokePosting(
      ctx,
      "journal-legacy-documents",
      {},
      accountingPostings.repairLegacyJournals
    );
    if (result.error) {
      return withFailureMessage(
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

/**
 * Change the inventory settings: kanban labels, shelf life, picking and receipts.
 *
 * @remarks
 * Writes the fields sent and leaves the rest: what a kanban card prints
 * (label, QR code or URL) and the size its label prints at (a letter sheet of
 * six, or a 4" x 2" or 3" x 2" thermal label), the shelf-life and expiry policy (the near-expiry
 * warning in days, null to turn the badges off; the default shelf life of a
 * new item; which inputs a calculated expiry reads; and what consuming an
 * expired entity does), whether finishing a picking list with unpicked
 * material warns or refuses, and when unconsumed picked material is returned
 * (when the job completes, or when each operation is done), and whether a
 * new receipt's lines start at a received quantity of 0 instead of the
 * quantity still to receive, and whether a purchase order receipt numbers
 * its batches from the purchase order and the day received.
 *
 * @mcp
 */
export const updateInventorySettings = defineServiceFn({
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
  permission: Permissions.Settings.Inventory.Edit,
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

/**
 * Change the invoicing settings: recurring invoices, receivables email and billing address.
 *
 * @remarks
 * Writes the fields sent and leaves the rest: what happens to a recurring
 * invoice when the daily job creates it, the receivables email (the Reply-To
 * and a CC on automated invoice emails), who is also notified about
 * invoices, whether documents print the centralized receivables billing
 * address, that address itself (a null field clears it), the default CC
 * on customer emails and the default BCC on invoice emails. "Post and Send via Stripe" is refused until Stripe is
 * connected in Integrations, or every recurring invoice would be held.
 *
 * @mcp
 */
export const updateInvoicingSettings = defineServiceFn({
  input: z.object({
    invoiceAutomation: z.enum(inheritableInvoiceAutomations).optional(),
    accountsReceivableEmail: z.string().email().nullable().optional(),
    invoiceNotificationGroup: notificationGroup.optional(),
    accountsReceivableAddress: z.boolean().optional(),
    accountsReceivableBillingAddress: billingAddressInput.optional(),
    defaultCustomerCc: z.array(z.string().email()).optional(),
    defaultInvoiceBcc: z.array(z.string().email()).optional()
  }),
  permission: Permissions.Settings.Invoicing.Edit,
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const { accountsReceivableBillingAddress, ...settings } = input;

    if (
      settings.invoiceAutomation === "Post and Send via Stripe" &&
      !(await getStripeConnectAccountId(ctx.asSystem.supabase, ctx.company.id))
    ) {
      return new RuleError({
        message: "Connect Stripe in Integrations first"
      });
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
        return new InternalError({
          message: "Failed to update the accounts receivable billing address",
          cause: error
        });
      }
    }
    return input;
  }
});

/**
 * Change the item settings: material ids, revision control and backflush.
 *
 * @remarks
 * Writes the fields sent and leaves the rest: whether material ids are
 * generated from their properties, whether material sizes use metric units,
 * whether item ids may contain lowercase letters, whether the BoM explorer
 * shows readable ids, how strictly a released revision controls changes
 * (off, warn or enforce), whether a backflush consumes only from a line's Pull
 * From storage unit (strict backflush), and whether a strict backflush refuses
 * to take that storage unit below zero.
 *
 * @mcp
 */
export const updateItemsSettings = defineServiceFn({
  input: z.object({
    materialGeneratedIds: z.boolean().optional(),
    useMetric: z.boolean().optional(),
    allowLowercaseItemIds: z.boolean().optional(),
    showBomExplorerReadableId: z.boolean().optional(),
    requireBackflushStorageUnit: z.boolean().optional(),
    preventNegativeBackflush: z.boolean().optional(),
    plmReleaseControl: z.enum(plmReleaseControl).optional()
  }),
  permission: Permissions.Settings.Items.Edit,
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

/**
 * Change the production settings: notifications, timers, serial numbers and picking lists.
 *
 * @remarks
 * Writes the fields sent and leaves the rest: who is notified when an
 * inventory or a sales job completes, whether the first open of an operation
 * on a console terminal starts its timer, after how many idle minutes an
 * operation screen asks whether the operator is still working and stops their
 * timer when nobody answers (null
 * turns the check off), whether the job traveler lists materials and operations, whether
 * tracked material is pre-selected without a picking list, when a produced
 * unit draws its serial number (when the job is created, when it is released,
 * or the first time the unit is worked on, scrapped or received), and whether
 * one location requires an assigned operator before the scheduler places work
 * there, whether travelers print at the pick, whether an operation needs its
 * tracked parts issued before completion, whether releasing a job creates
 * its picking list, whether that list picks made parts from stock, whether
 * operators must take their work center's next job, whether a Start on an
 * operation whose earlier steps are unfinished is allowed, confirmed or
 * refused (`stepOrderPolicy`), and whether pausing a timer needs a reason
 * (only while the company has pause reasons). The staffing rule lives
 * on the location row and is written for the company's own location only, so
 * a settings admin without the resources permission can still set it.
 * Changing it re-plans the location.
 *
 * @mcp
 */
export const updateProductionSettings = defineServiceFn({
  input: z.object({
    inventoryJobCompletedNotificationGroup: notificationGroup.optional(),
    salesJobCompletedNotificationGroup: notificationGroup.optional(),
    autoStartOperationTimer: z.boolean().optional(),
    operationIdleTimeoutMinutes: z
      .number()
      .int()
      .min(1)
      .max(1440)
      .nullable()
      .optional(),
    includeMaterialsOnTraveler: z.boolean().optional(),
    includeOperationsOnTraveler: z.boolean().optional(),
    autoSelectMaterialWithoutPickingList: z.boolean().optional(),
    serialNumberTiming: z.enum(serialNumberTimings).optional(),
    travelerLabels: z.boolean().optional(),
    requireTrackedMaterialsIssued: z.boolean().optional(),
    requireNextJob: z.boolean().optional(),
    stepOrderPolicy: z.enum(stepOrderPolicies).optional(),
    requirePauseReason: z.boolean().optional(),
    autoPickingListOnRelease: z.boolean().optional(),
    pickMadePartsOnRelease: z.boolean().optional(),
    locationStaffing: z
      .object({
        locationId: z.string().min(1),
        requiresStaffing: z.boolean()
      })
      .optional()
  }),
  permission: Permissions.Settings.Production.Edit,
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
        return new InternalError({
          message: "Failed to update the staffing requirement",
          cause: current.error
        });
      }
      if (current.data === null) {
        return new NotFoundError({ message: "Location not found" });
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
          return new InternalError({
            message: "Failed to update the staffing requirement",
            cause: error
          });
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

/**
 * Change the purchasing settings: billing address, approvals, price updates and part numbers.
 *
 * @remarks
 * Writes the fields sent and leaves the rest: whether documents print the
 * centralized payables billing address, that address itself (a null field
 * clears it), whether a supplier needs a contact with an email before its
 * documents issue, whether every supplier contact needs an email, whether
 * the RFQ and supplier quote send dialogs start with every part file ticked,
 * whether approving a purchase order needs the approver's signature on file,
 * whether a purchase order needs a promised date before it can be finalized
 * (`requirePromisedDateToFinalizePurchaseOrder`), when a purchase updates
 * the item's price (on invoice post or on order finalize), whether a receipt
 * updates the supplier lead time, whether supplier readable ids show, who is
 * notified about supplier quotes, the default CC on supplier emails, and
 * which part numbers new purchase order lines print (a supplier's own choice
 * overrides it).
 *
 * @mcp
 */
export const updatePurchasingSettings = defineServiceFn({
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
  permission: Permissions.Settings.Purchasing.Edit,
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
        return new InternalError({
          message: "Failed to update the accounts payable billing address",
          cause: error
        });
      }
    }
    return input;
  }
});

/**
 * Change the quality settings and one location's goods-in storage units.
 *
 * @remarks
 * Writes the fields sent and leaves the rest: whether an inspection needs a
 * second person to sign it off, whether a serial unit with an open issue is on
 * hold on the shop floor, the sampling standard inspection plans use,
 * the open-issue target on the quality dashboard, and who is notified when a
 * gauge goes out of calibration. Then one location's goods-in storage units:
 * the inspection storage unit received parts wait in, and the rejected
 * storage unit rejected stock moves to (null clears one). Each must be an
 * active storage unit at that location. A location is a
 * resources record: without the resources update permission it is refused.
 * The location and the company settings are written in one transaction.
 *
 * @mcp
 */
export const updateQualitySettings = defineServiceFn({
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
  permission: Permissions.Settings.Quality.Edit,
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const { locationGoodsInStorage: location, ...settings } = input;

    if (location) {
      // The write below runs as the system, so it checks what the location's
      // row-level security (locations edit) would have.
      const lacking = ctx.lacks(Permissions.Resources.Locations.Edit);
      if (lacking) return lacking;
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
          return new InternalError({
            message: "Failed to read storage units",
            cause: units.error
          });
        }
        const unitById = new Map(units.data.map((unit) => [unit.id, unit]));
        if (
          ids.some((id) => unitById.get(id)?.locationId !== location.locationId)
        ) {
          return new RuleError({
            message: "Choose a storage unit at this location."
          });
        }
        if (ids.some((id) => unitById.get(id)?.active !== true)) {
          return new RuleError({ message: "Choose an active storage unit." });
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
        if (!row) return new NotFoundError({ message: "Location not found" });
        if (row === "sameUnit") {
          return new RuleError({
            message:
              "Use different storage units for inspection and rejected stock."
          });
        }
      }
      const written = await service.saveCompanySettingsIn(
        tx.asSystem.pg,
        ctx.company.id,
        settings
      );
      if (!written) {
        return new InternalError({
          message: "Failed to update quality settings"
        });
      }
      return input;
    });
    if (saved.isErr()) return saved.error;
    return input;
  }
});

/**
 * Change who is notified about suggestions and dispatches.
 *
 * @remarks
 * Writes the fields sent and leaves the rest: who is notified about a new
 * suggestion, and who is notified about a maintenance, quality, operations or
 * other dispatch.
 *
 * @mcp
 */
export const updateResourcesSettings = defineServiceFn({
  input: z.object({
    suggestionNotificationGroup: notificationGroup.optional(),
    maintenanceDispatchNotificationGroup: notificationGroup.optional(),
    qualityDispatchNotificationGroup: notificationGroup.optional(),
    operationsDispatchNotificationGroup: notificationGroup.optional(),
    otherDispatchNotificationGroup: notificationGroup.optional()
  }),
  permission: Permissions.Settings.Resources.Edit,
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
        return new InternalError({
          message: "Failed to update suggestion notifications",
          cause: error
        });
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

/**
 * Change the sales settings: customer rules, digital quotes, markup and part numbers.
 *
 * @remarks
 * Writes the fields sent and leaves the rest: whether a customer needs a
 * contact and location, whether every customer contact needs an email, whether customer readable ids show, the digital quote
 * (on or off, who is notified, and whether accepting one asks for a purchase
 * order), who is notified when an RFQ is ready and when a sales rule is
 * broken, the default markup per cost category on a quote line, the
 * level of the delivery date check a sales order line runs (an item's
 * Planning tab can override it per location), and which part numbers new
 * quote, sales order, invoice and packing slip lines print (a customer's own
 * choice overrides it).
 *
 * @mcp
 */
export const updateSalesSettings = defineServiceFn({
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
  permission: Permissions.Settings.Sales.Edit,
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
  permission: Permissions.Settings.People.Edit,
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

    const update = await updateConsoleSetting(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      consoleEnabled,
      actorId: ctx.auditUserId,
      pinUserId: service.consolePinUserId(ctx.actor)
    });
    if (update.error) return update.error;
    return { ...input, pin: update.pin, pinError: update.pinError };
  }
});

/**
 * Change the timecard settings: controls, entry window and certification texts.
 *
 * @remarks
 * Writes the fields sent and leaves the rest: whether timecards are on, the
 * timekeeping controls (Standard or DCAA), the entry window in days, the
 * timecard check on a submitted week (Off, Warn or Block), the
 * certification texts exempt and non-exempt staff sign at submit (empty
 * clears one), and the standard weekly hours an exempt employee's week is
 * diluted to. DCAA is refused without both certification texts, and,
 * when it turns on, while a Released standard project has no cost
 * objective.
 *
 * @mcp
 */
export const updateTimeSettings = defineServiceFn({
  input: z.object({
    timeCardEnabled: z.boolean().optional(),
    timekeepingControls: z.enum(timekeepingControlsModes).optional(),
    timesheetEntryWindowDays: z.number().int().min(0).optional(),
    timesheetTimecardCheck: z.enum(timesheetTimecardChecks).optional(),
    certificationTextExempt: z.string().trim().nullable().optional(),
    certificationTextNonExempt: z.string().trim().nullable().optional(),
    standardWeeklyHours: z.number().gt(0).optional()
  }),
  permission: Permissions.Settings.Time.Edit,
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

/**
 * Set the service labor cost rate and the default bill rate.
 *
 * @remarks
 * Writes the fields sent and leaves the rest: the labor cost per hour, which
 * each service time entry posts its cost at, and the default bill rate per
 * hour, which a new service job copies. A null rate clears it.
 *
 * @param serviceLaborCostRate - The labor cost per hour, in the company's base currency.
 * @param serviceLaborBillRate - The default bill rate per hour, in the company's base currency.
 *
 * @mcp
 */
export const updateServiceSettings = defineServiceFn({
  input: z.object({
    serviceLaborCostRate: z.number().min(0).nullable().optional(),
    serviceLaborBillRate: z.number().min(0).nullable().optional()
  }),
  permission: Permissions.Settings.Service.Edit,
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

/**
 * Choose ISO or US week numbering for document, serial and batch numbers.
 *
 * @remarks
 * How the `%{ww}` token counts weeks in document, serial and batch numbers:
 * `iso` (ISO 8601, the default: weeks start on Monday, and week 1 is the week
 * with the year's first Thursday) or `us` (weeks start on Sunday, and week 1
 * is the week of 1 January). In a format with `%{ww}` and no `%{mm}` or
 * `%{dd}`, `%{yyyy}` and `%{yy}` are the year the week belongs to. Numbers
 * already issued keep their week.
 *
 * @param sequenceWeekNumbering - `iso` or `us`.
 *
 * @mcp
 */
export const updateSequenceSettings = defineServiceFn({
  input: z.object({
    sequenceWeekNumbering: z.enum(weekNumberings).optional()
  }),
  permission: Permissions.Settings.Sequences.Edit,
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

/**
 * Set the language, date format and number format documents print with.
 *
 * @remarks
 * Writes the fields sent and leaves the rest. Every PDF and the email it goes
 * out with print their dates, amounts and quantities this way, unless the
 * document's template or the document itself sets its own. Documents already
 * sent keep the PDF that was saved. Read the current values with
 * `getCompanySettings`.
 *
 * @param language - The language of month names: one of `en`, `fr`, `de`,
 * `es`, `it`, `pl`, `pt`, `tr`. The words on a document come from its template.
 * @param dateFormat - How dates print, such as `dd.MM.yyyy` for "16.12.2026".
 * @param numberFormat - How amounts and quantities print, named by an example.
 *
 * @mcp
 */
export const updateCompanyFormats = defineServiceFn({
  input: formatOverridesSchema,
  permission: Permissions.Settings.Company.Edit,
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const saved = await service.saveCompanySettings(
      ctx,
      input,
      "Failed to save the language and formats"
    );
    return saved ?? input;
  }
});

/**
 * Change whether timesheets need approval and project charges need an element.
 *
 * @remarks
 * Writes the fields sent and leaves the rest: whether timesheets need
 * approval before they post, and whether every project charge needs an
 * element.
 *
 * @mcp
 */
export const updateProjectSettings = defineServiceFn({
  input: z.object({
    timesheetApprovalRequired: z.boolean().optional(),
    requireProjectElement: z.boolean().optional()
  }),
  permission: Permissions.Settings.Projects.Edit,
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

/**
 * Turn the company-wide two-factor requirement on or off.
 *
 * @remarks
 * Requiring two-factor authentication is a Business plan feature; turning it
 * off is always allowed, so a downgraded company is never locked out. When it
 * goes from off to on, every active employee is emailed. It is not announced
 * when the stored value was already on, when the stored value cannot be read,
 * or in a controlled environment, where two-factor is mandatory from the day
 * of deployment.
 *
 * @mcp
 */
export const updateSecuritySettings = defineServiceFn({
  input: z.object({ requireMfa: z.boolean() }),
  permission: Permissions.Settings.Security.Edit,
  async run(ctx, { requireMfa }) {
    // Read first: the switch re-submits on every flip, and a toggle that
    // lands on the value it already had must not re-announce.
    const previous = await ctx.asCaller.supabase
      .from("companySettings")
      .select("requireMfa")
      .eq("id", ctx.company.id)
      .single();

    const updated = await Result.tryPromise({
      // Settings → Company owns companySettings; this page's permission is the gate.
      try: () =>
        updateRequireMfaSetting(
          ctx.asSystem.supabase,
          ctx.company.id,
          requireMfa
        ),
      catch: (error) => error
    });
    if (updated.isErr()) {
      if (!(updated.error instanceof EntitlementError)) throw updated.error;
      return new EntitlementError({
        message: "Upgrade to Business to require two-factor authentication"
      });
    }
    const update = updated.value;
    if (update.error) {
      return new InternalError({
        message: "Failed to update two-factor requirement",
        cause: update.error
      });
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

/**
 * Change the planning settings: action owners, tolerance, horizon and MRP schedule.
 *
 * @remarks
 * Writes the fields sent and leaves the rest. The planning action owner
 * ladder: the company default responsible employee, one location's
 * responsible employee, and one item group's at a location (null clears a
 * rung, so it inherits from the one above). Each employee must be an active
 * employee of the company. The location's owner is written for the company's
 * own location only, so a settings admin without the locations permission
 * can still set it. Then whether purchase orders
 * the planning pages raise skip approval, the reschedule tolerance in days,
 * the default planning horizon in days (null for no time fence), the forecast
 * consumption window in weekly periods back and forward, the time of day
 * scheduled MRP runs on the company's clock ("HH:MM" or "HH:MM:SS"; null runs
 * it every 3 hours), whether the planning grids and demand forecasts head
 * their weeks by calendar week (ISO 8601 week of the year) rather than
 * counting from the present week, whether Fixed Reorder Quantity and
 * Maximum Quantity items plan from stock levels alone, counting no demand
 * (changing it queues an MRP run for the company once it is saved), and the
 * day planning weeks start on (`planningWeekStartDay`, Sunday or Monday;
 * Monday with calendar weeks gives ISO 8601 weeks). MRP's weekly periods, the
 * planning grids, demand forecasts, planning purchase orders and the delivery
 * date check group dates by that week. A change of the day moves each demand
 * projection, and each open or dismissed planning action, to the new week
 * that shares six of its seven days, moves each Firm planned order to the new
 * week that holds its due date, and runs MRP; `warning` says when that run
 * failed (the change stays).
 *
 * @mcp
 */
export const updatePlanningSettings = defineServiceFn({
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
    planReorderPointItemsFromStock: z.boolean().optional(),
    planningWeekStartDay: z.enum(weekStartDays).optional(),
    rescheduleToleranceDays: z.number().int().min(0).max(365).optional(),
    reschedulePullInLimitDays: z
      .number()
      .int()
      .min(0)
      .max(365)
      .nullable()
      .optional(),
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
  permission: Permissions.Settings.Planning.Edit,
  async run(ctx, input) {
    const refused = service.nothingSent(ctx, input);
    if (refused) return refused;
    const {
      locationResponsibleEmployee: location,
      itemGroupResponsibleEmployee: itemGroup,
      mrpRunTime,
      planningWeekStartDay,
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
        return new RuleError({
          message: "Choose an employee of this company"
        });
      }
    }

    const fields = {
      ...settings,
      mrpRunTime:
        mrpRunTime === undefined
          ? undefined
          : mrpRunTime && parseTime(mrpRunTime).toString()
    };
    let weekStartChanged = false;
    if (planningWeekStartDay) {
      // The week start moves rows; the other fields save with it or not at all.
      const saved = await ctx.transaction(async (tx) => {
        const changed = await service.setPlanningWeekStartDay(tx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          startDay: planningWeekStartDay
        });
        // null: the company has no settings row, as the other branch reports.
        if (
          changed === null ||
          !(await service.saveCompanySettingsIn(
            tx.asSystem.pg,
            ctx.company.id,
            fields
          ))
        ) {
          return new InternalError({
            message: "Failed to update planning settings"
          });
        }
        return changed;
      });
      if (saved.isErr()) return saved.error;
      weekStartChanged = saved.value;
    } else {
      const saved = await service.saveCompanySettings(
        ctx,
        fields,
        "Failed to update planning settings"
      );
      if (saved) return saved;
    }

    const saveOwners = async (): Promise<ServiceError | null> => {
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
          return new InternalError({
            message: "Failed to update location ownership",
            cause: result.error
          });
        }
        // No row back: the location is not this company's.
        if ((result.data?.length ?? 0) === 0) {
          return new NotFoundError({ message: "Location not found" });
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
          return new InternalError({
            message: "Failed to update item group ownership",
            cause: result.error
          });
        }
      }
      return null;
    };
    const ownersRefused = await saveOwners();

    let warning: string | null = null;
    // The week start change is committed: the planning screens read MRP's rows
    // on the new weeks, so MRP runs even when an owner was refused.
    if (
      weekStartChanged &&
      !(await replanAfterChange(ctx, "planning week start day changed"))
    ) {
      warning =
        "Planning week start updated, but MRP did not run. Recalculate on a planning page.";
    }
    if (ownersRefused) return ownersRefused;

    // The grids read this setting live, but the worklist and planned orders
    // only change on a run: queue one now rather than wait for the schedule.
    if (settings.planReorderPointItemsFromStock !== undefined) {
      await requestMrpRun(ctx, "planning from stock levels changed");
    }
    return { ...input, warning };
  }
});
/**
 * Preview what changing a company's base currency would touch, and what blocks it.
 *
 * @remarks
 * The base currency can change until the company records its first
 * transaction. Returns `baseCurrencyCode` (the current base) and `blockers`,
 * the reasons it cannot change now (empty when it can): `ledger-has-
 * amounts`, `has-documents`, `has-stock-or-costs`, `has-fixed-assets`,
 * `has-bank-activity`, `group-has-data` (a parent whose group holds data) or `accounting-
 * integration`. A change converts nothing. The counts are the stored amounts
 * that keep their numbers and are read in the new currency (`itemCosts`,
 * `itemPrices`, `workCenterRates`, `approvalRules`), and the records set to
 * the current base that move to the new one in `updateCompanyDetails`,
 * unless it keeps them (`customers`, `suppliers`, `supplierParts`,
 * `bankAccounts`). Empty company bank registers (`bankRegisters`) always
 * follow the new base. Changes nothing.
 *
 * @param companyId - A company of the caller's group; the caller's own when omitted.
 *
 * @mcp
 */
export const getBaseCurrencyChange = defineServiceFn({
  input: z.object({ companyId: z.string().optional() }),
  permission: Permissions.Settings.Company.View,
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
        return new NotFoundError({
          message: "Company not found",
          cause: inGroup.error
        });
      }
    }
    return service.getBaseCurrencyChangePreview(ctx.asSystem.pg, id);
  }
});

/**
 * Mark the company as a sandbox, or as a live company again.
 *
 * @remarks
 * Only Carbon staff can call it. A sandbox delivers email only to its
 * employees and the addresses on its sandbox allowlist, with "[Sandbox]"
 * before the subject, and never sends an invoice through Stripe. A backup
 * restore never changes the flag.
 */
export const updateCompanySandbox = defineServiceFn({
  input: z.object({ isSandbox: z.boolean() }),
  permission: Permissions.Settings.Company.Edit,
  async run(ctx, input) {
    const refused = await service.refuseUnlessCarbonStaff(ctx);
    if (refused) return refused;
    const current = await getCompanySandbox(
      ctx.asSystem.supabase,
      ctx.company.id
    );
    if (current.error) {
      return new InternalError({
        message: "Failed to read the company",
        cause: current.error
      });
    }
    const saved = await service.saveCompanySandbox(
      ctx,
      { isSandbox: input.isSandbox },
      "Failed to change whether the company is a sandbox"
    );
    if (saved) return saved;
    if (current.data.enabled !== input.isSandbox) {
      service.recordSandboxChange(ctx, {
        old: current.data.enabled,
        new: input.isSandbox
      });
    }
    return input;
  }
});

/**
 * Change who a sandbox company may email besides its employees.
 *
 * @remarks
 * Each entry is an exact address or an `@domain`. The list replaces the
 * saved one. Refused for a company that is not a sandbox: a live company
 * emails anyone, so the list would mean nothing.
 *
 * @param sandboxRecipients - Exact addresses or `@domain` entries.
 */
export const updateSandboxRecipients = defineServiceFn({
  input: sandboxRecipientsValidator,
  permission: Permissions.Settings.Company.Edit,
  async run(ctx, input) {
    const sandbox = await getCompanySandbox(
      ctx.asCaller.supabase,
      ctx.company.id
    );
    if (sandbox.error) {
      return new InternalError({
        message: "Failed to read the company",
        cause: sandbox.error
      });
    }
    if (!sandbox.data.enabled) {
      return new RuleError({
        message: "Only a sandbox company has a recipient allowlist"
      });
    }
    const saved = await service.saveCompanySandbox(
      ctx,
      { sandboxRecipients: input.sandboxRecipients ?? [] },
      "Failed to save the sandbox allowlist"
    );
    return saved ?? input;
  }
});

/**
 * Change the company's name, address, time zone, base currency and contact details.
 *
 * @remarks
 * Writes the company's name, address, time zone, base currency, tax and
 * registration numbers and contact details. The base currency can change
 * until the company records its first transaction (see
 * `getBaseCurrencyChange`); a change is refused with its reasons after that.
 * A change converts nothing: stored amounts keep their numbers. In the same
 * transaction it deletes every exchange-rate override (denominated in the
 * old base), makes the new base active in the group's currencies, moves the
 * item price ladders, rental rates and empty company bank registers to it.
 * Unless `keepRecordCurrencies` is set, customers, suppliers, supplier parts
 * and their bank accounts follow. When the company is the top company of
 * its group, it also clears the group's historical exchange rates. The
 * company's cached time zone is dropped, so a new one applies at once.
 *
 * @param baseCurrencyCode - The new base currency; omit it to keep the current one.
 * @param keepRecordCurrencies - On a base currency change, leave customers, suppliers, supplier parts and their bank accounts in the old base.
 *
 * @mcp
 */
export const updateCompanyDetails = defineServiceFn({
  input: companyDetailsValidator,
  permission: Permissions.Settings.Company.Edit,
  async run(ctx, { keepRecordCurrencies, ...company }) {
    const existing = await ctx.asCaller.supabase
      .from("company")
      .select("baseCurrencyCode")
      .eq("id", ctx.company.id)
      .single();
    // Without the current base the change could not be told apart from a
    // plain save, which would move the base without moving its records.
    if (existing.error || !existing.data) {
      return new InternalError({
        message: "Failed to update company",
        cause: existing.error
      });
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
      const changed = await Result.tryPromise({
        try: () =>
          service.updateCompanyWithBaseCurrencyChange(
            ctx.asSystem.pg,
            ctx.company.id,
            { ...company, keepRecordCurrencies, updatedBy: ctx.auditUserId }
          ),
        catch: (cause) =>
          new InternalError({ message: "Failed to update company", cause })
      });
      if (changed.isErr()) return changed.error;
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
        return new InternalError({
          message: "Failed to update company",
          cause: update.error
        });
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
  permission: Permissions.all(
    Permissions.Settings.Companies.Edit,
    Permissions.Users.Accounts.Edit
  ),
  async run(ctx, company) {
    const client = ctx.asSystem.supabase;
    const inserted = await service.insertCompany(client, company);
    if (inserted.error || !inserted.data?.id) {
      return new InternalError({
        message: "Failed to create company",
        cause: inserted.error
      });
    }
    const companyId = inserted.data.id;

    const seed = await invokePosting(
      { db: ctx.asSystem.pg, companyId, userId: ctx.auditUserId },
      "seed-company",
      { identityOnly: false },
      service.seedCompany
    );
    if (seed.error) {
      return new InternalError({
        message: "Failed to seed company",
        cause: seed.error
      });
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
  permission: Permissions.Settings.Companies.Create,
  async run(ctx, subsidiary) {
    const refused = await service.refuseUnlessCanManageCompanies(ctx);
    if (refused) return refused;

    const { id: _, parentCompanyId, ...company } = subsidiary;
    const client = ctx.asSystem.supabase;

    // Without a parent, seeding would start a new company group: that is
    // creating a company, not a subsidiary, and has its own permissions.
    if (!parentCompanyId) {
      return new ValidationError({
        message: "A subsidiary needs a parent company"
      });
    }
    const parent = await client
      .from("company")
      .select("id")
      .eq("id", parentCompanyId)
      .eq("companyGroupId", ctx.company.groupId)
      .maybeSingle();
    if (parent.error || !parent.data) {
      return new NotFoundError({
        message: "Parent company not found",
        cause: parent.error
      });
    }

    const inserted = await service.insertCompany(client, company);
    if (inserted.error || !inserted.data?.id) {
      return new InternalError({
        message: "Failed to create company",
        cause: inserted.error
      });
    }
    const companyId = inserted.data.id;

    const seed = await invokePosting(
      { db: ctx.asSystem.pg, companyId, userId: ctx.auditUserId },
      "seed-company",
      { parentCompanyId, identityOnly: false },
      service.seedCompany
    );
    if (seed.error) {
      return new InternalError({
        message: "Failed to seed company",
        cause: seed.error
      });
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
  permission: Permissions.Settings.Companies.Edit,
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
      return new NotFoundError({
        message: "Company not found",
        cause: current.error
      });
    }
    if (subsidiary.parentCompanyId === id) {
      return new RuleError({ message: "A company can't be its own parent" });
    }
    if (subsidiary.parentCompanyId) {
      const parent = await client
        .from("company")
        .select("id")
        .eq("id", subsidiary.parentCompanyId)
        .eq("companyGroupId", ctx.company.groupId)
        .maybeSingle();
      if (parent.error || !parent.data) {
        return new NotFoundError({
          message: "Parent company not found",
          cause: parent.error
        });
      }
    }

    if (
      subsidiary.baseCurrencyCode &&
      subsidiary.baseCurrencyCode !== current.data.baseCurrencyCode
    ) {
      const refused = await service.refuseBaseCurrencyChange(ctx, id);
      if (refused) return refused;
      const changed = await Result.tryPromise({
        try: () =>
          service.updateCompanyWithBaseCurrencyChange(
            ctx.asSystem.pg,
            id,
            { ...subsidiary, keepRecordCurrencies, updatedBy: ctx.auditUserId },
            Object.keys(subsidiaryValidator.shape).filter((key) => key !== "id")
          ),
        catch: (cause) =>
          new InternalError({ message: "Failed to update subsidiary", cause })
      });
      if (changed.isErr()) return changed.error;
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
        return new InternalError({
          message: "Failed to update subsidiary",
          cause: result.error
        });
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
  permission: Permissions.Settings.Printing.Edit,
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
      return new InternalError({
        message: "Failed to save printer route",
        cause: result.error
      });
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
        return new InternalError({
          message: "Failed to save the printer API key",
          cause: saved.error
        });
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
  permission: Permissions.Settings.Printing.Edit,
  async run(ctx, { routeId }) {
    const { data: route } = await ctx.asCaller.supabase
      .from("printerRoute")
      .select("printerUrl, format, mediaSizeId, dpi, hasApiKey")
      .eq("id", routeId)
      .eq("companyId", ctx.company.id)
      .single();
    if (!route)
      return new NotFoundError({ message: "Printer route not found" });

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
      return new RuleError({
        message:
          "Test print is only supported for ZPL label printers with a media size configured."
      });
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
        return new InternalError({
          message: "Failed to read the printer API key",
          cause: apiKey.error
        });
      }
      if (apiKey.data) headers["X-API-Key"] = apiKey.data;
    }

    const printed = await Result.tryPromise({
      try: () =>
        fetch(route.printerUrl, {
          method: "POST",
          headers,
          body: testLabel,
          signal: AbortSignal.timeout(10_000)
        }),
      catch: (error) => error
    });
    if (printed.isErr()) {
      return new UnavailableError({
        message: `Print failed: ${printed.error instanceof Error ? printed.error.message : "Unknown error"}`,
        cause: printed.error
      });
    }
    const response = printed.value;
    if (!response.ok) {
      return new UnavailableError({
        message: `Print failed (${response.status} ${response.statusText})`
      });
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
  permission: Permissions.Settings.Printing.Edit,
  async run(ctx, { id, ...template }) {
    const result = await upsertLabelTemplate(ctx.asCaller.supabase, {
      ...template,
      id: id || undefined,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (classify(result.error)?.kind === "duplicate") {
      return new ConflictError({
        message: "A template for this label type and media size already exists"
      });
    }
    if (result.error) {
      return new InternalError({
        message: "Failed to save label template",
        cause: result.error
      });
    }
    return { created: !id };
  }
});

/**
 * Delete a label template. Labels of its type and media size render built-in.
 */
export const removeLabelTemplate = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: Permissions.Settings.Printing.Edit,
  async run(ctx, { id }) {
    const result = await deleteLabelTemplate(
      ctx.asCaller.supabase,
      id,
      ctx.company.id
    );
    if (result.error) {
      return new InternalError({
        message: "Failed to delete label template",
        cause: result.error
      });
    }
    return { deleted: true };
  }
});

/**
 * Delete a printer route and clear it from every printer assignment.
 *
 * @remarks
 * Deletes the company's printer route and its API key, then clears it from
 * every printer assignment that named it (a location's default, each of its
 * context printers, and its work centers), so no assignment points at a printer that
 * is gone. The cached printer routing is dropped.
 *
 * @mcp destructive
 */
export const removePrinterRoute = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: Permissions.Settings.Printing.Edit,
  async run(ctx, { id }) {
    const client = ctx.asCaller.supabase;
    const result = await deletePrinterRoute(client, id, ctx.company.id);
    if (result.error) {
      return new InternalError({
        message: "Failed to delete printer route",
        cause: result.error
      });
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

/**
 * Assign a printer to a location, one of its contexts or a work center.
 *
 * @remarks
 * Sets which printer route a location prints to by default, for shipping,
 * for receiving, or at one of its work centers (`contextId` names the work
 * center), and whether it prints automatically. An empty route clears the
 * assignment, so the context falls back to the location's default. The
 * cached printer routing is dropped.
 *
 * @mcp
 */
export const assignPrinter = defineServiceFn({
  input: updateAssignmentValidator,
  permission: Permissions.Settings.Printing.Edit,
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
      return new InternalError({
        message: "Failed to update the printer assignment",
        cause: result.error
      });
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
  permission: Permissions.Settings.Printing.Edit,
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
      return new NotFoundError({
        message: "Failed to load print job",
        cause: original.error ?? originalMeta.error
      });
    }
    if (!original.data.content || !original.data.contentType) {
      return new RuleError({
        message: "Cannot reprint a job that is still generating"
      });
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
      return new RuleError({
        message: `This label was printed for a ${original.data.dpi} dpi printer. Print it again from the record to send it to a ${target?.dpi} dpi printer.`
      });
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
      return new InternalError({
        message: "Failed to create reprint",
        cause: job.error
      });
    }

    const delivering = await Result.tryPromise({
      try: () =>
        trigger("print-job-deliver", {
          printJobId: job.data.id,
          companyId: ctx.company.id
        }),
      catch: (error) => error
    });
    if (delivering.isErr()) {
      logger.error("Failed to trigger delivery", {
        companyId: ctx.company.id,
        error: delivering.error
      });
    }
    return { printJobId: job.data.id };
  }
});

/**
 * Delete a print job from the print queue history.
 *
 * @remarks
 * Deletes the company's print job from the print queue history.
 *
 * @mcp destructive
 */
export const deletePrintJob = defineServiceFn({
  input: z.object({ printJobId: z.string().min(1) }),
  permission: Permissions.Settings.Printing.Edit,
  async run(ctx, { printJobId }) {
    const { error } = await requireAffected(
      ctx.asCaller.supabase
        .from("printJob")
        .delete()
        .eq("id", printJobId)
        .eq("companyId", ctx.company.id)
        .select("id")
    );
    if (error)
      return new InternalError({
        message: "Failed to delete job",
        cause: error
      });
    return { id: printJobId };
  }
});

/** What a print job printed: its ZPL or PDF content, and the dpi it was drawn for. */
export const viewPrintJobContent = defineServiceFn({
  input: z.object({ printJobId: z.string().min(1) }),
  permission: Permissions.Settings.Printing.Edit,
  async run(ctx, { printJobId }) {
    const content = await getPrintJobContent(
      ctx.asCaller.supabase,
      printJobId,
      ctx.company.id
    );
    if (content.error || !content.data) {
      return new NotFoundError({
        message: "Failed to load content",
        cause: content.error
      });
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
 * edits, the company's language and formats, whether the record is locked, its
 * notes, and its item lines' part number choice.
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
      return new InternalError({
        message: "Failed to load the document",
        cause: record.error
      });
    }
    if (!record.data) {
      return new NotFoundError({
        message: "The document could not be found"
      });
    }
    const templateType = documentEditTemplateType(documentType);
    const termsField = DOCUMENT_TERMS_FIELD[templateType];
    const headerTables = documentCustomFieldTables(templateType).header;
    const [
      companyFormats,
      template,
      edit,
      terms,
      partNumberLines,
      customFieldSchemas
    ] = await Promise.all([
      getCompanyFormats(client, ctx.company.id),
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
      Promise.all(
        headerTables.map((table) =>
          getCustomFieldsSchemas(client, { companyId: ctx.company.id, table })
        )
      )
    ]);
    const customFieldsFailed = customFieldSchemas.find((r) => r.error);
    if (customFieldsFailed) {
      return new InternalError({
        message: "Failed to load the custom fields",
        cause: customFieldsFailed.error
      });
    }
    if (partNumberLines.error) {
      return new InternalError({
        message: "Failed to load the document's lines",
        cause: partNumberLines.error
      });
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
      companyFormats,
      template,
      edit,
      termsSeed,
      sections: Object.values(sections),
      customFields: customFieldNames(
        customFieldSchemas.flatMap((r) => r.data ?? []),
        headerTables
      )
    };
  }
});

/**
 * Save how one document prints: the words, hidden fields and blocks, language
 * and formats, and Terms that differ from the company template, plus its notes
 * and, when picked, the part numbers every item line prints. Refused once the record is locked; a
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
      return new ValidationError({
        message: "This document has no part number choice"
      });
    }
    const client = ctx.asCaller.supabase;
    const record = await service.getDocumentEditRecord(
      client,
      ctx.company.id,
      documentType,
      documentId
    );
    if (record.error) {
      return new InternalError({
        message: "Failed to load the document",
        cause: record.error
      });
    }
    if (!record.data) {
      return new NotFoundError({
        message: "The document could not be found"
      });
    }
    // Locked says why, where a validation problem would point at words nobody may change.
    if (record.data.locked) {
      return new RuleError({ message: "This document is locked." });
    }
    if (
      input.partNumberDisplay !== undefined &&
      !record.data.partNumbersShown
    ) {
      return new ValidationError({
        message: "This document has no part number choice"
      });
    }

    const template = await getCompanyTemplate(client, {
      companyId: ctx.company.id,
      documentType
    });
    const templateType = documentEditTemplateType(documentType);
    const edit = diffDocumentEdit(templateType, template, {
      blocks: input.blocks as DocumentBlock[],
      settings: input.settings as DocumentSettings
    });
    const problems = validateDocumentEdit(documentType, template, edit);
    if (problems.length > 0) {
      return new ValidationError({
        message: problems.map((problem) => problem.message).join("\n")
      });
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
      return new RuleError({ message: "This document is locked." });
    }
    if (typeof saved === "object")
      return new RuleError({ message: saved.refusal });
    if (saved === "notFound") {
      return new NotFoundError({
        message: "The document could not be found"
      });
    }
    return { documentId };
  }
});

/**
 * Save a document's layout.
 *
 * @remarks
 * Writes the company's template for one document type: its blocks, theme,
 * settings and the header and footer sections it uses. Each one sent replaces
 * the stored one whole: `settings` without `formats` goes back to the company's
 * language and formats. The logo and header
 * layout (`headerConfig`) is edited with the template but lives on the
 * company-wide header section, so it is saved onto that section in the same
 * transaction as the template, with the section's name and content kept, and
 * applies wherever the header is used. A built-in header section is forked
 * into the company's own copy.
 *
 * @mcp
 */
export const saveDocumentTemplate = defineServiceFn({
  input: z.object({
    documentType: documentTemplateTypeSchema,
    blocks: z.array(blockSchema),
    theme: themeSchema,
    settings: documentSettingsSchema,
    headerSectionId: z.string().optional(),
    footerSectionId: z.string().optional(),
    headerConfig: sectionConfigSchema.optional()
  }),
  permission: Permissions.Settings.DocumentTemplates.Edit,
  async run(ctx, template) {
    // Changed values and header parts belong to one document, never to a company template.
    template.settings.valueEdits = undefined;
    template.settings.headerOptions = undefined;
    // Only changed texts are stored, so a default changed in code reaches this template.
    const { blocks, settings } = withoutDefaultTexts({
      documentType: template.documentType,
      blocks: withoutDocumentValues(template.blocks as DocumentBlock[]),
      settings: template.settings as DocumentSettings
    });
    const { headerConfig, headerSectionId } = template;

    // A `{line.custom.<id>}` or `{item.custom.<id>}` must name a field the company has.
    const rowTables = documentCustomFieldTables(template.documentType).rows;
    const itemFieldSchemas = await Promise.all(
      rowTables.map((table) =>
        getCustomFieldsSchemas(ctx.asCaller.supabase, {
          companyId: ctx.company.id,
          table
        })
      )
    );
    const itemFieldsFailed = itemFieldSchemas.find((r) => r.error);
    if (itemFieldsFailed) {
      return new InternalError({
        message: "Failed to load the item custom fields",
        cause: itemFieldsFailed.error
      });
    }
    const customFieldIds = new Set(
      customFieldNames(
        itemFieldSchemas.flatMap((r) => r.data ?? []),
        rowTables
      ).map((field) => field.id)
    );

    const problems = validateTemplateText(
      {
        documentType: template.documentType,
        blocks,
        settings
      },
      { customFieldIds }
    );
    if (problems.length > 0) {
      return new ValidationError({
        message: problems.map((problem) => problem.message).join("\n")
      });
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
    const saved = await Result.tryPromise({
      try: () =>
        service.upsertDocumentTemplate(
          ctx.asSystem.pg,
          {
            companyId: ctx.company.id,
            documentType: template.documentType,
            blocks,
            theme: template.theme as DocumentTheme,
            settings,
            headerSectionId: headerSectionId || null,
            footerSectionId: template.footerSectionId || null,
            userId: ctx.auditUserId
          },
          header
        ),
      catch: (cause) =>
        new InternalError({
          message: "Failed to save document layout",
          cause
        })
    });
    if (saved.isErr()) return saved.error;
    return { documentType: template.documentType };
  }
});

/**
 * Create or update a shared document section.
 *
 * @remarks
 * A section is company-wide rich text placed in a document's header, body or
 * footer. With an `id` the section is updated; editing a built-in section
 * forks it into the company's own copy under the same id, which then
 * overrides the built-in everywhere it is used. Without an `id` a section is
 * created.
 *
 * @mcp
 */
export const saveDocumentSection = defineServiceFn({
  input: z.object({
    id: z.string().optional(),
    name: z.string().min(1),
    placement: documentSectionPlacementSchema,
    content: z.record(z.string(), z.unknown()),
    config: sectionConfigSchema.optional()
  }),
  permission: Permissions.Settings.DocumentTemplates.Edit,
  async run(ctx, { id, name, placement, content, config }) {
    // The registration line prints on every document type, so it may use only
    // the company variables every type offers.
    const unknown = unknownVariables(
      config?.registrationNumber ?? "",
      COMPANY_MERGE_FIELDS.map((field) => field.token)
    );
    if (unknown.length > 0) {
      return new ValidationError({
        message: `Registration number: unknown variable ${unknown.map((token) => `{${token}}`).join(", ")}`
      });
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
      return new InternalError({
        message: "Failed to save section",
        cause: result.error
      });
    }
    return { saved: true };
  }
});

/**
 * Delete a shared document section; templates using it render without it.
 *
 * @remarks
 * Templates refer to their header and footer sections without a foreign
 * key: a template that used the deleted section renders without it.
 *
 * @mcp destructive
 */
export const removeDocumentSection = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: Permissions.Settings.DocumentTemplates.Edit,
  async run(ctx, { id }) {
    const result = await service.deleteDocumentSection(
      ctx.asCaller.supabase,
      id,
      ctx.company.id
    );
    if (result.error) {
      return new InternalError({
        message: "Failed to delete section",
        cause: result.error
      });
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
    const saved = await saveApiKey(ctx.asSystem.pg, {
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
    });
    return saved.error ?? { key: rawKey };
  }
});

/**
 * Update an API key's name, grants, expiry and, on a single-tenant
 * deployment, requests per minute.
 *
 * @remarks
 * The key itself never changes. Its cached authentication is dropped, so a
 * narrower grant, an earlier expiry or a new limit applies at once.
 *
 * @param expectedVersion - The `accessVersion` from getAccessGrants. When the
 * key's grants changed since, the save is refused.
 */
export const updateApiKey = defineServiceFn({
  input: z.object({
    id: z.string().min(1),
    ...apiKeyFields,
    expectedVersion: z.string().min(1).optional()
  }),
  permission: subjectGates("Edit").key,
  async run(ctx, { id, name, grants, expiresAt, rateLimit, expectedVersion }) {
    const saved = await saveApiKey(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      actor: ctx.actor,
      actorId: ctx.auditUserId,
      key: { id, name, expiresAt, rateLimit },
      grants,
      expectedVersion
    });
    return saved.error ?? { id };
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
    const deleted = await deleteApiKey(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      id
    });
    return deleted.error ?? { id };
  }
});

/**
 * Disconnect an integration and run its uninstall step.
 *
 * @remarks
 * Marks the company's integration inactive, runs the integration's own
 * uninstall step (removing its webhooks, for example) and drops its cached
 * health. Integrations outside the always-available set need the plan's
 * integrations feature.
 *
 * @mcp destructive
 */
export const deactivateCompanyIntegration = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: Permissions.Settings.Integrations.Edit,
  async run(ctx, { id }) {
    if (
      !isIntegrationWhitelisted(id) &&
      !(await companyHasFeature(ctx.company.id, {
        feature: "INTEGRATIONS"
      }))
    ) {
      return new EntitlementError({
        message: "Integrations require an upgraded plan"
      });
    }

    const integration = availableIntegrations.find((i) => i.id === id);
    if (!integration)
      return new NotFoundError({ message: "Integration not found" });

    const update = await service.deactivateIntegration(ctx.asCaller.supabase, {
      id,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return new InternalError({
        message: "Failed to disconnect integration",
        cause: update.error
      });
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
  permission: Permissions.Settings.Integrations.Edit,
  async run(ctx, { id, name }) {
    // The table is read-only to API roles, so every write goes through the
    // service role, scoped by the caller's company.
    const connection = await readConnection(
      ctx.asSystem.supabase,
      ctx.company.id,
      id
    );
    if (connection === null) {
      return new NotFoundError({ message: "Connection not found" });
    }

    const update = await renameConnection(
      ctx.asSystem.supabase,
      ctx.company.id,
      id,
      name,
      ctx.auditUserId
    );
    // Names are unique per app: the unique index refuses a taken one.
    if (classify(update.error)?.kind === "duplicate") {
      return new ConflictError({
        message: "An account is already called that — pick a different name."
      });
    }
    if (update.error) {
      return new InternalError({
        message: "Failed to rename connection",
        cause: update.error
      });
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
  permission: Permissions.Settings.Integrations.Edit,
  async run(ctx, { id }) {
    const connection = await readConnection(
      ctx.asSystem.supabase,
      ctx.company.id,
      id
    );
    if (connection === null) {
      return new NotFoundError({ message: "Connection not found" });
    }

    const disconnected = await Result.tryPromise({
      try: () =>
        disconnectConnection(
          ctx.asSystem.supabase,
          ctx.company.id,
          connection.pieceName,
          id,
          ctx.auditUserId
        ),
      catch: (cause) =>
        new InternalError({ message: "Failed to disconnect", cause })
    });
    if (disconnected.isErr()) return disconnected.error;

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

/**
 * Start recording changes to the company's audited tables.
 *
 * @remarks
 * Records every change to the company's audited tables from now on. Audit
 * logging is a Business plan feature.
 *
 * @mcp
 */
export const enableCompanyAuditLog = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Settings.AuditLogs.Edit,
  async run(ctx) {
    const enabled = await Result.tryPromise({
      try: () => enableAuditLog(ctx.asCaller.supabase, ctx.company.id),
      catch: (error) => error
    });
    if (enabled.isErr()) {
      if (enabled.error instanceof EntitlementError) {
        return new EntitlementError({
          message: "Upgrade to Business to enable audit logging"
        });
      }
      return new InternalError({
        message: "Failed to enable audit logging",
        cause: enabled.error
      });
    }
    return { auditLogEnabled: true };
  }
});

/**
 * Stop recording changes to the company's audited tables.
 *
 * @remarks
 * Stops recording changes; the log written so far is kept. A controlled
 * environment cannot turn audit logging off.
 *
 * @mcp destructive
 */
export const disableCompanyAuditLog = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Settings.AuditLogs.Edit,
  async run(ctx) {
    if (CONTROLLED_ENVIRONMENT) {
      return new RuleError({
        message: "Audit logging cannot be disabled in a controlled environment"
      });
    }
    const disabled = await Result.tryPromise({
      try: () => disableAuditLog(ctx.asCaller.supabase, ctx.company.id),
      catch: (cause) =>
        new InternalError({
          message: "Failed to disable audit logging",
          cause
        })
    });
    if (disabled.isErr()) return disabled.error;
    return { auditLogEnabled: false };
  }
});

/** A signed URL that downloads one of the company's audit log archives. */
export const getAuditArchiveDownloadUrl = defineServiceFn({
  input: z.object({ archiveId: z.string().min(1) }),
  permission: Permissions.Settings.AuditLogs.Edit,
  async run(ctx, { archiveId }) {
    const signed = await Result.tryPromise({
      try: () =>
        getArchiveDownloadUrl(ctx.asSystem.supabase, archiveId, ctx.company.id),
      catch: (cause) =>
        new InternalError({
          message: "Failed to generate download URL",
          cause
        })
    });
    if (signed.isErr()) return signed.error;
    return { url: signed.value };
  }
});

/** A Stripe billing portal session for the company, for its subscription. */
export const getBillingPortalUrl = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Settings.Billing.Edit,
  async run(ctx) {
    // An API key or a job is never the owner.
    const callerId = ctx.actor.type === "user" ? ctx.actor.userId : null;
    if (!(await isCompanyOwner(ctx.company.id, callerId))) {
      return new ForbiddenError({
        message: "Only the company owner can manage the subscription"
      });
    }
    const portal = await Result.tryPromise({
      try: async () => {
        const plans = await ctx.asCaller.supabase
          .from("plan")
          .select("stripePriceId")
          .eq("userBasedPricing", true);
        const priceIds = plans.data?.map((plan) => plan.stripePriceId);
        return getBillingPortalRedirectUrl({
          companyId: ctx.company.id,
          priceIds
        });
      },
      catch: (cause) =>
        new InternalError({
          message: "Failed to access billing portal",
          cause
        })
    });
    if (portal.isErr()) return portal.error;
    return { url: portal.value };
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
  permission: Permissions.Settings.Billing.Edit,
  async run(ctx, { newOwnerId }) {
    const callerId = ctx.actor.type === "user" ? ctx.actor.userId : null;
    const transfer = await service.readOwnershipTransfer(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      newOwnerId
    });
    if (!transfer) {
      return new NotFoundError({ message: "The company has no group" });
    }
    const refusal = ownershipTransferRefusal({
      ownerId: transfer.ownerId,
      callerId,
      newOwnerId,
      newOwnerIsGroupEmployee: transfer.newOwnerIsGroupEmployee
    });
    if (refusal === "notOwner" || !callerId) {
      return new ForbiddenError({
        message: "Only the company owner can transfer ownership"
      });
    }
    if (refusal === "sameOwner") {
      return new ValidationError({
        message: "Choose another employee as the owner"
      });
    }
    if (refusal === "notEmployee") {
      return new ValidationError({
        message: "The new owner must be an active employee of the company"
      });
    }

    const transferred = await service.setCompanyGroupOwner(ctx.asSystem.pg, {
      groupId: transfer.groupId,
      fromOwnerId: callerId,
      toOwnerId: newOwnerId,
      userId: ctx.auditUserId
    });
    if (!transferred) {
      return new ConflictError({
        message: "The company's owner changed meanwhile"
      });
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
    table: z.enum(taggableTables),
    ids: z.array(z.string()),
    tags: z.array(z.string())
  }),
  permission: "employee",
  async run(ctx, { table, ids, tags }) {
    const client = ctx.asCaller.supabase;
    const { error } =
      table === "suggestion"
        ? await client.from("suggestion").update({ tags }).in("id", ids)
        : await client
            .from(table)
            .update({
              tags,
              updatedBy: ctx.auditUserId,
              updatedAt: datetime.timestamp()
            })
            .in("id", ids);
    if (error)
      return new InternalError({
        message: "Failed to update tags",
        cause: error
      });
    return { ids };
  }
});

/**
 * Set the custom field values of some records of one table.
 *
 * @remarks
 * Sets the fields sent on each record, as a record's properties panel saves
 * one field: a field not sent keeps its stored value, so two saves of
 * different fields of one record both stand, and a null removes a field of
 * a type that takes null.
 * Only the company's records change, and row-level security decides which of
 * them the caller may change. A table that takes no custom fields is refused.
 * So is a key that is not one of the table's custom fields, and a value its
 * field's input never sends, unless the records already hold that value,
 * which the call then leaves as it is. The values each data type takes:
 * Yes/No "on" or ""; Date a YYYY-MM-DD date or null; List one of the field's
 * options or null; Numeric a number, a numeric string or null; Text any
 * string; Link a web address or ""; User, Customer and Supplier an id. A File
 * field takes none. A call that changes no record is refused. An API key needs
 * Edit on the page that owns the table (Parts for part, Materials for
 * material; any item page for a table every item type shares, such as
 * makeMethod).
 *
 * @param table - A table with custom fields, such as part, customer, salesOrder or job. See settings_getCustomFieldsTables.
 * @param ids - The records to change, at most 100.
 * @param customFields - The fields to set, keyed by custom field id. See settings_getCustomFields.
 *
 * @returns The ids of the records changed.
 *
 * @mcp
 */
export const setRecordCustomFields = defineServiceFn({
  input: z.object({
    table: z.string().min(1),
    ids: z.array(z.string()).min(1).max(100),
    customFields: z.record(z.string(), z.unknown())
  }),
  permission: "employee",
  async run(ctx, { table, ids, customFields }) {
    const scope = await service.getCustomFieldTableEditScope(
      ctx.asSystem.supabase,
      table
    );
    if (scope.error) {
      return new InternalError({
        message: "Failed to read the custom field table",
        cause: scope.error
      });
    }
    if (!scope.data) {
      return new ValidationError({
        message: `${table} has no custom fields`
      });
    }
    // Row-level security asks Edit on the page that owns the table.
    if (ctx.actor.type === "apiKey" && scope.data.pages.length === 0) {
      return new ForbiddenError({
        message: `No page owns ${table}: an API key cannot change its records`
      });
    }
    const refusedKey = refuseKeyWithout(ctx, {
      anyOf: anyOf(scope.data.pages, "Edit")
    });
    if (refusedKey) return refusedKey;

    const { scopeColumn } = scope.data;
    const scopeId =
      scopeColumn === "companyId" ? ctx.company.id : ctx.company.groupId;

    const fields = await service.getTableCustomFieldTypes(
      ctx.asCaller.supabase,
      table,
      ctx.company.id
    );
    if (fields.error) {
      return new InternalError({
        message: "Failed to read the custom fields",
        cause: fields.error
      });
    }
    const stored = await service.getRecordsCustomFields(ctx.asCaller.supabase, {
      table,
      ids,
      scopeColumn,
      scopeId
    });
    if (stored.error) {
      return new InternalError({
        message: "Failed to read the records",
        cause: stored.error
      });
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
      return new ValidationError({ message: refusals.join(". ") });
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
      return new InternalError({
        message: "Failed to update custom fields",
        cause: error
      });
    }
    const changed = data ?? [];
    if (changed.length === 0) {
      return new NotFoundError({
        message:
          "No record was changed: none exists in this company that you can change"
      });
    }
    return { ids: changed.map((row) => row.id) };
  }
});

/**
 * Retry, re-send or skip accounting sync operations.
 *
 * @remarks
 * "Pending" queues each operation for sync again (retry, re-send);
 * "Skipped" drops it from the inbox. Each operation's transition is checked
 * against its current status, and one that cannot move is reported.
 *
 * @mcp
 */
export const transitionSyncOperations = defineServiceFn({
  input: z.object({
    ids: z
      .array(z.string().min(1))
      .min(1, { message: "No operations selected" })
      .max(500, { message: "Select at most 500 operations at once" }),
    to: z.enum(["Pending", "Skipped"])
  }),
  permission: Permissions.Settings.Integrations.Edit,
  async run(ctx, { ids, to }) {
    const result = await service.transitionSyncOperations(
      ctx.asCaller.supabase,
      { ids, companyId: ctx.company.id, to, userId: ctx.auditUserId }
    );
    if (result.error) {
      return new InternalError({
        message: "Failed to update sync operations",
        cause: result.error
      });
    }
    if (result.failures.length > 0) {
      logger.warning("Sync operations were not transitioned", {
        companyId: ctx.company.id,
        to,
        failures: result.failures
      });
      return new RuleError({
        message:
          result.moved > 0
            ? `Updated ${result.moved} of ${result.moved + result.failures.length} sync operations`
            : "Failed to update sync operation",
        cause: result.failures
      });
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
  permission: Permissions.Settings.Integrations.Edit,
  async run(ctx, { accounts, providerAccounts }) {
    const result = await suggestAccountMatchesWithAI({
      accounts,
      providerAccounts
    });
    if (result.error || !result.data) {
      return new InternalError({
        message: "Failed to suggest account mappings",
        cause: result.error
      });
    }
    return { proposals: result.data };
  }
});

/**
 * Map Carbon accounts to an accounting integration's accounts, and clear the
 * mappings of others, in one save.
 *
 * @remarks
 * A cleared account is unmapped, as one never mapped: a record that posts to
 * it stops with a warning until it is mapped and the record retried. A clear
 * names the provider account it was read as; an account mapped to another
 * since is refused as changed, and nothing in the save applies. Returns the
 * number of mappings saved and the accounts whose mapping was cleared.
 */
export const saveAccountMappings = defineServiceFn({
  input: z
    .object({
      integrationId: z.string().min(1),
      mappings: z.array(accountMappingEntrySchema).default([]),
      clear: z.array(accountMappingRefSchema).default([])
    })
    .superRefine(accountMappingChangesRefinement),
  permission: Permissions.Settings.Integrations.Edit,
  async run(ctx, { integrationId, mappings, clear }) {
    // Other integrations keep their own account rows under the same entity
    // type (Ramp's chart push): only an accounting integration's are mappings.
    if (
      !(getIntegrationIdsByRole("accounting") as string[]).includes(
        integrationId
      )
    ) {
      return new RuleError({
        message: "This integration does not map accounts"
      });
    }
    const saved = await ctx.transaction(async (tx) => {
      const written = await upsertAccountMappings(tx.asSystem.pg, {
        companyId: ctx.company.id,
        integration: integrationId,
        userId: ctx.auditUserId,
        mappings
      });
      if (written.error) {
        return new InternalError({
          message: "Failed to save account mappings",
          cause: written.error
        });
      }
      const cleared = await clearAccountMappings(tx.asSystem.pg, {
        companyId: ctx.company.id,
        integration: integrationId,
        accounts: clear
      });
      if (cleared.error || !cleared.data) {
        return new InternalError({
          message: "Failed to clear account mappings",
          cause: cleared.error
        });
      }
      if (cleared.data.changed.length > 0) {
        return new ConflictError({
          message:
            "An account's mapping changed since the page loaded. Reload to see it."
        });
      }
      return {
        count: written.data ?? 0,
        clearedAccountIds: cleared.data.cleared
      };
    });
    if (saved.isErr()) return saved.error;
    return saved.value;
  }
});
/**
 * Set which Carbon dimensions ride along on the journals pushed to an accounting integration.
 *
 * @remarks
 * Each slot pairs a Carbon dimension with one of the provider's analytics
 * targets; the slots are checked against the targets the provider declares
 * and its slot limit. No slots turns dimension sync off. Unmapped values are
 * warned about or dropped.
 *
 * @mcp
 */
export const updateDimensionSync = defineServiceFn({
  input: z.object({
    integrationId: z.string().min(1),
    slots: z.array(dimensionSlotEntrySchema),
    onUnmappedDimensionValue: z.enum(["warn", "drop"])
  }),
  permission: Permissions.Settings.Integrations.Edit,
  async run(ctx, { integrationId, slots, onUnmappedDimensionValue }) {
    const providerTargets = await service.getProviderDimensionTargets(
      ctx.asCaller.supabase,
      ctx.company.id,
      integrationId
    );
    if (!providerTargets.supported) {
      return new RuleError({
        message: "This integration does not support dimension sync"
      });
    }
    // Clearing every slot is always allowed; validating a non-empty config
    // against a failed target fetch would reject every target as unknown.
    if (slots.length > 0 && providerTargets.targetsError) {
      return new UnavailableError({
        message: "Couldn't load the provider's dimension targets — try again"
      });
    }
    const slotErrors = validateDimensionSlots({
      slots,
      targets: providerTargets.targets,
      maxSlots: providerTargets.maxSlots ?? undefined
    });
    if (slotErrors.length > 0) {
      return new RuleError({
        message: "Invalid dimension slot configuration",
        cause: slotErrors.join(" ")
      });
    }

    const existing = await service.integrationSettings(ctx, integrationId);
    if (!existing) {
      return new NotFoundError({
        message: "Failed to load integration settings"
      });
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

/**
 * Map Carbon dimension values to an accounting integration's analytics values,
 * or clear their mappings. A cleared value reads as unmapped: a journal
 * carrying it waits or goes without it, as the company's settings say, or,
 * with the slot's auto-create on, creates a provider value of its name, which
 * the provider can refuse while one of that name exists. A clear names the
 * provider value it was read as and is refused, with nothing cleared, when the
 * mapping changed since.
 */
export const saveDimensionValueMappings = defineServiceFn({
  input: z
    .object({
      integrationId: z.string().min(1),
      mappings: z.array(dimensionValueMappingEntrySchema).default([]),
      clear: z.array(dimensionValueRefSchema).default([])
    })
    .superRefine(dimensionValueMappingChangesRefinement),
  permission: Permissions.Settings.Integrations.Edit,
  async run(ctx, { integrationId, mappings, clear }) {
    let cleared: { dimensionId: string; valueId: string }[] = [];
    if (clear.length > 0) {
      const result = await ctx.transaction(async (tx) => {
        const removed = await clearDimensionValueMappings(tx.asSystem.pg, {
          companyId: ctx.company.id,
          integration: integrationId,
          values: clear
        });
        if (removed.error || !removed.data) {
          return new InternalError({
            message: "Failed to clear dimension value mappings",
            cause: removed.error
          });
        }
        if (removed.data.changed.length > 0) {
          return new ConflictError({
            message:
              "This value's mapping changed since the page loaded. Reload to see it."
          });
        }
        return removed.data.cleared;
      });
      if (result.isErr()) return result.error;
      cleared = result.value;
    }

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
      return refusal(succeeded > 0 ? "rule" : "internal", {
        message:
          succeeded > 0
            ? `Saved ${succeeded} of ${mappings.length} dimension value mappings`
            : mappings.length === 1
              ? "Failed to save dimension value mapping"
              : "Failed to save dimension value mappings",
        cause: failures[0]
      });
    }
    return { count: mappings.length, cleared };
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
 * `clear` removes mappings: a document that uses a cleared code and direction
 * stops with a warning until it is mapped and the document retried; lines
 * with no tax code go untaxed while the No tax code row is unmapped. Each
 * clear names the rate it was read as, and the save is refused when a mapping
 * changed since. Written all or none.
 */
export const saveTaxCodeMappings = defineServiceFn({
  input: z
    .object({
      integrationId: z.string().min(1),
      mappings: z.array(taxCodeMappingEntrySchema).default([]),
      clear: z.array(taxCodeMappingRefSchema).default([])
    })
    .superRefine(taxCodeMappingChangesRefinement),
  permission: Permissions.Settings.Integrations.Edit,
  async run(ctx, { integrationId, mappings, clear }) {
    if (!service.TAX_RATE_MAPPING_PROVIDERS.has(integrationId)) {
      return new RuleError({
        message: "This integration does not map tax codes"
      });
    }
    // Clearing alone needs no provider rates, so it works while the
    // provider is unreachable.
    const provider =
      mappings.length === 0
        ? { options: [], optionsError: false }
        : await service.getProviderTaxRateOptions(
            ctx.asSystem.supabase,
            ctx.company.id,
            integrationId
          );
    if (provider.optionsError) {
      return new InternalError({
        message: "Failed to load the provider's tax rates"
      });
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
      return new RuleError({
        message: `${unknown.mapping.externalId} is not an active ${unknown.mapping.direction} tax rate in the provider`
      });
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
      return new RuleError({
        message:
          "A Reverse Charge tax code charges no tax on sales. Map its sales use to a 0% rate."
      });
    }
    const saved = await ctx.transaction(async (tx) => {
      const result = await upsertTaxCodeMappings(tx.asSystem.pg, {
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
        return new InternalError({
          message:
            mappings.length === 1
              ? "Failed to save tax code mapping"
              : "Failed to save tax code mappings",
          cause: result.error
        });
      }
      const cleared = await clearTaxCodeMappings(tx.asSystem.pg, {
        companyId: ctx.company.id,
        integration: integrationId,
        mappings: clear
      });
      if (cleared.error || !cleared.data) {
        return new InternalError({
          message: "Failed to clear tax code mappings",
          cause: cleared.error
        });
      }
      if (cleared.data.changed.length > 0) {
        return new ConflictError({
          message:
            "A rate of this tax code changed since the page loaded. Reload to see it."
        });
      }
      return { count: mappings.length, cleared: cleared.data.cleared };
    });
    if (saved.isErr()) return saved.error;
    return saved.value;
  }
});

/**
 * Turn Mount push on change on or off for customers, suppliers or parts.
 *
 * @remarks
 * On, a record of that type created or changed in Carbon goes to Mount a
 * minute after the last change. Off, as on every install until someone turns
 * it on, it goes in the daily push and when someone presses Push.
 */
export const setMountPushOnChange = defineServiceFn({
  input: z.object({
    entityType: z.enum(MOUNT_ENTITY_TYPES),
    pushOnChange: z.boolean()
  }),
  permission: Permissions.Settings.Integrations.Edit,
  async run(ctx, { entityType, pushOnChange }) {
    const existing = await service.integrationSettings(
      ctx,
      MOUNT_INTEGRATION_ID
    );
    if (!existing?.active) {
      return new NotFoundError({ message: "Mount is not installed" });
    }

    const saved = await Result.tryPromise({
      try: () =>
        updateMountPushOnChange(ctx.asSystem.supabase, {
          companyId: ctx.company.id,
          entityType,
          enabled: pushOnChange,
          userId: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({
          message: "Failed to update push on change",
          cause
        })
    });
    if (saved.isErr()) return saved.error;
    return { entityType, pushOnChange };
  }
});

/**
 * Turn Mount's Send NCs to Mount on or off.
 *
 * @remarks
 * On, each NC raised in Carbon from then on goes to Mount, and Carbon
 * completes it when Mount closes it. Turning it on is refused until Set up NCs
 * has stored its matches. Off, as on every install until someone turns it on,
 * nothing is sent or read.
 */
export const setMountNcSync = defineServiceFn({
  input: z.object({ ncSync: z.boolean() }),
  permission: Permissions.Settings.Integrations.Edit,
  async run(ctx, { ncSync }) {
    const existing = await service.integrationSettings(
      ctx,
      MOUNT_INTEGRATION_ID
    );
    if (!existing?.active) {
      return new NotFoundError({ message: "Mount is not installed" });
    }
    const refusal = mountNcSwitchRefusal(existing.metadata, ncSync);
    if (refusal) return new RuleError({ message: refusal });

    const saved = await Result.tryPromise({
      try: () =>
        updateMountNcSync(ctx.asSystem.supabase, {
          companyId: ctx.company.id,
          enabled: ncSync,
          userId: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({
          message: "Failed to update Send NCs to Mount",
          cause
        })
    });
    if (saved.isErr()) return saved.error;
    return { ncSync };
  }
});

/**
 * Turn an accounting integration's sync on or off.
 *
 * @remarks
 * A new connection starts with sync off. Turning it on is refused until
 * every required account is mapped, so the first push cannot park a wall of
 * unmapped-account warnings. Xero and QuickBooks Online also need a provider
 * rate for every tax code in each direction it is used in.
 *
 * @mcp
 */
export const setIntegrationSyncEnabled = defineServiceFn({
  input: z.object({
    integrationId: z.string().min(1),
    syncEnabled: z.boolean()
  }),
  permission: Permissions.Settings.Integrations.Edit,
  async run(ctx, { integrationId, syncEnabled }) {
    const existing = await service.integrationSettings(ctx, integrationId);
    if (!existing?.active) {
      return new NotFoundError({
        message: "Failed to load integration settings"
      });
    }

    if (syncEnabled) {
      const unmapped = await getUnmappedRequiredAccounts(ctx.asSystem.pg, {
        companyId: ctx.company.id,
        integration: integrationId
      });
      if (unmapped.error || !unmapped.data) {
        return new InternalError({
          message: "Failed to check the account mapping",
          cause: unmapped.error
        });
      }
      if (unmapped.data.length > 0) {
        return new RuleError({
          message: `Map the remaining ${unmapped.data.length} required account${
            unmapped.data.length === 1 ? "" : "s"
          } before turning on sync`
        });
      }

      // A document whose code has no mapping parks with UNMAPPED_TAX_CODES.
      // Rillet maps no tax codes.
      if (service.TAX_RATE_MAPPING_PROVIDERS.has(integrationId)) {
        // A US QuickBooks company maps sales codes only: it has no purchase tax.
        const directions = await service.getProviderTaxDirections(
          ctx.asSystem.supabase,
          ctx.company.id,
          integrationId
        );
        if (directions.error || !directions.data) {
          return new InternalError({
            message: "Failed to read the provider's tax settings",
            cause: directions.error
          });
        }
        const unmappedTaxCodes = await getUnmappedTaxCodes(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          integration: integrationId,
          directions: directions.data
        });
        if (unmappedTaxCodes.error || !unmappedTaxCodes.data) {
          return new InternalError({
            message: "Failed to check the tax code mapping",
            cause: unmappedTaxCodes.error
          });
        }
        const unmappedTaxCodeCount = new Set(
          unmappedTaxCodes.data.map((code) => code.taxCodeId)
        ).size;
        if (unmappedTaxCodeCount > 0) {
          return new RuleError({
            message: `Map the remaining ${unmappedTaxCodeCount} tax code${
              unmappedTaxCodeCount === 1 ? "" : "s"
            } before turning on sync`
          });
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

/**
 * Set how an accounting integration receives postings.
 *
 * @remarks
 * Manual, Opening Balance and Historical journals never sync. For eligible
 * journals, `sourceTypeConfigs` accepts "<source type>|individual" or
 * "<source type>|daily-summary" (Xero only). Append "|on" or "|off" to change an
 * opt-in journal's state. Otherwise it keeps its stored state. Unlisted
 * types use their default granularity. Receivables, payables, credit memos and supplier credits each go
 * as documents, as journals or not at all. A posting into a locked provider
 * period is parked or redated. Send null for `lockDate` to clear the
 * manual lock date, or omit it to keep the stored date. Provider locks still apply.
 * Keys this form does not own (the weekly reconciliation's) are kept.
 *
 * @mcp
 */
export const updatePostingSync = defineServiceFn({
  input: z.object({
    integrationId: z.string().min(1),
    sourceTypeConfigs: z.array(postingSourceConfig),
    familyAr: z.enum(["documents", "journals", "none"]),
    familyAp: z.enum(["documents", "journals", "none"]),
    familyCreditMemo: z.enum(["documents", "journals", "none"]),
    familySupplierCredit: z.enum(["documents", "journals", "none"]),
    periodLockPolicy: z.enum(["park", "redate"]),
    lockDate: z.string().nullable().optional()
  }),
  permission: Permissions.Settings.Integrations.Edit,
  async run(ctx, input) {
    const existing = await service.integrationSettings(
      ctx,
      input.integrationId
    );
    if (!existing) {
      return new NotFoundError({
        message: "Failed to load integration settings"
      });
    }
    const current = resolvePostingSyncSettings(
      existing.metadata,
      input.integrationId
    );
    const allowDaily = supportsDailyJournalSummaries(input.integrationId);
    const sent = new Map(
      input.sourceTypeConfigs.map((config) => {
        const [sourceType, granularity, state] = config.split("|");
        return [
          sourceType,
          { granularity: granularity as "individual" | "daily-summary", state }
        ] as const;
      })
    );
    const sourceTypes: Record<
      string,
      { enabled: boolean; granularity: "individual" | "daily-summary" }
    > = {};
    for (const sourceType of POSTING_SYNC_SETTINGS_SOURCES) {
      const policy = POSTING_POLICY[sourceType];
      if (policy.representation !== "journal") continue;
      const config = sent.get(sourceType);
      if (!allowDaily && config?.granularity === "daily-summary") {
        return new RuleError({
          message:
            "Only Xero supports daily journal summaries. Select individual journals."
        });
      }
      if (policy.defaultEnabled && config?.state) {
        return new RuleError({
          message: `${sourceType} cannot be turned on or off`
        });
      }
      sourceTypes[sourceType] = {
        enabled:
          policy.defaultEnabled ||
          (config?.state
            ? config.state === "on"
            : current.sourceTypes[sourceType].enabled),
        granularity: config?.granularity ?? policy.defaultGranularity
      };
    }

    // Saving writes the v3 shape: the v2 shim markers (includeManual,
    // consolidation, the legacy sourceTypes array) and the old master
    // `enabled` are dropped, or the schema shim would read the fragment as v2.
    const {
      includeManual: _includeManual,
      consolidation: _consolidation,
      sourceTypes: _legacySourceTypes,
      enabled: _enabled,
      lockDate: storedLockDate,
      ...postingSync
    } = (existing.settings.postingSync as
      | Record<string, unknown>
      | undefined) ?? {};

    // A stored null would invalidate the entire posting settings fragment.
    const lockDate =
      input.lockDate === undefined ? storedLockDate : input.lockDate;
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
            ...(lockDate ? { lockDate } : {})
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
  permission: Permissions.Settings.Integrations.Edit,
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
        return new RuleError({
          message: `Failed to save device mapping: ${
            provider.error ?? `${deviceName} is not a station of this provider`
          }`
        });
      }
    }

    const mapped = await Result.tryPromise({
      try: async () =>
        workCenterId && device
          ? await upsertWorkCenterDevice(ctx.asSystem.pg, {
              companyId: ctx.company.id,
              userId: ctx.auditUserId,
              integration: integrationId,
              externalDeviceId,
              externalSiteId: device.externalSiteId,
              siteTimezone: device.siteTimezone,
              deviceName: device.name,
              workCenterId
            })
          : await deleteWorkCenterDevice(ctx.asSystem.pg, {
              companyId: ctx.company.id,
              userId: ctx.auditUserId,
              integration: integrationId,
              externalDeviceId
            }),
      catch: (error) => error
    });
    if (mapped.isErr()) {
      if (!(mapped.error instanceof EntitlementError)) throw mapped.error;
      return new EntitlementError({
        message: `Failed to save device mapping: ${mapped.error.message}`
      });
    }
    const result: { error: string | null } = mapped.value;
    if (result.error) {
      return new RuleError({
        message: `Failed to save device mapping: ${result.error}`
      });
    }
    return { externalDeviceId, workCenterId: workCenterId ?? null };
  }
});
/**
 * Get the company's centralized accounts payable billing address.
 *
 * @remarks
 * Returns the address that purchasing documents print when the purchasing
 * setting for it is on. Null when none is stored.
 *
 * @mcp read
 */
export const getAccountsPayableBillingAddress = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Settings.Purchasing.View,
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

/**
 * Get the company's centralized accounts receivable billing address.
 *
 * @remarks
 * Returns the address that invoicing documents print when the invoicing
 * setting for it is on. Null when none is stored.
 *
 * @mcp read
 */
export const getAccountsReceivableBillingAddress = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Settings.Invoicing.View,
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

/**
 * List the company's API keys with the permissions each grants.
 *
 * @remarks
 * Changes nothing. Sorted by creation date.
 *
 * @param search - Part of the key's name.
 *
 * @mcp
 */
export const getApiKeys = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Settings.ApiKeys.Edit,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getApiKeys(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the companies the caller belongs to, with their logo URLs.
 *
 * @mcp read
 */
export const getCompanies = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Settings.Companies.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCompanies(ctx.asCaller.supabase, ctx.auditUserId)
    );
  }
});

/**
 * List the companies the caller can enter in the ERP as an employee.
 *
 * @mcp read
 */
export const getEmployeeCompanies = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Settings.Companies.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getEmployeeCompanies(ctx.asCaller.supabase, ctx.auditUserId)
    );
  }
});

/**
 * List the industries a company can choose from.
 *
 * @remarks
 * Active industries in sort order, each with its name, description and icon.
 *
 * @mcp read
 */
export const getIndustries = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Settings.Company.View,
  async run(ctx) {
    return unwrap(ctx, await service.getIndustries(ctx.asCaller.supabase));
  }
});

/**
 * Get the caller's company record, with logo URLs.
 *
 * @mcp read
 */
export const getCompany = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCompany(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get every company-wide setting of the caller's company.
 *
 * @remarks
 * One row with the values the `update*Settings` operations write.
 *
 * @mcp read
 */
export const getCompanySettings = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getCompanySettings(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get the API URL and public key that webhooks call.
 *
 * @mcp read
 */
export const getConfig = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Settings.Webhooks.View,
  async run(ctx) {
    return unwrap(ctx, await service.getConfig(ctx.asCaller.supabase));
  }
});

/**
 * Preview a sequence's current number without advancing it.
 *
 * @remarks
 * Returns the counter's current value, padded to the sequence's size and
 * wrapped in its prefix and suffix, with date tokens filled in on the
 * company's calendar. Compare `getNextSequence`, which advances it.
 *
 * @param table - The sequence's key, such as purchaseOrder or salesOrder. See settings_getSequences.
 *
 * @mcp read
 */
export const getCurrentSequence = defineServiceFn({
  input: z.looseObject({ table: z.string() }),
  permission: Permissions.Settings.Sequences.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCurrentSequence(
        ctx.asCaller.supabase,
        input.table,
        ctx.company.id
      )
    );
  }
});

/**
 * Get one custom field definition.
 *
 * @param id - The custom field. See settings_getCustomFields.
 *
 * @mcp read
 */
export const getCustomField = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Settings.CustomFields.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomField(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Get a table's custom field definitions.
 *
 * @remarks
 * Returns the table with its fields: each field's id, name, data type, list
 * options, tags, whether it is required, and whether it is active.
 *
 * @param table - A table with custom fields, such as part, customer or salesOrder. See settings_getCustomFieldsTables.
 *
 * @mcp read
 */
export const getCustomFields = defineServiceFn({
  input: z.looseObject({ table: z.string() }),
  permission: Permissions.Settings.CustomFields.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCustomFields(
        ctx.asCaller.supabase,
        input.table,
        ctx.company.id
      )
    );
  }
});

/**
 * Create a custom field definition.
 *
 * @remarks
 * Adds a field to every record of one table, last in its order. A list field
 * needs at least one option. A name the table already has is refused.
 *
 * @param name - The field's label.
 * @param table - The table it belongs to, such as customer, supplier, part, purchaseOrder or salesOrder. See settings_getCustomFieldsTables.
 * @param dataTypeId - 1 Yes/No, 2 Date, 3 List, 4 Numeric, 5 Text, 6 User, 7 Customer, 8 Supplier, 9 File, 10 Link.
 * @param listOptions - The choices of a List field.
 * @param tags - Tags that limit the records it shows on.
 * @param required - Whether a record needs a value. Default false.
 *
 * @mcp
 */
export const createCustomField = defineServiceFn({
  input: customFieldInputValidator,
  permission: Permissions.Settings.CustomFields.Create,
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

/**
 * Change a custom field definition.
 *
 * @remarks
 * Its table and data type cannot change, as in the field form. A field left
 * out keeps its value. A List field keeps at least one option. Needs Edit on
 * Custom Fields: the row's security policy asks it of an update.
 *
 * @param id - The custom field. See settings_getCustomField.
 * @param name - The field's label.
 * @param listOptions - The choices of a List field.
 * @param tags - Tags that limit the records it shows on.
 * @param required - Whether a record needs a value.
 *
 * @mcp
 */
export const updateCustomField = defineServiceFn({
  input: z.object({
    id: z.string().min(1),
    name: z.string().trim().min(1, { message: "Name is required" }).optional(),
    listOptions: z.string().min(1).array().optional(),
    tags: z.array(z.string()).optional(),
    required: z.boolean().optional()
  }),
  // The field form's route requires Create; the row's RLS update needs Edit.
  permission: Permissions.Settings.CustomFields.Edit,
  async run(ctx, { id, ...changes }) {
    const stored = await ctx.asCaller.supabase
      .from("customField")
      .select("name, table, dataTypeId, listOptions, tags, required")
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (stored.error) {
      return new InternalError({
        message: "Failed to read the custom field",
        cause: stored.error
      });
    }
    if (!stored.data) {
      return new NotFoundError({
        message: "The custom field could not be found"
      });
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
      return new ValidationError({ message: z.prettifyError(field.error) });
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
      return new NotFoundError({
        message: "The custom field could not be found"
      });
    }
    if (updated.error) {
      return new InternalError({
        message: "Failed to update custom field",
        cause: updated.error
      });
    }
    return { id };
  }
});

/**
 * Delete a custom field definition.
 *
 * @remarks
 * Removes the field with `id`. Refused when no field has that id.
 *
 * @param id - The custom field. See settings_getCustomFields.
 *
 * @mcp destructive
 */
export const deleteCustomField = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: Permissions.Settings.CustomFields.Full,
  async run(ctx, { id }) {
    const deleted = await service.deleteCustomField(
      ctx.asCaller.supabase,
      id,
      ctx.company.id
    );
    if (deleted.error?.code === NOT_APPLIED_CODE) {
      return new NotFoundError({
        message: "The custom field could not be found"
      });
    }
    if (deleted.error) {
      return new InternalError({
        message: "Failed to delete custom field",
        cause: deleted.error
      });
    }
    return { id };
  }
});

/**
 * List the tables that take custom fields, each with its fields.
 *
 * @param search - Part of the table's name.
 *
 * @mcp read
 */
export const getCustomFieldsTables = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Settings.CustomFields.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getCustomFieldsTables(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get one integration the company has set up.
 *
 * @param id - The integration's id.
 *
 * @mcp read
 */
export const getIntegration = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Settings.Integrations.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getIntegration(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Get what a kanban card prints and its label size.
 *
 * @remarks
 * Returns `kanbanOutput` and `kanbanLabelSize` from the inventory settings.
 *
 * @mcp read
 */
export const getKanbanOutputSetting = defineServiceFn({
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

/**
 * Take the next number of a sequence, advancing it.
 *
 * @remarks
 * Consumes the number: the counter goes up by its step and the formatted
 * number is returned, with prefix, suffix and date tokens filled in. Refused
 * when the company has no sequence for `table`. To preview without
 * consuming, use `getCurrentSequence`.
 *
 * @param table - The sequence's key, such as purchaseOrder or salesOrder. See settings_getSequences.
 *
 * @mcp
 */
export const getNextSequence = defineServiceFn({
  input: z.looseObject({ table: z.string() }),
  permission: Permissions.Settings.Sequences.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getNextSequence(
        ctx.asCaller.supabase,
        input.table,
        ctx.company.id
      )
    );
  }
});

/**
 * List the subscription plans.
 *
 * @mcp read
 */
export const getPlans = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(ctx, await service.getPlans(ctx.asCaller.supabase));
  }
});

/**
 * Get one number sequence of the company.
 *
 * @remarks
 * Returns its prefix, suffix, next number, step and size.
 *
 * @param table - The sequence's key, such as purchaseOrder or salesOrder. See settings_getSequences.
 *
 * @mcp read
 */
export const getSequence = defineServiceFn({
  input: z.looseObject({ table: z.string() }),
  permission: Permissions.Settings.Sequences.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSequence(
        ctx.asCaller.supabase,
        input.table,
        ctx.company.id
      )
    );
  }
});

/**
 * List the company's number sequences, sorted by name.
 *
 * @param search - Part of the sequence's name.
 *
 * @mcp read
 */
export const getSequences = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Settings.Sequences.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSequences(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the ids of the sequences for one table.
 *
 * @param table - The sequence's key, such as purchaseOrder or salesOrder. See settings_getSequences.
 *
 * @mcp read
 */
export const getSequencesList = defineServiceFn({
  input: z.looseObject({ table: z.string() }),
  permission: Permissions.Settings.Sequences.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSequencesList(
        ctx.asCaller.supabase,
        input.table,
        ctx.company.id
      )
    );
  }
});

/**
 * List the serial number sequences of items, sorted by item id.
 *
 * @param search - Part of the item's readable id or name.
 *
 * @mcp read
 */
export const getItemSerialSequences = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Settings.SerialNumbers.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getItemSerialSequences(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get one item serial number sequence.
 *
 * @param id - The serial sequence. See settings_getItemSerialSequences.
 *
 * @mcp read
 */
export const getItemSerialSequence = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Settings.SerialNumbers.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemSerialSequence(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Give an item a serial number sequence.
 *
 * @remarks
 * Gives an item its serial number sequence, as Settings → Serial Numbers →
 * New does; numbers are drawn only for serial- or batch-tracked items. A
 * unit's serial number is the prefix, the counter padded to `size` digits,
 * and the suffix.
 *
 * @param next - The last number issued (the form's Current), not the next one: the next unit gets next + step. Send 0 for a new sequence to start at step (1 with a step of 1).
 * @param step - How much the counter goes up per unit.
 * @param size - The counter's digits, zero-padded.
 *
 * @mcp
 */
export const createItemSerialSequence = defineServiceFn({
  input: z.object({
    itemId: z.string().min(1),
    prefix: z.string().optional(),
    suffix: z.string().optional(),
    next: z.number().min(0),
    step: z.number().min(1),
    size: z.number().min(1).max(20),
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
  permission: Permissions.Settings.SerialNumbers.Create,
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

/**
 * Change an item's serial number sequence.
 *
 * @remarks
 * Changes an item's serial number sequence, as its edit form in Settings →
 * Serial Numbers does. Serial numbers already issued keep their values. A
 * sequence stays on its item: an `itemId` other than its own is refused.
 *
 * @param next - The last number issued (the form's Current), not the next one: the next unit gets next + step.
 * @param step - How much the counter goes up per unit.
 * @param size - The counter's digits, zero-padded.
 *
 * @mcp
 */
export const updateItemSerialSequence = defineServiceFn({
  input: z.object({
    id: z.string().min(1).describe("The serial sequence to change."),
    itemId: z.string().min(1),
    prefix: z.string().optional(),
    suffix: z.string().optional(),
    next: z.number().min(0),
    step: z.number().min(1),
    size: z.number().min(1).max(20),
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
  permission: Permissions.Settings.SerialNumbers.Edit,
  async run(ctx, input) {
    const updated = await service.upsertItemSerialSequence(
      ctx.asCaller.supabase,
      { ...input, companyId: ctx.company.id, updatedBy: ctx.auditUserId }
    );
    // The update matches only the sequence's own item: the edit form shows
    // the item read-only.
    if (updated.error?.code === NOT_APPLIED_CODE) {
      return new NotFoundError({
        message:
          "No serial sequence with this id is on this item: a sequence stays on its item."
      });
    }
    const rows = unwrap(ctx, updated);
    if (isServiceError(rows)) return rows;
    return { id: input.id };
  }
});

/**
 * Delete an item's serial number sequence.
 *
 * @remarks
 * Removes the serial sequence with `id`. Refused when no sequence has that
 * id.
 *
 * @param id - The serial sequence. See settings_getItemSerialSequences.
 *
 * @mcp destructive
 */
export const deleteItemSerialSequence = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Settings.SerialNumbers.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteItemSerialSequence(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * List the companies in the caller's company group.
 *
 * @remarks
 * Each row has the company's name, base currency, country, parent company,
 * whether it is an elimination entity, and whether it is active.
 *
 * @mcp read
 */
export const getSubsidiaries = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Settings.Companies.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getSubsidiaries(ctx.asCaller.supabase, ctx.company.groupId)
    );
  }
});

/**
 * Get the caller's company record exactly as stored.
 *
 * @mcp read
 */
export const getSubsidiary = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Settings.Companies.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getSubsidiary(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get the company's purchasing terms and sales terms.
 *
 * @mcp read
 */
export const getTerms = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Settings.DocumentTemplates.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getTerms(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get the company's saved layout row for one document type, or null.
 *
 * @remarks
 * Returns the stored blocks, theme and settings. Null when the company never
 * saved one.
 *
 * @param documentType - The document, such as purchaseOrder, salesOrder, quote or packingSlip.
 *
 * @mcp read
 */
export const getDocumentTemplate = defineServiceFn({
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
        input.documentType
      )
    );
  }
});

/**
 * Get the layout a document type prints with, or null.
 *
 * @remarks
 * Returns the company's saved blocks, theme and settings for the document,
 * ready for its PDF. Null when none is saved, and the document then prints
 * with the built-in layout.
 *
 * @param documentType - The document, such as purchaseOrder, salesOrder, quote or packingSlip.
 *
 * @mcp read
 */
export const getDocumentTemplateConfig = defineServiceFn({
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
  permission: Permissions.Settings.DocumentTemplates.View,
  async run(ctx, input) {
    return await service.getDocumentTemplateConfig(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.documentType
    );
  }
});

/**
 * List the company's shared document sections, sorted by name.
 *
 * @remarks
 * Sections are rich text placed in a document's header, body or footer.
 * Built-in sections that the company never changed are not listed.
 *
 * @mcp read
 */
export const getDocumentSections = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Settings.DocumentTemplates.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getDocumentSections(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Look up document sections by id, keyed by id.
 *
 * @remarks
 * Returns each section's name, placement, content and config. A built-in
 * section comes from the product; a section the company saved under the same
 * id replaces it. Ids that match neither are left out. Changes nothing.
 *
 * @param ids - Section ids.
 *
 * @mcp
 */
export const resolveSections = defineServiceFn({
  input: z.looseObject({ ids: z.array(z.string()) }),
  permission: Permissions.Settings.DocumentTemplates.Edit,
  async run(ctx, input) {
    return await service.resolveSections(
      ctx.asCaller.supabase,
      ctx.company.id,
      payload(ctx, input.ids).build()
    );
  }
});

/**
 * Get one webhook.
 *
 * @param id - The webhook. See settings_getWebhooks.
 *
 * @mcp read
 */
export const getWebhook = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Settings.Webhooks.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getWebhook(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List the company's webhooks, oldest first.
 *
 * @param search - Part of the webhook's name.
 *
 * @mcp read
 */
export const getWebhooks = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Settings.Webhooks.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getWebhooks(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the tables a webhook can watch, with their module.
 *
 * @mcp read
 */
export const getWebhookTables = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(ctx, await service.getWebhookTables(ctx.asCaller.supabase));
  }
});

/**
 * Change a number sequence's prefix, suffix, counter, step or size.
 *
 * @remarks
 * Updates the company's sequence for `table` with the fields sent in
 * `sequence`; a field left out is not changed. `next` is the counter's
 * current value, not the next number issued: the next number is `next` plus
 * `step`. Numbers already issued keep their values.
 *
 * @param table - The sequence's key, such as purchaseOrder or salesOrder. See settings_getSequences.
 * @param sequence - The fields to set: prefix, suffix, next, step and size.
 *
 * @mcp
 */
export const updateSequence = defineServiceFn({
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
  permission: Permissions.Settings.Sequences.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSequence(
        ctx.asCaller.supabase,
        input.table,
        ctx.company.id,
        payload(ctx, input.sequence).forUpdate()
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
  permission: Permissions.Parts.Parts.Edit,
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
      return new InternalError({
        message: "Failed to detach from Onshape",
        cause: removed.error
      });
    }
    if (removed.data.length === 0) {
      return new NotFoundError({
        message: "This item is not linked to Onshape"
      });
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
  permission: Permissions.Settings.Integrations.Edit,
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
  permission: Permissions.Parts.Parts.Edit,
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
  permission: Permissions.Parts.Parts.Full,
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
  permission: Permissions.Parts.Parts.Full,
  run: (ctx, input) => service.pushOnshapeRelease(ctx, input)
});
