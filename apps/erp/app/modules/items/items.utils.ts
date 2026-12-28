// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  buildSupplierPriceMap,
  type SupplierPriceBreak,
  supplierPartCurrency
} from "@carbon/database/supplier-part-price";
import { getLogger } from "@carbon/logger";
import {
  inspectionKeySchema,
  inspectionSpecSchema,
  KEY_MESSAGE,
  stepInspectionSpec,
  stepKeyColumn
} from "@carbon/utils/inspection-spec";
import {
  photoCapturesSchema,
  stepPhotoCaptures
} from "@carbon/utils/photo-captures";
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  EntityRef,
  MethodChange,
  MethodDiffEntry,
  MethodEntity,
  MethodRoot,
  OperationChildrenDiff,
  OperationDiffEntry
} from "~/modules/items/items.models";
import {
  correctionMeasurementConditions,
  correctionReturnTo,
  inspectionFailedResult,
  methodRowKey
} from "~/modules/items/items.models";
import type {
  SupplierPartPricing,
  SupplierPriceMap
} from "~/modules/shared/shared.models";
import {
  BASE_IGNORED_FIELDS,
  comparedFields,
  diffRows,
  lookupBuyPriceFromMap,
  valuesEqual
} from "~/modules/shared/shared.utils";

const logger = getLogger("erp", "items");

/**
 * The units a unit picker offers: the active ones, and the unit already chosen
 * even when it has been turned off, so a record that uses it still shows it.
 */
export function selectableUnitsOfMeasure<
  T extends { value: string; active: boolean }
>(units: readonly T[], selected?: string | null): T[] {
  return units.filter((unit) => unit.active || unit.value === selected);
}

/**
 * The revision after `maxRevision`: numeric → +1, A → … → Z → AA, AA → AB, and so on.
 */
export function getNextRevision(maxRevision: string): string {
  if (/^\d+$/.test(maxRevision)) {
    return (parseInt(maxRevision) + 1).toString();
  } else if (/^[A-Z]{1,2}$/.test(maxRevision)) {
    if (maxRevision.length === 1) {
      return maxRevision === "Z"
        ? "AA"
        : String.fromCharCode(maxRevision.charCodeAt(0) + 1);
    }
    const firstChar = maxRevision[0];
    const secondChar = maxRevision[1];
    if (secondChar === "Z") {
      return String.fromCharCode(firstChar.charCodeAt(0) + 1) + "A";
    }
    return firstChar + String.fromCharCode(secondChar.charCodeAt(0) + 1);
  }
  return maxRevision;
}

export async function getConfigurationParameters(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  const [parameters, groups] = await Promise.all([
    client
      .from("configurationParameter")
      .select("*")
      .eq("itemId", itemId)
      .eq("companyId", companyId),
    client
      .from("configurationParameterGroup")
      .select("*")
      .eq("itemId", itemId)
      .eq("companyId", companyId)
  ]);

  if (parameters.error) {
    logger.error("Failed to get configuration parameters", {
      error: parameters.error
    });
    return { groups: [], parameters: [] };
  }

  if (groups.error) {
    logger.error("Failed to get configuration parameter groups", {
      error: groups.error
    });
    return { groups: [], parameters: [] };
  }

  return { groups: groups.data ?? [], parameters: parameters.data ?? [] };
}

export async function getItemStorageUnitQuantities(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string,
  locationId: string
) {
  return client.rpc("get_item_quantities_by_tracking_id", {
    item_id: itemId,
    company_id: companyId,
    location_id: locationId
  });
}

/**
 * Batch pre-fetch supplier pricing for multiple items, for costing.
 * Builds a SupplierPriceMap keyed by itemId, pooling the price breaks of ALL
 * suppliers for each item, converted to base currency per INVENTORY unit at
 * today's exchange rates (`buildSupplierPriceMap`).
 *
 * Used by the quote loader to pre-load pricing data for BOM costing.
 * Mirrored in `packages/database/src/methods.ts`.
 */
export async function getSupplierPriceBreaksForItems(
  client: SupabaseClient<Database>,
  itemIds: string[]
): Promise<SupplierPriceMap> {
  if (!itemIds.length) return {};

  const supplierParts = await client
    .from("supplierPart")
    .select(
      "id, itemId, companyId, currencyCode, conversionFactor, supplierUnitPrice"
    )
    .in("itemId", itemIds);

  if (!supplierParts.data?.length) return {};

  const companyId = supplierParts.data[0].companyId;
  const supplierPartIds = supplierParts.data.map((sp) => sp.id);

  const [prices, rates, company] = await Promise.all([
    client
      .from("supplierPartPrice")
      .select("supplierPartId, quantity, supplierUnitPrice")
      .in("supplierPartId", supplierPartIds)
      .eq("companyId", companyId),
    client.rpc("get_exchange_rates", { p_company_id: companyId }),
    client
      .from("company")
      .select("baseCurrencyCode")
      .eq("id", companyId)
      .single()
  ]);

  const breaksByPart = new Map<string, SupplierPriceBreak[]>();
  for (const price of prices.data ?? []) {
    const breaks = breaksByPart.get(price.supplierPartId) ?? [];
    breaks.push({
      quantity: price.quantity,
      supplierUnitPrice: price.supplierUnitPrice
    });
    breaksByPart.set(price.supplierPartId, breaks);
  }

  return buildSupplierPriceMap(
    supplierParts.data.map((sp) => ({
      itemId: sp.itemId,
      currencyCode: sp.currencyCode,
      conversionFactor: sp.conversionFactor,
      supplierUnitPrice: sp.supplierUnitPrice,
      priceBreaks: breaksByPart.get(sp.id) ?? []
    })),
    Object.fromEntries(
      (rates.data ?? []).map((rate) => [rate.currencyCode, rate.rate])
    ),
    company.data?.baseCurrencyCode ?? "USD"
  );
}

/**
 * Async price lookup across ALL suppliers for an item, in base currency per
 * inventory unit. Delegates to getSupplierPriceBreaksForItems +
 * lookupBuyPriceFromMap.
 *
 * Used in quote creation where the specific supplier isn't known.
 */
export async function lookupBuyPrice(
  client: SupabaseClient<Database>,
  itemId: string,
  qty: number,
  fallbackCost: number
): Promise<number> {
  const map = await getSupplierPriceBreaksForItems(client, [itemId]);
  return lookupBuyPriceFromMap(itemId, qty, map, fallbackCost);
}

/**
 * A supplier part's pricing for a purchase document: its price and breaks as
 * the supplier quoted them (per purchase unit, in the part's currency), with
 * that currency's CURRENT exchange rate, so `resolveSupplierPrice` can convert
 * them into the document's currency. A part in the document's own currency
 * needs no rate; a missing rate is an error, never par.
 */
export async function getSupplierPartPricing(
  client: SupabaseClient<Database>,
  supplierPart: {
    id: string;
    companyId: string;
    currencyCode: string | null;
    supplierUnitPrice: number | null;
  },
  baseCurrencyCode: string,
  documentCurrencyCode: string
): Promise<
  | { data: SupplierPartPricing; error: null }
  | { data: null; error: { message: string } }
> {
  const currencyCode = supplierPartCurrency(
    supplierPart.currencyCode,
    baseCurrencyCode
  );
  const needsRate =
    currencyCode !== baseCurrencyCode && currencyCode !== documentCurrencyCode;

  const [priceBreaks, rate] = await Promise.all([
    getSupplierPartPriceBreaks(client, supplierPart.id),
    needsRate
      ? client.rpc("get_exchange_rate", {
          p_company_id: supplierPart.companyId,
          p_currency_code: currencyCode
        })
      : Promise.resolve({ data: 1, error: null })
  ]);

  if (rate.error || !rate.data) {
    return {
      data: null,
      error: {
        message: rate.error?.message ?? `No exchange rate for ${currencyCode}`
      }
    };
  }

  return {
    data: {
      priceBreaks,
      supplierUnitPrice: supplierPart.supplierUnitPrice,
      currency: { currencyCode, exchangeRate: Number(rate.data) }
    },
    error: null
  };
}

/**
 * Fetch price breaks array for a specific supplier part, as the supplier
 * quoted them: purchase quantity and price per purchase unit, in the supplier
 * part's currency. Used by PO and Invoice forms to cache breaks in state.
 */
export async function getSupplierPartPriceBreaks(
  client: SupabaseClient<Database>,
  supplierPartId: string
): Promise<SupplierPriceBreak[]> {
  const result = await client
    .from("supplierPartPrice")
    .select("quantity, supplierUnitPrice")
    .eq("supplierPartId", supplierPartId)
    .order("quantity", { ascending: true });

  return (result.data ?? []).map((pb) => ({
    quantity: pb.quantity,
    supplierUnitPrice: pb.supplierUnitPrice
  }));
}

// -----------------------------------------------------------------------------
// Method commits (.ai/specs/2026-12-09-methods-editor-redesign.md)
//
// One write path for every method row: the editor, the API, sync, copies and
// job upgrades. A document is one make-method level (an item's method, or one
// level of a quote line's or job's tree); its revision counter lives on the
// tree's root, so every level of one job or quote line serializes on one lock.
// -----------------------------------------------------------------------------

export type MethodRootType = MethodRoot["type"];

/** Row entities: each table has `id` and `lineageId`. Links and uses have neither. */
export const METHOD_ROW_ENTITIES = [
  "operation",
  "step",
  "slide",
  "parameter",
  "tool",
  "material"
] as const;
export type MethodRowEntity = (typeof METHOD_ROW_ENTITIES)[number];

export type MethodTableName = keyof Database["public"]["Tables"];

type MethodTables = {
  root: "makeMethod" | "quoteMakeMethod" | "jobMakeMethod";
  /** The column on operations and materials that names the make-method level. */
  level: "makeMethodId" | "quoteMakeMethodId" | "jobMakeMethodId";
  rows: Record<MethodRowEntity, MethodTableName>;
  materialOperation: string;
  toolStep: { table: MethodTableName; tool: string; step: string };
  materialStep: { table: MethodTableName; material: string; step: string };
  materialUse: { table: MethodTableName; step: string };
};

/** The tables and columns of each root type. */
export const METHOD_ROOT_TABLES: Record<MethodRootType, MethodTables> = {
  make: {
    root: "makeMethod",
    level: "makeMethodId",
    rows: {
      operation: "methodOperation",
      step: "methodOperationStep",
      slide: "methodOperationStepSlide",
      parameter: "methodOperationParameter",
      tool: "methodOperationTool",
      material: "methodMaterial"
    },
    materialOperation: "methodOperationId",
    toolStep: {
      table: "methodOperationToolStep",
      tool: "methodOperationToolId",
      step: "methodOperationStepId"
    },
    materialStep: {
      table: "methodMaterialStep",
      material: "methodMaterialId",
      step: "methodOperationStepId"
    },
    materialUse: { table: "methodMaterialUse", step: "methodOperationStepId" }
  },
  quote: {
    root: "quoteMakeMethod",
    level: "quoteMakeMethodId",
    rows: {
      operation: "quoteOperation",
      step: "quoteOperationStep",
      slide: "quoteOperationStepSlide",
      parameter: "quoteOperationParameter",
      tool: "quoteOperationTool",
      material: "quoteMaterial"
    },
    materialOperation: "quoteOperationId",
    toolStep: {
      table: "quoteOperationToolStep",
      tool: "quoteOperationToolId",
      step: "quoteOperationStepId"
    },
    materialStep: {
      table: "quoteMaterialStep",
      material: "quoteMaterialId",
      step: "quoteOperationStepId"
    },
    materialUse: { table: "quoteMaterialUse", step: "quoteOperationStepId" }
  },
  job: {
    root: "jobMakeMethod",
    level: "jobMakeMethodId",
    rows: {
      operation: "jobOperation",
      step: "jobOperationStep",
      slide: "jobOperationStepSlide",
      parameter: "jobOperationParameter",
      tool: "jobOperationTool",
      material: "jobMaterial"
    },
    materialOperation: "jobOperationId",
    toolStep: {
      table: "jobOperationToolStep",
      tool: "jobOperationToolId",
      step: "jobOperationStepId"
    },
    materialStep: {
      table: "jobMaterialStep",
      material: "jobMaterialId",
      step: "jobOperationStepId"
    },
    materialUse: { table: "jobMaterialUse", step: "jobOperationStepId" }
  }
};

export type MethodRow = Record<string, unknown> & {
  id: string;
  lineageId: string;
};
type MethodToolStep = { toolId: string; stepId: string };
type MethodMaterialStep = {
  materialId: string;
  stepId: string;
  /** null: the step takes the line's whole quantity, whatever it becomes. */
  quantity: number | null;
};
type MethodMaterialUse = {
  id: string;
  kitMaterialId: string;
  itemId: string;
  stepId: string;
  quantity: number;
};

/** What a job has already done: the rows a commit may not delete or move. */
export type MethodRecorded = {
  operationIdsWithEvents: Set<string>;
  stepIdsWithRecords: Set<string>;
  materialIssued: Map<string, number>;
  /**
   * The lots and serials still consumed into each job material, by job
   * material id: what was scanned in, less what was given back or scrapped.
   */
  trackedIssued: Map<string, { readableId: string; quantity: number }[]>;
};

/** A correction as the flow draws it: a make method's own, or a job's snapshot. */
export type MethodFlowCorrection = {
  id: string;
  name: string;
  returnTo: "Re-inspect" | "Continue" | "Earlier Operation";
  /**
   * Where "Earlier Operation" sends the unit: a method operation id or a job
   * operation id as read; the flow's operation key after `flowInputOf`. Null
   * for the other return rules, or when its operation was deleted.
   */
  targetOperationKey: string | null;
  /**
   * The step the repeated operation starts at: in the target operation, or for
   * "Re-inspect" in the one that found the problem. A step id as read; the
   * flow's step key after `flowInputOf`. Null for its first step.
   */
  targetStepKey: string | null;
  maxAttempts: number | null;
  operations: {
    /** The operation's id: a method operation id, or a job snapshot's `key`. */
    key: string;
    order: number;
    operationOrder: "After Previous" | "With Previous";
    operationType: Database["public"]["Enums"]["operationType"];
    description: string | null;
    processId: string | null;
    workCenterId: string | null;
    operationSupplierProcessId: string | null;
    steps: {
      name: string;
      type: Database["public"]["Enums"]["procedureStepType"];
    }[];
    toolCount: number;
  }[];
  materials: {
    itemId: string;
    quantity: number;
    operationKey: string | null;
  }[];
  /** The step results that suggest it. `stepId` is a step `id` of the document's own rows. */
  triggers: {
    stepId: string;
    listValue: string | null;
    measurementCondition: "Below Minimum" | "Above Maximum" | null;
  }[];
};

/** A correction's own row, in its table's columns. */
export type MethodCorrectionRow = {
  id: string;
  name: string;
  description: string | null;
  returnTo: (typeof correctionReturnTo)[number];
  /** A routing operation's id; set only when `returnTo` is Earlier Operation. */
  targetMethodOperationId: string | null;
  /**
   * The routing step the repeated operation starts at: in the target
   * operation, or for Re-inspect in the one that found the problem. Null for
   * its first step, and always when it continues.
   */
  targetMethodOperationStepId: string | null;
  maxAttempts: number | null;
  order: number;
};

/** A step result that suggests a correction, in its table's columns. */
export type MethodCorrectionTriggerRow = {
  id: string;
  methodCorrectionId: string;
  /** A routing step's id. */
  methodOperationStepId: string;
  /** A List value, or the Inspection fail; null for a Measurement. */
  listValue: string | null;
  measurementCondition: (typeof correctionMeasurementConditions)[number] | null;
};

export type MethodCorrectionRows = {
  correction: MethodCorrectionRow[];
  correctionTrigger: MethodCorrectionTriggerRow[];
};

/** The entities a routing document holds besides its rows: keyed by row id, with no lineage. */
export type MethodCorrectionEntity = "correction" | "correctionTrigger";

/** A use of rework on a job: the operations it added and where it came from. */
export type MethodReworkRun = {
  id: string;
  triggeredAtOperationId: string;
  targetOperationId: string;
  correctionId: string | null;
  quantity: number;
  reason: string;
  /** The job operations with this `reworkId`. */
  operationIds: string[];
};

export type MethodDocument = {
  root: {
    type: MethodRootType;
    /** The make-method level this document holds. */
    id: string;
    /** The tree root that holds `revision`. Equal to `id` for an item method. */
    revisionRootId: string;
    revision: number;
    /** The status that decides if the method takes commits: the make method's, the quote's or the job's. */
    status: string;
    itemId: string;
    /** The record a person knows the method by: the item's readable id and revision, the quote's or the job's id. */
    readableId: string;
    /** The name of the item the method makes. */
    itemName: string | null;
    /** An item method's version; null for a quote or job. */
    version: number | null;
    /** An item method's item type, for links back to the item; null for a quote or job. */
    itemType: string | null;
    /** The ids every new operation and material of the level carries: `jobId`, or `quoteId` and `quoteLineId`. */
    scope: Record<string, string>;
  };
  rows: Record<MethodRowEntity, MethodRow[]>;
  toolSteps: MethodToolStep[];
  materialSteps: MethodMaterialStep[];
  materialUses: MethodMaterialUse[];
  /** Job documents only. */
  recorded?: MethodRecorded;
  /** The quantity per kit of each part inside each kit line, by the kit line's id and then the item's. */
  kitContents: Map<string, Map<string, number>>;
  /** Display names of what the rows, uses and kit contents name, by id. */
  labels: MethodLabels;
  /** Empty on a quote, and on a correction's own document. */
  corrections: MethodFlowCorrection[];
  /**
   * An item method's routing only: its corrections and their triggers as a
   * commit plans them. Absent on any other document, which takes no
   * `correction` or `correctionTrigger` change.
   */
  correctionRows?: MethodCorrectionRows;
  /** Job documents only; empty otherwise. */
  rework: MethodReworkRun[];
  /** A Make part's child make-method level, by material id. */
  childMethods: Record<string, string>;
};

/**
 * What a method's rows name, by the id they hold: items (parts and tools),
 * processes, work centers, procedures, and the supplier of each supplier
 * process. An id of a deleted row has no entry.
 */
export type MethodLabels = {
  items: Record<
    string,
    {
      readableIdWithRevision: string;
      name: string;
      unitOfMeasureCode: string | null;
      itemTrackingType: string | null;
      looseKit: boolean;
      /** The item's Active method, else its Draft: what a Make to Order line of it opens. */
      makeMethodId?: string | null;
    }
  >;
  processes: Record<string, string>;
  workCenters: Record<string, string>;
  procedures: Record<string, string>;
  /** The supplier's name, by `operationSupplierProcessId`. */
  supplierProcesses: Record<string, string>;
  /** A material line's Pull From bin, by storage unit id: its name. */
  storageUnits: Record<string, string>;
};

/** One commit of a method's history, without its changes. */
export type MethodCommitEntry = {
  revision: number;
  baseRevision: number;
  source: MethodRevisionSource;
  message: string;
  createdBy: string;
  createdByName: string | null;
  createdAt: string;
  fromSnapshotId: string | null;
  toSnapshotId: string | null;
  /** The change request an approval merged; null for a direct save. */
  changeRequestId: string | null;
  changeRequestReadableId: string | null;
  approvedBy: string | null;
  approvedByName: string | null;
  /** How far the commit moved the method; null for a bulk write (copy, sync, import). */
  changeSize: MethodChangeSize | null;
};

/** A user's unsaved draft of one method, and who else is editing it. */
export type MethodDraftState = {
  draft: {
    baseRevision: number;
    changes: MethodChange[];
    baseValues: Record<string, unknown>;
    updatedAt: string;
    /** The names of the records the changes name that the saved method does not. */
    labels?: MethodLabels;
  } | null;
  /** Other users with a draft of the method saved in the last 15 minutes. */
  editors: { userId: string; name: string | null; updatedAt: string }[];
};

/** A method document as JSON carries it: its sets and maps as arrays and objects. */
export type MethodDocumentJson = Omit<
  MethodDocument,
  "recorded" | "kitContents"
> & {
  recorded?: {
    operationIdsWithEvents: string[];
    stepIdsWithRecords: string[];
    materialIssued: Record<string, number>;
    trackedIssued: Record<string, { readableId: string; quantity: number }[]>;
  };
  kitContents: Record<string, Record<string, number>>;
};

/** A document read back from its JSON: its sets and maps restored. */
export function methodDocumentFromJson(
  json: MethodDocumentJson
): MethodDocument {
  const { recorded, kitContents, ...rest } = json;
  return {
    ...rest,
    ...(recorded && {
      recorded: {
        operationIdsWithEvents: new Set(recorded.operationIdsWithEvents),
        stepIdsWithRecords: new Set(recorded.stepIdsWithRecords),
        materialIssued: new Map(Object.entries(recorded.materialIssued)),
        trackedIssued: new Map(Object.entries(recorded.trackedIssued))
      }
    }),
    kitContents: new Map(
      Object.entries(kitContents).map(([kit, items]) => [
        kit,
        new Map(Object.entries(items))
      ])
    )
  };
}

/** The document in a shape a response body can hold. */
export function methodDocumentJson(doc: MethodDocument): MethodDocumentJson {
  const { recorded, kitContents, ...rest } = doc;
  return {
    ...rest,
    ...(recorded && {
      recorded: {
        operationIdsWithEvents: [...recorded.operationIdsWithEvents],
        stepIdsWithRecords: [...recorded.stepIdsWithRecords],
        materialIssued: Object.fromEntries(recorded.materialIssued),
        trackedIssued: Object.fromEntries(recorded.trackedIssued)
      }
    }),
    kitContents: Object.fromEntries(
      [...kitContents].map(([kit, items]) => [kit, Object.fromEntries(items)])
    )
  };
}

/** A released method's content, keyed by lineage: what an upgrade compares. */
export type MethodSnapshot = {
  rows: Record<MethodRowEntity, Record<string, unknown>[]>;
  toolSteps: { tool: string; step: string }[];
  materialSteps: { material: string; step: string; quantity: number | null }[];
  materialUses: {
    kitMaterial: string;
    itemId: string;
    step: string;
    quantity: number;
  }[];
  /**
   * An item method's corrections, each named by its name: unique on a
   * method, and kept by the copy a new version makes, where ids are not.
   * Absent when the method has none, so older snapshots keep their hash.
   */
  corrections?: SnapshotCorrection[];
  /** The step results that suggest a correction: its name, the step's lineage. */
  correctionTriggers?: SnapshotCorrectionTrigger[];
  /**
   * Each correction's own operations, steps, parts, tools and parameters, by
   * the correction's name: apart from the routing's rows, so a row of one
   * never pairs with a row of the other. Only corrections with rows; absent
   * when none has any, so older snapshots keep their hash.
   */
  correctionRows?: Record<string, SnapshotContent>;
};

/** The rows of one level of a snapshot: the routing's, or a correction's own. */
export type SnapshotContent = Pick<
  MethodSnapshot,
  "rows" | "toolSteps" | "materialSteps" | "materialUses"
>;

export type SnapshotCorrection = {
  name: string;
  description: string | null;
  returnTo: string;
  /** The lineage of the operation an Earlier Operation correction goes back to. */
  targetOperation: string | null;
  /** The lineage of the step it starts at; left out when it names none, so older versions compare equal. */
  targetStep?: string;
  maxAttempts: number | null;
  order: number;
};

export type SnapshotCorrectionTrigger = {
  correction: string;
  step: string;
  listValue: string | null;
  measurementCondition: string | null;
};

// Ids, audit columns and the columns that place a row in one tree: none is
// content, and each differs between a method and its copies.
const SNAPSHOT_DROPPED = new Set([
  "id",
  "lineageId",
  "companyId",
  "createdAt",
  "createdBy",
  "updatedAt",
  "updatedBy",
  "makeMethodId",
  "quoteMakeMethodId",
  "jobMakeMethodId",
  "methodCorrectionId",
  "jobId",
  "quoteId",
  "quoteLineId",
  // Raised by a release from what the version changed: a result, not content.
  "operationVersion"
]);

