// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  CUSTOM_FIELD_PREFIX,
  entityValue,
  isNull,
  listValue,
  MAX_LIST_ITEMS,
  nullValue,
  REGISTRY_ENTRIES,
  type RuntimeValue,
  type SearchCriterion,
  type SearchOutcome,
  WORKFLOW_ENTITIES,
  type WorkflowCatalog
} from "@carbon/ee/workflows";
import type { SupabaseClient } from "@supabase/supabase-js";
import { selectInCompany, withoutMembership } from "../company-scope";

/** The scalar a criterion filters by; a list has no single value to compare. */
function scalarOf(value: RuntimeValue): string | number | boolean | undefined {
  if (value.kind === "entity") return value.id;
  if (
    value.kind === "list" ||
    value.kind === "pairs" ||
    value.kind === "record"
  ) {
    return undefined;
  }
  return value.value === null ? undefined : value.value;
}

/**
 * The columns the catalog declares for this entity, and nothing else.
 *
 * The row rides along on the entity value and lands in `workflowStepRun.output`,
 * kept for 30 days — so `select("*")` would be both a payload-size problem on wide
 * tables and a data-minimisation one on `supplier`, `user` and `salesOrder`. A
 * dot-path can only reach a declared property anyway. `id` is forced in because
 * the row is keyed by it.
 */
function selectedColumns(entity: string): string | undefined {
  const properties = WORKFLOW_ENTITIES[entity];
  if (properties === undefined) return undefined;
  const columns = Object.keys(properties);
  if (columns.length === 0) return undefined;
  return columns.includes("id")
    ? columns.join(", ")
    : ["id", ...columns].join(", ");
}

function foundNothing(entity: string, returns: "one" | "list"): SearchOutcome {
  const value =
    returns === "one"
      ? nullValue()
      : listValue({ kind: "entity", of: entity }, []).value;
  return { ok: true, value, matched: 0, dropped: 0 };
}

/** One PostgREST filter a criterion became. */
type SearchFilter =
  | { field: string; method: "isNull" | "notNull" }
  | {
      field: string;
      method: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "ilike";
      value: string | number | boolean;
    };

/** What a search reads, or the answer it gives without reading. Operators mean
 * exactly what `runtime/compare.ts` says they mean, so the two can never disagree. */
export function planSearch(
  entity: string,
  returns: "one" | "list",
  criteria: SearchCriterion[],
  catalog?: WorkflowCatalog
):
  | { answer: SearchOutcome }
  | {
      table: string;
      columns: string;
      filters: SearchFilter[];
      customFieldIds: Set<string>;
    } {
  const table = REGISTRY_ENTRIES[entity]?.table;
  const columns = selectedColumns(entity);
  if (table === undefined || columns === undefined) {
    return {
      answer: { ok: false, error: `We no longer know what a ${entity} is.` }
    };
  }

  const filters: SearchFilter[] = [];
  for (const criterion of criteria) {
    const { field, operator, value } = criterion;

    // Checked at publish time too (definition/nodes.ts). Repeated here because a
    // field name goes straight into a PostgREST filter, and a definition saved
    // before a catalog change was validated against a catalog that no longer exists.
    if (!(field in (WORKFLOW_ENTITIES[entity] ?? {}))) {
      return {
        answer: {
          ok: false,
          error: `We cannot search a ${entity} by "${field}".`
        }
      };
    }

    if (isNull(value)) {
      // Nothing is only ever equal or unequal to nothing; it is never ordered.
      if (operator === "eq") {
        filters.push({ field, method: "isNull" });
        continue;
      }
      if (operator === "neq") {
        filters.push({ field, method: "notNull" });
        continue;
      }
      return { answer: foundNothing(entity, returns) };
    }

    const scalar = scalarOf(value);
    if (scalar === undefined) {
      return {
        answer: {
          ok: false,
          error: `We cannot search "${field}" for that kind of value.`
        }
      };
    }

    switch (operator) {
      case "eq":
      case "neq":
      case "gt":
      case "gte":
      case "lt":
      case "lte":
        filters.push({ field, method: operator, value: scalar });
        break;
      // ilike, because these three ignore case and eq/neq do not.
      case "contains":
        filters.push({ field, method: "ilike", value: `%${scalar}%` });
        break;
      case "startsWith":
        filters.push({ field, method: "ilike", value: `${scalar}%` });
        break;
      case "endsWith":
        filters.push({ field, method: "ilike", value: `%${scalar}` });
        break;
      default:
        return {
          answer: { ok: false, error: `We cannot search by "${operator}".` }
        };
    }
  }
  // A field id is a JSON key. Never splice it into the PostgREST selector.
  const customFieldIds = new Set(
    Object.keys(catalog?.getEntity(entity)?.properties ?? {})
      .filter((key) => key.startsWith(CUSTOM_FIELD_PREFIX))
      .map((key) => key.slice(CUSTOM_FIELD_PREFIX.length))
  );
  return {
    table,
    columns: customFieldIds.size ? `${columns}, customFields` : columns,
    filters,
    customFieldIds
  };
}

