// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Constants, type Database } from "@carbon/database";
import { weekNumberings } from "@carbon/database/sequence-tokens";
import { serialNumberTimings } from "@carbon/database/serial-number-timing";
import { stepOrderPolicies } from "@carbon/database/step-order-policy";
import {
  blockSchema,
  DEFAULT_DOCUMENT_SETTINGS,
  documentSectionPlacementSchema,
  documentSettingsSchema,
  documentTemplateTypeSchema,
  sectionConfigSchema,
  themeSchema
} from "@carbon/documents/template";
import { PART_NUMBER_DISPLAYS } from "@carbon/documents/utils";
import { MOUNT_ENTITY_TYPES } from "@carbon/ee/mount";
import { isValidTimeZone } from "@carbon/utils/geo";
import { labelSizes } from "@carbon/utils/labels";
import type { ThemeName } from "@carbon/utils/themes";
import { themeColorValidator } from "@carbon/utils/types";
import { z } from "zod";
import { zfd } from "zod-form-data";
import { plmReleaseControl } from "~/modules/items/items.models";
import { deliveryDateControlTypes } from "~/modules/shared/shared.models";
import { DataType } from "~/modules/shared/types";
import { grantsField } from "~/modules/users/users.models";

export const modulesType = [
  "Accounting",
  // "Documents",
  "Invoicing",
  "Inventory",
  "Items",
  "Production",
  "Purchasing",
  "Quality",
  "Resources",
  "Sales",
  "Users"
] as const;

export const kanbanOutputTypes = ["label", "qrcode", "url"] as const;

/**
 * Mirrors the `kanbanLabelSize` DB enum. `letter` is a sheet of six; the
 * others are thermal label ids in @carbon/utils `labelSizes`.
 */
export const kanbanLabelSizes = ["letter", "label4x2", "label3x2"] as const;

/**
 * Every `invoiceAutomation` value but Manual: the company default and a
 * contract's own mode. Only a rental agreement takes Manual (a CHECK on
 * `companySettings` and `customerContract`), so nothing inherits it.
 */
export const inheritableInvoiceAutomations = [
  "Draft Only",
  "Post",
  "Post and Email",
  "Post and Send via Stripe"
] as const;

export const purchasePriceUpdateTimingTypes = [
  "Purchase Invoice Post",
  "Purchase Order Finalize"
] as const;

/** The connect step's form, posted to `api+/integrations.$id.connect`. */
export const integrationConnectValidator = zfd.formData({
  mode: zfd.text(z.string().optional()),
  environment: zfd.text(z.string().optional()),
  app: zfd.text(z.string().optional()),
  clientId: zfd.text(z.string().optional()),
  clientSecret: zfd.text(z.string().optional()),
  testCompany: zfd.checkbox()
});

export const apiKeyValidator = z.object({
  id: zfd.text(z.string().optional()),
  name: z.string().trim().min(1, { message: "Name is required" }),
  grants: grantsField,
  /** Requests per minute. Saved on a single-tenant deployment only. */
  rateLimit: zfd.numeric(
    z
      .number()
      .int({ message: "Must be a whole number" })
      .min(1, { message: "Must be at least 1" })
      .max(1_000_000, { message: "Must be at most 1,000,000" })
      .optional()
  ),
  expiresAt: zfd.text(
    z
      .string()
      .optional()
      .refine((val) => !val || new Date(val) > new Date(), {
        message: "Expiration date must be in the future"
      })
  )
});

export const integrationConnectionActionValidator = z.discriminatedUnion(
  "intent",
  [
    z.object({
      intent: z.literal("rename"),
      id: z.string().min(1, { message: "No connection was named" }),
      name: z.string().trim().min(1, { message: "A connection needs a name" })
    }),
    z.object({
      intent: z.literal("disconnect"),
      id: z.string().min(1, { message: "No connection was named" })
    })
  ]
);

const ssoDomainRegex = /^[a-z0-9.-]+\.([a-z]{2,}|xn--[a-z0-9-]+)$/;

/**
 * Consumer email providers no company can own. The DNS TXT challenge is the
 * real gate (nobody can publish a record under gmail.com), but refusing these
 * at validation gives an instant, honest error instead of a claim that can
 * never verify. ASCII, lowercase — compared after normalization.
 */
export const PUBLIC_EMAIL_DOMAINS = [
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "gmx.com",
  "gmx.net",
  "mail.com",
  "zoho.com",
  "yandex.com",
  "qq.com",
  "163.com",
  "126.com"
] as const;

/**
 * SAML SSO connection form. The IdP metadata comes in as EITHER a metadata URL
 * or raw metadata XML (exactly one — GoTrue takes one or the other). Email
 * domains are managed separately per-domain with a DNS ownership challenge
 * (ssoDomainValidator), not on this form.
 */
export const ssoConnectionValidator = z
  .object({
    metadataUrl: zfd.text(
      z.string().url({ message: "Must be a valid URL" }).optional()
    ),
    metadataXml: zfd.text(z.string().optional())
  })
  .refine(
    (input) => Boolean(input.metadataUrl) !== Boolean(input.metadataXml),
    {
      message: "Provide either a metadata URL or metadata XML (exactly one)",
      path: ["metadataUrl"]
    }
  );

/**
 * A single SSO email domain claim. Lowercased ASCII hostname (enter
 * internationalized domains in punycode `xn--` form); public email providers
 * are refused outright.
 */
export const ssoDomainValidator = z.object({
  domain: zfd
    .text(z.string().min(1, { message: "Domain is required" }))
    .transform((value) => value.trim().toLowerCase())
    .refine((domain) => ssoDomainRegex.test(domain) && !domain.includes("@"), {
      message: "Must be a valid hostname like example.com (no @ or spaces)"
    })
    .refine(
      (domain) =>
        !PUBLIC_EMAIL_DOMAINS.includes(
          domain as (typeof PUBLIC_EMAIL_DOMAINS)[number]
        ),
      {
        message:
          "Public email providers cannot be registered for single sign-on"
      }
    )
});