// Code-unit order, not localeCompare: the hash must not depend on the locale.
const byKey = <T>(rows: T[], key: (row: T) => string) =>
  rows.toSorted((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
const linkKey = (link: Record<string, unknown>) =>
  Object.values(link).join(":");

/**
 * The content of a method, with every row named by its lineage and every
 * reference to another row by that row's lineage. Arrays sort by lineage, so
 * the same method gives the same snapshot whatever its ids or read order.
 * `correctionDocs` are the own documents of `doc`'s corrections, by
 * correction id (`readCorrectionDocuments`): a release compares them too.
 */
export function buildMethodSnapshot(
  doc: MethodDocument,
  correctionDocs?: ReadonlyMap<string, MethodDocument>
): MethodSnapshot {
  const { lineage, content } = snapshotContent(doc);
  const corrections = doc.correctionRows?.correction ?? [];
  const nameOf = new Map(corrections.map((c) => [c.id, c.name]));
  const correctionRows: Record<string, SnapshotContent> = {};
  for (const [correctionId, correctionDoc] of correctionDocs ?? []) {
    const name = nameOf.get(correctionId);
    if (name === undefined) continue;
    const own = snapshotContent(correctionDoc).content;
    if (!isEmptyContent(own)) correctionRows[name] = own;
  }
  return {
    ...(corrections.length > 0 && {
      corrections: byKey(
        corrections.map((c): SnapshotCorrection => ({
          name: c.name,
          description: c.description,
          returnTo: c.returnTo,
          targetOperation: lineage(c.targetMethodOperationId),
          ...(c.targetMethodOperationStepId && {
            targetStep: lineage(c.targetMethodOperationStepId)!
          }),
          maxAttempts: c.maxAttempts,
          order: Number(c.order)
        })),
        (c) => c.name
      ),
      correctionTriggers: byKey(
        (doc.correctionRows?.correctionTrigger ?? []).map(
          (t): SnapshotCorrectionTrigger => ({
            correction: nameOf.get(t.methodCorrectionId) ?? "",
            step: lineage(t.methodOperationStepId)!,
            listValue: t.listValue,
            measurementCondition: t.measurementCondition
          })
        ),
        linkKey
      )
    }),
    ...(Object.keys(correctionRows).length > 0 && { correctionRows }),
    ...content
  };
}

const EMPTY_CONTENT: SnapshotContent = {
  rows: Object.fromEntries(
    METHOD_ROW_ENTITIES.map((entity) => [entity, []])
  ) as unknown as SnapshotContent["rows"],
  toolSteps: [],
  materialSteps: [],
  materialUses: []
};

function isEmptyContent(content: SnapshotContent) {
  return (
    METHOD_ROW_ENTITIES.every(
      (entity) => (content.rows[entity] ?? []).length === 0
    ) &&
    content.toolSteps.length === 0 &&
    content.materialSteps.length === 0 &&
    content.materialUses.length === 0
  );
}

/** One level's rows and links, by lineage, and the lineage of each of its row ids. */
function snapshotContent(doc: MethodDocument): {
  lineage: (id: unknown) => string | null;
  content: SnapshotContent;
} {
  const lineageOf = new Map<string, string>();
  for (const rows of Object.values(doc.rows)) {
    for (const row of rows) lineageOf.set(row.id, row.lineageId);
  }
  const lineage = (id: unknown) =>
    (typeof id === "string" && lineageOf.get(id)) || null;
  const refs: Record<string, string> = {
    operationId: "operation",
    stepId: "step",
    [METHOD_ROOT_TABLES[doc.root.type].materialOperation]: "operation"
  };

  const rows = Object.fromEntries(
    METHOD_ROW_ENTITIES.map((entity) => [
      entity,
      byKey(doc.rows[entity], (row) => row.lineageId).map((row) => {
        const content: Record<string, unknown> = { lineage: row.lineageId };
        for (const [field, value] of Object.entries(row)) {
          if (SNAPSHOT_DROPPED.has(field)) continue;
          if (field in refs) content[refs[field]!] = lineage(value);
          else content[field] = value;
        }
        return content;
      })
    ])
  ) as MethodSnapshot["rows"];

  const content: SnapshotContent = {
    rows,
    toolSteps: byKey(
      doc.toolSteps.map((link) => ({
        tool: lineage(link.toolId)!,
        step: lineage(link.stepId)!
      })),
      linkKey
    ),
    materialSteps: byKey(
      doc.materialSteps.map((link) => ({
        material: lineage(link.materialId)!,
        step: lineage(link.stepId)!,
        quantity: link.quantity
      })),
      linkKey
    ),
    materialUses: byKey(
      doc.materialUses.map((use) => ({
        kitMaterial: lineage(use.kitMaterialId)!,
        itemId: use.itemId,
        step: lineage(use.stepId)!,
        quantity: use.quantity
      })),
      linkKey
    )
  };
  return { lineage, content };
}

type MethodRefusalCode =
  | "not_found"
  | "unknown_field"
  | "invalid_parent"
  | "duplicate_ref"
  | "shared_part_split"
  | "part_off_operation"
  | "operation_has_production"
  | "step_has_records"
  | "material_issued"
  | "recorded_step_moved"
  | "use_over_quantity"
  | "use_upstream"
  | "use_not_in_kit"
  | "required_field"
  | "foreign_reference"
  // Corrections and their triggers (`planCorrectionChange`).
  | "corrections_unsupported"
  | "name_taken"
  | "invalid_value"
  | "correction_target"
  | "trigger_value"
  | "trigger_duplicate"
  // An operation's work center (`settleWorkCenters`).
  | "work_center_process";

/** The table each id-valued method field points at. */
const REFERENCE_TABLES: Readonly<Record<string, string>> = {
  processId: "process",
  workCenterId: "workCenter",
  operationSupplierProcessId: "supplierProcess",
  procedureId: "procedure",
  assemblyInstructionId: "assemblyInstruction",
  inspectionDocumentId: "inspectionDocument",
  modelUploadId: "modelUpload",
  toolId: "item",
  itemId: "item",
  materialMakeMethodId: "makeMethod",
  storageUnitId: "storageUnit"
};

/** Where a referenced id was named, to word its refusal. */
export type MethodReference = {
  entity: MethodEntity;
  key: string;
  field: string;
};

/**
 * Every row id a changeset names in a field, by table. The commit checks they
 * are the company's: it writes without row-level security, and the foreign
 * keys do not carry `companyId`.
 */
export function methodReferences(
  changes: readonly MethodChange[]
): Map<string, Map<string, MethodReference>> {
  const byTable = new Map<string, Map<string, MethodReference>>();
  const add = (table: string, id: unknown, at: MethodReference) => {
    if (typeof id !== "string" || id === "") return;
    let ids = byTable.get(table);
    if (!ids) byTable.set(table, (ids = new Map()));
    if (!ids.has(id)) ids.set(id, at);
  };
  for (const change of changes) {
    if (change.op !== "create" && change.op !== "update") continue;
    const key = change.op === "create" ? change.ref : change.lineageId;
    for (const [field, value] of Object.entries(change.fields)) {
      const at = { entity: change.entity, key, field };
      if (field === "storageUnitIds" && value && typeof value === "object") {
        for (const [locationId, storageUnitId] of Object.entries(value)) {
          add("location", locationId, at);
          add("storageUnit", storageUnitId, at);
        }
        continue;
      }
      const table = REFERENCE_TABLES[field];
      if (table) add(table, value, at);
    }
  }
  return byTable;
}

export type MethodRefusal = {
  code: MethodRefusalCode;
  entity: MethodEntity;
  /** The row's lineage id, a link's key, a correction's or trigger's id, or a created row's ref. */
  key: string;
  message: string;
  /** The correction level the refused change is on, as the change named it; absent on the routing. */
  level?: EntityRef;
};

/** One entry of a commit's history: what changed on one row, field by field. */
export type RevisionChange = {
  entity: MethodEntity;
  lineageId: string;
  op: "create" | "update" | "move" | "delete";
  fields?: Record<string, { before: unknown; after: unknown }>;
  /** Made by the planner for another change: a tool or part that follows its step, a cascaded delete. */
  auto?: true;
  /** The level, when it is not the revision root's own: a child method, or a correction. */
  methodId?: string;
  correctionId?: string;
};

// =============================================================================
// Change size — how far a change moves what the floor does.
// =============================================================================

export const METHOD_CHANGE_SIZES = ["Patch", "Minor", "Major"] as const;
export type MethodChangeSize = (typeof METHOD_CHANGE_SIZES)[number];

/** Words an operator reads: changing only these is a Patch. A slide is a picture with a caption. */
const TEXT_FIELDS: Partial<Record<string, ReadonlySet<string>>> = {
  operation: new Set(["description", "workInstruction"]),
  workInstruction: new Set(["workInstruction", "content"]),
  step: new Set(["name", "description"]),
  correction: new Set(["name", "description"])
};
const TEXT_ENTITIES = new Set(["workInstruction", "slide"]);
/** The rows whose presence, place or Off switch is the routing itself. */
const STRUCTURE_ENTITIES = new Set(["operation", "step"]);
/** A step's operation, or a row's place among its siblings: a move. */
const PLACE_FIELDS = new Set(["order", "sortOrder", "operationId", "active"]);

const largest = (sizes: Iterable<MethodChangeSize | null>) => {
  let size: MethodChangeSize | null = null;
  for (const s of sizes) {
    if (!s) continue;
    if (
      !size ||
      METHOD_CHANGE_SIZES.indexOf(s) > METHOD_CHANGE_SIZES.indexOf(size)
    )
      size = s;
  }
  return size;
};

/**
 * One row's change: Major for its routing, Patch for its words, Minor for the
 * rest. A correction is no routing every unit runs: its own operations and
 * steps (`onCorrection`), its header and its triggers are Minor at most.
 */
function rowChangeSize(
  entity: string,
  op: RevisionChange["op"],
  fields: readonly string[],
  onCorrection = false
): MethodChangeSize | null {
  if (STRUCTURE_ENTITIES.has(entity) && !onCorrection) {
    if (op !== "update") return "Major";
    if (fields.some((f) => PLACE_FIELDS.has(f))) return "Major";
  }
  if (TEXT_ENTITIES.has(entity)) return "Patch";
  if (op !== "update") return "Minor";
  if (fields.length === 0) return null;
  const text = TEXT_FIELDS[entity];
  return text && fields.every((f) => text.has(f)) ? "Patch" : "Minor";
}

/**
 * PURE. How big a commit is. Major: a routing operation or step added,
 * removed, moved, reordered or turned off or on. Patch: only the words an
 * operator reads (an operation's name and work instruction, a step's name and
 * description, slides, a correction's name and description). Minor: anything
 * else, a correction's own rows and its triggers included. Null when nothing
 * changed.
 */
export function changeSizeOf(
  changes: readonly RevisionChange[]
): MethodChangeSize | null {
  return largest(
    changes.map((c) =>
      rowChangeSize(
        c.entity,
        c.op,
        Object.keys(c.fields ?? {}),
        c.correctionId !== undefined
      )
    )
  );
}

/**
 * PURE. How big a changeset not yet committed is: a draft under review, or a
 * change request's. The rules of `changeSizeOf`, which read only each
 * change's row, kind and changed fields.
 */
export function changeSizeOfChangeset(
  changes: readonly MethodChange[]
): MethodChangeSize | null {
  return changeSizeOf(
    changes.map((change): RevisionChange => ({
      entity: change.entity,
      lineageId: "lineageId" in change ? (change.lineageId ?? "") : "",
      op: change.op,
      ...(change.level && { correctionId: "" }),
      fields:
        "fields" in change
          ? Object.fromEntries(
              Object.entries(change.fields).map(([field, after]) => [
                field,
                { before: undefined, after }
              ])
            )
          : undefined
    }))
  );
}

/**
 * PURE. How big the change from one released version to the next is, by the
 * rules of `changeSizeOf`, pairing rows on their lineage. Links between parts,
 * tools and steps are Minor. A correction's own rows pair under its name and,
 * as in a commit, are Minor at most.
 */
export function changeSizeBetween(
  base: MethodSnapshot,
  next: MethodSnapshot
): MethodChangeSize | null {
  const sizes = contentChangeSizes(base, next, false);
  for (const name of correctionRowNames(base, next)) {
    sizes.push(
      ...contentChangeSizes(
        base.correctionRows?.[name] ?? EMPTY_CONTENT,
        next.correctionRows?.[name] ?? EMPTY_CONTENT,
        true
      )
    );
  }
  for (const change of correctionSnapshotChanges(base, next)) {
    sizes.push(
      rowChangeSize(change.entity, change.op, Object.keys(change.fields ?? {}))
    );
  }
  return largest(sizes);
}

/** The names of the corrections either snapshot holds own rows of. */
function correctionRowNames(base: MethodSnapshot, next: MethodSnapshot) {
  return [
    ...new Set([
      ...Object.keys(base.correctionRows ?? {}),
      ...Object.keys(next.correctionRows ?? {})
    ])
  ].sort();
}

/** Each row's and link's change size between two levels' content; a correction's own rows are Minor at most. */
function contentChangeSizes(
  base: SnapshotContent,
  next: SnapshotContent,
  onCorrection: boolean
): (MethodChangeSize | null)[] {
  const same = sameContent;
  const sizes: (MethodChangeSize | null)[] = [];
  for (const entity of METHOD_ROW_ENTITIES) {
    const before = new Map(
      (base.rows[entity] ?? []).map((row) => [String(row.lineage), row])
    );
    const after = new Map(
      (next.rows[entity] ?? []).map((row) => [String(row.lineage), row])
    );
    for (const [lineage, row] of after) {
      const old = before.get(lineage);
      if (!old) {
        sizes.push(rowChangeSize(entity, "create", [], onCorrection));
        continue;
      }
      const keys = new Set([...Object.keys(old), ...Object.keys(row)]);
      const fields = [...keys].filter(
        (key) =>
          key !== "lineage" &&
          !same(snapshotValue(old, key), snapshotValue(row, key))
      );
      // A snapshot names a step's operation `operation`.
      sizes.push(
        rowChangeSize(
          entity,
          "update",
          fields.map((f) => (f === "operation" ? "operationId" : f)),
          onCorrection
        )
      );
    }
    for (const lineage of before.keys()) {
      if (!after.has(lineage))
        sizes.push(rowChangeSize(entity, "delete", [], onCorrection));
    }
  }
  const links = ["toolSteps", "materialSteps", "materialUses"] as const;
  for (const key of links) {
    if (!same(base[key], next[key])) sizes.push("Minor");
  }
  return sizes;
}

/** PURE. The corrections and triggers one snapshot changes from another, paired by the correction's name. */
function correctionSnapshotChanges(
  base: MethodSnapshot,
  next: MethodSnapshot
): RevisionChange[] {
  const same = sameContent;
  const changes: RevisionChange[] = [];
  const before = new Map((base.corrections ?? []).map((c) => [c.name, c]));
  const after = new Map((next.corrections ?? []).map((c) => [c.name, c]));
  const fieldsOf = (
    keys: Iterable<string>,
    from: Record<string, unknown> | undefined,
    to: Record<string, unknown> | undefined
  ) =>
    Object.fromEntries(
      [...keys].map((key) => [
        key,
        { before: from?.[key] ?? null, after: to?.[key] ?? null }
      ])
    );
  for (const [name, row] of after) {
    const old = before.get(name);
    if (!old) {
      changes.push({
        entity: "correction",
        lineageId: name,
        op: "create",
        fields: fieldsOf(Object.keys(row), undefined, row)
      });
      continue;
    }
    // `targetStep` is only there when set: read both sides' keys.
    const changed = [
      ...new Set([...Object.keys(old), ...Object.keys(row)])
    ].filter(
      (key) =>
        !same(
          (old as Record<string, unknown>)[key],
          (row as Record<string, unknown>)[key]
        )
    );
    if (changed.length > 0) {
      changes.push({
        entity: "correction",
        lineageId: name,
        op: "update",
        fields: fieldsOf(changed, old, row)
      });
    }
  }
  for (const name of before.keys()) {
    if (!after.has(name))
      changes.push({ entity: "correction", lineageId: name, op: "delete" });
  }
  const triggerKey = (t: SnapshotCorrectionTrigger) =>
    `${t.step}:${t.listValue ?? t.measurementCondition}`;
  const was = new Map(
    (base.correctionTriggers ?? []).map((t) => [triggerKey(t), t])
  );
  const now = new Map(
    (next.correctionTriggers ?? []).map((t) => [triggerKey(t), t])
  );
  for (const [key, trigger] of now) {
    const old = was.get(key);
    if (!old || old.correction !== trigger.correction) {
      changes.push({
        entity: "correctionTrigger",
        lineageId: key,
        op: old ? "update" : "create",
        fields: {
          correction: {
            before: old?.correction ?? null,
            after: trigger.correction
          }
        }
      });
    }
  }
  for (const key of was.keys()) {
    if (!now.has(key))
      changes.push({
        entity: "correctionTrigger",
        lineageId: key,
        op: "delete"
      });
  }
  return changes;
}

/**
 * PURE. The change from one version of an item's method to another, as the
 * entries a commit's history keeps, pairing rows on their lineage. A
 * reference to another row is that row's lineage, under the column a commit
 * names (`operationId`, `methodOperationId`, `stepId`). A link is named as the
 * planner names it: `tool:step`, `material:step`, `kitMaterial:item:step`.
 * A correction's own rows carry the correction's name as `correctionId`.
 */
export function snapshotChanges(
  base: MethodSnapshot,
  next: MethodSnapshot
): RevisionChange[] {
  const ownRows = correctionRowNames(base, next).flatMap((name) =>
    contentChanges(
      base.correctionRows?.[name] ?? EMPTY_CONTENT,
      next.correctionRows?.[name] ?? EMPTY_CONTENT
    ).map((change) => ({ ...change, correctionId: name }))
  );
  return [
    ...contentChanges(base, next),
    ...correctionSnapshotChanges(base, next),
    ...ownRows
  ];
}

/** One version of an item's method, as the rule about its one draft reads it. */
export type MethodVersionState = {
  id: string;
  status: "Draft" | "Active" | "Archived";
  changeOrderId: string | null;
};

/** The item's one draft. */
export function openMethodDraft<T extends MethodVersionState>(
  versions: readonly T[],
  except?: string | null
): T | undefined {
  return versions.find(
    (version) => version.status === "Draft" && version.id !== except
  );
}

/**
 * PURE. Why a new Draft may not be started on an item with these versions, as
 * words for the person, or null. An item has one draft at a time, when
 * `oneDraft` asks.
 */
export function newDraftRefusal(
  versions: readonly MethodVersionState[],
  args: {
    oneDraft: boolean;
    releasedId: string | null;
  }
): string | null {
  if (!args.oneDraft) return null;
  const open = openMethodDraft(versions, args.releasedId);
  if (!open) return null;
  return open.changeOrderId
    ? "This item already has a draft, owned by a change notice. Release or cancel that notice first."
    : "This item already has a draft. Release it or discard it before starting another.";
}

// With every object's keys in one order: a snapshot read back from the
// database has its keys reordered, and that is not a change.
const inKeyOrder = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(inKeyOrder)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [
              key,
              inKeyOrder((value as Record<string, unknown>)[key])
            ])
        )
      : value;

/** Whether two snapshot values hold the same content, whatever order their keys are in. */
function sameContent(a: unknown, b: unknown): boolean {
  return (
    JSON.stringify(inKeyOrder(a ?? null)) ===
    JSON.stringify(inKeyOrder(b ?? null))
  );
}

// Where an operation sits and whether it runs: neither is what it does.
const OPERATION_PLACE_FIELDS = new Set(["lineage", "order", "active"]);

const CORRECTION_RETURN_TO = new Set<string>(correctionReturnTo);

/**
 * Everything each operation of one level holds, by the operation's lineage,
 * as text two versions compare: its own fields, and its steps, slides, tools,
 * parameters, parts and points of use. A row belongs to the operation it
 * names, a slide or a link to its step's operation.
 */
function operationContents(content: SnapshotContent): Map<string, string> {
  const held = new Map<string, unknown[]>(
    content.rows.operation.map((row) => [
      String(row.lineage),
      [
        Object.entries(row)
          .filter(([field]) => !OPERATION_PLACE_FIELDS.has(field))
          .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      ]
    ])
  );
  const operationOfStep = new Map(
    content.rows.step.map((row) => [String(row.lineage), row.operation])
  );
  const hold = (operation: unknown, entry: unknown) => {
    if (typeof operation === "string") held.get(operation)?.push(entry);
  };
  for (const entity of ["step", "tool", "parameter", "material"] as const) {
    for (const row of content.rows[entity]) hold(row.operation, [entity, row]);
  }
  for (const row of content.rows.slide) {
    hold(operationOfStep.get(String(row.step)), ["slide", row]);
  }
  for (const links of [
    content.toolSteps,
    content.materialSteps,
    content.materialUses
  ]) {
    for (const link of links) hold(operationOfStep.get(link.step), link);
  }
  return new Map(
    [...held].map(([lineage, entries]) => [
      lineage,
      JSON.stringify(inKeyOrder(entries))
    ])
  );
}

/**
 * PURE. The operations a version changed from the one it replaces, by
 * lineage: an operation whose own fields, steps, slides, tools, parameters,
 * parts or points of use differ. A row moved from one operation to another
 * changed both. An operation only moved, or switched on or off, did not
 * change, and neither did one the replaced version does not have. A
 * correction's own operations are compared with that correction's.
 */
export function changedOperationLineages(
  base: MethodSnapshot,
  next: MethodSnapshot
): string[] {
  const levels: [SnapshotContent, SnapshotContent][] = [
    [base, next],
    ...correctionRowNames(base, next).map(
      (name): [SnapshotContent, SnapshotContent] => [
        base.correctionRows?.[name] ?? EMPTY_CONTENT,
        next.correctionRows?.[name] ?? EMPTY_CONTENT
      ]
    )
  ];
  return levels.flatMap(([was, now]) => {
    const before = operationContents(was);
    return [...operationContents(now)].flatMap(([lineage, content]) => {
      const old = before.get(lineage);
      return old !== undefined && old !== content ? [lineage] : [];
    });
  });
}

