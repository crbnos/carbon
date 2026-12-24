// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type PageGate, pageOfTable } from "@carbon/database/access";
import type {
  DocumentEditType,
  DocumentTemplateType
} from "@carbon/documents/template";
import type { PartNumberParty } from "@carbon/documents/utils";
import { isJobLocked } from "@carbon/utils/job-status";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { isStockTransferLocked } from "~/modules/inventory/inventory.models";
import { isSalesInvoiceLocked } from "~/modules/invoicing/invoicing.models";
import {
  isPurchaseOrderLocked,
  isPurchaseReturnOrderLocked,
  isRfqLocked,
  purchaseOrderPartNumberRefusal
} from "~/modules/purchasing/purchasing.models";
import { isIssueLocked } from "~/modules/quality/quality.models";
import {
  isQuoteLocked,
  isRentalAgreementLocked,
  isSalesOrderLocked,
  isSalesReturnOrderLocked
} from "~/modules/sales/sales.models";

/** DISTINCT rows per table. The ONLY shape a user-facing total may be summed from. */
export type RowsByTable = { table: string; rows: number };

/**
 * How many ROWS a skip or purge affects. `violations`/`excludedRows` are per FK
 * EDGE — a row escaping scope through three of its foreign keys appears three
 * times there — so totals must come from the per-table distinct counts.
 */
export function totalScopeRows(rowsByTable: RowsByTable[]): number {
  return rowsByTable.reduce((sum, t) => sum + t.rows, 0);
}

/**
 * Where each editable document lives: the record it prints, its readable number,
 * the record's own lock, the page whose Edit level edits it, and the
 * column its Notes block prints (null: the document has no Notes block).
 */
export interface DocumentEditRecord {
  table:
    | "purchaseOrder"
    | "purchaseReturnOrder"
    | "purchasingRfq"
    | "quote"
    | "salesOrder"
    | "salesReturnOrder"
    | "salesInvoice"
    | "shipment"
    | "stockTransfer"
    | "job"
    | "nonConformance"
    | "rentalAgreement";
  readableId: string;
  isLocked: (status: string | null | undefined) => boolean;
  notesColumn: "externalNotes" | "notes" | "content" | null;
  /**
   * The lines that store a part number display choice: their table, the column
   * that names the document, whose part number "theirs" is, and why the choice
   * cannot change in a status the record's own lock allows (a purchase order
   * waiting for approval). Absent: the document has no part number choice.
   */
  partNumberLines?: {
    table:
      | "quoteLine"
      | "salesOrderLine"
      | "salesInvoiceLine"
      | "shipmentLine"
      | "purchaseOrderLine";
    documentColumn:
      | "quoteId"
      | "salesOrderId"
      | "invoiceId"
      | "shipmentId"
      | "purchaseOrderId";
    party: PartNumberParty;
    refusal?: (status: string | null | undefined) => string | null;
    /** A record column whose values mean the document prints no lines. */
    noLinesWhen?: { column: "sourceDocument"; values: readonly string[] };
  };
}

export const DOCUMENT_EDIT_RECORDS: Record<
  DocumentEditType,
  DocumentEditRecord
> = {
  purchaseOrder: {
    table: "purchaseOrder",
    readableId: "purchaseOrderId",
    isLocked: isPurchaseOrderLocked,
    notesColumn: "externalNotes",
    partNumberLines: {
      table: "purchaseOrderLine",
      documentColumn: "purchaseOrderId",
      party: "supplier",
      refusal: purchaseOrderPartNumberRefusal
    }
  },
  purchaseReturnOrder: {
    table: "purchaseReturnOrder",
    readableId: "purchaseReturnOrderId",
    isLocked: isPurchaseReturnOrderLocked,
    notesColumn: "externalNotes"
  },
  purchasingRfq: {
    table: "purchasingRfq",
    readableId: "rfqId",
    isLocked: isRfqLocked,
    notesColumn: "notes"
  },
  quote: {
    table: "quote",
    readableId: "quoteId",
    isLocked: isQuoteLocked,
    notesColumn: "externalNotes",
    partNumberLines: {
      table: "quoteLine",
      documentColumn: "quoteId",
      party: "customer"
    }
  },
  salesOrder: {
    table: "salesOrder",
    readableId: "salesOrderId",
    isLocked: isSalesOrderLocked,
    notesColumn: "externalNotes",
    partNumberLines: {
      table: "salesOrderLine",
      documentColumn: "salesOrderId",
      party: "customer"
    }
  },
  salesReturnOrder: {
    table: "salesReturnOrder",
    readableId: "salesReturnOrderId",
    isLocked: isSalesReturnOrderLocked,
    notesColumn: "externalNotes"
  },
  salesInvoice: {
    table: "salesInvoice",
    readableId: "invoiceId",
    isLocked: isSalesInvoiceLocked,
    notesColumn: "externalNotes",
    partNumberLines: {
      table: "salesInvoiceLine",
      documentColumn: "invoiceId",
      party: "customer"
    }
  },
  packingSlip: {
    table: "shipment",
    readableId: "shipmentId",
    isLocked: (status) => status === "Posted" || status === "Voided",
    notesColumn: "externalNotes",
    partNumberLines: {
      table: "shipmentLine",
      documentColumn: "shipmentId",
      party: "customer",
      // A Delivery Ticket and a Receiving Report print rental units and
      // contract lines, not the shipment's lines.
      noLinesWhen: {
        column: "sourceDocument",
        values: ["Rental Agreement", "Customer Contract"]
      }
    }
  },
  stockTransfer: {
    table: "stockTransfer",
    readableId: "stockTransferId",
    isLocked: isStockTransferLocked,
    notesColumn: null
  },
  jobTraveler: {
    table: "job",
    readableId: "jobId",
    isLocked: isJobLocked,
    notesColumn: "notes"
  },
  issue: {
    table: "nonConformance",
    readableId: "nonConformanceId",
    isLocked: isIssueLocked,
    notesColumn: "content"
  },
  // One edit per job, for the live record and every version; never locked.
  productionRecord: {
    table: "job",
    readableId: "jobId",
    isLocked: () => false,
    notesColumn: null
  },
  // One edit per agreement: every invoice it drafts afterwards starts from it.
  // The agreement's notes are internal text, so its edit has no Notes column.
  rentalAgreementInvoice: {
    table: "rentalAgreement",
    readableId: "rentalAgreementId",
    isLocked: isRentalAgreementLocked,
    notesColumn: null
  }
};