const companyAddress = {
  name: z.string().trim().min(1, { message: "Name is required" }),
  addressLine1: z.string().min(1, { message: "Address is required" }),
  addressLine2: zfd.text(z.string().optional()),
  city: z.string().min(1, { message: "City is required" }),
  stateProvince: zfd.text(z.string().optional()),
  postalCode: z.string().min(1, { message: "Postal Code is required" }),
  countryCode: z.string().min(1, { message: "Country is required" }),
  baseCurrencyCode: zfd.text(z.string()),
  timezone: z
    .string()
    .min(1, { message: "Timezone is required" })
    .refine(isValidTimeZone, { message: "Invalid timezone" }),
  website: zfd.text(z.string().optional())
};

const company = {
  ...companyAddress,
  taxId: zfd.text(z.string().optional()),
  phone: zfd.text(z.string().optional()),
  fax: zfd.text(z.string().optional()),
  email: zfd.text(z.string().optional()),
  vatNumber: zfd.text(z.string().optional()),
  eori: zfd.text(z.string().optional()),
  registrationNumber: zfd.text(z.string().optional())
};

export const companyValidator = z.object(company);

/**
 * Why a base currency change is refused: the reason codes of SQL
 * `base_currency_change_blockers`, in its order.
 */
export const baseCurrencyChangeBlockers = [
  "ledger-has-amounts",
  "has-documents",
  "has-stock-or-costs",
  "has-fixed-assets",
  "group-has-data",
  "accounting-integration"
] as const;

export type BaseCurrencyChangeBlocker =
  (typeof baseCurrencyChangeBlockers)[number];

/**
 * A base currency change moves the customers, suppliers, supplier parts and
 * bank accounts set to the old base onto the new one, unless this is on.
 */
export const companyDetailsValidator = companyValidator.extend({
  // Omitted when the form could not read the current base: the save keeps it.
  baseCurrencyCode: zfd.text(z.string().optional()),
  keepRecordCurrencies: zfd.checkbox()
});

/**
 * The onboarding company step collects only the address; the industry choice
 * comes from the dedicated industry step that follows.
 */
export const addressValidator = z.object({
  ...companyAddress,
  next: z.string().min(1, { message: "Next is required" })
});

/**
 * Onboarding-only: the industry fields live on the company row but are not part
 * of the general company validator (kept off the settings forms).
 */
export const onboardingCompanyValidator = z.object({
  ...company,
  industryId: zfd.text(z.string().optional()),
  customIndustryDescription: z.string().optional(),
  next: z.string().min(1, { message: "Next is required" })
});

/** A list field needs at least one option, and no empty one. */
const listFieldHasOptions = (input: {
  dataTypeId: number;
  listOptions?: string[];
}) =>
  input.dataTypeId !== DataType.List ||
  (input.listOptions !== undefined &&
    input.listOptions.length > 0 &&
    input.listOptions.every((option) => option.length > 0));

const listFieldOptionsIssue = {
  message: "A list field needs at least one option",
  path: ["listOptions"]
};

export const customFieldValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    name: z.string().trim().min(1, { message: "Name is required" }),
    table: z.string().min(1, { message: "Table is required" }),
    dataTypeId: zfd.numeric(
      z.number().min(1, { message: "Data type is required" })
    ),
    listOptions: z.string().min(1).array().optional(),
    tags: z.array(z.string()).optional(),
    required: zfd.checkbox()
  })
  .refine(listFieldHasOptions, listFieldOptionsIssue);

/** A custom field definition as the API creates it: the form's fields, as JSON. */
export const customFieldInputValidator = z
  .object({
    name: z.string().trim().min(1, { message: "Name is required" }),
    table: z.string().min(1, { message: "Table is required" }),
    dataTypeId: z.number().int().min(1, { message: "Data type is required" }),
    listOptions: z.string().min(1).array().optional(),
    tags: z.array(z.string()).optional(),
    required: z.boolean().optional()
  })
  .refine(listFieldHasOptions, listFieldOptionsIssue);

export const digitalQuoteValidator = z.object({
  digitalQuoteEnabled: zfd.checkbox(),
  digitalQuoteNotificationGroup: z
    .array(z.string().min(1, { message: "Invalid selection" }))
    .optional(),
  digitalQuoteIncludesPurchaseOrders: zfd.checkbox()
});

/**
 * A settings switch's form: `intent` names the switch and `enabled` is
 * "true" or "false". Parses to the one field it saves, `{ [field]: boolean }`.
 */
export function settingsToggle<
  const Intent extends string,
  const Field extends string
>(intent: Intent, field: Field) {
  return z
    .object({ intent: z.literal(intent), enabled: z.string().optional() })
    .transform(
      ({ enabled }) =>
        ({ [field]: enabled === "true" }) as { [K in Field]: boolean }
    );
}

export const jobCompletedValidator = z.object({
  inventoryJobCompletedNotificationGroup: z.array(z.string()).optional(),
  salesJobCompletedNotificationGroup: z.array(z.string()).optional()
});

export const invoiceAutomationValidator = z.object({
  invoiceAutomation: z.enum(inheritableInvoiceAutomations)
});

/** The company's service labor rates: cost per hour and default bill rate. */
export const serviceSettingsValidator = z.object({
  serviceLaborCostRate: zfd.numeric(z.number().min(0).optional()),
  serviceLaborBillRate: zfd.numeric(z.number().min(0).optional())
});

