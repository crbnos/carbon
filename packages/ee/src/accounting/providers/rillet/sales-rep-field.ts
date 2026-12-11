// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { getLogger } from "@carbon/logger";
import { z } from "zod";
import type { Rillet } from "./models";

const logger = getLogger("ee", "accounting", "rillet");

/**
 * The sales rep on a Rillet invoice item.
 *
 * Finance opts in by choosing ONE Rillet Field for the rep. The choice is
 * stored per company and per Rillet connection at
 * `companyIntegration.metadata.settings.salesRepField`. Each invoice line
 * keeps the rep it was billed for (`salesInvoiceLine.salesPersonId`,
 * `salesPersonName`, `salesPersonCapturedAt`). The invoice item of that line
 * carries `{ field_id, field_value_id }`: the chosen Field and the one
 * active value whose name is the captured rep name.
 *
 * Everything in this file only READS Rillet. It never creates a Field or a
 * value: a rep that has no value, an inactive value or two values is held
 * for finance to fix in Rillet, then retried.
 *
 * This is separate from dimension sync. `updateDimensionSync` stores
 * `postingSync.dimensionSlots`, and the Rillet syncers ignore those slots:
 * `resolveLineDimensions` sends every journal/bill dimension through the
 * dimension mapping rows. A Carbon Employee dimension mapped to some Field
 * therefore never decides the invoice rep; only this selection does.
 */

/** Where the selection is stored in `companyIntegration.metadata.settings`. */
export const SALES_REP_FIELD_SETTINGS_KEY = "salesRepField";

/** The Rillet connection a selection was made on. */
export const RilletConnectionScopeSchema = z.object({
  environment: z.enum(["sandbox", "production"]),
  /** `providerMetadata.subsidiaryId`, null when the connection has none. */
  subsidiaryId: z.string().nullable()
});

export type RilletConnectionScope = z.infer<typeof RilletConnectionScopeSchema>;

export const RilletSalesRepFieldSelectionSchema = z.object({
  fieldId: z.string().min(1),
  /** The Field's name when it was chosen; shown if the Field disappears. */
  fieldName: z.string(),
  connection: RilletConnectionScopeSchema,
  selectedBy: z.string(),
  /** ISO timestamp. */
  selectedAt: z.string()
});

export type RilletSalesRepFieldSelection = z.infer<
  typeof RilletSalesRepFieldSelectionSchema
>;

/**
 * Read the selection from `metadata.settings`. `null`: the company has not
 * opted in, so invoices go out exactly as before. `"invalid"`: something is
 * stored but cannot be read; the opt-in is not silently dropped, delivery is
 * held until finance chooses again.
 */
export function readSalesRepFieldSelection(
  settings: Record<string, unknown> | null | undefined
): RilletSalesRepFieldSelection | null | "invalid" {
  const stored = settings?.[SALES_REP_FIELD_SETTINGS_KEY];
  if (stored === undefined || stored === null) return null;
  const parsed = RilletSalesRepFieldSelectionSchema.safeParse(stored);
  return parsed.success ? parsed.data : "invalid";
}

/** The connection scope of a Rillet provider's stored API-key credentials. */
export function rilletConnectionScope(
  credentials: unknown
): RilletConnectionScope {
  const creds = (credentials ?? {}) as {
    type?: unknown;
    environment?: unknown;
    providerMetadata?: { subsidiaryId?: unknown } | null;
  };
  const subsidiaryId = creds.providerMetadata?.subsidiaryId;
  return {
    environment:
      creds.type === "apiKey" && creds.environment === "sandbox"
        ? "sandbox"
        : "production",
    subsidiaryId:
      typeof subsidiaryId === "string" && subsidiaryId.length > 0
        ? subsidiaryId
        : null
  };
}

/**
 * One invoice line's captured rep.
 *
 * - `salesPersonCapturedAt` null: never captured. A line on a draft made
 *   before capture existed, or a line posted before it. No rep is sent.
 * - captured, `salesPersonId` null: deliberately blank. No rep is sent.
 * - captured with an id: send the value named `salesPersonName`.
 */
export type SalesRepLineCapture = {
  lineId: string;
  salesPersonId: string | null;
  salesPersonName: string | null;
  salesPersonCapturedAt: string | null;
};