/**
 * Why a document's lines cannot change which part numbers they print, else
 * null: the record's lock, or a rule of the lines' own.
 */
export function partNumberLinesRefusal(
  documentType: DocumentEditType,
  status: string | null | undefined
): string | null {
  const record = DOCUMENT_EDIT_RECORDS[documentType];
  return (
    record.partNumberLines?.refusal?.(status) ??
    (record.isLocked(status) ? "This document is locked." : null)
  );
}

/**
 * The company terms setting a document's Terms block falls back to when it has
 * no content of its own. Internal documents have no terms.
 */
export const DOCUMENT_TERMS_FIELD: Partial<
  Record<DocumentTemplateType, "salesTerms" | "purchasingTerms">
> = {
  salesInvoice: "salesTerms",
  salesOrder: "salesTerms",
  quote: "salesTerms",
  packingSlip: "salesTerms",
  salesReturnOrder: "salesTerms",
  purchaseOrder: "purchasingTerms",
  purchaseReturnOrder: "purchasingTerms",
  purchasingRfq: "purchasingTerms"
};

/** Editing how a document prints needs Edit on the page that owns its record's table. */
export const documentEditPermissions = Object.fromEntries(
  Object.entries(DOCUMENT_EDIT_RECORDS).map(([type, record]) => [
    type,
    { [pageOfTable(record.table)]: "Edit" }
  ])
) as Record<DocumentEditType, PageGate>;

/** The custom fields a document's table defines, as a custom field block's
 *  panel names them. */
export function customFieldNames(
  schemas: { table: string | null; fields: unknown }[],
  table: string
): { id: string; name: string }[] {
  const fields = (schemas.find((schema) => schema.table === table)?.fields ??
    []) as { id: string; name: string }[];
  return fields.map(({ id, name }) => ({ id, name }));
}

// Backup areas

/**
 * Product areas for backup surfaces.
 *
 * One vocabulary, two consumers: the "what's in a backup" popover
 * (`api+/settings.backup-summary.ts` + `BackupContentsInfo`) and the
 * pre-restore disclosure screen. The disclosure groups findings by area rather
 * than by table, because "Production" means something to the person deciding
 * and `jobOperationDependency` does not.
 *
 * Areas are stable KEYS; copy lives in `AREA_LABELS` as `msg` descriptors
 * resolved client-side with `t(...)` — the summary API returns keys and
 * counts only, so no English crosses the wire.
 */

export type BackupArea =
  | "sales"
  | "purchasing"
  | "items"
  | "production"
  | "inventory"
  | "accounting"
  | "quality"
  | "people"
  | "other";

export type Scope = "company" | "group";

/**
 * `scope` is the column rows are counted by: "company" (companyId, the
 * default) or "group" (companyGroupId — the shared chart of accounts /
 * currencies / dimensions).
 */
export type Entity = [label: MessageDescriptor, table: string, scope?: Scope];

export const AREA_LABELS: Record<BackupArea, MessageDescriptor> = {
  sales: msg`Sales`,
  purchasing: msg`Purchasing`,
  items: msg`Items`,
  production: msg`Production`,
  inventory: msg`Inventory`,
  accounting: msg`Accounting`,
  quality: msg`Quality`,
  people: msg`People`,
  other: msg`Other`
};

/** The label for an area key; unknown keys read as "Other". */
export function areaLabel(area: string): MessageDescriptor {
  return AREA_LABELS[area as BackupArea] ?? AREA_LABELS.other;
}

/**
 * Recognizable entities a backup carries, grouped for the popover. Not
 * exhaustive — the export covers every scoped table, these are the meaningful
 * headline counts.
 */