export const mrpScheduleTypes = ["Every 3 Hours", "Daily"] as const;

export const weekStartDays = Constants.public.Enums.weekStartDay;

export const planningWeekStartDayValidator = z.object({
  planningWeekStartDay: z.enum(weekStartDays)
});

/**
 * "Every 3 Hours" is the default cadence and ignores the time; "Daily" runs
 * once a day at `mrpRunTime` on the company's own clock. The form offers whole
 * hours, but the column (and the MCP tool) take any time — the cron checks
 * every 15 minutes — so the field is the stored "HH:MM[:SS]" string, and a
 * time like 14:30 saves back unchanged instead of being cut to 14:00.
 */
export const mrpScheduleValidator = z
  .object({
    mrpSchedule: z.enum(mrpScheduleTypes),
    mrpRunTime: zfd.text(
      z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, {
          message: "Choose a time"
        })
        .optional()
    )
  })
  .refine(
    (data) => data.mrpSchedule !== "Daily" || data.mrpRunTime !== undefined,
    { message: "Time is required", path: ["mrpRunTime"] }
  );

export const kanbanOutputValidator = z.object({
  kanbanOutput: z.enum(kanbanOutputTypes),
  // Only on the form while the output is a label.
  kanbanLabelSize: z.enum(kanbanLabelSizes).optional()
});

export const plmReleaseControlValidator = z.object({
  plmReleaseControl: z.enum(plmReleaseControl)
});

export const purchasePriceUpdateTimingValidator = z.object({
  purchasePriceUpdateTiming: z.enum(purchasePriceUpdateTimingTypes)
});

export const calculatedShelfLifeInputScopes = [
  "AllInputs",
  "ManagedInputsOnly"
] as const;

export const expiredEntityPolicies = [
  "Warn",
  "Block",
  "BlockWithOverride"
] as const;

/**
 * Government Contracting 5a: the switch on Settings → Projects turns DCAA
 * on, and Settings → Time holds its rules.
 */
export const timekeepingControlsModes = [
  "Standard",
  "DCAA"
] as const satisfies readonly Database["public"]["Enums"]["timekeepingControls"][];

export const timesheetTimecardChecks = ["Off", "Warn", "Block"] as const;

/** DCAA is refused without both texts, so turning it on asks for them. */
export const certificationTextsValidator = z.object({
  certificationTextExempt: zfd.text(
    z
      .string({
        error: "DCAA mode needs the certification text for exempt staff"
      })
      .trim()
      .min(1, {
        message: "DCAA mode needs the certification text for exempt staff"
      })
  ),
  certificationTextNonExempt: zfd.text(
    z
      .string({
        error: "DCAA mode needs the certification text for non-exempt staff"
      })
      .trim()
      .min(1, {
        message: "DCAA mode needs the certification text for non-exempt staff"
      })
  )
});

/** Settings → Time's DCAA rules, shown only while DCAA is on. */
export const timekeepingSettingsValidator =
  certificationTextsValidator.safeExtend({
    timesheetEntryWindowDays: zfd.numeric(
      z.number().int().min(0, { message: "The window cannot be negative" })
    ),
    timesheetTimecardCheck: z.enum(timesheetTimecardChecks, {
      error: "The timecard check is required"
    }),
    standardWeeklyHours: zfd.numeric(
      z.number().gt(0, { message: "Weekly hours must be greater than 0" })
    )
  });

/** Planning settings (MRP suggestions). Whole days / whole weekly buckets. */
export const rescheduleToleranceValidator = z.object({
  days: zfd.numeric(z.number().int().min(0).max(365))
});

/**
 * Empty clears the default: items without their own horizon then have no fence.
 */
export const deliveryDateCheckSettingsValidator = z.object({
  deliveryDateControl: z.enum(deliveryDateControlTypes)
});

/** Which part numbers new document lines print, by default for the company. */
export const supplierPartNumberDisplaySettingsValidator = z.object({
  supplierPartNumberDisplay: z.enum(PART_NUMBER_DISPLAYS)
});

export const customerPartNumberDisplaySettingsValidator = z.object({
  customerPartNumberDisplay: z.enum(PART_NUMBER_DISPLAYS)
});

export const planningHorizonValidator = z.object({
  days: zfd.numeric(z.number().int().min(0).max(3650).optional())
});

export const forecastConsumptionValidator = z.object({
  backwardPeriods: zfd.numeric(z.number().int().min(0).max(52)),
  forwardPeriods: zfd.numeric(z.number().int().min(0).max(52))
});

/**
 * Every shelf-life knob lives inside the companySettings.inventoryShelfLife
 * JSONB blob. The validator below reads/writes that single object so the
 * settings form can submit one cohesive structure.
 */
export const shelfLifeSettingsValidator = z.object({
  // Empty input -> undefined -> persisted as null in JSONB, which disables
  // expiry badges company-wide. Any value 0..365 drives the amber
  // "expiring soon" badge plus the red "expired" badge.
  nearExpiryWarningDays: zfd.numeric(
    z.number().int().min(0).max(365).optional()
  ),
  // Seed value for the "Shelf-life (days)" input when a new item is first
  // configured for Fixed Duration. Defaults to 7.
  defaultShelfLifeDays: zfd.numeric(
    z.number().int().min(1).max(3650).default(7)
  ),
  // Calculated-mode MIN expiry scope. 'AllInputs' = MIN over every input
  // carrying an expiry (food/perishable default). 'ManagedInputsOnly' =
  // only inputs whose own item has a Fixed Duration / Calculated policy
  // (excludes supplier-set Set-on-Receipt expiries).
  calculatedInputScope: z
    .enum(calculatedShelfLifeInputScopes)
    .default("AllInputs"),
  // What happens when an operator tries to consume an expired tracked
  // entity. 'Warn' lets it through with a banner; 'Block' rejects;
  // 'BlockWithOverride' rejects unless the caller has inventory:update
  // and supplies an override reason that gets audit-logged.
  expiredEntityPolicy: z.enum(expiredEntityPolicies).default("Block")
});