/** The rows and links one level's content changes from another, paired on lineage. */
function contentChanges(
  base: SnapshotContent,
  next: SnapshotContent
): RevisionChange[] {
  const same = sameContent;
  const column = (entity: MethodRowEntity, key: string) =>
    key === "operation"
      ? entity === "material"
        ? METHOD_ROOT_TABLES.make.materialOperation
        : "operationId"
      : key === "step"
        ? "stepId"
        : key;
  const fieldsOf = (
    entity: MethodRowEntity,
    keys: Iterable<string>,
    before: Record<string, unknown> | undefined,
    after: Record<string, unknown> | undefined
  ) =>
    Object.fromEntries(
      [...keys]
        .filter((key) => key !== "lineage")
        .map((key) => [
          column(entity, key),
          {
            before: before ? (snapshotValue(before, key) ?? null) : null,
            after: after ? (snapshotValue(after, key) ?? null) : null
          }
        ])
    );

  const changes: RevisionChange[] = [];
  for (const entity of METHOD_ROW_ENTITIES) {
    const before = new Map(
      (base.rows[entity] ?? []).map((row) => [String(row.lineage), row])
    );
    for (const row of next.rows[entity] ?? []) {
      const lineageId = String(row.lineage);
      const old = before.get(lineageId);
      if (!old) {
        changes.push({
          entity,
          lineageId,
          op: "create",
          fields: fieldsOf(entity, Object.keys(row), undefined, row)
        });
        continue;
      }
      const changed = [...new Set([...Object.keys(old), ...Object.keys(row)])]
        .filter((key) => key !== "lineage")
        .filter(
          (key) => !same(snapshotValue(old, key), snapshotValue(row, key))
        );
      if (changed.length > 0) {
        changes.push({
          entity,
          lineageId,
          op: "update",
          fields: fieldsOf(entity, changed, old, row)
        });
      }
    }
    const after = new Set(
      (next.rows[entity] ?? []).map((row) => String(row.lineage))
    );
    for (const lineageId of before.keys()) {
      if (!after.has(lineageId)) {
        changes.push({ entity, lineageId, op: "delete" });
      }
    }
  }

  const links = [
    {
      entity: "toolStep",
      rows: (s: SnapshotContent) =>
        s.toolSteps.map((l) => ({ key: `${l.tool}:${l.step}`, quantity: null }))
    },
    {
      entity: "materialStep",
      rows: (s: SnapshotContent) =>
        s.materialSteps.map((l) => ({
          key: `${l.material}:${l.step}`,
          quantity: l.quantity
        }))
    },
    {
      entity: "materialUse",
      rows: (s: SnapshotContent) =>
        s.materialUses.map((u) => ({
          key: `${u.kitMaterial}:${u.itemId}:${u.step}`,
          quantity: u.quantity
        }))
    }
  ] as const;
  for (const link of links) {
    const was = new Map(link.rows(base).map((l) => [l.key, l.quantity]));
    const now = new Map(link.rows(next).map((l) => [l.key, l.quantity]));
    for (const [key, quantity] of now) {
      if (!was.has(key)) {
        changes.push({
          entity: link.entity,
          lineageId: key,
          op: "create",
          fields: { quantity: { before: null, after: quantity } }
        });
      } else if (!same(was.get(key), quantity)) {
        changes.push({
          entity: link.entity,
          lineageId: key,
          op: "update",
          fields: { quantity: { before: was.get(key), after: quantity } }
        });
      }
    }
    for (const key of was.keys()) {
      if (!now.has(key)) {
        changes.push({ entity: link.entity, lineageId: key, op: "delete" });
      }
    }
  }
  return changes;
}

/** A snapshot row's field. A snapshot taken before rows could be made invisible has no `active`: its rows were all visible. */
function snapshotValue(row: Record<string, unknown>, key: string): unknown {
  return key === "active" ? (row.active ?? true) : row[key];
}