export const BACKUP_SUMMARY_GROUPS: {
  area: BackupArea;
  entities: Entity[];
}[] = [
  {
    area: "sales",
    entities: [
      [msg`Customers`, "customer"],
      [msg`Quotes`, "quote"],
      [msg`Sales orders`, "salesOrder"],
      [msg`Sales invoices`, "salesInvoice"],
      [msg`Shipments`, "shipment"]
    ]
  },
  {
    area: "purchasing",
    entities: [
      [msg`Suppliers`, "supplier"],
      [msg`Purchase orders`, "purchaseOrder"],
      [msg`Purchase invoices`, "purchaseInvoice"],
      [msg`Receipts`, "receipt"]
    ]
  },
  {
    area: "items",
    entities: [
      [msg`Parts`, "part"],
      [msg`Materials`, "material"],
      [msg`Tools`, "tool"]
    ]
  },
  {
    area: "production",
    entities: [
      [msg`Jobs`, "job"],
      [msg`Work centers`, "workCenter"],
      [msg`Processes`, "process"]
    ]
  },
  {
    area: "accounting",
    entities: [
      [msg`Accounts`, "account", "group"],
      [msg`Currencies`, "currency", "group"],
      [msg`Dimensions`, "dimension", "group"],
      [msg`Journal lines`, "journalLine"],
      [msg`Item ledger`, "itemLedger"],
      [msg`Cost ledger`, "costLedger"]
    ]
  },
  {
    area: "quality",
    entities: [
      [msg`Non-conformances`, "nonConformance"],
      [msg`Gauges`, "gauge"]
    ]
  },
  { area: "people", entities: [[msg`Employees`, "employee"]] }
];

/** Every table named by the groups above, plus the child tables a compatibility
 *  finding is likely to name. Deliberately NOT exhaustive over the ~400 scoped
 *  tables — see `tableArea`. */
const TABLE_AREAS: Record<string, BackupArea> = {
  ...Object.fromEntries(
    BACKUP_SUMMARY_GROUPS.flatMap((g) =>
      g.entities.map(([, table]) => [table, g.area])
    )
  ),

  quoteLine: "sales",
  salesOrderLine: "sales",
  salesInvoiceLine: "sales",
  shipmentLine: "sales",
  customerContact: "sales",
  customerLocation: "sales",
  opportunity: "sales",

  purchaseOrderLine: "purchasing",
  purchaseInvoiceLine: "purchasing",
  receiptLine: "purchasing",
  supplierContact: "purchasing",
  supplierLocation: "purchasing",
  supplierPart: "purchasing",

  item: "items",
  itemReplenishment: "items",
  itemPlanning: "items",
  itemCost: "items",
  itemUnitSalePrice: "items",
  makeMethod: "items",
  methodCorrection: "items",
  methodCorrectionTrigger: "items",
  methodMaterial: "items",
  methodOperation: "items",
  consumable: "items",
  service: "items",
  pickMethod: "items",

  jobOperation: "production",
  jobOperationDependency: "production",
  jobOperationTrackedEntity: "production",
  jobMakeMethod: "production",
  jobMaterial: "production",
  productionEvent: "production",
  productionQuantity: "production",
  rework: "production",
  workCenterProcess: "production",

  // Inventory — its own area, not in the popover's headline list.
  // `itemLedger` is deliberately absent: the popover already files it under
  // Accounting, and one name in two places is worse than an imperfect name.
  location: "inventory",
  shelf: "inventory",
  trackedEntity: "inventory",
  kanban: "inventory",
  warehouseTransfer: "inventory",

  accountDefault: "accounting",
  journal: "accounting",
  supplierLedger: "accounting",
  fixedAsset: "accounting",
  period: "accounting",
  paymentTerm: "accounting",

  nonConformanceJobOperation: "quality",
  inspection: "quality",
  qualityDocument: "quality",

  employeeJob: "people",
  ability: "people"
};

/**
 * The product area a table belongs to, for user-facing copy.
 *
 * Returns `"other"` for anything unmapped — the honest answer rather than a
 * failure: hand-mapping all ~400 tenant-scoped tables would be stale within a
 * release, and a finding in "Other" still shows its exact table name in the
 * details expander. Widen the map when a real finding lands there often enough
 * to matter.
 */
export function tableArea(table: string): BackupArea {
  return TABLE_AREAS[table] ?? "other";
}

// Integration errors

/**
 * An integration's OAuth callback is reached by the provider redirecting the
 * user's browser, so it can't render its own failure. It redirects to the
 * integrations page with `?integration=<id>&error=<code>` instead, and the copy
 * is resolved on that page, where Lingui's runtime lives.
 *
 * Only a code crosses the URL, never the provider's message: a value like OAuth's
 * `error_description` is chosen by whoever crafted the redirect to a public
 * callback, so reflecting it would put attacker-authored text in a Carbon toast.
 * The raw value is logged in the callback instead.
 */
type IntegrationErrorMessage = {
  title: MessageDescriptor;
  description: MessageDescriptor;
};

/**
 * Shared by `onshape` and `onshape-v2`: one callback handler. Each names the
 * connection that conflicts with it in its own `connection-conflict` copy.
 */