/** Runs one Lookup node's search as the workflow's owner. */
export async function runSearch(params: {
  client: SupabaseClient<Database>;
  companyId: string;
  catalog?: WorkflowCatalog;
  entity: string;
  returns: "one" | "list";
  criteria: SearchCriterion[];
}): Promise<SearchOutcome> {
  const { client, companyId, entity, returns, criteria } = params;

  const plan = planSearch(entity, returns, criteria, params.catalog);
  if ("answer" in plan) return plan.answer;
  const { table, columns, filters, customFieldIds } = plan;

  // The entity is only known at run time; typing it costs a 350-way instantiation.
  const untyped = client as unknown as SupabaseClient;
  let query = selectInCompany(untyped, table, columns, companyId);

  for (const filter of filters) {
    const { field } = filter;
    switch (filter.method) {
      case "isNull":
        query = query.is(field, null);
        break;
      case "notNull":
        query = query.not(field, "is", null);
        break;
      case "eq":
        query = query.eq(field, filter.value);
        break;
      case "neq":
        query = query.neq(field, filter.value);
        break;
      case "gt":
        query = query.gt(field, filter.value);
        break;
      case "gte":
        query = query.gte(field, filter.value);
        break;
      case "lt":
        query = query.lt(field, filter.value);
        break;
      case "lte":
        query = query.lte(field, filter.value);
        break;
      case "ilike":
        query = query.ilike(field, String(filter.value));
        break;
    }
  }

  // Newest first makes "the one" deterministic; one over the cap makes an
  // over-cap list detectable.
  const { data, error } = await query
    .order("createdAt", { ascending: false })
    .limit(MAX_LIST_ITEMS + 1);

  if (error) return { ok: false, error: error.message };

  // A run-time column list makes PostgREST's return type unresolvable.
  const rows = (data ?? []) as unknown as Record<string, unknown>[];
  const found: RuntimeValue[] = [];
  for (const row of rows) {
    // Only active fields in the owner's catalog may travel with a result.
    if (row.customFields && typeof row.customFields === "object") {
      row.customFields = Object.fromEntries(
        Object.entries(row.customFields).filter(([id]) =>
          customFieldIds.has(id)
        )
      );
    }
    // The row rides along, so a later dot-path costs no second read.
    if (typeof row.id === "string")
      found.push(entityValue(entity, row.id, withoutMembership(table, row)));
  }

  if (returns === "one") {
    const first = found[0];
    if (first === undefined) return foundNothing(entity, returns);
    return { ok: true, value: first, matched: 1, dropped: found.length - 1 };
  }

  const capped = listValue({ kind: "entity", of: entity }, found);
  return {
    ok: true,
    value: capped.value,
    matched: found.length - capped.dropped,
    dropped: capped.dropped
  };
}