/** PURE. The label after a release of `size`: `1.2.3` → Minor → `1.3.0`. An unreadable label starts at `1.0.0`. */
export function bumpVersionLabel(
  label: string | null | undefined,
  size: MethodChangeSize
): string {
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(label ?? "");
  if (!parts) return "1.0.0";
  const [major, minor, patch] = parts.slice(1).map(Number) as [
    number,
    number,
    number
  ];
  if (size === "Major") return `${major + 1}.0.0`;
  if (size === "Minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

/** A released version's label as people read it (`v1.3.0`); null before its first release, when screens show its number. */
export function methodVersionLabel(method: {
  versionLabel?: string | null;
}): string | null {
  return method.versionLabel ? `v${method.versionLabel}` : null;
}

type RowWrites = {
  inserts: MethodRow[];
  updates: { id: string; data: Record<string, unknown> }[];
  deletes: string[];
};

export type MethodPlan = {
  rows: Record<MethodRowEntity, RowWrites>;
  toolSteps: { inserts: MethodToolStep[]; deletes: MethodToolStep[] };
  materialSteps: {
    inserts: MethodMaterialStep[];
    updates: MethodMaterialStep[];
    deletes: MethodMaterialStep[];
  };
  materialUses: {
    inserts: MethodMaterialUse[];
    updates: { id: string; quantity: number }[];
    deletes: string[];
  };
  /** A routing document's corrections and triggers; empty on any other. */
  corrections: CorrectionWrites<MethodCorrectionRow>;
  correctionTriggers: CorrectionWrites<MethodCorrectionTriggerRow>;
  changes: RevisionChange[];
  refusals: MethodRefusal[];
  /** The id and lineage id of each row the changeset created, by its ref. A correction's or trigger's lineage id is its id. */
  created: Record<string, { id: string; lineageId: string }>;
};

type CorrectionWrites<R> = {
  inserts: R[];
  updates: { id: string; data: Partial<R> }[];
  deletes: string[];
};

/** The prefix `id()` gives each table's rows, so a planned id looks like a database one. */
const METHOD_ID_PREFIX: Record<
  MethodRootType,
  Record<MethodRowEntity, string>
> = {
  make: {
    operation: "mop",
    step: "mos",
    slide: "slide",
    parameter: "mopp",
    tool: "mot",
    material: "mmat"
  },
  quote: {
    operation: "qo",
    step: "qoa",
    slide: "slide",
    parameter: "qop",
    tool: "qot",
    material: "qmat"
  },
  job: {
    operation: "jo",
    step: "jos",
    slide: "slide",
    parameter: "jop",
    tool: "jot",
    material: "jmat"
  }
};

/**
 * The column that places a row among its siblings. An operation's tools share
 * one line of numbers with its materials: the editor lists them together.
 */
const ORDER_COLUMN: Partial<Record<MethodRowEntity, string>> = {
  operation: "order",
  material: "order",
  tool: "order",
  step: "sortOrder",
  slide: "sortOrder"
};

/**
 * PURE. The field a conflict check names for `field` of `entity`: its order
 * column is its place, `position`, as a move is, so a reorder sent as an
 * update meets a reorder recorded as a move.
 */
export function conflictField(entity: MethodEntity, field: string): string {
  const row = entity === "workInstruction" ? "operation" : entity;
  const column = (ORDER_COLUMN as Partial<Record<string, string>>)[row];
  return column === field ? "position" : field;
}

/**
 * The fields a changeset may write. Everything else (ids, parents, quantities
 * the floor writes) is the engine's. A correction names the routing operation
 * it goes back to as `targetOperation`, the step it starts at as `targetStep`, and a trigger its correction as
 * `correction`, each an `EntityRef`; a trigger's step is its `parent`.
 */
export const EDITABLE_FIELDS: Record<
  MethodRowEntity | MethodCorrectionEntity,
  readonly string[]
> = {
  correction: [
    "name",
    "description",
    "returnTo",
    "targetOperation",
    "targetStep",
    "maxAttempts",
    "order"
  ],
  correctionTrigger: ["correction", "listValue", "measurementCondition"],
  operation: [
    "description",
    "processId",
    "workCenterId",
    "operationType",
    "operationOrder",
    "setupTime",
    "setupUnit",
    "laborTime",
    "laborUnit",
    "machineTime",
    "machineUnit",
    "operationSupplierProcessId",
    "operationMinimumCost",
    "operationLeadTime",
    "operationUnitCost",
    "workInstruction",
    "procedureId",
    "assemblyInstructionId",
    "inspectionDocumentId",
    "tags",
    "customFields"
  ],
  step: [
    "name",
    "required",
    "type",
    "unitOfMeasureCode",
    "minValue",
    "maxValue",
    "listValues",
    "fileTypes",
    "description",
    "photoCaptures",
    "inspectionSpec",
    "key"
  ],
  slide: ["imagePath", "caption", "size", "annotations", "modelUploadId"],
  parameter: ["key", "value"],
  tool: ["toolId", "quantity"],
  material: [
    "itemId",
    "itemType",
    "methodType",
    "quantity",
    "scrapQuantity",
    "unitOfMeasureCode",
    "kit",
    "customFields"
  ]
};

/** The fields a row cannot be saved without: the table's NOT NULL columns with no default. */
const REQUIRED_FIELDS: Record<MethodRowEntity, readonly string[]> = {
  operation: ["processId"],
  step: ["name", "type"],
  slide: [],
  parameter: ["key", "value"],
  tool: ["toolId"],
  material: ["itemId", "quantity", "unitOfMeasureCode"]
};

/** The rates a quote or job operation keeps; an item method's operation has no rate columns. */
const OPERATION_RATE_FIELDS = ["laborRate", "machineRate", "overheadRate"];

/**
 * Fields only some root types' tables have. Each list matches the table's
 * columns (`DOCUMENT_COLUMNS` in `items.service.ts`): a field a table lacks
 * is refused as `unknown_field` instead of failing the insert.
 */
const ROOT_EDITABLE_FIELDS: Partial<
  Record<MethodRootType, Partial<Record<MethodRowEntity, readonly string[]>>>
> = {
  make: {
    // Off: kept on the method, left off the jobs and quotes made from it.
    operation: ["active"],
    step: ["active"],
    material: ["materialMakeMethodId", "sourcingType", "storageUnitIds", "tags"]
  },
  quote: {
    operation: OPERATION_RATE_FIELDS,
    material: [
      "description",
      "unitCost",
      "unitCostSource",
      "storageUnitId",
      "tags"
    ]
  },
  job: {
    operation: OPERATION_RATE_FIELDS,
    material: [
      "description",
      "unitCost",
      "storageUnitId",
      "estimatedQuantity",
      "requiresBatchTracking",
      "requiresSerialTracking"
    ]
  }
};

/** Fields a create of one root type's row must also name. */
const ROOT_REQUIRED_FIELDS: Partial<
  Record<MethodRootType, Partial<Record<MethodRowEntity, readonly string[]>>>
> = {
  quote: { material: ["description"] },
  job: { material: ["description"] }
};

/**
 * Whether a change on a root of `type` may write `field` of `entity`: the
 * method tables of items, quotes and jobs do not hold the same columns.
 */
export function canWriteField(
  type: MethodRootType,
  entity: MethodRowEntity | MethodCorrectionEntity,
  field: string
) {
  if (entity === "correction" || entity === "correctionTrigger")
    return type === "make" && EDITABLE_FIELDS[entity].includes(field);
  return (
    EDITABLE_FIELDS[entity].includes(field) ||
    (ROOT_EDITABLE_FIELDS[type]?.[entity]?.includes(field) ?? false)
  );
}

/**
 * The fields a part line takes from the item picked for it: its type, unit
 * and, where the line has a description of its own (quote and job lines), its
 * name. Adding a part and changing a part's item both use it.
 */
export function partFieldsOf(
  item: {
    id: string;
    name: string;
    type: string;
    unitOfMeasureCode: string | null;
  },
  rootType: MethodRootType
) {
  return {
    itemId: item.id,
    itemType: item.type,
    ...(item.unitOfMeasureCode && {
      unitOfMeasureCode: item.unitOfMeasureCode
    }),
    ...(canWriteField(rootType, "material", "description") && {
      description: item.name
    })
  };
}

/**
 * PURE. Whether a part line is a kit because its part is one. A part flagged
 * Loose Kit is a tote of parts: a line that makes it to order issues its
 * parts into the job, as there is nothing to build. The line's own Kit switch
 * is then on without asking again; it stays a choice for a part with no flag.
 */
export function isKitByItem(
  item: { looseKit?: boolean | null } | null | undefined,
  methodType: unknown
): boolean {
  return item?.looseKit === true && methodType === "Make to Order";
}

/** What a material line takes from its item when the change does not say. */
export type MaterialItemDefaults = {
  itemTrackingType: string | null;
  defaultMethodType: string | null;
  unitCost: number | null;
  /** The item's storage unit at the job's location; null off a job. */
  storageUnitId: string | null;
  /** The item's `activeMakeMethods` version: Active, else its newest Draft. */
  makeMethodId: string | null;
};

/**
 * Fills a material line from its item, as the old bill of material editors
 * did, so every caller (the editor, MCP, the API) writes the same row:
 *
 * - a new line with no method type, unit cost or storage unit takes the item's,
 *   where its root's table has that column;
 * - a job line always takes the item's batch and serial tracking, on create
 *   and when its item changes, because issuing and returning stock read them;
 * - an item method's line made to order links its item's method version when
 *   it is created or its Source changes, and unlinks when it stops being made.
 */
export function withItemDefaults(
  type: MethodRootType,
  changes: readonly MethodChange[],
  defaults: ReadonlyMap<string, MaterialItemDefaults>,
  itemIdOf: (lineageId: string) => string | undefined = () => undefined
): MethodChange[] {
  const writes = (field: string) => canWriteField(type, "material", field);
  return changes.map((change) => {
    if (change.entity !== "material") return change;
    if (change.op !== "create" && change.op !== "update") return change;
    const named = change.fields.itemId;
    const itemId =
      typeof named === "string" ? named : sourceChangeItemId(change, itemIdOf);
    const item = itemId ? defaults.get(itemId) : undefined;
    if (!item) return change;
    const fields = { ...change.fields };
    if (change.op === "create") {
      if (fields.methodType == null && item.defaultMethodType)
        fields.methodType = item.defaultMethodType;
      if (
        writes("unitCost") &&
        fields.unitCost == null &&
        item.unitCost != null
      )
        fields.unitCost = item.unitCost;
      if (
        writes("storageUnitId") &&
        !fields.storageUnitId &&
        item.storageUnitId
      )
        fields.storageUnitId = item.storageUnitId;
    }
    // A made line builds from its item's own method. Without the link the
    // line shows no method, and a kit line shows no parts to place.
    if (
      writes("materialMakeMethodId") &&
      !("materialMakeMethodId" in change.fields) &&
      fields.methodType !== undefined
    )
      fields.materialMakeMethodId =
        fields.methodType === "Make to Order" ? item.makeMethodId : null;
    if (typeof named === "string" && writes("requiresBatchTracking")) {
      fields.requiresBatchTracking = item.itemTrackingType === "Batch";
      fields.requiresSerialTracking = item.itemTrackingType === "Serial";
    }
    return { ...change, fields };
  });
}

/** The item of a line whose Source alone changes, which the change does not name. */
function sourceChangeItemId(
  change: MethodChange,
  itemIdOf: (lineageId: string) => string | undefined
): string | undefined {
  if (change.op !== "update" || !("methodType" in change.fields))
    return undefined;
  return itemIdOf(change.lineageId);
}

/** The items that material creates and item changes name, for one read. */
export function materialItemIds(
  changes: readonly MethodChange[],
  itemIdOf: (lineageId: string) => string | undefined = () => undefined
): string[] {
  const ids = new Set<string>();
  for (const change of changes) {
    if (change.entity !== "material") continue;
    if (change.op !== "create" && change.op !== "update") continue;
    const itemId =
      typeof change.fields.itemId === "string"
        ? change.fields.itemId
        : sourceChangeItemId(change, itemIdOf);
    if (itemId) ids.add(itemId);
  }
  return [...ids];
}

const toolStepKey = (toolId: string, stepId: string) => `${toolId}|${stepId}`;
/** A step link's quantity: absent or null is the line's whole quantity. */
const linkQuantity = (value: unknown) =>
  value === undefined || value === null ? null : Number(value);

const materialStepKey = (materialId: string, stepId: string) =>
  `${materialId}|${stepId}`;

function rowEntity(entity: MethodEntity): MethodRowEntity | null {
  if (entity === "workInstruction") return "operation";
  return (METHOD_ROW_ENTITIES as readonly string[]).includes(entity)
    ? (entity as MethodRowEntity)
    : null;
}

/** A step's fields only an Inspection step keeps: a step of another type holds none. */
export const INSPECTION_STEP_FIELDS = [
  "photoCaptures",
  "inspectionSpec"
] as const;

type ProcedureStepType = Database["public"]["Enums"]["procedureStepType"];

/**
 * PURE. A step change's key, photos and inspection spec as they are stored,
 * by the rules the MES and the record API read them with: a key is trimmed
 * (empty is none) and has no spaces; a photo list and a spec are checked
 * whole, an empty one is none, and a step that is not an Inspection keeps
 * neither. `type` is the step's type after the change. Each refusal is a
 * message naming the field.
 */
export function stepFieldsAsStored(
  type: unknown,
  fields: Readonly<Record<string, unknown>>
): { fields: Record<string, unknown>; refusals: string[] } {
  const out: Record<string, unknown> = { ...fields };
  const refusals: string[] = [];
  const stepType =
    typeof type === "string" ? (type as ProcedureStepType) : null;
  const firstIssue = (error: { issues: { message: string }[] }) =>
    error.issues[0]?.message ?? "Invalid value";
  if ("key" in fields) {
    const key = fields.key;
    const stored =
      typeof key === "string" || key === null ? stepKeyColumn(key).key : key;
    if (stored === null || stored === undefined) out.key = null;
    else if (!inspectionKeySchema.safeParse(stored).success)
      refusals.push(`Key: ${KEY_MESSAGE}`);
    else out.key = stored;
  }
  if ("photoCaptures" in fields) {
    const value = fields.photoCaptures;
    const parsed =
      value === null || value === undefined
        ? null
        : photoCapturesSchema.safeParse(value);
    if (parsed && !parsed.success)
      refusals.push(`Photos: ${firstIssue(parsed.error)}`);
    else out.photoCaptures = stepPhotoCaptures(stepType, parsed?.data ?? null);
  }
  if ("inspectionSpec" in fields) {
    const value = fields.inspectionSpec;
    const parsed =
      value === null || value === undefined
        ? null
        : inspectionSpecSchema.safeParse(value);
    if (parsed && !parsed.success)
      refusals.push(`Inspection spec: ${firstIssue(parsed.error)}`);
    else
      out.inspectionSpec = stepInspectionSpec(stepType, parsed?.data ?? null);
  }
  return { fields: out, refusals };
}

/**
 * PURE. Whether an operation may run at a work center: true with no work
 * center or no process, or when the work center runs the process.
 * `processesOf` lists the processes a work center runs; undefined (not known)
 * passes. The commit applies it (`work_center_process`); the editor warns
 * with it.
 */
export function workCenterRunsProcess(
  workCenterId: string | null | undefined,
  processId: string | null | undefined,
  processesOf: (
    workCenterId: string
  ) => ReadonlySet<string> | readonly string[] | null | undefined
): boolean {
  if (!workCenterId || !processId) return true;
  const processes = processesOf(workCenterId);
  if (!processes) return true;
  return "has" in processes
    ? processes.has(processId)
    : processes.includes(processId);
}

/** What a plan reads beyond the document. Absent: that rule is not checked. */
export type MethodPlanContext = {
  newId: (prefix: string) => string;
  /** The processes each work center a changeset names or keeps runs, by work center id: an empty set runs none. */
  workCenterProcesses?: ReadonlyMap<string, ReadonlySet<string>>;
  /** The parts in a kit line the changeset creates, by the create's ref and then the item's id. */
  newKitContents?: ReadonlyMap<string, ReadonlyMap<string, number>>;
};

/**
 * Plan a changeset against a method document: the row writes, the history
 * entries and every refusal. Pure: the commit engine runs it on rows it read
 * under lock, and the editor's review shows the same entries.
 *
 * Each change applies to a working copy of the document; the writes are the
 * difference between the copy and the document. A moved step's tools and parts
 * follow it once every change has applied, so moving several steps together
 * is judged as one move.
 */
export function planMethodChange(
  doc: MethodDocument,
  changes: readonly MethodChange[],
  ctx: MethodPlanContext
): MethodPlan {
  const type = doc.root.type;
  const t = METHOD_ROOT_TABLES[type];
  const refusals: MethodRefusal[] = [];
  const entries: RevisionChange[] = [];
  const created: MethodPlan["created"] = {};
  const createdEntity = new Map<string, MethodEntity>();

  // The working copy: rows by id, and an index from lineage to id.
  const rows = {} as Record<MethodRowEntity, Map<string, MethodRow>>;
  const lineage = {} as Record<MethodRowEntity, Map<string, string>>;
  for (const entity of METHOD_ROW_ENTITIES) {
    rows[entity] = new Map(doc.rows[entity].map((row) => [row.id, { ...row }]));
    lineage[entity] = new Map(
      doc.rows[entity].map((row) => [row.lineageId, row.id])
    );
  }
  const toolSteps = new Map(
    doc.toolSteps.map((link) => [toolStepKey(link.toolId, link.stepId), link])
  );
  const materialSteps = new Map(
    doc.materialSteps.map((link) => [
      materialStepKey(link.materialId, link.stepId),
      { ...link }
    ])
  );
  const uses = new Map(doc.materialUses.map((use) => [use.id, { ...use }]));
  const recorded = doc.recorded;
  // The operation each step was on before the changeset, for the steps that moved.
  const stepFrom = new Map<string, string>();
  // Tools moved by a change: their links are settled once every move is in.
  const toolsMoved = new Set<string>();
  // The numbers the operations had before the changeset: a reorder hands
  // them out again in the new order.
  const operationNumbers = new Map(
    doc.rows.operation.map((row) => [row.id, Number(row.order)])
  );
  // A routing document's corrections and their triggers, by id.
  const correctionRows = doc.correctionRows;
  const corrections = new Map(
    (correctionRows?.correction ?? []).map((row) => [row.id, { ...row }])
  );
  const triggers = new Map(
    (correctionRows?.correctionTrigger ?? []).map((row) => [row.id, { ...row }])
  );
  // What a change wrote: each is checked whole once every change is in.
  const correctionsWritten = new Set<string>();
  // Of those, the ones a change named: a clash is the renamed one's to fix.
  const correctionsNamed = new Set<string>();
  const triggersWritten = new Set<string>();
  // Steps whose results changed: a trigger on a result they no longer have goes.
  const stepsReshaped = new Set<string>();
  // Operations whose process a change set, and those whose work center one named.
  const processChanged = new Set<string>();
  const workCenterNamed = new Set<string>();

  const refuse = (
    code: MethodRefusalCode,
    entity: MethodEntity,
    key: string,
    message: string
  ) => refusals.push({ code, entity, key, message });
  const lin = (entity: MethodRowEntity, id: string) =>
    rows[entity].get(id)?.lineageId ?? id;
  const linkKey = {
    toolStep: (link: MethodToolStep) =>
      `${lin("tool", link.toolId)}:${lin("step", link.stepId)}`,
    materialStep: (link: { materialId: string; stepId: string }) =>
      `${lin("material", link.materialId)}:${lin("step", link.stepId)}`,
    materialUse: (use: MethodMaterialUse) =>
      `${lin("material", use.kitMaterialId)}:${use.itemId}:${lin("step", use.stepId)}`
  };

  const resolve = (
    entity: MethodRowEntity,
    ref: EntityRef | undefined
  ): string | undefined => {
    if (!ref) return undefined;
    if ("lineageId" in ref) return lineage[entity].get(ref.lineageId);
    return createdEntity.get(ref.ref) === entity
      ? created[ref.ref]?.id
      : undefined;
  };

  /**
   * The rows `row` is ordered among: an operation's or a material's across the
   * method, a step's or a parameter's on its operation, a slide's on its step,
   * and a tool's among its operation's parts and tools (one line of numbers).
   */
  const siblingsOf = (entity: MethodRowEntity, row: MethodRow): MethodRow[] => {
    const parent =
      entity === "operation" || entity === "material"
        ? null
        : entity === "slide"
          ? (["stepId", row.stepId] as const)
          : (["operationId", row.operationId] as const);
    const column = ORDER_COLUMN[entity]!;
    const candidates =
      entity === "tool"
        ? [
            ...rows.tool.values(),
            ...[...rows.material.values()].filter(
              (material) => material[t.materialOperation] === row.operationId
            )
          ].filter((other) => other[column] != null)
        : [...rows[entity].values()];
    return candidates
      .filter(
        (other) =>
          other.id !== row.id &&
          (!parent ||
            (entity === "tool" && rows.material.has(other.id)) ||
            other[parent[0]] === parent[1])
      )
      .sort(
        (a, b) =>
          Number(a[column]) - Number(b[column]) || a.id.localeCompare(b.id)
      );
  };

  /** The order that puts a tool last among its operation's parts and tools. */
  const lastInOperation = (tool: MethodRow) =>
    orderFor("tool", tool, undefined);

  /** The order that puts `row` after `after` (null: first; undefined: last). */
  const orderFor = (
    entity: MethodRowEntity,
    row: MethodRow,
    after: string | null | undefined
  ) => {
    const column = ORDER_COLUMN[entity]!;
    const siblings = siblingsOf(entity, row);
    if (siblings.length === 0) return 1;
    if (after === undefined) return Number(siblings.at(-1)![column]) + 1;
    if (after === null) return Number(siblings[0]![column]) - 1;
    const index = siblings.findIndex((s) => s.id === after);
    const prev = Number(siblings[index]![column]);
    const next = siblings[index + 1];
    return next ? (prev + Number(next[column])) / 2 : prev + 1;
  };

  const positionAfter = (
    entity: MethodRowEntity,
    position: { after: EntityRef | null } | undefined
  ): { after: string | null | undefined; ok: boolean } => {
    if (!position) return { after: undefined, ok: true };
    if (position.after === null) return { after: null, ok: true };
    const id = resolve(entity, position.after);
    return { after: id ?? null, ok: id !== undefined };
  };

  const editable = (
    entity: MethodRowEntity,
    fields: Record<string, unknown>,
    key: string,
    report: MethodEntity
  ) => {
    const unknown = Object.keys(fields).filter(
      (f) => !canWriteField(type, entity, f) && f !== ORDER_COLUMN[entity]
    );
    for (const field of unknown) {
      refuse(
        "unknown_field",
        report,
        key,
        `${field} is not a field a change can write`
      );
    }
    return unknown.length === 0;
  };
  // A create names every required field; an update may not empty one.
  const complete = (
    entity: MethodRowEntity,
    fields: Record<string, unknown>,
    key: string,
    report: MethodEntity,
    creating: boolean
  ) => {
    const missing = [
      ...REQUIRED_FIELDS[entity],
      ...(ROOT_REQUIRED_FIELDS[type]?.[entity] ?? [])
    ].filter(
      (f) =>
        (creating || f in fields) &&
        (fields[f] === undefined || fields[f] === null || fields[f] === "")
    );
    for (const field of missing) {
      refuse("required_field", report, key, `${field} is required`);
    }
    return missing.length === 0;
  };

  // Deletes, with what goes with each row. Every removed row is one history entry.
  const removeUse = (id: string, auto: boolean) => {
    const use = uses.get(id);
    if (!use) return;
    uses.delete(id);
    entries.push({
      entity: "materialUse",
      lineageId: linkKey.materialUse(use),
      op: "delete",
      ...(auto && { auto: true })
    });
  };
  const removeLinks = (
    predicate: (link: {
      stepId: string;
      toolId?: string;
      materialId?: string;
    }) => boolean
  ) => {
    for (const [key, link] of toolSteps) {
      if (!predicate(link)) continue;
      entries.push({
        entity: "toolStep",
        lineageId: linkKey.toolStep(link),
        op: "delete",
        auto: true
      });
      toolSteps.delete(key);
    }
    for (const [key, link] of materialSteps) {
      if (!predicate(link)) continue;
      entries.push({
        entity: "materialStep",
        lineageId: linkKey.materialStep(link),
        op: "delete",
        auto: true
      });
      materialSteps.delete(key);
    }
  };
  const removeRow = (entity: MethodRowEntity, id: string, auto: boolean) => {
    const row = rows[entity].get(id);
    if (!row) return;
    if (type === "job" && recorded) {
      if (entity === "operation" && recorded.operationIdsWithEvents.has(id)) {
        refuse(
          "operation_has_production",
          "operation",
          row.lineageId,
          "The operation has production recorded against it"
        );
      }
      if (entity === "step" && recorded.stepIdsWithRecords.has(id)) {
        refuse(
          "step_has_records",
          "step",
          row.lineageId,
          "The step has recorded results"
        );
      }
      if (entity === "material" && recorded.materialIssued.has(id)) {
        refuse(
          "material_issued",
          "material",
          row.lineageId,
          "The material has been issued"
        );
      }
    }
    if (entity === "operation") {
      for (const child of ["step", "parameter", "tool"] as const) {
        for (const r of [...rows[child].values()])
          if (r.operationId === id) removeRow(child, r.id, true);
      }
      for (const material of [...rows.material.values()]) {
        if (material[t.materialOperation] !== id) continue;
        // An item method keeps the part and unassigns it; a quote or job deletes it with the operation.
        if (type === "make") {
          material[t.materialOperation] = null;
          entries.push({
            entity: "material",
            lineageId: material.lineageId,
            op: "update",
            auto: true,
            fields: {
              [t.materialOperation]: {
                before: lin("operation", id),
                after: null
              }
            }
          });
        } else removeRow("material", material.id, true);
      }
      // As the database's ON DELETE SET NULL does: the flow then warns.
      for (const correction of corrections.values()) {
        if (correction.targetMethodOperationId !== id) continue;
        entries.push({
          entity: "correction",
          lineageId: correction.id,
          op: "update",
          auto: true,
          fields: {
            targetOperation: { before: row.lineageId, after: null }
          }
        });
        correction.targetMethodOperationId = null;
      }
    }
    if (entity === "step") {
      for (const trigger of [...triggers.values()])
        if (trigger.methodOperationStepId === id)
          removeTrigger(trigger.id, true);
      // As the database's ON DELETE SET NULL does: it then starts at the first.
      for (const correction of corrections.values()) {
        if (correction.targetMethodOperationStepId !== id) continue;
        entries.push({
          entity: "correction",
          lineageId: correction.id,
          op: "update",
          auto: true,
          fields: { targetStep: { before: row.lineageId, after: null } }
        });
        correction.targetMethodOperationStepId = null;
      }
      for (const slide of [...rows.slide.values()])
        if (slide.stepId === id) removeRow("slide", slide.id, true);
      removeLinks((link) => link.stepId === id);
      for (const use of [...uses.values()])
        if (use.stepId === id) removeUse(use.id, true);
    }
    if (entity === "tool") removeLinks((link) => link.toolId === id);
    if (entity === "material") {
      removeLinks((link) => link.materialId === id);
      for (const use of [...uses.values()])
        if (use.kitMaterialId === id) removeUse(use.id, true);
    }
    entries.push({
      entity,
      lineageId: row.lineageId,
      op: "delete",
      ...(auto && { auto: true })
    });
    rows[entity].delete(id);
    lineage[entity].delete(row.lineageId);
  };

  const addRow = (
    entity: MethodRowEntity,
    values: Record<string, unknown>,
    auto: boolean,
    id?: string,
    lineageId?: string
  ): MethodRow => {
    const row: MethodRow = {
      ...values,
      id: id ?? ctx.newId(METHOD_ID_PREFIX[type][entity]),
      lineageId: lineageId ?? ctx.newId("lin")
    };
    rows[entity].set(row.id, row);
    lineage[entity].set(row.lineageId, row.id);
    entries.push({
      entity,
      lineageId: row.lineageId,
      op: "create",
      fields: Object.fromEntries(
        Object.entries(values).map(([f, after]) => [f, { before: null, after }])
      ),
      ...(auto && { auto: true })
    });
    return row;
  };

  for (const change of changes) {
    if (change.level) {
      refuse(
        "invalid_parent",
        change.entity,
        change.op === "create" ? change.ref : change.lineageId,
        "A correction's own rows change in a save to its method's routing"
      );
      continue;
    }
    if (
      change.entity === "correction" ||
      change.entity === "correctionTrigger"
    ) {
      planCorrectionChange(change);
      continue;
    }
    const entity = rowEntity(change.entity);

    if (change.op === "create") {
      if (
        created[change.ref] ||
        createdEntity.has(change.ref) ||
        (change.id && entity && rows[entity].has(change.id))
      ) {
        refuse(
          "duplicate_ref",
          change.entity,
          change.ref,
          "Two creates share one ref"
        );
        continue;
      }
      if (entity && change.entity !== "workInstruction") {
        if (
          !editable(entity, change.fields, change.ref, change.entity) ||
          !complete(entity, change.fields, change.ref, change.entity, true)
        )
          continue;
        if (change.lineageId && lineage[entity].has(change.lineageId)) {
          refuse(
            "duplicate_ref",
            change.entity,
            change.ref,
            "A row of that lineage is already on this method"
          );
          continue;
        }
        const parentEntity = entity === "slide" ? "step" : "operation";
        const parentId = resolve(parentEntity, change.parent);
        const needsParent = entity !== "operation" && entity !== "material";
        if ((needsParent && !parentId) || (change.parent && !parentId)) {
          refuse(
            "invalid_parent",
            change.entity,
            change.ref,
            `The ${parentEntity} to add it to is not on this method`
          );
          continue;
        }
        let values: Record<string, unknown> = { ...change.fields };
        if (entity === "step") {
          const stored = stepFieldsAsStored(values.type, values);
          for (const message of stored.refusals)
            refuse("invalid_value", "step", change.ref, message);
          if (stored.refusals.length > 0) continue;
          values = stored.fields;
        }
        if (entity === "operation" || entity === "material") {
          Object.assign(values, doc.root.scope, { [t.level]: doc.root.id });
        }
        if (entity === "material")
          values[t.materialOperation] = parentId ?? null;
        else if (entity === "slide") values.stepId = parentId;
        else if (entity !== "operation") values.operationId = parentId;
        const row = addRow(entity, values, false, change.id, change.lineageId);
        if (entity === "operation" && values.workCenterId)
          workCenterNamed.add(row.id);
        const column = ORDER_COLUMN[entity];
        if (column) {
          // An explicit order (an API caller's) wins over a position.
          row[column] =
            change.fields[column] !== undefined
              ? Number(change.fields[column])
              : orderFor(
                  entity,
                  row,
                  positionAfter(entity, change.position).after
                );
          entries.at(-1)!.fields![column] = {
            before: null,
            after: row[column]
          };
        }
        created[change.ref] = { id: row.id, lineageId: row.lineageId };
        createdEntity.set(change.ref, change.entity);
        continue;
      }
      const stepId = resolve("step", change.parent);
      if (!stepId) {
        refuse(
          "invalid_parent",
          change.entity,
          change.ref,
          "The step to link is not on this method"
        );
        continue;
      }
      if (change.entity === "toolStep") {
        const toolId = resolve(
          "tool",
          change.fields.tool as EntityRef | undefined
        );
        if (
          !toolId ||
          rows.tool.get(toolId)!.operationId !==
            rows.step.get(stepId)!.operationId
        ) {
          refuse(
            "invalid_parent",
            "toolStep",
            change.ref,
            "A step links only to a tool on its own operation"
          );
          continue;
        }
        const link = { toolId, stepId };
        toolSteps.set(toolStepKey(toolId, stepId), link);
        entries.push({
          entity: "toolStep",
          lineageId: linkKey.toolStep(link),
          op: "create"
        });
      } else if (change.entity === "materialStep") {
        const materialId = resolve(
          "material",
          change.fields.material as EntityRef | undefined
        );
        if (!materialId) {
          refuse(
            "invalid_parent",
            "materialStep",
            change.ref,
            "The part to link is not on this method"
          );
          continue;
        }
        const quantity = linkQuantity(change.fields.quantity);
        const link = { materialId, stepId, quantity };
        materialSteps.set(materialStepKey(materialId, stepId), link);
        entries.push({
          entity: "materialStep",
          lineageId: linkKey.materialStep(link),
          op: "create",
          fields: { quantity: { before: null, after: quantity } }
        });
      } else if (change.entity === "materialUse") {
        const kitMaterialId = resolve(
          "material",
          change.fields.kitMaterial as EntityRef | undefined
        );
        const itemId = change.fields.itemId;
        if (!kitMaterialId || typeof itemId !== "string") {
          refuse(
            "invalid_parent",
            "materialUse",
            change.ref,
            "A point of use names a kit line on this method and a part"
          );
          continue;
        }
        const use: MethodMaterialUse = {
          id: ctx.newId(
            type === "make" ? "mmu" : type === "quote" ? "qmu" : "jmu"
          ),
          kitMaterialId,
          itemId,
          stepId,
          quantity: Number(change.fields.quantity)
        };
        uses.set(use.id, use);
        entries.push({
          entity: "materialUse",
          lineageId: linkKey.materialUse(use),
          op: "create",
          fields: { quantity: { before: null, after: use.quantity } }
        });
      } else {
        refuse(
          "unknown_field",
          change.entity,
          change.ref,
          "This entity is not created on its own"
        );
      }
      continue;
    }

    if (change.op === "update") {
      if (entity) {
        const id = lineage[entity].get(change.lineageId);
        if (!id) {
          refuse(
            "not_found",
            change.entity,
            change.lineageId,
            "The row is not on this method"
          );
          continue;
        }
        if (
          !editable(entity, change.fields, change.lineageId, change.entity) ||
          !complete(
            entity,
            change.fields,
            change.lineageId,
            change.entity,
            false
          )
        )
          continue;
        const row = rows[entity].get(id)!;
        if (
          type === "job" &&
          entity === "material" &&
          recorded &&
          change.fields.estimatedQuantity !== undefined &&
          Number(change.fields.estimatedQuantity) <
            (recorded.materialIssued.get(id) ?? 0)
        ) {
          refuse(
            "material_issued",
            "material",
            change.lineageId,
            "The estimated quantity is below the quantity issued"
          );
          continue;
        }
        let written: Record<string, unknown> = change.fields;
        if (entity === "step") {
          const stored = stepFieldsAsStored(
            change.fields.type ?? row.type,
            change.fields
          );
          for (const message of stored.refusals)
            refuse("invalid_value", "step", change.lineageId, message);
          if (stored.refusals.length > 0) continue;
          written = stored.fields;
        }
        const fields: RevisionChange["fields"] = {};
        for (const [field, after] of Object.entries(written)) {
          if (valuesEqual(row[field], after)) continue;
          fields[field] = { before: row[field] ?? null, after };
          row[field] = after;
        }
        if (entity === "step" && STEP_RESULT_FIELDS.some((f) => fields[f]))
          stepsReshaped.add(id);
        if (entity === "operation") {
          if (fields.processId) processChanged.add(id);
          if ("workCenterId" in change.fields && change.fields.workCenterId)
            workCenterNamed.add(id);
        }
        // A step that stops being an Inspection drops its photos and spec.
        const cleared: RevisionChange["fields"] = {};
        if (entity === "step" && fields.type && row.type !== "Inspection")
          for (const field of INSPECTION_STEP_FIELDS) {
            if (field in written || row[field] == null) continue;
            cleared[field] = { before: row[field], after: null };
            row[field] = null;
          }
        // A new order is a move, so history shows a reorder as one entry.
        const column = ORDER_COLUMN[entity];
        if (column && fields[column]) {
          entries.push({
            entity: change.entity,
            lineageId: change.lineageId,
            op: "move",
            fields: { [column]: fields[column] }
          });
          delete fields[column];
        }
        if (Object.keys(fields).length > 0) {
          entries.push({
            entity: change.entity,
            lineageId: change.lineageId,
            op: "update",
            fields
          });
        }
        if (Object.keys(cleared).length > 0)
          entries.push({
            entity: change.entity,
            lineageId: change.lineageId,
            op: "update",
            auto: true,
            fields: cleared
          });
        continue;
      }
      const unknown = Object.keys(change.fields).filter(
        (f) => f !== "quantity"
      );
      if (change.entity === "toolStep" || unknown.length > 0) {
        refuse(
          "unknown_field",
          change.entity,
          change.lineageId,
          "Only a link's or use's quantity changes"
        );
        continue;
      }
      const quantity =
        change.entity === "materialStep"
          ? linkQuantity(change.fields.quantity)
          : Number(change.fields.quantity);
      const target =
        change.entity === "materialStep"
          ? [...materialSteps.values()].find(
              (link) => linkKey.materialStep(link) === change.lineageId
            )
          : [...uses.values()].find(
              (use) => linkKey.materialUse(use) === change.lineageId
            );
      if (!target) {
        refuse(
          "not_found",
          change.entity,
          change.lineageId,
          "The link is not on this method"
        );
        continue;
      }
      if (target.quantity !== quantity) {
        entries.push({
          entity: change.entity,
          lineageId: change.lineageId,
          op: "update",
          fields: { quantity: { before: target.quantity, after: quantity } }
        });
        target.quantity = quantity;
      }
      continue;
    }

    if (change.op === "move") {
      const moved = change.entity as MethodRowEntity;
      const id = lineage[moved].get(change.lineageId);
      if (!id) {
        refuse(
          "not_found",
          change.entity,
          change.lineageId,
          "The row is not on this method"
        );
        continue;
      }
      const row = rows[moved].get(id)!;
      const fields: RevisionChange["fields"] = {};
      // A part may also sit on no operation: issued with the first one.
      if (
        change.to.operation === null &&
        moved === "material" &&
        row[t.materialOperation] != null
      ) {
        if (recorded?.materialIssued.has(id)) {
          refuse(
            "material_issued",
            "material",
            change.lineageId,
            "An issued material stays on its operation"
          );
          continue;
        }
        fields[t.materialOperation] = {
          before: lin("operation", row[t.materialOperation] as string),
          after: null
        };
        row[t.materialOperation] = null;
      }
      if (change.to.operation && moved !== "operation") {
        const target = resolve("operation", change.to.operation);
        const column =
          moved === "material" ? t.materialOperation : "operationId";
        if (!target) {
          refuse(
            "invalid_parent",
            change.entity,
            change.lineageId,
            "The operation to move it to is not on this method"
          );
          continue;
        }
        if (row[column] !== target) {
          if (moved === "step" && recorded?.stepIdsWithRecords.has(id)) {
            refuse(
              "recorded_step_moved",
              "step",
              change.lineageId,
              "A step with recorded results stays on its operation"
            );
            continue;
          }
          if (moved === "material" && recorded?.materialIssued.has(id)) {
            refuse(
              "material_issued",
              "material",
              change.lineageId,
              "An issued material stays on its operation"
            );
            continue;
          }
          fields[column] = {
            before: lin("operation", row[column] as string),
            after: lin("operation", target)
          };
          if (moved === "step" && !stepFrom.has(id))
            stepFrom.set(id, row.operationId as string);
          if (moved === "tool") toolsMoved.add(id);
          row[column] = target;
        }
      }
      const column = ORDER_COLUMN[moved];
      // A tool moved to another operation without a place goes last there.
      if (
        column &&
        !change.position &&
        moved === "tool" &&
        fields.operationId
      ) {
        const order = lastInOperation(row);
        if (order !== row[column]) {
          fields[column] = { before: row[column] ?? null, after: order };
          row[column] = order;
        }
      }
      if (column && change.position) {
        const position = positionAfter(moved, change.position);
        if (!position.ok) {
          refuse(
            "not_found",
            change.entity,
            change.lineageId,
            "The row to place it after is not a sibling"
          );
          continue;
        }
        const order = orderFor(moved, row, position.after);
        if (order !== row[column]) {
          fields[column] = { before: row[column], after: order };
          row[column] = order;
        }
      }
      if (Object.keys(fields).length > 0) {
        entries.push({
          entity: change.entity,
          lineageId: change.lineageId,
          op: "move",
          fields
        });
      }
      continue;
    }

    // delete
    if (entity) {
      const id = lineage[entity].get(change.lineageId);
      if (!id)
        refuse(
          "not_found",
          change.entity,
          change.lineageId,
          "The row is not on this method"
        );
      else removeRow(entity, id, false);
      continue;
    }
    const before = entries.length;
    if (change.entity === "materialUse") {
      const use = [...uses.values()].find(
        (u) => linkKey.materialUse(u) === change.lineageId
      );
      if (use) removeUse(use.id, false);
    } else {
      removeLinks((link) =>
        change.entity === "toolStep"
          ? link.toolId !== undefined &&
            linkKey.toolStep(link as MethodToolStep) === change.lineageId
          : link.materialId !== undefined &&
            linkKey.materialStep(link as MethodMaterialStep) ===
              change.lineageId
      );
      const last = entries.at(-1);
      if (last && entries.length > before) delete last.auto;
    }
    if (entries.length === before) {
      refuse(
        "not_found",
        change.entity,
        change.lineageId,
        "The link is not on this method"
      );
    }
  }

  unlinkMovedTools();
  followMovedSteps();
  renumberOperations();
  checkPartsOnOperation();
  checkUses();
  settleTriggers();
  checkCorrections();
  settleWorkCenters();

  return { ...diffWorking(), changes: entries, refusals, created };

  /**
   * An operation runs at a work center that runs its process. A work center a
   * change names must; one an operation keeps while a change moves it to
   * another process goes, as the old picker cleared it.
   */
  function settleWorkCenters() {
    const known = ctx.workCenterProcesses;
    if (!known) return;
    for (const row of rows.operation.values()) {
      const workCenterId = row.workCenterId as string | null | undefined;
      if (
        workCenterRunsProcess(workCenterId, row.processId as string, (id) =>
          known.get(id)
        )
      )
        continue;
      if (workCenterNamed.has(row.id)) {
        const name = doc.labels.workCenters[workCenterId!];
        refuse(
          "work_center_process",
          "operation",
          row.lineageId,
          `${name ? `Work center ${name}` : "The work center"} does not run this operation's process`
        );
      } else if (processChanged.has(row.id)) {
        entries.push({
          entity: "operation",
          lineageId: row.lineageId,
          op: "update",
          auto: true,
          fields: { workCenterId: { before: workCenterId, after: null } }
        });
        row.workCenterId = null;
      }
    }
  }

  function removeTrigger(id: string, auto: boolean) {
    if (!triggers.delete(id)) return;
    entries.push({
      entity: "correctionTrigger",
      lineageId: id,
      op: "delete",
      ...(auto && { auto: true })
    });
  }

  /** A correction goes with its triggers; its own rows are another level's (`planMethodLevels`). */
  function removeCorrection(id: string) {
    for (const trigger of [...triggers.values()])
      if (trigger.methodCorrectionId === id) removeTrigger(trigger.id, true);
    corrections.delete(id);
    entries.push({ entity: "correction", lineageId: id, op: "delete" });
  }

  /** The correction an `EntityRef` names: an id on this method, or a correction created earlier in the changeset. */
  function resolveCorrection(ref: unknown): string | undefined {
    if (!ref || typeof ref !== "object") return undefined;
    if ("lineageId" in ref && typeof ref.lineageId === "string")
      return corrections.has(ref.lineageId) ? ref.lineageId : undefined;
    if ("ref" in ref && typeof ref.ref === "string")
      return createdEntity.get(ref.ref) === "correction"
        ? created[ref.ref]?.id
        : undefined;
    return undefined;
  }

  /** A correction's or trigger's values as history names them: a row it points at by its lineage. */
  function correctionHistory<R extends object>(
    before: R | null,
    after: R,
    keys: readonly (keyof R & string)[]
  ): RevisionChange["fields"] {
    const view = (row: R | null, key: keyof R & string) => {
      const value = row ? (row as Record<string, unknown>)[key] : null;
      if (key === "targetMethodOperationId")
        return typeof value === "string" ? lin("operation", value) : null;
      if (
        key === "methodOperationStepId" ||
        key === "targetMethodOperationStepId"
      )
        return typeof value === "string" ? lin("step", value) : null;
      return value ?? null;
    };
    return Object.fromEntries(
      keys.map((key) => [
        CORRECTION_FIELD_NAME[key] ?? key,
        { before: before ? view(before, key) : null, after: view(after, key) }
      ])
    );
  }

  /** Writes a change's fields to a correction; false when it named an operation or step not on the routing. */
  function setCorrectionFields(
    row: MethodCorrectionRow,
    fields: Record<string, unknown>,
    key: string
  ): boolean {
    const text = (value: unknown) =>
      typeof value === "string" && value.trim() !== "" ? value.trim() : null;
    if ("name" in fields) {
      row.name = text(fields.name) ?? "";
      correctionsNamed.add(row.id);
    }
    if ("description" in fields) row.description = text(fields.description);
    if ("returnTo" in fields)
      row.returnTo = fields.returnTo as MethodCorrectionRow["returnTo"];
    if ("maxAttempts" in fields)
      row.maxAttempts =
        fields.maxAttempts === null ||
        fields.maxAttempts === undefined ||
        fields.maxAttempts === ""
          ? null
          : Number(fields.maxAttempts);
    if ("order" in fields) row.order = Number(fields.order);
    if ("targetOperation" in fields) {
      const target = fields.targetOperation;
      if (target === null || target === undefined) {
        row.targetMethodOperationId = null;
      } else {
        const id = resolve("operation", target as EntityRef);
        if (!id) {
          refuse(
            "correction_target",
            "correction",
            key,
            "The operation to go back to is not in this method's routing"
          );
          return false;
        }
        row.targetMethodOperationId = id;
      }
    }
    if ("targetStep" in fields) {
      const target = fields.targetStep;
      if (target === null || target === undefined) {
        row.targetMethodOperationStepId = null;
      } else {
        const id = resolve("step", target as EntityRef);
        if (!id) {
          refuse(
            "correction_target",
            "correction",
            key,
            "The step to go back to is not in this method's routing"
          );
          return false;
        }
        row.targetMethodOperationStepId = id;
      }
    }
    return true;
  }

  /**
   * A `correction` or `correctionTrigger` change on the working copy. Their
   * values are checked whole once every change is in (`settleTriggers`,
   * `checkCorrections`), so one changeset may make a correction, name it on a
   * trigger and change the step the trigger reads.
   */
  function planCorrectionChange(change: MethodChange) {
    const entity = change.entity as MethodCorrectionEntity;
    const key = change.op === "create" ? change.ref : change.lineageId;
    if (!correctionRows) {
      refuse(
        "corrections_unsupported",
        entity,
        key,
        "Only an item method's routing has corrections"
      );
      return;
    }
    if (change.op === "move") {
      refuse(
        "unknown_field",
        entity,
        key,
        "Change a correction's order instead"
      );
      return;
    }
    if (change.op === "create" || change.op === "update") {
      const editable = new Set<string>(EDITABLE_FIELDS[entity]);
      const unknown = Object.keys(change.fields).filter(
        (field) => !editable.has(field)
      );
      for (const field of unknown)
        refuse(
          "unknown_field",
          entity,
          key,
          `${field} is not a field a change can write`
        );
      if (unknown.length > 0) return;
    }
    if (
      change.op === "create" &&
      (created[change.ref] ||
        createdEntity.has(change.ref) ||
        (change.id && (corrections.has(change.id) || triggers.has(change.id))))
    ) {
      refuse("duplicate_ref", entity, key, "Two creates share one ref");
      return;
    }

    if (entity === "correction") {
      if (change.op === "create") {
        const orders = [...corrections.values()].map((c) => Number(c.order));
        const row: MethodCorrectionRow = {
          id: change.id ?? ctx.newId("mcor"),
          name: "",
          description: null,
          returnTo: "Re-inspect",
          targetMethodOperationId: null,
          targetMethodOperationStepId: null,
          maxAttempts: null,
          order: orders.length === 0 ? 1 : Math.max(...orders) + 1
        };
        if (!setCorrectionFields(row, change.fields, key)) return;
        corrections.set(row.id, row);
        correctionsWritten.add(row.id);
        created[change.ref] = { id: row.id, lineageId: row.id };
        createdEntity.set(change.ref, "correction");
        entries.push({
          entity: "correction",
          lineageId: row.id,
          op: "create",
          fields: correctionHistory(null, row, CORRECTION_COLUMNS)
        });
        return;
      }
      const row = corrections.get(change.lineageId);
      if (!row) {
        refuse(
          "not_found",
          entity,
          key,
          "The correction is not on this method"
        );
        return;
      }
      if (change.op === "delete") {
        removeCorrection(row.id);
        return;
      }
      const before = { ...row };
      const fields = { ...change.fields };
      // A correction that stops going back names no operation.
      if (
        fields.returnTo !== undefined &&
        fields.returnTo !== "Earlier Operation" &&
        !("targetOperation" in fields)
      )
        fields.targetOperation = null;
      // The step is in the operation it went back to: another one starts at its first.
      if (
        !("targetStep" in fields) &&
        ((fields.returnTo !== undefined && fields.returnTo !== row.returnTo) ||
          ("targetOperation" in fields &&
            (fields.targetOperation
              ? resolve("operation", fields.targetOperation as EntityRef)
              : null) !== row.targetMethodOperationId))
      )
        fields.targetStep = null;
      if (!setCorrectionFields(row, fields, key)) return;
      correctionsWritten.add(row.id);
      const changed = CORRECTION_COLUMNS.filter(
        (column) => !valuesEqual(before[column], row[column])
      );
      if (changed.length > 0)
        entries.push({
          entity: "correction",
          lineageId: row.id,
          op: "update",
          fields: correctionHistory(before, row, changed)
        });
      return;
    }

    const textOrNull = (value: unknown) =>
      typeof value === "string" && value !== "" ? value : null;
    if (change.op === "create") {
      const stepId = resolve("step", change.parent);
      if (!stepId) {
        refuse(
          "invalid_parent",
          entity,
          key,
          "The step is not in this method's routing: a step inside a correction starts none"
        );
        return;
      }
      const correctionId = resolveCorrection(change.fields.correction);
      if (!correctionId) {
        refuse(
          "invalid_parent",
          entity,
          key,
          "The correction is not on this method"
        );
        return;
      }
      const row: MethodCorrectionTriggerRow = {
        id: change.id ?? ctx.newId("mctr"),
        methodCorrectionId: correctionId,
        methodOperationStepId: stepId,
        listValue: textOrNull(change.fields.listValue),
        measurementCondition: textOrNull(
          change.fields.measurementCondition
        ) as MethodCorrectionTriggerRow["measurementCondition"]
      };
      triggers.set(row.id, row);
      triggersWritten.add(row.id);
      created[change.ref] = { id: row.id, lineageId: row.id };
      createdEntity.set(change.ref, "correctionTrigger");
      entries.push({
        entity: "correctionTrigger",
        lineageId: row.id,
        op: "create",
        fields: correctionHistory(null, row, TRIGGER_COLUMNS)
      });
      return;
    }
    const row = triggers.get(change.lineageId);
    if (!row) {
      refuse("not_found", entity, key, "The trigger is not on this method");
      return;
    }
    if (change.op === "delete") {
      removeTrigger(row.id, false);
      return;
    }
    const before = { ...row };
    if ("correction" in change.fields) {
      const correctionId = resolveCorrection(change.fields.correction);
      if (!correctionId) {
        refuse(
          "invalid_parent",
          entity,
          key,
          "The correction is not on this method"
        );
        return;
      }
      row.methodCorrectionId = correctionId;
    }
    if ("listValue" in change.fields)
      row.listValue = textOrNull(change.fields.listValue);
    if ("measurementCondition" in change.fields)
      row.measurementCondition = textOrNull(
        change.fields.measurementCondition
      ) as MethodCorrectionTriggerRow["measurementCondition"];
    triggersWritten.add(row.id);
    const changed = TRIGGER_COLUMNS.filter(
      (column) => !valuesEqual(before[column], row[column])
    );
    if (changed.length > 0)
      entries.push({
        entity: "correctionTrigger",
        lineageId: row.id,
        op: "update",
        fields: correctionHistory(before, row, changed)
      });
  }

  /**
   * A trigger a change wrote must name one result its step has; one result
   * leads to one correction. A trigger on a step whose results a change
   * altered, and that the step no longer has, goes with that result.
   */
  function settleTriggers() {
    for (const trigger of [...triggers.values()]) {
      const step = rows.step.get(trigger.methodOperationStepId);
      if (!step) continue;
      if (triggersWritten.has(trigger.id)) {
        const shape = triggerShapeRefusal(trigger);
        if (shape) {
          refuse("invalid_value", "correctionTrigger", trigger.id, shape);
          continue;
        }
        const misfit = triggerMisfit(trigger, step);
        if (misfit)
          refuse("trigger_value", "correctionTrigger", trigger.id, misfit);
      } else if (stepsReshaped.has(step.id) && triggerMisfit(trigger, step)) {
        removeTrigger(trigger.id, true);
      }
    }
    const byResult = new Map<string, MethodCorrectionTriggerRow[]>();
    for (const trigger of triggers.values()) {
      const result = `${trigger.methodOperationStepId}|${trigger.listValue ?? ""}|${trigger.measurementCondition ?? ""}`;
      byResult.set(result, [...(byResult.get(result) ?? []), trigger]);
    }
    for (const group of byResult.values()) {
      if (group.length < 2) continue;
      for (const trigger of group)
        if (triggersWritten.has(trigger.id))
          refuse(
            "trigger_duplicate",
            "correctionTrigger",
            trigger.id,
            "This step result already leads to a correction"
          );
    }
  }

  /**
   * Each correction a change wrote has a name no other correction of the
   * method has, a return rule, an attempt limit that is a whole number above
   * 0 or none, and an operation to go back to exactly when it goes back to an
   * Earlier Operation. That operation comes before every operation whose step
   * result leads to the correction, and the step it starts at is one the unit
   * goes back to (`targetStepRefusal`): checked for a correction or trigger a
   * change wrote, and for any the changeset would take from valid to not.
   */
  function checkCorrections() {
    for (const id of correctionsWritten) {
      const row = corrections.get(id);
      if (!row) continue;
      if (row.name === "") {
        refuse("required_field", "correction", id, "name is required");
      } else if (
        correctionsNamed.has(id) &&
        [...corrections.values()].some(
          (other) => other.id !== id && other.name === row.name
        )
      ) {
        refuse(
          "name_taken",
          "correction",
          id,
          `Another correction of this method is named "${row.name}"`
        );
      }
      if (!CORRECTION_RETURN_TO.has(row.returnTo)) {
        refuse(
          "invalid_value",
          "correction",
          id,
          `Return to is one of ${correctionReturnTo.join(", ")}`
        );
      }
      if (
        row.maxAttempts !== null &&
        !(Number.isInteger(row.maxAttempts) && row.maxAttempts > 0)
      ) {
        refuse(
          "invalid_value",
          "correction",
          id,
          "Max attempts is a whole number above 0, or none"
        );
      }
      if (!Number.isFinite(row.order)) {
        refuse("invalid_value", "correction", id, "order is a number");
      }
      const goesBack = row.returnTo === "Earlier Operation";
      if (goesBack && !row.targetMethodOperationId) {
        refuse(
          "correction_target",
          "correction",
          id,
          "Choose the operation to go back to"
        );
      } else if (!goesBack && row.targetMethodOperationId) {
        refuse(
          "correction_target",
          "correction",
          id,
          "Only a correction that goes back to an earlier operation names one"
        );
      }
      if (row.returnTo === "Continue" && row.targetMethodOperationStepId) {
        refuse(
          "correction_target",
          "correction",
          id,
          "Only a correction that goes back names a step to go back to"
        );
      }
    }

    const original = new Map(
      (correctionRows?.correction ?? []).map((row) => [row.id, row])
    );
    const originalSteps = new Map(doc.rows.step.map((row) => [row.id, row]));
    const originalOperations = new Map(
      doc.rows.operation.map((row) => [row.id, row])
    );
    const originalTriggers = correctionRows?.correctionTrigger ?? [];
    const refusalOf = (
      row: MethodCorrectionRow,
      from: Iterable<MethodCorrectionTriggerRow>,
      operations: ReadonlyMap<string, MethodRow>,
      steps: ReadonlyMap<string, MethodRow>
    ) => {
      const own = [...from].filter((t) => t.methodCorrectionId === row.id);
      const target =
        row.returnTo === "Earlier Operation" && row.targetMethodOperationId
          ? targetRefusal(row.targetMethodOperationId, own, operations, steps)
          : null;
      return target ?? targetStepRefusal(row, own, operations, steps);
    };
    for (const row of corrections.values()) {
      const now = refusalOf(row, triggers.values(), rows.operation, rows.step);
      if (!now) continue;
      const before = original.get(row.id);
      const wasValid =
        !before ||
        !refusalOf(before, originalTriggers, originalOperations, originalSteps);
      const written =
        correctionsWritten.has(row.id) ||
        [...triggersWritten].some(
          (id) => triggers.get(id)?.methodCorrectionId === row.id
        );
      if (written || wasValid)
        refuse("correction_target", "correction", row.id, now);
    }
  }

  /**
   * Operators know an operation by its number: 1, 2, 3… by its place. Once
   * every change is in, each operation takes its place's number, so a
   * reorder, an insert or a delete renumbers the ones after it.
   */
  function renumberOperations() {
    const sequence = [...rows.operation.values()].sort(
      (a, b) => Number(a.order) - Number(b.order) || a.id.localeCompare(b.id)
    );
    sequence.forEach((row, i) => {
      const number = i + 1;
      row.order = number;
      settleNumber(row.lineageId, operationNumbers.get(row.id) ?? null, number);
    });
  }

  /**
   * One history entry per operation for its number, from the one it had to
   * the one it ends with; none when they match (moved away and back).
   */
  function settleNumber(
    lineageId: string,
    original: number | null,
    after: number
  ) {
    const mine = entries.filter(
      (e) =>
        e.entity === "operation" && e.lineageId === lineageId && e.fields?.order
    );
    if (original === null) {
      const created = mine.find((e) => e.op === "create");
      if (created) created.fields!.order = { before: null, after };
      return;
    }
    const moves = mine.filter((e) => e.op === "move");
    if (moves.length === 0) {
      if (original !== after)
        entries.push({
          entity: "operation",
          lineageId,
          op: "move",
          auto: true,
          fields: { order: { before: original, after } }
        });
      return;
    }
    moves.forEach((entry, i) => {
      if (i === 0 && original !== after)
        entry.fields!.order = { before: original, after };
      else delete entry.fields!.order;
      if (Object.keys(entry.fields!).length === 0)
        entries.splice(entries.indexOf(entry), 1);
    });
  }

  /**
   * A moved tool keeps its links to steps on its new operation, so a step and
   * its tool moved in one change stay linked whichever move comes first, and
   * drops the rest: a tool links only to steps on its own operation.
   */
  function unlinkMovedTools() {
    removeLinks(
      (link) =>
        link.toolId !== undefined &&
        toolsMoved.has(link.toolId) &&
        rows.step.get(link.stepId)?.operationId !==
          rows.tool.get(link.toolId)?.operationId
    );
  }

  /** A moved step takes its tools; a part whose every linked step moved goes with them. */
  function followMovedSteps() {
    for (const [stepId] of stepFrom) {
      const step = rows.step.get(stepId);
      if (!step) continue;
      for (const [key, link] of [...toolSteps]) {
        if (link.stepId !== stepId) continue;
        const tool = rows.tool.get(link.toolId)!;
        if (tool.operationId === step.operationId) continue;
        const target =
          [...rows.tool.values()].find(
            (r) =>
              r.operationId === step.operationId && r.toolId === tool.toolId
          ) ??
          addRow(
            "tool",
            {
              operationId: step.operationId,
              toolId: tool.toolId,
              quantity: tool.quantity,
              order: lastInOperation({
                id: "",
                lineageId: "",
                operationId: step.operationId
              })
            },
            true
          );
        toolSteps.delete(key);
        entries.push({
          entity: "toolStep",
          lineageId: linkKey.toolStep(link),
          op: "delete",
          auto: true
        });
        const moved = { toolId: target.id, stepId };
        toolSteps.set(toolStepKey(target.id, stepId), moved);
        entries.push({
          entity: "toolStep",
          lineageId: linkKey.toolStep(moved),
          op: "create",
          auto: true
        });
        if (![...toolSteps.values()].some((l) => l.toolId === tool.id))
          removeRow("tool", tool.id, true);
      }
    }
    const movedSteps = new Set(stepFrom.keys());
    for (const material of rows.material.values()) {
      const links = [...materialSteps.values()].filter(
        (l) => l.materialId === material.id
      );
      if (links.length === 0 || !links.some((l) => movedSteps.has(l.stepId)))
        continue;
      const operations = new Set(
        links.map((l) => rows.step.get(l.stepId)!.operationId)
      );
      if (operations.size > 1) {
        refuse(
          "shared_part_split",
          "material",
          material.lineageId,
          "The part is linked to a step that moved and to one that stayed: split the line first"
        );
        continue;
      }
      const [target] = operations as Set<string>;
      if (material[t.materialOperation] === target) continue;
      if (recorded?.materialIssued.has(material.id)) {
        refuse(
          "material_issued",
          "material",
          material.lineageId,
          "An issued material stays on its operation"
        );
        continue;
      }
      entries.push({
        entity: "material",
        lineageId: material.lineageId,
        op: "move",
        auto: true,
        fields: {
          [t.materialOperation]: {
            before: lin("operation", material[t.materialOperation] as string),
            after: lin("operation", target!)
          }
        }
      });
      material[t.materialOperation] = target;
    }
  }

  /** A part's step links are on the part's own operation. */
  function checkPartsOnOperation() {
    const flagged = new Set(
      refusals.filter((r) => r.code === "shared_part_split").map((r) => r.key)
    );
    for (const link of materialSteps.values()) {
      const material = rows.material.get(link.materialId);
      const step = rows.step.get(link.stepId);
      if (!material || !step || flagged.has(material.lineageId)) continue;
      if (material[t.materialOperation] !== step.operationId) {
        flagged.add(material.lineageId);
        refuse(
          "part_off_operation",
          "material",
          material.lineageId,
          "A part links only to steps on its own operation"
        );
      }
    }
  }

  /**
   * A kit part's points of use: in the kit, at or after its supply operation,
   * within the quantity per kit. A kit line the changeset creates holds the
   * parts the engine read for it (`newKitContents`, by the create's ref).
   */
  function checkUses() {
    const totals = new Map<string, number>();
    const newKits = new Map<string, ReadonlyMap<string, number>>();
    for (const [ref, row] of Object.entries(created)) {
      const contents = ctx.newKitContents?.get(ref);
      if (contents && createdEntity.get(ref) === "material")
        newKits.set(row.id, contents);
    }
    for (const use of uses.values()) {
      const kit = rows.material.get(use.kitMaterialId);
      const step = rows.step.get(use.stepId);
      if (!kit || !step) continue;
      const key = linkKey.materialUse(use);
      const perKit = (doc.kitContents.get(kit.id) ?? newKits.get(kit.id))?.get(
        use.itemId
      );
      if (perKit === undefined) {
        refuse(
          "use_not_in_kit",
          "materialUse",
          key,
          "The part is not in the kit"
        );
        continue;
      }
      const supply = kit[t.materialOperation]
        ? rows.operation.get(kit[t.materialOperation] as string)
        : undefined;
      const at = rows.operation.get(step.operationId as string);
      if (supply && at && Number(at.order) < Number(supply.order)) {
        refuse(
          "use_upstream",
          "materialUse",
          key,
          "A point of use is at or after the operation that supplies the kit"
        );
      }
      const total = (totals.get(`${kit.id}|${use.itemId}`) ?? 0) + use.quantity;
      totals.set(`${kit.id}|${use.itemId}`, total);
      if (total > perKit) {
        refuse(
          "use_over_quantity",
          "materialUse",
          key,
          `The points of use add up to more than the ${perKit} per kit`
        );
      }
    }
  }

  function diffWorking(): Omit<MethodPlan, "changes" | "refusals" | "created"> {
    const out = {} as MethodPlan["rows"];
    for (const entity of METHOD_ROW_ENTITIES) {
      const before = new Map(doc.rows[entity].map((row) => [row.id, row]));
      const writes: RowWrites = { inserts: [], updates: [], deletes: [] };
      for (const [id, row] of rows[entity]) {
        const old = before.get(id);
        if (!old) {
          writes.inserts.push(row);
          continue;
        }
        const data = Object.fromEntries(
          Object.entries(row).filter(
            ([field, value]) => !valuesEqual(old[field], value)
          )
        );
        if (Object.keys(data).length > 0) writes.updates.push({ id, data });
      }
      for (const id of before.keys())
        if (!rows[entity].has(id)) writes.deletes.push(id);
      out[entity] = writes;
    }
    const oldTools = new Map(
      doc.toolSteps.map((l) => [toolStepKey(l.toolId, l.stepId), l])
    );
    const oldMaterials = new Map(
      doc.materialSteps.map((l) => [materialStepKey(l.materialId, l.stepId), l])
    );
    const oldUses = new Map(doc.materialUses.map((u) => [u.id, u]));
    return {
      rows: out,
      toolSteps: {
        inserts: [...toolSteps]
          .filter(([k]) => !oldTools.has(k))
          .map(([, l]) => l),
        deletes: [...oldTools]
          .filter(([k]) => !toolSteps.has(k))
          .map(([, l]) => l)
      },
      materialSteps: {
        inserts: [...materialSteps]
          .filter(([k]) => !oldMaterials.has(k))
          .map(([, l]) => l),
        updates: [...materialSteps]
          .filter(
            ([k, l]) =>
              oldMaterials.has(k) &&
              oldMaterials.get(k)!.quantity !== l.quantity
          )
          .map(([, l]) => l),
        deletes: [...oldMaterials]
          .filter(([k]) => !materialSteps.has(k))
          .map(([, l]) => l)
      },
      materialUses: {
        inserts: [...uses.values()].filter((u) => !oldUses.has(u.id)),
        updates: [...uses.values()]
          .filter(
            (u) =>
              oldUses.has(u.id) && oldUses.get(u.id)!.quantity !== u.quantity
          )
          .map((u) => ({ id: u.id, quantity: u.quantity })),
        deletes: [...oldUses.keys()].filter((id) => !uses.has(id))
      },
      corrections: diffById(correctionRows?.correction ?? [], corrections),
      correctionTriggers: diffById(
        correctionRows?.correctionTrigger ?? [],
        triggers
      )
    };
  }
}

/** The history name of a correction's or trigger's column that points at a row. */
const CORRECTION_FIELD_NAME: Partial<Record<string, string>> = {
  targetMethodOperationId: "targetOperation",
  targetMethodOperationStepId: "targetStep",
  methodCorrectionId: "correction",
  methodOperationStepId: "step"
};

const CORRECTION_COLUMNS = [
  "name",
  "description",
  "returnTo",
  "targetMethodOperationId",
  "targetMethodOperationStepId",
  "maxAttempts",
  "order"
] as const satisfies readonly (keyof MethodCorrectionRow)[];

const TRIGGER_COLUMNS = [
  "methodOperationStepId",
  "methodCorrectionId",
  "listValue",
  "measurementCondition"
] as const satisfies readonly (keyof MethodCorrectionTriggerRow)[];

/** A step's columns that decide which results it has: a trigger reads them. */
const STEP_RESULT_FIELDS = ["type", "listValues", "minValue", "maxValue"];

/** The inserts, updates and deletes from `before` to the working copy `after`, keyed by id. */
function diffById<R extends { id: string }>(
  before: readonly R[],
  after: ReadonlyMap<string, R>
): CorrectionWrites<R> {
  const old = new Map(before.map((row) => [row.id, row]));
  const writes: CorrectionWrites<R> = { inserts: [], updates: [], deletes: [] };
  for (const [id, row] of after) {
    const was = old.get(id);
    if (!was) {
      writes.inserts.push(row);
      continue;
    }
    const data = Object.fromEntries(
      Object.entries(row).filter(
        ([key, value]) =>
          !valuesEqual((was as Record<string, unknown>)[key], value)
      )
    ) as Partial<R>;
    if (Object.keys(data).length > 0) writes.updates.push({ id, data });
  }
  for (const id of old.keys()) if (!after.has(id)) writes.deletes.push(id);
  return writes;
}

/** Why a trigger names no one result: both a list value and a condition, neither, or a condition that is none. */
function triggerShapeRefusal(
  trigger: MethodCorrectionTriggerRow
): string | null {
  if ((trigger.listValue === null) === (trigger.measurementCondition === null))
    return "Name a list value or a measurement condition";
  if (
    trigger.measurementCondition !== null &&
    !(correctionMeasurementConditions as readonly string[]).includes(
      trigger.measurementCondition
    )
  )
    return `The measurement condition is one of ${correctionMeasurementConditions.join(", ")}`;
  return null;
}

/**
 * PURE. Why a step does not have the result a trigger names, or null: a List
 * step has the value among its options, an Inspection step maps only its
 * fail, and a Measurement step maps a side it has a limit for.
 */
export function triggerMisfit(
  trigger: Pick<
    MethodCorrectionTriggerRow,
    "listValue" | "measurementCondition"
  >,
  step: Record<string, unknown>
): string | null {
  if (trigger.listValue !== null) {
    if (step.type === "Inspection")
      return trigger.listValue === inspectionFailedResult
        ? null
        : "An Inspection step maps only a failed result";
    if (step.type !== "List")
      return "Only List and Inspection steps map values";
    const options = Array.isArray(step.listValues) ? step.listValues : [];
    return options.includes(trigger.listValue)
      ? null
      : `"${trigger.listValue}" is not a value of this step`;
  }
  if (step.type !== "Measurement")
    return "Only Measurement steps map out-of-range results";
  const below = trigger.measurementCondition === "Below Minimum";
  const bound = below ? step.minValue : step.maxValue;
  if (bound === null || bound === undefined)
    return below
      ? "Set a minimum on the step first"
      : "Set a maximum on the step first";
  return null;
}

/**
 * Why a correction cannot go back to `targetId`, or null: the target is an
 * operation of the routing, before every operation whose step result leads
 * to the correction. Operations are named by their number (`Op 2 (Weld)`).
 */
function targetRefusal(
  targetId: string,
  correctionTriggers: readonly MethodCorrectionTriggerRow[],
  operations: ReadonlyMap<string, MethodRow>,
  steps: ReadonlyMap<string, MethodRow>
): string | null {
  const sequence = [...operations.values()].sort(
    (a, b) => Number(a.order) - Number(b.order) || a.id.localeCompare(b.id)
  );
  const number = new Map(sequence.map((row, i) => [row.id, i + 1]));
  const name = (row: MethodRow) =>
    row.description
      ? `Op ${number.get(row.id)} (${row.description})`
      : `Op ${number.get(row.id)}`;
  const target = operations.get(targetId);
  if (!target)
    return "The operation to go back to is not in this method's routing";
  for (const trigger of correctionTriggers) {
    const step = steps.get(trigger.methodOperationStepId);
    const at = step && operations.get(step.operationId as string);
    if (at && number.get(target.id)! >= number.get(at.id)!)
      return `${name(target)} must come before ${name(at)}, whose result leads to this correction`;
  }
  return null;
}

/**
 * Why a correction cannot start at the step it names, or null: the step is in
 * the operation it goes back to. For Re-inspect that is the operation of every
 * step whose result leads to the correction, and the step is not after any of
 * them, or the check that found the problem would not run again.
 */
function targetStepRefusal(
  correction: MethodCorrectionRow,
  correctionTriggers: readonly MethodCorrectionTriggerRow[],
  operations: ReadonlyMap<string, MethodRow>,
  steps: ReadonlyMap<string, MethodRow>
): string | null {
  const { targetMethodOperationStepId: id, returnTo } = correction;
  if (!id || returnTo === "Continue") return null;
  const target = steps.get(id);
  if (!target || !operations.has(target.operationId as string))
    return "The step to go back to is not in this method's routing";
  if (returnTo === "Earlier Operation")
    return target.operationId === correction.targetMethodOperationId
      ? null
      : `"${target.name}" is not a step of the operation to go back to`;
  for (const trigger of correctionTriggers) {
    const found = steps.get(trigger.methodOperationStepId);
    if (!found) continue;
    if (found.operationId !== target.operationId)
      return `"${target.name}" is not in the operation of "${found.name}", whose result leads to this correction`;
    if (
      (Number(target.sortOrder) - Number(found.sortOrder) ||
        target.id.localeCompare(found.id)) > 0
    )
      return `"${target.name}" must not come after "${found.name}", whose result leads to this correction`;
  }
  return null;
}

/** One level's plan in a save to an item method's routing: the routing's, or one correction's. */
export type MethodLevelPlan = {
  /** Null for the routing. */
  correctionId: string | null;
  plan: MethodPlan;
};

export type MethodLevelsPlan = {
  /** The routing first, then each correction level in the order its first change came. */
  levels: MethodLevelPlan[];
  /** Every level's history entries; a correction level's carry its `correctionId`. */
  changes: RevisionChange[];
  refusals: MethodRefusal[];
  /** Every level's created rows by ref: refs are unique across the save. */
  created: MethodPlan["created"];
};

/** The level key of a change: `""` for the routing, else its correction's ref or id. */
const levelKey = (level: EntityRef | undefined) =>
  !level ? "" : "ref" in level ? `ref:${level.ref}` : `id:${level.lineageId}`;

/**
 * PURE. A correction's own document before it has a row: the level a
 * correction created in the same save takes its first operations on.
 */
export function emptyCorrectionDocument(
  routing: MethodDocument,
  correctionId: string
): MethodDocument {
  return {
    root: {
      ...routing.root,
      scope: { ...routing.root.scope, methodCorrectionId: correctionId }
    },
    rows: {
      operation: [],
      step: [],
      slide: [],
      parameter: [],
      tool: [],
      material: []
    },
    toolSteps: [],
    materialSteps: [],
    materialUses: [],
    kitContents: new Map(),
    labels: routing.labels,
    corrections: [],
    rework: [],
    childMethods: {}
  };
}

/** The correction ids a changeset needs the own documents of: levels it edits by id, and corrections it deletes. */
export function correctionLevelIds(changes: readonly MethodChange[]): string[] {
  const ids = new Set<string>();
  for (const change of changes) {
    if (change.level && "lineageId" in change.level)
      ids.add(change.level.lineageId);
    if (
      change.op === "delete" &&
      change.entity === "correction" &&
      !change.level
    )
      ids.add(change.lineageId);
  }
  return [...ids];
}

/**
 * PURE. Plan a save that spans an item method's routing and its corrections'
 * own rows, as one commit. Changes without a `level` plan on `doc`; each
 * level's changes plan on that correction's document, from `levels` (its own
 * rows, by correction id), or on an empty one for a correction a `correction`
 * create of the same save makes: its `ref` resolves to the id the create
 * takes. A deleted correction takes its own rows with it, each a history
 * entry made by the engine (`auto`). On any other document the changes plan
 * as `planMethodChange` plans them, and a `level` is refused.
 */
export function planMethodLevels(
  doc: MethodDocument,
  changes: readonly MethodChange[],
  ctx: MethodPlanContext & {
    /** The own documents of the corrections `correctionLevelIds` names. */
    levels?: ReadonlyMap<string, MethodDocument>;
  }
): MethodLevelsPlan {
  const groups = new Map<
    string,
    { level: EntityRef; changes: MethodChange[] }
  >();
  const routingChanges: MethodChange[] = [];
  for (const change of changes) {
    if (!change.level || !doc.correctionRows) {
      routingChanges.push(change);
      continue;
    }
    const key = levelKey(change.level);
    const group = groups.get(key) ?? { level: change.level, changes: [] };
    const { level: _level, ...rest } = change;
    group.changes.push(rest as MethodChange);
    groups.set(key, group);
  }

  const routing = planMethodChange(doc, routingChanges, ctx);
  const levels: MethodLevelPlan[] = [{ correctionId: null, plan: routing }];
  const changesOut = [...routing.changes];
  const refusals = [...routing.refusals];
  const created = { ...routing.created };
  const refuse = (
    code: MethodRefusalCode,
    change: MethodChange,
    level: EntityRef,
    message: string
  ) =>
    refusals.push({
      code,
      entity: change.entity,
      key: change.op === "create" ? change.ref : change.lineageId,
      message,
      level
    });

  const deleted = new Set(routing.corrections.deletes);
  const inserted = new Set(routing.corrections.inserts.map((row) => row.id));
  const plan = (
    correctionId: string,
    levelDoc: MethodDocument,
    levelChanges: MethodChange[],
    level: EntityRef | null
  ) => {
    const levelPlan = planMethodChange(levelDoc, levelChanges, ctx);
    levels.push({ correctionId, plan: levelPlan });
    for (const entry of levelPlan.changes)
      changesOut.push({
        ...entry,
        ...(level === null && { auto: true as const }),
        correctionId
      });
    for (const refusal of levelPlan.refusals)
      refusals.push(level ? { ...refusal, level } : refusal);
    for (const [ref, row] of Object.entries(levelPlan.created)) {
      if (ref in created) {
        refusals.push({
          code: "duplicate_ref",
          entity: "correction",
          key: ref,
          message: "Two creates share one ref",
          ...(level && { level })
        });
      } else created[ref] = row;
    }
  };

  // A deleted correction's rows go first, as history; the database's cascade
  // would remove them unseen.
  for (const correctionId of deleted) {
    const own = ctx.levels?.get(correctionId);
    if (!own) continue;
    plan(
      correctionId,
      own,
      // Parts first: an item method's operation delete would keep them, unassigned.
      (["material", "operation"] as const).flatMap((entity) =>
        own.rows[entity].map((row): MethodChange => ({
          op: "delete",
          entity,
          lineageId: row.lineageId
        }))
      ),
      null
    );
  }

  for (const { level, changes: levelChanges } of groups.values()) {
    const correctionId =
      "ref" in level
        ? routing.created[level.ref] &&
          inserted.has(routing.created[level.ref]!.id)
          ? routing.created[level.ref]!.id
          : undefined
        : level.lineageId;
    const exists =
      correctionId !== undefined &&
      (inserted.has(correctionId) ||
        doc.correctionRows!.correction.some((row) => row.id === correctionId));
    if (!correctionId || !exists || deleted.has(correctionId)) {
      for (const change of levelChanges)
        refuse(
          "not_found",
          change,
          level,
          correctionId && deleted.has(correctionId)
            ? "The correction is deleted in this save"
            : "The correction is not on this method"
        );
      continue;
    }
    const levelDoc = inserted.has(correctionId)
      ? emptyCorrectionDocument(doc, correctionId)
      : ctx.levels?.get(correctionId);
    if (!levelDoc) {
      for (const change of levelChanges)
        refuse(
          "not_found",
          change,
          level,
          "The correction is not on this method"
        );
      continue;
    }
    plan(correctionId, levelDoc, levelChanges, level);
  }

  return { levels, changes: changesOut, refusals, created };
}

export type MethodRevisionSource =
  Database["public"]["Enums"]["methodRevisionSource"];

/** A later commit's change that a changeset also makes. */
export type MethodConflict = {
  entity: MethodEntity;
  lineageId: string;
  /** The field both changed; absent when the later commit deleted the row. */
  field?: string;
  revision: number;
};

export type MethodCommitSummary = {
  revision: number;
  createdBy: string;
  createdAt: string;
  message: string;
  source: MethodRevisionSource;
};

/** A conflict as a review shows it: the commit that made it, and the field's three values. */
export type MethodConflictValues = MethodConflict & {
  /** The later commit that last changed the row. */
  commit: MethodCommitSummary;
  /** The field at the changeset's base revision. Absent for a deleted or moved row. */
  base?: unknown;
  /** The field after the later commits. */
  theirs?: unknown;
  /** The field in the changeset. */
  yours?: unknown;
};

/**
 * PURE. Each conflict with the later commit that made it, and the field's
 * value at the base revision, after the later commits, and in the changeset.
 */
export function methodConflictValues(
  changes: readonly MethodChange[],
  later: readonly (MethodCommitSummary & { changes: RevisionChange[] })[],
  conflicts: readonly MethodConflict[]
): MethodConflictValues[] {
  return conflicts.map((conflict) => {
    const { changes: _, ...commit } = later.find(
      (c) => c.revision === conflict.revision
    )!;
    const { field } = conflict;
    if (!field) return { ...conflict, commit };
    const sameRow = (entity: MethodEntity, lineageId: string) =>
      (entity === "workInstruction" ? "operation" : entity) ===
        conflict.entity && lineageId === conflict.lineageId;
    const written = later.flatMap((c) =>
      c.changes.flatMap((entry) =>
        sameRow(entry.entity, entry.lineageId) && entry.fields?.[field]
          ? [entry.fields[field]]
          : []
      )
    );
    const yours = changes.find(
      (change) =>
        change.op === "update" &&
        sameRow(change.entity, change.lineageId) &&
        field in change.fields
    );
    return {
      ...conflict,
      commit,
      base: written[0]?.before,
      theirs: written.at(-1)?.after,
      yours: yours?.op === "update" ? yours.fields[field] : undefined
    };
  });
}

/** A row's place among its siblings: the operation it hangs from (by lineage) and its order. */
export type RequestPosition = {
  operation: string | null;
  order: number | null;
};

/** A request's change that the target method no longer allows: a field another commit changed, or a row it removed. */
export type RequestConflict = {
  entity: MethodEntity;
  lineageId: string;
  /** The correction whose own row it is; absent on the routing. */
  correctionId?: string;
  /** The field whose value changed (`position` for a row's place); absent when the row is not on the target. */
  field?: string;
  /** The field when the author started the request. */
  base?: unknown;
  /** The field on the target now. */
  theirs?: unknown;
  /** The field in the request; absent for a move, whose new place the client describes. */
  yours?: unknown;
};

/** An approver's pick for one conflict: keep the target's value, or take the request's. */
export type ConflictResolution = "current" | "request";

/** A conflict's key, as an approver's `resolutions` name it: its row (`methodRowKey`) and field. */
export const requestConflictKey = (conflict: RequestConflict) =>
  `${methodRowKey(
    conflict.entity,
    conflict.lineageId,
    conflict.correctionId ? { lineageId: conflict.correctionId } : undefined
  )}:${conflict.field ?? ""}`;

type SnapshotEntry = {
  values: Record<string, unknown>;
  /** The rows it hangs from, by `methodRowKey`. */
  parents: string[];
};

type RowIndex = ReadonlyMap<string, SnapshotEntry>;

/**
 * Every row and link of a method by `methodRowKey`, built once: the
 * routing's, its corrections and their triggers, and each correction's own
 * rows from `levels`. A link's lineage is the lineages it joins, `"{tool or
 * material}:{step}"` (a use also names its item), as history and the editor
 * name it.
 */
function requestIndex(
  doc: MethodDocument,
  levels?: ReadonlyMap<string, MethodDocument>
): RowIndex {
  const index = new Map<string, SnapshotEntry>();
  indexSnapshot(index, buildMethodSnapshot(doc));
  const lineageOf = new Map<string, string>();
  for (const rows of [doc.rows.operation, doc.rows.step])
    for (const row of rows) lineageOf.set(row.id, row.lineageId);
  for (const c of doc.correctionRows?.correction ?? []) {
    const target = c.targetMethodOperationId
      ? lineageOf.get(c.targetMethodOperationId)
      : undefined;
    const step = c.targetMethodOperationStepId
      ? lineageOf.get(c.targetMethodOperationStepId)
      : undefined;
    index.set(methodRowKey("correction", c.id), {
      values: {
        name: c.name,
        description: c.description,
        returnTo: c.returnTo,
        maxAttempts: c.maxAttempts,
        order: c.order,
        targetOperation: target ? { lineageId: target } : null,
        targetStep: step ? { lineageId: step } : null
      },
      parents: []
    });
  }
  for (const t of doc.correctionRows?.correctionTrigger ?? []) {
    const step = lineageOf.get(t.methodOperationStepId);
    index.set(methodRowKey("correctionTrigger", t.id), {
      values: {
        correction: { lineageId: t.methodCorrectionId },
        listValue: t.listValue,
        measurementCondition: t.measurementCondition
      },
      parents: [
        methodRowKey("correction", t.methodCorrectionId),
        ...(step ? [methodRowKey("step", step)] : [])
      ]
    });
  }
  for (const [id, own] of levels ?? [])
    indexSnapshot(index, buildMethodSnapshot(own), { lineageId: id });
  return index;
}

function indexSnapshot(
  index: Map<string, SnapshotEntry>,
  snapshot: MethodSnapshot,
  level?: { lineageId: string }
) {
  const key = (entity: MethodEntity, lineageId: string) =>
    methodRowKey(entity, lineageId, level);
  for (const l of snapshot.toolSteps) {
    index.set(key("toolStep", `${l.tool}:${l.step}`), {
      values: {},
      parents: [key("tool", l.tool), key("step", l.step)]
    });
  }
  for (const l of snapshot.materialSteps) {
    index.set(key("materialStep", `${l.material}:${l.step}`), {
      values: { quantity: l.quantity },
      parents: [key("material", l.material), key("step", l.step)]
    });
  }
  for (const u of snapshot.materialUses) {
    index.set(key("materialUse", `${u.kitMaterial}:${u.itemId}:${u.step}`), {
      values: { quantity: u.quantity },
      parents: [key("material", u.kitMaterial), key("step", u.step)]
    });
  }
  for (const rowType of METHOD_ROW_ENTITIES) {
    const parent = SNAPSHOT_PARENT[rowType];
    for (const row of snapshot.rows[rowType]) {
      const above = parent ? row[parent] : null;
      index.set(key(rowType, String(row.lineage)), {
        values: row,
        parents:
          parent && above
            ? [key(parent, String(above))]
            : level
              ? [methodRowKey("correction", level.lineageId)]
              : []
      });
    }
  }
}

/** The index key of a saved row or link; a work instruction is its operation's. */
const entryKey = (
  entity: MethodEntity,
  lineageId: string,
  level?: EntityRef
): string => methodRowKey(rowEntity(entity) ?? entity, lineageId, level);

/** The entity a create hangs from: a slide, a link and a trigger from a step, the rest from an operation. */
const createParentEntity = (entity: MethodEntity): MethodRowEntity =>
  entity === "slide" ||
  entity === "toolStep" ||
  entity === "materialStep" ||
  entity === "materialUse" ||
  entity === "correctionTrigger"
    ? "step"
    : "operation";

/** The entity each field that points at a row names. */
const REF_FIELD_ENTITY: Readonly<Record<string, MethodEntity>> = {
  tool: "tool",
  material: "material",
  kitMaterial: "material",
  correction: "correction",
  targetOperation: "operation",
  targetStep: "step"
};

const isEntityRef = (value: unknown): value is EntityRef =>
  !!value &&
  typeof value === "object" &&
  (("ref" in value && typeof value.ref === "string") ||
    ("lineageId" in value && typeof value.lineageId === "string"));

/**
 * The creates of a changeset, found as a change names them: by `ref`, or by
 * the lineage the create chose, which is how the editor names every row.
 */
function createdRows(changes: readonly MethodChange[]) {
  const byRef = new Map<string, MethodChange>();
  const byKey = new Map<string, MethodChange>();
  for (const change of changes) {
    if (change.op !== "create") continue;
    byRef.set(change.ref, change);
    if (change.lineageId)
      byKey.set(
        entryKey(change.entity, change.lineageId, change.level),
        change
      );
  }
  const find = (
    entity: MethodEntity,
    ref: EntityRef | null | undefined,
    level?: EntityRef
  ) =>
    !ref
      ? undefined
      : "ref" in ref
        ? byRef.get(ref.ref)
        : byKey.get(entryKey(entity, ref.lineageId, level));
  /** The creates a change needs: its correction, its parent, the row it goes after, a link's target. */
  const neededBy = (change: MethodChange): MethodChange[] => {
    const { level } = change;
    const needed = [find("correction", level)];
    if (change.op === "create")
      needed.push(
        find(createParentEntity(change.entity), change.parent, level)
      );
    if (change.op === "move")
      needed.push(find("operation", change.to.operation, level));
    if (change.op === "create" || change.op === "move")
      needed.push(find(change.entity, change.position?.after, level));
    if (change.op === "create" || change.op === "update")
      for (const [field, value] of Object.entries(change.fields))
        if (isEntityRef(value))
          needed.push(
            find(REF_FIELD_ENTITY[field] ?? change.entity, value, level)
          );
    return needed.filter((c) => c !== undefined);
  };
  return { find, neededBy };
}

type CreatedRows = ReturnType<typeof createdRows>;

/** A row's place on a snapshot: its operation's lineage (none for an operation or a whole-method part) and its order. */
function snapshotPosition(
  entity: MethodEntity,
  values: Record<string, unknown>
): RequestPosition {
  const row = rowEntity(entity);
  const column = row ? ORDER_COLUMN[row] : undefined;
  const order = column ? values[column] : null;
  const operation =
    row && SNAPSHOT_PARENT[row] === "operation" ? values.operation : null;
  return {
    operation: typeof operation === "string" ? operation : null,
    order: order === undefined || order === null ? null : Number(order)
  };
}

/** A client's base place, `{ operation, order }`; null when it is not one. */
function basePosition(value: unknown): RequestPosition | null {
  if (!value || typeof value !== "object") return null;
  const { operation, order } = value as Record<string, unknown>;
  return {
    operation: typeof operation === "string" ? operation : null,
    order: order === undefined || order === null ? null : Number(order)
  };
}

const samePosition = (a: RequestPosition, b: RequestPosition) =>
  a.operation === b.operation && valuesEqual(a.order, b.order);

/**
 * The conflicts one change of a request meets on a target: its row or its
 * new row's parent is gone, a field it sets changed since the request's base,
 * or the row it places (a move, or an update of its order column) was placed
 * elsewhere since. A move without a base place (an older request) does not
 * conflict.
 */
function changeConflicts(
  index: RowIndex,
  created: CreatedRows,
  change: MethodChange,
  baseValues: Readonly<Record<string, unknown>>
): RequestConflict[] {
  const { level } = change;
  const correctionId = level && "lineageId" in level ? level.lineageId : null;
  if (correctionId && !index.has(methodRowKey("correction", correctionId)))
    return [{ entity: "correction", lineageId: correctionId }];
  const on = correctionId ? { correctionId } : {};
  if (change.op === "create") {
    const parent = createParentEntity(change.entity);
    return change.parent &&
      "lineageId" in change.parent &&
      !index.has(entryKey(parent, change.parent.lineageId, level)) &&
      !created.find(parent, change.parent, level)
      ? [{ entity: parent, lineageId: change.parent.lineageId, ...on }]
      : [];
  }
  const { entity, lineageId } = change;
  const row = index.get(entryKey(entity, lineageId, level));
  if (!row) return [{ entity, lineageId, ...on }];
  const baseOf = (field: string) =>
    baseValues[`${methodRowKey(entity, lineageId, level)}:${field}`];
  if (change.op === "move") {
    const base = basePosition(baseOf("position"));
    const theirs = snapshotPosition(entity, row.values);
    return base && !samePosition(theirs, base)
      ? [{ entity, lineageId, ...on, field: "position", base, theirs }]
      : [];
  }
  if (change.op !== "update") return [];
  const conflicts: RequestConflict[] = [];
  for (const [field, yours] of Object.entries(change.fields)) {
    const base = baseOf(field);
    const theirs = row.values[field];
    if (valuesEqual(theirs, base) || valuesEqual(theirs, yours)) continue;
    if (conflictField(entity, field) === "position") {
      const place = snapshotPosition(entity, row.values);
      const at = (order: unknown): RequestPosition => ({
        operation: place.operation,
        order: order === undefined || order === null ? null : Number(order)
      });
      conflicts.push({
        entity,
        lineageId,
        ...on,
        field: "position",
        base: at(base),
        theirs: place,
        yours: at(yours)
      });
    } else {
      conflicts.push({ entity, lineageId, ...on, field, base, theirs, yours });
    }
  }
  return conflicts;
}

/**
 * PURE. The changes of a request that `target` no longer allows, in change
 * order, one per key (`requestConflictKey`). Rows pair by lineage, so the
 * target may be another version than the one the author edited. A field
 * conflicts when the target's value differs from the author's base value and
 * from the request's value; a row's place (`position`) when the target placed
 * it elsewhere since the base. `levels` holds the own rows of each correction
 * the request edits or deletes (`correctionLevelIds`).
 */
export function requestConflicts(
  target: MethodDocument,
  changes: readonly MethodChange[],
  baseValues: Readonly<Record<string, unknown>>,
  levels?: ReadonlyMap<string, MethodDocument>
): RequestConflict[] {
  const index = requestIndex(target, levels);
  const created = createdRows(changes);
  const conflicts = new Map<string, RequestConflict>();
  for (const change of changes) {
    for (const conflict of changeConflicts(
      index,
      created,
      change,
      baseValues
    )) {
      const key = requestConflictKey(conflict);
      if (!conflicts.has(key)) conflicts.set(key, conflict);
    }
  }
  return [...conflicts.values()];
}

/**
 * PURE. A request's changes after the approver's pick for each conflict on
 * `target`: "current" drops the request's change of that field or place (a
 * gone row drops the change, and every new row under it), "request" keeps it.
 * An error when a conflict has no pick, or "request" is picked for a row the
 * target no longer has.
 */
export function resolveRequestConflicts(
  target: MethodDocument,
  changes: readonly MethodChange[],
  baseValues: Readonly<Record<string, unknown>>,
  resolutions: Readonly<Record<string, ConflictResolution>>,
  levels?: ReadonlyMap<string, MethodDocument>
): { changes: MethodChange[] } | { error: string } {
  const index = requestIndex(target, levels);
  const created = createdRows(changes);
  const perChange = changes.map((change) =>
    changeConflicts(index, created, change, baseValues)
  );
  for (const conflict of perChange.flat()) {
    const pick = resolutions[requestConflictKey(conflict)];
    if (pick !== "current" && pick !== "request") {
      return { error: "Choose a value for each conflict" };
    }
    if (pick === "request" && !conflict.field) {
      return {
        error:
          "The method no longer has a row this request changes: keep the current method for it"
      };
    }
  }

  const dropped = new Set<MethodChange>();
  const kept: MethodChange[] = [];
  for (const [i, change] of changes.entries()) {
    const current = perChange[i]!.filter(
      (c) => resolutions[requestConflictKey(c)] === "current"
    );
    const gone =
      created.neededBy(change).some((row) => dropped.has(row)) ||
      current.some((c) => !c.field) ||
      (change.op === "move" && current.length > 0);
    if (gone) {
      dropped.add(change);
      continue;
    }
    if (current.length === 0 || change.op !== "update") {
      kept.push(change);
      continue;
    }
    const fieldsDropped = new Set(current.map((c) => c.field));
    const fields = Object.fromEntries(
      Object.entries(change.fields).filter(
        ([field]) => !fieldsDropped.has(conflictField(change.entity, field))
      )
    );
    if (Object.keys(fields).length > 0) kept.push({ ...change, fields });
  }
  return { changes: kept };
}

/**
 * The key an approver ticks a change by: its row's `methodRowKey`. A new link
 * is named by the rows it joins and a new trigger by its step and result, as
 * the review names them, whatever `ref` the author gave.
 */
function requestRowKey(change: MethodChange, created: CreatedRows): string {
  if (change.op !== "create")
    return methodRowKey(change.entity, change.lineageId, change.level);
  const lineage = (entity: MethodEntity, ref: unknown) => {
    if (!isEntityRef(ref)) return "";
    if ("lineageId" in ref) return ref.lineageId;
    const row = created.find(entity, ref, change.level);
    return (row?.op === "create" && row.lineageId) || ref.ref;
  };
  const { entity, fields } = change;
  const step = () => lineage("step", change.parent);
  const name =
    entity === "toolStep"
      ? `${lineage("tool", fields.tool)}:${step()}`
      : entity === "materialStep"
        ? `${lineage("material", fields.material)}:${step()}`
        : entity === "materialUse"
          ? `${lineage("material", fields.kitMaterial)}:${fields.itemId}:${step()}`
          : entity === "correctionTrigger"
            ? newTriggerName(step(), fields)
            : (change.lineageId ?? change.ref);
  return methodRowKey(
    entity,
    name,
    // A correction the request also makes goes by its lineage, as its own key does.
    change.level && { lineageId: lineage("correction", change.level) }
  );
}

/** A new trigger's name in a review: its step's lineage and the result it starts from. */
export const newTriggerName = (
  step: string,
  trigger: { listValue?: unknown; measurementCondition?: unknown }
) => `${step}|${trigger.listValue ?? trigger.measurementCondition}`;

/**
 * PURE. A request's changes with a lineage on each row it creates, so the
 * review, the approver's ticks and the commit name one new row the same way.
 */
export function withCreatedLineages(
  changes: readonly MethodChange[],
  newLineageId: () => string
): MethodChange[] {
  return changes.map((change) =>
    change.op === "create" && rowEntity(change.entity) && !change.lineageId
      ? { ...change, lineageId: newLineageId() }
      : change
  );
}

/**
 * PURE. Point the changes left on a request at the rows an approval already
 * created. A `{ ref }` resolves only among creates in its own changeset, so a
 * row whose parent was approved without it would otherwise be orphaned.
 */
export function resolveCreatedRefs(
  changes: readonly MethodChange[],
  created: Readonly<Record<string, { lineageId: string }>>
): MethodChange[] {
  const swap = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(swap);
    if (value === null || typeof value !== "object") return value;
    const ref = (value as { ref?: unknown }).ref;
    if (typeof ref === "string" && Object.keys(value).length === 1) {
      const row = created[ref];
      return row ? { lineageId: row.lineageId } : value;
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, v]) => [key, swap(v)])
    );
  };
  return changes.map((change) => swap(change) as MethodChange);
}