const onshapeErrors = {
  // `invalid_scope` means the OAuth application isn't granted a scope we asked
  // for. In practice that's `OAuth2Write`, so name the exact dev-portal
  // permission instead of echoing Onshape's wording, which never says which
  // scope is missing. The quoted label stays English in every locale — it's a
  // literal string in Onshape's UI.
  "write-permission": {
    title: msg`Onshape denied the connection`,
    description: msg`In Onshape, edit this OAuth application's permissions to include "Application can write to your documents", then connect again.`
  },
  denied: {
    title: msg`Onshape denied the connection`,
    description: msg`The authorization was refused in Onshape. Try connecting again.`
  },
  "invalid-state": {
    title: msg`The Onshape connection expired`,
    description: msg`Return to Integrations and connect Onshape again.`
  },
  "invalid-response": {
    title: msg`Onshape didn't return an authorization code`,
    description: msg`The response from Onshape was missing required parameters. Try connecting again.`
  },
  "not-configured": {
    title: msg`Onshape isn't configured`,
    description: msg`This Carbon instance is missing its Onshape OAuth credentials. Ask an administrator to set them.`
  },
  "token-exchange": {
    title: msg`Onshape rejected the authorization`,
    description: msg`Exchanging the authorization code for an access token failed. Try connecting again.`
  },
  "save-failed": {
    title: msg`Couldn't save the Onshape connection`,
    description: msg`Onshape authorized the connection but saving it failed. Try connecting again.`
  },
  unexpected: {
    title: msg`Couldn't complete the Onshape connection`,
    description: msg`An unexpected error occurred while connecting to Onshape. Try connecting again.`
  },
  "connection-conflict": {
    title: msg`Onshape Government is already connected`,
    description: msg`A company connects to one Onshape at a time. Uninstall Onshape Government, then connect Onshape.`
  }
} satisfies Record<string, IntegrationErrorMessage>;

/** Names of the provider environments Carbon knows, for translation. */
const CONNECT_ENVIRONMENT_NAMES: Record<string, MessageDescriptor> = {
  // A context of their own: "Production" elsewhere is manufacturing.
  production: msg({ message: "Production", context: "provider environment" }),
  sandbox: msg({ message: "Sandbox", context: "provider environment" })
};

/** A connect step environment's name: translated when Carbon knows its id. */
export function connectEnvironmentLabel(
  i18n: I18n,
  environment: { id: string; label: string }
) {
  const name = CONNECT_ENVIRONMENT_NAMES[environment.id];
  return name ? i18n._(name) : environment.label;
}

/**
 * The environment an install's badge names. The first is the default, which
 * every connection made before the choice is in, so it gets none.
 */
export function connectEnvironmentBadge<
  E extends { id: string; label: string }
>(
  step: { environments: readonly E[] } | undefined,
  environmentId: string | undefined
): E | undefined {
  if (!step || !environmentId) return undefined;
  const index = step.environments.findIndex((e) => e.id === environmentId);
  return index > 0 ? step.environments[index] : undefined;
}

/**
 * Longest client id or secret of a company's own OAuth app. The client id
 * rides the signed state cookie, which a browser drops past 4 KB.
 */
export const OWN_APP_FIELD_MAX_LENGTH = 256;