/**
 * What happens when an operator presses Finish on a picking list that still has
 * unpicked material. 'warn' surfaces the shortfall but lets them acknowledge &
 * continue (the list is flagged Partial); 'error' blocks completion until every
 * line is picked or marked Short. Mirrors the storage-rule severity shape.
 */
export const incompletePickingListPolicies = ["warn", "error"] as const;
export type IncompletePickingListPolicy =
  (typeof incompletePickingListPolicies)[number];

export const incompletePickingListPolicyValidator = z.object({
  incompletePickingListPolicy: z
    .enum(incompletePickingListPolicies)
    .default("warn")
});

/**
 * When un-consumed picked material flushes back from the work-center lineside
 * bin to the warehouse. 'job' (default) returns the remainder when the whole
 * job completes; 'operation' returns each operation's remainder as soon as that
 * operation is Done (holding back what completion-time backflush still needs).
 */
export const returnPickedMaterialTimings = ["job", "operation"] as const;
export type ReturnPickedMaterialTiming =
  (typeof returnPickedMaterialTimings)[number];

export const returnPickedMaterialTimingValidator = z.object({
  returnPickedMaterialTiming: z.enum(returnPickedMaterialTimings).default("job")
});

// When a produced unit's serial number is drawn from the item's serial sequence.
// 'jobCreation' (default) reserves one number per unit as soon as the job exists;
// 'jobRelease' when the job is released to the shop floor; 'production' waits
// until the unit is first touched on the floor — its first production event,
// its first operation completion, its scrap, or its receipt. The company's
// choice is the default; an item's serial sequence can override it.
export {
  type SerialNumberTiming,
  serialNumberTimings
} from "@carbon/database/serial-number-timing";

export const serialNumberTimingValidator = z.object({
  serialNumberTiming: z.enum(serialNumberTimings).default("jobCreation")
});

export {
  asStepOrderPolicy,
  type StepOrderPolicy,
  stepOrderPolicies
} from "@carbon/database/step-order-policy";

export const stepOrderPolicyValidator = z.object({
  stepOrderPolicy: z.enum(stepOrderPolicies).default("Off")
});

export {
  type WeekNumbering,
  weekNumberings
} from "@carbon/database/sequence-tokens";

export const sequenceWeekNumberingValidator = z.object({
  sequenceWeekNumbering: z.enum(weekNumberings).default("iso")
});

/** One sandbox allowlist entry: an exact address or `@domain`. */
const sandboxRecipient = z
  .string()
  .trim()
  .toLowerCase()
  .refine(
    (entry) =>
      /^@[^@\s]+\.[^@\s]+$/.test(entry) ||
      z.string().email().safeParse(entry).success,
    { message: "Enter an email address or an @domain" }
  );

export const sandboxRecipientsValidator = z.object({
  sandboxRecipients: z.array(sandboxRecipient).max(50).optional()
});

export const updateLeadTimesOnReceiptValidator = z.object({
  updateLeadTimesOnReceipt: zfd.checkbox()
});

export const materialIdsValidator = z.object({
  materialGeneratedIds: zfd.checkbox()
});

export const materialUnitsValidator = z.object({
  useMetric: zfd.checkbox()
});

export {
  printerRouteValidator,
  updateAssignmentValidator
} from "@carbon/printing";

export const productLabelSizeValidator = z.object({
  productLabelSize: z.enum(
    labelSizes.map((size) => size.id) as [string, ...string[]],
    {
      message: "Product label size is required"
    }
  )
});

export const invoiceNotificationValidator = z.object({
  invoiceNotificationGroup: z
    .array(z.string().min(1, { message: "Invalid selection" }))
    .optional()
});

export const rfqReadyValidator = z.object({
  rfqReadyNotificationGroup: z
    .array(z.string().min(1, { message: "Invalid selection" }))
    .optional()
});

export const salesRuleNotificationValidator = z.object({
  salesRuleNotificationGroup: z
    .array(z.string().min(1, { message: "Invalid selection" }))
    .optional()
});

export const suggestionNotificationValidator = z.object({
  suggestionNotificationGroup: z
    .array(z.string().min(1, { message: "Invalid selection" }))
    .optional()
});

export const maintenanceDispatchNotificationValidator = z.object({
  maintenanceDispatchNotificationGroup: z
    .array(z.string().min(1, { message: "Invalid selection" }))
    .optional(),
  qualityDispatchNotificationGroup: z
    .array(z.string().min(1, { message: "Invalid selection" }))
    .optional(),
  operationsDispatchNotificationGroup: z
    .array(z.string().min(1, { message: "Invalid selection" }))
    .optional(),
  otherDispatchNotificationGroup: z
    .array(z.string().min(1, { message: "Invalid selection" }))
    .optional()
});

export const supplierQuoteNotificationValidator = z.object({
  supplierQuoteNotificationGroup: z
    .array(z.string().min(1, { message: "Invalid selection" }))
    .optional()
});

export const accountsPayableEmailValidator = z.object({
  accountsPayableEmail: zfd.text(z.string().email().optional())
});

export const defaultSupplierCcValidator = z.object({
  defaultSupplierCc: z.array(z.string().email()).optional()
});

export const accountsReceivableEmailValidator = z.object({
  accountsReceivableEmail: zfd.text(z.string().email().optional())
});

export const defaultCustomerCcValidator = z.object({
  defaultCustomerCc: z.array(z.string().email()).optional(),
  defaultInvoiceBcc: z.array(z.string().email()).optional()
});