/**
 * PURE. Split a request into the rows an approver ticked, with every change
 * they need to commit on their own, and the rest. A ticked row brings the
 * creates it names (its parent, the row it goes after, a link's target). A
 * ticked delete brings the deletes of the rows under it in `doc`. Both lists
 * keep the order of `changes`.
 */
export function selectRequestRows(
  doc: MethodDocument,
  changes: readonly MethodChange[],
  keys: ReadonlySet<string>,
  levels?: ReadonlyMap<string, MethodDocument>
): { approved: MethodChange[]; remaining: MethodChange[] } {
  const index = requestIndex(doc, levels);
  const created = createdRows(changes);
  const keyOf = (change: Extract<MethodChange, { op: "delete" }>) =>
    entryKey(change.entity, change.lineageId, change.level);
  // Each delete under its ancestors' index keys, walked once per delete.
  const deletesUnder = new Map<string, MethodChange[]>();
  for (const change of changes) {
    if (change.op !== "delete") continue;
    const seen = new Set<string>();
    const stack = [...(index.get(keyOf(change))?.parents ?? [])];
    while (stack.length > 0) {
      const key = stack.pop()!;
      if (seen.has(key)) continue;
      seen.add(key);
      const under = deletesUnder.get(key);
      if (under) under.push(change);
      else deletesUnder.set(key, [change]);
      stack.push(...(index.get(key)?.parents ?? []));
    }
  }

  const selected = new Set<MethodChange>();
  const queue: MethodChange[] = [];
  const add = (change: MethodChange) => {
    if (selected.has(change)) return;
    selected.add(change);
    queue.push(change);
  };
  for (const change of changes) {
    if (keys.has(requestRowKey(change, created))) add(change);
  }
  while (queue.length > 0) {
    const change = queue.pop()!;
    for (const row of created.neededBy(change)) add(row);
    if (change.op !== "delete") continue;
    for (const under of deletesUnder.get(keyOf(change)) ?? []) add(under);
  }

  return {
    approved: changes.filter((change) => selected.has(change)),
    remaining: changes.filter((change) => !selected.has(change))
  };
}