export const integrationErrors = {
  ramp: {
    denied: {
      title: msg`Ramp denied the connection`,
      description: msg`The authorization was refused in Ramp. Try connecting again.`
    },
    "missing-scope": {
      title: msg`The Ramp app is missing a scope`,
      description: msg`If you connect with your own Ramp app, turn on every scope Carbon's Ramp setup guide lists for it in Ramp's developer settings, then connect again. Otherwise contact Carbon support.`
    },
    "invalid-response": {
      title: msg`Ramp didn't return an authorization code`,
      description: msg`The response from Ramp was missing required parameters. Try connecting again.`
    },
    "invalid-state": {
      title: msg`The Ramp connection expired`,
      description: msg`Return to Integrations and connect Ramp again.`
    },
    "token-exchange": {
      title: msg`Ramp rejected the authorization`,
      description: msg`Exchanging the authorization code for access failed. Try connecting again.`
    },
    "save-failed": {
      title: msg`Couldn't save the Ramp connection`,
      description: msg`Ramp authorized the connection but saving it failed. Try connecting again.`
    },
    "role-conflict": {
      title: msg`Another spend integration is already active`,
      description: msg`Only one spend integration can be active at a time. Uninstall the current one first, then connect Ramp.`
    },
    "install-failed": {
      title: msg`Ramp connected but setup didn't finish`,
      description: msg`Open the Ramp integration and try connecting again to finish setup.`
    },
    // Ramp allows exactly ONE connected accounting system, and another one holds
    // it. This is the conflict push-only mode exists for, so the copy names the
    // two real ways out instead of the generic "try again", which cannot work.
    "seat-conflict": {
      title: msg`Another system is connected to Ramp as its accounting system`,
      description: msg`Ramp allows only one. Disconnect the other system in Ramp, or connect Carbon again choosing "Another system posts my ledger".`
    },
    // The connect step, refused before consent.
    "invalid-environment": {
      title: msg`No Ramp environment chosen`,
      description: msg`Choose Production or Sandbox, then connect again.`
    },
    "environment-locked": {
      title: msg`Ramp is connected to another environment`,
      description: msg`Uninstall Ramp, then connect it in the environment you want.`
    },
    "environment-synced": {
      title: msg`This company already synced with another Ramp environment`,
      description: msg`Connect Ramp in that environment, or use another company for this one.`
    },
    "test-company-required": {
      title: msg`Confirm this is a test company`,
      description: msg`Ramp sandbox data posts to this company's ledger. Connect the sandbox only to a test company.`
    },
    "invalid-app": {
      title: msg`Carbon's Ramp app isn't available here`,
      description: msg`It connects to Ramp production only. Use your own Ramp app.`
    },
    "app-required": {
      title: msg`Your Ramp app is missing`,
      description: msg`Enter its client ID and client secret as Ramp shows them, then connect again.`
    },
    "connect-failed": {
      title: msg`Couldn't start the Ramp connection`,
      description: msg`Try connecting again.`
    },
    // The callback found no pending app for its state: a later connect
    // replaced it, or it was never saved.
    "app-missing": {
      title: msg`The Ramp connection expired`,
      description: msg`Its Ramp app was replaced or not saved. Connect Ramp again.`
    },
    "app-unreadable": {
      title: msg`Couldn't read your Ramp app`,
      description: msg`Carbon couldn't read the client secret it stored. Connect Ramp again.`
    }
  },
  quickbooks: {
    denied: {
      title: msg`QuickBooks denied the connection`,
      description: msg`The authorization was refused in QuickBooks. Try connecting again.`
    },
    "invalid-response": {
      title: msg`QuickBooks didn't return an authorization code`,
      description: msg`The response from QuickBooks was missing required parameters. Try connecting again.`
    },
    "invalid-state": {
      title: msg`The QuickBooks connection expired`,
      description: msg`Return to Integrations and connect QuickBooks again.`
    },
    "not-configured": {
      title: msg`QuickBooks isn't configured`,
      description: msg`This server has no QuickBooks client ID and secret. Ask your administrator to set them.`
    },
    "token-exchange": {
      title: msg`QuickBooks rejected the authorization`,
      description: msg`Exchanging the authorization code for access failed. Try connecting again.`
    },
    "save-failed": {
      title: msg`Couldn't save the QuickBooks connection`,
      description: msg`QuickBooks authorized the connection but saving it failed. Try connecting again.`
    }
  },
  onshape: onshapeErrors,
  "onshape-v2": {
    ...onshapeErrors,
    "connection-conflict": {
      title: msg`Onshape V2 Government is already connected`,
      description: msg`A company connects one Onshape panel at a time. Uninstall Onshape V2 Government, then connect Onshape V2.`
    }
  },
  // A Government customer's private OAuth app. Same codes as `onshape` — the two
  // share one callback handler — but the fixes live in the customer's own
  // Enterprise settings and in the Carbon integration settings, not in Carbon's
  // environment.
  "onshape-government": {
    "write-permission": {
      title: msg`Onshape Government denied the connection`,
      description: msg`In your Enterprise settings under Developer, edit the private OAuth application's permissions to include "Application can write to your documents", then save the integration settings again.`
    },
    denied: {
      title: msg`Onshape Government denied the connection`,
      description: msg`The authorization was refused in Onshape. Save the integration settings to try again.`
    },
    "invalid-state": {
      title: msg`The Onshape Government connection expired`,
      description: msg`Open the Onshape Government integration and save its settings to connect again.`
    },
    "invalid-response": {
      title: msg`Onshape Government didn't return an authorization code`,
      description: msg`The response from Onshape was missing required parameters. Check the private app's redirect URL, then save the integration settings again.`
    },
    "not-configured": {
      title: msg`Onshape Government isn't configured`,
      description: msg`Enter the Onshape URL, client ID and client secret of your private OAuth application, then save.`
    },
    "token-exchange": {
      title: msg`Onshape Government rejected the authorization`,
      description: msg`Exchanging the authorization code failed. Check the Onshape URL and the client secret, then save the integration settings again.`
    },
    "save-failed": {
      title: msg`Couldn't save the Onshape Government connection`,
      description: msg`Onshape authorized the connection but saving it failed. Save the integration settings to try again.`
    },
    unexpected: {
      title: msg`Couldn't complete the Onshape Government connection`,
      description: msg`An unexpected error occurred while connecting to Onshape. Save the integration settings to try again.`
    },
    "connection-conflict": {
      title: msg`Onshape is already connected`,
      description: msg`A company connects to one Onshape at a time. Uninstall Onshape, then connect Onshape Government.`
    }
  },
  // As `onshape-government`; the conflict is the other panel connection.
  "onshape-v2-government": {
    "write-permission": {
      title: msg`Onshape V2 Government denied the connection`,
      description: msg`In your Enterprise settings under Developer, edit the private OAuth application's permissions to include "Application can write to your documents", then save the integration settings again.`
    },
    denied: {
      title: msg`Onshape V2 Government denied the connection`,
      description: msg`The authorization was refused in Onshape. Save the integration settings to try again.`
    },
    "invalid-state": {
      title: msg`The Onshape V2 Government connection expired`,
      description: msg`Open the Onshape V2 Government integration and save its settings to connect again.`
    },
    "invalid-response": {
      title: msg`Onshape V2 Government didn't return an authorization code`,
      description: msg`The response from Onshape was missing required parameters. Check the private app's redirect URL, then save the integration settings again.`
    },
    "not-configured": {
      title: msg`Onshape V2 Government isn't configured`,
      description: msg`Enter the Onshape URL, client ID and client secret of your private OAuth application, then save.`
    },
    "token-exchange": {
      title: msg`Onshape V2 Government rejected the authorization`,
      description: msg`Exchanging the authorization code failed. Check the Onshape URL and the client secret, then save the integration settings again.`
    },
    "save-failed": {
      title: msg`Couldn't save the Onshape V2 Government connection`,
      description: msg`Onshape authorized the connection but saving it failed. Save the integration settings to try again.`
    },
    unexpected: {
      title: msg`Couldn't complete the Onshape V2 Government connection`,
      description: msg`An unexpected error occurred while connecting to Onshape. Save the integration settings to try again.`
    },
    "connection-conflict": {
      title: msg`Onshape V2 is already connected`,
      description: msg`A company connects one Onshape panel at a time. Uninstall Onshape V2, then connect Onshape V2 Government.`
    }
  },
  // Workflow integration connections (Google Calendar and friends). One shared
  // set of codes: the copy names "the integration" rather than a vendor, so a
  // second allowlisted piece needs no new entries.
  connection: {
    denied: {
      title: msg`The connection was refused`,
      description: msg`Authorization was refused. Try connecting again.`
    },
    "invalid-response": {
      title: msg`No authorization code was returned`,
      description: msg`The response was missing required parameters. Try connecting again.`
    },
    "invalid-state": {
      title: msg`The connection could not be verified`,
      description: msg`The authorization took too long or came back altered. Start the connection again from this page.`
    },
    "not-configured": {
      title: msg`This integration isn't configured`,
      description: msg`This Carbon instance is missing its OAuth credentials for this integration. Ask an administrator to set them.`
    },
    "token-exchange": {
      title: msg`The authorization was rejected`,
      description: msg`Exchanging the authorization code for an access token failed. Try connecting again.`
    },
    "duplicate-name": {
      title: msg`That connection name is already used`,
      description: msg`Another connection to this integration already has that name. Choose a different one.`
    },
    "account-mismatch": {
      title: msg`That's a different account`,
      description: msg`Reconnect with the account this connection already uses, or use Add account to connect the other one.`
    },
    "account-unverified": {
      title: msg`Couldn't confirm the account`,
      description: msg`The integration didn't say which account signed in, so this connection was left unchanged. Try again.`
    },
    "workspace-taken": {
      title: msg`That workspace is connected to another company`,
      description: msg`A workspace can be connected to one Carbon company only. Disconnect it there first, or connect a different workspace.`
    },
    "save-failed": {
      title: msg`Couldn't save the connection`,
      description: msg`The integration authorized the connection but saving it failed. Try connecting again.`
    },
    unexpected: {
      title: msg`Couldn't complete the connection`,
      description: msg`An unexpected error occurred while connecting. Try connecting again.`
    },
    // Answered by the connect route, before the consent screen opens.
    unavailable: {
      title: msg`That integration is not available`,
      description: msg`This integration can't be connected on this Carbon instance.`
    },
    "account-missing": {
      title: msg`That account no longer exists`,
      description: msg`It was removed after this page loaded. Reload the page and try again.`
    }
  }
} satisfies Record<string, Record<string, IntegrationErrorMessage>>;