/** A problem with the chosen Field itself; every line is held. */
export type SalesRepFieldIssueCode =
  /** Something is stored but is not a valid selection. */
  | "SELECTION_INVALID"
  /** Chosen on another environment or subsidiary than the current one. */
  | "CONNECTION_CHANGED"
  /** Rillet's Field list could not be read. */
  | "FIELDS_UNAVAILABLE"
  /** The Field is not in this Rillet organization any more. */
  | "FIELD_MISSING"
  /** The Field does not apply to revenue (invoices). */
  | "FIELD_NOT_REVENUE"
  /** The Field is not a single-value pick list on revenue. */
  | "FIELD_NOT_PICK_LIST";

/** A problem with one line's rep; that invoice is held. */
export type SalesRepLineIssueCode =
  /** No value in the Field has the rep's name. */
  | "VALUE_MISSING"
  /** Only deactivated values have the rep's name. */
  | "VALUE_INACTIVE"
  /** More than one active value has the rep's name. */
  | "VALUE_AMBIGUOUS"
  /** The rep was captured without a name, so nothing can be matched. */
  | "REP_NAME_MISSING"
  /** The Field is mandatory on revenue and this line has no rep. */
  | "FIELD_REQUIRED";

export type SalesRepFieldValueRef = {
  id: string;
  name: string;
  deactivated: boolean;
};

export type SalesRepLineResolution =
  | { lineId: string; state: "uncaptured" }
  | { lineId: string; state: "blank" }
  | {
      lineId: string;
      state: "matched";
      salesPersonId: string;
      salesPersonName: string;
      value: SalesRepFieldValueRef;
    }
  | {
      lineId: string;
      state: "unresolved";
      issue: SalesRepLineIssueCode;
      salesPersonId: string | null;
      salesPersonName: string | null;
      /** Values with the rep's name (inactive or duplicate ones). */
      candidates: SalesRepFieldValueRef[];
    };

export type SalesRepFieldSummary = {
  id: string;
  name: string;
  mandatory: boolean;
};

export type SalesRepFieldResolution =
  | { status: "not-configured" }
  | {
      status: "blocked";
      selection: RilletSalesRepFieldSelection | null;
      field: SalesRepFieldSummary | null;
      /** Field-level problems; empty when only lines are unresolved. */
      issues: SalesRepFieldIssueCode[];
      lines: SalesRepLineResolution[];
    }
  | {
      status: "ready";
      selection: RilletSalesRepFieldSelection;
      field: SalesRepFieldSummary;
      lines: SalesRepLineResolution[];
      /** The item `fields` entry per invoice line id; null sends none. */
      refsByLineId: ReadonlyMap<string, Rillet.ItemFieldRef | null>;
    };

/** Rillet trims value names and dedupes them; match them the same way,
 *  ignoring case and runs of spaces, so a near-duplicate reads as ambiguous
 *  rather than as a guess. */