export const subsidiaryValidator = z.object({
  ...company,
  id: zfd.text(z.string().optional()),
  parentCompanyId: zfd.text(z.string().optional())
});

export const sequenceValidator = z.object({
  table: z.string().min(1, { message: "Table is required" }),
  prefix: zfd.text(z.string().optional()),
  suffix: zfd.text(z.string().optional()),
  next: zfd.numeric(z.number().min(0)),
  step: zfd.numeric(z.number().min(1)),
  size: zfd.numeric(z.number().min(1).max(20))
});

export const itemSerialSequenceValidator = z.object({
  id: zfd.text(z.string().optional()),
  itemId: z.string().min(1, { message: "Item is required" }),
  prefix: zfd.text(z.string().optional()),
  suffix: zfd.text(z.string().optional()),
  next: zfd.numeric(z.number().min(0)),
  step: zfd.numeric(z.number().min(1)),
  size: zfd.numeric(z.number().min(1).max(20)),
  // Empty follows the company's serial number timing.
  serialNumberTiming: zfd.text(z.enum(serialNumberTimings).optional()),
  printLabelOnCompletion: zfd.checkbox()
});

export type Theme = ThemeName;

export const themeValidator = themeColorValidator.extend({
  next: zfd.text(z.string().optional())
});

export const webhookValidator = z
  .object({
    id: zfd.text(z.string().optional()),
    name: z.string().trim().min(1, { message: "Name is required" }),
    table: z.string().min(1, { message: "Table is required" }),
    url: z
      .string()
      .url({ message: "Must be a valid URL" })
      .refine((url) => /^https?:\/\//i.test(url), {
        message: "Must be an http or https URL"
      }),
    onInsert: zfd.checkbox(),
    onUpdate: zfd.checkbox(),
    onDelete: zfd.checkbox(),
    active: zfd.checkbox()
  })
  .refine(
    (input) => {
      if (input.onInsert || input.onUpdate || input.onDelete) return true;
      return false;
    },
    {
      message: "At least one action is required",
      path: ["onDelete"]
    }
  );

export const consoleSettingsValidator = z.object({
  consoleEnabled: zfd.checkbox()
});

/**
 * Retry / Skip / Re-send actions on accounting sync operations. `ids` is a
 * repeated form field (one entry per selected operation) so bulk retry can
 * submit many operations in one POST. The only user-driven target statuses
 * are "Pending" (retry / re-send) and "Skipped" — the service's transition
 * guard re-validates against the row's current status.
 */
export const syncOperationTransitionValidator = z.object({
  intent: z.literal("transition-sync-operation"),
  ids: zfd.repeatable(
    z.array(z.string().min(1)).min(1, { message: "No operations selected" })
  ),
  to: z.enum(["Pending", "Skipped"])
});

/** Create a record again in QuickBooks after it was deleted there. */
export const recreateSyncedRecordValidator = z.object({
  intent: z.literal("recreate-synced-record"),
  id: z.string().min(1)
});

export const workCenterDeviceUpsertValidator = z.object({
  intent: z.literal("upsert-work-center-device"),
  externalDeviceId: z.string().min(1, { message: "Device is required" }),
  deviceName: z.string().min(1, { message: "Device name is required" }),
  externalSiteId: zfd.text(z.string().optional()),
  siteTimezone: zfd.text(z.string().optional()),
  workCenterId: zfd.text(z.string().optional())
});

/**
 * One account mapping (Carbon account.id → provider account id).
 * externalCode / externalName are captured from the selected provider
 * account — the journal syncer resolves provider account codes from the
 * mapping's stored externalCode, so the code must be persisted.
 */
export const accountMappingEntrySchema = z.object({
  accountId: z.string().min(1),
  externalId: z.string().min(1),
  externalCode: z.string().optional(),
  externalName: z.string().optional()
});

/**
 * A cleared account mapping, named by the provider account it was read as: a
 * mapping changed since is not cleared.
 */
export const accountMappingRefSchema = z.object({
  accountId: z.string().min(1),
  externalId: z.string().min(1)
});

/**
 * A save from the Account Mapping tab changes at least one account, and never
 * both maps and clears the same one.
 */
export function accountMappingChangesRefinement(
  value: { mappings: { accountId: string }[]; clear: { accountId: string }[] },
  ctx: z.RefinementCtx
) {
  if (value.mappings.length === 0 && value.clear.length === 0) {
    ctx.addIssue({
      code: "custom",
      message: "No account mappings to save",
      path: ["mappings"]
    });
    return;
  }
  const cleared = new Set(value.clear.map((entry) => entry.accountId));
  if (value.mappings.some((mapping) => cleared.has(mapping.accountId))) {
    ctx.addIssue({
      code: "custom",
      message: "An account cannot be mapped and cleared in the same save",
      path: ["clear"]
    });
  }
}

/**
 * Save from the Account Mapping tab, and confirm-all from match-by-code and
 * AI suggest. `mappings` is a repeated form field (per the sync-operation
 * `ids` precedent) — each entry a JSON-encoded account → provider account
 * pair. `clear` names each account whose mapping the tab cleared, with the
 * provider account it was read as, in the same encoding.
 */
export const accountMappingBulkUpsertValidator = z
  .object({
    intent: z.literal("bulk-upsert-account-mappings"),
    mappings: zfd.repeatable(
      z.array(
        z
          .string()
          .transform((value, ctx) => {
            try {
              return JSON.parse(value);
            } catch {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: "Invalid account mapping payload"
              });
              return z.NEVER;
            }
          })
          .pipe(accountMappingEntrySchema)
      )
    ),
    clear: zfd.repeatable(
      z.array(
        z
          .string()
          .transform((value, ctx) => {
            try {
              return JSON.parse(value);
            } catch {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: "Invalid account mapping payload"
              });
              return z.NEVER;
            }
          })
          .pipe(accountMappingRefSchema)
      )
    )
  })
  .superRefine(accountMappingChangesRefinement);