export type IntegrationWithErrors = keyof typeof integrationErrors;

export type IntegrationErrorCode<T extends IntegrationWithErrors> =
  keyof (typeof integrationErrors)[T] & string;

/** The query string an OAuth callback redirects to the integrations page with. */
export function integrationErrorSearch<T extends IntegrationWithErrors>(
  integration: T,
  error: IntegrationErrorCode<T> | SharedIntegrationErrorCode
) {
  return `?integration=${integration}&error=${error}`;
}

/** Codes any integration's install can answer. */
const sharedErrors = {
  // `isIntegrationInstallWithheld`: an `internalOnly` integration.
  "coming-soon": {
    title: msg`This integration isn't available yet`,
    description: msg`It is coming soon. Contact Carbon to have it set up for your company.`
  },
  "plan-required": {
    title: msg`Integrations aren't included in your plan`,
    description: msg`Upgrade your plan to connect this integration.`
  },
  // The connect route was asked for a start this integration does not have.
  "not-oauth": {
    title: msg`This integration can't be connected this way`,
    description: msg`Press Install on its card to connect it.`
  },
  // Its settings form was saved before its consent: it would show as
  // installed with no connection.
  "connect-required": {
    title: msg`Connect this integration first`,
    description: msg`Press Install on its card to connect it.`
  },
  // A link started a connect whose choices are posted from Install.
  "install-required": {
    title: msg`Connect this integration from Install`,
    description: msg`Press Install on its card to connect it.`
  },
  "invalid-request": {
    title: msg`Couldn't read the connect form`,
    description: msg`Close the dialog and connect again.`
  }
} satisfies Record<string, IntegrationErrorMessage>;

export type SharedIntegrationErrorCode = keyof typeof sharedErrors;

/** Resolves those params back to copy. Unknown integration or code → nothing. */
export function getIntegrationError(
  integration: string | null,
  error: string | null
): IntegrationErrorMessage | undefined {
  if (!integration || !error) return undefined;

  const messages =
    integrationErrors[integration as IntegrationWithErrors] ?? undefined;

  return (
    messages?.[error as keyof typeof messages] ??
    sharedErrors[error as keyof typeof sharedErrors]
  );
}