// -----------------------------------------------------------------------------
// Waiting requests: the method as its author sees it, with the changes they
// sent for approval in place, before any of them is saved.
// -----------------------------------------------------------------------------

const WAITING_ID = "waiting_";

/** The id of a row only a waiting request holds: the approval that saves the row gives it its own. */
export const waitingId = (prefix: string, n: number) =>
  `${WAITING_ID}${prefix}_${n}`;

export const isWaitingId = (id: string | null | undefined): boolean =>
  !!id && id.startsWith(WAITING_ID);

type InsertDefaults = Record<
  MethodRowEntity,
  Readonly<Record<string, unknown>>
>;

const OPERATION_DEFAULTS = {
  laborTime: 0,
  laborUnit: "Hours/Piece",
  machineTime: 0,
  machineUnit: "Hours/Piece",
  operationLeadTime: 0,
  operationMinimumCost: 0,
  operationOrder: "After Previous",
  operationType: "Process",
  operationUnitCost: 0,
  operationVersion: 1,
  order: 1,
  setupTime: 0,
  setupUnit: "Total Hours",
  tags: [],
  workInstruction: {}
};
const STEP_DEFAULTS = { description: {}, required: false, sortOrder: 1 };
const SLIDE_DEFAULTS = { annotations: [], size: "medium", sortOrder: 1 };