/**
 * "Suggest with AI" from the Account Mapping tab. The unmapped Carbon
 * accounts and the provider chart already sit in the loaded tab data, so
 * the client ships them back as two JSON-encoded hidden fields instead of
 * the action re-fetching the provider chart. The AI step only proposes
 * matches (nothing is written) — proposals are confirmed through the same
 * `bulk-upsert-account-mappings` path.
 */
const jsonArrayField = <T extends z.ZodTypeAny>(element: T) =>
  z.string().transform((value, ctx) => {
    try {
      const parsed = JSON.parse(value);
      const result = z.array(element).safeParse(parsed);
      if (!result.success) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Invalid account list payload"
        });
        return z.NEVER;
      }
      return result.data;
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid account list payload"
      });
      return z.NEVER;
    }
  });

export const accountMappingAiSuggestValidator = z.object({
  intent: z.literal("ai-suggest-account-mappings"),
  accounts: jsonArrayField(
    z.object({
      id: z.string().min(1),
      number: z.string().nullable(),
      name: z.string()
    })
  ),
  providerAccounts: jsonArrayField(
    z.object({
      id: z.string().min(1),
      code: z.string().nullable().optional(),
      name: z.string().nullable().optional()
    })
  )
});

/**
 * Posting-sync settings persisted (deep-merged) at
 * companyIntegration.metadata.settings.postingSync in the v3 shape. Field
 * semantics mirror @carbon/ee/accounting's PostingSyncSettingsSchema:
 * posting sync has no master enable; `sourceTypeConfigs` is a repeated hidden
 * field of "<sourceType>|<granularity>" carrying each journal-represented
 * type that can sync, with "|on" or "|off" after it for a type the company
 * turns on itself (`defaultEnabled: false` in POSTING_POLICY);
 * `familyAr`/`familyAp` are the
 * AR/AP representation modes ("journals" is schema-valid but UI-gated until
 * the spec's Phase 4 ships).
 */
export const postingSyncSettingsValidator = z.object({
  intent: z.literal("update-posting-settings"),
  sourceTypeConfigs: zfd.repeatable(
    z.array(
      z
        .string()
        .regex(
          /^[^|]+\|(individual|daily-summary)(\|(on|off))?$/,
          "Malformed source-type config"
        )
    )
  ),
  familyAr: z.enum(["documents", "journals", "none"]),
  familyAp: z.enum(["documents", "journals", "none"]),
  familyCreditMemo: z.enum(["documents", "journals", "none"]),
  familySupplierCredit: z.enum(["documents", "journals", "none"]),
  periodLockPolicy: z.enum(["park", "redate"]),
  lockDate: zfd.text(z.iso.date().optional()),
  syncFromDate: zfd.text(z.iso.date().optional()),
  paymentDetail: zfd.checkbox(),
  keepPartyNames: zfd.checkbox(),
  matchPartiesByEmail: zfd.checkbox(),
  debitMemos: zfd.checkbox()
});

/**
 * Starts an accounting integration fresh with the ledger company it is now
 * connected to (the banner in the integration drawer header).
 */
export const resetIntegrationLinksValidator = z.object({
  intent: z.literal("reset-integration-links")
});

/**
 * Turns an accounting integration's sync on or off (the switch in the
 * integration drawer header). The action refuses "on" while any required
 * account is unmapped.
 */
export const syncEnabledValidator = z.object({
  intent: z.literal("update-sync-enabled"),
  syncEnabled: z.enum(["true", "false"]).transform((value) => value === "true")
});

/** Turns Send NCs to Mount on or off; the switch saves as soon as it flips. */
export const mountNcSyncValidator = z.object({
  intent: z.literal("update-mount-nc-sync"),
  ncSync: z.enum(["true", "false"]).transform((value) => value === "true")
});

/**
 * Turns Mount push on change on or off for one entity type (the switch beside
 * its Push action in the integration drawer).
 */
export const mountPushOnChangeValidator = z.object({
  intent: z.literal("update-mount-push-on-change"),
  entityType: z.enum(MOUNT_ENTITY_TYPES),
  pushOnChange: z.enum(["true", "false"]).transform((value) => value === "true")
});

/**
 * Saves the dimension-slot configuration (Dimensions tab): which Carbon
 * dimensions ride along on pushed journals and which provider analytics
 * target each one maps to. `slots` is a repeated JSON-encoded hidden field
 * (per the bulk account-mapping precedent); zero slots is a valid save
 * (dimension sync off). The action re-validates the slots against the
 * provider's declared targets via validateDimensionSlots before writing.
 */
export const dimensionSlotEntrySchema = z.object({
  dimensionId: z.string().min(1),
  target: z.string().min(1),
  autoCreate: z.boolean().optional()
});

export const dimensionSlotsUpdateValidator = z.object({
  intent: z.literal("update-dimension-slots"),
  onUnmappedDimensionValue: z.enum(["warn", "drop"]),
  slots: zfd.repeatable(
    z.array(
      z
        .string()
        .transform((value, ctx) => {
          try {
            return JSON.parse(value);
          } catch {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: "Invalid dimension slot payload"
            });
            return z.NEVER;
          }
        })
        .pipe(dimensionSlotEntrySchema)
    )
  )
});

/**
 * Saves one dimension-value mapping row (Carbon `<dimensionId>:<valueId>`
 * → provider option id) from the Dimensions tab. externalName is display
 * metadata captured from the selected provider option, mirroring the
 * account-mapping upsert. `loadedExternalId` is the value the row loaded
 * with: emptying it clears that mapping, and a row as it loaded saves nothing.
 */