// OAuth popup

// The message an OAuth callback popup posts to the integrations page that
// opened it. Client-safe: no server imports.

export const OAUTH_POPUP_MESSAGE = "app_oauth_result" as const;

/** What the callback decided; `error` is a code from `integrationErrors`. */
export type OAuthPopupOutcome = {
  integration: string;
} & ({ ok: true } | { ok: false; error: string });

export type OAuthPopupResult = {
  type: typeof OAUTH_POPUP_MESSAGE;
} & OAuthPopupOutcome;

export function isOAuthPopupResult(data: unknown): data is OAuthPopupResult {
  if (typeof data !== "object" || data === null) return false;
  const message = data as Record<string, unknown>;
  return (
    message.type === OAUTH_POPUP_MESSAGE &&
    typeof message.integration === "string" &&
    typeof message.ok === "boolean"
  );
}

/**
 * The company's integrations as the app shell hands them to this user.
 * `installed` is every row, read past RLS: an employee without Settings view
 * can read none, so Email, Stripe, Jira and Linear all looked off to them and
 * Post Invoice offered no email. `readableIds` are the rows the user may
 * read; every other row keeps its id and active flag but not its settings.
 */
export function integrationsForShell<
  T extends { id: string; metadata: unknown; secretRef?: string | null }
>(installed: T[], readableIds: ReadonlySet<string>): T[] {
  return installed.map((row) =>
    readableIds.has(row.id) ? row : { ...row, metadata: {}, secretRef: null }
  );
}

/**
 * A provider account picked for one Carbon account on the Account Mapping tab
 * ("" for a cleared pick), and the saved mapping the row showed when it was
 * picked (null when unmapped).
 */
export type AccountPick = { externalId: string; from: string | null };

/**
 * The provider account a row shows: its pick while the saved mapping is the
 * one the pick was made on, else the saved mapping. A pick made on a mapping
 * that changed since (another save on the page, or a reload after another
 * person's) is dropped, so it never clears or replaces a mapping the person
 * did not see.
 */
export function shownAccountPick(
  pick: AccountPick | undefined,
  saved: string | null
): string {
  return pick && pick.from === saved ? pick.externalId : (saved ?? "");
}

/**
 * What a save of the Account Mapping tab sends, from the picks of this
 * session and the saved mappings. A pick equal to the saved mapping, a clear
 * of an account with no mapping, and a pick dropped by `shownAccountPick`
 * change nothing. A clear names the provider account it was made on.
 */
export function accountMappingChanges(
  picks: Record<string, AccountPick>,
  saved: ReadonlyMap<string, { externalId: string | null }>
): {
  mapped: { accountId: string; externalId: string }[];
  cleared: { accountId: string; externalId: string }[];
} {
  const mapped: { accountId: string; externalId: string }[] = [];
  const cleared: { accountId: string; externalId: string }[] = [];
  for (const [accountId, pick] of Object.entries(picks)) {
    const current = saved.get(accountId)?.externalId ?? null;
    if (pick.from !== current) continue;
    if (pick.externalId) {
      if (pick.externalId !== current) {
        mapped.push({ accountId, externalId: pick.externalId });
      }
    } else if (current) {
      cleared.push({ accountId, externalId: current });
    }
  }
  return { mapped, cleared };
}

/**
 * A provider account as a picker shows it: "1200 - Name", or the name alone
 * without a code. A saved mapping's code equal to its provider id is dropped:
 * QuickBooks accounts without a number were once saved with their internal
 * Id as the code, which is no account number.
 */
export function providerAccountLabel(
  account: { code: string | null; name: string },
  savedId?: string
): string {
  return account.code && account.code !== savedId
    ? `${account.code} - ${account.name}`
    : account.name;
}

const ACCOUNT_NAME_FILLER = new Set([
  "and",
  "or",
  "of",
  "the",
  "for",
  "to",
  "on",
  "in",
  "from",
  "with",
  "account"
]);

const KEEPS_FINAL_S = /(ss|us|is)$/;

/** One stem for a word's singular and plural: "Losses" and "Loss". */
function wordStem(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  let stem = word;
  if (stem.endsWith("sses")) stem = stem.slice(0, -2);
  else if (stem.length > 3 && stem.endsWith("s") && !KEEPS_FINAL_S.test(stem)) {
    stem = stem.slice(0, -1);
  }
  if (stem.length > 3 && stem.endsWith("e")) stem = stem.slice(0, -1);
  return stem;
}

/**
 * The words of an account name, lowercased and stemmed so a singular and
 * its plural are one word, without filler words.
 */
export function accountNameWords(name: string): Set<string> {
  const words = new Set<string>();
  for (const word of name.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    const stem = wordStem(word);
    if (word.length < 2 || ACCOUNT_NAME_FILLER.has(stem)) continue;
    words.add(stem);
  }
  return words;
}

