// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Pure, DB-free validation of a Dataset's internal consistency (reads the bundled
// assembly graph.json sidecars from disk); `pnpm db:check:datasets` covers the live
// schema. RULES order is the order violations are listed in.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Constants } from "../constants.ts";
import { EPSILON, RoundingMode, round } from "../precision.ts";
import {
  accounts,
  changeOrderRequiredActions,
  changeOrderTypes,
  currencies,
  dimensions,
  failureModes,
  gaugeTypes,
  nonConformanceRequiredActions,
  nonConformanceTypes,
  paymentTerms,
  periodCloseTaskDefinitions,
  returnReasons,
  scrapReasons,
  unitOfMeasureCatalog
} from "../seed-data.ts";
import { NOT_CLOSED_MIN_OFFSET, OPEN_PERIOD_MIN_OFFSET } from "./dates.ts";
import {
  deriveSampleStatus,
  resolveInspectionPlan
} from "./helpers/inspection.ts";
import {
  isBalanced,
  memoJournal,
  type PostingJournal,
  paymentJournal,
  postingImbalance,
  purchaseInvoiceJournal,
  receiptJournal,
  salesInvoiceJournal,
  scrapJournal,
  serviceJobTimeJournal,
  shipmentJournal,
  signedNet,
  voidJournal
} from "./helpers/posting-journals.ts";
import { datasetUnitOfMeasureCodes } from "./helpers/units-of-measure.ts";
import { allItemSpecs, extensionTableFor } from "./item-tables.ts";
import { RULE_FIELDS, type RuleValueKind } from "./rule-fields.ts";
import type {
  AccountClass,
  AssemblyStepSpec,
  BankAccountSpec,
  BopOperationSpec,
  Dataset,
  EnforcementRuleSpec,
  FoundationData,
  InspectionFeatureSpec,
  InspectionPlanSpec,
  InstantSpec,
  ItemSpec,
  ItemsData,
  JobSpec,
  JournalEntrySpec,
  JournalLineSpec,
  MakeMethodSpec,
  MethodChangeRequestSpec,
  MethodReleaseRequestSpec,
  MethodStepSpec,
  ProjectElementLinkSpec,
  ProjectPegSpec,
  ProjectSpec,
  ReceiptSpec,
  ReturnCreditSpec,
  RuleConditionValue,
  RuleOperator,
  SalesOpportunitySpec,
  SalesReturnLineSpec,
  SalesReturnSpec,
  ServiceJobLineSpec,
  ServiceJobSpec
} from "./types.ts";

export const OPEN_JOB_STATUSES = new Set([
  "Planned",
  "Ready",
  "In Progress",
  "Paused"
]);
export const RELEASED_OPEN_JOB_STATUSES = new Set([
  "Ready",
  "In Progress",
  "Paused"
]);
export const OPEN_NCR_STATUSES = new Set(["Registered", "In Progress"]);
export const OPEN_NCR_TASK_STATUSES = new Set(["Pending", "In Progress"]);

export const HORIZON_DAYS = 48 * 7; // tier 12 seeds a 48-week planning horizon

/** tier 06 opens production.openEvent at this UTC time today. */
export const OPEN_EVENT_TIME = "08:00:00";

export const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;

export function secondsOfDay(time: string): number | null {
  if (!TIME_OF_DAY.test(time)) return null;
  const [h, m, sec] = time.split(":").map(Number);
  return h! * 3600 + m! * 60 + sec!;
}

export function checkInstant(
  fail: (message: string) => void,
  where: string,
  instant: InstantSpec
): void {
  if (secondsOfDay(instant.time) === null) {
    fail(`${where}: time "${instant.time}" is not a UTC "HH:MM:SS"`);
  }
}

export const COUNTRY_CODE = /^[A-Z]{2}$/;

export const PAYMENT_TERM_NAMES = new Set<string>(
  paymentTerms.map((pt) => pt.name)
);
export const RETURN_REASON_NAMES = new Set<string>(returnReasons);
export const SCRAP_REASON_NAMES = new Set<string>(scrapReasons);
export const NCR_TYPE_NAMES = new Set<string>(
  nonConformanceTypes.map((t) => t.name)
);
export const NCR_ACTION_NAMES = new Set<string>(
  nonConformanceRequiredActions.map((a) => a.name)
);
export const GAUGE_TYPE_NAMES = new Set<string>(gaugeTypes);
export const CO_TYPE_NAMES = new Set<string>(
  changeOrderTypes.map((t) => t.name)
);
export const CO_ACTION_NAMES = new Set<string>(
  changeOrderRequiredActions.map((a) => a.name)
);
/**
 * Any catalog unit, not only the seeded ones: the apply adds the units a
 * dataset uses (ensureUnitsOfMeasure).
 */
export const UOM_CODES = new Set<string>(
  unitOfMeasureCatalog.map((u) => u.code)
);
export const FAILURE_MODE_NAMES = new Set<string>(failureModes);

export const ACCOUNT_CLASS_BY_NUMBER = new Map<string, AccountClass>(
  accounts.flatMap((a) =>
    !a.isGroup && a.number && a.class
      ? [[a.number, a.class as AccountClass] as const]
      : []
  )
);
export const BOOTSTRAP_DIMENSION_NAMES = new Set<string>(
  dimensions.map((d) => d.name)
);
export const CLOSE_TASK_DEFINITION_NAMES = new Set<string>(
  periodCloseTaskDefinitions.map((d) => d.name)
);

/** USD is every seeded company's base currency. */
export const USD_DECIMALS = currencies.find(
  (c) => c.code === "USD"
)!.decimalPlaces;

// Value sets every dataset must exhibit, so an edit can't silently drop a state
// the docs screenshot. Enum-backed sets are the DB enum minus `except`, so a new
// enum value fails every dataset until one exhibits it or it is excluded here.

type Enums = typeof Constants.public.Enums;

function enumValues<K extends keyof Enums>(
  name: K,
  except: Partial<Record<Enums[K][number], string>> = {}
): readonly Enums[K][number][] {
  return Constants.public.Enums[name].filter((value) => !(value in except));
}

const matrix =
  (scope: string, what: string, tail = "the full required set") =>
  (value: string) =>
    `${scope}: no ${what} "${value}" — every dataset must exhibit ${tail}`;

type Coverage = {
  values: readonly string[];
  missing: (value: string) => string;
};

const NOT_AUTHORABLE = "the dataset types cannot author it";
const OPTIONAL = "authorable, not required";

export const COVERAGE = {
  salesRfq: {
    values: enumValues("salesRfqStatus"),
    missing: matrix("sales status matrix", "salesRfq with status")
  },
  quote: {
    values: enumValues("quoteStatus"),
    missing: matrix("sales status matrix", "quote with status")
  },
  quoteLine: {
    values: enumValues("quoteLineStatus"),
    missing: matrix("sales status matrix", "quoteLine with status")
  },
  salesOrder: {
    values: enumValues("salesOrderStatus"),
    missing: matrix("sales status matrix", "salesOrder with status")
  },
  shipment: {
    values: enumValues("shipmentStatus", {
      Pending: "transient; the seed posts directly"
    }),
    missing: matrix("sales status matrix", "shipment with status")
  },
  salesInvoice: {
    values: enumValues("salesInvoiceStatus", {
      Pending: "transient; the seed posts directly",
      Return: "the return-invoice flow only"
    }),
    missing: matrix("sales status matrix", "salesInvoice with status")
  },
  salesReturn: {
    values: enumValues("salesReturnOrderStatus", {
      Cancelled: OPTIONAL
    }),
    missing: matrix("sales status matrix", "salesReturn with status")
  },
  serviceJob: {
    values: enumValues("serviceJobStatus", {
      "On Hold": OPTIONAL,
      Cancelled: OPTIONAL
    }),
    missing: matrix("field service matrix", "serviceJob with status")
  },
  arAgingBucket: {
    // get_ar_aging's default buckets, by days past due as of today.
    values: ["Current", "1-30", "31-60", "61-90"],
    missing: (bucket) =>
      `sales invoices: no open invoice in the "${bucket}" receivables aging bucket`
  },

  purchaseOrder: {
    values: enumValues("purchaseOrderStatus"),
    missing: matrix("purchasing status matrix", "purchaseOrder with status")
  },
  receipt: {
    values: enumValues("receiptStatus", {
      Pending: "transient; the seed posts directly"
    }),
    missing: matrix("purchasing status matrix", "receipt with status")
  },
  purchaseInvoice: {
    values: enumValues("purchaseInvoiceStatus", {
      Pending: "transient; the seed posts directly",
      Return: "the return-invoice flow only"
    }),
    missing: matrix("purchasing status matrix", "purchaseInvoice with status")
  },
  purchaseReturn: {
    values: enumValues("purchaseReturnOrderStatus", { Cancelled: OPTIONAL }),
    missing: matrix(
      "purchasing status matrix",
      "purchaseReturnOrder with status"
    )
  },
  supplierQuote: {
    values: enumValues("supplierQuoteStatus", { Cancelled: OPTIONAL }),
    missing: matrix("purchasing status matrix", "supplierQuote with status")
  },
  purchasingRfq: {
    values: enumValues("purchasingRfqStatus"),
    missing: matrix("purchasing status matrix", "purchasingRfq with status")
  },
  approvalRequestType: {
    values: enumValues("approvalDocumentType", {
      qualityDocument: "the seed requests approval for orders and suppliers",
      projectChangeRequest:
        "the demo datasets seed no project change request (Phase 1c)",
      changeOrder: "the seed does not create change notice approval requests",
      purchaseOrderForceDelete:
        "the seed does not create purchase order force delete requests",
      documentForceDelete:
        "the seed does not create document force delete requests",
      methodChangeRequest:
        "one dataset shows an open change request; it blocks its version's release, so the others show the release",
      scrap:
        "a scrap approval is signed at the tablet and the seed posts no shop-floor scrap through it"
    }),
    missing: (type) => `purchasing.approvalRequests: no ${type} request`
  },

  procedureStatus: {
    values: enumValues("procedureStatus"),
    missing: matrix(
      "foundation status matrix",
      "procedure version with status",
      "all three"
    )
  },
  customerPartNumberDisplay: {
    values: ["Theirs First"],
    missing: (value) =>
      `foundation.customers: no customer with partNumberDisplay "${value}"`
  },
  supplierPartNumberDisplay: {
    values: ["Ours First"],
    missing: (value) =>
      `foundation.suppliers: no supplier with partNumberDisplay "${value}"`
  },
  trackedEntityStatus: {
    values: enumValues("trackedEntityStatus", {
      Available: "opening lots exhibit it",
      Reserved: "job reservations exhibit it",
      Consumed: "genealogy exhibits it"
    }),
    missing: matrix(
      "inventory status matrix",
      "tracked entity with status",
      "it"
    )
  },
  jobDeadlineType: {
    values: enumValues("deadlineType"),
    missing: matrix(
      "production status matrix",
      "job with deadlineType",
      "all four"
    )
  },
  jobOperationOverride: {
    values: enumValues("jobOperationStatus", {
      Todo: "operationStatusFor derives it",
      Ready: "operationStatusFor derives it",
      Done: "operationStatusFor derives it",
      Canceled: "operationStatusFor derives it",
      Paused: "operationStatusFor derives it"
    }),
    missing: matrix(
      "production status matrix",
      "operationOverride with status",
      "the mixed-floor states"
    )
  },
  productionQuantityType: {
    values: enumValues("productionQuantityType"),
    missing: matrix(
      "production status matrix",
      "productionQuantity spec of type",
      "all three"
    )
  },
  materialRequestStatus: {
    values: enumValues("materialRequestStatus"),
    missing: matrix(
      "production status matrix",
      "material request with status",
      "both"
    )
  },
  pickingListStatus: {
    values: enumValues("pickingListStatus", {
      Draft: NOT_AUTHORABLE,
      Cancelled: NOT_AUTHORABLE,
      Partial: NOT_AUTHORABLE
    }),
    missing: matrix(
      "production status matrix",
      "picking list with status",
      "both"
    )
  },

  ncrStatus: {
    values: enumValues("nonConformanceStatus"),
    missing: matrix("quality matrix", "nonConformance status")
  },
  ncrPriority: {
    values: enumValues("nonConformancePriority"),
    missing: matrix("quality matrix", "nonConformance priority")
  },
  ncrSource: {
    values: enumValues("nonConformanceSource"),
    missing: matrix("quality matrix", "nonConformance source")
  },
  ncrTaskStatus: {
    values: enumValues("nonConformanceTaskStatus", {
      Skipped: "nothing in the issue flow requires skipping a task"
    }),
    missing: matrix("quality matrix", "nonConformanceActionTask status")
  },
  qualityDocumentStatus: {
    values: enumValues("qualityDocumentStatus"),
    missing: matrix("quality matrix", "qualityDocument status")
  },
  gaugeStatus: {
    values: enumValues("gaugeStatus"),
    missing: matrix("quality matrix", "gauge status")
  },
  gaugeCalibrationStatus: {
    values: enumValues("gaugeCalibrationStatus"),
    missing: matrix("quality matrix", "gauge calibration status")
  },
  riskStatus: {
    values: enumValues("riskStatus"),
    missing: matrix("quality matrix", "riskRegister status")
  },
  riskSource: {
    values: enumValues("riskSource", {
      "Quote Line": NOT_AUTHORABLE,
      "Work Center": OPTIONAL
    }),
    missing: matrix("quality matrix", "riskRegister source")
  },
  riskType: {
    values: enumValues("riskRegisterType"),
    missing: matrix("quality matrix", "riskRegister type")
  },
  inspectionStatus: {
    values: enumValues("inspectionStatusType", {
      "In Progress": OPTIONAL,
      Failed: NOT_AUTHORABLE,
      // A lot is Cancelled only when its receipt is voided, and the dataset
      // voids no receipt that carries an inspection lot.
      Cancelled: NOT_AUTHORABLE
    }),
    missing: matrix("quality status matrix", "inspection lot with status")
  },
  inspectionSource: {
    values: enumValues("inspectionSourceDocument"),
    missing: matrix("quality status matrix", "inspection lot with source")
  },

  changeOrderStatus: {
    values: enumValues("changeOrderStatus"),
    missing: matrix("change order matrix", "changeOrder status")
  },
  changeOrderTaskStatus: {
    values: enumValues("changeOrderTaskStatus"),
    missing: matrix("change order matrix", "changeOrderActionTask status")
  },

  journalStatus: {
    values: enumValues("journalEntryStatus", {
      Provisional:
        "a demo company starts with a cutover, so it posts no Provisional journal",
      Superseded: "only the enable turns a Provisional journal into Superseded"
    }),
    missing: (status) => `accounting.journalEntries: no "${status}" entry`
  },
  memoDirection: {
    values: enumValues("memoDirection"),
    missing: (direction) => `accounting.memos: no "${direction}" memo`
  },
  paymentType: {
    values: enumValues("paymentType"),
    missing: (type) => `accounting.payments: no "${type}" payment`
  },
  /** Draft payments render the payment's apply table. */
  draftPaymentType: {
    values: enumValues("paymentType"),
    missing: (type) => `accounting.payments: no Draft "${type}" payment`
  },
  periodCloseTaskStatus: {
    values: ["Open", "Done", "Skipped"],
    missing: (status) => `accounting.closeTasks: no "${status}" task`
  },
  fixedAssetStatus: {
    // Under Construction needs a CIP class and fixedAssetCipCost rows, which
    // FixedAssetSpec cannot express.
    values: enumValues("fixedAssetStatus", {
      "Under Construction": NOT_AUTHORABLE
    }),
    missing: (status) => `accounting.fixedAssets: no "${status}" asset`
  },

  dispatchStatus: {
    values: enumValues("maintenanceDispatchStatus"),
    missing: matrix("ops matrix", "maintenance dispatch with status")
  },
  dispatchSeverity: {
    values: enumValues("maintenanceSeverity"),
    missing: matrix("ops matrix", "maintenance dispatch with severity")
  },
  dispatchSource: {
    values: enumValues("maintenanceSource"),
    missing: matrix("ops matrix", "maintenance dispatch with source")
  },
  dispatchOeeImpact: {
    values: enumValues("oeeImpact"),
    missing: matrix("ops matrix", "maintenance dispatch with oeeImpact")
  },
  trainingStatus: {
    values: enumValues("trainingStatus", { Archived: OPTIONAL }),
    missing: matrix("ops matrix", "training with status")
  },
  workflowRunStatus: {
    values: ["Succeeded", "Failed", "Skipped"],
    missing: matrix("workflow run matrix", "run with status")
  },

  userAttributeType: {
    values: ["Date", "List", "User"],
    missing: (type) => `ops.userAttributeCategories: no ${type} attribute`
  },
  /** `<table>|<dataType>` */
  customField: {
    values: ["part|Text", "customer|User", "job|Yes/No"],
    missing: (key) => {
      const [table, dataType] = key.split("|");
      return `ops.customFields: no ${dataType} field on "${table}"`;
    }
  },
  printJobStatus: {
    values: ["completed", "failed", "queued"],
    missing: (status) => `ops.printJobs: no ${status} job`
  },
  printJobOrigin: {
    values: ["auto", "manual", "reprint"],
    missing: (origin) => `ops.printJobs: no ${origin} job`
  },

  enforcementRuleShape: {
    values: ["sales", "storage:item", "storage:workCenter"] as const,
    missing: (shape) =>
      `items.enforcementRules: no ${shape} rule — every rules screen must list one`
  },
  salesRuleSeverity: {
    values: ["error", "warn"],
    missing: (severity) =>
      `items.enforcementRules: no sales rule with severity "${severity}"`
  }
} satisfies Record<string, Coverage>;

export type CoverageKey = keyof typeof COVERAGE;

export function checkCoverage(
  fail: (message: string) => void,
  exhibited: Partial<Record<CoverageKey, ReadonlySet<string>>>
): void {
  for (const [key, seen] of Object.entries(exhibited)) {
    const { values, missing } = COVERAGE[key as CoverageKey];
    for (const value of values) if (!seen?.has(value)) fail(missing(value));
  }
}

export type RuleShape = (typeof COVERAGE.enforcementRuleShape.values)[number];

export const TRAINING_QUESTION_TYPES = enumValues("trainingQuestionType");

export function lineClass(line: JournalLineSpec): AccountClass | undefined {
  return line.accountClass ?? ACCOUNT_CLASS_BY_NUMBER.get(line.account ?? "");
}

/** The journalEntries view signs amounts by account class, as posting does. */
export function journalImbalance(entry: JournalEntrySpec): number {
  return signedNet(
    entry.lines.flatMap((line) => {
      const accountClass = lineClass(line);
      // An unknown account is reported separately.
      return accountClass ? [{ accountClass, amount: line.amount }] : [];
    })
  );
}

// Read with node:fs: assets.ts needs a bundler, so the validator cannot import it.

type GraphNode = {
  nodeId?: string;
  geometryHash?: string | null;
  isAssembly?: boolean;
  children?: GraphNode[];
};

function collectNodeIds(node: GraphNode, into: Set<string>): void {
  if (node.nodeId) into.add(node.nodeId);
  for (const child of node.children ?? []) collectNodeIds(child, into);
}

/** Leaf geometry hashes — what assemblyComponentMapping keys a component by. */
function collectGeometryHashes(node: GraphNode, into: Set<string>): void {
  if (node.geometryHash && !node.isAssembly) into.add(node.geometryHash);
  for (const child of node.children ?? []) collectGeometryHashes(child, into);
}

export function loadAssemblyGraph(
  industryId: string,
  model: string
): {
  nodeIds: Set<string>;
  geometryHashes: Set<string>;
  componentCount: number;
} | null {
  const datasetsDir = path.dirname(fileURLToPath(import.meta.url));
  const graphPath = path.join(
    datasetsDir,
    "assets",
    industryId,
    "models",
    `${model}.graph.json`
  );
  if (!existsSync(graphPath)) return null;
  const graph = JSON.parse(readFileSync(graphPath, "utf8")) as {
    componentCount: number;
    root: GraphNode;
  };
  const nodeIds = new Set<string>();
  collectNodeIds(graph.root, nodeIds);
  const geometryHashes = new Set<string>();
  collectGeometryHashes(graph.root, geometryHashes);
  return { nodeIds, geometryHashes, componentCount: graph.componentCount };
}

export type BomWalks = {
  methodByItem: Map<string, MakeMethodSpec>;
  /** What a job's jobMaterial rows, and so a picking line, may name. */
  componentsOf(rootItem: string): Set<string>;
  rootOpCountOf(item: string): number;
  /** Root operations in the order the tier resolves 1-based positions against. */
  rootOpsOf(item: string): BopOperationSpec[];
  /** Ops copyMethodToJob adds beyond the root: each Make-to-Order subassembly's, recursively. */
  subassemblyOpsOf(item: string): BopOperationSpec[];
};

export function bomWalks(
  items: ItemsData,
  makePartIds: ReadonlySet<string>
): BomWalks {
  const methodByItem = new Map(
    items.methods.map((method) => [method.readableId, method])
  );
  const componentsOf = (rootItem: string): Set<string> => {
    const components = new Set<string>();
    const visited = new Set<string>();
    const stack = [rootItem];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (visited.has(current)) continue;
      visited.add(current);
      const method = methodByItem.get(current);
      if (!method) continue;
      for (const line of method.bom) {
        components.add(line.component);
        stack.push(line.component);
      }
    }
    return components;
  };
  const subassemblyOpsOf = (
    item: string,
    path: ReadonlySet<string> = new Set([item])
  ): BopOperationSpec[] => {
    const out: BopOperationSpec[] = [];
    for (const line of methodByItem.get(item)?.bom ?? []) {
      const madeHere =
        (line.methodType ??
          (makePartIds.has(line.component) ? "Make to Order" : "")) ===
        "Make to Order";
      if (!madeHere || path.has(line.component)) continue;
      out.push(...(methodByItem.get(line.component)?.bop ?? []));
      out.push(
        ...subassemblyOpsOf(line.component, new Set([...path, line.component]))
      );
    }
    return out;
  };
  return {
    methodByItem,
    componentsOf,
    rootOpCountOf: (item) => methodByItem.get(item)?.bop.length ?? 0,
    rootOpsOf: (item) =>
      [...(methodByItem.get(item)?.bop ?? [])].sort(
        (a, b) => a.order - b.order
      ),
    subassemblyOpsOf: (item) => subassemblyOpsOf(item)
  };
}

// Document refs in tier registration order, as tier N's ctx.refs.documents holds them.

export type DocumentRefs = {
  duplicates: Array<{ where: string; ref: string }>;
  has(ref: string, seen: number): boolean;
  /**
   * Registrations visible when each reader's tier runs: an RMA, job or NCR sees
   * refs up to its own; risks the whole quality slice; workflow all through accounting.
   */
  seenBy: {
    salesReturns: number[];
    jobs: number[];
    nonConformances: number[];
    risks: number;
    workflowRuns: number;
  };
};

export function documentRefs(dataset: Dataset): DocumentRefs {
  const firstSeen = new Map<string, number>();
  const duplicates: DocumentRefs["duplicates"] = [];
  let count = 0;
  const register = (where: string, ref: string) => {
    if (firstSeen.has(ref)) duplicates.push({ where, ref });
    else firstSeen.set(ref, count);
    count += 1;
  };
  const seenBy: DocumentRefs["seenBy"] = {
    salesReturns: [],
    jobs: [],
    nonConformances: [],
    risks: 0,
    workflowRuns: 0
  };

  const opportunity = (where: string, spec: SalesOpportunitySpec) => {
    register(where, spec.ref);
    if (spec.rfq) register(where, spec.rfq.ref);
    if (spec.quote) {
      register(where, spec.quote.ref);
      for (const line of spec.quote.lines) register(where, line.ref);
      if (spec.quote.externalLink) {
        register(where, spec.quote.externalLink.ref);
      }
    }
    if (spec.order) {
      register(where, spec.order.ref);
      for (const line of spec.order.lines) register(where, line.ref);
    }
    if (spec.shipment) register(where, spec.shipment.ref);
    if (spec.invoice) {
      register(where, spec.invoice.ref);
      if (spec.invoice.key !== undefined) {
        register(where, `sinv:${spec.invoice.key}`);
      }
    }
  };
  const sales = dataset.sales;
  for (const [index, spec] of sales.opportunities.entries()) {
    opportunity(`sales.opportunities[${index}]`, spec);
  }
  for (const spec of sales.statusOrders) {
    const where = `sales.statusOrders "${spec.key}"`;
    register(where, `so:${spec.key}`);
    register(where, `soline:${spec.key}`);
    register(where, `opp:${spec.key}`);
  }
  for (const [index, spec] of sales.releasedOrders.entries()) {
    opportunity(`sales.releasedOrders[${index}]`, spec);
  }
  for (const rma of sales.salesReturns) {
    register(`sales.salesReturns "${rma.key}"`, `rma:${rma.key}`);
    seenBy.salesReturns.push(count);
  }
  for (const job of sales.serviceJobs) {
    register(`sales.serviceJobs "${job.key}"`, `sj:${job.key}`);
  }

  const p = dataset.purchasing;
  for (const quote of p.rfqQuotes) {
    register(`purchasing.rfqQuotes "${quote.key}"`, `sq:${quote.key}`);
  }
  if (p.rfqHeader) {
    register("purchasing.rfqHeader", p.rfqHeader.ref);
    register("purchasing", `po:sq-${p.rfqWinningQuote}`);
  }
  for (const rfq of p.lifecycleRfqs) {
    register(`purchasing.lifecycleRfqs "${rfq.ref}"`, rfq.ref);
  }
  for (const quote of p.standaloneSupplierQuotes) {
    register(
      `purchasing.standaloneSupplierQuotes "${quote.key}"`,
      `sq:${quote.key}`
    );
  }
  for (const [index, po] of p.purchaseOrders.entries()) {
    if (po.source !== "direct") continue;
    const where = `purchasing.purchaseOrders[${index}]`;
    if (po.ref !== undefined) register(where, po.ref);
    if (po.receipt) register(where, po.receipt.ref);
    if (po.invoice) {
      register(where, po.invoice.ref);
      if (po.invoice.key !== undefined) {
        register(where, `pinv:${po.invoice.key}`);
      }
    }
  }
  for (const ret of p.purchaseReturns) {
    register(`purchasing.purchaseReturns "${ret.key}"`, `pret:${ret.key}`);
  }

  for (const job of dataset.production.jobs) {
    register(`production.jobs "${job.key}"`, `job:${job.key}`);
    seenBy.jobs.push(count);
  }
  if (dataset.production.genealogyAssembly) {
    register(
      "production.genealogyAssembly",
      dataset.production.genealogyAssembly.ref
    );
  }

  for (const insp of dataset.quality.inspections) {
    register(`quality.inspections "${insp.ref}"`, insp.ref);
  }
  for (const ncr of dataset.quality.nonConformances) {
    register(`quality.nonConformances "${ncr.ref}"`, ncr.ref);
    seenBy.nonConformances.push(count);
  }
  seenBy.risks = count;

  for (const co of dataset.changeOrders.changeOrders) {
    register(`changeOrders "${co.ref}"`, co.ref);
  }

  const a = dataset.accounting;
  for (const entry of a.journalEntries) {
    register("accounting.journalEntries", entry.ref);
    if (entry.reversal) {
      register("accounting.journalEntries", entry.reversal.ref);
    }
  }
  for (const memo of a.memos) {
    register(`accounting.memos "${memo.key}"`, `memo:${memo.key}`);
  }
  for (const payment of a.payments) {
    register(`accounting.payments "${payment.key}"`, `payment:${payment.key}`);
  }
  for (const asset of a.fixedAssets) {
    register("accounting.fixedAssets", `fixedAsset:${asset.key}`);
  }
  for (const spec of dataset.sales.rentalAgreements) {
    register("sales.rentalAgreements", `ra:${spec.key}`);
  }
  seenBy.workflowRuns = count;

  if (dataset.planning.demandOrder) {
    register("planning.demandOrder", dataset.planning.demandOrder.ref);
  }

  return {
    duplicates,
    has: (ref, seen) => (firstSeen.get(ref) ?? Number.POSITIVE_INFINITY) < seen,
    seenBy
  };
}

export type FloorState = {
  openByWorkCenter: Map<string, number>;
  running: Set<string>;
  /** Work centers with an operation In Progress, timer or not. */
  active: Set<string>;
  assignedOpen: number;
  openInspection: boolean;
  /** The batch's first member runs the batch timer on an operation with no work center. */
  batchLeadWithoutWorkCenter: boolean;
};

export function floorState(
  dataset: Dataset,
  jobByKey: ReadonlyMap<string, JobSpec>,
  bom: BomWalks
): FloorState {
  const production = dataset.production;
  const { rootOpsOf, subassemblyOpsOf } = bom;
  const released = production.jobs.filter((job) =>
    RELEASED_OPEN_JOB_STATUSES.has(job.status)
  );
  // Open operations per work center, as the MES board filters them: released
  // job, operation not Done / Canceled. Overrides reach root operations only.
  const openByWorkCenter = new Map<string, number>();
  const running = new Set<string>();
  const active = new Set<string>();
  let assignedOpen = 0;
  let openInspection = false;
  const bump = (workCenter: string | undefined) => {
    if (workCenter === undefined) return;
    openByWorkCenter.set(
      workCenter,
      (openByWorkCenter.get(workCenter) ?? 0) + 1
    );
  };
  for (const job of released) {
    const initial = job.status === "Paused" ? "Paused" : "Ready";
    const roots = rootOpsOf(job.item);
    const overrides = new Map(
      (job.operationOverrides ?? []).map((o) => [o.order, o])
    );
    const ops: Array<{
      op: BopOperationSpec;
      status: string;
      root: boolean;
      order: number;
    }> = [
      ...roots.map((op, index) => ({
        op,
        status: overrides.get(index + 1)?.status ?? initial,
        root: true,
        order: index + 1
      })),
      ...subassemblyOpsOf(job.item).map((op) => ({
        op,
        status: initial,
        root: false,
        order: 0
      }))
    ];
    for (const { op, status, root, order } of ops) {
      if (status === "Done" || status === "Canceled") continue;
      bump(op.workCenter);
      if (op.operationType === "Inspection") openInspection = true;
      if (!root) continue;
      const override = overrides.get(order);
      if (override?.assignee === "self") assignedOpen += 1;
      if (override?.running && op.workCenter) running.add(op.workCenter);
      if (status === "In Progress" && op.workCenter) active.add(op.workCenter);
    }
  }
  const eventsJob = jobByKey.get(production.eventsJobKey ?? "");
  if (eventsJob && production.openEvent) {
    const workCenter = rootOpsOf(eventsJob.item)[
      production.openEvent.operationOrder - 1
    ]?.workCenter;
    if (workCenter) {
      running.add(workCenter);
      active.add(workCenter);
    }
  }
  let batchLeadWithoutWorkCenter = false;
  const batchLead = production.batch?.members[0];
  const batchLeadJob = batchLead && jobByKey.get(batchLead.job);
  if (batchLead && batchLeadJob) {
    const workCenter = rootOpsOf(batchLeadJob.item)[batchLead.order - 1]
      ?.workCenter;
    if (workCenter) {
      running.add(workCenter);
      active.add(workCenter);
    } else {
      batchLeadWithoutWorkCenter = true;
    }
  }
  return {
    openByWorkCenter,
    running,
    active,
    assignedOpen,
    openInspection,
    batchLeadWithoutWorkCenter
  };
}

// Net on-hand per (item, shelf). A movement its slice's rule rejects is left out,
// as the tier would never write it.

export const onHandKey = (item: string, shelf: string) => `${item} @ ${shelf}`;

export function onHandLedger(
  dataset: Dataset,
  shelves: ReadonlySet<string>,
  isTracked: (item: string) => boolean,
  jobByKey: ReadonlyMap<string, JobSpec>
): Map<string, number> {
  const onHand = new Map<string, number>();
  const add = (item: string, shelf: string, delta: number) => {
    const key = onHandKey(item, shelf);
    onHand.set(key, (onHand.get(key) ?? 0) + delta);
  };
  const inventory = dataset.inventory;

  for (const stock of inventory.openingStock) {
    add(stock.item, stock.shelf, stock.qty);
  }
  for (const tracked of inventory.onHandTracked) {
    for (const entity of tracked.entities) {
      if (entity.scrap) add(tracked.item, entity.scrap.shelf, -entity.quantity);
    }
  }
  for (const count of inventory.inventoryCounts) {
    if (count.status !== "Posted") continue;
    for (const line of count.lines) {
      const delta = line.countedQuantity - line.snapshotQuantity;
      if (delta !== 0) add(line.item, line.shelf, delta);
    }
  }
  for (const transfer of inventory.stockTransfers) {
    if (transfer.status !== "Completed") continue;
    for (const line of transfer.lines) {
      add(line.item, transfer.fromShelf, -line.quantity);
      add(line.item, transfer.toShelf, line.quantity);
    }
  }
  for (const transfer of inventory.warehouseTransfers) {
    if (transfer.status !== "Completed") continue;
    for (const line of transfer.lines) {
      if (line.fromShelf !== undefined) {
        add(line.item, line.fromShelf, -line.quantity);
      }
    }
  }

  const shipped = (spec: SalesOpportunitySpec) => {
    if (spec.shipment?.status !== "Posted") return;
    for (const line of spec.shipment.lines) {
      if (
        line.shippedQuantity > 0 &&
        line.fromShelf !== undefined &&
        !isTracked(line.item) &&
        shelves.has(line.fromShelf)
      ) {
        add(line.item, line.fromShelf, -line.shippedQuantity);
      }
    }
  };
  for (const spec of dataset.sales.opportunities) shipped(spec);
  for (const spec of dataset.sales.releasedOrders) shipped(spec);
  for (const rma of dataset.sales.salesReturns) {
    if (!isReceivedReturn(rma)) continue;
    for (const line of rma.lines) {
      if (isServiceReturnLine(line)) continue;
      if (line.toShelf !== undefined && shelves.has(line.toShelf)) {
        add(line.item, line.toShelf, line.quantity);
      }
    }
  }

  for (const po of dataset.purchasing.purchaseOrders) {
    if (po.source !== "direct" || po.receipt?.status !== "Posted") continue;
    for (const line of po.receipt.lines) {
      if (
        line.receivedQuantity > 0 &&
        line.toShelf !== undefined &&
        shelves.has(line.toShelf)
      ) {
        add(line.item, line.toShelf, line.receivedQuantity);
      }
    }
  }
  for (const ret of dataset.purchasing.purchaseReturns) {
    if (ret.status !== "Completed") continue;
    for (const line of ret.lines) {
      if (line.fromShelf !== undefined && shelves.has(line.fromShelf)) {
        add(line.item, line.fromShelf, -line.quantity);
      }
    }
  }
  // A lot bought on a receipt is consumed off its receipt shelf.
  for (const input of [
    ...dataset.production.genealogyInputs,
    ...dataset.production.productionRecordInputs
  ]) {
    if (input.receipt === undefined) continue;
    const found = receiptLineMinting(dataset, input);
    if (typeof found === "string") continue;
    if (found.toShelf !== undefined && shelves.has(found.toShelf)) {
      add(input.item, found.toShelf, -input.quantity);
    }
  }

  for (const list of dataset.production.pickingLists) {
    if (!jobByKey.has(list.job) || list.status !== "Completed") continue;
    for (const line of list.lines) {
      if (shelves.has(line.fromShelf)) {
        add(line.item, line.fromShelf, -line.quantityPicked);
      }
    }
  }
  for (const dispatch of dataset.ops.maintenanceDispatches) {
    if (dispatch.status !== "Completed") continue;
    for (const part of dispatch.spareParts ?? []) {
      if (shelves.has(part.shelf)) add(part.item, part.shelf, -part.quantity);
    }
  }
  // Every movement above is common stock. A project's opening stock is in its
  // own stripe and stays out; a Transfer into a project draws common stock.
  for (const project of dataset.accounting.projects) {
    for (const transfer of project.projectStock?.transfers ?? []) {
      if (shelves.has(transfer.shelf)) {
        add(transfer.item, transfer.shelf, -transfer.qty);
      }
    }
  }
  // A grouped receipt lands in its members' stripes, not in common stock.
  for (const group of dataset.accounting.planningGroups ?? []) {
    const po = dataset.purchasing.purchaseOrders.find(
      (p) => p.source === "direct" && p.ref === group.received.purchaseOrder
    );
    if (po?.source !== "direct" || po.receipt?.status !== "Posted") continue;
    const line = po.receipt.lines.find((l) => l.item === group.item);
    if (line?.toShelf === undefined || !shelves.has(line.toShelf)) continue;
    const striped = group.received.pegs.reduce((sum, p) => sum + p.quantity, 0);
    add(group.item, line.toShelf, -striped);
  }
  return onHand;
}

export type LotRegistry = {
  onHandIds: Set<string>;
  receiptLotIds: Set<string>;
  mintedReceiptLines: Set<string>;
};

export const receiptLineKey = (poIndex: number, lineIndex: number) =>
  `${poIndex}:${lineIndex}`;

type ReceiptLineSpec = ReceiptSpec["lines"][number];

/** The readableIds a Posted receipt line mints, or null when tier 05 would refuse it. */
function mintedIds(
  line: ReceiptLineSpec,
  tracking: string | undefined
): string[] | null {
  if (line.units !== undefined) {
    if (line.lotNumber !== undefined || line.units.length === 0) return null;
    if (tracking === "Serial" && !line.requiresSerialTracking) return null;
    if (tracking === "Batch" && !line.requiresBatchTracking) return null;
    if (tracking !== "Serial" && tracking !== "Batch") return null;
    return line.units.map((unit) => unit.readableId);
  }
  if (
    tracking !== "Batch" ||
    !line.requiresBatchTracking ||
    line.lotNumber === undefined
  ) {
    return null;
  }
  return [line.lotNumber];
}

/**
 * The Posted receipt line that mints a consumed lot or serial and the quantity
 * it mints for it, or why there is none.
 */
function receiptLineMinting(
  dataset: Dataset,
  input: { item: string; readableId: string; receipt?: string }
): { toShelf: string | undefined; quantity: number } | string {
  const receipt = dataset.purchasing.purchaseOrders
    .map((po) => (po.source === "direct" ? po.receipt : undefined))
    .find((r) => r !== undefined && r.ref === input.receipt);
  if (!receipt) return `unknown purchasing receipt ref "${input.receipt}"`;
  if (receipt.status !== "Posted") {
    return `receipt "${input.receipt}" is ${receipt.status}, not Posted`;
  }
  for (const line of receipt.lines) {
    if (line.item !== input.item || !(line.receivedQuantity > 0)) continue;
    const unit = line.units?.find((u) => u.readableId === input.readableId);
    if (unit) return { toShelf: line.toShelf, quantity: unit.quantity };
    if (line.lotNumber === input.readableId) {
      return { toShelf: line.toShelf, quantity: line.receivedQuantity };
    }
  }
  return `receipt "${input.receipt}" has no "${input.item}" line that mints "${input.readableId}"`;
}

export function lotRegistry(
  dataset: Dataset,
  trackingByItem: ReadonlyMap<string, string>
): LotRegistry {
  const onHandIds = new Set<string>();
  for (const tracked of dataset.inventory.onHandTracked) {
    for (const entity of tracked.entities) onHandIds.add(entity.readableId);
  }
  const receiptLotIds = new Set<string>();
  const mintedReceiptLines = new Set<string>();
  for (const [poIndex, po] of dataset.purchasing.purchaseOrders.entries()) {
    if (po.source !== "direct" || po.receipt?.status !== "Posted") continue;
    for (const [lineIndex, line] of po.receipt.lines.entries()) {
      if (!(line.receivedQuantity > 0)) continue;
      const tracking = trackingByItem.get(line.item);
      const ids = mintedIds(line, tracking);
      if (
        ids === null ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => onHandIds.has(id) || receiptLotIds.has(id))
      ) {
        continue;
      }
      for (const id of ids) receiptLotIds.add(id);
      mintedReceiptLines.add(receiptLineKey(poIndex, lineIndex));
    }
  }
  return { onHandIds, receiptLotIds, mintedReceiptLines };
}

export const REF_LABELS = {
  item: "item",
  customer: "customer",
  supplier: "supplier",
  process: "process",
  ability: "ability",
  department: "department",
  workCenter: "work center",
  maintainedWorkCenter: "work center",
  warehouse: "warehouse",
  shelf: "shelf",
  shift: "shift",
  storageType: "storageType",
  customerType: "customer type",
  supplierType: "supplier type",
  taxCode: "tax code",
  taxAuthority: "tax authority",
  substance: "material substance",
  form: "material form",
  materialType: "material type",
  grade: "material grade",
  finish: "material finish",
  dimension: "material dimension"
} as const;
export type RefKind = keyof typeof REF_LABELS;

export type DatasetIndex = {
  refs: Record<RefKind, Set<string>>;
  itemBuckets: ReadonlyArray<readonly [string, readonly ItemSpec[]]>;
  makePartIds: Set<string>;
  toolIds: Set<string>;
  trackingByItem: Map<string, string>;
  standardCost: Map<string, number>;
  isTracked(item: string): boolean;
  customersWithContacts: Set<string>;
  suppliersWithContacts: Set<string>;
  /** Pending / Rejected / Inactive suppliers exist for the supplier list only. */
  activeSuppliers: Set<string>;
  bom: BomWalks;
  jobByKey: Map<string, JobSpec>;
  orderDateByRef: Map<string, number>;
  documentRefs: DocumentRefs;
  onHand: Map<string, number>;
  lots: LotRegistry;
  ncrRefs: Set<string>;
  floor: FloorState;
};

export function buildIndex(dataset: Dataset): DatasetIndex {
  const f = dataset.foundation;
  const items = dataset.items;
  const itemBuckets = [
    ["items.buyParts", items.buyParts],
    ["items.materials", items.materials],
    ["items.consumables", items.consumables],
    ["items.tools", items.tools],
    ["items.services", items.services],
    ["items.makeParts", items.makeParts]
  ] as const;
  const allItems = itemBuckets.flatMap(([, specs]) => specs);

  const suppliers = new Set(f.suppliers.map((s) => s.name));
  if (f.contractorAgency) suppliers.add(f.contractorAgency.name);
  const processes = new Set(f.processes.map((p) => p.name));
  for (const ability of f.abilities) processes.add(ability); // tier 01 mints a process per ability
  const workCenters = new Set(f.workCenters.map((w) => w.name));
  const taxonomy = f.materialTaxonomy;
  const refs: Record<RefKind, Set<string>> = {
    item: new Set(allItems.map((spec) => spec.readableId)),
    customer: new Set(f.customers.map((c) => c.name)),
    supplier: suppliers,
    process: processes,
    ability: new Set(f.abilities),
    department: new Set(f.departments),
    workCenter: workCenters,
    maintainedWorkCenter: new Set([...workCenters, f.hqWorkCenter.name]),
    warehouse: new Set(f.warehouses.map((w) => w.key)),
    // Tier 01 registers each work center's shelf as `wc:<name>`.
    shelf: new Set([
      ...f.shelves.map((s) => s.name),
      ...f.workCenters.map((w) => `wc:${w.name}`)
    ]),
    shift: new Set(f.shifts.map((shift) => shift.name)),
    storageType: new Set(f.storageTypes),
    customerType: new Set(f.customerTypes),
    supplierType: new Set(f.supplierTypes),
    taxCode: new Set(f.taxCodes.map((code) => code.name)),
    taxAuthority: new Set(f.taxAuthorities.map((authority) => authority.name)),
    substance: new Set(taxonomy.substances.map((s) => s.name)),
    form: new Set(taxonomy.forms.map((s) => s.name)),
    materialType: new Set(taxonomy.types.map((t) => t.name)),
    grade: new Set(taxonomy.grades.map((g) => g.name)),
    finish: new Set(taxonomy.finishes.map((fi) => fi.name)),
    dimension: new Set(taxonomy.dimensions.map((d) => d.name))
  };

  const trackingByItem = new Map<string, string>();
  const standardCost = new Map<string, number>();
  for (const spec of allItems) {
    trackingByItem.set(spec.readableId, spec.trackingType ?? "Inventory");
    standardCost.set(spec.readableId, spec.standardCost ?? 0);
  }
  const isTracked = (item: string) => {
    const tracking = trackingByItem.get(item);
    return tracking === "Serial" || tracking === "Batch";
  };

  const activeSuppliers = new Set(
    f.suppliers
      .filter((s) => (s.status ?? "Active") === "Active")
      .map((s) => s.name)
  );
  if (f.contractorAgency) activeSuppliers.add(f.contractorAgency.name);

  const makePartIds = new Set(items.makeParts.map((spec) => spec.readableId));
  const bom = bomWalks(items, makePartIds);
  const jobByKey = new Map(
    dataset.production.jobs.map((job) => [job.key, job])
  );

  const orderDateByRef = new Map<string, number>();
  for (const spec of [
    ...dataset.sales.opportunities,
    ...dataset.sales.releasedOrders
  ]) {
    if (spec.order) {
      orderDateByRef.set(spec.order.ref, spec.order.orderDateOffset);
    }
  }
  for (const spec of dataset.sales.statusOrders) {
    orderDateByRef.set(`so:${spec.key}`, spec.orderDateOffset);
  }

  return {
    refs,
    itemBuckets,
    makePartIds,
    toolIds: new Set(items.tools.map((spec) => spec.readableId)),
    trackingByItem,
    standardCost,
    isTracked,
    customersWithContacts: new Set(f.customerContacts.map((cc) => cc.customer)),
    suppliersWithContacts: new Set(f.supplierContacts.map((sc) => sc.supplier)),
    activeSuppliers,
    bom,
    jobByKey,
    orderDateByRef,
    documentRefs: documentRefs(dataset),
    onHand: onHandLedger(dataset, refs.shelf, isTracked, jobByKey),
    lots: lotRegistry(dataset, trackingByItem),
    ncrRefs: new Set(dataset.quality.nonConformances.map((ncr) => ncr.ref)),
    floor: floorState(dataset, jobByKey, bom)
  };
}

export type ValidationCtx = {
  readonly dataset: Dataset;
  readonly ix: DatasetIndex;
  /** `Dataset.walkthrough`: the demo coverage checks do not apply. */
  readonly walkthrough: boolean;
  /** `checkCoverage`, skipped for a walkthrough dataset. */
  cover(exhibited: Partial<Record<CoverageKey, ReadonlySet<string>>>): void;
  readonly violations: string[];
  fail(message: string): void;
  need(kind: RefKind, where: string, id: string): void;
  /** Also requires a contact: tier 01 seeds the customer's location from it. */
  needCustomer(where: string, name: string): void;
};

export type Rule = (ctx: ValidationCtx) => void;

export function createContext(dataset: Dataset): ValidationCtx {
  const ix = buildIndex(dataset);
  const violations: string[] = [];
  const fail = (message: string) => {
    violations.push(message);
  };
  const walkthrough = dataset.walkthrough === true;
  return {
    dataset,
    ix,
    violations,
    walkthrough,
    fail,
    cover(exhibited) {
      if (!walkthrough) checkCoverage(fail, exhibited);
    },
    need(kind, where, id) {
      if (!ix.refs[kind].has(id)) {
        fail(`${where}: unknown ${REF_LABELS[kind]} "${id}"`);
      }
    },
    needCustomer(where, name) {
      if (!ix.refs.customer.has(name)) {
        fail(`${where}: unknown customer "${name}"`);
      } else if (!ix.customersWithContacts.has(name)) {
        fail(
          `${where}: customer "${name}" has no customerContact, so no customer location is seeded for it`
        );
      }
    }
  };
}

/** A document ref names one seeded row: tiers key ctx.refs.documents by it. */
export function uniqueDocumentRefs(ctx: ValidationCtx): void {
  for (const { where, ref } of ctx.ix.documentRefs.duplicates) {
    ctx.fail(`${where}: duplicate document ref "${ref}"`);
  }
}

const MIN_PROCEDURES_WITH_PARAMETERS = 2;
const MIN_PARTNERS = 2;

export function foundation(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const f = dataset.foundation;

  const nonEmpty: Array<[string, ReadonlyArray<unknown>]> = [
    ["foundation.departments", f.departments],
    ["foundation.abilities", f.abilities],
    ["foundation.processes", f.processes],
    ["foundation.workCenters", f.workCenters],
    ["foundation.customers", f.customers],
    ["foundation.customerContacts", f.customerContacts],
    ["foundation.suppliers", f.suppliers],
    ["foundation.supplierContacts", f.supplierContacts],
    ["foundation.procedures", f.procedures],
    ["foundation.shippingMethods", f.shippingMethods],
    ["foundation.warehouses", f.warehouses],
    ["foundation.shelves", f.shelves],
    ["foundation.shifts", f.shifts],
    ["foundation.holidays", f.holidays],
    ["foundation.tags", f.tags],
    ["foundation.materialTaxonomy.substances", f.materialTaxonomy.substances],
    ["foundation.materialTaxonomy.forms", f.materialTaxonomy.forms],
    ["foundation.materialTaxonomy.types", f.materialTaxonomy.types],
    ["foundation.materialTaxonomy.grades", f.materialTaxonomy.grades],
    ["foundation.materialTaxonomy.finishes", f.materialTaxonomy.finishes],
    ["foundation.materialTaxonomy.dimensions", f.materialTaxonomy.dimensions],
    ["items.buyParts", dataset.items.buyParts],
    ["items.materials", dataset.items.materials],
    ["items.consumables", dataset.items.consumables],
    ["items.tools", dataset.items.tools],
    ["items.services", dataset.items.services],
    ["items.makeParts", dataset.items.makeParts],
    ["items.methods", dataset.items.methods],
    ["items.supplierLinks", dataset.items.supplierLinks],
    ["items.batchProperties", dataset.items.batchProperties],
    ["items.supersessions", dataset.items.supersessions],
    ["items.customerParts", dataset.items.customerParts],
    ["items.priceOverrides", dataset.items.priceOverrides],
    ["items.pricingRules", dataset.items.pricingRules],
    ["items.revisionLadder", dataset.items.revisionLadder],
    ["inventory.openingStock", dataset.inventory.openingStock],
    ["inventory.onHandTracked", dataset.inventory.onHandTracked],
    ["inventory.kanbanItems", dataset.inventory.kanbanItems],
    ["inventory.inventoryCounts", dataset.inventory.inventoryCounts],
    ["inventory.shelfLives", dataset.inventory.shelfLives],
    ["inventory.stockTransfers", dataset.inventory.stockTransfers],
    ["inventory.warehouseTransfers", dataset.inventory.warehouseTransfers],
    ["sales.opportunities", dataset.sales.opportunities],
    ["sales.statusOrders", dataset.sales.statusOrders],
    ["sales.releasedOrders", dataset.sales.releasedOrders],
    ["sales.salesReturns", dataset.sales.salesReturns],
    ["sales.contracts", dataset.sales.contracts],
    ["sales.rentalAgreements", dataset.sales.rentalAgreements],
    ["purchasing.rfqLines", dataset.purchasing.rfqLines],
    ["purchasing.rfqQuotes", dataset.purchasing.rfqQuotes],
    ["purchasing.lifecycleRfqs", dataset.purchasing.lifecycleRfqs],
    ["purchasing.purchaseOrders", dataset.purchasing.purchaseOrders],
    ["production.jobs", dataset.production.jobs],
    ["production.genealogyInputs", dataset.production.genealogyInputs],
    [
      "production.productionRecordInputs",
      dataset.production.productionRecordInputs
    ],
    ["production.pickingLists", dataset.production.pickingLists],
    ["production.materialRequests", dataset.production.materialRequests],
    ["quality.workflows", dataset.quality.workflows],
    ["quality.nonConformances", dataset.quality.nonConformances],
    ["quality.inspections", dataset.quality.inspections],
    ["quality.qualityDocuments", dataset.quality.qualityDocuments],
    ["quality.gauges", dataset.quality.gauges],
    ["quality.risks", dataset.quality.risks],
    ["changeOrders.changeOrders", dataset.changeOrders.changeOrders],
    ["accounting.fixedAssets", dataset.accounting.fixedAssets],
    ["accounting.journalEntries", dataset.accounting.journalEntries],
    ["ops.maintenanceSchedules", dataset.ops.maintenanceSchedules],
    ["ops.maintenanceDispatches", dataset.ops.maintenanceDispatches],
    ["ops.replacementParts", dataset.ops.replacementParts],
    ["ops.trainings", dataset.ops.trainings],
    ["ops.timecards", dataset.ops.timecards],
    ["ops.suggestions", dataset.ops.suggestions],
    ["ops.notes", dataset.ops.notes],
    ["workflows.runs", dataset.workflows.runs],
    ["planning.buyItemIds", dataset.planning.buyItemIds],
    ["planning.makeItemIds", dataset.planning.makeItemIds],
    ["planning.demandProjections", dataset.planning.demandProjections]
  ];
  // Coverage: a walkthrough dataset leaves most of these empty.
  if (!ctx.walkthrough) {
    for (const [where, arr] of nonEmpty) {
      if (arr.length === 0) fail(`${where}: must not be empty`);
    }
  }

  if (!f.shippingMethods.includes(f.defaultShippingMethod)) {
    fail(
      `foundation.defaultShippingMethod "${f.defaultShippingMethod}" is not in shippingMethods`
    );
  }
  for (const wc of f.workCenters) {
    need("department", `foundation.workCenters "${wc.name}"`, wc.dept);
    need("ability", `foundation.workCenters "${wc.name}"`, wc.ability);
  }
  {
    const hq = f.hqWorkCenter;
    const where = `foundation.hqWorkCenter "${hq.name}"`;
    if (ix.refs.workCenter.has(hq.name)) {
      fail(`${where}: shares its name with a plant work center`);
    }
    need("department", where, hq.dept);
    need("ability", where, hq.ability);
  }
  // A partner row IS a supplier location, which tier 01 mints per supplier contact.
  const suppliersWithLocations = ix.suppliersWithContacts;
  const partnerKeys = new Set<string>();
  for (const partner of f.partners) {
    const where = `foundation.partners "${partner.supplier}" / "${partner.ability}"`;
    const key = `${partner.supplier}|${partner.ability}`;
    if (partnerKeys.has(key)) fail(`${where}: duplicate partner ability`);
    partnerKeys.add(key);
    if (!suppliersWithLocations.has(partner.supplier)) {
      fail(
        `${where}: supplier has no supplierContact, so no supplier location is seeded for it`
      );
    }
    need("ability", where, partner.ability);
    if (
      !Number.isInteger(partner.hoursPerWeek) ||
      partner.hoursPerWeek <= 0 ||
      partner.hoursPerWeek > 168
    ) {
      fail(`${where}: hoursPerWeek ${partner.hoursPerWeek} must be 1–168`);
    }
  }
  if (!ctx.walkthrough && f.partners.length < MIN_PARTNERS) {
    fail(
      `foundation.partners: ${f.partners.length} partners, need ≥ ${MIN_PARTNERS} (Resources › Partners)`
    );
  }
  for (const [wcName, processName] of f.workCenterProcessLinks) {
    need("workCenter", "foundation.workCenterProcessLinks", wcName);
    need("process", "foundation.workCenterProcessLinks", processName);
  }
  for (const c of f.customers) {
    need("customerType", `foundation.customers "${c.name}"`, c.type);
    if (c.taxCode)
      need("taxCode", `foundation.customers "${c.name}"`, c.taxCode);
  }
  for (const code of f.taxCodes) {
    if (code.components.length === 0) {
      fail(`foundation.taxCodes "${code.name}": a code needs a component`);
    }
    for (const component of code.components) {
      need(
        "taxAuthority",
        `foundation.taxCodes "${code.name}"`,
        component.authority
      );
      // Stated as people write them: 6.25 for 6.25%.
      if (component.taxPercent < 0 || component.taxPercent > 100) {
        fail(
          `foundation.taxCodes "${code.name}": ${component.name} rate ${component.taxPercent} is not a percent`
        );
      }
    }
  }
  for (const s of f.suppliers) {
    need("supplierType", `foundation.suppliers "${s.name}"`, s.type);
  }

  for (const party of [...f.customers, ...f.suppliers]) {
    if (party.currencyCode && !/^[A-Z]{3}$/.test(party.currencyCode)) {
      fail(
        `foundation parties "${party.name}": currencyCode "${party.currencyCode}" is not a 3-letter ISO code`
      );
    }
    if (party.paymentTerm && !PAYMENT_TERM_NAMES.has(party.paymentTerm)) {
      fail(
        `foundation parties "${party.name}": paymentTerm "${party.paymentTerm}" is not a bootstrap payment term`
      );
    }
  }
  // Convention: every dataset showcases at least one EUR supplier so the FX
  // and multi-currency purchasing screens have a party to render.
  if (!ctx.walkthrough && !f.suppliers.some((s) => s.currencyCode === "EUR")) {
    fail(`foundation.suppliers: no supplier with currencyCode "EUR"`);
  }

  const holidayOffsets = new Set<number>();
  for (const holiday of f.holidays) {
    if (!Number.isFinite(holiday.dateOffset)) {
      fail(
        `foundation.holidays "${holiday.name}": dateOffset is not a finite number`
      );
    } else if (holidayOffsets.has(holiday.dateOffset)) {
      // holiday has UNIQUE (date, companyId), so a repeated offset would be
      // silently dropped by insertMaybe.
      fail(
        `foundation.holidays "${holiday.name}": duplicate dateOffset ${holiday.dateOffset}`
      );
    }
    holidayOffsets.add(holiday.dateOffset);
  }

  for (const tag of f.tags) {
    if (!tag.name.trim()) fail(`foundation.tags: empty tag name`);
    if (!tag.table.trim()) {
      fail(`foundation.tags "${tag.name}": empty table scope`);
    }
  }

  const taxonomy = f.materialTaxonomy;
  for (const type of taxonomy.types) {
    need(
      "substance",
      `foundation.materialTaxonomy.types "${type.name}"`,
      type.substance
    );
    need("form", `foundation.materialTaxonomy.types "${type.name}"`, type.form);
  }
  for (const grade of taxonomy.grades) {
    need(
      "substance",
      `foundation.materialTaxonomy.grades "${grade.name}"`,
      grade.substance
    );
  }
  for (const finish of taxonomy.finishes) {
    need(
      "substance",
      `foundation.materialTaxonomy.finishes "${finish.name}"`,
      finish.substance
    );
  }
  for (const dimension of taxonomy.dimensions) {
    need(
      "form",
      `foundation.materialTaxonomy.dimensions "${dimension.name}"`,
      dimension.form
    );
  }
  for (const cc of f.customerContacts) {
    need("customer", "foundation.customerContacts", cc.customer);
  }
  for (const sc of f.supplierContacts) {
    need("supplier", "foundation.supplierContacts", sc.supplier);
  }
  for (const sp of f.supplierProcesses) {
    need("supplier", "foundation.supplierProcesses", sp.supplier);
    need("process", "foundation.supplierProcesses", sp.process);
  }
  for (const contractor of f.contractors) {
    need(
      "ability",
      `foundation.contractors "${contractor.lastName}"`,
      contractor.ability
    );
  }
  const staffedWorkCenters = new Set<string>();
  const seenWorkCenterShifts = new Set<string>();
  for (const [wcName, shiftName] of f.workCenterShifts) {
    const key = `${wcName}|${shiftName}`;
    if (seenWorkCenterShifts.has(key)) {
      fail(
        `foundation.workCenterShifts: duplicate link "${wcName}" / "${shiftName}"`
      );
    }
    seenWorkCenterShifts.add(key);
    need("workCenter", "foundation.workCenterShifts", wcName);
    need("shift", "foundation.workCenterShifts", shiftName);
    staffedWorkCenters.add(wcName);
  }
  for (const wc of f.workCenters) {
    if (!staffedWorkCenters.has(wc.name)) {
      fail(
        `foundation.workCenterShifts: work center "${wc.name}" has no shift, so its shift picker and the scheduler's calendar are empty`
      );
    }
  }
  const job = f.employeeJob;
  if (!job.title.trim()) fail("foundation.employeeJob: empty title");
  need("department", "foundation.employeeJob", job.department);
  need("shift", "foundation.employeeJob", job.shift);
  if (!(job.startDateOffset < 0)) {
    fail(
      `foundation.employeeJob: startDateOffset ${job.startDateOffset} must be in the past`
    );
  }

  if (f.contractorAgency) {
    need(
      "supplierType",
      "foundation.contractorAgency",
      f.contractorAgency.type
    );
  }
  for (const name of f.nonNettableStorageTypes) {
    need("storageType", "foundation.nonNettableStorageTypes", name);
  }
  const seenShelves = new Set<string>();
  for (const shelf of f.shelves) {
    need("warehouse", `foundation.shelves "${shelf.name}"`, shelf.warehouse);
    need(
      "storageType",
      `foundation.shelves "${shelf.name}"`,
      shelf.storageType
    );
    if (shelf.parent !== undefined && !seenShelves.has(shelf.parent)) {
      fail(
        `foundation.shelves "${shelf.name}": parent "${shelf.parent}" is not defined before it (insertion order matters)`
      );
    }
    seenShelves.add(shelf.name);
  }
  // Tier 01 writes these onto the plant's location. A goods-in hold must keep
  // its stock out of MRP and picking, so each must be a non-nettable shelf.
  const isNonNettableShelf = nonNettableShelfTest(f);
  for (const [field, shelf] of [
    ["inspectionShelf", f.inspectionShelf],
    ["rejectedShelf", f.rejectedShelf]
  ] as const) {
    if (!seenShelves.has(shelf)) {
      need("shelf", `foundation.${field}`, shelf);
    } else if (!isNonNettableShelf(shelf)) {
      fail(`foundation.${field}: shelf "${shelf}" is nettable`);
    }
  }
  const seenProcedureStatuses = new Set<string>();
  for (const proc of f.procedures) {
    need("process", `foundation.procedures "${proc.name}"`, proc.process);
    for (const version of proc.versions) {
      seenProcedureStatuses.add(version.status);
    }
    const parameterKeys = new Set<string>();
    for (const parameter of proc.parameters ?? []) {
      if (!parameter.key.trim() || !parameter.value.trim()) {
        fail(
          `foundation.procedures "${proc.name}": empty parameter key or value`
        );
      }
      if (parameterKeys.has(parameter.key)) {
        fail(
          `foundation.procedures "${proc.name}": duplicate parameter "${parameter.key}"`
        );
      }
      parameterKeys.add(parameter.key);
    }
    // One released version per procedure — Archived is what a release replaced.
    if (proc.versions.filter((v) => v.status === "Active").length > 1) {
      fail(
        `foundation.procedures "${proc.name}": more than one Active version`
      );
    }
  }
  const withParameters = f.procedures.filter(
    (proc) => (proc.parameters ?? []).length > 0
  ).length;
  if (!ctx.walkthrough && withParameters < MIN_PROCEDURES_WITH_PARAMETERS) {
    fail(
      `foundation.procedures: ${withParameters} procedures carry parameters, need ≥ ${MIN_PROCEDURES_WITH_PARAMETERS} (procedure Parameters tab)`
    );
  }
  ctx.cover({ procedureStatus: seenProcedureStatuses });
  ctx.cover({
    customerPartNumberDisplay: new Set(
      f.customers.flatMap((c) =>
        c.partNumberDisplay ? [c.partNumberDisplay] : []
      )
    ),
    supplierPartNumberDisplay: new Set(
      f.suppliers.flatMap((s) =>
        s.partNumberDisplay ? [s.partNumberDisplay] : []
      )
    )
  });

  // A party's own address (a foreign buyer an export rule must see).
  for (const [bucket, parties] of [
    ["customers", f.customers],
    ["suppliers", f.suppliers]
  ] as const) {
    for (const party of parties) {
      if (party.address && !/^[A-Z]{2}$/.test(party.address.countryCode)) {
        fail(
          `foundation.${bucket} "${party.name}": address.countryCode "${party.address.countryCode}" is not a 2-letter upper-case ISO code`
        );
      }
    }
  }
}

export function itemIdentity(ctx: ValidationCtx): void {
  const itemIds = new Set<string>();
  for (const [bucket, specs] of ctx.ix.itemBuckets) {
    for (const spec of specs) {
      if (itemIds.has(spec.readableId)) {
        ctx.fail(`${bucket}: duplicate item readableId "${spec.readableId}"`);
      }
      itemIds.add(spec.readableId);
    }
  }
  // A service is identified by its name (upsertService, the CSV import).
  for (const spec of ctx.dataset.items.services) {
    if (spec.readableId !== spec.name) {
      ctx.fail(
        `items.services "${spec.readableId}": a service's readableId must equal its name "${spec.name}"`
      );
    }
  }
}

export function items(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need, needCustomer } = ctx;
  const f = dataset.foundation;

  // Custom field values: tier 10 places each one by (type table, field name),
  // and a List value must be one the field's select can show.
  const customFields = new Map(
    dataset.ops.customFields.map((field) => [
      `${field.table}:${field.name}`,
      field
    ])
  );
  for (const [bucket, specs] of ix.itemBuckets) {
    for (const spec of specs) {
      const table = extensionTableFor(spec.type);
      for (const [name, value] of Object.entries(
        spec.customFieldValues ?? {}
      )) {
        const field = customFields.get(`${table}:${name}`);
        if (!field) {
          fail(
            `${bucket} "${spec.readableId}": customFieldValues "${name}" is not an ops.customFields field on table "${table}"`
          );
        } else if (
          field.dataType === "List" &&
          !field.listOptions?.includes(String(value))
        ) {
          fail(
            `${bucket} "${spec.readableId}": customFieldValues "${name}" = "${value}" is not one of its listOptions`
          );
        }
      }
    }
  }
  const { makePartIds, toolIds, itemBuckets } = ix;
  const procedures = new Set(f.procedures.map((p) => p.name));
  const supplierProcessKeys = new Set(
    f.supplierProcesses.map((sp) => `sp:${sp.supplier}:${sp.process}`)
  );

  for (const method of dataset.items.methods) {
    const where = `items.methods "${method.readableId}"`;
    if (!makePartIds.has(method.readableId)) {
      fail(`${where}: not a makePart readableId`);
    }
    const bopOrders = new Set(method.bop.map((op) => op.order));
    for (const line of method.bom) {
      need("item", `${where} bom`, line.component);
      if (line.operation !== undefined && !bopOrders.has(line.operation)) {
        fail(
          `${where} bom "${line.component}": operation ${line.operation} is not a bop order`
        );
      }
    }
    for (const op of method.bop) {
      need("process", `${where} bop order ${op.order}`, op.process);
      if (op.workCenter !== undefined)
        need("workCenter", `${where} bop order ${op.order}`, op.workCenter);
      if (
        op.supplierProcess !== undefined &&
        !supplierProcessKeys.has(op.supplierProcess)
      ) {
        fail(
          `${where} bop order ${op.order}: unknown supplier process key "${op.supplierProcess}" (expected "sp:<supplier>:<process>" from foundation.supplierProcesses)`
        );
      }
      if (op.procedure !== undefined) {
        const name = op.procedure.replace(/^procedure:/, "");
        if (!op.procedure.startsWith("procedure:") || !procedures.has(name)) {
          fail(
            `${where} bop order ${op.order}: unknown procedure key "${op.procedure}" (expected "procedure:<name>" from foundation.procedures)`
          );
        }
      }
      if (op.procedure !== undefined && op.workInstruction !== undefined) {
        fail(
          `${where} bop order ${op.order}: a job copies the procedure, so the workInstruction would never show`
        );
      }
      for (const piece of (op.workInstruction ?? []).flat()) {
        if (typeof piece !== "string") {
          need(
            "item",
            `${where} bop order ${op.order} workInstruction`,
            piece.item
          );
        }
      }
    }
  }
  for (const method of dataset.items.methods)
    methodStepsAndCorrections(ctx, method);
  for (const link of dataset.items.supplierLinks) {
    need("supplier", "items.supplierLinks", link.supplier);
    need("item", "items.supplierLinks", link.item);
  }

  if (!ctx.walkthrough && dataset.items.inspectionPlans.length === 0) {
    fail(
      `items.inspectionPlans: empty — the MES inspection view needs an Inspection operation with a plan`
    );
  }
  const inspectionPlanByKey = new Map<string, InspectionPlanSpec>();
  for (const plan of dataset.items.inspectionPlans) {
    const where = `items.inspectionPlans "${plan.key}"`;
    if (inspectionPlanByKey.has(plan.key)) fail(`${where}: duplicate key`);
    inspectionPlanByKey.set(plan.key, plan);
    if (!makePartIds.has(plan.item)) {
      fail(`${where}: "${plan.item}" is not a make part`);
    }
    if (!(plan.aql > 0)) fail(`${where}: aql must be positive`);
    if (plan.features.length === 0) fail(`${where}: no features`);
  }
  const referencedPlans = new Set<string>();
  for (const method of dataset.items.methods) {
    for (const op of method.bop) {
      const where = `items.methods "${method.readableId}" bop order ${op.order}`;
      const isInspection = op.operationType === "Inspection";
      if (isInspection !== (op.inspectionPlan !== undefined)) {
        fail(
          `${where}: an "Inspection" operation and an inspectionPlan go together — the MES inspection view needs both`
        );
      }
      if (op.inspectionPlan === undefined) continue;
      referencedPlans.add(op.inspectionPlan);
      const plan = inspectionPlanByKey.get(op.inspectionPlan);
      if (!plan) {
        fail(`${where}: unknown inspectionPlan "${op.inspectionPlan}"`);
      } else if (plan.item !== method.readableId) {
        fail(
          `${where}: plan "${plan.key}" inspects "${plan.item}" — the BOP picker lists only the item's own plans`
        );
      }
      if (op.workCenter === undefined) {
        fail(`${where}: an Inspection operation needs a work center`);
      }
    }
  }
  for (const key of inspectionPlanByKey.keys()) {
    if (!referencedPlans.has(key)) {
      fail(`items.inspectionPlans "${key}": no BOP operation uses it`);
    }
  }

  const stockedItems = new Set(
    dataset.inventory.openingStock
      .filter((stock) => stock.qty > 0)
      .map((stock) => stock.item)
  );

  for (const method of dataset.items.methods) {
    for (const op of method.bop) {
      for (const tool of op.tools ?? []) {
        if (!toolIds.has(tool.tool)) {
          fail(
            `items.methods "${method.readableId}" bop order ${op.order}: tool "${tool.tool}" is not an items.tools readableId`
          );
        }
      }
    }
  }

  for (const [bucket, specs] of itemBuckets) {
    for (const spec of specs) {
      const classification = spec.material;
      if (!classification) continue;
      const where = `${bucket} "${spec.readableId}" material`;
      if (spec.type !== "Material") {
        fail(`${where}: taxonomy classification on a non-Material item`);
      }
      if (classification.substance !== undefined) {
        need("substance", where, classification.substance);
      }
      if (classification.form !== undefined)
        need("form", where, classification.form);
      if (classification.materialType !== undefined)
        need("materialType", where, classification.materialType);
      if (classification.grade !== undefined)
        need("grade", where, classification.grade);
      if (classification.finish !== undefined)
        need("finish", where, classification.finish);
      if (classification.dimension !== undefined)
        need("dimension", where, classification.dimension);
    }
  }

  for (const [index, spec] of dataset.items.supersessions.entries()) {
    const where = `items.supersessions[${index}]`;
    need("item", where, spec.predecessor);
    need("item", where, spec.successor);
    if (spec.predecessor === spec.successor) {
      fail(`${where}: predecessor and successor are the same item`);
    }
    if (
      ix.refs.item.has(spec.predecessor) &&
      !stockedItems.has(spec.predecessor)
    ) {
      fail(
        `${where}: predecessor "${spec.predecessor}" has no opening stock, so "Consume First" has nothing to consume`
      );
    }
    for (const method of dataset.items.methods) {
      if (method.bom.some((line) => line.component === spec.successor)) {
        fail(
          `${where}: successor "${spec.successor}" is on the BOM of "${method.readableId}" — the successor must only be reached through the live redirect`
        );
      }
    }
  }

  for (const [index, spec] of dataset.items.customerParts.entries()) {
    const where = `items.customerParts[${index}]`;
    need("item", where, spec.item);
    needCustomer(where, spec.customer);
  }

  for (const [index, spec] of dataset.items.priceOverrides.entries()) {
    const where = `items.priceOverrides[${index}]`;
    need("item", where, spec.item);
    needCustomer(where, spec.customer);
    if (spec.breaks.length === 0) fail(`${where}: no price breaks`);
  }

  const pricingRuleNames = new Set<string>();
  for (const spec of dataset.items.pricingRules) {
    const where = `items.pricingRules "${spec.name}"`;
    if (pricingRuleNames.has(spec.name)) fail(`${where}: duplicate name`);
    pricingRuleNames.add(spec.name);
    if (spec.customer !== undefined) needCustomer(where, spec.customer);
    if (spec.customerType !== undefined)
      need("customerType", where, spec.customerType);
    for (const item of spec.items ?? []) need("item", where, item);
    if (spec.items?.length === 0) fail(`${where}: empty items list`);
    if (spec.amount <= 0) fail(`${where}: amount must be positive`);
    if (spec.amountType === "Percentage" && spec.amount > 100) {
      fail(`${where}: ${spec.amount}% is not a percentage in (0, 100]`);
    }
    if (spec.minQuantity !== undefined && spec.minQuantity <= 0) {
      fail(`${where}: minQuantity must be positive`);
    }
  }
  // The Pricing Rules list shows both rule types and a quantity break.
  for (const ruleType of ctx.walkthrough
    ? []
    : (["Discount", "Markup"] as const)) {
    if (!dataset.items.pricingRules.some((r) => r.ruleType === ruleType)) {
      fail(`items.pricingRules: no ${ruleType} rule`);
    }
  }
  if (
    !ctx.walkthrough &&
    !dataset.items.pricingRules.some((r) => r.minQuantity !== undefined)
  ) {
    fail("items.pricingRules: no quantity-break rule (minQuantity)");
  }
  if (!ctx.walkthrough && dataset.items.pricingRules.length < 3) {
    fail(
      `items.pricingRules: ${dataset.items.pricingRules.length} rules, need ≥ 3`
    );
  }

  // Convention: every dataset showcases one configurable make part.
  if (!dataset.items.configuration) {
    if (!ctx.walkthrough) {
      fail(`items.configuration: missing — every dataset showcases one`);
    }
  } else {
    const cfg = dataset.items.configuration;
    const where = `items.configuration "${cfg.item}"`;
    if (!makePartIds.has(cfg.item)) {
      fail(`${where}: not a makePart readableId`);
    }
    for (const parameter of cfg.parameters) {
      if (
        parameter.dataType === "list" &&
        (parameter.listOptions === undefined ||
          parameter.listOptions.length === 0)
      ) {
        fail(`${where}: list parameter "${parameter.key}" has no listOptions`);
      }
    }
    // Each price must name a value the configurator can produce, or it never
    // applies (configurationSurcharge in sales.utils.ts).
    const parameterByKey = new Map(cfg.parameters.map((p) => [p.key, p]));
    for (const price of cfg.prices ?? []) {
      const priceWhere = `${where} price "${price.key}${price.value === undefined ? "" : `=${price.value}`}"`;
      const parameter = parameterByKey.get(price.key);
      if (!parameter) {
        fail(`${priceWhere}: unknown parameter`);
        continue;
      }
      if (!Number.isFinite(price.amount) || price.amount === 0) {
        fail(`${priceWhere}: amount must be a non-zero number`);
      }
      const valueOk =
        parameter.dataType === "numeric"
          ? price.value === undefined
          : parameter.dataType === "boolean"
            ? price.value === "true"
            : (parameter.listOptions ?? []).includes(price.value ?? "");
      if (!valueOk) {
        fail(
          `${priceWhere}: not a value of ${parameter.dataType} parameter "${parameter.key}"`
        );
      }
    }
  }

  const revisionByItem = new Map(
    itemBuckets.flatMap(([, specs]) =>
      specs.map((spec) => [spec.readableId, spec.revision ?? "0"] as const)
    )
  );
  for (const [index, spec] of dataset.items.revisionLadder.entries()) {
    const where = `items.revisionLadder[${index}]`;
    need("item", where, spec.item);
    const activeRevision = revisionByItem.get(spec.item);
    const rungs = [spec.obsoleteRevision, spec.nextRevision];
    if (new Set(rungs).size !== rungs.length) {
      fail(`${where}: obsolete and next revisions must be distinct`);
    }
    for (const rung of rungs) {
      if (rung === activeRevision) {
        fail(
          `${where}: revision "${rung}" collides with the active revision of "${spec.item}"`
        );
      }
    }
  }
}

function checkOperationSteps(
  fail: (message: string) => void,
  where: string,
  op: BopOperationSpec
): Map<string, MethodStepSpec> {
  const steps = new Map<string, MethodStepSpec>();
  for (const step of op.steps ?? []) {
    const at = `${where} step "${step.name}"`;
    if (steps.has(step.name))
      fail(`${at}: duplicate step name on the operation`);
    steps.set(step.name, step);
    if (step.type === "List" && !step.listValues?.length) {
      fail(`${at}: a List step needs listValues`);
    }
    if (step.type !== "List" && step.listValues !== undefined) {
      fail(`${at}: listValues on a ${step.type} step`);
    }
    const limited = step.minValue !== undefined || step.maxValue !== undefined;
    if (step.type !== "Measurement" && limited) {
      fail(`${at}: minValue / maxValue on a ${step.type} step`);
    }
    if (
      step.minValue !== undefined &&
      step.maxValue !== undefined &&
      step.minValue > step.maxValue
    ) {
      fail(`${at}: minValue is above maxValue`);
    }
  }
  for (const tool of op.tools ?? []) {
    for (const step of tool.steps ?? []) {
      if (!steps.has(step)) {
        fail(
          `${where} tool "${tool.tool}": step "${step}" is not a step of the operation`
        );
      }
    }
  }
  return steps;
}

/**
 * Method steps, the parts, kit parts and tools linked to them, and the
 * corrections their results trigger: each names a step tier 02 can find by
 * name on the operation it names.
 */
export function methodStepsAndCorrections(
  ctx: ValidationCtx,
  method: MakeMethodSpec
): void {
  const { dataset, fail, need } = ctx;
  const where = `items.methods "${method.readableId}"`;
  const stepsByOrder = new Map<number, Map<string, MethodStepSpec>>();
  const first = Math.min(...method.bop.map((op) => op.order));
  for (const op of method.bop) {
    if (op.order === first && op.operationOrder === "With Previous") {
      fail(
        `${where} bop order ${op.order}: the first operation has no operation to run with`
      );
    }
    stepsByOrder.set(
      op.order,
      checkOperationSteps(fail, `${where} bop order ${op.order}`, op)
    );
  }
  const stepOf = (at: string, order: number | undefined, step: string) => {
    if (order === undefined) {
      fail(`${at}: step "${step}" names no operation`);
      return undefined;
    }
    const found = stepsByOrder.get(order)?.get(step);
    if (!found) fail(`${at}: "${step}" is not a step of bop order ${order}`);
    return found;
  };

  for (const line of method.bom) {
    const at = `${where} bom "${line.component}"`;
    for (const step of line.steps ?? []) stepOf(at, line.operation, step);
    if (line.kit && line.steps?.length) {
      fail(`${at}: a kit line reaches its steps through uses, not steps`);
    }
    if (line.uses === undefined) continue;
    if (!line.kit) fail(`${at}: uses on a line that is not a kit`);
    const kitMethod = dataset.items.methods.find(
      (m) => m.readableId === line.component
    );
    const kitParts = new Set(kitMethod?.bom.map((l) => l.component) ?? []);
    for (const use of line.uses) {
      const useAt = `${at} use "${use.item}"`;
      if (!kitParts.has(use.item)) {
        fail(`${useAt}: not a part of the kit "${line.component}"`);
      }
      if (!(use.quantity > 0)) fail(`${useAt}: quantity must be positive`);
      // A kit feeds steps of its own operation or a later one.
      if (
        use.operation !== undefined &&
        line.operation !== undefined &&
        use.operation < line.operation
      ) {
        fail(
          `${useAt}: operation ${use.operation} is before the kit's operation ${line.operation}`
        );
      }
      stepOf(useAt, use.operation ?? line.operation, use.step);
    }
  }

  const bopOrders = new Set(method.bop.map((op) => op.order));
  const triggered = new Set<string>();
  const names = new Set<string>();
  for (const correction of method.corrections ?? []) {
    const at = `${where} correction "${correction.name}"`;
    if (names.has(correction.name)) fail(`${at}: duplicate name on the method`);
    names.add(correction.name);
    if (correction.maxAttempts !== undefined && !(correction.maxAttempts > 0)) {
      fail(`${at}: maxAttempts must be positive`);
    }
    const goesBack = correction.returnTo === "Earlier Operation";
    if (goesBack !== (correction.backTo !== undefined)) {
      fail(
        `${at}: backTo goes with (and only with) returnTo "Earlier Operation"`
      );
    }
    if (correction.backTo !== undefined && !bopOrders.has(correction.backTo)) {
      fail(`${at}: backTo ${correction.backTo} is not a bop order`);
    }
    if (correction.triggers.length === 0) fail(`${at}: no triggers`);
    if (correction.backToStep !== undefined) {
      const operations = new Set(
        correction.backTo === undefined
          ? correction.triggers.map((trigger) => trigger.operation)
          : [correction.backTo]
      );
      const [operation] = operations;
      if (correction.returnTo === "Continue" || operations.size !== 1)
        fail(`${at}: backToStep needs one operation to go back to`);
      else stepOf(at, operation!, correction.backToStep);
    }
    for (const trigger of correction.triggers) {
      const triggerAt = `${at} trigger "${trigger.step}"`;
      if (
        correction.backTo !== undefined &&
        correction.backTo >= trigger.operation
      ) {
        fail(
          `${triggerAt}: backTo ${correction.backTo} is not before the trigger's operation ${trigger.operation}`
        );
      }
      const step = stepOf(triggerAt, trigger.operation, trigger.step);
      // One result suggests one correction (the trigger's unique indexes).
      const result =
        "listValue" in trigger
          ? `${trigger.operation}:${trigger.step}:list:${trigger.listValue}`
          : `${trigger.operation}:${trigger.step}:measure:${trigger.measurementCondition}`;
      if (triggered.has(result)) {
        fail(
          `${triggerAt}: the same result already suggests another correction`
        );
      }
      triggered.add(result);
      if (!step) continue;
      if ("listValue" in trigger) {
        if (step.type !== "List") {
          fail(
            `${triggerAt}: a listValue trigger needs a List step, not ${step.type}`
          );
        } else if (!step.listValues?.includes(trigger.listValue)) {
          fail(
            `${triggerAt}: "${trigger.listValue}" is not one of the step's listValues`
          );
        }
      } else if (step.type !== "Measurement") {
        fail(
          `${triggerAt}: a measurementCondition trigger needs a Measurement step, not ${step.type}`
        );
      } else if (
        trigger.measurementCondition === "Below Minimum"
          ? step.minValue === undefined
          : step.maxValue === undefined
      ) {
        fail(
          `${triggerAt}: "${trigger.measurementCondition}" needs the step's ${trigger.measurementCondition === "Below Minimum" ? "minValue" : "maxValue"}`
        );
      }
    }
    if (correction.operations.length === 0) fail(`${at}: no operations`);
    const orders = new Set<number>();
    for (const op of correction.operations) {
      const opAt = `${at} operation order ${op.order}`;
      if (orders.has(op.order)) fail(`${opAt}: duplicate order`);
      orders.add(op.order);
      need("process", opAt, op.process);
      if (op.workCenter !== undefined) need("workCenter", opAt, op.workCenter);
      for (const tool of op.tools ?? []) {
        if (!ctx.ix.toolIds.has(tool.tool)) {
          fail(`${opAt}: tool "${tool.tool}" is not an items.tools readableId`);
        }
      }
      if (op.inspectionPlan !== undefined || op.procedure !== undefined) {
        fail(
          `${opAt}: a correction's operation takes no inspectionPlan or procedure`
        );
      }
      checkOperationSteps(fail, opAt, op);
    }
  }
}

export function batchProperties(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const trackingByItem = ix.trackingByItem;
  const batchPropertyLabels = new Set<string>();
  for (const property of dataset.items.batchProperties) {
    const where = `items.batchProperties "${property.item}" "${property.label}"`;
    need("item", where, property.item);
    if (trackingByItem.get(property.item) !== "Batch") {
      fail(`${where}: batch property on a non-Batch-tracked item`);
    }
    const key = `${property.item}\u0000${property.label}`;
    if (batchPropertyLabels.has(key)) fail(`${where}: label listed twice`);
    batchPropertyLabels.add(key);
    const isList = property.dataType === "list";
    if (isList !== (property.listOptions !== undefined)) {
      fail(`${where}: listOptions are required exactly for a "list" property`);
    }
    if (isList && (property.listOptions ?? []).length < 2) {
      fail(`${where}: a list property needs ≥ 2 options`);
    }
  }
  for (const [item, tracking] of trackingByItem) {
    if (
      tracking === "Batch" &&
      !dataset.items.batchProperties.some((p) => p.item === item)
    ) {
      fail(
        `items.batchProperties: Batch-tracked "${item}" has no batch property (item › Purchasing tab)`
      );
    }
  }
}

export function openingStock(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const { trackingByItem, isTracked } = ix;
  const trackedShelves = new Map<string, Set<string>>();
  for (const tracked of dataset.inventory.onHandTracked) {
    if (tracked.shelf === undefined) continue;
    const shelves = trackedShelves.get(tracked.item) ?? new Set<string>();
    shelves.add(tracked.shelf);
    trackedShelves.set(tracked.item, shelves);
  }
  for (const stock of dataset.inventory.openingStock) {
    const where = `inventory.openingStock "${stock.item}"`;
    need("item", "inventory.openingStock", stock.item);
    need("shelf", where, stock.shelf);
    // Tier 03 writes an untracked ledger row for any (item, shelf) that no
    // tracked shelf covers, and no lot or serial owns that stock.
    if (
      isTracked(stock.item) &&
      !trackedShelves.get(stock.item)?.has(stock.shelf)
    ) {
      fail(
        `${where}: ${trackingByItem.get(stock.item)}-tracked stock at "${stock.shelf}" has no inventory.onHandTracked entry with that shelf`
      );
    }
  }

  for (const shelfLife of dataset.inventory.shelfLives) {
    const where = `inventory.shelfLives "${shelfLife.item}"`;
    need("item", where, shelfLife.item);
    if (trackingByItem.get(shelfLife.item) !== "Batch") {
      fail(`${where}: shelf life on a non-Batch-tracked item`);
    }
    if (shelfLife.days <= 0) fail(`${where}: days must be positive`);
  }
}

/**
 * A shelf is non-nettable when its own storage type or a parent shelf's is in
 * nonNettableStorageTypes. An unknown name answers false.
 */
function nonNettableShelfTest(f: FoundationData): (name: string) => boolean {
  const shelvesByName = new Map(f.shelves.map((shelf) => [shelf.name, shelf]));
  const nonNettableTypes = new Set(f.nonNettableStorageTypes);
  return (name) => {
    const seen = new Set<string>();
    for (
      let shelf = shelvesByName.get(name);
      shelf && !seen.has(shelf.name);
      shelf = shelf.parent ? shelvesByName.get(shelf.parent) : undefined
    ) {
      seen.add(shelf.name);
      if (nonNettableTypes.has(shelf.storageType)) return true;
    }
    return false;
  };
}

/**
 * Project stock (Projects Phase 2a): the items and shelves resolve, the
 * items are untracked (the tier writes untracked rows), the quantities and
 * costs are positive, and the dates fall in an Open period.
 */
export function projectStock(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  for (const project of dataset.accounting.projects) {
    if (!project.projectStock) continue;
    const where = `accounting.projects "${project.key}" projectStock`;
    const rows = [
      ...project.projectStock.openingStock.map((row) => ({
        ...row,
        kind: "openingStock"
      })),
      ...project.projectStock.transfers.map((row) => ({
        ...row,
        kind: "transfers"
      }))
    ];
    if (rows.length === 0) fail(`${where}: no opening stock or transfer`);
    for (const row of rows) {
      const at = `${where}.${row.kind} "${row.item}"`;
      need("item", at, row.item);
      need("shelf", at, row.shelf);
      if (ix.isTracked(row.item)) fail(`${at}: a tracked item`);
      if (!(row.qty > 0)) fail(`${at}: quantity must be positive`);
      if (row.dateOffset < OPEN_PERIOD_MIN_OFFSET || row.dateOffset > 0) {
        fail(`${at}: dateOffset outside the Open periods`);
      }
    }
    for (const row of project.projectStock.openingStock) {
      if (!(row.unitCost > 0)) {
        fail(`${where}.openingStock "${row.item}": unitCost must be positive`);
      }
    }
  }
}

/** The statuses `openPurchaseOrderLines` reads as open supply. */
const OPEN_SUPPLY_PO_STATUSES = new Set([
  "Planned",
  "To Receive",
  "To Receive and Invoice"
]);

/**
 * Government contracting Phase 5b: every pool account number is a posting
 * account of the chart, names and sequences are unique, and one account is
 * Cost of at most one pool (the unique index the tier would hit).
 */
export function indirectPools(ctx: ValidationCtx): void {
  const { dataset, fail } = ctx;
  const names = new Set<string>();
  const sequences = new Set<number>();
  const costAccounts = new Map<string, string>();
  for (const pool of dataset.accounting.indirectPools) {
    const where = `accounting.indirectPools "${pool.name}"`;
    if (names.has(pool.name)) fail(`${where}: duplicate name`);
    names.add(pool.name);
    if (!Number.isInteger(pool.sequence) || pool.sequence < 1) {
      fail(`${where}: sequence must be a whole number from 1`);
    }
    if (sequences.has(pool.sequence)) {
      fail(`${where}: sequence ${pool.sequence} is taken`);
    }
    sequences.add(pool.sequence);
    if (!(pool.rate >= 0 && pool.rate < 10)) {
      fail(`${where}: rate ${pool.rate} must be a fraction (0.32 is 32 %)`);
    }
    if (
      pool.appliedAccount !== undefined &&
      !ACCOUNT_CLASS_BY_NUMBER.has(pool.appliedAccount)
    ) {
      fail(`${where}: unknown GL account "${pool.appliedAccount}"`);
    }
    if (pool.accounts.length === 0) fail(`${where}: no accounts`);
    const seen = new Set<string>();
    for (const mapping of pool.accounts) {
      if (!ACCOUNT_CLASS_BY_NUMBER.has(mapping.account)) {
        fail(`${where}: unknown GL account "${mapping.account}"`);
      }
      const key = `${mapping.account}:${mapping.role}`;
      if (seen.has(key)) {
        fail(`${where}: ${mapping.account} is listed twice as ${mapping.role}`);
      }
      seen.add(key);
      if (mapping.role !== "Cost") continue;
      const other = costAccounts.get(mapping.account);
      if (other !== undefined) {
        fail(
          `${where}: ${mapping.account} is already a Cost account of "${other}"`
        );
      }
      costAccounts.set(mapping.account, pool.name);
    }
  }
}

/**
 * Planning groups (Projects Phase 3): the members are distinct Released
 * projects; the item is untracked; the received line has a Posted receipt of
 * exactly its Hard pegs; the open line is open supply that covers its Soft
 * pegs; every peg names a member's plan-line material of the item, and no
 * material is pegged beyond its quantity.
 */
export function planningGroups(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const names = new Set<string>();
  for (const group of dataset.accounting.planningGroups ?? []) {
    const where = `accounting.planningGroups "${group.name}"`;
    if (names.has(group.name)) fail(`${where}: duplicate name`);
    names.add(group.name);
    need("item", where, group.item);
    if (ix.isTracked(group.item)) fail(`${where}: a tracked item`);

    const members = new Set<string>();
    for (const member of group.members) {
      const project = dataset.accounting.projects.find(
        (p) => p.key === member.project
      );
      if (!project) fail(`${where}: unknown member "${member.project}"`);
      else if (project.status !== "Released") {
        fail(`${where}: member "${member.project}" is not Released`);
      }
      if (members.has(member.project)) {
        fail(`${where}: member "${member.project}" listed twice`);
      }
      members.add(member.project);
    }
    if (members.size < 2) fail(`${where}: expected at least 2 members`);

    const orderLine = (kind: string, ref: string) => {
      const po = dataset.purchasing.purchaseOrders.find(
        (p) => p.source === "direct" && p.ref === ref
      );
      if (!po || po.source !== "direct") {
        fail(`${where}.${kind}: unknown direct purchase order "${ref}"`);
        return null;
      }
      const lines = po.lines.filter((line) => line.item === group.item);
      if (lines.length !== 1) {
        fail(`${where}.${kind}: "${ref}" needs exactly one ${group.item} line`);
        return null;
      }
      return { po, line: lines[0]! };
    };
    if (group.received.purchaseOrder === group.open.purchaseOrder) {
      fail(`${where}: the received and open lines share one order`);
    }

    const pegged = new Map<string, number>();
    const checkPegs = (kind: string, pegs: ProjectPegSpec[]): number => {
      if (pegs.length === 0) fail(`${where}.${kind}: no pegs`);
      let total = 0;
      for (const peg of pegs) {
        const at = `${where}.${kind} peg ${peg.project}:${peg.element}`;
        if (!members.has(peg.project)) fail(`${at}: not a member`);
        const material = dataset.accounting.projects
          .find((p) => p.key === peg.project)
          ?.elements.find((e) => e.key === peg.element)
          ?.materials?.find((m) => m.item === group.item);
        if (!material) {
          fail(`${at}: no ${group.item} plan-line material`);
        }
        if (!(peg.quantity > 0)) fail(`${at}: quantity must be positive`);
        total += peg.quantity;
        const key = `${peg.project}:${peg.element}`;
        const sum = (pegged.get(key) ?? 0) + peg.quantity;
        pegged.set(key, sum);
        if (material && sum > material.quantity) {
          fail(
            `${at}: pegs ${sum}, beyond the material's ${material.quantity}`
          );
        }
      }
      return total;
    };

    const hard = checkPegs("received", group.received.pegs);
    const received = orderLine("received", group.received.purchaseOrder);
    if (received) {
      const receiptLine = received.po.receipt?.lines.find(
        (line) => line.item === group.item
      );
      if (received.po.receipt?.status !== "Posted" || !receiptLine) {
        fail(`${where}.received: no Posted receipt line of ${group.item}`);
      } else if (receiptLine.receivedQuantity !== hard) {
        fail(
          `${where}.received: received ${receiptLine.receivedQuantity}, but the pegs sum to ${hard}`
        );
      }
    }

    const soft = checkPegs("open", group.open.pegs);
    const open = orderLine("open", group.open.purchaseOrder);
    if (open) {
      if (!OPEN_SUPPLY_PO_STATUSES.has(open.po.status)) {
        fail(`${where}.open: status "${open.po.status}" is not open supply`);
      }
      if (open.po.receipt?.status === "Posted") {
        fail(`${where}.open: the order has a Posted receipt`);
      }
      if (soft > open.line.purchaseQuantity) {
        fail(
          `${where}.open: the pegs sum to ${soft}, beyond the line's ${open.line.purchaseQuantity}`
        );
      }
    }
  }
}

export function trackedStockAndMovements(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const { makePartIds, isTracked } = ix;
  const shelfLifeItems = new Set(
    dataset.inventory.shelfLives.map((sl) => sl.item)
  );
  const trackedEntityQty = new Map<string, number>();
  const trackedStatuses = new Set<string>();
  for (const tracked of dataset.inventory.onHandTracked) {
    need("item", "inventory.onHandTracked", tracked.item);
    if (tracked.shelf !== undefined) {
      // Tier 03 writes the opening ledger per lot at this shelf, so the lots
      // must add up to the (item, shelf) opening stock; a Scrapped lot is
      // written there first, so it must be scrapped from this shelf too.
      const where = `inventory.onHandTracked "${tracked.item}" shelf`;
      need("shelf", where, tracked.shelf);
      for (const entity of tracked.entities) {
        if (entity.scrap && entity.scrap.shelf !== tracked.shelf) {
          fail(
            `${where}: Scrapped "${entity.readableId}" is scrapped from "${entity.scrap.shelf}", not "${tracked.shelf}"`
          );
        }
      }
      // Compared at database precision: 0.1 + 0.2 is not 0.3 in floats.
      const lotSum = round(
        tracked.entities.reduce((sum, e) => sum + e.quantity, 0)
      );
      const opening = round(
        dataset.inventory.openingStock
          .filter((s) => s.item === tracked.item && s.shelf === tracked.shelf)
          .reduce((sum, s) => sum + s.qty, 0)
      );
      if (lotSum !== opening) {
        fail(
          `${where}: entity quantities sum to ${lotSum}, not the openingStock ${opening} at "${tracked.shelf}"`
        );
      }
    }
    for (const entity of tracked.entities) {
      if (trackedEntityQty.has(entity.readableId)) {
        fail(
          `inventory.onHandTracked: duplicate tracked entity readableId "${entity.readableId}"`
        );
      }
      trackedEntityQty.set(entity.readableId, entity.quantity);
      trackedStatuses.add(entity.status ?? "Available");
      if (
        entity.status !== undefined &&
        !["Available", "On Hold", "Rejected", "Scrapped"].includes(
          entity.status
        )
      ) {
        fail(
          `inventory.onHandTracked "${entity.readableId}": unsupported status "${entity.status}"`
        );
      }
      // A Scrapped lot carries the scrap posting (tier 03 scrapLot): its
      // quantity leaves the shelf, so it draws on the net on-hand balance.
      if ((entity.status === "Scrapped") !== (entity.scrap !== undefined)) {
        fail(
          `inventory.onHandTracked "${entity.readableId}": a scrap spec is required on, and only on, a Scrapped lot`
        );
      }
      if (entity.scrap) {
        const where = `inventory.onHandTracked "${entity.readableId}" scrap`;
        need("shelf", where, entity.scrap.shelf);
        if (!SCRAP_REASON_NAMES.has(entity.scrap.reason)) {
          fail(
            `${where}: reason "${entity.scrap.reason}" is not a bootstrap scrap reason`
          );
        }
        if (entity.scrap.dateOffset >= 0) {
          fail(`${where}: dateOffset must be in the past`);
        }
      }
      if (
        entity.expiresOffset !== undefined &&
        !shelfLifeItems.has(tracked.item)
      ) {
        fail(
          `inventory.onHandTracked "${entity.readableId}": expiresOffset on "${tracked.item}", which has no inventory.shelfLives spec`
        );
      }
    }
  }

  ctx.cover({ trackedEntityStatus: trackedStatuses });

  // A kanban may not name a non-nettable shelf, as createKanban refuses.
  const isNonNettableShelf = nonNettableShelfTest(dataset.foundation);

  for (const kanban of dataset.inventory.kanbanItems) {
    const where = `inventory.kanbanItems "${kanban.item}"`;
    need("item", where, kanban.item);
    for (const shelf of [kanban.fromShelf, kanban.toShelf]) {
      if (shelf && isNonNettableShelf(shelf)) {
        fail(`${where}: shelf "${shelf}" is non-nettable`);
      }
    }
    const system = kanban.replenishmentSystem ?? "Buy";
    if (system === "Buy") {
      if (kanban.supplier === undefined) {
        fail(`${where}: Buy kanban has no supplier`);
      } else {
        need("supplier", where, kanban.supplier);
      }
    }
    if (system === "Make" && !makePartIds.has(kanban.item)) {
      fail(`${where}: Make kanban on an item that is not a makePart`);
    }
    if (system === "Transfer") {
      if (!kanban.fromShelf || !kanban.toShelf) {
        fail(`${where}: Transfer kanban needs fromShelf and toShelf`);
      } else {
        need("shelf", where, kanban.fromShelf);
        need("shelf", where, kanban.toShelf);
        if (kanban.fromShelf === kanban.toShelf) {
          fail(`${where}: Transfer kanban's shelves must differ`);
        }
      }
    }
    if (kanban.replenishmentLevel !== undefined) {
      if (system !== "Transfer") {
        fail(`${where}: replenishmentLevel is set on a ${system} kanban`);
      }
      if (
        !Number.isInteger(kanban.replenishmentLevel) ||
        kanban.replenishmentLevel < 0
      ) {
        fail(
          `${where}: replenishmentLevel ${kanban.replenishmentLevel} is not an integer of 0 or more`
        );
      }
    }
  }

  const inventoryKeys = new Set<string>();
  const uniqueKey = (where: string, key: string) => {
    if (inventoryKeys.has(key)) fail(`${where}: duplicate key "${key}"`);
    inventoryKeys.add(key);
  };
  const openingQty = new Map<string, number>();
  for (const stock of dataset.inventory.openingStock) {
    openingQty.set(onHandKey(stock.item, stock.shelf), stock.qty);
  }
  for (const count of dataset.inventory.inventoryCounts) {
    const where = `inventory.inventoryCounts "${count.key}"`;
    uniqueKey(where, count.key);
    if (count.status === "Posted" && count.postedOffset === undefined) {
      fail(`${where}: Posted count has no postedOffset`);
    }
    let variances = 0;
    for (const line of count.lines) {
      need("item", where, line.item);
      need("shelf", where, line.shelf);
      if (count.status !== "Posted") continue;
      // A posted count's snapshot IS the opening balance — the seed has no
      // other movement dated before it (completed transfers are authored
      // later on the timeline), so any other snapshot is variance dishonesty.
      const opening = openingQty.get(onHandKey(line.item, line.shelf)) ?? 0;
      if (line.snapshotQuantity !== opening) {
        fail(
          `${where} line "${line.item}": snapshotQuantity ${line.snapshotQuantity} != opening stock ${opening} at "${line.shelf}"`
        );
      }
      const delta = line.countedQuantity - line.snapshotQuantity;
      if (delta !== 0) {
        variances += 1;
      }
    }
    if (count.status === "Posted" && variances === 0) {
      fail(`${where}: Posted count has no non-zero variance line`);
    }
  }

  for (const transfer of dataset.inventory.stockTransfers) {
    const where = `inventory.stockTransfers "${transfer.key}"`;
    uniqueKey(where, transfer.key);
    for (const shelf of [transfer.fromShelf, transfer.toShelf]) {
      need("shelf", where, shelf);
    }
    if (transfer.fromShelf === transfer.toShelf) {
      fail(`${where}: fromShelf and toShelf must differ`);
    }
    for (const line of transfer.lines) {
      need("item", where, line.item);
      if (line.quantity <= 0) {
        fail(`${where} line "${line.item}": quantity must be positive`);
      }
      if (isTracked(line.item)) {
        fail(
          `${where} line "${line.item}": tracked items need per-entity moves the seed does not model`
        );
      }
    }
  }

  for (const transfer of dataset.inventory.warehouseTransfers) {
    const where = `inventory.warehouseTransfers "${transfer.key}"`;
    uniqueKey(where, transfer.key);
    if (transfer.fromLocation === transfer.toLocation) {
      fail(`${where}: fromLocation and toLocation must differ`);
    }
    if (transfer.status === "Completed" && transfer.fromLocation !== "Plant") {
      fail(
        `${where}: Completed transfer must ship from Plant — the datasets stock no other location`
      );
    }
    for (const line of transfer.lines) {
      need("item", where, line.item);
      if (line.quantity <= 0) {
        fail(`${where} line "${line.item}": quantity must be positive`);
      }
      if (isTracked(line.item)) {
        fail(
          `${where} line "${line.item}": tracked items need per-entity moves the seed does not model`
        );
      }
      if (line.fromShelf !== undefined) need("shelf", where, line.fromShelf);
      if (transfer.status === "Completed" && line.fromShelf === undefined) {
        fail(
          `${where} line "${line.item}": Completed transfer line needs a fromShelf`
        );
      }
    }
  }
}

export function netOnHand(ctx: ValidationCtx): void {
  for (const [key, net] of ctx.ix.onHand) {
    if (net < 0) {
      ctx.fail(
        `inventory: net on-hand for ${key} is ${net} — count variances, completed transfers, posted shipments, completed purchase returns, completed picking lists and completed maintenance dispatches drain more than the opening stock and posted receipts provide`
      );
    }
  }
}

/** Today's warranty states every dataset shows on the asset list. */
const WARRANTY_STATES = ["In warranty", "Labor ended", "Expired"] as const;

/** In Progress and Completed RMAs are fully received (tier 04 posts their receipt). */
function isReceivedReturn(rma: SalesReturnSpec): boolean {
  return rma.status === "In Progress" || rma.status === "Completed";
}

/** A Service or Warranty line is serviced, not restocked. */
function isServiceReturnLine(line: SalesReturnLineSpec): boolean {
  return (
    line.returnType === "Return for Service" ||
    line.returnType === "Return for Warranty"
  );
}

/**
 * The most calendar days `workdaysBack` working days can span (two weekend
 * days per started week, plus a weekend anchor). Only an upper bound: the
 * pure validator has no anchor.
 */
function maxCalendarDaysBack(workdaysBack: number): number {
  return workdaysBack + 2 * round(workdaysBack / 5, 0, RoundingMode.Up) + 2;
}

const DONE_SERVICE_JOB_STATUSES = new Set(["Completed", "Invoiced"]);
/** Seeded dispatch assignments go on these jobs only: work still to schedule. */
const DISPATCHABLE_SERVICE_JOB_STATUSES = new Set([
  "Open",
  "Awaiting Approval",
  "In Progress"
]);

/**
 * Service jobs: each names a seeded asset and bills at the dataset's labor
 * rates (a positive cost and bill rate); an estimate line with no item is a
 * Labor line at the bill rate. A job from an RMA line names
 * a received Service or Warranty line of the asset's unit, with the coverage
 * that return type gives it, and every such line has exactly one job; an In
 * Progress RMA has a job that is not done. Dates follow the job: time on or
 * after opening and in an open period (each entry posts its own balanced
 * journal on its day), completion after the last entry, the invoice after
 * completion. An Invoiced job is Billable and bills something. Only
 * open jobs have dispatch assignments (one per weekday, positive hours), and
 * at least one open job has none, so the grid and its backlog both show rows.
 */
function serviceJobs(ctx: ValidationCtx): void {
  const { dataset, fail, need } = ctx;
  const sales = dataset.sales;
  const services = new Map(
    dataset.items.services.map((item) => [item.readableId, item])
  );
  const rates = sales.serviceLaborRates;
  if (!(rates.cost > 0 && rates.bill > 0)) {
    fail(
      `sales.serviceLaborRates: needs a positive cost and bill rate per hour (cost ${rates.cost}, bill ${rates.bill})`
    );
  }
  const assets = new Map(sales.customerAssets.map((a) => [a.key, a]));
  const returns = new Map(sales.salesReturns.map((r) => [r.key, r]));
  const seen = new Set<string>();
  const statuses = new Set<string>();
  const jobByReturnLine = new Map<string, ServiceJobSpec>();
  let assigned = 0;
  let backlog = 0;

  const checkLine = (where: string, line: ServiceJobLineSpec) => {
    // No item: a Labor estimate line, hours at the job's bill rate.
    const label = line.item ?? "Labor";
    if (line.item === undefined) {
      if (Math.abs(line.unitPrice - rates.bill) > EPSILON) {
        fail(
          `${where} Labor: unit price ${line.unitPrice} is not the bill rate ${rates.bill}`
        );
      }
    } else {
      need("item", where, line.item);
      if (!services.has(line.item)) {
        fail(`${where} "${line.item}": not a Service item`);
      }
    }
    if (line.quantity <= 0)
      fail(`${where} "${label}": quantity must be positive`);
    if (line.unitPrice < 0) fail(`${where} "${label}": negative price`);
  };

  for (const job of sales.serviceJobs) {
    const where = `sales.serviceJobs "${job.key}"`;
    if (seen.has(job.key)) fail(`${where}: duplicate key`);
    seen.add(job.key);
    statuses.add(job.status);
    const done = DONE_SERVICE_JOB_STATUSES.has(job.status);

    const asset = assets.get(job.asset);
    if (!asset) fail(`${where}: unknown customer asset "${job.asset}"`);
    if (
      job.coverage === "Warranty" &&
      asset &&
      !(
        (asset.laborWarrantyEndOffset ?? -1) >= 0 ||
        (asset.partsWarrantyEndOffset ?? -1) >= 0
      )
    ) {
      fail(`${where}: Warranty coverage on an asset whose warranty has ended`);
    }

    const origin = job.salesReturnLine;
    if (origin) {
      if (job.openedWorkdaysBack !== undefined) {
        fail(
          `${where}: a job from an RMA line opens on the receipt day, so it has no openedWorkdaysBack`
        );
      }
      const rma = returns.get(origin.salesReturn);
      const line = rma?.lines[origin.line - 1];
      if (!rma || !line) {
        fail(
          `${where}: unknown sales return line ${origin.salesReturn} ${origin.line}`
        );
      } else {
        const lineKey = `${origin.salesReturn}:${origin.line}`;
        if (jobByReturnLine.has(lineKey)) {
          fail(`${where}: RMA line ${lineKey} already has a job`);
        }
        jobByReturnLine.set(lineKey, job);
        if (!isServiceReturnLine(line)) {
          fail(
            `${where}: RMA line ${lineKey} is not a Service or Warranty line`
          );
        } else if (
          job.coverage !==
          (line.returnType === "Return for Warranty" ? "Warranty" : "Billable")
        ) {
          fail(
            `${where}: a ${line.returnType} line's job starts ${line.returnType === "Return for Warranty" ? "Warranty" : "Billable"}`
          );
        }
        if (!isReceivedReturn(rma)) {
          fail(
            `${where}: RMA "${rma.key}" is ${rma.status}; the receipt creates the job`
          );
        }
        if (line.asset !== job.asset) {
          fail(
            `${where}: RMA line ${lineKey} returns asset "${line.asset ?? ""}", not "${job.asset}"`
          );
        }
      }
    } else if (job.openedWorkdaysBack === undefined) {
      fail(`${where}: needs openedWorkdaysBack`);
    }

    const opened = job.openedWorkdaysBack;
    for (const entry of job.time) {
      if (!(entry.hours > 0)) fail(`${where} time: hours must be positive`);
      if (entry.workdaysBack < 0) fail(`${where} time: in the future`);
      if (opened !== undefined && entry.workdaysBack > opened) {
        fail(
          `${where} time: ${entry.workdaysBack} working days back, before the job opened`
        );
      }
      // post-service-job post-time: each closed entry posts on its day.
      if (maxCalendarDaysBack(entry.workdaysBack) > -OPEN_PERIOD_MIN_OFFSET) {
        fail(
          `${where} time: ${entry.workdaysBack} working days back, its journal needs an Open period`
        );
      }
      const journal = serviceJobTimeJournal({
        serviceJobReadableId: job.key,
        coverage: job.coverage,
        unitCost: rates.cost,
        hours: entry.hours
      });
      const net = round(journal.lines.reduce((sum, l) => sum + l.amount, 0));
      if (Math.abs(net) > EPSILON) {
        fail(`${where} time: its journal does not balance (net ${net})`);
      }
      if (entry.clock) {
        const start = secondsOfDay(entry.clock.start);
        const end = secondsOfDay(entry.clock.end);
        if (start === null || end === null || end <= start) {
          fail(
            `${where} time: clock ${entry.clock.start}–${entry.clock.end} is not a forward "HH:MM:SS" span`
          );
        } else if (Math.abs((end - start) / 3600 - entry.hours) > EPSILON) {
          fail(
            `${where} time: ${entry.hours} hours, but the clock spans ${(end - start) / 3600}`
          );
        }
      }
    }

    const estimate = job.estimate;
    if (estimate) {
      for (const line of estimate.lines) checkLine(`${where} estimate`, line);
      if (estimate.lines.length === 0) fail(`${where}: an estimate has lines`);
      if (job.coverage !== "Billable")
        fail(`${where}: only a Billable job has an estimate`);
      const sent = estimate.sentWorkdaysBack;
      const responded = estimate.respondedWorkdaysBack;
      if ((estimate.status === "Draft") !== (sent === undefined)) {
        fail(
          `${where}: sentWorkdaysBack is set exactly when the estimate is past Draft`
        );
      }
      const answered =
        estimate.status === "Accepted" || estimate.status === "Declined";
      if (answered !== (responded !== undefined)) {
        fail(
          `${where}: respondedWorkdaysBack is set exactly when the estimate is Accepted or Declined`
        );
      }
      if (sent !== undefined && responded !== undefined && responded > sent) {
        fail(`${where}: the customer responds before the estimate is sent`);
      }
    }
    if (job.status === "Awaiting Approval" && estimate?.status !== "Sent") {
      fail(`${where}: an Awaiting Approval job has a Sent estimate`);
    }
    for (const charge of job.charges) checkLine(`${where} charge`, charge);

    const completed = job.completedWorkdaysBack;
    if (done !== (completed !== undefined)) {
      fail(
        `${where}: completedWorkdaysBack is set exactly when the job is Completed or Invoiced`
      );
    }
    if (completed !== undefined) {
      if (job.time.some((entry) => entry.workdaysBack < completed)) {
        fail(`${where}: time is logged after the job completed`);
      }
    }
    const invoiced = job.invoiceWorkdaysBack;
    if ((job.status === "Invoiced") !== (invoiced !== undefined)) {
      fail(
        `${where}: invoiceWorkdaysBack is set exactly when the job is Invoiced`
      );
    }
    if (job.status === "Invoiced") {
      if (job.coverage !== "Billable")
        fail(`${where}: only a Billable job is invoiced`);
      if (
        invoiced !== undefined &&
        completed !== undefined &&
        invoiced > completed
      ) {
        fail(`${where}: invoiced before it completed`);
      }
      const bills =
        job.time.some((entry) => entry.billable ?? true) ||
        job.charges.some((charge) => charge.billable ?? true);
      if (!bills) fail(`${where}: an Invoiced job bills time or a charge`);
    }

    // The dispatch grid: assignments of open jobs, one per day
    // (serviceJobAssignment_unique: job, employee, date — the employee is
    // always the applying user).
    const assignments = job.assignments ?? [];
    if (assignments.length > 0) {
      assigned += assignments.length;
      if (!DISPATCHABLE_SERVICE_JOB_STATUSES.has(job.status)) {
        fail(`${where}: a ${job.status} job is not on the dispatch grid`);
      }
    } else if (DISPATCHABLE_SERVICE_JOB_STATUSES.has(job.status)) {
      backlog += 1;
    }
    const days = new Set<number>();
    for (const assignment of assignments) {
      if (
        !Number.isInteger(assignment.weekday) ||
        assignment.weekday < 0 ||
        assignment.weekday > 4
      ) {
        fail(
          `${where} assignment: weekday ${assignment.weekday} is not Monday (0) to Friday (4)`
        );
      }
      if (days.has(assignment.weekday)) {
        fail(
          `${where} assignment: two on weekday ${assignment.weekday} for the same employee`
        );
      }
      days.add(assignment.weekday);
      if (!(assignment.plannedHours > 0)) {
        fail(`${where} assignment: planned hours must be positive`);
      }
    }
  }

  if (assigned === 0) {
    fail("sales.serviceJobs: no assignments, so the dispatch grid is empty");
  }
  if (backlog === 0) {
    fail(
      "sales.serviceJobs: every open job is assigned, so the dispatch backlog is empty"
    );
  }

  for (const rma of sales.salesReturns) {
    if (!isReceivedReturn(rma)) continue;
    let open = false;
    for (const [index, line] of rma.lines.entries()) {
      if (!isServiceReturnLine(line)) continue;
      const job = jobByReturnLine.get(`${rma.key}:${index + 1}`);
      if (!job) {
        fail(
          `sales.salesReturns "${rma.key}" line ${index + 1}: the receipt creates a service job, and none names it`
        );
      } else if (!DONE_SERVICE_JOB_STATUSES.has(job.status)) {
        open = true;
      }
    }
    if (rma.status === "In Progress" && !open) {
      fail(
        `sales.salesReturns "${rma.key}": In Progress needs a Service or Warranty line whose job is not done`
      );
    }
  }

  checkCoverage(fail, { serviceJob: statuses });
}

/** Rental agreements and their fleet units, by activation's own rules (ERP
 *  `sales.service.ts`): fleet units only, one live line per unit, rate above 0. */
export function rentals(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need, needCustomer } = ctx;
  const fleet = new Map(
    dataset.accounting.fixedAssets
      .filter((asset) => asset.fleet !== undefined)
      .map((asset) => [asset.key, asset])
  );
  const serials = new Set(
    dataset.sales.customerAssets.map((a) => `${a.item}|${a.serial}`)
  );
  for (const asset of fleet.values()) {
    const where = `accounting.fixedAssets "${asset.key}"`;
    const unit = asset.fleet!;
    need("item", where, unit.item);
    if (ix.trackingByItem.get(unit.item) !== "Serial") {
      fail(`${where}: fleet item "${unit.item}" is not serial-tracked`);
    }
    const serialKey = `${unit.item}|${unit.serial}`;
    if (serials.has(serialKey)) fail(`${where}: duplicate serial`);
    serials.add(serialKey);
    if (asset.className !== "Rental Fleet") {
      fail(`${where}: a fleet unit is in the "Rental Fleet" class`);
    }
    if (asset.status !== "Active") {
      fail(`${where}: a fleet unit to rent is Active`);
    }
  }

  const contactsOf = new Map<string, Set<string>>();
  for (const cc of dataset.foundation.customerContacts) {
    const names = contactsOf.get(cc.customer) ?? new Set<string>();
    names.add(cc.lastName);
    contactsOf.set(cc.customer, names);
  }
  const statuses = new Set<string>();
  const rentedUnits = new Set<string>();
  for (const spec of dataset.sales.rentalAgreements) {
    const where = `sales.rentalAgreements "${spec.key}"`;
    statuses.add(spec.status);
    needCustomer(where, spec.customer);
    const names = contactsOf.get(spec.customer) ?? new Set<string>();
    const others = (spec.contacts ?? []).map((c) => c.contact);
    for (const name of [spec.primaryContact, ...others]) {
      if (!names.has(name)) {
        fail(`${where}: "${name}" is no contact of "${spec.customer}"`);
      }
    }
    if (others.includes(spec.primaryContact)) {
      fail(`${where}: the primary contact is also in contacts`);
    }
    if (new Set(others).size !== others.length) {
      fail(`${where}: a contact is listed twice`);
    }
    if (spec.endOffset !== undefined && spec.endOffset <= spec.startOffset) {
      fail(`${where}: endOffset is not after startOffset`);
    }
    if (spec.lines.length === 0) fail(`${where}: no lines`);
    for (const line of spec.lines) {
      const lineWhere = `${where} line "${line.fixedAsset}"`;
      if (!fleet.has(line.fixedAsset)) {
        fail(`${lineWhere}: not a fleet unit (a fixed asset with fleet)`);
      }
      if (rentedUnits.has(line.fixedAsset)) {
        fail(`${lineWhere}: the unit is on another live line`);
      }
      rentedUnits.add(line.fixedAsset);
      if (line.rate <= 0) fail(`${lineWhere}: rate must be above 0`);
      if (line.fairValue <= 0 || line.economicLifeMonths <= 0) {
        fail(`${lineWhere}: fairValue and economicLifeMonths must be above 0`);
      }
      if (line.deliveredOffset !== undefined) {
        if (spec.status !== "Active") {
          fail(`${lineWhere}: only an Active agreement delivers a unit`);
        }
        if (
          line.deliveredOffset < spec.startOffset ||
          line.deliveredOffset > 0
        ) {
          fail(`${lineWhere}: delivered before the start or in the future`);
        }
      }
    }
    for (const charge of spec.charges ?? []) {
      if (charge.line < 1 || charge.line > spec.lines.length) {
        fail(
          `${where}: a charge names line ${charge.line}, which does not exist`
        );
      }
      if (charge.amount <= 0) fail(`${where}: a charge amount must be above 0`);
    }
  }
  for (const status of ["Draft", "Active"]) {
    if (!statuses.has(status)) {
      fail(`sales.rentalAgreements: no "${status}" agreement`);
    }
  }
}

/**
 * Field service: the assets are serials of serial-tracked items at customers
 * with a contact, with a warranty that ends after the ship date and the three
 * warranty states on the anchor day; a contract's project has a unique
 * identifier and name.
 */
export function fieldService(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need, needCustomer } = ctx;
  const sales = dataset.sales;

  const assetKeys = new Set<string>();
  const serials = new Set<string>();
  const warrantyStates = new Set<string>();
  for (const asset of sales.customerAssets) {
    const where = `sales.customerAssets "${asset.key}"`;
    if (assetKeys.has(asset.key)) fail(`${where}: duplicate key`);
    assetKeys.add(asset.key);
    const serialKey = `${asset.item}|${asset.serial}`;
    if (serials.has(serialKey)) fail(`${where}: duplicate serial`);
    serials.add(serialKey);
    need("item", where, asset.item);
    if (ix.trackingByItem.get(asset.item) !== "Serial") {
      fail(`${where}: item "${asset.item}" is not serial-tracked`);
    }
    needCustomer(where, asset.customer);
    for (const end of [
      asset.laborWarrantyEndOffset,
      asset.partsWarrantyEndOffset
    ]) {
      if (end !== null && end < asset.shippedOffset) {
        fail(`${where}: a warranty ends before the ship date`);
      }
    }
    warrantyStates.add(
      asset.laborWarrantyEndOffset !== null && asset.laborWarrantyEndOffset >= 0
        ? "In warranty"
        : asset.partsWarrantyEndOffset !== null &&
            asset.partsWarrantyEndOffset >= 0
          ? "Labor ended"
          : "Expired"
    );
  }
  for (const state of WARRANTY_STATES) {
    if (!warrantyStates.has(state)) {
      fail(`sales.customerAssets: no asset whose warranty is "${state}" today`);
    }
  }

  // A contract's project is seeded beside the dataset's projects: its name
  // and identifier share their uniqueness.
  const projectIdentifiers = new Set(
    dataset.accounting.projects.map((project) => project.identifier)
  );
  const projectNames = new Set(
    dataset.accounting.projects.map((project) => project.name)
  );
  for (const contract of sales.contracts) {
    if (!contract.project) continue;
    const where = `sales.contracts "${contract.key}" project`;
    const { identifier } = contract.project;
    if (!/^[A-Z][A-Z0-9]{1,5}$/.test(identifier)) {
      fail(`${where}: identifier "${identifier}" is not 2–6 capitals`);
    }
    if (projectIdentifiers.has(identifier)) {
      fail(`${where}: duplicate identifier "${identifier}"`);
    }
    projectIdentifiers.add(identifier);
    if (projectNames.has(contract.name)) {
      fail(`${where}: duplicate project name "${contract.name}"`);
    }
    projectNames.add(contract.name);
  }

  serviceJobs(ctx);
}

export function sales(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need, needCustomer } = ctx;
  const f = dataset.foundation;
  const { isTracked } = ix;

  const seenStatuses = {
    salesRfq: new Set<string>(),
    quote: new Set<string>(),
    quoteLine: new Set<string>(),
    salesOrder: new Set<string>(),
    shipment: new Set<string>(),
    salesInvoice: new Set<string>(),
    salesReturn: new Set<string>()
  };
  const noQuoteReasons = new Set(f.noQuoteReasons);

  const checkOpportunity = (
    where: string,
    spec: SalesOpportunitySpec
  ): void => {
    needCustomer(where, spec.customer);
    if (spec.rfq) {
      seenStatuses.salesRfq.add(spec.rfq.status);
      if (
        spec.rfq.noQuoteReason !== undefined &&
        !noQuoteReasons.has(spec.rfq.noQuoteReason)
      ) {
        fail(
          `${where} rfq: noQuoteReason "${spec.rfq.noQuoteReason}" is not in foundation.noQuoteReasons`
        );
      }
      for (const line of spec.rfq.lines)
        need("item", `${where} rfq`, line.item);
    }
    if (spec.quote) {
      seenStatuses.quote.add(spec.quote.status);
      for (const line of spec.quote.lines) {
        need("item", `${where} quote`, line.item);
        seenStatuses.quoteLine.add(line.status);
        // A "No Quote" line was declined — it never got priced, so it is the
        // one line status allowed to carry no breaks.
        if (line.priceBreaks.length === 0 && line.status !== "No Quote") {
          fail(`${where} quote line "${line.ref}": no price breaks`);
        }
      }
    }
    if (spec.order) {
      seenStatuses.salesOrder.add(spec.order.status);
      for (const line of spec.order.lines) {
        need("item", `${where} order`, line.item);
        if (
          line.promisedDateOffset !== undefined &&
          (line.promisedDateOffset < 0 ||
            line.promisedDateOffset >= HORIZON_DAYS)
        ) {
          fail(
            `${where} order line "${line.ref}": promisedDateOffset ${line.promisedDateOffset} outside the ${HORIZON_DAYS}-day planning horizon`
          );
        }
      }
    }
    if (spec.shipment) {
      if (!spec.order) fail(`${where}: shipment without an order`);
      seenStatuses.shipment.add(spec.shipment.status);
      const posted = spec.shipment.status === "Posted";
      if (posted && spec.shipment.postedOffset === undefined) {
        fail(`${where} shipment: Posted shipment has no postedOffset`);
      }
      if (
        posted &&
        spec.order &&
        spec.shipment.postedOffset !== undefined &&
        spec.shipment.postedOffset < spec.order.orderDateOffset
      ) {
        fail(
          `${where} shipment: postedOffset ${spec.shipment.postedOffset} is before the order's orderDateOffset ${spec.order.orderDateOffset}`
        );
      }
      const orderItems = new Set(spec.order?.lines.map((l) => l.item) ?? []);
      for (const line of spec.shipment.lines) {
        need("item", `${where} shipment`, line.item);
        if (spec.order && !orderItems.has(line.item)) {
          fail(
            `${where} shipment: item "${line.item}" is not a line on the opportunity's order`
          );
        }
        if (line.shippedQuantity > line.orderQuantity) {
          fail(
            `${where} shipment: shippedQuantity ${line.shippedQuantity} exceeds orderQuantity ${line.orderQuantity} for "${line.item}"`
          );
        }
        if (line.fromShelf !== undefined)
          need("shelf", `${where} shipment`, line.fromShelf);
        if (posted && line.shippedQuantity > 0) {
          if (line.fromShelf === undefined) {
            fail(
              `${where} shipment: Posted line "${line.item}" needs a fromShelf`
            );
          } else if (isTracked(line.item)) {
            fail(
              `${where} shipment: tracked item "${line.item}" needs per-entity shipping the seed does not model`
            );
          }
        }
      }
    }
    if (spec.invoice) {
      if (!spec.order) fail(`${where}: invoice without an order`);
      seenStatuses.salesInvoice.add(spec.invoice.status);
      if (
        spec.order &&
        spec.invoice.dateIssuedOffset < spec.order.orderDateOffset
      ) {
        fail(
          `${where} invoice "${spec.invoice.ref}": dateIssuedOffset ${spec.invoice.dateIssuedOffset} is before the order's orderDateOffset ${spec.order.orderDateOffset}`
        );
      }
      const orderItems = new Set(spec.order?.lines.map((l) => l.item) ?? []);
      for (const line of spec.invoice.lines) {
        need("item", `${where} invoice`, line.item);
        if (spec.order && !orderItems.has(line.item)) {
          fail(
            `${where} invoice: item "${line.item}" is not a line on the opportunity's order`
          );
        }
      }
      const lineTotal = spec.invoice.lines.reduce(
        (sum, line) => sum + line.quantity * line.unitPrice,
        0
      );
      if (Math.abs(lineTotal - spec.invoice.subtotal) > 0.01) {
        fail(
          `${where} invoice "${spec.invoice.ref}": subtotal ${spec.invoice.subtotal} does not equal its lines' total ${lineTotal}`
        );
      }
    }
  };

  for (const [index, spec] of dataset.sales.opportunities.entries()) {
    checkOpportunity(`sales.opportunities[${index}]`, spec);
  }
  for (const spec of dataset.sales.statusOrders) {
    const where = `sales.statusOrders "${spec.key}"`;
    needCustomer(where, spec.customer);
    need("item", where, spec.item);
    seenStatuses.salesOrder.add(spec.status);
  }
  for (const [index, spec] of dataset.sales.releasedOrders.entries()) {
    checkOpportunity(`sales.releasedOrders[${index}]`, spec);
  }

  const { documentRefs } = ix;
  for (const [rmaIndex, rma] of dataset.sales.salesReturns.entries()) {
    const where = `sales.salesReturns "${rma.key}"`;
    needCustomer(where, rma.customer);
    seenStatuses.salesReturn.add(rma.status);
    if (!RETURN_REASON_NAMES.has(rma.returnReason)) {
      fail(
        `${where}: returnReason "${rma.returnReason}" is not a bootstrap return reason`
      );
    }
    if (
      rma.salesOrder !== undefined &&
      !documentRefs.has(
        rma.salesOrder,
        documentRefs.seenBy.salesReturns[rmaIndex]!
      )
    ) {
      fail(`${where}: unknown sales order ref "${rma.salesOrder}"`);
    }
    if (rma.lines.length === 0) fail(`${where}: no lines`);
    const received = isReceivedReturn(rma);
    for (const line of rma.lines) {
      need("item", where, line.item);
      if (line.quantity <= 0) {
        fail(`${where} line "${line.item}": quantity must be positive`);
      }
      if (line.toShelf !== undefined) need("shelf", where, line.toShelf);
      if (isServiceReturnLine(line)) {
        // salesReturnOrderLine_service_quantity_check; the unit enters no
        // stock (receipt-service-return.ts), so it has no shelf.
        if (line.quantity !== 1) {
          fail(
            `${where} line "${line.item}": a ${line.returnType} line holds one unit`
          );
        }
        if (line.toShelf !== undefined) {
          fail(
            `${where} line "${line.item}": a ${line.returnType} line enters no stock, so it has no toShelf`
          );
        }
        const asset = dataset.sales.customerAssets.find(
          (a) => a.key === line.asset
        );
        if (!asset) {
          fail(
            `${where} line "${line.item}": unknown customer asset "${line.asset ?? ""}"`
          );
        } else {
          if (asset.item !== line.item) {
            fail(
              `${where} line "${line.item}": asset "${asset.key}" is a ${asset.item}`
            );
          }
          if (asset.customer !== rma.customer) {
            fail(
              `${where} line "${line.item}": asset "${asset.key}" belongs to "${asset.customer}"`
            );
          }
        }
        // The seed never ships a serviced unit back, which completing the
        // line needs.
        if (rma.status === "Completed") {
          fail(
            `${where} line "${line.item}": a Completed return's ${line.returnType} line needs a ship-back the seed does not model`
          );
        }
        continue;
      }
      if (line.asset !== undefined) {
        fail(
          `${where} line "${line.item}": only a Service or Warranty line names an asset`
        );
      }
      // A return that is not received writes only its lines, so a tracked
      // item is fine there; receiving one needs per-entity rows.
      if (received && isTracked(line.item)) {
        fail(
          `${where} line "${line.item}": tracked items need per-entity returns the seed does not model`
        );
      }
      if (received && line.toShelf === undefined) {
        fail(
          `${where} line "${line.item}": a received return line needs a toShelf`
        );
      }
    }
  }

  const serviceItems = new Set(
    dataset.items.services.map((spec) => spec.readableId)
  );
  for (const contract of dataset.sales.contracts) {
    const where = `sales.contracts "${contract.key}"`;
    needCustomer(where, contract.customer);
    if (contract.lines.length === 0) fail(`${where}: no lines`);
    for (const line of contract.lines) {
      need("item", where, line.item);
      if (!serviceItems.has(line.item)) {
        fail(`${where} line "${line.item}": not a Service item`);
      }
      if (
        (line.revenueType === "Recurring") !==
        (line.rateUnit !== undefined)
      ) {
        fail(
          `${where} line "${line.item}": a Recurring line needs a rateUnit and a One-time line has none`
        );
      }
      if (line.startOffset < contract.startOffset) {
        fail(`${where} line "${line.item}": starts before the contract`);
      }
    }
  }

  checkCoverage(fail, seenStatuses);
}

/** Sales/purchasing dashboards' "Assigned to me" needs a few of each. */
const MIN_ASSIGNED_OPEN_DOCUMENTS = 2;
const MIN_CUSTOMER_PORTALS = 2;
/** The KPI charts' default window; quotes created in it keep them from being one spike. */
const KPI_WINDOW_DAYS = 30;

// The dashboards' own "open" status lists (sales+/_index.tsx, purchasing+/_index.tsx).
const OPEN_QUOTE_STATUSES = new Set(["Draft", "Sent", "Partial"]);
const OPEN_SALES_RFQ_STATUSES = new Set(["Draft", "Ready for Quote"]);
const OPEN_SALES_ORDER_STATUSES = new Set([
  "Draft",
  "Needs Approval",
  "Confirmed",
  "In Progress",
  "To Ship and Invoice",
  "To Ship",
  "To Invoice"
]);
const OPEN_PURCHASE_ORDER_STATUSES = new Set([
  "Planned",
  "Draft",
  "To Review",
  "Needs Approval",
  "To Receive",
  "To Receive and Invoice",
  "To Invoice"
]);
const OPEN_PURCHASING_RFQ_STATUSES = new Set(["Draft", "Requested"]);
const OPEN_SUPPLIER_QUOTE_STATUSES = new Set(["Draft", "Active"]);
const CURRENCY_CODE = /^[A-Z]{3}$/;

function checkBankAccount(
  where: string,
  spec: BankAccountSpec,
  fail: (message: string) => void
): void {
  // Visibly fake: a real-looking number in a demo is a credential-shaped leak.
  if (!spec.accountNumber.startsWith("DEMO-")) {
    fail(`${where}: accountNumber must start with "DEMO-"`);
  }
  if (spec.bankCode !== undefined && !spec.bankCode.startsWith("DEMO-")) {
    fail(`${where}: bankCode must start with "DEMO-"`);
  }
  if (spec.swiftBic !== undefined && !spec.swiftBic.startsWith("DEMO")) {
    fail(`${where}: swiftBic must start with "DEMO"`);
  }
  if (!COUNTRY_CODE.test(spec.countryCode)) {
    fail(`${where}: countryCode "${spec.countryCode}" is not ISO alpha-2`);
  }
  if (!CURRENCY_CODE.test(spec.currencyCode)) {
    fail(`${where}: currencyCode "${spec.currencyCode}" is not ISO 4217`);
  }
}

export function commercial(ctx: ValidationCtx): void {
  const { dataset, fail, need, needCustomer } = ctx;
  const f = dataset.foundation;
  const cfg = dataset.items.configuration;
  // A missing configuration is reported by the items rule.
  if (!cfg) return;
  const cfgWhere = `items.configuration "${cfg.item}"`;
  const method = dataset.items.methods.find((m) => m.readableId === cfg.item);
  const parameterByKey = new Map(cfg.parameters.map((p) => [p.key, p]));
  if (cfg.rules.length === 0) {
    fail(`${cfgWhere}: no rules — the configurator would change nothing`);
  }
  if (!method) fail(`${cfgWhere}: the configurable item has no method`);
  const ruleTargets = new Set<string>();
  for (const rule of cfg.rules) {
    const target =
      "component" in rule.target
        ? `component ${rule.target.component}`
        : `operation ${rule.target.operation}`;
    const where = `${cfgWhere} rule ${rule.field}:${target}`;
    if (ruleTargets.has(`${rule.field}:${target}`)) {
      fail(`${where}: duplicate rule`);
    }
    ruleTargets.add(`${rule.field}:${target}`);
    if ("component" in rule.target) {
      const component = rule.target.component;
      if (method && !method.bom.some((line) => line.component === component)) {
        fail(`${where}: "${component}" is not on the item's BOM`);
      }
      if (rule.field !== "quantity" && rule.field !== "methodType") {
        fail(`${where}: a BOM line takes quantity or methodType rules`);
      }
    } else {
      const position = rule.target.operation;
      if (method && (position < 1 || position > method.bop.length)) {
        fail(`${where}: the BOP has ${method.bop.length} operations`);
      }
      if (rule.field === "quantity" || rule.field === "methodType") {
        fail(`${where}: an operation takes time rules`);
      }
    }
    if (!/\breturn\b/.test(rule.code)) {
      fail(`${where}: code never returns a value`);
    }
    for (const match of rule.code.matchAll(/params\.(\w+)/g)) {
      if (!parameterByKey.has(match[1] ?? "")) {
        fail(`${where}: code reads unknown parameter "${match[1]}"`);
      }
    }
  }

  // Tier 04 copies the method as authored — the seed cannot run rule code the
  // way get-method does — so a configured line must pick parameter values
  // whose rule results equal the method's own numbers, or the quote's BoM/BoP
  // would disagree with its configuration.
  const checkConfiguredDefaults = (
    where: string,
    configuration: Record<string, string | number | boolean>
  ) => {
    if (!method) return;
    for (const rule of cfg.rules) {
      let expected: number | undefined;
      if ("component" in rule.target) {
        const component = rule.target.component;
        const bomLine = method.bom.find((l) => l.component === component);
        expected = rule.field === "quantity" ? bomLine?.quantity : undefined;
      } else {
        const op = method.bop[rule.target.operation - 1];
        expected =
          rule.field === "laborTime"
            ? (op?.laborTime ?? 0)
            : rule.field === "setupTime"
              ? (op?.setupTime ?? 0)
              : rule.field === "machineTime"
                ? (op?.machineTime ?? 0)
                : undefined;
      }
      if (expected === undefined) continue;
      let actual: unknown;
      try {
        // Authored rule bodies from this repository, evaluated like the
        // configurator's own preview does.
        actual = new Function("params", rule.code)(configuration);
      } catch (error) {
        fail(`${where}: rule ${rule.field} throws: ${String(error)}`);
        continue;
      }
      if (actual !== expected) {
        fail(
          `${where}: rule ${rule.field} yields ${String(actual)} but the copied method has ${expected} — pick values that keep the method's defaults`
        );
      }
    }
  };

  let configuredLines = 0;
  let recentQuotes = 0;
  const assigned = {
    quote: 0,
    salesRfq: 0,
    salesOrder: 0,
    purchaseOrder: 0,
    purchasingRfq: 0,
    supplierQuote: 0
  };
  const checkAssignee = (
    where: string,
    assignee: "self" | undefined,
    status: string,
    open: Set<string>,
    kind: keyof typeof assigned
  ) => {
    if (assignee === undefined) return;
    if (!open.has(status)) {
      fail(
        `${where}: assignee on a ${status} document — only open work is assigned`
      );
    } else {
      assigned[kind] += 1;
    }
  };
  for (const spec of [
    ...dataset.sales.opportunities,
    ...dataset.sales.releasedOrders
  ]) {
    const where = `sales "${spec.ref}"`;
    if (spec.rfq) {
      checkAssignee(
        `${where} rfq`,
        spec.rfq.assignee,
        spec.rfq.status,
        OPEN_SALES_RFQ_STATUSES,
        "salesRfq"
      );
    }
    if (spec.order) {
      checkAssignee(
        `${where} order`,
        spec.order.assignee,
        spec.order.status,
        OPEN_SALES_ORDER_STATUSES,
        "salesOrder"
      );
    }
    const quote = spec.quote;
    if (!quote) continue;
    const quoteWhere = `${where} quote "${quote.ref}"`;
    checkAssignee(
      quoteWhere,
      quote.assignee,
      quote.status,
      OPEN_QUOTE_STATUSES,
      "quote"
    );
    if (quote.createdOffset === undefined) {
      fail(
        `${quoteWhere}: no createdOffset — every quote would share the seed's timestamp`
      );
    } else {
      const created = quote.createdOffset;
      if (created > 0) fail(`${quoteWhere}: createdOffset is in the future`);
      if (created >= -KPI_WINDOW_DAYS) recentQuotes += 1;
      if (spec.rfq && created < spec.rfq.rfqDateOffset) {
        fail(`${quoteWhere}: created before its RFQ`);
      }
      if (spec.order && created > spec.order.orderDateOffset) {
        fail(`${quoteWhere}: created after its order`);
      }
      if (
        quote.expirationOffset !== undefined &&
        quote.expirationOffset <= created
      ) {
        fail(`${quoteWhere}: expires before it was created`);
      }
    }
    for (const line of quote.lines) {
      if (!line.configuration) continue;
      configuredLines += 1;
      const lineWhere = `${quoteWhere} line "${line.ref}"`;
      checkConfiguredDefaults(lineWhere, line.configuration);
      if (line.item !== cfg.item) {
        fail(
          `${lineWhere}: configured, but "${line.item}" is not configurable`
        );
      }
      for (const key of Object.keys(line.configuration)) {
        if (!parameterByKey.has(key)) {
          fail(`${lineWhere}: unknown configuration parameter "${key}"`);
        }
      }
      for (const parameter of cfg.parameters) {
        const value = line.configuration[parameter.key];
        const ok =
          parameter.dataType === "numeric"
            ? typeof value === "number"
            : parameter.dataType === "boolean"
              ? typeof value === "boolean"
              : typeof value === "string" &&
                (parameter.listOptions ?? []).includes(value);
        if (!ok) {
          fail(
            `${lineWhere}: "${parameter.key}" is not a valid ${parameter.dataType} value`
          );
        }
      }
    }
  }
  if (configuredLines === 0) {
    fail(
      "sales: no configured quote line — the configurator never shows a result"
    );
  }
  if (recentQuotes < 2) {
    fail(
      `sales: ${recentQuotes} quote(s) created in the last ${KPI_WINDOW_DAYS} days, need ≥ 2 for the KPI chart`
    );
  }

  const p = dataset.purchasing;
  if (p.rfqHeader) {
    checkAssignee(
      `purchasing.rfqHeader "${p.rfqHeader.ref}"`,
      p.rfqHeader.assignee,
      p.rfqHeader.status,
      OPEN_PURCHASING_RFQ_STATUSES,
      "purchasingRfq"
    );
  }
  // Tier 05 assigns every Draft lifecycle RFQ to the applying user.
  assigned.purchasingRfq += p.lifecycleRfqs.filter(
    (rfq) => rfq.status === "Draft"
  ).length;
  for (const quote of p.rfqQuotes) {
    checkAssignee(
      `purchasing.rfqQuotes "${quote.key}"`,
      quote.assignee,
      quote.status ?? "Active",
      OPEN_SUPPLIER_QUOTE_STATUSES,
      "supplierQuote"
    );
  }
  for (const quote of p.standaloneSupplierQuotes) {
    checkAssignee(
      `purchasing.standaloneSupplierQuotes "${quote.key}"`,
      quote.assignee,
      quote.status,
      OPEN_SUPPLIER_QUOTE_STATUSES,
      "supplierQuote"
    );
  }
  for (const [index, po] of p.purchaseOrders.entries()) {
    if (po.source !== "direct") continue;
    checkAssignee(
      `purchasing.purchaseOrders[${index}]`,
      po.assignee,
      po.status,
      OPEN_PURCHASE_ORDER_STATUSES,
      "purchaseOrder"
    );
  }
  for (const [kind, count] of Object.entries(assigned)) {
    if (count < MIN_ASSIGNED_OPEN_DOCUMENTS) {
      fail(
        `assignees: ${count} open ${kind}(s) assigned to the applying user, need ≥ ${MIN_ASSIGNED_OPEN_DOCUMENTS}`
      );
    }
  }

  const portals = dataset.sales.customerPortals;
  if (portals.length < MIN_CUSTOMER_PORTALS) {
    fail(
      `sales.customerPortals: ${portals.length}, need ≥ ${MIN_CUSTOMER_PORTALS}`
    );
  }
  if (new Set(portals).size !== portals.length) {
    // externalLink is unique on (documentId, documentType).
    fail("sales.customerPortals: a customer can have only one portal");
  }
  for (const customer of portals) {
    needCustomer("sales.customerPortals", customer);
  }
  const primaryParties = new Set<string>();
  for (const spec of dataset.sales.customerBankAccounts) {
    const where = `sales.customerBankAccounts "${spec.name}"`;
    needCustomer(where, spec.customer);
    checkBankAccount(where, spec, fail);
    if (spec.isPrimary) {
      if (primaryParties.has(`c:${spec.customer}`)) {
        fail(`${where}: "${spec.customer}" already has a primary account`);
      }
      primaryParties.add(`c:${spec.customer}`);
    }
  }
  for (const spec of p.supplierBankAccounts) {
    const where = `purchasing.supplierBankAccounts "${spec.name}"`;
    need("supplier", where, spec.supplier);
    checkBankAccount(where, spec, fail);
    if (spec.isPrimary) {
      if (primaryParties.has(`s:${spec.supplier}`)) {
        fail(`${where}: "${spec.supplier}" already has a primary account`);
      }
      primaryParties.add(`s:${spec.supplier}`);
    }
  }
  if (dataset.sales.customerBankAccounts.length === 0) {
    fail("sales.customerBankAccounts: must not be empty");
  }
  if (p.supplierBankAccounts.length === 0) {
    fail("purchasing.supplierBankAccounts: must not be empty");
  }

  const poFloors = p.approvalRules.flatMap((rule) =>
    rule.documentType === "purchaseOrder" ? [rule.lowerBoundAmount] : []
  );
  const supplierFloors = p.approvalRules.flatMap((rule) =>
    rule.documentType === "supplier" ? [rule.lowerBoundAmount] : []
  );
  const methodRuleItems = new Set<string>();
  if (poFloors.length < 2) {
    fail(
      "purchasing.approvalRules: need ≥ 2 purchaseOrder tiers — the rules screen shows a ladder"
    );
  }
  if (new Set(poFloors).size !== poFloors.length) {
    fail("purchasing.approvalRules: two purchaseOrder tiers share a floor");
  }
  // Supplier requests carry no amount, so only a 0-floor rule ever matches them.
  if (!supplierFloors.includes(0)) {
    fail("purchasing.approvalRules: no supplier rule with lowerBoundAmount 0");
  }
  for (const rule of p.approvalRules) {
    if (rule.documentType === "methodChangeRequest") {
      // One rule per item: approvalRule_methodChange_item_key.
      if (methodRuleItems.has(rule.item)) {
        fail(
          `purchasing.approvalRules: two methodChangeRequest rules cover "${rule.item}"`
        );
      }
      methodRuleItems.add(rule.item);
      if (!dataset.items.methods.some((m) => m.readableId === rule.item)) {
        fail(
          `purchasing.approvalRules: "${rule.item}" is not a made part with a method`
        );
      }
      continue;
    }
    if (rule.lowerBoundAmount < 0) {
      fail(`purchasing.approvalRules: negative floor ${rule.lowerBoundAmount}`);
    }
    if (rule.documentType === "supplier" && rule.lowerBoundAmount !== 0) {
      fail(
        "purchasing.approvalRules: a supplier rule is amount-less (floor 0)"
      );
    }
  }
  const lowestPoFloor = poFloors.length > 0 ? Math.min(...poFloors) : 0;
  const needsApproval = new Map<
    string,
    { total: number; orderDateOffset: number; foreign: boolean }
  >();
  for (const po of p.purchaseOrders) {
    if (po.source !== "direct" || po.status !== "Needs Approval") continue;
    if (po.ref === undefined) {
      fail(
        `purchasing: Needs Approval order "${po.log}" has no ref for its approval request`
      );
      continue;
    }
    needsApproval.set(po.ref, {
      total: po.lines.reduce(
        (sum, line) => sum + line.purchaseQuantity * line.supplierUnitPrice,
        0
      ),
      orderDateOffset: po.orderDateOffset,
      foreign: po.currencyCode !== undefined
    });
  }
  const pendingSuppliers = new Set(
    f.suppliers.filter((s) => s.status === "Pending").map((s) => s.name)
  );
  const requested = new Set<string>();
  const requestTypes = new Set<string>();
  for (const request of p.approvalRequests) {
    if (request.requestedOffset > 0) {
      fail("purchasing.approvalRequests: requestedOffset is in the future");
    }
    if ("purchaseOrder" in request) {
      requestTypes.add("purchaseOrder");
      const where = `purchasing.approvalRequests "${request.purchaseOrder}"`;
      const po = needsApproval.get(request.purchaseOrder);
      if (!po) {
        fail(`${where}: not a Needs Approval purchase order`);
        continue;
      }
      if (requested.has(request.purchaseOrder)) {
        fail(`${where}: a document has one Pending request`);
      }
      requested.add(request.purchaseOrder);
      if (request.requestedOffset < po.orderDateOffset) {
        fail(`${where}: requested before the order was placed`);
      }
      if (po.foreign) {
        fail(`${where}: the request amount is in base currency — keep it USD`);
      }
      if (po.total < lowestPoFloor) {
        fail(
          `${where}: order total ${po.total} is below the lowest approval tier ${lowestPoFloor}, so finalize would not have asked for approval`
        );
      }
    } else if ("methodChange" in request) {
      requestTypes.add("methodChangeRequest");
      methodChangeRequest(
        ctx,
        request.methodChange,
        methodRuleItems,
        requested
      );
    } else if ("methodRelease" in request) {
      requestTypes.add("methodRelease");
      methodReleaseRequest(
        ctx,
        request.methodRelease,
        methodRuleItems,
        requested
      );
    } else {
      requestTypes.add("supplier");
      const where = `purchasing.approvalRequests "${request.supplier}"`;
      if (!pendingSuppliers.has(request.supplier)) {
        fail(`${where}: not a Pending supplier`);
      }
      if (requested.has(request.supplier)) {
        fail(`${where}: a document has one Pending request`);
      }
      requested.add(request.supplier);
    }
  }
  for (const ref of needsApproval.keys()) {
    if (!requested.has(ref)) {
      fail(`purchasing: Needs Approval order "${ref}" has no approval request`);
    }
  }
  for (const name of pendingSuppliers) {
    if (!requested.has(name)) {
      fail(`purchasing: Pending supplier "${name}" has no approval request`);
    }
  }
  checkCoverage(fail, { approvalRequestType: requestTypes });
}

// The request must open where "Submit for approval" would: at an operation
// that exists, with a real change.
function methodChangeRequest(
  ctx: ValidationCtx,
  spec: MethodChangeRequestSpec,
  ruleItems: Set<string>,
  requested: Set<string>
): void {
  const { dataset, fail } = ctx;
  const where = `purchasing.approvalRequests methodChange "${spec.item}"`;
  methodRequestItem(ctx, where, spec.item, ruleItems, requested);
  if (spec.message.trim() === "") fail(`${where}: message is empty`);
  const operations = dataset.items.methods
    .find((m) => m.readableId === spec.item)
    ?.bop.filter((op) => op.order === spec.operation);
  if (operations?.length !== 1) {
    fail(`${where}: no single bop operation with order ${spec.operation}`);
  } else if (operations[0]?.description === spec.description) {
    fail(`${where}: the description is unchanged`);
  }
}

// The request must open where "Request release" would, with a note.
function methodReleaseRequest(
  ctx: ValidationCtx,
  spec: MethodReleaseRequestSpec,
  ruleItems: Set<string>,
  requested: Set<string>
): void {
  const where = `purchasing.approvalRequests methodRelease "${spec.item}"`;
  methodRequestItem(ctx, where, spec.item, ruleItems, requested);
  if (spec.note.trim() === "") ctx.fail(`${where}: note is empty`);
}

// Both requests need the Draft make method of a part a rule covers. An item
// has one: a version with an open change request is not released.
function methodRequestItem(
  { dataset, fail }: ValidationCtx,
  where: string,
  item: string,
  ruleItems: Set<string>,
  requested: Set<string>
): void {
  if (!ruleItems.has(item)) {
    fail(`${where}: no methodChangeRequest rule covers the item`);
  }
  if (requested.has(`method:${item}`)) {
    fail(`${where}: one request per item`);
  }
  requested.add(`method:${item}`);
  // A change notice versions or releases its items' methods itself.
  const noticed = dataset.changeOrders.changeOrders.some((co) =>
    co.affectedItems.some((affected) => affected.item === item)
  );
  if (noticed) fail(`${where}: the item is a change notice's affected item`);
  if (!dataset.items.methods.some((m) => m.readableId === item)) {
    fail(`${where}: the item has no make method`);
  }
}

export function returnOrders(ctx: ValidationCtx): void {
  const { dataset, fail } = ctx;
  const p = dataset.purchasing;
  const checkCredit = (
    where: string,
    ret: {
      status: string;
      dateOffset: number;
      lines: { quantity: number }[];
      credit?: ReturnCreditSpec;
    }
  ): boolean => {
    const credit = ret.credit;
    if (!credit) return false;
    // Issue Credit caps each line at what was received / shipped.
    if (ret.status !== "Completed") {
      fail(`${where}: credit on a ${ret.status} return — nothing received yet`);
    }
    if (credit.dateOffset < ret.dateOffset || credit.dateOffset > 0) {
      fail(
        `${where}: credit dateOffset ${credit.dateOffset} outside [${ret.dateOffset}, 0]`
      );
    }
    if (
      credit.status === "Posted" &&
      credit.dateOffset < OPEN_PERIOD_MIN_OFFSET
    ) {
      fail(`${where}: a Posted credit must fall in an open period`);
    }
    if (credit.lines.length === 0) fail(`${where}: credit has no lines`);
    const seen = new Set<number>();
    for (const line of credit.lines) {
      const returnLine = ret.lines[line.line - 1];
      if (!returnLine) {
        fail(`${where}: credit names line ${line.line}, which does not exist`);
        continue;
      }
      if (seen.has(line.line))
        fail(`${where}: line ${line.line} credited twice`);
      seen.add(line.line);
      if (line.quantity <= 0 || line.quantity > returnLine.quantity) {
        fail(
          `${where}: line ${line.line} credits ${line.quantity} of ${returnLine.quantity}`
        );
      }
    }
    return true;
  };
  let salesCredits = 0;
  for (const rma of dataset.sales.salesReturns) {
    if (checkCredit(`sales.salesReturns "${rma.key}"`, rma)) salesCredits += 1;
  }
  let purchaseCredits = 0;
  for (const ret of p.purchaseReturns) {
    if (checkCredit(`purchasing.purchaseReturns "${ret.key}"`, ret)) {
      purchaseCredits += 1;
    }
  }
  if (salesCredits === 0) {
    fail("sales.salesReturns: no credited RMA — its Credits tab is empty");
  }
  if (purchaseCredits === 0) {
    fail(
      "purchasing.purchaseReturns: no credited return — its Credits tab is empty"
    );
  }

  const rmaByKey = new Map(dataset.sales.salesReturns.map((r) => [r.key, r]));
  const returnByKey = new Map(p.purchaseReturns.map((r) => [r.key, r]));
  let salesIssues = 0;
  let purchaseIssues = 0;
  for (const ncr of dataset.quality.nonConformances) {
    const where = `quality.nonConformances "${ncr.ref}"`;
    if (ncr.salesReturnLine) {
      salesIssues += 1;
      const { salesReturn, line } = ncr.salesReturnLine;
      const rma = rmaByKey.get(salesReturn);
      if (!rma) {
        fail(`${where}: unknown sales return "${salesReturn}"`);
      } else {
        if (!rma.lines[line - 1]) {
          fail(`${where}: sales return "${salesReturn}" has no line ${line}`);
        }
        if (ncr.customer !== rma.customer) {
          fail(
            `${where}: sales return "${salesReturn}" belongs to "${rma.customer}", not the NCR's customer`
          );
        }
      }
    }
    if (ncr.purchaseReturnLine) {
      purchaseIssues += 1;
      const { purchaseReturn, line, quantity } = ncr.purchaseReturnLine;
      const ret = returnByKey.get(purchaseReturn);
      if (!ret) {
        fail(`${where}: unknown purchase return "${purchaseReturn}"`);
        continue;
      }
      const returnLine = ret.lines[line - 1];
      if (!returnLine) {
        fail(
          `${where}: purchase return "${purchaseReturn}" has no line ${line}`
        );
        continue;
      }
      if (ncr.supplier !== ret.supplier) {
        fail(
          `${where}: purchase return "${purchaseReturn}" goes to "${ret.supplier}", not the NCR's supplier`
        );
      }
      if (quantity <= 0 || quantity > returnLine.quantity) {
        fail(
          `${where}: covers ${quantity} of the return line's ${returnLine.quantity}`
        );
      }
      const ncrItems = new Set([
        ...(ncr.items ?? []).map((i) => i.item),
        ...(ncr.purchaseOrderLine ? [ncr.purchaseOrderLine.item] : [])
      ]);
      if (ncrItems.size > 0 && !ncrItems.has(returnLine.item)) {
        fail(
          `${where}: return line item "${returnLine.item}" is not an item of the issue`
        );
      }
      // closeIssue refuses while a linked return is still open.
      if (ncr.status === "Closed" && ret.status !== "Completed") {
        fail(`${where}: Closed, but its linked return is still ${ret.status}`);
      }
      if (ret.dateOffset < ncr.openDateOffset) {
        fail(`${where}: linked return predates the issue`);
      }
    }
  }
  if (salesIssues === 0) {
    fail("quality: no NCR linked to an RMA line — the RMA Issues tab is empty");
  }
  if (purchaseIssues === 0) {
    fail(
      "quality: no NCR linked to a supplier-return line — its Issues tab is empty"
    );
  }
}

export function purchasing(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const f = dataset.foundation;
  const { trackingByItem, isTracked } = ix;
  const suppliers = ix.refs.supplier;

  const p = dataset.purchasing;
  const breakCount = p.rfqQuantityBreaks.length;
  const rfqItems = new Set(p.rfqLines.map((line) => line.item));
  for (const line of p.rfqLines) need("item", "purchasing.rfqLines", line.item);

  const seenPurchasing = {
    purchaseOrder: new Set<string>(),
    receipt: new Set<string>(),
    purchaseInvoice: new Set<string>(),
    purchaseReturn: new Set<string>(),
    supplierQuote: new Set<string>(),
    purchasingRfq: new Set<string>(p.rfqHeader ? [p.rfqHeader.status] : [])
  };
  const { activeSuppliers, suppliersWithContacts } = ix;
  const needActiveSupplier = (where: string, name: string) => {
    need("supplier", where, name);
    if (suppliers.has(name) && !activeSuppliers.has(name)) {
      fail(`${where}: supplier "${name}" is not Active`);
    }
  };
  const supplierProcessSuppliers = new Set(
    f.supplierProcesses.map((sp) => sp.supplier)
  );
  const eurSuppliers = new Set(
    f.suppliers.filter((s) => s.currencyCode === "EUR").map((s) => s.name)
  );

  const quoteKeys = new Set<string>();
  for (const quote of p.rfqQuotes) {
    const where = `purchasing.rfqQuotes "${quote.key}"`;
    quoteKeys.add(quote.key);
    needActiveSupplier(where, quote.supplier);
    if (
      suppliers.has(quote.supplier) &&
      !suppliersWithContacts.has(quote.supplier)
    ) {
      fail(
        `${where}: supplier "${quote.supplier}" has no supplierContact, which the quote row requires`
      );
    }
    seenPurchasing.supplierQuote.add(quote.status ?? "Active");
    for (const line of quote.lines) {
      need("item", where, line.item);
      if (!rfqItems.has(line.item)) {
        fail(`${where}: item "${line.item}" is not an rfqLine item`);
      }
      if (line.breaks.length !== breakCount) {
        fail(
          `${where} item "${line.item}": ${line.breaks.length} price breaks but rfqQuantityBreaks has ${breakCount}`
        );
      }
    }
  }
  if (!quoteKeys.has(p.rfqWinningQuote)) {
    fail(
      `purchasing.rfqWinningQuote "${p.rfqWinningQuote}" is not an rfqQuotes key`
    );
  }
  if (!p.rfqQuantityBreaks.includes(p.rfqOrderQuantity)) {
    fail(
      `purchasing.rfqOrderQuantity ${p.rfqOrderQuantity} is not one of rfqQuantityBreaks [${p.rfqQuantityBreaks.join(", ")}]`
    );
  }
  const winningQuote = p.rfqQuotes.find((q) => q.key === p.rfqWinningQuote);
  if (winningQuote && (winningQuote.status ?? "Active") !== "Active") {
    fail(
      `purchasing.rfqWinningQuote "${p.rfqWinningQuote}": the winning quote must stay Active`
    );
  }

  for (const rfq of p.lifecycleRfqs) {
    const where = `purchasing.lifecycleRfqs "${rfq.ref}"`;
    seenPurchasing.purchasingRfq.add(rfq.status);
    if (rfq.lines.length === 0) fail(`${where}: has no lines`);
    for (const line of rfq.lines) need("item", where, line.item);
    if (new Set(rfq.lines.map((line) => line.item)).size !== rfq.lines.length) {
      fail(`${where}: an item appears on two lines`);
    }
    if (
      rfq.quantities.length === 0 ||
      rfq.quantities.some(
        (qty, index) =>
          qty <= 0 || (index > 0 && qty <= rfq.quantities[index - 1]!)
      )
    ) {
      fail(`${where}: quantities must be positive and strictly ascending`);
    }
    if (rfq.suppliers.length === 0) fail(`${where}: has no suppliers`);
    if (new Set(rfq.suppliers).size !== rfq.suppliers.length) {
      fail(`${where}: a supplier is listed twice`);
    }
    for (const supplier of rfq.suppliers) needActiveSupplier(where, supplier);
    if (rfq.rfqDateOffset > 0) fail(`${where}: rfqDateOffset is in the future`);
    if (rfq.expirationOffset <= rfq.rfqDateOffset) {
      fail(`${where}: expires on or before its RFQ date`);
    }
  }

  for (const quote of p.standaloneSupplierQuotes) {
    const where = `purchasing.standaloneSupplierQuotes "${quote.key}"`;
    needActiveSupplier(where, quote.supplier);
    if (
      suppliers.has(quote.supplier) &&
      !suppliersWithContacts.has(quote.supplier)
    ) {
      fail(
        `${where}: supplier "${quote.supplier}" has no supplierContact, which the quote row requires`
      );
    }
    seenPurchasing.supplierQuote.add(quote.status);
    if (quote.status === "Expired" && quote.expirationOffset >= 0) {
      fail(
        `${where}: Expired quote's expirationOffset ${quote.expirationOffset} is not in the past`
      );
    }
    if (quote.lines.length === 0) fail(`${where}: no lines`);
    for (const line of quote.lines) {
      need("item", where, line.item);
      if (line.prices.length === 0) {
        fail(`${where} line "${line.item}": no prices`);
      }
    }
  }

  let eurPoCount = 0;
  let ospPoCount = 0;
  for (const [index, po] of p.purchaseOrders.entries()) {
    const where = `purchasing.purchaseOrders[${index}]`;
    seenPurchasing.purchaseOrder.add(po.status);
    if (po.source !== "direct") continue;

    needActiveSupplier(where, po.supplier);
    const poItems = new Set(po.lines.map((line) => line.item));
    for (const line of po.lines) need("item", where, line.item);

    if (po.purchaseOrderType === "Outside Processing") {
      ospPoCount += 1;
      if (!supplierProcessSuppliers.has(po.supplier)) {
        fail(
          `${where}: Outside Processing order on "${po.supplier}", which has no foundation.supplierProcesses entry`
        );
      }
    }

    // FX discipline: EUR belongs to exactly one childless, unpaid order on
    // the EUR supplier; everything else stays in base currency.
    if (po.currencyCode !== undefined && po.currencyCode !== "USD") {
      if (po.currencyCode !== "EUR") {
        fail(`${where}: unsupported currencyCode "${po.currencyCode}"`);
      } else {
        eurPoCount += 1;
        if (!eurSuppliers.has(po.supplier)) {
          fail(
            `${where}: EUR order on "${po.supplier}", which is not the EUR supplier`
          );
        }
        if (po.exchangeRate === undefined) {
          fail(`${where}: EUR order has no exchangeRate`);
        }
        if (po.receipt || po.invoice) {
          fail(
            `${where}: the EUR order must stay childless — receipts and invoices are settled in base currency by design`
          );
        }
        if (po.status !== "To Invoice" && po.status !== "Draft") {
          fail(
            `${where}: the EUR order must be unpaid ("To Invoice" or "Draft"), got "${po.status}"`
          );
        }
      }
    }

    if (po.receipt) {
      seenPurchasing.receipt.add(po.receipt.status);
      const posted = po.receipt.status === "Posted";
      if (posted && po.receipt.postedOffset === undefined) {
        fail(`${where} receipt: Posted receipt has no postedOffset`);
      }
      if (
        posted &&
        po.receipt.postedOffset !== undefined &&
        po.receipt.postedOffset < po.orderDateOffset
      ) {
        fail(
          `${where} receipt: postedOffset ${po.receipt.postedOffset} is before the order's orderDateOffset ${po.orderDateOffset}`
        );
      }
      for (const [lineIndex, line] of po.receipt.lines.entries()) {
        need("item", `${where} receipt`, line.item);
        if (!poItems.has(line.item)) {
          fail(`${where} receipt: item "${line.item}" is not a PO line`);
        }
        if (line.receivedQuantity > line.orderQuantity) {
          fail(
            `${where} receipt: receivedQuantity ${line.receivedQuantity} exceeds orderQuantity ${line.orderQuantity} for "${line.item}"`
          );
        }
        if (line.toShelf !== undefined)
          need("shelf", `${where} receipt`, line.toShelf);
        const tracking = trackingByItem.get(line.item);
        if (line.lotNumber !== undefined && tracking !== "Batch") {
          fail(
            `${where} receipt: lotNumber on "${line.item}", which is not Batch-tracked`
          );
        }
        if (line.requiresSerialTracking && tracking !== "Serial") {
          fail(
            `${where} receipt: requiresSerialTracking on "${line.item}", which is not Serial-tracked`
          );
        }
        if (line.units !== undefined) {
          if (!posted || !(line.receivedQuantity > 0)) {
            fail(
              `${where} receipt: units on "${line.item}", which is not a Posted line with a receivedQuantity`
            );
          }
          if (line.lotNumber !== undefined) {
            fail(
              `${where} receipt: "${line.item}" has both a lotNumber and units`
            );
          }
          if (line.units.length === 0) {
            fail(`${where} receipt: "${line.item}" has an empty units list`);
          }
          for (const unit of line.units) {
            if (!(unit.quantity > 0)) {
              fail(
                `${where} receipt: unit "${unit.readableId}" quantity must be positive`
              );
            }
            if (tracking === "Serial" && unit.quantity !== 1) {
              fail(
                `${where} receipt: serial unit "${unit.readableId}" has quantity ${unit.quantity}, not 1`
              );
            }
          }
          const unitSum = round(
            line.units.reduce((sum, unit) => sum + unit.quantity, 0)
          );
          if (unitSum !== round(line.receivedQuantity)) {
            fail(
              `${where} receipt: units of "${line.item}" sum to ${unitSum}, not the receivedQuantity ${line.receivedQuantity}`
            );
          }
        }
        if (posted && line.receivedQuantity > 0) {
          if (line.toShelf === undefined) {
            fail(
              `${where} receipt: Posted line "${line.item}" needs a toShelf`
            );
          }
          const minted = ix.lots.mintedReceiptLines.has(
            receiptLineKey(index, lineIndex)
          );
          const ids =
            line.units?.map((unit) => unit.readableId).join(", ") ??
            line.lotNumber;
          if (tracking === "Serial") {
            if (!line.requiresSerialTracking || line.units === undefined) {
              fail(
                `${where} receipt: Posted serial line "${line.item}" needs requiresSerialTracking and units`
              );
            } else if (!minted) {
              fail(
                `${where} receipt: units "${ids}" collide with each other or another tracked entity readableId`
              );
            }
          } else if (tracking === "Batch") {
            if (
              !line.requiresBatchTracking ||
              (line.lotNumber === undefined && line.units === undefined)
            ) {
              fail(
                `${where} receipt: Posted batch line "${line.item}" needs requiresBatchTracking and a lotNumber or units`
              );
            } else if (!minted) {
              fail(
                `${where} receipt: lot "${ids}" collides with another tracked entity readableId`
              );
            }
          } else if (line.units !== undefined) {
            fail(
              `${where} receipt: units on "${line.item}", which is not Batch- or Serial-tracked`
            );
          }
        }
      }
    }

    if (po.invoice) {
      seenPurchasing.purchaseInvoice.add(po.invoice.status);
      if (po.invoice.dateIssuedOffset < po.orderDateOffset) {
        fail(
          `${where} invoice "${po.invoice.ref}": dateIssuedOffset ${po.invoice.dateIssuedOffset} is before the order's orderDateOffset ${po.orderDateOffset}`
        );
      }
      if (
        po.receipt?.postedOffset !== undefined &&
        po.invoice.dateIssuedOffset < po.receipt.postedOffset
      ) {
        fail(
          `${where} invoice "${po.invoice.ref}": dateIssuedOffset ${po.invoice.dateIssuedOffset} is before the receipt's postedOffset ${po.receipt.postedOffset}`
        );
      }
      for (const line of po.invoice.lines) {
        need("item", `${where} invoice`, line.item);
        if (!poItems.has(line.item)) {
          fail(`${where} invoice: item "${line.item}" is not a PO line`);
        }
      }
      const lineTotal = po.invoice.lines.reduce(
        (sum, line) => sum + line.quantity * line.supplierUnitPrice,
        0
      );
      if (Math.abs(lineTotal - po.invoice.subtotal) > 0.01) {
        fail(
          `${where} invoice "${po.invoice.ref}": subtotal ${po.invoice.subtotal} does not equal its lines' total ${lineTotal}`
        );
      }
    }
  }
  if (ospPoCount === 0) {
    fail(
      `purchasing.purchaseOrders: no "Outside Processing" order — every dataset showcases one`
    );
  }
  if (eurPoCount !== 1) {
    fail(
      `purchasing.purchaseOrders: expected exactly 1 EUR order (the FX showcase), found ${eurPoCount}`
    );
  }

  for (const ret of p.purchaseReturns) {
    const where = `purchasing.purchaseReturns "${ret.key}"`;
    needActiveSupplier(where, ret.supplier);
    seenPurchasing.purchaseReturn.add(ret.status);
    if (ret.lines.length === 0) fail(`${where}: no lines`);
    for (const line of ret.lines) {
      need("item", where, line.item);
      if (line.quantity <= 0) {
        fail(`${where} line "${line.item}": quantity must be positive`);
      }
      if (isTracked(line.item)) {
        fail(
          `${where} line "${line.item}": tracked items need per-entity returns the seed does not model`
        );
      }
      if (line.fromShelf !== undefined) need("shelf", where, line.fromShelf);
      if (ret.status === "Completed") {
        if (line.fromShelf === undefined) {
          fail(
            `${where} line "${line.item}": Completed return line needs a fromShelf`
          );
        }
      }
    }
  }

  checkCoverage(fail, seenPurchasing);
}

/** Open jobs are due inside this window, so Priorities' week and month show them. */
const OPEN_JOB_DUE_WINDOW = { min: -3, max: 21 } as const;
const RELEASED_JOB_STATUSES = new Set([
  "Ready",
  "In Progress",
  "Paused",
  "Completed",
  "Closed",
  "Cancelled"
]);

/**
 * The lots and serials in stock at seed time that a rework job can take: every
 * onHandTracked entity with a shelf and every unit a Posted receipt line mints,
 * less those a genealogy or production record consumes.
 */
function reworkableStock(
  dataset: Dataset
): Map<string, { item: string; quantity: number; available: boolean }> {
  const stock = new Map<
    string,
    { item: string; quantity: number; available: boolean }
  >();
  for (const tracked of dataset.inventory.onHandTracked) {
    if (!tracked.shelf) continue;
    for (const entity of tracked.entities) {
      stock.set(entity.readableId, {
        item: tracked.item,
        quantity: entity.quantity,
        available: (entity.status ?? "Available") === "Available"
      });
    }
  }
  for (const po of dataset.purchasing.purchaseOrders) {
    if (po.source !== "direct" || po.receipt?.status !== "Posted") continue;
    for (const line of po.receipt.lines) {
      if (!(line.receivedQuantity > 0) || line.toShelf === undefined) continue;
      const minted =
        line.units ??
        (line.lotNumber === undefined
          ? []
          : [{ readableId: line.lotNumber, quantity: line.receivedQuantity }]);
      for (const unit of minted) {
        stock.set(unit.readableId, {
          item: line.item,
          quantity: unit.quantity,
          available: true
        });
      }
    }
  }
  for (const input of [
    ...dataset.production.genealogyInputs,
    ...dataset.production.productionRecordInputs
  ]) {
    stock.delete(input.readableId);
  }
  return stock;
}

export function jobs(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need, needCustomer } = ctx;
  const { orderDateByRef } = ix;
  const { rootOpCountOf, rootOpsOf } = ix.bom;
  const checkJobTimeline = (where: string, job: JobSpec) => {
    const released = job.releasedDateOffset;
    const completed = job.completedDateOffset;
    if (RELEASED_JOB_STATUSES.has(job.status) && released === undefined) {
      fail(`${where}: a ${job.status} job has no releasedDateOffset`);
    }
    if (!RELEASED_JOB_STATUSES.has(job.status) && released !== undefined) {
      fail(`${where}: a ${job.status} job has not been released`);
    }
    const finished = job.status === "Completed" || job.status === "Closed";
    if (finished !== (completed !== undefined)) {
      fail(
        `${where}: completedDateOffset belongs on (and only on) Completed / Closed jobs`
      );
    }
    if (released !== undefined && released > 0) {
      fail(`${where}: releasedDateOffset ${released} is in the future`);
    }
    if (completed !== undefined && completed > 0) {
      fail(`${where}: completedDateOffset ${completed} is in the future`);
    }
    if (
      released !== undefined &&
      completed !== undefined &&
      completed < released
    ) {
      fail(
        `${where}: completedDateOffset ${completed} is before releasedDateOffset ${released}`
      );
    }
    const ordered =
      job.salesOrder === undefined
        ? undefined
        : orderDateByRef.get(job.salesOrder);
    if (released !== undefined && ordered !== undefined && released < ordered) {
      fail(
        `${where}: releasedDateOffset ${released} is before its sales order's orderDateOffset ${ordered}`
      );
    }
    if (
      OPEN_JOB_STATUSES.has(job.status) &&
      job.dueDateOffset !== undefined &&
      (job.dueDateOffset < OPEN_JOB_DUE_WINDOW.min ||
        job.dueDateOffset > OPEN_JOB_DUE_WINDOW.max)
    ) {
      fail(
        `${where}: open job due at ${job.dueDateOffset}, outside ${OPEN_JOB_DUE_WINDOW.min}…+${OPEN_JOB_DUE_WINDOW.max}`
      );
    }
    if (
      job.priority !== undefined &&
      !(Number.isInteger(job.priority) && job.priority > 0)
    ) {
      fail(`${where}: priority ${job.priority} is not a positive integer`);
    }
    if (
      RELEASED_OPEN_JOB_STATUSES.has(job.status) &&
      job.priority === undefined
    ) {
      fail(`${where}: a released job needs a priority`);
    }
    const logged = job.loggedTime;
    if (logged) {
      if (job.status !== "Completed" || completed === undefined) {
        fail(`${where}: loggedTime belongs on Completed jobs`);
      } else if (
        (released !== undefined && logged.startOffset < released) ||
        logged.startOffset >= completed
      ) {
        fail(
          `${where}: loggedTime starts at ${logged.startOffset}, outside release ${released} … the day before completion ${completed}`
        );
      }
      if (!(logged.efficiency >= 0.5 && logged.efficiency <= 2)) {
        fail(
          `${where}: loggedTime efficiency ${logged.efficiency} outside 0.5…2`
        );
      }
    }
  };

  const jobKeys = new Set<string>();
  const seenDeadlineTypes = new Set<string>();
  const seenOperationStatuses = new Set<string>();
  const seenQuantityTypes = new Set<string>();
  const { documentRefs } = ix;
  // Every other tracked entity the dataset seeds, by readableId: tier 06
  // inserts each job serial as its own entity, so a serial equal to one of
  // these would put two entities under one id.
  const otherTrackedIds = new Map<string, string>();
  for (const id of ix.lots.onHandIds) {
    otherTrackedIds.set(id, "an inventory.onHandTracked readableId");
  }
  for (const id of ix.lots.receiptLotIds) {
    otherTrackedIds.set(id, "a purchasing receipt lotNumber");
  }
  for (const input of dataset.production.genealogyInputs) {
    otherTrackedIds.set(
      input.readableId,
      "a production.genealogyInputs readableId"
    );
  }
  if (dataset.production.genealogyAssembly) {
    otherTrackedIds.set(
      dataset.production.genealogyAssembly.serial.readableId,
      "the production.genealogyAssembly serial readableId"
    );
  }
  const jobSerials = new Set<string>();
  const reworkStock = reworkableStock(dataset);
  const reworkedUnits = new Set<string>();
  for (const [jobIndex, job] of dataset.production.jobs.entries()) {
    const seen = documentRefs.seenBy.jobs[jobIndex]!;
    const where = `production.jobs "${job.key}"`;
    if (jobKeys.has(job.key)) fail(`${where}: duplicate job key`);
    jobKeys.add(job.key);
    need("item", where, job.item);
    if (job.serials !== undefined) {
      if (ix.trackingByItem.get(job.item) !== "Serial") {
        fail(`${where}: serials on "${job.item}", which is not Serial-tracked`);
      }
      if (job.serials.length !== job.quantity) {
        fail(
          `${where}: serials has ${job.serials.length} entries, not the job quantity ${job.quantity}`
        );
      }
      for (const serial of job.serials) {
        if (jobSerials.has(serial)) {
          fail(`${where}: serials "${serial}" repeats across jobs`);
        }
        jobSerials.add(serial);
        const collision = otherTrackedIds.get(serial);
        if (collision !== undefined) {
          fail(`${where}: serials "${serial}" is ${collision}`);
        }
      }
    }
    if (job.reworkUnits !== undefined) {
      if (job.status !== "Planned") {
        fail(`${where}: a rework job is seeded Planned, not ${job.status}`);
      }
      if (
        job.serials !== undefined ||
        job.salesOrder !== undefined ||
        job.quantityComplete !== undefined ||
        job.operationOverrides !== undefined ||
        job.quantities !== undefined ||
        job.operationNotes !== undefined ||
        job.loggedTime !== undefined
      ) {
        fail(
          `${where}: a rework job has no method copy, so no serials, sales order, completion, operation detail or logged time`
        );
      }
      if (job.reworkUnits.length === 0) fail(`${where}: reworkUnits is empty`);
      let total = 0;
      for (const unit of job.reworkUnits) {
        const unitWhere = `${where} reworkUnits "${unit.readableId}"`;
        total += unit.quantity;
        if (reworkedUnits.has(unit.readableId)) {
          fail(`${unitWhere}: already on a rework job`);
        }
        reworkedUnits.add(unit.readableId);
        const entity = reworkStock.get(unit.readableId);
        if (!entity) {
          fail(
            `${unitWhere}: not a lot or serial in stock (an onHandTracked entity with a shelf or a Posted receipt unit, not consumed by a genealogy or production record)`
          );
          continue;
        }
        if (entity.item !== job.item) {
          fail(
            `${unitWhere}: is "${entity.item}", not the job's "${job.item}"`
          );
        }
        if (!entity.available) fail(`${unitWhere}: is not Available`);
        if (!(unit.quantity > 0) || unit.quantity > entity.quantity + EPSILON) {
          fail(
            `${unitWhere}: quantity ${unit.quantity} outside 0…${entity.quantity}`
          );
        }
      }
      if (Math.abs(total - job.quantity) > EPSILON) {
        fail(
          `${where}: reworkUnits add up to ${total}, not the job quantity ${job.quantity}`
        );
      }
    }
    const orderRefs = [job.salesOrder, job.salesOrderLine, job.customer];
    const orderRefCount = orderRefs.filter((r) => r !== undefined).length;
    if (orderRefCount !== 0 && orderRefCount !== 3) {
      fail(
        `${where}: salesOrder, salesOrderLine and customer go together — all three (made to order) or none (made to stock)`
      );
    }
    if (job.customer !== undefined) needCustomer(where, job.customer);
    if (
      job.salesOrder !== undefined &&
      !documentRefs.has(job.salesOrder, seen)
    ) {
      fail(`${where}: unknown sales order ref "${job.salesOrder}"`);
    }
    if (
      job.salesOrderLine !== undefined &&
      !documentRefs.has(job.salesOrderLine, seen)
    ) {
      fail(`${where}: unknown sales order line ref "${job.salesOrderLine}"`);
    }
    checkJobTimeline(where, job);
    if (
      job.quantityComplete !== undefined &&
      job.quantityComplete > job.quantity
    ) {
      fail(
        `${where}: quantityComplete ${job.quantityComplete} exceeds quantity ${job.quantity}`
      );
    }

    const deadlineType = job.deadlineType ?? "Hard Deadline";
    seenDeadlineTypes.add(deadlineType);
    if (deadlineType === "No Deadline" && job.dueDateOffset !== undefined) {
      fail(`${where}: a "No Deadline" job must not carry a dueDateOffset`);
    }
    if (deadlineType !== "No Deadline" && job.dueDateOffset === undefined) {
      fail(`${where}: "${deadlineType}" job has no dueDateOffset`);
    }

    const opCount = rootOpCountOf(job.item);
    const checkOrder = (label: string, order: number) => {
      if (!Number.isInteger(order) || order < 1) {
        fail(`${where} ${label}: order ${order} is not a positive integer`);
      } else if (order > opCount) {
        fail(
          `${where} ${label}: order ${order} exceeds the ${opCount} root operations of "${job.item}"`
        );
      }
    };

    const overrideOrders = new Set<number>();
    for (const override of job.operationOverrides ?? []) {
      checkOrder("operationOverrides", override.order);
      if (overrideOrders.has(override.order)) {
        fail(`${where} operationOverrides: duplicate order ${override.order}`);
      }
      overrideOrders.add(override.order);
      if (override.status) seenOperationStatuses.add(override.status);
      if (!override.status && !override.assignee && !override.running) {
        fail(
          `${where} operationOverrides order ${override.order}: sets nothing`
        );
      }
      if (override.running) {
        if (override.status !== "In Progress") {
          fail(
            `${where} operationOverrides order ${override.order}: a running operation must be "In Progress"`
          );
        }
        if (!TIME_OF_DAY.test(override.running.startTimeOfDay)) {
          fail(
            `${where} operationOverrides order ${override.order}: startTimeOfDay "${override.running.startTimeOfDay}" is not HH:MM:SS`
          );
        }
        const workCenter = rootOpsOf(job.item)[override.order - 1]?.workCenter;
        if (workCenter === undefined) {
          fail(
            `${where} operationOverrides order ${override.order}: a running operation needs a work center`
          );
        }
      }
    }

    for (const quantity of job.quantities ?? []) {
      checkOrder("quantities", quantity.order);
      seenQuantityTypes.add(quantity.type);
      if (quantity.quantity <= 0) {
        fail(`${where} quantities: quantity must be positive`);
      }
      if (quantity.type === "Scrap") {
        if (quantity.scrapReason === undefined) {
          fail(`${where} quantities: Scrap row has no scrapReason`);
        } else if (!SCRAP_REASON_NAMES.has(quantity.scrapReason)) {
          fail(
            `${where} quantities: scrapReason "${quantity.scrapReason}" is not a bootstrap scrap reason`
          );
        }
      } else if (quantity.scrapReason !== undefined) {
        fail(
          `${where} quantities: scrapReason on a ${quantity.type} row — only Scrap rows carry one`
        );
      }
    }

    for (const note of job.operationNotes ?? []) {
      checkOrder("operationNotes", note.order);
      if (!note.note.trim()) fail(`${where} operationNotes: empty note`);
    }
  }
  checkCoverage(fail, {
    jobDeadlineType: seenDeadlineTypes,
    jobOperationOverride: seenOperationStatuses,
    productionQuantityType: seenQuantityTypes
  });
  if (!jobKeys.has(dataset.production.eventsJobKey ?? "")) {
    fail(
      `production.eventsJobKey "${dataset.production.eventsJobKey}" is not a job key`
    );
  }
  if (!jobKeys.has(dataset.production.genealogyJobKey ?? "")) {
    fail(
      `production.genealogyJobKey "${dataset.production.genealogyJobKey}" is not a job key`
    );
  }
  const recordKey = dataset.production.productionRecordJobKey;
  if (recordKey !== null) {
    const recordJob = dataset.production.jobs.find(
      (job) => job.key === recordKey
    );
    if (
      !recordJob ||
      recordJob.status !== "Completed" ||
      recordJob.completedDateOffset === undefined
    ) {
      fail(
        `production.productionRecordJobKey "${recordKey}" is not a Completed job with a completed date`
      );
    }
  }
}

export function eventsJobAndPicking(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const { jobByKey, isTracked } = ix;
  const { componentsOf, rootOpCountOf } = ix.bom;
  const { openEvent, rework } = dataset.production;
  const eventsJob = jobByKey.get(dataset.production.eventsJobKey ?? "");
  if (eventsJob && openEvent && rework) {
    const eventsOpCount = rootOpCountOf(eventsJob.item);
    const checkEventsOrder = (label: string, order: number) => {
      if (!Number.isInteger(order) || order < 1 || order > eventsOpCount) {
        fail(
          `production.${label}: operation order ${order} is not within the ${eventsOpCount} root operations of "${eventsJob.item}"`
        );
      }
    };
    checkEventsOrder("openEvent", openEvent.operationOrder);
    const openEventOverride = (eventsJob.operationOverrides ?? []).find(
      (override) => override.order === openEvent.operationOrder
    );
    if (openEventOverride?.status !== "In Progress") {
      fail(
        `production.openEvent: operation ${openEvent.operationOrder} is not overridden to "In Progress" on job "${eventsJob.key}"`
      );
    }
    checkEventsOrder("rework target", rework.targetOperationOrder);
    checkEventsOrder("rework triggeredAt", rework.triggeredAtOperationOrder);
    if (rework.targetOperationOrder > rework.triggeredAtOperationOrder) {
      fail(
        `production.rework: target operation ${rework.targetOperationOrder} is downstream of the triggering operation ${rework.triggeredAtOperationOrder} — rework sends units BACK`
      );
    }
    if (rework.quantity <= 0) {
      fail(`production.rework: quantity must be positive`);
    }
    if (!rework.reason.trim()) fail(`production.rework: empty reason`);
  }

  const seenPickingStatuses = new Set<string>();
  const pickingKeys = new Set<string>();
  for (const list of dataset.production.pickingLists) {
    const where = `production.pickingLists "${list.key}"`;
    if (pickingKeys.has(list.key)) fail(`${where}: duplicate key`);
    pickingKeys.add(list.key);
    seenPickingStatuses.add(list.status);
    const job = jobByKey.get(list.job);
    if (!job) {
      fail(`${where}: unknown job key "${list.job}"`);
      continue;
    }
    // Material is staged for a job the floor has — picking before release is
    // a timeline lie.
    if (job.releasedDateOffset === undefined) {
      fail(`${where}: job "${list.job}" was never released`);
    } else if (list.dateOffset < job.releasedDateOffset) {
      fail(
        `${where}: dateOffset ${list.dateOffset} is before the job's releasedDateOffset ${job.releasedDateOffset}`
      );
    }
    if (list.lines.length === 0) fail(`${where}: no lines`);
    const jobComponents = componentsOf(job.item);
    for (const line of list.lines) {
      need("item", where, line.item);
      if (!jobComponents.has(line.item)) {
        fail(
          `${where} line "${line.item}": not a component of "${job.item}"'s BOM tree, so the job has no jobMaterial row to pick against`
        );
      }
      need("shelf", `${where} line "${line.item}"`, line.fromShelf);
      if (isTracked(line.item)) {
        fail(
          `${where} line "${line.item}": tracked items need per-entity picks the seed does not model`
        );
      }
      if (line.quantityRequired <= 0) {
        fail(`${where} line "${line.item}": quantityRequired must be positive`);
      }
      if (list.status === "Completed") {
        if (line.status !== "Picked") {
          fail(
            `${where} line "${line.item}": a Completed list's lines must all be Picked`
          );
        }
        if (line.quantityPicked !== line.quantityRequired) {
          fail(
            `${where} line "${line.item}": Picked line must have quantityPicked ${line.quantityRequired}, got ${line.quantityPicked}`
          );
        }
      } else {
        if (line.status === "Picked") {
          fail(
            `${where} line "${line.item}": an In Progress list holds only Pending or Short lines`
          );
        }
        if (line.quantityPicked !== 0) {
          fail(
            `${where} line "${line.item}": an unpicked line must have quantityPicked 0 — partial picks would need ledger rows the seed does not model here`
          );
        }
      }
    }
  }
  checkCoverage(fail, { pickingListStatus: seenPickingStatuses });

  // A floor call is raised on work the floor has: an open, released job.
  const seenRequestStatuses = new Set<string>();
  for (const [
    index,
    request
  ] of dataset.production.materialRequests.entries()) {
    const where = `production.materialRequests[${index}]`;
    seenRequestStatuses.add(request.status);
    const job = jobByKey.get(request.job);
    if (!job) {
      fail(`${where}: unknown job key "${request.job}"`);
      continue;
    }
    if (!RELEASED_OPEN_JOB_STATUSES.has(job.status)) {
      fail(
        `${where}: job "${request.job}" is ${job.status}, not an open released job`
      );
    }
    const opCount = rootOpCountOf(job.item);
    if (
      !Number.isInteger(request.operationOrder) ||
      request.operationOrder < 1 ||
      request.operationOrder > opCount
    ) {
      fail(
        `${where}: operationOrder ${request.operationOrder} is not within the ${opCount} root operations of "${job.item}"`
      );
    }
    if (request.item !== undefined) need("item", where, request.item);
    if (request.note !== undefined && !request.note.trim()) {
      fail(`${where}: empty note`);
    }
  }
  checkCoverage(fail, { materialRequestStatus: seenRequestStatuses });
}

export function genealogy(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const { lots } = ix;
  // What each receipt lot mints and what the genealogy and the production
  // record job draw from it: together they cannot take more than it holds.
  const draws = new Map<string, { minted: number; drawn: number }>();
  const drawFromReceipt = (
    where: string,
    input: {
      item: string;
      readableId: string;
      quantity: number;
      receipt: string;
    }
  ): number | undefined => {
    const found = receiptLineMinting(dataset, input);
    if (typeof found === "string") {
      fail(`${where}: ${found}`);
      return undefined;
    }
    if (!lots.receiptLotIds.has(input.readableId)) {
      fail(
        `${where}: receipt "${input.receipt}" does not mint "${input.readableId}" (its line is rejected)`
      );
      return undefined;
    }
    const lot = draws.get(input.readableId) ?? {
      minted: found.quantity,
      drawn: 0
    };
    lot.drawn += input.quantity;
    draws.set(input.readableId, lot);
    return found.quantity;
  };

  // A genealogy input without a receipt is a historical lot/serial that tier
  // 06 CREATES as a consumed entity — it must not collide with an on-hand or
  // received entity's readableId, or the UI shows two entities under one id.
  // One with a receipt consumes the whole entity that receipt's line minted.
  const genealogyIds = new Set<string>();
  for (const input of dataset.production.genealogyInputs) {
    const where = `production.genealogyInputs "${input.readableId}"`;
    need("item", where, input.item);
    if (lots.onHandIds.has(input.readableId)) {
      fail(
        `${where}: readableId collides with an inventory.onHandTracked entity`
      );
    }
    if (input.receipt !== undefined) {
      const minted = drawFromReceipt(where, {
        ...input,
        receipt: input.receipt
      });
      if (minted !== undefined && round(minted) !== round(input.quantity)) {
        fail(
          `${where}: quantity ${input.quantity} is not the ${minted} receipt "${input.receipt}" minted`
        );
      }
    } else if (lots.receiptLotIds.has(input.readableId)) {
      fail(`${where}: readableId collides with a purchasing receipt lotNumber`);
    }
    if (genealogyIds.has(input.readableId)) {
      fail(`${where}: duplicate genealogy input readableId`);
    }
    genealogyIds.add(input.readableId);
  }

  // Tier 06 issues each against the record job's jobMaterial of its item.
  const recordKey = dataset.production.productionRecordJobKey;
  const recordJob = ix.jobByKey.get(recordKey ?? "");
  const recordComponents = recordJob
    ? ix.bom.componentsOf(recordJob.item)
    : new Set<string>();
  for (const input of dataset.production.productionRecordInputs) {
    const where = `production.productionRecordInputs "${input.readableId}"`;
    need("item", where, input.item);
    if (!recordJob) {
      fail(`${where}: no production.productionRecordJobKey job consumes it`);
    } else if (!recordComponents.has(input.item)) {
      fail(
        `${where}: "${input.item}" is not on the BOM of "${recordJob.item}", the record job's item`
      );
    }
    if (!(input.quantity > 0)) {
      fail(`${where}: quantity ${input.quantity} must be above 0`);
    }
    drawFromReceipt(where, input);
  }
  for (const [readableId, lot] of draws) {
    if (round(lot.drawn) > round(lot.minted)) {
      fail(
        `receipt lot "${readableId}": genealogy and production record inputs draw ${round(lot.drawn)}, more than the ${lot.minted} its receipt minted`
      );
    }
  }

  const genealogyAssembly = dataset.production.genealogyAssembly;
  if (!genealogyAssembly) return;
  need("item", "production.genealogyAssembly", genealogyAssembly.item);
  const assemblySerialId = genealogyAssembly.serial.readableId;
  if (
    lots.onHandIds.has(assemblySerialId) ||
    lots.receiptLotIds.has(assemblySerialId) ||
    genealogyIds.has(assemblySerialId)
  ) {
    fail(
      `production.genealogyAssembly: serial readableId "${assemblySerialId}" collides with another tracked entity readableId`
    );
  }
}

export const MIN_JOBS = 18;
const MIN_OPEN_OPERATIONS_PER_WORK_CENTER = 2;
const MIN_RUNNING_WORK_CENTERS = 4;
const MIN_ASSIGNED_OPEN_OPERATIONS = 6;
const MIN_MAKE_TO_STOCK_JOBS = 2;
const MIN_RECENTLY_COMPLETED_JOBS = 3;
const MIN_OPERATIONS_WITH_TOOLS = 3;
const MIN_OPERATIONS_WITH_PARAMETERS = 3;
/** Completed jobs the completion-time KPI's default month window picks up. */
const RECENT_COMPLETION_WINDOW = { min: -25, max: -3 } as const;
const UNSTARTED_OPERATION_STATUSES = new Set(["Todo", "Ready", "Waiting"]);

export function floor(ctx: ValidationCtx): void {
  const { dataset, ix, fail } = ctx;
  const { jobByKey } = ix;
  const { rootOpsOf, subassemblyOpsOf } = ix.bom;
  const production = dataset.production;
  const jobs = production.jobs;
  if (jobs.length < MIN_JOBS) {
    fail(`production.jobs: ${jobs.length} jobs, need ≥ ${MIN_JOBS}`);
  }

  const priorities = new Map<number, string>();
  for (const job of jobs) {
    if (job.priority === undefined) continue;
    const other = priorities.get(job.priority);
    if (other) {
      fail(
        `production.jobs "${job.key}": priority ${job.priority} is also "${other}"'s — priorities are distinct`
      );
    }
    priorities.set(job.priority, job.key);
  }

  const open = jobs.filter((job) => OPEN_JOB_STATUSES.has(job.status));
  const released = jobs.filter((job) =>
    RELEASED_OPEN_JOB_STATUSES.has(job.status)
  );
  if (
    !open.some(
      (job) =>
        job.dueDateOffset !== undefined &&
        job.dueDateOffset >= 0 &&
        job.dueDateOffset <= 7
    )
  ) {
    fail(`production.jobs: no open job due within 0…+7 (Priorities' week)`);
  }
  if (!released.some((job) => job.dueDateOffset === undefined)) {
    fail(
      `production.jobs: no released job without a due date (Priorities › Unscheduled)`
    );
  }
  const madeToStock = open.filter((job) => job.salesOrder === undefined);
  if (madeToStock.length < MIN_MAKE_TO_STOCK_JOBS) {
    fail(
      `production.jobs: ${madeToStock.length} open make-to-stock jobs, need ≥ ${MIN_MAKE_TO_STOCK_JOBS} (openProductionOrders)`
    );
  }
  const recentlyCompleted = jobs.filter(
    (job) =>
      job.status === "Completed" &&
      job.loggedTime !== undefined &&
      job.completedDateOffset !== undefined &&
      job.completedDateOffset >= RECENT_COMPLETION_WINDOW.min &&
      job.completedDateOffset <= RECENT_COMPLETION_WINDOW.max
  );
  if (recentlyCompleted.length < MIN_RECENTLY_COMPLETED_JOBS) {
    fail(
      `production.jobs: ${recentlyCompleted.length} Completed jobs with loggedTime finished ${RECENT_COMPLETION_WINDOW.min}…${RECENT_COMPLETION_WINDOW.max}, need ≥ ${MIN_RECENTLY_COMPLETED_JOBS}`
    );
  }
  // Logged time is sized from estimates, so Setup / Machine events exist only
  // where the completed jobs' operations carry those estimates.
  const loggedOps = recentlyCompleted
    .flatMap((job) => [...rootOpsOf(job.item), ...subassemblyOpsOf(job.item)])
    .filter((op) => op.workCenter !== undefined);
  if (
    !loggedOps.some((op) => (op.setupTime ?? 0) > 0) ||
    !loggedOps.some((op) => (op.machineTime ?? 0) > 0)
  ) {
    fail(
      `production.jobs: the recently completed jobs need a staffed operation with setupTime and one with machineTime, or no Setup / Machine events are logged`
    );
  }
  if (!jobs.some((job) => job.assignee === "self")) {
    fail(`production.jobs: no job assigned to the applying user`);
  }

  const {
    openByWorkCenter,
    running,
    assignedOpen,
    openInspection,
    batchLeadWithoutWorkCenter
  } = ix.floor;
  if (batchLeadWithoutWorkCenter) {
    fail(
      `production.batch: the first member runs the batch timer, so it needs a work center`
    );
  }
  for (const workCenter of dataset.foundation.workCenters) {
    const count = openByWorkCenter.get(workCenter.name) ?? 0;
    if (count < MIN_OPEN_OPERATIONS_PER_WORK_CENTER) {
      fail(
        `production floor: work center "${workCenter.name}" has ${count} open operations, need ≥ ${MIN_OPEN_OPERATIONS_PER_WORK_CENTER} (MES board column)`
      );
    }
  }
  if (running.size < MIN_RUNNING_WORK_CENTERS) {
    fail(
      `production floor: running operations on ${running.size} work centers, need ≥ ${MIN_RUNNING_WORK_CENTERS} (work-center displays)`
    );
  }
  if (assignedOpen < MIN_ASSIGNED_OPEN_OPERATIONS) {
    fail(
      `production floor: ${assignedOpen} open operations assigned to the applying user, need ≥ ${MIN_ASSIGNED_OPEN_OPERATIONS} (MES Assigned)`
    );
  }
  if (!openInspection) {
    fail(
      `production floor: no open Inspection operation on a released job — the MES inspection view is unreachable`
    );
  }

  // Tools ride every job copy of an operation; parameters come from its
  // procedure when it has one, else from the method (get-method's rule).
  const procedureParameterCount = new Map(
    dataset.foundation.procedures.map((proc) => [
      `procedure:${proc.name}`,
      (proc.parameters ?? []).length
    ])
  );
  let withTools = 0;
  let withParameters = 0;
  for (const job of jobs) {
    for (const op of [...rootOpsOf(job.item), ...subassemblyOpsOf(job.item)]) {
      if ((op.tools ?? []).length > 0) withTools += 1;
      const parameters = op.procedure
        ? (procedureParameterCount.get(op.procedure) ?? 0)
        : (op.parameters ?? []).length;
      if (parameters > 0) withParameters += 1;
    }
  }
  if (withTools < MIN_OPERATIONS_WITH_TOOLS) {
    fail(
      `production.jobs: ${withTools} job operations carry tools, need ≥ ${MIN_OPERATIONS_WITH_TOOLS}`
    );
  }
  if (withParameters < MIN_OPERATIONS_WITH_PARAMETERS) {
    fail(
      `production.jobs: ${withParameters} job operations carry parameters, need ≥ ${MIN_OPERATIONS_WITH_PARAMETERS}`
    );
  }

  // The batch, as batch-operations' create would accept it.
  const batch = production.batch;
  if (batch) {
    const members = batch.members;
    if (members.length < 2) {
      fail(`production.batch: ${members.length} members, need ≥ 2`);
    }
    const memberJobs = new Set<string>();
    const memberProcesses = new Set<string>();
    for (const member of members) {
      const where = `production.batch member "${member.job}"`;
      if (memberJobs.has(member.job)) {
        fail(`${where}: members come from different jobs`);
      }
      memberJobs.add(member.job);
      const job = jobByKey.get(member.job);
      if (!job) {
        fail(`${where}: unknown job key`);
        continue;
      }
      if (!RELEASED_OPEN_JOB_STATUSES.has(job.status)) {
        fail(`${where}: job is ${job.status}, not released`);
      }
      if (member.job === production.eventsJobKey) {
        fail(`${where}: the events job's operations carry production events`);
      }
      const op = rootOpsOf(job.item)[member.order - 1];
      if (!op) {
        fail(`${where}: no root operation at position ${member.order}`);
        continue;
      }
      memberProcesses.add(op.process);
      const override = (job.operationOverrides ?? []).find(
        (o) => o.order === member.order
      );
      if (
        (override?.status &&
          !UNSTARTED_OPERATION_STATUSES.has(override.status)) ||
        override?.running
      ) {
        fail(`${where}: operation ${member.order} has already started`);
      }
      // The running batch timer puts every member on the floor.
      if (job.status !== "In Progress") {
        fail(`${where}: the batch is running, so its job is "In Progress"`);
      }
      for (let order = 1; order < member.order; order += 1) {
        const earlier = (job.operationOverrides ?? []).find(
          (o) => o.order === order
        );
        if (earlier?.status !== "Done") {
          fail(
            `${where}: operation ${order} runs before the batched operation ${member.order}, so it must be Done`
          );
        }
      }
    }
    if (!TIME_OF_DAY.test(batch.running.startTimeOfDay)) {
      fail(
        `production.batch.running: startTimeOfDay "${batch.running.startTimeOfDay}" is not HH:MM:SS`
      );
    }
    if (memberProcesses.size > 1) {
      fail(
        `production.batch: members span processes ${[...memberProcesses].join(", ")} — a batch runs one`
      );
    }
  }

  // The 3D instruction plays on the item's Assembly operation.
  const assembly = dataset.items.assembly;
  if (assembly) {
    if (!assembly.item) {
      fail(
        `items.assembly: an instruction linked to an operation needs an item`
      );
    } else {
      const op = rootOpsOf(assembly.item)[assembly.operation - 1];
      if (op?.operationType !== "Assembly") {
        fail(
          `items.assembly: operation ${assembly.operation} of "${assembly.item}" is not an "Assembly" operation`
        );
      }
      const playable = jobs.some((job) => {
        if (
          job.item !== assembly.item ||
          !RELEASED_OPEN_JOB_STATUSES.has(job.status)
        ) {
          return false;
        }
        const status = (job.operationOverrides ?? []).find(
          (o) => o.order === assembly.operation
        )?.status;
        return status !== "Done" && status !== "Canceled";
      });
      if (!playable) {
        fail(
          `items.assembly: no released "${assembly.item}" job with its Assembly operation still open (MES 3D playback)`
        );
      }
    }
  }

  // get_action_tasks_by_item_and_process: the MES operation screen lists an
  // open issue's task only on an open operation of a linked process that
  // builds one of the issue's items.
  const openRootOps = released.flatMap((job) =>
    rootOpsOf(job.item)
      .map((op, index) => ({ job, op, order: index + 1 }))
      .filter(({ order }) => {
        const status = (job.operationOverrides ?? []).find(
          (o) => o.order === order
        )?.status;
        return status !== "Done" && status !== "Canceled";
      })
  );
  const taskReachesFloor = dataset.quality.nonConformances.some(
    (ncr) =>
      OPEN_NCR_STATUSES.has(ncr.status) &&
      (ncr.actionTasks ?? []).some(
        (task) =>
          OPEN_NCR_TASK_STATUSES.has(task.status) &&
          (task.processes ?? []).some((process) =>
            openRootOps.some(
              ({ job, op }) =>
                op.process === process &&
                ncr.items.some((line) => line.item === job.item)
            )
          )
      )
  );
  if (!taskReachesFloor) {
    fail(
      "quality.nonConformances: no open action task whose process runs on an open operation building one of the issue's items (MES operation › issue actions)"
    );
  }
}

/**
 * The sub-assembly rules `validateSubAssemblies` (@carbon/viewer) enforces on every
 * ERP write, restated here because this package cannot depend on the viewer. Steps
 * are in play order: a header's members sit directly before it, and the step that
 * uses a finished sub-assembly comes after it.
 */
/**
 * Fingerprint of what baked step motions depend on: each step's parts, header
 * flag and sub-assembly links (by position, so renaming a key is not a change),
 * in play order. Stored as `AssemblySpec.motionsBakedFor` by the bake.
 */
export function assemblyStructureFingerprint(steps: AssemblyStepSpec[]) {
  const indexByKey = new Map(
    steps.flatMap((step, index) => (step.key ? [[step.key, index]] : []))
  );
  const structure = steps.map((step) => [
    step.componentNodeIds,
    step.isSubAssembly ?? false,
    step.parent ? (indexByKey.get(step.parent) ?? step.parent) : null,
    step.usedIn ? (indexByKey.get(step.usedIn) ?? step.usedIn) : null
  ]);
  return createHash("sha1")
    .update(JSON.stringify(structure))
    .digest("hex")
    .slice(0, 16);
}

function assemblySubAssemblies(
  steps: AssemblyStepSpec[],
  fail: (message: string) => void
): void {
  const indexByKey = new Map<string, number>();
  for (const [index, step] of steps.entries()) {
    if (step.key === undefined) continue;
    if (indexByKey.has(step.key)) {
      fail(
        `items.assembly step "${step.title}": key "${step.key}" is used twice`
      );
    }
    indexByKey.set(step.key, index);
  }
  const headerKeys = new Set(
    steps.filter((step) => step.isSubAssembly).map((step) => step.key)
  );

  for (const [index, step] of steps.entries()) {
    const where = `items.assembly step "${step.title}"`;
    if (step.isSubAssembly) {
      if (step.key === undefined) fail(`${where}: a sub-assembly needs a key`);
      if (step.parent !== undefined) {
        fail(`${where}: a sub-assembly cannot be a member of another one`);
      }
      if (
        step.componentNodeIds.length > 0 ||
        (step.materials ?? []).length > 0 ||
        (step.tools ?? []).length > 0
      ) {
        fail(`${where}: a sub-assembly names no node ids, materials or tools`);
      }
      // Members: the contiguous run of steps directly before the header.
      const members = new Set<number>();
      for (let i = index - 1; i >= 0 && steps[i]!.parent === step.key; i--) {
        members.add(i);
      }
      for (const [i, other] of steps.entries()) {
        if (other.parent === step.key && !members.has(i)) {
          fail(
            `items.assembly step "${other.title}": members of "${step.title}" must sit directly before it`
          );
        }
      }
      if (step.usedIn !== undefined) {
        const target = indexByKey.get(step.usedIn);
        if (target === undefined) {
          fail(`${where}: usedIn names unknown step key "${step.usedIn}"`);
        } else if (target <= index) {
          fail(
            `${where}: usedIn "${step.usedIn}" must come after the sub-assembly`
          );
        } else if (steps[target]!.isSubAssembly) {
          fail(
            `${where}: usedIn "${step.usedIn}" is a sub-assembly, not a step`
          );
        } else if (steps[target]!.parent === step.key) {
          fail(`${where}: usedIn "${step.usedIn}" is one of its own members`);
        }
      }
    } else {
      if (step.usedIn !== undefined) {
        fail(`${where}: only a sub-assembly can name usedIn`);
      }
      if (step.parent !== undefined && !headerKeys.has(step.parent)) {
        fail(`${where}: parent "${step.parent}" is not a sub-assembly`);
      }
    }
  }
}

const MIN_ASSEMBLY_STEP_MATERIALS = 2;
const MIN_ASSEMBLY_COMPONENT_MAPPINGS = 2;

export function assembly(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const { toolIds } = ix;
  const { componentsOf } = ix.bom;
  const assembly = dataset.items.assembly;
  const assetIndustryId = dataset.assetIndustryId ?? dataset.industryId;
  if (assembly && assetIndustryId) {
    const graph = loadAssemblyGraph(assetIndustryId, assembly.model);
    if (!graph) {
      fail(
        `items.assembly: no bundled graph at assets/${assetIndustryId}/models/${assembly.model}.graph.json`
      );
    } else {
      if (assembly.componentCount !== graph.componentCount) {
        fail(
          `items.assembly "${assembly.model}": componentCount ${assembly.componentCount} != graph's ${graph.componentCount}`
        );
      }
      if (assembly.item !== undefined)
        need("item", "items.assembly", assembly.item);
      for (const step of assembly.steps) {
        for (const nodeId of [
          ...step.componentNodeIds,
          ...(step.blockedBy ?? [])
        ]) {
          if (!graph.nodeIds.has(nodeId)) {
            fail(
              `items.assembly step "${step.title}": node id "${nodeId}" is not in the bundled graph`
            );
          }
        }
        if (step.motion && step.blockedBy?.length) {
          fail(
            `items.assembly step "${step.title}": a blocked step has no path, so it carries no motion`
          );
        }
      }
      const baked = assembly.steps.some(
        (step) => step.motion || step.view || step.blockedBy
      );
      if (
        baked &&
        assembly.motionsBakedFor !==
          assemblyStructureFingerprint(assembly.steps)
      ) {
        fail(
          `items.assembly "${assembly.model}": steps changed since their motions were baked — re-bake them, or drop motion/view/blockedBy`
        );
      }
      assemblySubAssemblies(assembly.steps, fail);
      const bom =
        assembly.item === undefined
          ? new Set<string>()
          : componentsOf(assembly.item);
      let stepMaterials = 0;
      let stepTools = 0;
      for (const step of assembly.steps) {
        const where = `items.assembly step "${step.title}"`;
        const seen = new Set<string>();
        for (const material of step.materials ?? []) {
          stepMaterials += 1;
          if (!bom.has(material.item)) {
            fail(
              `${where}: material "${material.item}" is not on "${assembly.item}"'s BOM`
            );
          }
          if (seen.has(material.item)) {
            fail(`${where}: material "${material.item}" listed twice`);
          }
          seen.add(material.item);
          if (material.quantity <= 0) {
            fail(
              `${where}: material "${material.item}" quantity must be positive`
            );
          }
        }
        const seenTools = new Set<string>();
        for (const tool of step.tools ?? []) {
          stepTools += 1;
          if (!toolIds.has(tool.item)) {
            fail(`${where}: tool "${tool.item}" is not a Tool item`);
          }
          if (seenTools.has(tool.item)) {
            fail(`${where}: tool "${tool.item}" listed twice`);
          }
          seenTools.add(tool.item);
          if (!Number.isInteger(tool.quantity) || tool.quantity <= 0) {
            fail(
              `${where}: tool "${tool.item}" quantity must be a positive integer`
            );
          }
        }
      }
      if (stepMaterials < MIN_ASSEMBLY_STEP_MATERIALS) {
        fail(
          `items.assembly: ${stepMaterials} step materials, need ≥ ${MIN_ASSEMBLY_STEP_MATERIALS}`
        );
      }
      if (stepTools < 1) {
        fail("items.assembly: no step names a tool");
      }
      const mappedHashes = new Set<string>();
      for (const mapping of assembly.componentMappings) {
        const where = `items.assembly componentMappings "${mapping.geometryHash}"`;
        if (!graph.geometryHashes.has(mapping.geometryHash)) {
          fail(`${where}: not a leaf geometryHash of the bundled graph`);
        }
        if (mappedHashes.has(mapping.geometryHash)) {
          fail(`${where}: mapped twice`);
        }
        mappedHashes.add(mapping.geometryHash);
        if (!bom.has(mapping.item)) {
          fail(
            `${where}: "${mapping.item}" is not on "${assembly.item}"'s BOM`
          );
        }
      }
      if (mappedHashes.size < MIN_ASSEMBLY_COMPONENT_MAPPINGS) {
        fail(
          `items.assembly: ${mappedHashes.size} component mappings, need ≥ ${MIN_ASSEMBLY_COMPONENT_MAPPINGS}`
        );
      }
    }
  }
}

export function inspections(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const { jobByKey, isTracked } = ix;
  const { rootOpsOf } = ix.bom;
  const q = dataset.quality;
  const p = dataset.purchasing;
  // Inspection lots — each mirrors the path that creates it (post-receipt, or
  // the MES opening a job's Inspection operation), and every authored sample
  // is exactly what the engine would have derived from its readings.
  const seenInspection = {
    status: new Set<string>(),
    source: new Set<string>()
  };
  const receiptPlanByItem = new Map<string, string>();
  const receiptLines = new Set<string>();
  const inspectedJobs = new Set<string>();
  const manualEntities = new Set<string>();
  const onHandEntity = new Map(
    dataset.inventory.onHandTracked.flatMap((stock) =>
      stock.entities.map(
        (entity) =>
          [entity.readableId, { ...entity, item: stock.item }] as const
      )
    )
  );
  for (const insp of q.inspections) {
    const where = `quality.inspections "${insp.ref}"`;
    seenInspection.status.add(insp.status);
    seenInspection.source.add(insp.source);
    if (insp.status === "Cancelled" && insp.source !== "Manual") {
      fail(`${where}: only a manual lot can be Cancelled`);
    }

    let features: InspectionFeatureSpec[] = [];
    let lotSize: number | undefined;
    let aql: number | undefined;
    let earliest = Number.NEGATIVE_INFINITY;
    if (insp.source === "Receipt") {
      need("item", where, insp.item);
      features = insp.features;
      aql = insp.aql;
      const lineKey = `${insp.receipt}|${insp.item}`;
      if (receiptLines.has(lineKey)) {
        fail(`${where}: a second lot on the same receipt line`);
      }
      receiptLines.add(lineKey);
      const plan = JSON.stringify([insp.name, insp.aql, insp.features]);
      const other = receiptPlanByItem.get(insp.item);
      if (other !== undefined && other !== plan) {
        fail(
          `${where}: "${insp.item}" has one Receipt-usage plan — every lot of it carries the same drawing, aql and features`
        );
      }
      receiptPlanByItem.set(insp.item, plan);
      const receipt = p.purchaseOrders
        .map((po) => (po.source === "direct" ? po.receipt : undefined))
        .find((r) => r?.ref === insp.receipt);
      const line = receipt?.lines.find((l) => l.item === insp.item);
      if (!receipt) {
        fail(`${where}: unknown purchasing receipt ref "${insp.receipt}"`);
      } else if (receipt.status !== "Posted") {
        fail(
          `${where}: receipt "${insp.receipt}" is ${receipt.status}, not Posted`
        );
      } else if (!line || line.receivedQuantity <= 0) {
        fail(`${where}: receipt "${insp.receipt}" received no "${insp.item}"`);
      } else {
        if (line.requiresBatchTracking || isTracked(insp.item)) {
          fail(
            `${where}: "${insp.item}" is tracked — the seeded lot has no per-entity samples`
          );
        }
        lotSize = line.receivedQuantity;
        earliest = receipt.postedOffset ?? 0;
      }
      const labels = new Set<string>();
      for (const feature of insp.features) {
        if (labels.has(feature.label)) {
          fail(`${where}: duplicate feature label "${feature.label}"`);
        }
        labels.add(feature.label);
      }
      if (insp.features.length < 2) {
        fail(`${where}: needs at least 2 features`);
      }
    } else if (insp.source === "Manual") {
      // Mirrors createManualInspection: entities of one item, none in another
      // open lot. Seeded open, over entities already On Hold, so no other
      // tier's view of their status changes.
      if (insp.trackedEntities.length === 0) {
        fail(`${where}: names no tracked entities`);
      }
      if (insp.samples.length > 0) {
        fail(`${where}: a Pending lot has no recorded samples`);
      }
      const lotItems = new Set<string>();
      for (const readableId of insp.trackedEntities) {
        const entity = onHandEntity.get(readableId);
        if (!entity) {
          fail(`${where}: unknown onHandTracked entity "${readableId}"`);
          continue;
        }
        lotItems.add(entity.item);
        if ((entity.status ?? "Available") !== "On Hold") {
          fail(
            `${where}: "${readableId}" is ${entity.status ?? "Available"}, not On Hold`
          );
        }
        // A cancelled lot no longer holds its entities.
        if (insp.status === "Cancelled") continue;
        if (manualEntities.has(readableId)) {
          fail(`${where}: "${readableId}" is in a second open manual lot`);
        }
        manualEntities.add(readableId);
      }
      if (lotItems.size > 1) {
        fail(`${where}: tracked entities of more than one item`);
      }
      if (
        insp.workCenter !== undefined &&
        !dataset.foundation.workCenters.some(
          (wc) => wc.name === insp.workCenter
        )
      ) {
        fail(`${where}: unknown work center "${insp.workCenter}"`);
      }
    } else {
      if (inspectedJobs.has(insp.job)) {
        fail(
          `${where}: a second lot on job "${insp.job}"'s Inspection operation`
        );
      }
      inspectedJobs.add(insp.job);
      const job = jobByKey.get(insp.job);
      if (!job) {
        fail(`${where}: unknown job key "${insp.job}"`);
      } else {
        if (!RELEASED_OPEN_JOB_STATUSES.has(job.status)) {
          fail(
            `${where}: job "${insp.job}" is ${job.status}, not released and open`
          );
        }
        const roots = rootOpsOf(job.item);
        const index = roots.findIndex(
          (op) => op.operationType === "Inspection"
        );
        const op = roots[index];
        const plan = dataset.items.inspectionPlans.find(
          (candidate) => candidate.key === op?.inspectionPlan
        );
        if (!op || !plan) {
          fail(
            `${where}: "${job.item}" has no root Inspection operation with an inspection plan`
          );
        } else {
          features = plan.features;
          aql = plan.aql;
          lotSize = job.quantity;
          earliest = job.releasedDateOffset ?? 0;
          const override = (job.operationOverrides ?? []).find(
            (o) => o.order === index + 1
          );
          const opStatus =
            override?.status ?? (job.status === "Paused" ? "Paused" : "Ready");
          if (opStatus === "Done" || opStatus === "Canceled") {
            fail(`${where}: the Inspection operation is ${opStatus}`);
          }
          if (insp.status === "In Progress" && opStatus !== "In Progress") {
            fail(
              `${where}: samples are being recorded, so the Inspection operation must be In Progress, not ${opStatus}`
            );
          }
        }
      }
      if (insp.status === "Passed" || insp.status === "Partial") {
        fail(
          `${where}: a dispositioned job-operation lot posts production quantities the seed does not author`
        );
      }
    }

    const dispositioned = insp.status === "Passed" || insp.status === "Partial";
    if (dispositioned !== (insp.dispositionOffset !== undefined)) {
      fail(
        `${where}: dispositionOffset is required exactly when dispositioned`
      );
    }
    if (insp.dispositionOffset !== undefined && insp.dispositionOffset > 0) {
      fail(`${where}: dispositionOffset is in the future`);
    }
    if (lotSize !== undefined && aql !== undefined) {
      const plan = resolveInspectionPlan({ aql }, lotSize);
      if (plan.sampleSize > 5) {
        fail(
          `${where}: lot of ${lotSize} resolves to n=${plan.sampleSize} — pick a lot whose sample size is ≤ 5`
        );
      }
      const n = insp.samples.length;
      if (dispositioned && n !== plan.sampleSize) {
        fail(
          `${where}: ${n} samples authored but the plan resolves to n=${plan.sampleSize}`
        );
      }
      if (insp.status === "Pending" && n !== 0) {
        fail(`${where}: a Pending lot has no recorded samples`);
      }
      if (insp.status === "In Progress" && (n === 0 || n >= plan.sampleSize)) {
        fail(
          `${where}: an In Progress lot has 1…${plan.sampleSize - 1} recorded samples, not ${n}`
        );
      }
    }
    const latest = insp.dispositionOffset ?? -1;
    for (const [index, sample] of insp.samples.entries()) {
      if (
        sample.inspectedOffset < earliest ||
        sample.inspectedOffset > latest
      ) {
        fail(
          `${where} sample ${index + 1}: inspectedOffset ${sample.inspectedOffset} outside [${earliest}, ${latest}]`
        );
      }
      const labels = new Set(features.map((f) => f.label));
      const read = new Set<string>();
      for (const reading of sample.measurements) {
        if (!labels.has(reading.feature)) {
          fail(
            `${where} sample ${index + 1}: unknown feature "${reading.feature}"`
          );
        }
        if (read.has(reading.feature)) {
          fail(
            `${where} sample ${index + 1}: feature "${reading.feature}" read twice`
          );
        }
        read.add(reading.feature);
      }
      const derived = deriveSampleStatus(features, sample);
      if (derived !== sample.status) {
        fail(
          `${where} sample ${index + 1}: status "${sample.status}" but its readings derive "${derived}"`
        );
      }
    }
    const passed = insp.samples.filter((s) => s.status === "Passed").length;
    const failed = insp.samples.filter((s) => s.status === "Failed").length;
    if (insp.status === "Partial" && (passed === 0 || failed === 0)) {
      fail(`${where}: Partial needs at least one Passed and one Failed sample`);
    }
    if (insp.status === "Passed" && failed > 0) {
      fail(`${where}: Passed lot has a Failed sample`);
    }
  }
  checkCoverage(fail, {
    inspectionStatus: seenInspection.status,
    inspectionSource: seenInspection.source
  });
}

const MIN_NCR_WORKFLOWS = 3;
const MIN_WORKFLOW_LINKED_NCRS = 2;
/** The quality dashboard's supplier KPI reads issues opened in the last month. */
const SUPPLIER_QUALITY_WINDOW_DAYS = 28;
/** Dispositions the closeIssue path accepts without posting inventory value. */
const CLOSED_NCR_DISPOSITIONS = new Set(["Use As Is", "Rework"]);

export function checkCompletion(
  fail: (message: string) => void,
  where: string,
  status: string,
  openDateOffset: number,
  completedOffset: number | undefined
): void {
  if (status === "Completed" && completedOffset === undefined) {
    fail(`${where}: Completed but has no completedOffset`);
  }
  if (status !== "Completed" && completedOffset !== undefined) {
    fail(`${where}: completedOffset on a task that is "${status}"`);
  }
  if (
    completedOffset !== undefined &&
    (completedOffset < openDateOffset || completedOffset > 0)
  ) {
    fail(
      `${where}: completedOffset ${completedOffset} outside [${openDateOffset}, 0]`
    );
  }
}

export function quality(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const p = dataset.purchasing;
  const q = dataset.quality;
  const seenQuality = {
    ncrStatus: new Set<string>(),
    ncrPriority: new Set<string>(),
    ncrSource: new Set<string>(),
    ncrTaskStatus: new Set<string>(),
    documentStatus: new Set<string>(),
    gaugeStatus: new Set<string>(),
    gaugeCalibration: new Set<string>(),
    riskStatus: new Set<string>(),
    riskSource: new Set<string>(),
    riskType: new Set<string>()
  };

  const directPoByRef = new Map<
    string,
    { supplier: string; items: Set<string> }
  >();
  for (const po of p.purchaseOrders) {
    if (po.source !== "direct" || po.ref === undefined) continue;
    directPoByRef.set(po.ref, {
      supplier: po.supplier,
      items: new Set(po.lines.map((line) => line.item))
    });
  }
  const salesOrderLineCustomer = new Map<string, string>();
  for (const spec of [
    ...dataset.sales.opportunities,
    ...dataset.sales.releasedOrders
  ]) {
    for (const line of spec.order?.lines ?? []) {
      salesOrderLineCustomer.set(line.ref, spec.customer);
    }
  }
  for (const spec of dataset.sales.statusOrders) {
    salesOrderLineCustomer.set(`soline:${spec.key}`, spec.customer);
  }
  const inspectionRefs = new Set(q.inspections.map((insp) => insp.ref));

  const workflowByKey = new Map<string, (typeof q.workflows)[number]>();
  const workflowNames = new Set<string>();
  for (const workflow of q.workflows) {
    const where = `quality.workflows "${workflow.key}"`;
    if (workflowByKey.has(workflow.key)) fail(`${where}: duplicate key`);
    workflowByKey.set(workflow.key, workflow);
    if (workflowNames.has(workflow.name)) fail(`${where}: duplicate name`);
    workflowNames.add(workflow.name);
    if (!workflow.description.trim()) fail(`${where}: empty description`);
    if (workflow.requiredActions.length === 0) {
      fail(`${where}: no required actions`);
    }
    const actions = new Set<string>();
    for (const action of workflow.requiredActions) {
      if (!NCR_ACTION_NAMES.has(action)) {
        fail(
          `${where}: "${action}" is not a bootstrap nonConformanceRequiredAction`
        );
      }
      if (actions.has(action)) fail(`${where}: duplicate action "${action}"`);
      actions.add(action);
    }
  }
  if (q.workflows.length < MIN_NCR_WORKFLOWS) {
    fail(
      `quality.workflows: ${q.workflows.length} workflows, need ≥ ${MIN_NCR_WORKFLOWS} (Issue Workflows)`
    );
  }

  const processesInUse = new Set(
    dataset.items.methods.flatMap((method) =>
      method.bop.map((op) => op.process)
    )
  );
  const { documentRefs } = ix;
  for (const [ncrIndex, ncr] of q.nonConformances.entries()) {
    const where = `quality.nonConformances "${ncr.ref}"`;
    seenQuality.ncrStatus.add(ncr.status);
    seenQuality.ncrPriority.add(ncr.priority);
    seenQuality.ncrSource.add(ncr.source);
    if (
      ncr.jobOperation &&
      !documentRefs.has(
        ncr.jobOperation.job,
        documentRefs.seenBy.nonConformances[ncrIndex]!
      )
    ) {
      fail(`${where}: unknown job ref "${ncr.jobOperation.job}"`);
    }
    if (ncr.items.length === 0) {
      fail(
        `${where}: no items — the issue's Items card and Actions list are empty`
      );
    }
    const ncrItems = new Set<string>();
    for (const line of ncr.items) {
      need("item", where, line.item);
      if (ncrItems.has(line.item))
        fail(`${where}: item "${line.item}" listed twice`);
      ncrItems.add(line.item);
      if (line.quantity <= 0) {
        fail(`${where} item "${line.item}": quantity must be positive`);
      }
      const disposition = line.disposition ?? "Pending";
      if (
        ncr.status === "Closed" &&
        !CLOSED_NCR_DISPOSITIONS.has(disposition)
      ) {
        fail(
          `${where} item "${line.item}": a Closed issue's rows are dispositioned Use As Is or Rework (other dispositions post inventory value the seed does not author), not "${disposition}"`
        );
      }
    }
    if (ncr.assignee !== undefined && !OPEN_NCR_STATUSES.has(ncr.status)) {
      fail(
        `${where}: an assignee on a ${ncr.status} issue (closing clears it)`
      );
    }
    if (ncr.workflow !== undefined) {
      const workflow = workflowByKey.get(ncr.workflow);
      if (!workflow) {
        fail(`${where}: unknown workflow "${ncr.workflow}"`);
      } else {
        const actions = (ncr.actionTasks ?? []).map((t) => t.action);
        if (
          workflow.source !== ncr.source ||
          JSON.stringify(workflow.requiredActions) !==
            JSON.stringify(actions) ||
          Boolean(workflow.mrb) !== Boolean(ncr.mrb)
        ) {
          fail(
            `${where}: raised from workflow "${ncr.workflow}" but its source, required actions or MRB differ from the workflow's`
          );
        }
      }
    }

    if (ncr.type !== undefined && !NCR_TYPE_NAMES.has(ncr.type)) {
      fail(
        `${where}: type "${ncr.type}" is not a bootstrap nonConformanceType`
      );
    }
    if (ncr.openDateOffset > 0)
      fail(`${where}: openDateOffset is in the future`);
    if (ncr.status === "Closed") {
      if (ncr.closeDateOffset === undefined) {
        fail(`${where}: Closed but has no closeDateOffset`);
      } else if (
        ncr.closeDateOffset < ncr.openDateOffset ||
        ncr.closeDateOffset > 0
      ) {
        fail(
          `${where}: closeDateOffset ${ncr.closeDateOffset} outside [${ncr.openDateOffset}, 0]`
        );
      }
    } else if (ncr.closeDateOffset !== undefined) {
      fail(`${where}: closeDateOffset on a ${ncr.status} NCR`);
    }

    if (ncr.supplier !== undefined) need("supplier", where, ncr.supplier);
    if (ncr.purchaseOrderLine !== undefined) {
      const { po, item } = ncr.purchaseOrderLine;
      const order = directPoByRef.get(po);
      if (!order) {
        fail(`${where}: unknown direct purchase order ref "${po}"`);
      } else {
        if (!order.items.has(item)) {
          fail(`${where}: purchase order "${po}" has no line for "${item}"`);
        }
        if (order.supplier !== ncr.supplier) {
          fail(
            `${where}: purchase order "${po}" is on "${order.supplier}", not the NCR's supplier "${ncr.supplier ?? "(none)"}"`
          );
        }
      }
    }
    if (ncr.customer !== undefined) need("customer", where, ncr.customer);
    if (ncr.salesOrderLine !== undefined) {
      const owner = salesOrderLineCustomer.get(ncr.salesOrderLine);
      if (owner === undefined) {
        fail(`${where}: unknown sales order line ref "${ncr.salesOrderLine}"`);
      } else if (owner !== ncr.customer) {
        fail(
          `${where}: sales order line "${ncr.salesOrderLine}" belongs to "${owner}", not the NCR's customer "${ncr.customer ?? "(none)"}"`
        );
      }
    }
    if (
      ncr.trackedEntity !== undefined &&
      !ix.lots.onHandIds.has(ncr.trackedEntity) &&
      !ix.lots.receiptLotIds.has(ncr.trackedEntity)
    ) {
      fail(
        `${where}: tracked entity "${ncr.trackedEntity}" is not an on-hand lot/serial or a receipt lotNumber`
      );
    }
    if (ncr.inspection !== undefined && !inspectionRefs.has(ncr.inspection)) {
      fail(`${where}: unknown inspection ref "${ncr.inspection}"`);
    }

    const actions = new Set<string>();
    for (const task of ncr.actionTasks ?? []) {
      const taskWhere = `${where} action "${task.action}"`;
      if (!NCR_ACTION_NAMES.has(task.action)) {
        fail(`${taskWhere}: not a bootstrap nonConformanceRequiredAction`);
      }
      if (actions.has(task.action))
        fail(`${taskWhere}: duplicate required action`);
      actions.add(task.action);
      seenQuality.ncrTaskStatus.add(task.status);
      for (const process of task.processes ?? []) {
        if (!processesInUse.has(process)) {
          fail(
            `${taskWhere}: process "${process}" is not used by any operation`
          );
        }
      }
      if (
        (task.processes ?? []).length > 0 &&
        !OPEN_NCR_TASK_STATUSES.has(task.status)
      ) {
        fail(`${taskWhere}: processes are linked while a task is open`);
      }
      checkCompletion(
        fail,
        taskWhere,
        task.status,
        ncr.openDateOffset,
        task.completedOffset
      );
    }
    const allTasks = [
      ...(ncr.actionTasks ?? []).map((t) => t.status),
      ...(ncr.mrb
        ? [ncr.mrb.status, ...ncr.mrb.reviewers.map((r) => r.status)]
        : [])
    ];
    // Tasks start Pending and working one moves the issue to In Progress; a
    // Closed issue has nothing left open.
    if (ncr.status === "Registered" && allTasks.some((s) => s !== "Pending")) {
      fail(`${where}: a Registered NCR can only have Pending tasks`);
    }
    if (
      ncr.status === "Closed" &&
      allTasks.some((s) => s !== "Completed" && s !== "Skipped")
    ) {
      fail(`${where}: a Closed NCR has open tasks`);
    }
    if (ncr.mrb) {
      checkCompletion(
        fail,
        `${where} MRB approval`,
        ncr.mrb.status,
        ncr.openDateOffset,
        ncr.mrb.completedOffset
      );
      const titles = new Set<string>();
      for (const reviewer of ncr.mrb.reviewers) {
        if (titles.has(reviewer.title)) {
          fail(`${where}: duplicate MRB reviewer "${reviewer.title}"`);
        }
        titles.add(reviewer.title);
        checkCompletion(
          fail,
          `${where} reviewer "${reviewer.title}"`,
          reviewer.status,
          ncr.openDateOffset,
          reviewer.completedOffset
        );
      }
    }
  }

  const linkedNcrs = q.nonConformances.filter((n) => n.workflow !== undefined);
  if (linkedNcrs.length < MIN_WORKFLOW_LINKED_NCRS) {
    fail(
      `quality.nonConformances: ${linkedNcrs.length} issues raised from a workflow, need ≥ ${MIN_WORKFLOW_LINKED_NCRS}`
    );
  }
  if (
    !q.nonConformances.some(
      (n) => n.assignee === "self" && OPEN_NCR_STATUSES.has(n.status)
    )
  ) {
    fail(
      "quality.nonConformances: no open issue assigned to the applying user (dashboard › Assigned to me)"
    );
  }
  if (
    !q.nonConformances.some(
      (n) =>
        n.supplier !== undefined &&
        n.openDateOffset >= -SUPPLIER_QUALITY_WINDOW_DAYS
    )
  ) {
    fail(
      `quality.nonConformances: no supplier issue opened in the last ${SUPPLIER_QUALITY_WINDOW_DAYS} days (dashboard › Supplier quality)`
    );
  }
  if (
    !q.nonConformances.some((n) =>
      (n.actionTasks ?? []).some((t) => (t.processes ?? []).length > 0)
    )
  ) {
    fail(
      "quality.nonConformances: no open action task linked to a process (nonConformanceActionProcess)"
    );
  }

  const documentVersions = new Set<string>();
  for (const doc of q.qualityDocuments) {
    const where = `quality.qualityDocuments "${doc.name}" v${doc.version}`;
    seenQuality.documentStatus.add(doc.status);
    const key = `${doc.name}@${doc.version}`;
    if (documentVersions.has(key)) fail(`${where}: duplicate (name, version)`);
    documentVersions.add(key);
    if (doc.version < 0) fail(`${where}: version must be ≥ 0`);
    if (doc.status === "Active" && doc.steps.length < 2) {
      fail(`${where}: the Active document needs at least 2 steps`);
    }
    for (const step of doc.steps) {
      const stepWhere = `${where} step "${step.name}"`;
      if (step.type === "Measurement") {
        if (step.unitOfMeasureCode === undefined) {
          fail(`${stepWhere}: Measurement step needs a unitOfMeasureCode`);
        } else if (!UOM_CODES.has(step.unitOfMeasureCode)) {
          fail(
            `${stepWhere}: unitOfMeasureCode "${step.unitOfMeasureCode}" is not a standard unit of measure`
          );
        }
      } else if (step.unitOfMeasureCode !== undefined) {
        fail(`${stepWhere}: only Measurement steps take a unitOfMeasureCode`);
      }
      if (step.type === "List" && (step.listValues ?? []).length === 0) {
        fail(`${stepWhere}: List step needs listValues`);
      }
      if (
        step.minValue !== undefined &&
        step.maxValue !== undefined &&
        step.minValue > step.maxValue
      ) {
        fail(`${stepWhere}: minValue > maxValue`);
      }
    }
  }

  const gaugeKeys = new Set<string>();
  let activeMaster = false;
  for (const gauge of q.gauges) {
    const where = `quality.gauges "${gauge.key}"`;
    if (gaugeKeys.has(gauge.key)) fail(`${where}: duplicate gauge key`);
    gaugeKeys.add(gauge.key);
    if (!GAUGE_TYPE_NAMES.has(gauge.gaugeType)) {
      fail(
        `${where}: gaugeType "${gauge.gaugeType}" is not a bootstrap gauge type`
      );
    }
    if (gauge.shelf !== undefined) need("shelf", where, gauge.shelf);
    if (gauge.calibrationIntervalInMonths <= 0) {
      fail(`${where}: calibrationIntervalInMonths must be positive`);
    }
    if (gauge.acquiredOffset > 0)
      fail(`${where}: acquiredOffset is in the future`);
    let previous = gauge.acquiredOffset;
    for (const record of gauge.calibrations) {
      if (record.dateOffset < previous || record.dateOffset > 0) {
        fail(
          `${where}: calibration on ${record.dateOffset} is out of order (after acquisition, oldest first, not in the future)`
        );
      }
      previous = record.dateOffset;
    }
    const latest = gauge.calibrations.at(-1);
    const calibration =
      latest === undefined
        ? "Pending"
        : latest.result === "Pass"
          ? "In-Calibration"
          : "Out-of-Calibration";
    // The gauges view flips an overdue gauge to Out-of-Calibration; an
    // In-Calibration gauge must still be inside its interval (28-day months,
    // conservatively).
    if (
      calibration === "In-Calibration" &&
      latest !== undefined &&
      latest.dateOffset + 28 * gauge.calibrationIntervalInMonths <= 0
    ) {
      fail(`${where}: last Pass calibration is already past its interval`);
    }
    seenQuality.gaugeStatus.add(gauge.status);
    seenQuality.gaugeCalibration.add(calibration);
    if (gauge.role === "Master" && gauge.status === "Active")
      activeMaster = true;
  }
  if (!activeMaster) fail("quality.gauges: needs an Active Master gauge");

  for (const risk of q.risks) {
    const where = `quality.risks "${risk.title}"`;
    seenQuality.riskStatus.add(risk.status);
    seenQuality.riskSource.add(risk.source);
    seenQuality.riskType.add(risk.type);
    for (const [field, value] of [
      ["severity", risk.severity],
      ["likelihood", risk.likelihood]
    ] as const) {
      if (!Number.isInteger(value) || value < 1 || value > 5) {
        fail(`${where}: ${field} ${value} must be an integer 1–5`);
      }
    }
    switch (risk.source) {
      case "Customer":
        need("customer", where, risk.customer);
        break;
      case "Supplier":
        need("supplier", where, risk.supplier);
        break;
      case "Item":
        need("item", where, risk.item);
        break;
      case "Job":
        if (
          !risk.job.startsWith("job:") ||
          !documentRefs.has(risk.job, documentRefs.seenBy.risks)
        ) {
          fail(`${where}: unknown job ref "${risk.job}"`);
        }
        break;
      case "Work Center":
        need("workCenter", where, risk.workCenter);
        break;
      case "General":
        break;
    }
  }

  checkCoverage(fail, {
    ncrStatus: seenQuality.ncrStatus,
    ncrPriority: seenQuality.ncrPriority,
    ncrSource: seenQuality.ncrSource,
    ncrTaskStatus: seenQuality.ncrTaskStatus,
    qualityDocumentStatus: seenQuality.documentStatus,
    gaugeStatus: seenQuality.gaugeStatus,
    gaugeCalibrationStatus: seenQuality.gaugeCalibration,
    riskStatus: seenQuality.riskStatus,
    riskSource: seenQuality.riskSource,
    riskType: seenQuality.riskType
  });
}

export function changeOrders(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const seenChangeOrderStatus = new Set<string>();
  const seenChangeOrderTaskStatus = new Set<string>();
  for (const co of dataset.changeOrders.changeOrders) {
    const where = `changeOrders "${co.ref}"`;
    seenChangeOrderStatus.add(co.status);
    for (const affected of co.affectedItems) {
      need("item", where, affected.item);
      if (affected.changeType === "Revision" && !affected.revision) {
        fail(`${where}: Revision on "${affected.item}" has no revision spec`);
      }
      for (const edit of affected.revision?.bomEdits ?? []) {
        need("item", `${where} bomEdits`, edit.component);
      }
    }
    if (
      co.changeOrderType !== undefined &&
      !CO_TYPE_NAMES.has(co.changeOrderType)
    ) {
      fail(
        `${where}: changeOrderType "${co.changeOrderType}" is not a bootstrap changeOrderType`
      );
    }
    if (co.nonConformance !== undefined && !ix.ncrRefs.has(co.nonConformance)) {
      fail(`${where}: unknown NCR ref "${co.nonConformance}"`);
    }
    if (
      co.dueDateOffset !== undefined &&
      co.dueDateOffset < co.openDateOffset
    ) {
      fail(`${where}: dueDateOffset before openDateOffset`);
    }
    const actions = new Set<string>();
    for (const task of co.actionTasks ?? []) {
      const taskWhere = `${where} action "${task.action}"`;
      if (!CO_ACTION_NAMES.has(task.action)) {
        fail(`${taskWhere}: not a bootstrap changeOrderRequiredAction`);
      }
      if (actions.has(task.action))
        fail(`${taskWhere}: duplicate required action`);
      actions.add(task.action);
      seenChangeOrderTaskStatus.add(task.status);
      checkCompletion(
        fail,
        taskWhere,
        task.status,
        co.openDateOffset,
        task.completedOffset
      );
    }
  }
  checkCoverage(fail, {
    changeOrderStatus: seenChangeOrderStatus,
    changeOrderTaskStatus: seenChangeOrderTaskStatus
  });
}

type InvoiceFacts = {
  party: string;
  /** Σ line quantity × price — what the salesInvoices/purchaseInvoices views total. */
  total: number;
  issued: number;
  status: string;
  currencyCode: string;
};

/** The element types each end of a seeded link may have (ERP `allowedLinkEnds`). */
const LINK_ENDS: Record<
  ProjectElementLinkSpec["type"] | "feeds",
  { from: string[] | null; to: string[] | null }
> = {
  satisfies: { from: ["System", "Function"], to: ["Requirement"] },
  verifies: { from: ["Test Case"], to: ["Requirement"] },
  derives: { from: ["Requirement"], to: ["Requirement"] },
  implements: { from: ["Task"], to: ["System", "Function", "Requirement"] },
  blocks: { from: null, to: null },
  precedes: { from: null, to: null },
  "relates to": { from: null, to: null },
  feeds: { from: ["Parameter"], to: ["Parameter"] }
};

/**
 * The Phase 1b element fields of one project: a Parameter's children are
 * Parameters and it links no part, type-specific fields sit on their type,
 * refs (item, actual Parameter, formula, links) resolve, a Capitalize
 * project names its CIP class.
 */
function projectElementChecks(
  ctx: ValidationCtx,
  project: ProjectSpec,
  where: string
): void {
  const { ix, fail } = ctx;
  const typeOf = new Map(project.elements.map((e) => [e.key, e.type]));
  const listed = new Set<string>();
  for (const element of project.elements) {
    const at = `${where} element "${element.key}"`;
    const parentType = element.parentKey
      ? typeOf.get(element.parentKey)
      : undefined;
    if (parentType === "Parameter" && element.type !== "Parameter") {
      fail(`${at}: a Parameter's children must be Parameters`);
    }
    if (
      element.type === "Parameter" &&
      (element.item || element.isFinalAsset)
    ) {
      fail(`${at}: a Parameter links no part and is never a final asset`);
    }
    if (element.item && !ix.refs.item.has(element.item)) {
      fail(`${at}: unknown item "${element.item}"`);
    }
    if (element.isFinalAsset && project.costTreatment !== "Capitalize") {
      fail(`${at}: a final asset needs a Capitalize project`);
    }
    if (element.requirement && element.type !== "Requirement") {
      fail(`${at}: requirement fields on a ${element.type}`);
    }
    if (element.verdict && element.type !== "Test Case") {
      fail(`${at}: a verdict on a ${element.type}`);
    }
    const materialItems = new Set<string>();
    for (const material of element.materials ?? []) {
      const where = `${at} material "${material.item}"`;
      if (element.type === "Parameter") fail(`${where}: on a Parameter`);
      if (!ix.refs.item.has(material.item)) fail(`${where}: unknown item`);
      else if (ix.isTracked(material.item)) fail(`${where}: a tracked item`);
      if (materialItems.has(material.item)) fail(`${where}: listed twice`);
      materialItems.add(material.item);
      if (!(material.quantity > 0)) fail(`${where}: quantity must be positive`);
    }
    if (element.parameter && element.type !== "Parameter") {
      fail(`${at}: parameter fields on a ${element.type}`);
    }
    const requirement = element.requirement;
    if (
      requirement?.operator === "Range" &&
      requirement.upperTarget === undefined
    ) {
      fail(`${at}: a Range target needs an upper target`);
    }
    if (
      requirement?.actualParameter !== undefined &&
      !(
        listed.has(requirement.actualParameter) &&
        typeOf.get(requirement.actualParameter) === "Parameter"
      )
    ) {
      fail(
        `${at}: actual parameter "${requirement.actualParameter}" is not a Parameter listed before it`
      );
    }
    const parameter = element.parameter;
    if (parameter?.source === "Formula") {
      const refs = [...(parameter.formula ?? "").matchAll(/\{([^}]+)\}/g)];
      if (refs.length === 0) fail(`${at}: a Formula Parameter needs a formula`);
      for (const [, key] of refs) {
        if (typeOf.get(key!) !== "Parameter" || key === element.key) {
          fail(`${at}: formula ref "${key}" is not another Parameter`);
        }
      }
    }
    if (parameter?.source === "Item") {
      fail(`${at}: the Item source is not seeded (it needs a custom field)`);
    }
    if (element.isControlAccount && element.earnedValueTechnique) {
      fail(`${at}: a control account takes no earned value technique`);
    }
    if (
      element.startOffset !== undefined &&
      element.targetOffset !== undefined &&
      element.targetOffset < element.startOffset
    ) {
      fail(`${at}: the target date is before the start date`);
    }
    if (element.earnedValueTechnique) {
      // The nearest control account above it makes it a work package.
      let parentKey = element.parentKey;
      const seen = new Set<string>();
      let found = false;
      while (parentKey && !seen.has(parentKey)) {
        seen.add(parentKey);
        const parent = project.elements.find((e) => e.key === parentKey);
        if (parent?.isControlAccount) found = true;
        parentKey = found ? undefined : parent?.parentKey;
      }
      if (!found || element.type === "Parameter") {
        fail(
          `${at}: an earned value technique needs a chargeable element below a control account`
        );
      }
    }
    if (
      element.earnedValuePercent !== undefined &&
      element.earnedValueTechnique !== "Percent Complete"
    ) {
      fail(`${at}: a percent complete without the Percent Complete technique`);
    }
    for (const value of [
      parameter?.allocationPercent,
      parameter?.contingencyPercent,
      element.earnedValuePercent
    ]) {
      if (value !== undefined && (value < 0 || value > 100)) {
        fail(`${at}: a percent outside 0–100`);
      }
    }
    listed.add(element.key);
  }
  if (project.costTreatment === "Capitalize" && !project.fixedAssetClass) {
    fail(`${where}: a Capitalize project needs its CIP fixedAssetClass`);
  }
  const linkKeys = new Set<string>();
  for (const link of project.links ?? []) {
    const at = `${where} link ${link.from} ${link.type} ${link.to}`;
    const from = typeOf.get(link.from);
    const to = typeOf.get(link.to);
    if (!from || !to) {
      fail(`${at}: unknown element`);
      continue;
    }
    if (link.from === link.to) fail(`${at}: links an element to itself`);
    const ends = LINK_ENDS[link.type];
    if (
      (ends.from && !ends.from.includes(from)) ||
      (ends.to && !ends.to.includes(to))
    ) {
      fail(`${at}: a ${link.type} link cannot run from a ${from} to a ${to}`);
    }
    const key = `${link.from} ${link.type} ${link.to}`;
    if (linkKeys.has(key)) fail(`${at}: duplicate link`);
    linkKeys.add(key);
  }
}

export function accounting(ctx: ValidationCtx): void {
  const { dataset, ix, fail } = ctx;
  const customers = ix.refs.customer;
  const suppliers = ix.refs.supplier;
  const a = dataset.accounting;

  const salesInvoices = new Map<string, InvoiceFacts>();
  for (const opp of [
    ...dataset.sales.opportunities,
    ...dataset.sales.releasedOrders
  ]) {
    const inv = opp.invoice;
    if (inv?.key === undefined) continue;
    salesInvoices.set(inv.key, {
      party: opp.customer,
      total: inv.lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0),
      issued: inv.dateIssuedOffset,
      status: inv.status,
      currencyCode: "USD"
    });
  }
  const purchaseInvoices = new Map<string, InvoiceFacts>();
  for (const po of dataset.purchasing.purchaseOrders) {
    if (po.source !== "direct" || po.invoice?.key === undefined) continue;
    purchaseInvoices.set(po.invoice.key, {
      party: po.supplier,
      total: po.invoice.lines.reduce(
        (s, l) => s + l.quantity * l.supplierUnitPrice,
        0
      ),
      issued: po.invoice.dateIssuedOffset,
      status: po.invoice.status,
      currencyCode: po.invoice.currencyCode
    });
  }
  const invoiceIn = (sales: boolean) =>
    sales ? salesInvoices : purchaseInvoices;
  const invoiceLabel = (sales: boolean, key: string) =>
    `${sales ? "sinv" : "pinv"}:${key}`;
  const settled = new Map<string, number>();
  const partialDates = new Map<string, number[]>();
  const settle = (label: string, amount: number, dateOffset: number) => {
    settled.set(label, (settled.get(label) ?? 0) + amount);
    partialDates.set(label, [...(partialDates.get(label) ?? []), dateOffset]);
  };

  const projectKeys = new Set<string>();
  const projectNames = new Set<string>();
  for (const project of a.projects) {
    const where = `accounting.projects "${project.key}"`;
    if (projectKeys.has(project.key)) fail(`${where}: duplicate key`);
    if (projectNames.has(project.name))
      fail(`${where}: duplicate name "${project.name}" (unique per company)`);
    projectKeys.add(project.key);
    projectNames.add(project.name);
    const link = project.purchaseInvoiceLine;
    if (link) {
      const po = dataset.purchasing.purchaseOrders.find(
        (p) => p.source === "direct" && p.invoice?.key === link.invoiceKey
      );
      if (!po || po.source !== "direct" || !po.invoice) {
        fail(`${where}: unknown purchase invoice key "${link.invoiceKey}"`);
      } else if (
        po.invoice.lines.filter((l) => l.item === link.item).length !== 1
      ) {
        fail(
          `${where}: purchase invoice "${link.invoiceKey}" has no single line for "${link.item}"`
        );
      }
    }
  }
  if (a.projects.length < 2) fail("accounting.projects: expected at least 2");

  // The workspace: identifiers, milestones, the element tree and the timesheet.
  const identifiers = new Set<string>();
  const elementKeys = new Map<string, Set<string>>();
  const projectStatus = new Map<string, string>();
  for (const project of a.projects) {
    const where = `accounting.projects "${project.key}"`;
    projectStatus.set(project.key, project.status);
    if (!/^[A-Z][A-Z0-9]{1,5}$/.test(project.identifier)) {
      fail(`${where}: identifier "${project.identifier}" is not 2–6 capitals`);
    }
    if (identifiers.has(project.identifier)) {
      fail(`${where}: duplicate identifier "${project.identifier}"`);
    }
    identifiers.add(project.identifier);

    const milestoneKeys = new Set<string>();
    for (const milestone of project.milestones) {
      if (milestoneKeys.has(milestone.key)) {
        fail(`${where}: duplicate milestone "${milestone.key}"`);
      }
      milestoneKeys.add(milestone.key);
      if (milestone.endOffset < milestone.startOffset) {
        fail(`${where}: milestone "${milestone.key}" ends before it starts`);
      }
    }
    if (project.milestones.length < 2) {
      fail(`${where}: expected at least 2 milestones`);
    }

    const keys = new Set<string>();
    const depth = new Map<string, number>();
    for (const element of project.elements) {
      const at = `${where} element "${element.key}"`;
      if (keys.has(element.key)) fail(`${at}: duplicate key`);
      if (element.parentKey !== undefined) {
        const parentDepth = depth.get(element.parentKey);
        if (parentDepth === undefined) {
          fail(`${at}: parent "${element.parentKey}" is not listed before it`);
        } else {
          depth.set(element.key, parentDepth + 1);
        }
      } else {
        depth.set(element.key, 1);
      }
      if (
        element.milestone !== undefined &&
        !milestoneKeys.has(element.milestone)
      ) {
        fail(`${at}: unknown milestone "${element.milestone}"`);
      }
      if ((element.budget ?? 0) < 0 || (element.estimatedHours ?? 0) < 0) {
        fail(`${at}: negative budget or estimated hours`);
      }
      keys.add(element.key);
    }
    elementKeys.set(project.key, keys);
    projectElementChecks(ctx, project, where);
    if (project.elements.length < 8) {
      fail(`${where}: expected at least 8 elements`);
    }
    if (Math.max(0, ...depth.values()) < 3) {
      fail(`${where}: expected an element tree 3 levels deep`);
    }
  }

  const laborCategoryNames = new Set<string>();
  for (const category of a.laborCategories) {
    if (laborCategoryNames.has(category.name)) {
      fail(`accounting.laborCategories "${category.name}": duplicate name`);
    }
    laborCategoryNames.add(category.name);
    if (category.costRate < 0) {
      fail(`accounting.laborCategories "${category.name}": negative cost rate`);
    }
  }
  if (a.laborCategories.length === 0) {
    fail("accounting.laborCategories: must not be empty");
  }

  // A week-0 day after the anchor is pulled back to the anchor, so two
  // week-0 entries on one timesheet row could land in one cell.
  const timesheetCells = new Set<string>();
  for (const [index, entry] of a.timesheetEntries.entries()) {
    const where = `accounting.timesheetEntries[${index}]`;
    if (!elementKeys.get(entry.project)?.has(entry.element)) {
      fail(`${where}: unknown element "${entry.project}:${entry.element}"`);
    }
    if (projectStatus.get(entry.project) !== "Released") {
      fail(`${where}: project "${entry.project}" is not Released`);
    }
    if (!laborCategoryNames.has(entry.laborCategory)) {
      fail(`${where}: unknown labor category "${entry.laborCategory}"`);
    }
    if (entry.hours <= 0) fail(`${where}: hours must be positive`);
    const row = `${entry.project}:${entry.element}:${entry.laborCategory}`;
    const cell =
      entry.week === 0 ? `0:${row}` : `${entry.week}:${entry.weekday}:${row}`;
    if (timesheetCells.has(cell)) {
      fail(`${where}: shares a timesheet cell with an earlier entry`);
    }
    timesheetCells.add(cell);
  }
  for (const status of ["Draft", "Submitted"] as const) {
    if (!a.timesheetEntries.some((entry) => entry.status === status)) {
      fail(`accounting.timesheetEntries: no ${status} entry`);
    }
  }
  if (!a.projects.some((p) => p.purchaseInvoiceLine)) {
    fail("accounting.projects: no project codes a purchase invoice line");
  }

  const custom = a.customDimension;
  if (BOOTSTRAP_DIMENSION_NAMES.has(custom.name)) {
    fail(
      `accounting.customDimension: "${custom.name}" collides with a bootstrap dimension`
    );
  }
  if (new Set(custom.values).size !== custom.values.length) {
    fail("accounting.customDimension: duplicate value");
  }
  if (custom.values.length < 2) {
    fail("accounting.customDimension: expected at least 2 values");
  }

  const journalEntryIds = new Set<string>();
  const seenJournalStatus = new Set<string>();
  let postedDimensionTags = 0;
  const needEntryId = (where: string, id: string) => {
    if (journalEntryIds.has(id))
      fail(`${where}: duplicate journalEntryId "${id}"`);
    journalEntryIds.add(id);
  };
  for (const entry of a.journalEntries) {
    const where = `accounting.journalEntries "${entry.ref}"`;
    needEntryId(where, entry.journalEntryId);
    seenJournalStatus.add(entry.status);
    const net = journalImbalance(entry);
    // Stricter than the app's manual-journal 0.001 (accounting.service.ts):
    // authored amounts are exact, so any residual is an authoring error.
    if (Math.abs(net) > EPSILON) {
      fail(`${where}: entry does not balance (net ${net})`);
    }
    if (entry.lines.length < 2) fail(`${where}: needs at least two lines`);
    // The period-open trigger rejects ANY journal dated in a Closed period;
    // posted work belongs in an Open one.
    const minOffset =
      entry.status === "Draft" ? NOT_CLOSED_MIN_OFFSET : OPEN_PERIOD_MIN_OFFSET;
    if (entry.postingOffset > 0 || entry.postingOffset < minOffset) {
      fail(
        `${where}: postingOffset ${entry.postingOffset} outside [${minOffset}, 0] (seeded period close state)`
      );
    }
    const references = entry.lines.map((l) => l.journalLineReference);
    for (const line of entry.lines) {
      if ((line.accountClass === undefined) === (line.account === undefined)) {
        fail(
          `${where}: a line must name exactly one of accountClass / account`
        );
      } else if (lineClass(line) === undefined) {
        fail(`${where}: unknown GL account "${line.account}"`);
      }
      if (!line.dimensions?.length) continue;
      if (
        references.filter((r) => r === line.journalLineReference).length !== 1
      ) {
        fail(
          `${where}: a dimension-tagged line needs a unique journalLineReference ("${line.journalLineReference}")`
        );
      }
      const dims = new Set<string>();
      for (const tag of line.dimensions) {
        if (dims.has(tag.dimension))
          fail(
            `${where}: dimension "${tag.dimension}" tagged twice on one line`
          );
        dims.add(tag.dimension);
        if (tag.dimension === "Project") {
          if (!projectKeys.has(tag.value))
            fail(`${where}: unknown project "${tag.value}"`);
        } else if (tag.dimension !== custom.name) {
          fail(`${where}: unknown dimension "${tag.dimension}"`);
        } else if (!custom.values.includes(tag.value)) {
          fail(`${where}: "${tag.value}" is not a ${custom.name} value`);
        }
        if (entry.status === "Posted") postedDimensionTags++;
      }
    }
    if ((entry.status === "Reversed") !== (entry.reversal !== undefined)) {
      fail(
        `${where}: a reversal entry is required exactly when status is Reversed`
      );
    }
    if (entry.reversal) {
      needEntryId(where, entry.reversal.journalEntryId);
      if (
        entry.reversal.postingOffset < entry.postingOffset ||
        entry.reversal.postingOffset > 0
      ) {
        fail(
          `${where}: reversal postingOffset ${entry.reversal.postingOffset} must fall between the original's and today`
        );
      }
    }
  }
  checkCoverage(fail, { journalStatus: seenJournalStatus });
  if (postedDimensionTags === 0) {
    fail("accounting.journalEntries: no Posted line carries a dimension tag");
  }

  const memos = new Map<
    string,
    { party: string; direction: string; amount: number; dateOffset: number }
  >();
  const seenDirections = new Set<string>();
  for (const memo of a.memos) {
    const where = `accounting.memos "${memo.key}"`;
    seenDirections.add(memo.direction);
    const sales = memo.direction === "Credit";
    const party = sales ? memo.customer : memo.supplier;
    if (!party || (sales ? memo.supplier : memo.customer) !== undefined) {
      fail(
        `${where}: a ${memo.direction} memo names exactly one ${sales ? "customer" : "supplier"}`
      );
      continue;
    }
    if (!(sales ? customers : suppliers).has(party))
      fail(`${where}: unknown ${sales ? "customer" : "supplier"} "${party}"`);
    const invoice = invoiceIn(sales).get(memo.invoiceKey);
    if (!invoice) {
      fail(
        `${where}: unknown invoice key "${invoiceLabel(sales, memo.invoiceKey)}"`
      );
      continue;
    }
    if (invoice.party !== party)
      fail(
        `${where}: party "${party}" does not match the invoice's "${invoice.party}"`
      );
    if (invoice.currencyCode !== "USD")
      fail(`${where}: memos settle base-currency (USD) invoices only`);
    if (
      memo.amount <= 0 ||
      round(memo.amount, USD_DECIMALS) > round(invoice.total, USD_DECIMALS)
    )
      fail(
        `${where}: amount ${memo.amount} outside (0, invoice total ${invoice.total}]`
      );
    if (
      memo.dateOffset < invoice.issued ||
      memo.dateOffset > 0 ||
      memo.dateOffset < OPEN_PERIOD_MIN_OFFSET
    ) {
      fail(
        `${where}: dateOffset ${memo.dateOffset} must fall between the invoice's issue date and today`
      );
    }
    memos.set(memo.key, {
      party,
      direction: memo.direction,
      amount: memo.amount,
      dateOffset: memo.dateOffset
    });
  }
  checkCoverage(fail, { memoDirection: seenDirections });

  const seenTypes = new Set<string>();
  const memoConsumed = new Map<string, number>();
  for (const payment of a.payments) {
    const where = `accounting.payments "${payment.key}"`;
    if (payment.status === "Draft") {
      // Checked with the open invoices in rules/postings.ts.
      continue;
    }
    seenTypes.add(payment.type);
    const sales = payment.type === "Receipt";
    const party = sales ? payment.customer : payment.supplier;
    if (!party || (sales ? payment.supplier : payment.customer) !== undefined) {
      fail(
        `${where}: a ${payment.type} names exactly one ${sales ? "customer" : "supplier"}`
      );
      continue;
    }
    if (!(sales ? customers : suppliers).has(party))
      fail(`${where}: unknown ${sales ? "customer" : "supplier"} "${party}"`);
    if (payment.amount < 0) fail(`${where}: negative amount`);
    const applied = payment.applies.reduce((s, x) => s + x.amount, 0);
    if (round(applied, USD_DECIMALS) !== round(payment.amount, USD_DECIMALS)) {
      fail(
        `${where}: applications total ${applied} but the payment is ${payment.amount}`
      );
    }
    if (payment.amount === 0 && !payment.credits?.length) {
      fail(`${where}: a zero-cash payment must carry credit applications`);
    }
    if (payment.dateOffset > 0 || payment.dateOffset < OPEN_PERIOD_MIN_OFFSET) {
      fail(
        `${where}: dateOffset ${payment.dateOffset} outside [${OPEN_PERIOD_MIN_OFFSET}, 0]`
      );
    }
    const checkTarget = (invoiceKey: string, amount: number) => {
      const invoice = invoiceIn(sales).get(invoiceKey);
      const label = invoiceLabel(sales, invoiceKey);
      if (!invoice) {
        fail(`${where}: unknown invoice key "${label}"`);
        return;
      }
      if (invoice.party !== party)
        fail(
          `${where}: party "${party}" does not match ${label}'s "${invoice.party}"`
        );
      if (invoice.currencyCode !== "USD")
        fail(
          `${where}: ${label} is not base currency — seeded settlements are USD only`
        );
      if (amount <= 0) fail(`${where}: non-positive application to ${label}`);
      if (payment.dateOffset < invoice.issued) {
        fail(
          `${where}: dateOffset ${payment.dateOffset} precedes ${label}'s issue date ${invoice.issued}`
        );
      }
      settle(label, amount, payment.dateOffset);
    };
    for (const apply of payment.applies)
      checkTarget(apply.invoiceKey, apply.amount);
    for (const credit of payment.credits ?? []) {
      const memo = memos.get(credit.memoKey);
      if (!memo) {
        fail(`${where}: unknown memo "${credit.memoKey}"`);
        continue;
      }
      if (
        memo.direction !== (sales ? "Credit" : "Debit") ||
        memo.party !== party
      ) {
        fail(
          `${where}: memo "${credit.memoKey}" must be a ${sales ? "Credit" : "Debit"} memo of "${party}"`
        );
      }
      if (payment.dateOffset < memo.dateOffset) {
        fail(`${where}: applies memo "${credit.memoKey}" before it was posted`);
      }
      memoConsumed.set(
        credit.memoKey,
        (memoConsumed.get(credit.memoKey) ?? 0) + credit.amount
      );
      checkTarget(credit.invoiceKey, credit.amount);
    }
  }
  checkCoverage(fail, { paymentType: seenTypes });
  for (const [key, consumed] of memoConsumed) {
    const memo = memos.get(key);
    if (
      memo &&
      round(consumed, USD_DECIMALS) > round(memo.amount, USD_DECIMALS)
    ) {
      fail(
        `accounting.memos "${key}": applied ${consumed} exceeds its amount ${memo.amount}`
      );
    }
  }
  // The invoice views derive status from settlements, so the authored status
  // and the settled total must agree.
  for (const sales of [true, false]) {
    for (const [key, invoice] of invoiceIn(sales)) {
      const label = invoiceLabel(sales, key);
      const paid = round(settled.get(label) ?? 0, USD_DECIMALS);
      const total = round(invoice.total, USD_DECIMALS);
      if (paid > total) {
        fail(
          `accounting: ${label} is over-settled (${paid} of ${invoice.total})`
        );
      }
      const fullyCredited =
        invoice.status === "Credit Note Issued" ||
        invoice.status === "Debit Note Issued";
      if ((invoice.status === "Paid" || fullyCredited) && paid !== total) {
        fail(
          `accounting: ${label} is ${invoice.status} but settled ${paid} of ${invoice.total}`
        );
      } else if (invoice.status === "Partially Paid") {
        if (paid <= 0 || paid >= total) {
          fail(
            `accounting: ${label} is Partially Paid but settled ${paid} of ${invoice.total}`
          );
        }
        if ((partialDates.get(label) ?? []).some((d) => d >= 0)) {
          fail(`accounting: ${label}'s partial payment must predate today`);
        }
      } else if (invoice.status !== "Paid" && !fullyCredited && paid !== 0) {
        fail(
          `accounting: ${label} is ${invoice.status} yet carries settlements (the view would re-derive its status)`
        );
      }
    }
  }

  const seenTaskStatus = new Set<string>();
  const taskDefinitions = new Set<string>();
  for (const task of a.closeTasks) {
    const where = `accounting.closeTasks "${task.definition}"`;
    if (!CLOSE_TASK_DEFINITION_NAMES.has(task.definition))
      fail(`${where}: not a bootstrap periodCloseTaskDefinition`);
    if (taskDefinitions.has(task.definition))
      fail(`${where}: duplicate (unique per period + definition)`);
    taskDefinitions.add(task.definition);
    seenTaskStatus.add(task.status);
    if ((task.status === "Skipped") !== Boolean(task.skippedReason)) {
      fail(`${where}: skippedReason is required exactly when Skipped`);
    }
  }
  checkCoverage(fail, { periodCloseTaskStatus: seenTaskStatus });

  const eurPo = dataset.purchasing.purchaseOrders.find(
    (p) => p.source === "direct" && p.currencyCode === "EUR"
  );
  const overrideCodes = new Set<string>();
  for (const override of a.exchangeRateOverrides) {
    const where = `accounting.exchangeRateOverrides "${override.currencyCode}"`;
    if (overrideCodes.has(override.currencyCode))
      fail(`${where}: duplicate (unique per company + currency)`);
    overrideCodes.add(override.currencyCode);
    if (override.currencyCode === "USD")
      fail(`${where}: the base currency needs no rate`);
    if (!(override.rate > 0)) fail(`${where}: rate must be positive`);
    const poRate =
      eurPo?.source === "direct" && override.currencyCode === "EUR"
        ? eurPo.exchangeRate
        : undefined;
    // Same direction as the document snapshot (foreign units per base unit):
    // an inverted rate would be ~1/rate, far outside this band.
    if (poRate !== undefined && Math.abs(override.rate / poRate - 1) > 0.05) {
      fail(
        `${where}: rate ${override.rate} disagrees with the EUR order's ${poRate}`
      );
    }
    // Rates are units of the foreign currency per 1 USD, and a euro is worth
    // more than a dollar — so a EUR rate at or above 1 is the inverted
    // (USD-per-EUR) quote, which halves-and-doubles every converted amount.
    if (
      override.currencyCode === "EUR" &&
      !(override.rate > 0.5 && override.rate < 1)
    ) {
      fail(
        `${where}: rate ${override.rate} is not EUR per 1 USD (expected ~0.9 — is it inverted?)`
      );
    }
  }
  if (
    eurPo?.source === "direct" &&
    eurPo.exchangeRate !== undefined &&
    !(eurPo.exchangeRate > 0.5 && eurPo.exchangeRate < 1)
  ) {
    fail(
      `purchasing EUR order: exchangeRate ${eurPo.exchangeRate} is not EUR per 1 USD (expected ~0.9 — is it inverted?)`
    );
  }
  if (!overrideCodes.has("EUR")) {
    fail("accounting.exchangeRateOverrides: no EUR rate for the FX showcase");
  }

  const seenAssetStatus = new Set<string>();
  for (const asset of a.fixedAssets) {
    const where = `accounting.fixedAssets "${asset.key}"`;
    seenAssetStatus.add(asset.status);
    const base = asset.acquisitionCost * (1 - asset.residualValuePercent / 100);
    if (asset.accumulatedDepreciation > base + 0.005) {
      fail(
        `${where}: accumulatedDepreciation exceeds the depreciable base ${base}`
      );
    }
    if (asset.depreciationCharge !== undefined && asset.status !== "Active") {
      fail(`${where}: only Active assets are in the depreciation run`);
    }
    if ((asset.status === "Disposed") !== (asset.disposal !== undefined)) {
      fail(`${where}: a disposal is required exactly when status is Disposed`);
    }
    if (asset.disposal) {
      const d = asset.disposal;
      if (
        asset.acquisitionOffset === null ||
        d.dateOffset < asset.acquisitionOffset ||
        d.dateOffset > 0 ||
        d.dateOffset < OPEN_PERIOD_MIN_OFFSET
      ) {
        fail(
          `${where}: disposal dateOffset ${d.dateOffset} must fall between acquisition and today`
        );
      }
      if (d.saleProceeds < 0) fail(`${where}: negative sale proceeds`);
    }
    const uop = asset.depreciationMethod === "Units of Production";
    if (uop !== (asset.assetLifetimeUsage !== undefined)) {
      fail(
        `${where}: assetLifetimeUsage is required exactly for Units of Production`
      );
    }
    if (asset.usageLogs && !uop) {
      fail(`${where}: usage logs belong to Units of Production assets`);
    }
    const months = new Set<number>();
    for (const log of asset.usageLogs ?? []) {
      if (log.monthsBack < 1 || months.has(log.monthsBack)) {
        fail(
          `${where}: usage log monthsBack ${log.monthsBack} must be ≥ 1 and unique`
        );
      }
      months.add(log.monthsBack);
      // Month anchor−m starts no earlier than −(30 + 31m).
      if (
        asset.depreciationStartOffset === null ||
        asset.depreciationStartOffset > -(30 + 31 * log.monthsBack)
      ) {
        fail(
          `${where}: usage log ${log.monthsBack} month(s) back predates depreciation start`
        );
      }
      if (log.unitsProduced <= 0) fail(`${where}: non-positive unitsProduced`);
    }
    if (uop && asset.assetLifetimeUsage) {
      // buildDepreciationLines: min(round(base / lifetime × units), remaining),
      // from the log whose periodEnd is the run's (monthsBack 1).
      const runLog = asset.usageLogs?.find((l) => l.monthsBack === 1);
      const expected = runLog
        ? Math.min(
            round(
              (base / asset.assetLifetimeUsage) * runLog.unitsProduced,
              USD_DECIMALS
            ),
            round(base - asset.accumulatedDepreciation, USD_DECIMALS)
          )
        : 0;
      const charge = round(asset.depreciationCharge ?? 0, USD_DECIMALS);
      if (charge !== expected) {
        fail(
          `${where}: depreciationCharge ${asset.depreciationCharge ?? 0} but the app computes ${expected}`
        );
      }
    }
  }
  checkCoverage(fail, { fixedAssetStatus: seenAssetStatus });
}

// Re-derives tier 09's GL with its own builders (helpers/posting-journals.ts).

// defaultReportRange: the current month plus the five before it — never shorter than this.
const SCRAP_REPORT_MIN_OFFSET = -150;

// Invoice statuses whose balance the open-balance RPCs still carry (Paid,
// Voided and fully credited ones net to zero; Draft is not posted).
const OPEN_INVOICE_STATUSES = new Set([
  "Submitted",
  "Open",
  "Overdue",
  "Partially Paid"
]);

function agingBucket(dueDateOffset: number | undefined): string {
  if (dueDateOffset === undefined || dueDateOffset >= 0) return "Current";
  const pastDue = -dueDateOffset;
  if (pastDue <= 30) return "1-30";
  if (pastDue <= 60) return "31-60";
  if (pastDue <= 90) return "61-90";
  return "90+";
}

export function postings(ctx: ValidationCtx): void {
  const { dataset, fail } = ctx;
  const a = dataset.accounting;
  const items = new Map(
    allItemSpecs(dataset.items).map((item) => [item.readableId, item])
  );
  const itemFacts = (readableId: string) => {
    const item = items.get(readableId);
    return {
      replenishmentSystem: item?.replenishment ?? "Buy",
      itemTrackingType: item?.trackingType ?? "Inventory",
      standardCost: item?.standardCost ?? 0
    };
  };
  const check = (where: string, build: () => PostingJournal) => {
    let journal: PostingJournal;
    try {
      journal = build();
    } catch (error) {
      fail(`${where}: ${(error as Error).message}`);
      return;
    }
    if (!isBalanced(journal)) {
      fail(
        `${where}: generated journal does not balance (net ${postingImbalance(journal)})`
      );
    }
  };
  const openPeriod = (where: string, offset: number) => {
    if (offset > 0 || offset < OPEN_PERIOD_MIN_OFFSET) {
      fail(
        `${where}: posting offset ${offset} outside [${OPEN_PERIOD_MIN_OFFSET}, 0] — its journal needs an Open period`
      );
    }
  };

  // Stocked items carry a unit cost (valuation, COGS fallback).
  for (const [readableId, item] of items) {
    if ((item.trackingType ?? "Inventory") === "Non-Inventory") continue;
    if (!((item.standardCost ?? 0) > 0)) {
      fail(
        `items "${readableId}": a stocked item needs standardCost > 0 (itemCost.unitCost)`
      );
    }
  }

  const openByCustomer = new Set<string>();
  const seenBuckets = new Set<string>();
  for (const opp of [
    ...dataset.sales.opportunities,
    ...dataset.sales.releasedOrders
  ]) {
    const invoice = opp.invoice;
    if (invoice && invoice.status !== "Draft") {
      const where = `sales invoice "${invoice.ref}"`;
      openPeriod(where, invoice.dateIssuedOffset);
      const journal = () =>
        salesInvoiceJournal({
          invoiceReadableId: invoice.ref,
          documentId: invoice.ref,
          lines: invoice.lines.map((line) => ({
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            salesOrderLineId: line.item
          }))
        });
      check(where, journal);
      if (invoice.status === "Voided") {
        check(`${where} void`, () => voidJournal(journal(), invoice.ref));
      }
      if (OPEN_INVOICE_STATUSES.has(invoice.status)) {
        openByCustomer.add(opp.customer);
        seenBuckets.add(agingBucket(invoice.dueDateOffset));
      }
    }
    const shipment = opp.shipment;
    if (shipment?.status === "Posted" && shipment.postedOffset !== undefined) {
      const where = `shipment "${shipment.ref}"`;
      openPeriod(where, shipment.postedOffset);
      check(where, () =>
        shipmentJournal({
          shipmentReadableId: shipment.ref,
          lines: shipment.lines
            .filter(
              (line) =>
                line.shippedQuantity > 0 &&
                itemFacts(line.item).itemTrackingType !== "Non-Inventory"
            )
            .map((line) => {
              const facts = itemFacts(line.item);
              return {
                quantity: line.shippedQuantity,
                cost: line.shippedQuantity * facts.standardCost,
                shipmentLineId: line.item,
                replenishmentSystem: facts.replenishmentSystem,
                itemTrackingType: facts.itemTrackingType
              };
            })
        })
      );
    }
  }
  checkCoverage(fail, { arAgingBucket: seenBuckets });

  const scrapOffsets = dataset.inventory.onHandTracked.flatMap((tracked) =>
    tracked.entities.flatMap((entity) =>
      entity.scrap ? [entity.scrap.dateOffset] : []
    )
  );
  if (!scrapOffsets.some((offset) => offset >= SCRAP_REPORT_MIN_OFFSET)) {
    fail(
      `inventory.onHandTracked: no scrapped lot in the last ${-SCRAP_REPORT_MIN_OFFSET} days (Reports › Scrap opens on the trailing six months)`
    );
  }
  for (const tracked of dataset.inventory.onHandTracked) {
    for (const entity of tracked.entities) {
      if (!entity.scrap) continue;
      const where = `scrap of "${entity.readableId}"`;
      openPeriod(where, entity.scrap.dateOffset);
      const facts = itemFacts(tracked.item);
      check(where, () =>
        scrapJournal({
          description: `Scrap — ${entity.scrap!.comment}`,
          quantity: entity.quantity,
          cost: entity.quantity * facts.standardCost,
          replenishmentSystem: facts.replenishmentSystem,
          itemTrackingType: facts.itemTrackingType
        })
      );
    }
  }

  const openBySupplier = new Set<string>();
  for (const po of dataset.purchasing.purchaseOrders) {
    if (po.source !== "direct") continue;
    const receipt = po.receipt;
    const postedReceipt =
      receipt?.status === "Posted" && receipt.postedOffset !== undefined
        ? { ...receipt, postedOffset: receipt.postedOffset }
        : null;
    if (postedReceipt) {
      const where = `receipt "${postedReceipt.ref}"`;
      openPeriod(where, postedReceipt.postedOffset);
      check(where, () =>
        receiptJournal({
          receiptReadableId: postedReceipt.ref,
          lines: postedReceipt.lines
            .filter((line) => line.receivedQuantity > 0)
            .map((line) => ({
              quantity: line.receivedQuantity,
              cost: line.receivedQuantity * line.unitPrice,
              purchaseOrderLineId: line.item,
              ...itemFacts(line.item)
            }))
        })
      );
    }
    const invoice = po.invoice;
    if (!invoice || invoice.status === "Draft") continue;
    const where = `purchase invoice "${invoice.ref}"`;
    openPeriod(where, invoice.dateIssuedOffset);
    if (invoice.currencyCode !== "USD") {
      fail(
        `${where}: a posted purchase invoice must be base currency (USD) — its journal is base-only`
      );
    }
    const journal = () =>
      purchaseInvoiceJournal({
        invoiceReadableId: invoice.ref,
        lines: invoice.lines.map((line) => {
          const received =
            postedReceipt &&
            postedReceipt.postedOffset <= invoice.dateIssuedOffset
              ? postedReceipt.lines.find((r) => r.item === line.item)
              : undefined;
          return {
            quantity: line.quantity,
            unitCost: line.supplierUnitPrice,
            purchaseOrderLineId: line.item,
            receivedQuantity: received?.receivedQuantity ?? 0,
            receiptUnitCost: received?.unitPrice ?? null
          };
        })
      });
    check(where, journal);
    if (invoice.status === "Voided") {
      check(`${where} void`, () => voidJournal(journal(), invoice.ref));
    }
    if (OPEN_INVOICE_STATUSES.has(invoice.status))
      openBySupplier.add(po.supplier);
  }

  for (const memo of a.memos) {
    check(`accounting.memos "${memo.key}"`, () =>
      memoJournal({
        memoReadableId: memo.key,
        documentId: memo.key,
        direction: memo.direction,
        isAR: memo.direction === "Credit",
        amount: memo.amount,
        // salesDiscountAccount / supplierPaymentDiscountAccount
        reasonAccountClass: memo.direction === "Credit" ? "Revenue" : "Expense"
      })
    );
  }
  for (const rma of dataset.sales.salesReturns) {
    const credit = rma.credit;
    if (credit?.status !== "Posted") continue;
    const where = `sales.salesReturns "${rma.key}" credit`;
    openPeriod(where, credit.dateOffset);
    const amount = credit.lines.reduce(
      (sum, line) =>
        sum + line.quantity * (rma.lines[line.line - 1]?.unitPrice ?? 0),
      0
    );
    check(where, () =>
      memoJournal({
        memoReadableId: rma.key,
        documentId: rma.key,
        direction: "Credit",
        isAR: true,
        amount,
        // salesReturnsAccount
        reasonAccountClass: "Revenue"
      })
    );
  }

  const seenDraftTypes = new Set<string>();
  for (const payment of a.payments) {
    const where = `accounting.payments "${payment.key}"`;
    const sales = payment.type === "Receipt";
    if (payment.status === "Draft") {
      seenDraftTypes.add(payment.type);
      const party = sales ? payment.customer : payment.supplier;
      if (payment.applies.length > 0 || payment.credits?.length) {
        fail(`${where}: a Draft payment is unapplied (no applies, no credits)`);
      }
      if (!(payment.amount > 0))
        fail(`${where}: a Draft payment needs an amount`);
      if (
        payment.dateOffset > 0 ||
        payment.dateOffset < OPEN_PERIOD_MIN_OFFSET
      ) {
        fail(
          `${where}: dateOffset ${payment.dateOffset} outside [${OPEN_PERIOD_MIN_OFFSET}, 0]`
        );
      }
      if (!party || !(sales ? openByCustomer : openBySupplier).has(party)) {
        fail(
          `${where}: "${party}" has no open posted ${sales ? "sales" : "purchase"} invoice for the apply table to list`
        );
      }
      continue;
    }
    check(where, () =>
      paymentJournal({
        paymentReadableId: payment.key,
        documentId: payment.key,
        type: payment.type,
        amount: payment.amount,
        applies: payment.applies.map((apply) => ({
          targetId: apply.invoiceKey,
          amount: apply.amount
        }))
      })
    );
  }
  checkCoverage(fail, { draftPaymentType: seenDraftTypes });

  // A unique index allows exactly one Posted opening balance.
  const openingBalances = a.journalEntries.filter(
    (entry) => entry.sourceType === "Opening Balance"
  );
  if (openingBalances.length !== 1) {
    fail(
      `accounting.journalEntries: expected exactly one "Opening Balance" entry, found ${openingBalances.length}`
    );
  }
  for (const entry of openingBalances) {
    if (entry.status !== "Posted") {
      fail(
        `accounting.journalEntries "${entry.ref}": an Opening Balance entry is Posted`
      );
    }
  }

  for (const [side, address] of Object.entries(a.billingAddresses)) {
    const where = `accounting.billingAddresses.${side}`;
    if (!address.addressLine1 || !address.city || !address.postalCode) {
      fail(`${where}: street, city and postal code are required`);
    }
    if (!/^[A-Z]{2}$/.test(address.countryCode)) {
      fail(
        `${where}: countryCode "${address.countryCode}" is not ISO-3166 alpha-2`
      );
    }
    if (!address.email.endsWith(".example")) {
      fail(
        `${where}: email "${address.email}" must use a reserved .example domain`
      );
    }
  }
}

const MIN_TIMECARDS = 5;

export function workforce(ctx: ValidationCtx): void {
  const { dataset, fail } = ctx;
  const ops = dataset.ops;
  const trainingNames = new Set<string>();
  const trainingStatuses = new Set<string>();
  let fullyCovered = false;
  let completedAssignments = 0;
  let pendingAssignments = 0;
  for (const training of ops.trainings) {
    const where = `ops.trainings "${training.name}"`;
    if (trainingNames.has(training.name)) fail(`${where}: duplicate name`);
    trainingNames.add(training.name);
    trainingStatuses.add(training.status);
    if (training.questions.length === 0) fail(`${where}: no questions`);

    const types = new Set<string>();
    training.questions.forEach((q, index) => {
      const qWhere = `${where} question ${index + 1}`;
      types.add(q.type);
      switch (q.type) {
        case "MultipleChoice":
          if (!q.options.includes(q.correct)) {
            fail(`${qWhere}: correct answer "${q.correct}" is not an option`);
          }
          break;
        case "MultipleAnswers":
          if (q.correct.length === 0) fail(`${qWhere}: no correct answers`);
          for (const answer of q.correct) {
            if (!q.options.includes(answer)) {
              fail(`${qWhere}: correct answer "${answer}" is not an option`);
            }
          }
          break;
        case "MatchingPairs":
          if (q.pairs.length < 2) fail(`${qWhere}: needs at least 2 pairs`);
          break;
        case "Numerical":
          if (q.tolerance !== undefined && q.tolerance < 0) {
            fail(`${qWhere}: tolerance must not be negative`);
          }
          break;
        case "TrueFalse":
          break;
      }
      if (
        (q.type === "MultipleChoice" || q.type === "MultipleAnswers") &&
        new Set(q.options).size !== q.options.length
      ) {
        fail(`${qWhere}: duplicate options`);
      }
    });
    if (
      training.status === "Active" &&
      TRAINING_QUESTION_TYPES.every((t) => types.has(t))
    ) {
      fullyCovered = true;
    }

    if (training.assignment) {
      if (training.status !== "Active") {
        fail(
          `${where}: only Active trainings are assigned (the status RPC ignores the rest)`
        );
      }
      const { completedOffset } = training.assignment;
      if (completedOffset === undefined) {
        pendingAssignments++;
      } else {
        completedAssignments++;
        if (training.frequency !== "Once") {
          fail(
            `${where}: a completion needs a "Once" training — a recurring one only counts in the current period`
          );
        }
        if (completedOffset >= 0) {
          fail(`${where}: completedOffset must be in the past`);
        }
      }
    }
  }
  checkCoverage(fail, { trainingStatus: trainingStatuses });
  if (!fullyCovered) {
    fail(
      `ops matrix: no Active training covers every trainingQuestionType (${TRAINING_QUESTION_TYPES.join(", ")})`
    );
  }
  if (completedAssignments === 0 || pendingAssignments === 0) {
    fail(
      "ops matrix: training assignments must include at least one Completed and one Pending"
    );
  }

  if (ops.timecards.length < MIN_TIMECARDS) {
    fail(
      `ops.timecards: ${ops.timecards.length} entries — every dataset needs at least ${MIN_TIMECARDS}`
    );
  }
  const spans: { where: string; start: number; end: number }[] = [];
  ops.timecards.forEach((card, index) => {
    const where = `ops.timecards[${index}]`;
    if (
      !Number.isInteger(card.workdaysBack) ||
      card.workdaysBack < 1 ||
      card.workdaysBack > 5
    ) {
      fail(
        `${where}: workdaysBack ${card.workdaysBack} is outside the past working week (1…5)`
      );
    }
    const clockIn = secondsOfDay(card.clockIn);
    const clockOut = secondsOfDay(card.clockOut);
    if (clockIn === null || clockOut === null) {
      fail(`${where}: clockIn/clockOut must be "HH:MM:SS"`);
      return;
    }
    if (clockOut <= clockIn) fail(`${where}: clockOut must be after clockIn`);
    // Further back is earlier: workday 1 is the latest.
    const day = -card.workdaysBack * 86_400;
    spans.push({ where, start: day + clockIn, end: day + clockOut });
  });
  spans.sort((a, b) => a.start - b.start);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i]!.start < spans[i - 1]!.end) {
      fail(`${spans[i]!.where}: overlaps ${spans[i - 1]!.where}`);
    }
  }

  if (ops.suggestions.length < 2) {
    fail("ops.suggestions: every dataset needs at least 2");
  }
  ops.suggestions.forEach((suggestion, index) => {
    const where = `ops.suggestions[${index}]`;
    if (suggestion.suggestion.trim() === "") fail(`${where}: empty text`);
    if (!suggestion.path.startsWith("/x/")) {
      fail(`${where}: path "${suggestion.path}" is not an ERP page (/x/…)`);
    }
  });
  if (ops.notes.length < 2) fail("ops.notes: every dataset needs at least 2");
  ops.notes.forEach((note, index) => {
    if (note.text.trim() === "") fail(`ops.notes[${index}]: empty text`);
  });
}

export function workflowRuns(ctx: ValidationCtx): void {
  const { dataset, ix, fail } = ctx;
  // The definitions are a factory over ids the seed mints; placeholders are
  // enough to read their names, node ids and trigger events.
  const published = new Map(
    dataset.workflows
      .build({ ownerId: "validate:owner", issueTypeId: "validate:issueType" })
      .filter((workflow) => workflow.published)
      .map((workflow) => [workflow.name, workflow] as const)
  );

  const runStatuses = new Set<string>();
  dataset.workflows.runs.forEach((run, index) => {
    const where = `workflows.runs[${index}] (${run.status})`;
    runStatuses.add(run.status);
    checkInstant(fail, where, run.at);
    if (run.at.offset >= 0) fail(`${where}: at must be in the past`);

    const workflow = published.get(run.workflow);
    if (!workflow) {
      fail(`${where}: "${run.workflow}" is not a published seed workflow`);
      return;
    }
    const trigger = workflow.nodes.find((node) => node.type === "trigger");
    const event = (trigger?.data.events as string[] | undefined)?.[0];
    if (!trigger || !event) {
      fail(`${where}: workflow "${run.workflow}" has no trigger event`);
    }
    if (event?.startsWith("salesOrder.")) {
      const orderDate = ix.orderDateByRef.get(run.triggerRef);
      if (orderDate === undefined) {
        fail(`${where}: triggerRef "${run.triggerRef}" is not a sales order`);
      } else if (run.at.offset < orderDate) {
        fail(
          `${where}: fired at offset ${run.at.offset}, before its order was placed (${orderDate})`
        );
      }
    } else if (
      !ix.documentRefs.has(run.triggerRef, ix.documentRefs.seenBy.workflowRuns)
    ) {
      fail(`${where}: unknown triggerRef "${run.triggerRef}"`);
    }

    const actionNodeIds = new Set(
      workflow.nodes
        .filter((node) => node.type !== "trigger")
        .map((node) => node.id)
    );
    for (const step of run.steps) {
      if (!actionNodeIds.has(step.nodeId)) {
        fail(
          `${where}: step nodeId "${step.nodeId}" is not an action node of "${run.workflow}"`
        );
      }
      if ((step.status === "Failed") !== (step.error !== undefined)) {
        fail(
          `${where} step "${step.nodeId}": an error is required exactly when the step Failed`
        );
      }
    }
    const skipped = run.status === "Skipped";
    if (skipped !== (run.steps.length === 0)) {
      fail(
        `${where}: a Skipped run settles at load with no steps; every other run walks at least one`
      );
    }
    if (skipped !== (run.statusReason !== undefined)) {
      fail(
        `${where}: statusReason is required exactly when the run is Skipped`
      );
    }
    const anyFailed = run.steps.some((step) => step.status === "Failed");
    if (run.status === "Failed" && !anyFailed) {
      fail(`${where}: a Failed run needs a Failed step`);
    }
    if (run.status === "Succeeded" && anyFailed) {
      fail(`${where}: a Succeeded run cannot contain a Failed step`);
    }
  });
  checkCoverage(fail, { workflowRunStatus: runStatuses });
}

const MIN_MAINTENANCE_SCHEDULES = 3;
/** Completed dispatches the maintenance KPIs' previous-period window picks up. */
const BACKDATED_COMPLETION_WINDOW = { min: -55, max: -35 } as const;
const MIN_BACKDATED_COMPLETED_DISPATCHES = 2;
/** A Down dispatch's planned end bounds the scheduler's outage (open-ended = to the horizon). */
const MAX_DOWN_OUTAGE_DAYS = 2;
const MIN_REPLACEMENT_PARTS = 3;
const OPEN_DISPATCH_STATUSES = new Set(["Open", "Assigned", "In Progress"]);

/** Malformed times sort as midnight. */
function instantOrdinal(instant: InstantSpec): number {
  return instant.offset * 86_400 + (secondsOfDay(instant.time) ?? 0);
}

export function sparePartDrains(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const { isTracked } = ix;
  // A Completed dispatch issues its spare parts from a shelf (inventory-ledger.ts).
  for (const dispatch of dataset.ops.maintenanceDispatches) {
    for (const part of dispatch.spareParts ?? []) {
      const where = `ops.maintenanceDispatches "${dispatch.key}" spare part "${part.item}"`;
      need("item", where, part.item);
      need("shelf", where, part.shelf);
      if (isTracked(part.item)) {
        fail(
          `${where}: tracked items need per-entity consumption the seed does not model`
        );
      }
      if (part.quantity <= 0) fail(`${where}: quantity must be positive`);
    }
  }
}

export function maintenance(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const { jobByKey, standardCost } = ix;
  const { rootOpsOf } = ix.bom;
  const activeWorkCenters = ix.floor.active;
  const ops = dataset.ops;
  // Closed production events per day, by work center — what the MTBF KPI
  // divides by that day's reactive failures.
  const eventWorkCentersByDay = new Map<number, Set<string>>();
  const eventsJobSpec = jobByKey.get(dataset.production.eventsJobKey ?? "");
  if (eventsJobSpec) {
    rootOpsOf(eventsJobSpec.item)
      .slice(0, 2)
      .forEach((op, index) => {
        const events =
          dataset.production.shifts[index] ??
          dataset.production.shifts[0] ??
          [];
        for (const event of events) {
          if (!op.workCenter) continue;
          const day = eventWorkCentersByDay.get(event.startOffset) ?? new Set();
          day.add(op.workCenter);
          eventWorkCentersByDay.set(event.startOffset, day);
        }
      });
  }
  const hqWorkCenter = dataset.foundation.hqWorkCenter.name;

  if (ops.maintenanceSchedules.length < MIN_MAINTENANCE_SCHEDULES) {
    fail(
      `ops.maintenanceSchedules: ${ops.maintenanceSchedules.length} schedules — every dataset needs at least ${MIN_MAINTENANCE_SCHEDULES}`
    );
  }
  const scheduleWorkCenter = new Map<string, string>();
  const frequencies = new Set<string>();
  for (const schedule of ops.maintenanceSchedules) {
    const where = `ops.maintenanceSchedules "${schedule.key}"`;
    if (scheduleWorkCenter.has(schedule.key)) {
      fail(`${where}: duplicate schedule key`);
    }
    scheduleWorkCenter.set(schedule.key, schedule.workCenter);
    frequencies.add(schedule.frequency);
    need("maintainedWorkCenter", where, schedule.workCenter);
    if (schedule.estimatedDuration <= 0) {
      fail(`${where}: estimatedDuration must be positive`);
    }
    if (schedule.nextDueOffset < 0) {
      fail(`${where}: nextDueOffset ${schedule.nextDueOffset} is in the past`);
    }
    if (schedule.weekends !== undefined && schedule.frequency !== "Daily") {
      fail(`${where}: weekends applies to Daily schedules only`);
    }
    for (const part of schedule.spareParts ?? []) {
      need("item", `${where} spare part`, part.item);
      if (part.quantity <= 0) {
        fail(`${where} spare part "${part.item}": quantity must be positive`);
      }
    }
  }
  if (ops.maintenanceSchedules.length > 0 && frequencies.size < 3) {
    fail(
      `ops.maintenanceSchedules: only ${frequencies.size} distinct frequencies — spread them over at least 3`
    );
  }

  const seenDispatch = {
    status: new Set<string>(),
    severity: new Set<string>(),
    source: new Set<string>(),
    oeeImpact: new Set<string>()
  };
  const dispatchKeys = new Set<string>();
  for (const dispatch of ops.maintenanceDispatches) {
    const where = `ops.maintenanceDispatches "${dispatch.key}"`;
    if (dispatchKeys.has(dispatch.key))
      fail(`${where}: duplicate dispatch key`);
    dispatchKeys.add(dispatch.key);
    seenDispatch.status.add(dispatch.status);
    seenDispatch.severity.add(dispatch.severity);
    seenDispatch.source.add(dispatch.source);
    seenDispatch.oeeImpact.add(dispatch.oeeImpact);

    need("maintainedWorkCenter", where, dispatch.workCenter);
    if (
      (dispatch.source === "Scheduled") !==
      (dispatch.schedule !== undefined)
    ) {
      fail(`${where}: a schedule is required exactly when source is Scheduled`);
    }
    if (dispatch.schedule !== undefined) {
      const scheduleWc = scheduleWorkCenter.get(dispatch.schedule);
      if (scheduleWc === undefined) {
        fail(`${where}: unknown maintenance schedule "${dispatch.schedule}"`);
      } else if (scheduleWc !== dispatch.workCenter) {
        fail(
          `${where}: schedule "${dispatch.schedule}" is on "${scheduleWc}", not "${dispatch.workCenter}"`
        );
      }
    }
    if (
      (dispatch.source === "Non-Conformance") !==
      (dispatch.nonConformance !== undefined)
    ) {
      fail(
        `${where}: a nonConformance is required exactly when source is Non-Conformance`
      );
    }
    if (
      dispatch.nonConformance !== undefined &&
      !ix.ncrRefs.has(dispatch.nonConformance)
    ) {
      fail(`${where}: unknown NCR ref "${dispatch.nonConformance}"`);
    }
    for (const mode of [
      dispatch.suspectedFailureMode,
      dispatch.actualFailureMode
    ]) {
      if (mode !== undefined && !FAILURE_MODE_NAMES.has(mode)) {
        fail(`${where}: "${mode}" is not a bootstrap maintenanceFailureMode`);
      }
    }
    const started =
      dispatch.status === "In Progress" || dispatch.status === "Completed";
    const completed = dispatch.status === "Completed";
    if (started !== (dispatch.actualStart !== undefined)) {
      fail(
        `${where}: actualStart is required exactly when status is In Progress or Completed`
      );
    }
    if (completed !== (dispatch.actualEnd !== undefined)) {
      fail(`${where}: actualEnd is required exactly when status is Completed`);
    }
    if (!completed && dispatch.actualFailureMode !== undefined) {
      fail(
        `${where}: actualFailureMode is recorded on Completed dispatches only`
      );
    }
    if (!completed && (dispatch.spareParts ?? []).length > 0) {
      fail(`${where}: spare parts are issued on Completed dispatches only`);
    }

    for (const [label, instant] of [
      ["created", dispatch.created],
      ["plannedStart", dispatch.plannedStart],
      ["plannedEnd", dispatch.plannedEnd],
      ["actualStart", dispatch.actualStart],
      ["actualEnd", dispatch.actualEnd]
    ] as const) {
      if (instant) checkInstant(fail, `${where} ${label}`, instant);
    }
    if (dispatch.created.offset >= 0) {
      fail(`${where}: created must be in the past`);
    }
    if (
      instantOrdinal(dispatch.plannedEnd) <=
      instantOrdinal(dispatch.plannedStart)
    ) {
      fail(`${where}: plannedEnd must be after plannedStart`);
    }
    if (dispatch.actualStart) {
      if (dispatch.actualStart.offset >= 0) {
        fail(`${where}: actualStart must be in the past`);
      }
      if (
        instantOrdinal(dispatch.actualStart) < instantOrdinal(dispatch.created)
      ) {
        fail(`${where}: actualStart before the request was created`);
      }
      if (
        dispatch.actualEnd &&
        instantOrdinal(dispatch.actualEnd) <=
          instantOrdinal(dispatch.actualStart)
      ) {
        fail(`${where}: actualEnd must be after actualStart`);
      }
    }
  }
  const dispatches = ops.maintenanceDispatches;
  const scheduleByKey = new Map(
    ops.maintenanceSchedules.map((schedule) => [schedule.key, schedule])
  );
  for (const dispatch of dispatches) {
    const where = `ops.maintenanceDispatches "${dispatch.key}"`;
    for (const part of dispatch.spareParts ?? []) {
      if ((standardCost.get(part.item) ?? 0) <= 0) {
        fail(
          `${where} spare part "${part.item}": no standardCost, so the dispatch item's unitCost (spare-part cost KPI) is 0`
        );
      }
    }
    if (
      dispatch.workCenter === hqWorkCenter &&
      (dispatch.spareParts ?? []).length > 0
    ) {
      fail(`${where}: spare parts are drawn from plant shelves, not at HQ`);
    }
    if (dispatch.oeeImpact === "Down" && dispatch.status === "In Progress") {
      if (!dispatch.takesWorkCenterOffline) {
        fail(
          `${where}: an In Progress Down dispatch takes the work center offline`
        );
      }
      if (
        dispatch.plannedEnd.offset < 0 ||
        dispatch.plannedEnd.offset > MAX_DOWN_OUTAGE_DAYS
      ) {
        fail(
          `${where}: plannedEnd offset ${dispatch.plannedEnd.offset} must be 0…${MAX_DOWN_OUTAGE_DAYS} — it bounds the scheduler's outage`
        );
      }
      if (activeWorkCenters.has(dispatch.workCenter)) {
        fail(
          `${where}: "${dispatch.workCenter}" is down but has an operation In Progress`
        );
      }
    }
  }
  if (
    !dispatches.some(
      (d) =>
        d.status === "In Progress" &&
        d.oeeImpact === "Down" &&
        d.takesWorkCenterOffline === true
    )
  ) {
    fail(
      "ops.maintenanceDispatches: no In Progress dispatch with its work center Down (blocked display)"
    );
  }
  if (
    !dispatches.some(
      (d) =>
        d.source === "Reactive" &&
        eventWorkCentersByDay.get(d.created.offset)?.has(d.workCenter) === true
    )
  ) {
    fail(
      "ops.maintenanceDispatches: no Reactive dispatch created on a production-event day at that work center (MTBF KPI)"
    );
  }
  const backdated = dispatches.filter(
    (d) =>
      d.status === "Completed" &&
      d.actualEnd !== undefined &&
      d.actualEnd.offset >= BACKDATED_COMPLETION_WINDOW.min &&
      d.actualEnd.offset <= BACKDATED_COMPLETION_WINDOW.max
  );
  if (backdated.length < MIN_BACKDATED_COMPLETED_DISPATCHES) {
    fail(
      `ops.maintenanceDispatches: ${backdated.length} Completed dispatches finished ${BACKDATED_COMPLETION_WINDOW.min}…${BACKDATED_COMPLETION_WINDOW.max}, need ≥ ${MIN_BACKDATED_COMPLETED_DISPATCHES} (KPI trends)`
    );
  }
  // Due today from a Daily schedule that runs weekends too, so it holds on
  // whatever weekday the anchor falls; the generator has moved nextDue past it.
  const dueToday = dispatches.find(
    (d) =>
      d.source === "Scheduled" &&
      (d.status === "Open" || d.status === "Assigned") &&
      d.plannedStart.offset === 0
  );
  if (!dueToday) {
    fail(
      "ops.maintenanceDispatches: no open Scheduled dispatch planned for today (Open Scheduled tile, MES Today tab)"
    );
  } else {
    const schedule = scheduleByKey.get(dueToday.schedule ?? "");
    if (
      schedule &&
      (schedule.frequency !== "Daily" ||
        schedule.weekends === false ||
        schedule.nextDueOffset !== 1)
    ) {
      fail(
        `ops.maintenanceDispatches "${dueToday.key}": due today from "${schedule.key}", which must be Daily with weekends and next due tomorrow`
      );
    }
  }
  if (!dispatches.some((d) => d.workCenter === hqWorkCenter)) {
    fail(
      `ops.maintenanceDispatches: none at the HQ work center "${hqWorkCenter}" (the ERP list opens on HQ)`
    );
  }
  if (!ops.maintenanceSchedules.some((s) => s.workCenter === hqWorkCenter)) {
    fail(
      `ops.maintenanceSchedules: none at the HQ work center "${hqWorkCenter}" (the ERP list opens on HQ)`
    );
  }

  const partKeys = new Set<string>();
  for (const part of ops.replacementParts) {
    const where = `ops.replacementParts "${part.workCenter}" / "${part.item}"`;
    const key = `${part.workCenter}|${part.item}`;
    if (partKeys.has(key)) fail(`${where}: duplicate`);
    partKeys.add(key);
    need("maintainedWorkCenter", where, part.workCenter);
    need("item", where, part.item);
    if (!Number.isInteger(part.quantity) || part.quantity <= 0) {
      fail(`${where}: quantity ${part.quantity} must be a positive integer`);
    }
  }
  const partWorkCenters = new Set(
    ops.replacementParts.map((part) => part.workCenter)
  );
  if (
    ops.replacementParts.length < MIN_REPLACEMENT_PARTS ||
    partWorkCenters.size < 2
  ) {
    fail(
      `ops.replacementParts: ${ops.replacementParts.length} parts on ${partWorkCenters.size} work centers, need ≥ ${MIN_REPLACEMENT_PARTS} on ≥ 2`
    );
  }
  if (
    !dispatches.some(
      (d) =>
        OPEN_DISPATCH_STATUSES.has(d.status) &&
        partWorkCenters.has(d.workCenter)
    )
  ) {
    fail(
      "ops.replacementParts: no open dispatch's work center lists replacement parts (MES dispatch page)"
    );
  }

  checkCoverage(fail, {
    dispatchStatus: seenDispatch.status,
    dispatchSeverity: seenDispatch.severity,
    dispatchSource: seenDispatch.source,
    dispatchOeeImpact: seenDispatch.oeeImpact
  });
}

/** Excludes today: a today row pre-filters the MES schedule to one work center. */
const PEOPLE_ASSIGNMENT_WINDOW = { min: -2, max: 4 } as const;
const MIN_PEOPLE_ASSIGNMENT_DAYS = 5;
const MIN_PEOPLE_ASSIGNMENT_WORK_CENTERS = 3;
/** "Next week": an absence the board shows once the user pages forward. */
const PEOPLE_ABSENCE_WINDOW = { min: 7, max: 13 } as const;

export function peopleAndTime(ctx: ValidationCtx): void {
  const { dataset, fail, need } = ctx;
  const ops = dataset.ops;

  const assignmentDays = new Set<number>();
  const assignedWorkCenters = new Set<string>();
  const seenAssignments = new Set<string>();
  ops.peopleAssignments.forEach((spec, index) => {
    const where = `ops.peopleAssignments[${index}]`;
    need("workCenter", where, spec.workCenter);
    need("shift", where, spec.shift);
    if (spec.dayOffset === 0) {
      fail(
        `${where}: an assignment today pre-filters the MES schedule to one work center`
      );
    } else if (
      spec.dayOffset < PEOPLE_ASSIGNMENT_WINDOW.min ||
      spec.dayOffset > PEOPLE_ASSIGNMENT_WINDOW.max
    ) {
      fail(
        `${where}: dayOffset ${spec.dayOffset} is outside the current-week window (${PEOPLE_ASSIGNMENT_WINDOW.min}…${PEOPLE_ASSIGNMENT_WINDOW.max})`
      );
    }
    // peopleAssignment is UNIQUE (companyId, employeeId, date, shiftId).
    const key = `${spec.dayOffset}|${spec.shift}`;
    if (seenAssignments.has(key)) {
      fail(`${where}: a second assignment on the same day and shift`);
    }
    seenAssignments.add(key);
    if (spec.overtimeHours !== undefined && !(spec.overtimeHours >= 0)) {
      fail(`${where}: overtimeHours must be ≥ 0`);
    }
    assignmentDays.add(spec.dayOffset);
    assignedWorkCenters.add(spec.workCenter);
  });
  if (assignmentDays.size < MIN_PEOPLE_ASSIGNMENT_DAYS) {
    fail(
      `ops.peopleAssignments: ${assignmentDays.size} days — every dataset needs at least ${MIN_PEOPLE_ASSIGNMENT_DAYS}`
    );
  }
  if (assignedWorkCenters.size < MIN_PEOPLE_ASSIGNMENT_WORK_CENTERS) {
    fail(
      `ops.peopleAssignments: ${assignedWorkCenters.size} work centers — every dataset needs at least ${MIN_PEOPLE_ASSIGNMENT_WORK_CENTERS}`
    );
  }

  if (ops.peopleAbsences.length === 0) {
    fail("ops.peopleAbsences: must not be empty");
  }
  const seenAbsences = new Set<string>();
  ops.peopleAbsences.forEach((spec, index) => {
    const where = `ops.peopleAbsences[${index}]`;
    if (spec.shift !== undefined) need("shift", where, spec.shift);
    if (
      spec.dayOffset < PEOPLE_ABSENCE_WINDOW.min ||
      spec.dayOffset > PEOPLE_ABSENCE_WINDOW.max
    ) {
      fail(
        `${where}: dayOffset ${spec.dayOffset} is outside next week (${PEOPLE_ABSENCE_WINDOW.min}…${PEOPLE_ABSENCE_WINDOW.max})`
      );
    }
    if (assignmentDays.has(spec.dayOffset)) {
      fail(`${where}: absent on a day the user is assigned to a station`);
    }
    const key = `${spec.dayOffset}|${spec.shift ?? ""}`;
    if (seenAbsences.has(key)) {
      fail(`${where}: a second absence on the same day and shift`);
    }
    seenAbsences.add(key);
    if (!spec.note.trim()) fail(`${where}: empty note`);
  });
}

/** The cleanup job deletes completed print jobs after 30 days. */
const PRINT_JOB_WINDOW = { min: -20, max: 0 } as const;
const PRINTABLE_JOB_STATUSES = new Set([
  "Ready",
  "In Progress",
  "Paused",
  "Completed",
  "Closed"
]);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Workflow builders are functions, so they are skipped. */
function collectStrings(value: unknown, into: Set<string>): void {
  if (typeof value === "string") {
    into.add(value);
  } else if (Array.isArray(value)) {
    for (const entry of value) collectStrings(entry, into);
  } else if (value && typeof value === "object") {
    for (const entry of Object.values(value)) collectStrings(entry, into);
  }
}

export function settingsSurfaces(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const { trackingByItem } = ix;
  const ops = dataset.ops;

  const attributeTypes = new Set<string>();
  const categoryNames = new Set<string>();
  ops.userAttributeCategories.forEach((category, index) => {
    const where = `ops.userAttributeCategories[${index}]`;
    if (categoryNames.has(category.name)) {
      fail(`${where}: duplicate category "${category.name}"`);
    }
    categoryNames.add(category.name);
    if (!category.emoji.trim()) fail(`${where}: empty emoji`);
    if (category.attributes.length === 0) fail(`${where}: no attributes`);
    const names = new Set<string>();
    category.attributes.forEach((attribute, attributeIndex) => {
      const at = `${where}.attributes[${attributeIndex}]`;
      if (names.has(attribute.name)) {
        fail(`${at}: duplicate attribute "${attribute.name}"`);
      }
      names.add(attribute.name);
      attributeTypes.add(attribute.dataType);
      if (attribute.dataType === "List") {
        const options = new Set(attribute.listOptions);
        if (
          attribute.listOptions.length === 0 ||
          options.size !== attribute.listOptions.length ||
          attribute.listOptions.some((option) => !option.trim())
        ) {
          fail(`${at}: listOptions must be non-empty, distinct and non-blank`);
        }
        if (!options.has(attribute.value)) {
          fail(
            `${at}: value "${attribute.value}" is not one of its listOptions`
          );
        }
      } else if (attribute.dataType === "Text" && !attribute.value.trim()) {
        fail(`${at}: empty Text value`);
      }
    });
  });
  ctx.cover({ userAttributeType: attributeTypes });

  const fieldKeys = new Set<string>();
  ops.customFields.forEach((field, index) => {
    const where = `ops.customFields[${index}]`;
    const key = `${field.table}|${field.name}`;
    if (fieldKeys.has(key)) {
      fail(`${where}: duplicate field "${field.name}" on "${field.table}"`);
    }
    fieldKeys.add(key);
    const isList = field.dataType === "List";
    if (isList !== (field.listOptions !== undefined)) {
      fail(`${where}: listOptions are required on a List field and only there`);
    } else if (
      isList &&
      (field.listOptions!.length === 0 ||
        field.listOptions!.some((option) => !option.trim()))
    ) {
      fail(`${where}: listOptions must be non-empty and non-blank`);
    }
  });
  ctx.cover({
    customField: new Set(
      ops.customFields.map((field) => `${field.table}|${field.dataType}`)
    )
  });

  const datasetStrings = new Set<string>();
  collectStrings(dataset, datasetStrings);
  const sequenced = new Set<string>();
  ops.serialSequences.forEach((spec, index) => {
    const where = `ops.serialSequences[${index}]`;
    need("item", where, spec.item);
    if (sequenced.has(spec.item)) {
      fail(`${where}: a second sequence for "${spec.item}"`);
    }
    sequenced.add(spec.item);
    const tracking = trackingByItem.get(spec.item);
    if (tracking !== undefined && tracking !== "Serial") {
      fail(`${where}: "${spec.item}" is ${tracking}-tracked, not Serial`);
    }
    if (!Number.isInteger(spec.size) || spec.size < 1) {
      fail(`${where}: size must be an integer ≥ 1`);
    }
    if (!Number.isInteger(spec.next) || spec.next < 0) {
      fail(`${where}: next must be an integer ≥ 0`);
    }
    const pattern = new RegExp(
      `^${escapeRegExp(spec.prefix)}(\\d{${spec.size}})${escapeRegExp(spec.suffix ?? "")}$`
    );
    for (const text of datasetStrings) {
      const match = pattern.exec(text);
      if (match && Number(match[1]) > spec.next) {
        fail(
          `${where}: next ${spec.next} would re-issue "${text}", already seeded`
        );
      }
    }
  });
  for (const [item, tracking] of trackingByItem) {
    if (tracking === "Serial" && !sequenced.has(item)) {
      fail(`ops.serialSequences: Serial-tracked "${item}" has no sequence`);
    }
  }

  const route = dataset.foundation.printerRoute;
  if (ops.printJobs.length > 0 && (!route || route.format !== "zpl")) {
    fail("ops.printJobs: need a zpl foundation.printerRoute to print against");
  }
  const receipts = new Map(
    dataset.purchasing.purchaseOrders.flatMap((po) =>
      "receipt" in po && po.receipt
        ? [[po.receipt.ref, po.receipt] as const]
        : []
    )
  );
  const jobs = new Map(dataset.production.jobs.map((job) => [job.key, job]));
  const printStatuses = new Set<string>();
  const printOrigins = new Set<string>();
  ops.printJobs.forEach((spec, index) => {
    const where = `ops.printJobs[${index}]`;
    printStatuses.add(spec.status);
    printOrigins.add(spec.origin);
    const { source } = spec;
    if (source.kind === "Receipt") {
      const receipt = receipts.get(source.receipt);
      if (!receipt) {
        fail(`${where}: unknown receipt "${source.receipt}"`);
      } else if (receipt.status !== "Posted") {
        fail(`${where}: receipt "${source.receipt}" is not Posted`);
      } else {
        if (spec.at.offset < (receipt.postedOffset ?? 0)) {
          fail(`${where}: printed before its receipt posted`);
        }
        if (!receipt.lines.some((line) => line.item === spec.item)) {
          fail(`${where}: item "${spec.item}" is not on the receipt`);
        }
      }
    } else if (source.kind === "Job") {
      const job = jobs.get(source.job);
      if (!job) {
        fail(`${where}: unknown job "${source.job}"`);
      } else {
        if (!PRINTABLE_JOB_STATUSES.has(job.status)) {
          fail(`${where}: job "${source.job}" is ${job.status}`);
        }
        if (job.item !== spec.item) {
          fail(`${where}: item "${spec.item}" is not what the job builds`);
        }
      }
    } else {
      need("shelf", where, source.shelf);
      if (spec.item !== undefined) {
        fail(`${where}: a storage-unit label names no item`);
      }
    }
    if (source.kind !== "StorageUnit" && spec.item !== undefined) {
      need("item", where, spec.item);
    }
    if ((spec.status === "failed") !== (spec.error !== undefined)) {
      fail(`${where}: error is required on a failed job and only there`);
    }
    if (spec.status === "queued" ? spec.attempts !== 0 : spec.attempts < 1) {
      fail(`${where}: attempts must be 0 while queued and ≥ 1 once delivered`);
    }
    if (secondsOfDay(spec.at.time) === null) {
      fail(`${where}: time "${spec.at.time}" is not a UTC "HH:MM:SS"`);
    }
    if (
      spec.at.offset < PRINT_JOB_WINDOW.min ||
      spec.at.offset > PRINT_JOB_WINDOW.max
    ) {
      fail(
        `${where}: offset ${spec.at.offset} is outside ${PRINT_JOB_WINDOW.min}…${PRINT_JOB_WINDOW.max} (older completed jobs are cleaned up)`
      );
    }
    // Today's rows must already be in the past at a US plant's morning.
    if (
      spec.at.offset === 0 &&
      (secondsOfDay(spec.at.time) ?? 0) > (secondsOfDay(OPEN_EVENT_TIME) ?? 0)
    ) {
      fail(`${where}: today's print is after ${OPEN_EVENT_TIME} UTC`);
    }
  });
  ctx.cover({
    printJobStatus: printStatuses,
    printJobOrigin: printOrigins
  });
}

// Sales and storage rules as the rule builder would accept them.

const PRESENCE_OPS = new Set<RuleOperator>(["isSet", "isNotSet"]);
const LIST_OPS = new Set<RuleOperator>(["in", "notIn"]);

function ruleShape(spec: EnforcementRuleSpec): RuleShape {
  return spec.family === "sales" ? "sales" : `storage:${spec.targetType}`;
}

function checkRuleValue(
  where: string,
  kind: RuleValueKind,
  op: RuleOperator,
  value: RuleConditionValue | undefined,
  known: { storageTypes: Set<string>; customerTypes: Set<string> },
  fail: (message: string) => void
): void {
  if (PRESENCE_OPS.has(op)) {
    if (value !== undefined) fail(`${where}: ${op} takes no value`);
    return;
  }
  if (value === undefined) {
    fail(`${where}: ${op} needs a value`);
    return;
  }
  const isList = LIST_OPS.has(op);
  switch (kind) {
    case "number":
      if (typeof value !== "number") fail(`${where}: value must be a number`);
      return;
    case "boolean":
      if (typeof value !== "boolean") fail(`${where}: value must be a boolean`);
      return;
    case "enum":
    case "country": {
      const values = isList ? value : [value];
      if (
        !Array.isArray(values) ||
        values.length === 0 ||
        values.some((v) => typeof v !== "string")
      ) {
        fail(
          `${where}: ${op} needs ${isList ? "a non-empty string list" : "a string"}`
        );
        return;
      }
      if (
        kind === "country" &&
        values.some((v) => !COUNTRY_CODE.test(String(v)))
      ) {
        fail(`${where}: country codes are ISO alpha-2 ("US")`);
      }
      return;
    }
    case "storageType":
      if (
        typeof value !== "object" ||
        Array.isArray(value) ||
        !("storageType" in value)
      ) {
        fail(`${where}: value must be { storageType }`);
      } else if (!known.storageTypes.has(value.storageType)) {
        fail(`${where}: unknown storage type "${value.storageType}"`);
      }
      return;
    case "customerTypes":
      if (
        typeof value !== "object" ||
        Array.isArray(value) ||
        !("customerTypes" in value)
      ) {
        fail(`${where}: value must be { customerTypes }`);
      } else if (value.customerTypes.length === 0) {
        fail(`${where}: customerTypes is empty`);
      } else {
        for (const name of value.customerTypes) {
          if (!known.customerTypes.has(name)) {
            fail(`${where}: unknown customer type "${name}"`);
          }
        }
      }
      return;
    case "location":
      if (
        typeof value !== "object" ||
        Array.isArray(value) ||
        !("location" in value)
      ) {
        fail(`${where}: value must be { location }`);
      }
      return;
  }
}

export function enforcementRules(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need } = ctx;
  const storageTypes = ix.refs.storageType;
  const customerTypes = ix.refs.customerType;

  const shapesSeen = new Set<string>();
  const salesSeverities = new Set<string>();
  const ruleNames = new Set<string>();
  for (const spec of dataset.items.enforcementRules) {
    const shape = ruleShape(spec);
    const where = `items.enforcementRules "${spec.name}"`;
    shapesSeen.add(shape);
    if (spec.family === "sales") salesSeverities.add(spec.severity);
    const nameKey = `${spec.family}:${spec.name}`;
    if (ruleNames.has(nameKey)) {
      fail(`${where}: duplicate name within family "${spec.family}"`);
    }
    ruleNames.add(nameKey);
    if (spec.message.trim() === "") fail(`${where}: empty message`);
    if (spec.surfaces.length === 0) fail(`${where}: no surfaces`);
    if (new Set<string>(spec.surfaces).size !== spec.surfaces.length) {
      fail(`${where}: duplicate surface`);
    }
    if (spec.conditions.length === 0) fail(`${where}: no conditions`);
    for (const [index, condition] of spec.conditions.entries()) {
      const conditionWhere = `${where} condition ${index + 1}`;
      const field = RULE_FIELDS[condition.field];
      if (!field) {
        fail(
          `${conditionWhere}: field "${condition.field}" is not one the seed can author`
        );
        continue;
      }
      if (!field.shapes.includes(shape)) {
        fail(
          `${conditionWhere}: field "${condition.field}" is not available to a ${shape} rule`
        );
      }
      if (!field.ops.includes(condition.op)) {
        fail(
          `${conditionWhere}: operator "${condition.op}" is not allowed on "${condition.field}"`
        );
      }
      checkRuleValue(
        conditionWhere,
        field.value,
        condition.op,
        condition.value,
        { storageTypes, customerTypes },
        fail
      );
    }
    const targets = "workCenters" in spec ? spec.workCenters : spec.items;
    if (targets.length === 0) {
      fail(`${where}: no assignments — the rule applies to nothing`);
    }
    if (new Set(targets).size !== targets.length) {
      fail(`${where}: duplicate assignment`);
    }
    if ("workCenters" in spec) {
      for (const workCenter of spec.workCenters) {
        need("workCenter", where, workCenter);
      }
    } else {
      for (const item of spec.items) need("item", where, item);
    }
  }
  checkCoverage(fail, {
    enforcementRuleShape: shapesSeen,
    salesRuleSeverity: salesSeverities
  });
}

export function planning(ctx: ValidationCtx): void {
  const { dataset, ix, fail, need, needCustomer } = ctx;
  const { makePartIds } = ix;
  for (const id of dataset.planning.buyItemIds) {
    need("item", "planning.buyItemIds", id);
  }
  for (const id of dataset.planning.makeItemIds) {
    need("item", "planning.makeItemIds", id);
  }
  for (const projection of dataset.planning.demandProjections) {
    need("item", "planning.demandProjections", projection.readableId);
  }
  const order = dataset.planning.demandOrder;
  if (order) {
    needCustomer("planning.demandOrder", order.customer);
    if (!dataset.foundation.shippingMethods.includes(order.shippingMethod)) {
      fail(
        `planning.demandOrder: unknown shipping method "${order.shippingMethod}"`
      );
    }
    if (
      order.promisedDateOffset < 0 ||
      order.promisedDateOffset >= HORIZON_DAYS
    ) {
      fail(
        `planning.demandOrder: promisedDateOffset ${order.promisedDateOffset} outside the ${HORIZON_DAYS}-day planning horizon`
      );
    }
    for (const line of order.lines)
      need("item", "planning.demandOrder", line.item);
  }

  const hq = dataset.planning.hq;
  const buyPartIds = new Set(dataset.items.buyParts.map((p) => p.readableId));
  for (const id of hq.reorderItemIds)
    need("item", "planning.hq.reorderItemIds", id);
  for (const projection of hq.demandProjections) {
    if (!makePartIds.has(projection.readableId)) {
      fail(
        `planning.hq.demandProjections: "${projection.readableId}" is not a make part`
      );
    }
    if (projection.quantities.length > HORIZON_DAYS / 7) {
      fail(
        `planning.hq.demandProjections "${projection.readableId}": more weeks than the planning horizon`
      );
    }
  }
  // Coverage: every planning screen at HQ has a row.
  if (ctx.walkthrough) return;
  if (!hq.reorderItemIds.some((id) => makePartIds.has(id))) {
    fail(
      "planning.hq.reorderItemIds: no make part, so production Material Planning at HQ is empty"
    );
  }
  if (!hq.reorderItemIds.some((id) => buyPartIds.has(id))) {
    fail(
      "planning.hq.reorderItemIds: no buy part, so purchasing Material Planning at HQ is empty"
    );
  }
  if (hq.demandProjections.length === 0) {
    fail("planning.hq.demandProjections: must not be empty");
  }
}

/** Every unit code the dataset names is a catalog unit the apply can add. */
export function unitsOfMeasure(ctx: ValidationCtx): void {
  for (const code of datasetUnitOfMeasureCodes(ctx.dataset)) {
    if (!UOM_CODES.has(code)) {
      ctx.fail(`unit of measure "${code}" is not a standard unit of measure`);
    }
  }
}

/**
 * Which rules a dataset gets. A walkthrough is dev-only (no industryId), and
 * the slices whose rules skip it must stay empty, so nothing goes unchecked.
 * Every other dataset must carry each job, RFQ and demand story.
 */
export function datasetScope(ctx: ValidationCtx): void {
  const { dataset, fail } = ctx;
  const production = dataset.production;
  const stories: Array<[string, unknown]> = [
    ["purchasing.rfqHeader", dataset.purchasing.rfqHeader],
    ["production.genealogyAssembly", production.genealogyAssembly],
    ["production.eventsJobKey", production.eventsJobKey],
    ["production.productionRecordJobKey", production.productionRecordJobKey],
    ["production.genealogyJobKey", production.genealogyJobKey],
    ["production.openEvent", production.openEvent],
    ["production.batch", production.batch],
    ["production.rework", production.rework],
    ["planning.demandOrder", dataset.planning.demandOrder]
  ];
  if (!ctx.walkthrough) {
    for (const [where, value] of stories) {
      if (value === null)
        fail(`${where}: missing — only a walkthrough omits it`);
    }
    return;
  }
  if (dataset.industryId !== null) {
    fail(
      `walkthrough: a walkthrough dataset is dev-only, so its industryId must be null, not "${dataset.industryId}"`
    );
  }
  for (const [where, value] of stories) {
    if (value !== null) fail(`${where}: a walkthrough dataset leaves it null`);
  }
  const { sales, purchasing, quality, accounting, ops, items } = dataset;
  const unchecked: Array<[string, ReadonlyArray<unknown>]> = [
    ["items.enforcementRules", items.enforcementRules],
    ["sales.opportunities", sales.opportunities],
    ["sales.statusOrders", sales.statusOrders],
    ["sales.releasedOrders", sales.releasedOrders],
    ["sales.salesReturns", sales.salesReturns],
    ["sales.contracts", sales.contracts],
    ["sales.customerPortals", sales.customerPortals],
    ["sales.customerBankAccounts", sales.customerBankAccounts],
    ["sales.customerAssets", sales.customerAssets],
    ["sales.serviceJobs", sales.serviceJobs],
    ["sales.rentalAgreements", sales.rentalAgreements],
    ["purchasing.rfqLines", purchasing.rfqLines],
    ["purchasing.rfqQuotes", purchasing.rfqQuotes],
    ["purchasing.lifecycleRfqs", purchasing.lifecycleRfqs],
    ["purchasing.purchaseOrders", purchasing.purchaseOrders],
    [
      "purchasing.standaloneSupplierQuotes",
      purchasing.standaloneSupplierQuotes
    ],
    ["purchasing.purchaseReturns", purchasing.purchaseReturns],
    ["purchasing.approvalRules", purchasing.approvalRules],
    ["purchasing.approvalRequests", purchasing.approvalRequests],
    ["purchasing.supplierBankAccounts", purchasing.supplierBankAccounts],
    ["production.jobs", production.jobs],
    ["production.shifts", production.shifts],
    ["production.genealogyInputs", production.genealogyInputs],
    ["production.productionRecordInputs", production.productionRecordInputs],
    ["production.pickingLists", production.pickingLists],
    ["production.materialRequests", production.materialRequests],
    ["quality.workflows", quality.workflows],
    ["quality.nonConformances", quality.nonConformances],
    ["quality.inspections", quality.inspections],
    ["quality.qualityDocuments", quality.qualityDocuments],
    ["quality.gauges", quality.gauges],
    ["quality.risks", quality.risks],
    ["changeOrders.changeOrders", dataset.changeOrders.changeOrders],
    ["accounting.fixedAssets", accounting.fixedAssets],
    ["accounting.journalEntries", accounting.journalEntries],
    ["accounting.payments", accounting.payments],
    ["accounting.memos", accounting.memos],
    ["accounting.projects", accounting.projects],
    ["accounting.planningGroups", accounting.planningGroups ?? []],
    ["accounting.indirectPools", accounting.indirectPools],
    ["accounting.laborCategories", accounting.laborCategories],
    ["accounting.timesheetEntries", accounting.timesheetEntries],
    ["accounting.closeTasks", accounting.closeTasks],
    ["accounting.exchangeRateOverrides", accounting.exchangeRateOverrides],
    ["ops.printJobs", ops.printJobs],
    ["ops.maintenanceSchedules", ops.maintenanceSchedules],
    ["ops.maintenanceDispatches", ops.maintenanceDispatches],
    ["ops.replacementParts", ops.replacementParts],
    ["ops.trainings", ops.trainings],
    ["ops.timecards", ops.timecards],
    ["ops.peopleAssignments", ops.peopleAssignments],
    ["ops.peopleAbsences", ops.peopleAbsences],
    ["ops.suggestions", ops.suggestions],
    ["ops.notes", ops.notes],
    ["workflows.runs", dataset.workflows.runs],
    [
      "workflows.build",
      dataset.workflows.build({ ownerId: "owner", issueTypeId: "issueType" })
    ]
  ];
  for (const [where, arr] of unchecked) {
    if (arr.length > 0) {
      fail(
        `${where}: a walkthrough dataset leaves it empty — its rules do not run`
      );
    }
  }
  if (items.assembly) {
    fail("items.assembly: a walkthrough dataset has no assembly");
  }
}

const RULES: Rule[] = [
  datasetScope,
  unitsOfMeasure,
  itemIdentity,
  foundation,
  items,
  openingStock,
  projectStock,
  planningGroups,
  indirectPools,
  batchProperties,
  trackedStockAndMovements,
  uniqueDocumentRefs,
  sales,
  fieldService,
  rentals,
  purchasing,
  jobs,
  floor,
  eventsJobAndPicking,
  sparePartDrains,
  netOnHand,
  genealogy,
  assembly,
  inspections,
  quality,
  changeOrders,
  accounting,
  postings,
  maintenance,
  workforce,
  workflowRuns,
  peopleAndTime,
  settingsSurfaces,
  enforcementRules,
  commercial,
  returnOrders,
  planning
];

/**
 * The structural rules: names resolve, stock adds up, serials do not collide.
 * A walkthrough dataset (`Dataset.walkthrough`) gets only these, with their
 * coverage checks off (`ValidationCtx.cover`).
 */
const WALKTHROUGH_RULES: Rule[] = [
  datasetScope,
  unitsOfMeasure,
  itemIdentity,
  foundation,
  items,
  openingStock,
  batchProperties,
  trackedStockAndMovements,
  uniqueDocumentRefs,
  netOnHand,
  settingsSurfaces,
  planning
];

export function validateDataset(dataset: Dataset): string[] {
  const ctx = createContext(dataset);
  for (const rule of ctx.walkthrough ? WALKTHROUGH_RULES : RULES) rule(ctx);
  return ctx.violations;
}