export const dimensionValueMappingUpsertValidator = z
  .object({
    intent: z.literal("upsert-dimension-value-mapping"),
    dimensionId: z.string().min(1, { message: "Dimension is required" }),
    valueId: z.string().min(1, { message: "Value is required" }),
    externalId: zfd.text(z.string().optional()),
    externalName: zfd.text(z.string().optional()),
    loadedExternalId: zfd.text(z.string().optional())
  })
  .superRefine((row, ctx) => {
    if (row.externalId !== row.loadedExternalId) return;
    ctx.addIssue({
      code: "custom",
      message: row.loadedExternalId
        ? "No change to save"
        : "Provider value is required",
      path: ["externalId"]
    });
  });

/** A dimension value mapping to clear, with the provider value it was read as. */
export const dimensionValueRefSchema = z.object({
  dimensionId: z.string().min(1),
  valueId: z.string().min(1),
  externalId: z.string().min(1)
});

/** A save of dimension value mappings sets or clears at least one, never both for one value. */
export function dimensionValueMappingChangesRefinement(
  value: {
    mappings: { dimensionId: string; valueId: string }[];
    clear: { dimensionId: string; valueId: string }[];
  },
  ctx: z.RefinementCtx
) {
  if (value.mappings.length === 0 && value.clear.length === 0) {
    ctx.addIssue({
      code: "custom",
      message: "No dimension value mappings to save",
      path: ["mappings"]
    });
    return;
  }
  const cleared = new Set(
    value.clear.map((ref) => `${ref.dimensionId}:${ref.valueId}`)
  );
  if (
    value.mappings.some((m) => cleared.has(`${m.dimensionId}:${m.valueId}`))
  ) {
    ctx.addIssue({
      code: "custom",
      message:
        "A dimension value cannot be mapped and cleared in the same save",
      path: ["clear"]
    });
  }
}

export const dimensionValueMappingEntrySchema = z.object({
  dimensionId: z.string().min(1),
  valueId: z.string().min(1),
  externalId: z.string().min(1),
  externalName: z.string().optional()
});

/**
 * Confirm-all from the match-by-name drawer. `mappings` is a repeated
 * JSON-encoded form field — the same shape/precedent as
 * accountMappingBulkUpsertValidator.
 */
export const dimensionValueMappingBulkUpsertValidator = z.object({
  intent: z.literal("bulk-upsert-dimension-value-mappings"),
  mappings: zfd.repeatable(
    z
      .array(
        z
          .string()
          .transform((value, ctx) => {
            try {
              return JSON.parse(value);
            } catch {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: "Invalid dimension value mapping payload"
              });
              return z.NEVER;
            }
          })
          .pipe(dimensionValueMappingEntrySchema)
      )
      .min(1, { message: "No dimension value mappings to save" })
  )
});

/**
 * Saves one tax code's provider rates from the Tax Rates tab: a sales rate,
 * a purchase rate, or both. `taxCodeId` may be the "no tax code" fallback
 * row. The server reads each rate's name and percentage from the provider.
 * The `*LoadedExternalId` fields are the rates the row loaded with: emptying
 * one clears that mapping, and a rate as it loaded is not saved again.
 */
export const taxCodeMappingUpsertValidator = z
  .object({
    intent: z.literal("upsert-tax-code-mapping"),
    taxCodeId: z.string().min(1, { message: "Tax code is required" }),
    salesExternalId: zfd.text(z.string().optional()),
    purchaseExternalId: zfd.text(z.string().optional()),
    salesLoadedExternalId: zfd.text(z.string().optional()),
    purchaseLoadedExternalId: zfd.text(z.string().optional())
  })
  .superRefine((row, ctx) => {
    if (
      row.salesExternalId !== row.salesLoadedExternalId ||
      row.purchaseExternalId !== row.purchaseLoadedExternalId
    ) {
      return;
    }
    ctx.addIssue({
      code: "custom",
      message:
        row.salesLoadedExternalId || row.purchaseLoadedExternalId
          ? "No change to save"
          : "Select a sales or purchase rate",
      path: ["salesExternalId"]
    });
  });

export const taxCodeMappingEntrySchema = z.object({
  taxCodeId: z.string().min(1),
  direction: z.enum(["sales", "purchase"]),
  externalId: z.string().min(1)
});

/** A tax code mapping to clear, with the provider rate it was read as. */
export const taxCodeMappingRefSchema = z.object({
  taxCodeId: z.string().min(1),
  direction: z.enum(["sales", "purchase"]),
  externalId: z.string().min(1)
});

/** A save of tax code mappings sets or clears at least one, never both for one code and direction. */
export function taxCodeMappingChangesRefinement(
  value: {
    mappings: { taxCodeId: string; direction: string }[];
    clear: { taxCodeId: string; direction: string }[];
  },
  ctx: z.RefinementCtx
) {
  if (value.mappings.length === 0 && value.clear.length === 0) {
    ctx.addIssue({
      code: "custom",
      message: "No tax code mappings to save",
      path: ["mappings"]
    });
    return;
  }
  const cleared = new Set(
    value.clear.map((ref) => `${ref.taxCodeId}:${ref.direction}`)
  );
  if (
    value.mappings.some((m) => cleared.has(`${m.taxCodeId}:${m.direction}`))
  ) {
    ctx.addIssue({
      code: "custom",
      message: "A tax code rate cannot be mapped and cleared in the same save",
      path: ["clear"]
    });
  }
}

/**
 * Confirm-all from the match-by-rate drawer. `mappings` is a repeated
 * JSON-encoded form field, as in dimensionValueMappingBulkUpsertValidator.
 */