/**
 * What the database fills in for a column an insert leaves out, for the
 * columns a document reads. A later request edits a waiting row from these
 * values, so they must be the ones the approval will store: a difference would
 * read as someone else's change. An integration test holds them to the tables.
 */
export const INSERT_DEFAULTS: Record<"make" | "job", InsertDefaults> = {
  make: {
    operation: { ...OPERATION_DEFAULTS, active: true },
    step: { ...STEP_DEFAULTS, active: true },
    slide: SLIDE_DEFAULTS,
    parameter: {},
    tool: { quantity: 1 },
    material: {
      itemType: "Material",
      kit: false,
      methodType: "Pull from Inventory",
      order: 1,
      scrapQuantity: 0,
      sourcingType: "Specified",
      storageUnitIds: {},
      tags: []
    }
  },
  job: {
    operation: {
      ...OPERATION_DEFAULTS,
      laborRate: 0,
      machineRate: 0,
      overheadRate: 0
    },
    step: STEP_DEFAULTS,
    slide: SLIDE_DEFAULTS,
    parameter: {},
    tool: { quantity: 1 },
    material: {
      estimatedQuantity: 0,
      itemType: "Part",
      kit: false,
      methodType: "Make to Order",
      order: 1,
      quantity: 0,
      quantityIssued: 0,
      requiresBatchTracking: false,
      requiresSerialTracking: false,
      scrapQuantity: 0,
      unitCost: 0
    }
  }
};

/** Rows after their inserts, updates and deletes. */
function writtenRows<R extends { id: string }>(
  rows: readonly R[],
  writes: {
    inserts: readonly R[];
    updates: readonly { id: string; data: Partial<R> }[];
    deletes: readonly string[];
  }
): R[] {
  const updates = new Map(writes.updates.map((u) => [u.id, u.data]));
  const deleted = new Set(writes.deletes);
  return [
    ...rows
      .filter((row) => !deleted.has(row.id))
      .map((row) =>
        updates.has(row.id) ? { ...row, ...updates.get(row.id) } : row
      ),
    ...writes.inserts
  ];
}

/** One level's document with its plan written. */
function plannedDocument(
  doc: MethodDocument,
  plan: MethodPlan,
  newKitContents: MethodPlanContext["newKitContents"]
): MethodDocument {
  const defaults = INSERT_DEFAULTS[doc.root.type === "job" ? "job" : "make"];
  const rows = {} as MethodDocument["rows"];
  for (const entity of METHOD_ROW_ENTITIES) {
    const { inserts, ...writes } = plan.rows[entity];
    rows[entity] = writtenRows(doc.rows[entity], {
      ...writes,
      inserts: inserts.map((row) => ({
        ...defaults[entity],
        // An insert leaves an undefined value out: its default applies.
        ...Object.fromEntries(
          Object.entries(row).filter(([, value]) => value !== undefined)
        ),
        id: row.id,
        lineageId: row.lineageId
      }))
    });
  }
  const linkWrites = <L>(
    links: readonly L[],
    key: (link: L) => string,
    writes: { inserts: L[]; updates?: L[]; deletes: L[] }
  ): L[] => {
    const next = new Map(links.map((link) => [key(link), link]));
    for (const link of writes.deletes) next.delete(key(link));
    for (const link of [...(writes.updates ?? []), ...writes.inserts])
      next.set(key(link), link);
    return [...next.values()];
  };
  const kitContents = new Map(doc.kitContents);
  for (const [ref, row] of Object.entries(plan.created)) {
    const contents = newKitContents?.get(ref);
    if (contents) kitContents.set(row.id, new Map(contents));
  }
  return {
    ...doc,
    rows,
    toolSteps: linkWrites(
      doc.toolSteps,
      (l) => toolStepKey(l.toolId, l.stepId),
      plan.toolSteps
    ),
    materialSteps: linkWrites(
      doc.materialSteps,
      (l) => materialStepKey(l.materialId, l.stepId),
      plan.materialSteps
    ),
    materialUses: writtenRows(doc.materialUses, {
      ...plan.materialUses,
      updates: plan.materialUses.updates.map(({ id, quantity }) => ({
        id,
        data: { quantity }
      }))
    }),
    kitContents,
    ...(doc.correctionRows && {
      correctionRows: {
        correction: writtenRows(
          doc.correctionRows.correction,
          plan.corrections
        ),
        correctionTrigger: writtenRows(
          doc.correctionRows.correctionTrigger,
          plan.correctionTriggers
        )
      }
    })
  };
}

/** A method and the own documents of its corrections, by correction id. */
export type MethodLevels = {
  doc: MethodDocument;
  levels: ReadonlyMap<string, MethodDocument>;
};

/**
 * PURE. A method as `plan` leaves it, without writing it: the documents a read
 * after the commit would return, less what only the database computes.
 */
export function plannedMethod(
  { doc, levels }: MethodLevels,
  plan: MethodLevelsPlan,
  newKitContents?: MethodPlanContext["newKitContents"]
): MethodLevels {
  const nextLevels = new Map(levels);
  let next = doc;
  for (const { correctionId, plan: levelPlan } of plan.levels) {
    if (correctionId === null) {
      next = plannedDocument(doc, levelPlan, newKitContents);
      for (const row of levelPlan.corrections.inserts)
        nextLevels.set(row.id, emptyCorrectionDocument(doc, row.id));
      continue;
    }
    const own = nextLevels.get(correctionId);
    if (own)
      nextLevels.set(
        correctionId,
        plannedDocument(own, levelPlan, newKitContents)
      );
  }
  for (const id of plan.levels[0]?.plan.corrections.deletes ?? [])
    nextLevels.delete(id);
  return { doc: next, levels: nextLevels };
}

/**
 * PURE. The rows of the editor a plan touches, by `methodRowKey`: a link, a
 * point of use and a trigger mark their step, a work instruction its
 * operation. Rows the planner moved along (`auto`) are not the request's own.
 */
export function touchedRowKeys(
  changes: readonly RevisionChange[],
  after: MethodDocument
): string[] {
  const stepOf = (id: string) => {
    const trigger = after.correctionRows?.correctionTrigger.find(
      (t) => t.id === id
    );
    return after.rows.step.find((s) => s.id === trigger?.methodOperationStepId)
      ?.lineageId;
  };
  const keys = new Set<string>();
  for (const change of changes) {
    if (change.auto) continue;
    const { entity, lineageId } = change;
    const level = change.correctionId
      ? { lineageId: change.correctionId }
      : undefined;
    const isLink =
      entity === "toolStep" ||
      entity === "materialStep" ||
      entity === "materialUse";
    const row = rowEntity(entity);
    if (row || entity === "correction")
      keys.add(methodRowKey(row ?? entity, lineageId, level));
    else {
      // A link's lineage ends with its step's.
      const step = isLink ? lineageId.split(":").at(-1) : stepOf(lineageId);
      if (step) keys.add(methodRowKey("step", step, level));
    }
  }
  return [...keys];
}

/**
 * PURE. What stands between a request and `target`: each conflict, and each
 * row it names (a parent, the row it goes after, a link's target) that is
 * neither on the target nor made by the request. Empty: it can be approved.
 */
export function requestObstacles(
  target: MethodLevels,
  {
    changes,
    baseValues
  }: {
    changes: readonly MethodChange[];
    baseValues: Readonly<Record<string, unknown>>;
  }
): Set<string> {
  const { doc, levels } = target;
  const obstacles = new Set(
    requestConflicts(doc, changes, baseValues, levels).map(requestConflictKey)
  );
  const index = requestIndex(doc, levels);
  const created = createdRows(changes);
  for (const change of changes) {
    const { level } = change;
    const need = (entity: MethodEntity, ref: EntityRef | null | undefined) => {
      if (!ref || !("lineageId" in ref)) return;
      // A correction is on the routing, whatever level names it.
      const at = entity === "correction" ? undefined : level;
      const key = entryKey(entity, ref.lineageId, at);
      if (!index.has(key) && !created.find(entity, ref, at))
        obstacles.add(`${key}:`);
    };
    need("correction", level);
    if (change.op === "create")
      need(createParentEntity(change.entity), change.parent);
    if (change.op === "move") need("operation", change.to.operation);
    if (change.op === "create" || change.op === "move")
      need(change.entity, change.position?.after);
    if (change.op === "create" || change.op === "update")
      for (const [field, value] of Object.entries(change.fields)) {
        const entity = REF_FIELD_ENTITY[field];
        if (entity && isEntityRef(value)) need(entity, value);
      }
  }
  return obstacles;
}

/** A request of the reader's own that waits on an approver, as the editor marks it. */
export type WaitingRequest = {
  id: string;
  readableId: string;
  message: string;
  submittedAt: string;
  /** The rows it touches, as the editor keys them (`touchedRowKeys`). */
  rows: string[];
  /**
   * `unplaced`: the method no longer has what it changes, so the editor does
   * not show it. `changed`: someone saved another value for a field or place
   * it changes, so an approver picks one or returns it. Null: neither.
   */
  problem: "unplaced" | "changed" | null;
};

/** A method with its reader's waiting requests in place: what their next change is made on. */
export type WaitingMethod = {
  document: MethodDocumentJson;
  /** Each correction's own document, by correction id. */
  correctionDocuments: Record<string, MethodDocumentJson>;
  requests: WaitingRequest[];
};

/** What a commit of a changeset would do, planned against the head revision. */
export type MethodCommitPreview = {
  /** The method's head revision, which the plan was made against. */
  head: number;
  /** What the commit would write, row by row: the entries its history would hold. */
  diff: RevisionChange[];
  /** The changes the commit would refuse; it commits none of them while one is refused. */
  refusals: MethodRefusal[];
  /** The fields a commit after the base revision also changed. */
  conflicts: MethodConflictValues[];
  /** The release-control warning, when the company warns rather than refuses. */
  warning?: string;
};

/** Why an upgrade cannot take one of the released version's changes by itself. */
export type UpgradeConflict = {
  entity: MethodEntity;
  /** The row's lineage, or a link's key. */
  lineageId: string;
  /** The field both sides changed; null when the conflict is the whole row. */
  field: string | null;
  reason:
    | "both_changed"
    | "changed_here_deleted_upstream"
    | "deleted_here_changed_upstream"
    | MethodRefusalCode;
  base?: unknown;
  theirs?: unknown;
  ours?: unknown;
  message: string;
};

/** A row's parent in a snapshot: the field that names it, and its entity. */
const SNAPSHOT_PARENT: Record<MethodRowEntity, "operation" | "step" | null> = {
  operation: null,
  material: "operation",
  step: "operation",
  parameter: "operation",
  tool: "operation",
  slide: "step"
};

/** Parents first, so a created child can name a parent created before it. */
const MERGE_ORDER = [
  "operation",
  "material",
  "step",
  "tool",
  "parameter",
  "slide"
] as const satisfies readonly MethodRowEntity[];

export type SnapshotRow = Record<string, unknown>;

/**
 * PURE. A version's snapshot as a job made from it has it: without the
 * operations and steps that are off, the rows under them (steps, parameters,
 * tools and parts on an off operation, slides of an off step), a part or tool
 * linked only to off steps, and every link to a row left out. No row keeps
 * `active`: a job's rows have no such column, so it would read as a change.
 */
export function withoutOffRows(version: MethodSnapshot): MethodSnapshot {
  const offRows = offRowsOf(version);
  const strip = ({ active: _active, ...row }: SnapshotRow) => row;
  return {
    ...offRows,
    rows: Object.fromEntries(
      METHOD_ROW_ENTITIES.map((entity) => [
        entity,
        offRows.rows[entity].map(strip)
      ])
    ) as MethodSnapshot["rows"]
  };
}

function offRowsOf(snapshot: MethodSnapshot): MethodSnapshot {
  const off = (row: SnapshotRow) => row.active === false;
  const offOperations = new Set(
    snapshot.rows.operation.filter(off).map((row) => row.lineage as string)
  );
  const underOffOperation = (row: SnapshotRow) =>
    typeof row.operation === "string" && offOperations.has(row.operation);
  const offSteps = new Set(
    snapshot.rows.step
      .filter((row) => off(row) || underOffOperation(row))
      .map((row) => row.lineage as string)
  );
  if (offOperations.size === 0 && offSteps.size === 0) return snapshot;

  // A part or tool linked to steps, every one of them off.
  const stepsOf = (pairs: [string, string][]) => {
    const steps = new Map<string, string[]>();
    for (const [row, step] of pairs) {
      steps.set(row, [...(steps.get(row) ?? []), step]);
    }
    return steps;
  };
  const onlyOffSteps = (steps: string[] | undefined) =>
    !!steps && steps.length > 0 && steps.every((step) => offSteps.has(step));
  const materialSteps = stepsOf([
    ...snapshot.materialSteps.map((l): [string, string] => [
      l.material,
      l.step
    ]),
    ...snapshot.materialUses.map((l): [string, string] => [
      l.kitMaterial,
      l.step
    ])
  ]);
  const toolSteps = stepsOf(
    snapshot.toolSteps.map((l): [string, string] => [l.tool, l.step])
  );

  const keep: Record<MethodRowEntity, (row: SnapshotRow) => boolean> = {
    operation: (row) => !off(row),
    step: (row) => !offSteps.has(row.lineage as string),
    parameter: (row) => !underOffOperation(row),
    tool: (row) =>
      !underOffOperation(row) &&
      !onlyOffSteps(toolSteps.get(row.lineage as string)),
    material: (row) =>
      !underOffOperation(row) &&
      !onlyOffSteps(materialSteps.get(row.lineage as string)),
    slide: (row) => !(typeof row.step === "string" && offSteps.has(row.step))
  };
  const rows = Object.fromEntries(
    METHOD_ROW_ENTITIES.map((entity) => [
      entity,
      snapshot.rows[entity].filter(keep[entity])
    ])
  ) as MethodSnapshot["rows"];
  const kept = (entity: MethodRowEntity) =>
    new Set(rows[entity].map((row) => row.lineage as string));
  const [tools, materials, steps] = [
    kept("tool"),
    kept("material"),
    kept("step")
  ];
  return {
    rows,
    toolSteps: snapshot.toolSteps.filter(
      (l) => tools.has(l.tool) && steps.has(l.step)
    ),
    materialSteps: snapshot.materialSteps.filter(
      (l) => materials.has(l.material) && steps.has(l.step)
    ),
    materialUses: snapshot.materialUses.filter(
      (l) => materials.has(l.kitMaterial) && steps.has(l.step)
    )
  };
}

/**
 * PURE. The changes that bring a job or quote method (`ours`) from the
 * released version it was copied from (`base`) to a newer one (`theirs`),
 * paired by lineage: a three-way merge. A field the release changed and ours
 * did not is taken; a field both changed to different values is a conflict,
 * as is a change the method's recorded work refuses. Ours keeps its own edits.
 */