export function normalizeRepName(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

type RevenueSettings = {
  applies: boolean;
  pickList: boolean;
  mandatory: boolean;
};

function revenueSettings(field: Rillet.Field): RevenueSettings {
  const revenue = (field.settings ?? {}).REVENUE;
  if (!revenue || typeof revenue !== "object")
    return { applies: false, pickList: false, mandatory: false };
  const { display, mandatory } = revenue as {
    display?: unknown;
    mandatory?: unknown;
  };
  return {
    applies: true,
    // STANDALONE is the single-select pick list (verified on the sandbox
    // 2026-12-09). FREE_TAG and anything unknown cannot carry one rep.
    pickList: display === "STANDALONE",
    mandatory: mandatory === true
  };
}

/**
 * Can this Field carry the rep on an invoice item? Empty means yes. Used by
 * the settings picker and again before every delivery.
 */
export function checkSalesRepField(
  field: Rillet.Field | undefined
): SalesRepFieldIssueCode[] {
  if (!field) return ["FIELD_MISSING"];
  const revenue = revenueSettings(field);
  if (!revenue.applies) return ["FIELD_NOT_REVENUE"];
  if (!revenue.pickList) return ["FIELD_NOT_PICK_LIST"];
  return [];
}

function sameConnection(
  a: RilletConnectionScope,
  b: RilletConnectionScope
): boolean {
  return a.environment === b.environment && a.subsidiaryId === b.subsidiaryId;
}

function toValueRef(value: Rillet.FieldValue): SalesRepFieldValueRef {
  return {
    id: value.id,
    name: value.name,
    deactivated: value.deactivated === true
  };
}

function resolveLine(
  line: SalesRepLineCapture,
  field: Rillet.Field,
  mandatory: boolean
): SalesRepLineResolution {
  if (!line.salesPersonCapturedAt) {
    return mandatory
      ? {
          lineId: line.lineId,
          state: "unresolved",
          issue: "FIELD_REQUIRED",
          salesPersonId: null,
          salesPersonName: null,
          candidates: []
        }
      : { lineId: line.lineId, state: "uncaptured" };
  }
  if (!line.salesPersonId) {
    return mandatory
      ? {
          lineId: line.lineId,
          state: "unresolved",
          issue: "FIELD_REQUIRED",
          salesPersonId: null,
          salesPersonName: null,
          candidates: []
        }
      : { lineId: line.lineId, state: "blank" };
  }
  const name = line.salesPersonName?.trim();
  if (!name) {
    return {
      lineId: line.lineId,
      state: "unresolved",
      issue: "REP_NAME_MISSING",
      salesPersonId: line.salesPersonId,
      salesPersonName: null,
      candidates: []
    };
  }
  const key = normalizeRepName(name);
  const named = (field.values ?? []).filter(
    (value) => normalizeRepName(value.name ?? "") === key
  );
  const active = named.filter((value) => value.deactivated !== true);
  const unresolved = (issue: SalesRepLineIssueCode) => ({
    lineId: line.lineId,
    state: "unresolved" as const,
    issue,
    salesPersonId: line.salesPersonId,
    salesPersonName: line.salesPersonName,
    candidates: named.map(toValueRef)
  });
  if (active.length === 1)
    return {
      lineId: line.lineId,
      state: "matched",
      salesPersonId: line.salesPersonId,
      salesPersonName: name,
      value: toValueRef(active[0]!)
    };
  if (active.length > 1) return unresolved("VALUE_AMBIGUOUS");
  if (named.length > 0) return unresolved("VALUE_INACTIVE");
  return unresolved("VALUE_MISSING");
}

/**
 * Resolve the rep Field and value of every line. Pure; the caller supplies
 * the Field list (`RilletProvider.listFields`, a GET) or `null` when the list
 * could not be read.
 *
 * `ready` carries the exact `{ field_id, field_value_id }` per line. Any
 * field-level issue or unresolved line makes the whole invoice `blocked`:
 * an invoice is sent with every rep or not at all.
 */
export function resolveSalesRepField(args: {
  selection: RilletSalesRepFieldSelection | null | "invalid";
  connection: RilletConnectionScope;
  fields: ReadonlyArray<Rillet.Field> | null;
  lines: ReadonlyArray<SalesRepLineCapture>;
}): SalesRepFieldResolution {
  const { selection, connection, fields, lines } = args;
  if (selection === null) return { status: "not-configured" };
  if (selection === "invalid")
    return {
      status: "blocked",
      selection: null,
      field: null,
      issues: ["SELECTION_INVALID"],
      lines: []
    };
  if (!sameConnection(selection.connection, connection))
    return {
      status: "blocked",
      selection,
      field: null,
      issues: ["CONNECTION_CHANGED"],
      lines: []
    };
  if (fields === null)
    return {
      status: "blocked",
      selection,
      field: null,
      issues: ["FIELDS_UNAVAILABLE"],
      lines: []
    };

  const field = fields.find((candidate) => candidate.id === selection.fieldId);
  const issues = checkSalesRepField(field);
  if (!field || issues.length > 0)
    return {
      status: "blocked",
      selection,
      field: field
        ? { id: field.id, name: field.name, mandatory: false }
        : null,
      issues,
      lines: []
    };

  const { mandatory } = revenueSettings(field);
  const summary: SalesRepFieldSummary = {
    id: field.id,
    name: field.name,
    mandatory
  };
  const resolved = lines.map((line) => resolveLine(line, field, mandatory));
  if (resolved.some((line) => line.state === "unresolved"))
    return {
      status: "blocked",
      selection,
      field: summary,
      issues: [],
      lines: resolved
    };

  const refsByLineId = new Map<string, Rillet.ItemFieldRef | null>(
    resolved.map((line) => [
      line.lineId,
      line.state === "matched"
        ? { field_id: field.id, field_value_id: line.value.id }
        : null
    ])
  );
  return {
    status: "ready",
    selection,
    field: summary,
    lines: resolved,
    refsByLineId
  };
}

const FIELD_ISSUE_TEXT: Record<SalesRepFieldIssueCode, string> = {
  SELECTION_INVALID:
    "the saved sales rep field cannot be read; choose the field again",
  CONNECTION_CHANGED:
    "the sales rep field was chosen for another Rillet environment or subsidiary; choose it again for this connection",
  FIELDS_UNAVAILABLE: "Rillet's fields could not be read; retry later",
  FIELD_MISSING: "the sales rep field is no longer in Rillet",
  FIELD_NOT_REVENUE: "the sales rep field does not apply to revenue",
  FIELD_NOT_PICK_LIST:
    "the sales rep field is not a single-value pick list on revenue"
};

const LINE_ISSUE_TEXT: Record<SalesRepLineIssueCode, string> = {
  VALUE_MISSING: "has no value in the field",
  VALUE_INACTIVE: "only has a deactivated value in the field",
  VALUE_AMBIGUOUS: "has more than one active value in the field",
  REP_NAME_MISSING: "has no name to match",
  FIELD_REQUIRED: "is required by the field but the line has none"
};

/** One sentence for finance: what holds the invoice, and what to fix. */
export function describeSalesRepFieldBlock(
  resolution: Extract<SalesRepFieldResolution, { status: "blocked" }>
): string {
  const fieldName =
    resolution.field?.name ?? resolution.selection?.fieldName ?? "";
  const prefix = `Sales rep field${fieldName ? ` "${fieldName}"` : ""}: `;
  if (resolution.issues.length > 0)
    return (
      prefix + resolution.issues.map((i) => FIELD_ISSUE_TEXT[i]).join("; ")
    );
  const parts = resolution.lines.flatMap((line) =>
    line.state === "unresolved"
      ? [
          `${line.salesPersonName ? `"${line.salesPersonName}"` : "a line"} ${
            LINE_ISSUE_TEXT[line.issue]
          }`
        ]
      : []
  );
  return `${prefix}${[...new Set(parts)].join("; ")}. Fix it in Rillet or in the integration settings, then retry.`;
}

/**
 * The stored selection of one company's Rillet integration. Read-only.
 *
 * @throws when the integration row cannot be read.
 */
export async function loadSalesRepFieldSelection(
  database: Kysely<KyselyDatabase>,
  args: { companyId: string; integrationId: string }
): Promise<RilletSalesRepFieldSelection | null | "invalid"> {
  const row = await database
    .selectFrom("companyIntegration")
    .select("metadata")
    .where("id", "=", args.integrationId)
    .where("companyId", "=", args.companyId)
    .executeTakeFirst();
  const metadata = (row?.metadata ?? {}) as Record<string, unknown>;
  return readSalesRepFieldSelection(
    metadata.settings as Record<string, unknown> | undefined
  );
}

/**
 * Resolve the rep of each line against the company's chosen Field. Reads
 * the stored selection and, only when the company opted in, Rillet's Field
 * list (one GET). Never writes locally or in Rillet, so settings, preview,
 * delivery and retry all call it.
 */
export async function loadSalesRepFieldResolution(args: {
  database: Kysely<KyselyDatabase>;
  companyId: string;
  integrationId: string;
  connection: RilletConnectionScope;
  listFields: () => Promise<Rillet.Field[]>;
  lines: ReadonlyArray<SalesRepLineCapture>;
}): Promise<SalesRepFieldResolution> {
  const selection = await loadSalesRepFieldSelection(args.database, args);
  if (selection === null) return { status: "not-configured" };
  let fields: Rillet.Field[] | null = null;
  if (selection !== "invalid") {
    try {
      fields = await args.listFields();
    } catch (error) {
      // Held as FIELDS_UNAVAILABLE and retried; nothing was sent.
      logger.error("Failed to read Rillet fields for the sales rep", {
        companyId: args.companyId,
        error
      });
      fields = null;
    }
  }
  return resolveSalesRepField({
    selection,
    connection: args.connection,
    fields,
    lines: args.lines
  });
}