/**
 * Orders a provider's accounts for one Carbon account's picker: the same
 * class (asset, liability, equity, revenue, expense) or the same name, then
 * most name in common, then the account whose code is the Carbon account
 * number, then the same account type, then fewest other words, then the
 * provider's order.
 *
 * @remarks
 * Class comes first so a shared word never puts an account of the other side
 * of the ledger on top ("Bank - Cash" above "Bank Charges"). An account of the
 * same name ranks as the same class, though the provider files it under
 * another (a rounding account kept as a liability). A provider account with
 * no class ranks between the two, and a Carbon account with no class ranks by
 * name alone. A word counts for less the more of the provider's accounts
 * carry it, so "Office" decides more than "Expense". The account number only
 * breaks a tie in name: a chart numbered apart from Carbon's shares numbers by
 * chance.
 * Build the ranker once per chart and call it per account.
 */
export function providerAccountRanker<
  T extends {
    name: string;
    code: string | null;
    accountType: string | null;
    accountClass: string | null;
  }
>(
  chart: T[]
): (account: {
  name: string;
  number: string | null;
  accountType: string | null;
  accountClass: string | null;
}) => T[] {
  const chartWords = chart.map((entry) => accountNameWords(entry.name));
  const carriers = new Map<string, number>();
  for (const words of chartWords) {
    for (const word of words) carriers.set(word, (carriers.get(word) ?? 0) + 1);
  }

  return (account) => {
    const wanted = accountNameWords(account.name);
    const wantedClass = account.accountClass?.toLowerCase() ?? null;
    const scored = chart.map((entry, index) => {
      const words = chartWords[index] ?? new Set<string>();
      let shared = 0;
      let extra = 0;
      for (const word of words) {
        if (wanted.has(word)) shared += 1 / (carriers.get(word) ?? 1);
        else extra += 1;
      }
      const sameName =
        wanted.size > 0 &&
        words.size === wanted.size &&
        [...words].every((word) => wanted.has(word));
      const entryClass = entry.accountClass?.toLowerCase() ?? null;
      return {
        entry,
        index,
        shared,
        extra,
        classRank:
          wantedClass === null || sameName || entryClass === wantedClass
            ? 0
            : entryClass === null
              ? 1
              : 2,
        sameNumber: !!account.number && entry.code === account.number,
        sameType:
          account.accountType !== null &&
          entry.accountType === account.accountType
      };
    });
    scored.sort((a, b) => {
      if (a.classRank !== b.classRank) return a.classRank - b.classRank;
      if (Math.abs(b.shared - a.shared) > 1e-9) return b.shared - a.shared;
      if (a.sameNumber !== b.sameNumber) return a.sameNumber ? -1 : 1;
      if (a.sameType !== b.sameType) return a.sameType ? -1 : 1;
      if (a.shared > 0 && a.extra !== b.extra) return a.extra - b.extra;
      return a.index - b.index;
    });
    return scored.map(({ entry }) => entry);
  };
}

/**
 * What a row's save does to one mapped field: map the value chosen, clear the
 * value the row loaded with, or nothing when the field is as it loaded. A
 * field compared with the live mapping instead would clear one set since the
 * row loaded.
 */
function mappedFieldChange(
  loaded: string | undefined,
  chosen: string | undefined
): { map: string } | { clear: string } | null {
  if ((chosen ?? "") === (loaded ?? "")) return null;
  return chosen ? { map: chosen } : { clear: loaded! };
}

export function taxCodeRowChanges(row: {
  taxCodeId: string;
  salesExternalId?: string;
  purchaseExternalId?: string;
  salesLoadedExternalId?: string;
  purchaseLoadedExternalId?: string;
}): {
  mappings: {
    taxCodeId: string;
    direction: "sales" | "purchase";
    externalId: string;
  }[];
  clear: {
    taxCodeId: string;
    direction: "sales" | "purchase";
    externalId: string;
  }[];
} {
  const changes: ReturnType<typeof taxCodeRowChanges> = {
    mappings: [],
    clear: []
  };
  for (const [direction, loaded, chosen] of [
    ["sales", row.salesLoadedExternalId, row.salesExternalId],
    ["purchase", row.purchaseLoadedExternalId, row.purchaseExternalId]
  ] as const) {
    const change = mappedFieldChange(loaded, chosen);
    if (!change) continue;
    if ("map" in change) {
      changes.mappings.push({
        taxCodeId: row.taxCodeId,
        direction,
        externalId: change.map
      });
    } else {
      changes.clear.push({
        taxCodeId: row.taxCodeId,
        direction,
        externalId: change.clear
      });
    }
  }
  return changes;
}

export function dimensionValueRowChanges(row: {
  dimensionId: string;
  valueId: string;
  externalId?: string;
  externalName?: string;
  loadedExternalId?: string;
}): {
  mappings: {
    dimensionId: string;
    valueId: string;
    externalId: string;
    externalName?: string;
  }[];
  clear: { dimensionId: string; valueId: string; externalId: string }[];
} {
  const { dimensionId, valueId, externalName } = row;
  const change = mappedFieldChange(row.loadedExternalId, row.externalId);
  if (!change) return { mappings: [], clear: [] };
  return "map" in change
    ? {
        mappings: [
          { dimensionId, valueId, externalId: change.map, externalName }
        ],
        clear: []
      }
    : {
        mappings: [],
        clear: [{ dimensionId, valueId, externalId: change.clear }]
      };
}