export function mergeMethodUpgrade(
  baseVersion: MethodSnapshot,
  theirsVersion: MethodSnapshot,
  oursDoc: MethodDocument
): { changes: MethodChange[]; conflicts: UpgradeConflict[] } {
  // A job never had the rows that are off: one turned off is removed, one turned on is added.
  const base = withoutOffRows(baseVersion);
  const theirs = withoutOffRows(theirsVersion);
  const ours = buildMethodSnapshot(oursDoc);
  const byLineage = (snapshot: MethodSnapshot) =>
    Object.fromEntries(
      METHOD_ROW_ENTITIES.map((entity) => [
        entity,
        new Map(
          snapshot.rows[entity].map((row) => [row.lineage as string, row])
        )
      ])
    ) as Record<MethodRowEntity, Map<string, SnapshotRow>>;
  const B = byLineage(base);
  const T = byLineage(theirs);
  const O = byLineage(ours);
  const type = oursDoc.root.type;
  const writable = (entity: MethodRowEntity) =>
    new Set([
      ...EDITABLE_FIELDS[entity],
      ...(ROOT_EDITABLE_FIELDS[type]?.[entity] ?? []),
      ...(ORDER_COLUMN[entity] ? [ORDER_COLUMN[entity]] : [])
    ]);

  const changes: MethodChange[] = [];
  const conflicts: UpgradeConflict[] = [];
  const created = new Set<string>();
  const deleted = new Set<string>();
  const key = (entity: string, lineageId: string) => `${entity}:${lineageId}`;
  const refOf = (entity: MethodRowEntity, lineageId: string): EntityRef =>
    created.has(key(entity, lineageId))
      ? { ref: key(entity, lineageId) }
      : { lineageId };
  const has = (entity: MethodRowEntity, lineageId: string) =>
    O[entity].has(lineageId) || created.has(key(entity, lineageId));
  const changedFrom = (was: SnapshotRow, now: SnapshotRow) =>
    Object.keys(was).some((field) => !valuesEqual(was[field], now[field]));

  for (const entity of MERGE_ORDER) {
    const fields = writable(entity);
    const parent = SNAPSHOT_PARENT[entity];
    for (const [lineageId, their] of T[entity]) {
      const was = B[entity].get(lineageId);
      const our = O[entity].get(lineageId);
      if (!was) {
        // Added by the release. Already here: a merge that ran before.
        if (our) continue;
        const parentLineage = parent ? (their[parent] as string | null) : null;
        if (parent && parentLineage && !has(parent, parentLineage)) {
          conflicts.push({
            entity,
            lineageId,
            field: null,
            reason: "deleted_here_changed_upstream",
            message: `The release adds a ${entity} to a ${parent} this method removed`
          });
          continue;
        }
        changes.push({
          op: "create",
          entity,
          ref: key(entity, lineageId),
          lineageId,
          ...(parent &&
            parentLineage && { parent: refOf(parent, parentLineage) }),
          fields: Object.fromEntries(
            Object.entries(their).filter(([field]) => fields.has(field))
          )
        });
        created.add(key(entity, lineageId));
        continue;
      }
      if (!our) {
        if (changedFrom(was, their)) {
          conflicts.push({
            entity,
            lineageId,
            field: null,
            reason: "deleted_here_changed_upstream",
            message: `The release changes a ${entity} this method removed`
          });
        }
        continue;
      }
      const update: Record<string, unknown> = {};
      for (const field of Object.keys(their)) {
        // A base snapshot older than the column (a tool's order) cannot
        // say who changed it: this method keeps its own value.
        if (!fields.has(field) || !(field in our) || !(field in was)) continue;
        const [b, t, o] = [was[field], their[field], our[field]];
        if (valuesEqual(b, t) || valuesEqual(o, t)) continue;
        if (valuesEqual(o, b)) update[field] = t;
        else {
          conflicts.push({
            entity,
            lineageId,
            field,
            reason: "both_changed",
            base: b,
            theirs: t,
            ours: o,
            message: `Both the release and this method changed ${field}`
          });
        }
      }
      if (Object.keys(update).length > 0) {
        changes.push({ op: "update", entity, lineageId, fields: update });
      }
      // A move to another operation.
      if (parent === "operation" && entity !== "parameter") {
        const [b, t, o] = [was.operation, their.operation, our.operation];
        if (!valuesEqual(b, t) && !valuesEqual(o, t)) {
          if (valuesEqual(o, b)) {
            changes.push({
              op: "move",
              entity: entity as "step" | "material" | "tool",
              lineageId,
              to: {
                operation: typeof t === "string" ? refOf("operation", t) : null
              }
            });
          } else {
            conflicts.push({
              entity,
              lineageId,
              field: "operation",
              reason: "both_changed",
              base: b,
              theirs: t,
              ours: o,
              message: `Both the release and this method moved the ${entity}`
            });
          }
        }
      }
    }
    // Removed by the release: delete it, unless ours changed it since, or
    // its parent goes with it.
    for (const [lineageId, was] of B[entity]) {
      if (T[entity].has(lineageId)) continue;
      const our = O[entity].get(lineageId);
      if (!our) continue;
      const parentLineage = parent ? (was[parent] as string | null) : null;
      if (parent && parentLineage && deleted.has(key(parent, parentLineage))) {
        deleted.add(key(entity, lineageId));
        continue;
      }
      if (changedFrom(was, our)) {
        conflicts.push({
          entity,
          lineageId,
          field: null,
          reason: "changed_here_deleted_upstream",
          message: `The release removes a ${entity} this method changed`
        });
        continue;
      }
      changes.push({ op: "delete", entity, lineageId });
      deleted.add(key(entity, lineageId));
    }
  }

  mergeLinks({
    base,
    theirs,
    ours,
    changes,
    conflicts,
    refOf,
    has,
    gone: (entity, lineageId) => deleted.has(key(entity, lineageId))
  });

  // Refused changes become conflicts; what depends on one is refused next.
  let pending = changes;
  let n = 0;
  for (;;) {
    const plan = planMethodChange(oursDoc, pending, {
      newId: (prefix) => `${prefix}_merge${++n}`
    });
    if (plan.refusals.length === 0) break;
    const refused = new Set(plan.refusals.map((refusal) => refusal.key));
    const kept = pending.filter(
      (change) =>
        !refused.has(change.op === "create" ? change.ref : change.lineageId)
    );
    for (const refusal of plan.refusals) {
      conflicts.push({
        entity: refusal.entity,
        lineageId: refusal.key,
        field: null,
        reason: refusal.code,
        message: refusal.message
      });
    }
    if (kept.length === pending.length) break;
    pending = kept;
  }
  return { changes: pending, conflicts };
}

/** The step and point-of-use links of a three-way merge. */
function mergeLinks(args: {
  base: MethodSnapshot;
  theirs: MethodSnapshot;
  ours: MethodSnapshot;
  changes: MethodChange[];
  conflicts: UpgradeConflict[];
  refOf: (entity: MethodRowEntity, lineageId: string) => EntityRef;
  has: (entity: MethodRowEntity, lineageId: string) => boolean;
  gone: (entity: MethodRowEntity, lineageId: string) => boolean;
}) {
  const { changes, conflicts, refOf, has, gone } = args;
  type Link = Record<string, unknown>;
  const kinds = [
    {
      entity: "toolStep" as const,
      of: (s: MethodSnapshot) => s.toolSteps as Link[],
      key: (l: Link) => `${l.tool}:${l.step}`,
      ends: (l: Link) =>
        [
          ["tool", l.tool],
          ["step", l.step]
        ] as const,
      fields: (l: Link) => ({ tool: refOf("tool", l.tool as string) })
    },
    {
      entity: "materialStep" as const,
      of: (s: MethodSnapshot) => s.materialSteps as Link[],
      key: (l: Link) => `${l.material}:${l.step}`,
      ends: (l: Link) =>
        [
          ["material", l.material],
          ["step", l.step]
        ] as const,
      fields: (l: Link) => ({
        material: refOf("material", l.material as string),
        quantity: l.quantity
      })
    },
    {
      entity: "materialUse" as const,
      of: (s: MethodSnapshot) => s.materialUses as Link[],
      key: (l: Link) => `${l.kitMaterial}:${l.itemId}:${l.step}`,
      ends: (l: Link) =>
        [
          ["material", l.kitMaterial],
          ["step", l.step]
        ] as const,
      fields: (l: Link) => ({
        kitMaterial: refOf("material", l.kitMaterial as string),
        itemId: l.itemId,
        quantity: l.quantity
      })
    }
  ];
  for (const kind of kinds) {
    const index = (s: MethodSnapshot) =>
      new Map(kind.of(s).map((link) => [kind.key(link), link]));
    const [B, T, O] = [index(args.base), index(args.theirs), index(args.ours)];
    for (const [lineageId, their] of T) {
      const was = B.get(lineageId);
      const our = O.get(lineageId);
      if (!was) {
        if (our) continue;
        const ends = kind.ends(their);
        if (!ends.every(([entity, lin]) => has(entity, lin as string)))
          continue;
        changes.push({
          op: "create",
          entity: kind.entity,
          ref: `${kind.entity}:${lineageId}`,
          parent: refOf("step", their.step as string),
          fields: kind.fields(their)
        });
        continue;
      }
      if (!our || valuesEqual(was.quantity, their.quantity)) continue;
      if (valuesEqual(our.quantity, their.quantity)) continue;
      if (valuesEqual(our.quantity, was.quantity)) {
        changes.push({
          op: "update",
          entity: kind.entity,
          lineageId,
          fields: { quantity: their.quantity }
        });
      } else {
        conflicts.push({
          entity: kind.entity,
          lineageId,
          field: "quantity",
          reason: "both_changed",
          base: was.quantity,
          theirs: their.quantity,
          ours: our.quantity,
          message: "Both the release and this method changed the quantity"
        });
      }
    }
    for (const [lineageId, was] of B) {
      if (T.has(lineageId) || !O.has(lineageId)) continue;
      // A link of a deleted row goes with the row.
      if (kind.ends(was).some(([entity, lin]) => gone(entity, lin as string)))
        continue;
      changes.push({ op: "delete", entity: kind.entity, lineageId });
    }
  }
}

/**
 * Where an open job stands against a released version:
 * - `ready_unstarted`: the floor has recorded nothing on its method;
 * - `ready`: the upgrade touches no recorded work;
 * - `needs_review`: the job changed what the release changed, or the release
 *   removes or moves recorded work;
 * - `no_base`: the job names no released version, so there is nothing to merge from.
 */
export type MethodRolloutState =
  | "ready_unstarted"
  | "ready"
  | "needs_review"
  | "no_base";

export type MethodRolloutJob = {
  jobId: string;
  readableId: string;
  status: string;
  jobMakeMethodId: string;
  /** The revision an upgrade is based on. */
  revision: number;
  /** The released version the job was copied from; null with `no_base`. */
  fromVersion: number | null;
  /** That version's label (`1.2.0`); null before labels, or with `no_base`. */
  fromVersionLabel: string | null;
  state: MethodRolloutState;
  changeCount: number;
  conflicts: UpgradeConflict[];
};

/** PURE. A job's rollout state from its document and its merge. */
export function methodRolloutState(
  doc: MethodDocument,
  merge: { conflicts: UpgradeConflict[] } | null
): MethodRolloutState {
  if (!merge) return "no_base";
  if (merge.conflicts.length > 0) return "needs_review";
  const recorded = doc.recorded;
  const touched =
    recorded !== undefined &&
    (doc.rows.operation.some((row) =>
      recorded.operationIdsWithEvents.has(row.id)
    ) ||
      doc.rows.step.some((row) => recorded.stepIdsWithRecords.has(row.id)) ||
      doc.rows.material.some((row) => recorded.materialIssued.has(row.id)));
  return touched ? "ready" : "ready_unstarted";
}

// =============================================================================
// Change Notices — the reusable method-diff engine (Q5 git-style end-state).
//
// `diffMethod` is a PURE function (no DB access, unit-testable): it compares two
// method snapshots (a `base` = the current live method, a `target` = the CO's
// staged desired end-state) and classifies every material / operation as
// added / removed / modified / unchanged, plus a column-by-column attribute diff.
// The same shape is reused for the pre-release "tips" (staged-vs-live) and the
// post-release oldRev↔newRev redline (Task 17).
//
// `getChangeNoticeDiff` is the DB-facing wrapper: for each affected item it reads
// the current source method live + the staged rows, runs `diffMethod`, and also
// returns the manual supersession declarations. Reads are flat selects + JS
// stitch (no composite-FK PostgREST embeds — the erp TS2589 budget; see lessons).
// =============================================================================

/** A plain record: DB rows pass straight through; the engine reads only the compared fields and the identity keys. */
export type Row = Record<string, unknown>;

/**
 * The pointer that pairs a target row with its base row: `sourceMaterialId`
 * for materials, `sourceOperationId` for operations, `sourceId` for steps,
 * parameters and tools. Null marks an added row.
 */
export const MATERIAL_SOURCE_KEY = "sourceMaterialId";
export const OPERATION_SOURCE_KEY = "sourceOperationId";
export const CHILD_SOURCE_KEY = "sourceId";

// Never compared — the change-notice linkage columns, on top of the shared
// audit / tenancy set (`BASE_IGNORED_FIELDS`). The compared set for every staged
// entity is derived as (staged row keys − both sets), so adding a mirrored
// business column to a staged table automatically includes it in the diff; only
// genuine noise columns need listing here.
const ITEM_IGNORED_FIELDS = [
  "changeOrderId",
  "affectedItemId",
  "sourceMaterialId",
  "sourceOperationId",
  "sourceId",
  "stagedOperationId",
  // v2: base and draft rows live on different real methods/operations, so these
  // linkage columns always differ and must never count as a business change.
  "makeMethodId",
  "operationId",
  // The key rows pair on, never a change of their own.
  "lineageId"
];

const ITEM_COMPARE_IGNORED: ReadonlySet<string> = new Set([
  ...BASE_IGNORED_FIELDS,
  ...ITEM_IGNORED_FIELDS
]);

// Match target rows to base rows by the given source-pointer key (see
// `diffRows` in `../shared/shared.utils`), ignoring the change-notice linkage columns.
function diffItemRows(base: Row[], target: Row[], sourceKey: string) {
  return diffRows(base, target, {
    key: sourceKey,
    ignoredFields: ITEM_IGNORED_FIELDS
  });
}

// -----------------------------------------------------------------------------
// Operation children (steps / parameters / tools)
// -----------------------------------------------------------------------------

/**
 * The three staged child buckets for a single operation, keyed by the staged
 * operation's id. Both the live (base) children and the staged (target) children
 * share this shape.
 */
export type OperationChildren = {
  steps: Row[];
  parameters: Row[];
  tools: Row[];
};

// OperationChildrenDiff and OperationDiffEntry now live in items.models
// (imported + re-exported above) so ChangeNoticeItemDiff can reference them
// without a circular import. Their shape is unchanged (Row = Record<string,
// unknown>, the same as MethodDiffEntry's generic here).

/**
 * Base/target children keyed by operation id. For target (staged) operations the
 * key is the staged operation's own id; for base (live) operations it's the live
 * operation's id. Matching a staged operation to its base children goes through
 * the operation's `sourceOperationId`.
 */
export type ChildrenByOperationId = Record<string, OperationChildren>;

export function emptyChildren(): OperationChildren {
  return { steps: [], parameters: [], tools: [] };
}

// Diff one operation's children. `base`/`target` are the live/staged child
// buckets; each bucket is matched by `sourceId` over its own compare-field set.
function diffOperationChildren(
  base: OperationChildren,
  target: OperationChildren
): OperationChildrenDiff {
  return {
    steps: diffItemRows(base.steps, target.steps, CHILD_SOURCE_KEY),
    parameters: diffItemRows(
      base.parameters,
      target.parameters,
      CHILD_SOURCE_KEY
    ),
    tools: diffItemRows(base.tools, target.tools, CHILD_SOURCE_KEY)
  };
}

// Diff operations AND, when child buckets are supplied, attach a per-operation
// child diff. Matches operations exactly like diffRows (by `sourceOperationId`);
// for each entry it pairs the base children (via the matched base operation id)
// with the target children (via the staged operation id) and runs
// `diffOperationChildren`. When no child maps are supplied it degrades to the
// plain operation diff (identical to `diffRows`), so existing callers/tests are
// unaffected.
function diffOperations(
  base: Row[],
  target: Row[],
  baseChildren?: ChildrenByOperationId,
  targetChildren?: ChildrenByOperationId
): OperationDiffEntry[] {
  const entries = diffItemRows(
    base,
    target,
    OPERATION_SOURCE_KEY
  ) as OperationDiffEntry[];

  if (!baseChildren && !targetChildren) return entries;

  for (const entry of entries) {
    const baseId = (entry.before as { id?: string } | null)?.id;
    const targetId = (entry.after as { id?: string } | null)?.id;
    const baseKids = (baseId && baseChildren?.[baseId]) || emptyChildren();
    const targetKids =
      (targetId && targetChildren?.[targetId]) || emptyChildren();
    entry.children = diffOperationChildren(baseKids, targetKids);
  }

  return entries;
}

// Column-by-column diff of two attribute objects. Every key present in either
// object (minus the ignored audit/linkage set) is compared; each changed column
// becomes one MethodDiffEntry whose `changedFields` holds the single field. When
// nothing changed a single "unchanged" entry is returned so callers can render
// "no attribute changes" uniformly.
function diffAttributes(
  base: Row | null,
  target: Row | null
): MethodDiffEntry<Row>[] {
  const b = base ?? {};
  const t = target ?? {};
  // Net-new item (a New Part has no predecessor): surface every attribute as an
  // addition — the whole item is new — mirroring how a BOM/BOP with no base
  // method renders all of its rows as `added`. The viewer draws the full property
  // list in green rather than per-field old→new pairs.
  if (!base && target) {
    return [{ status: "added", before: null, after: target }];
  }
  // Compare only the columns the CO staged (target), minus audit/linkage — the
  // live source select carries extra columns (e.g. modelUploadId) the staged row
  // doesn't mirror, and comparing those against `undefined` would be spurious.
  const keys = target ? comparedFields(target, ITEM_COMPARE_IGNORED) : [];

  const entries: MethodDiffEntry<Row>[] = [];
  for (const key of keys) {
    if (valuesEqual(b[key], t[key])) continue;
    entries.push({
      status: "modified",
      before: base,
      after: target,
      changedFields: {
        [key]: { before: b[key] ?? null, after: t[key] ?? null }
      }
    });
  }

  if (entries.length === 0) {
    return [{ status: "unchanged", before: base, after: target }];
  }
  return entries;
}

// Supplier parts of a draft item against the item it was drafted from. A
// Revision draft starts with a copy of the source revision's supplier parts
// (createRevision), so only what the user changed on the CO line shows: a
// supplier has at most one supplier part per item, so the supplier pairs the
// two sides. A Replacement Part or New Part draft starts with none — a null
// base — and every supplier part is an addition.
function diffSupplierParts(
  base: Row[] | null,
  target: Row[]
): MethodDiffEntry<Row>[] {
  // The two sides are different items by construction; that is not a change.
  const withoutItem = ({ itemId: _itemId, ...row }: Row): Row => row;
  const baseRows = (base ?? []).map(withoutItem);
  const targetRows = target.map(withoutItem);
  correlate(baseRows, targetRows, "supplierId", CHILD_SOURCE_KEY);
  return diffItemRows(baseRows, targetRows, CHILD_SOURCE_KEY);
}

// -----------------------------------------------------------------------------
// The pure diff engine
// -----------------------------------------------------------------------------

export type DiffMethodInput = {
  baseMaterials: Row[];
  targetMaterials: Row[];
  baseOperations: Row[];
  targetOperations: Row[];
  baseAttributes?: Row | null;
  targetAttributes?: Row | null;
  // Optional per-operation children (steps/parameters/tools), keyed by operation
  // id (live op id for base, staged op id for target). When omitted, operation
  // entries carry no `children` and the result is identical to the pre-Task-16
  // shape.
  baseOperationChildren?: ChildrenByOperationId;
  targetOperationChildren?: ChildrenByOperationId;
  // Optional supplier parts of the draft item (target) and of the item it was
  // drafted from (base). A null/omitted base means the draft started with none,
  // so every target supplier part is an addition.
  baseSupplierParts?: Row[] | null;
  targetSupplierParts?: Row[];
  /**
   * Pair each target row with the base row of the same `lineageId`, in place
   * of the source pointers: a method and its copies, or two of its versions,
   * share lineage. A renamed step is then modified, not removed and added.
   */
  pairBy?: "lineageId";
};

export type DiffMethodResult = {
  materials: MethodDiffEntry<Row>[];
  // Operations may carry an optional child-level diff (see OperationDiffEntry).
  // OperationDiffEntry is a superset of MethodDiffEntry<Row>, so consumers typed
  // against MethodDiffEntry<Row>[] keep working.
  operations: OperationDiffEntry[];
  attributes: MethodDiffEntry<Row>[];
  supplierParts: MethodDiffEntry<Row>[];
};

/**
 * PURE. Compares two method snapshots. No DB access — the caller supplies plain
 * rows (live method rows as `base`, CO-staged rows as `target`), and optionally
 * the per-operation child buckets to also diff steps/parameters/tools, and the
 * two items' supplier parts.
 */
export function diffMethod(raw: DiffMethodInput): DiffMethodResult {
  const input = raw.pairBy === "lineageId" ? pairByLineage(raw) : raw;
  return {
    materials: diffItemRows(
      input.baseMaterials,
      input.targetMaterials,
      MATERIAL_SOURCE_KEY
    ),
    operations: diffOperations(
      input.baseOperations,
      input.targetOperations,
      input.baseOperationChildren,
      input.targetOperationChildren
    ),
    attributes: diffAttributes(
      input.baseAttributes ?? null,
      input.targetAttributes ?? null
    ),
    supplierParts: diffSupplierParts(
      input.baseSupplierParts ?? null,
      input.targetSupplierParts ?? []
    )
  };
}

/** The input with every target row's source pointer set from its lineage. */
function pairByLineage(input: DiffMethodInput): DiffMethodInput {
  const idByLineage = (rows: Row[]) =>
    new Map(rows.map((row) => [row.lineageId, row.id]));
  const pair = (rows: Row[], base: Map<unknown, unknown>, key: string) =>
    rows.map((row) => ({ ...row, [key]: base.get(row.lineageId) ?? null }));
  // A child pairs across operations too: a step moved to another operation
  // keeps its lineage.
  const baseChildren = Object.values(input.baseOperationChildren ?? {});
  const childIds = (kind: keyof OperationChildren) =>
    idByLineage(baseChildren.flatMap((children) => children[kind]));
  const steps = childIds("steps");
  const parameters = childIds("parameters");
  const tools = childIds("tools");
  return {
    ...input,
    targetMaterials: pair(
      input.targetMaterials,
      idByLineage(input.baseMaterials),
      MATERIAL_SOURCE_KEY
    ),
    targetOperations: pair(
      input.targetOperations,
      idByLineage(input.baseOperations),
      OPERATION_SOURCE_KEY
    ),
    targetOperationChildren:
      input.targetOperationChildren &&
      Object.fromEntries(
        Object.entries(input.targetOperationChildren).map(([op, children]) => [
          op,
          {
            steps: pair(children.steps, steps, CHILD_SOURCE_KEY),
            parameters: pair(children.parameters, parameters, CHILD_SOURCE_KEY),
            tools: pair(children.tools, tools, CHILD_SOURCE_KEY)
          }
        ])
      )
  };
}

/**
 * Sets each target row's source pointer by matching it to a base row on a
 * natural key, first unmatched wins: a draft copied from the base method has
 * no back-pointers. An unmatched target row is an add; an unmatched base row
 * is a remove.
 */
export function correlate(
  base: Row[],
  target: Row[],
  keyField: string,
  sourceKey: string
): void {
  const usedBaseIds = new Set<string>();
  for (const t of target) {
    const key = t[keyField];
    const match = base.find(
      (b) =>
        b[keyField] === key &&
        typeof b.id === "string" &&
        !usedBaseIds.has(b.id)
    );
    if (match && typeof match.id === "string") {
      usedBaseIds.add(match.id);
      t[sourceKey] = match.id;
    } else {
      t[sourceKey] = null;
    }
  }
}

/**
 * Groups operations as the routing runs them: an operation
 * that is "After Previous" (or first) starts a group; "With Previous" joins
 * the group before it.
 */
export function operationGroups(
  operations: { id: string; operationOrder: string }[]
): string[][] {
  const groups: string[][] = [];
  operations.forEach((operation, i) => {
    if (i > 0 && operation.operationOrder === "With Previous") {
      groups[groups.length - 1]!.push(operation.id);
    } else {
      groups.push([operation.id]);
    }
  });
  return groups;
}