export const taxCodeMappingBulkUpsertValidator = z.object({
  intent: z.literal("bulk-upsert-tax-code-mappings"),
  mappings: zfd.repeatable(
    z
      .array(
        z
          .string()
          .transform((value, ctx) => {
            try {
              return JSON.parse(value);
            } catch {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: "Invalid tax code mapping payload"
              });
              return z.NEVER;
            }
          })
          .pipe(taxCodeMappingEntrySchema)
      )
      .min(1, { message: "No tax code mappings to save" })
  )
});

export const quoteLineCategoryMarkupsSettingsValidator = z.object({
  materialCost: zfd.numeric(z.number().min(0).default(0)),
  partCost: zfd.numeric(z.number().min(0).default(0)),
  toolCost: zfd.numeric(z.number().min(0).default(0)),
  consumableCost: zfd.numeric(z.number().min(0).default(0)),
  laborCost: zfd.numeric(z.number().min(0).default(0)),
  machineCost: zfd.numeric(z.number().min(0).default(0)),
  overheadCost: zfd.numeric(z.number().min(0).default(0)),
  outsideCost: zfd.numeric(z.number().min(0).default(0))
});

const billingAddress = {
  name: zfd.text(z.string().optional()),
  addressLine1: zfd.text(z.string().optional()),
  addressLine2: zfd.text(z.string().optional()),
  city: zfd.text(z.string().optional()),
  state: zfd.text(z.string().optional()),
  postalCode: zfd.text(z.string().optional()),
  countryCode: zfd.text(z.string().optional()),
  phone: zfd.text(z.string().optional()),
  fax: zfd.text(z.string().optional()),
  email: zfd.text(z.string().email().optional())
};

export const accountsPayableBillingAddressValidator = z.object(billingAddress);
export const accountsReceivableBillingAddressValidator =
  z.object(billingAddress);

/** A billing address form's fields as saved: a blank field clears it. */
export function billingAddressFields(
  form: z.output<typeof accountsPayableBillingAddressValidator>
) {
  return Object.fromEntries(
    Object.keys(billingAddress).map((key) => [
      key,
      form[key as keyof typeof form] ?? null
    ])
  ) as { [K in keyof typeof billingAddress]: string | null };
}

export const timeCardSettingsValidator = z.object({
  timeCardEnabled: zfd.checkbox()
});

export const projectSettingsValidator = z.object({
  timesheetApprovalRequired: zfd.checkbox(),
  requireProjectElement: zfd.checkbox()
});

// The editor submits the block list as a JSON string in a hidden field; we
// parse it and validate every block against the shared schema.
const jsonField = <T>(schema: z.ZodType<T>, message: string) =>
  zfd.text(
    z.string().transform((value, ctx) => {
      try {
        return schema.parse(JSON.parse(value));
      } catch {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message });
        return z.NEVER;
      }
    })
  );

export const documentTemplateValidator = zfd.formData({
  documentType: zfd.text(documentTemplateTypeSchema),
  blocks: jsonField(z.array(blockSchema), "Invalid document template blocks"),
  theme: jsonField(themeSchema, "Invalid document theme"),
  settings: jsonField(documentSettingsSchema, "Invalid document settings"),
  headerSectionId: zfd.text(z.string().optional()),
  footerSectionId: zfd.text(z.string().optional()),
  // Header layout config (logo) is edited inline and saved with the template;
  // the action upserts it onto the referenced header section.
  headerConfig: jsonField(
    sectionConfigSchema,
    "Invalid header config"
  ).optional()
});

/**
 * The draft a template preview prints. Settings or a header config that do not
 * match their schema print the defaults: the preview must keep drawing while
 * the editor's draft is mid-change. Text that is not JSON is refused.
 */
export const documentTemplatePreviewValidator = zfd.formData({
  blocks: jsonField(z.array(blockSchema), "Invalid document template blocks"),
  theme: jsonField(themeSchema, "Invalid document theme"),
  settings: jsonField(
    documentSettingsSchema.catch(() => ({ ...DEFAULT_DOCUMENT_SETTINGS })),
    "Invalid document settings"
  ),
  headerSectionId: zfd.text(z.string().optional()),
  footerSectionId: zfd.text(z.string().optional()),
  headerConfig: jsonField(
    sectionConfigSchema.catch(() => ({})),
    "Invalid header config"
  ).optional(),
  previewId: zfd.text(z.string().optional()),
  labelSizeId: zfd.text(z.string().optional())
});

/** One document's draft as the editor holds it; the server keeps only what differs. */
export const documentEditValidator = zfd.formData({
  blocks: jsonField(z.array(blockSchema), "Invalid document blocks"),
  settings: jsonField(documentSettingsSchema, "Invalid document settings"),
  notes: jsonField(
    z.record(z.string(), z.unknown()).nullable(),
    "Invalid notes"
  ).optional(),
  partNumberDisplay: zfd.text(z.enum(PART_NUMBER_DISPLAYS).optional())
});

export const documentSectionValidator = zfd.formData({
  id: zfd.text(z.string().optional()),
  name: zfd.text(z.string().min(1)),
  placement: zfd.text(documentSectionPlacementSchema),
  content: jsonField(z.any(), "Invalid section content"),
  config: jsonField(sectionConfigSchema, "Invalid section config").optional()
});

/** The tables whose records take tags from a properties panel. A
 *  suggestion has no audit columns. */
export const taggableTables = [
  "consumable",
  "customer",
  "job",
  "jobOperation",
  "material",
  "methodOperation",
  "nonConformance",
  "part",
  "procedure",
  "qualityDocument",
  "service",
  "suggestion",
  "supplier",
  "tool",
  "training"
] as const;
