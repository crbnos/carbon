// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Database, fetchAllByIds } from "@carbon/database";
import { getLogger } from "@carbon/logger";
import { formatDate } from "@carbon/utils/date";
import type { ProductLabelItem } from "@carbon/utils/labels";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  type CustomFieldPrintType,
  customFieldNameKind,
  formatCustomFieldValue,
  labelTrackingType,
  shelfLifeTypeLabel
} from "./item-print-facts";

const logger = getLogger("lib", "item-print-facts");

type Client = SupabaseClient<Database>;
type ItemType = Database["public"]["Enums"]["itemType"];

/** What a document or label prints about one item. */
export type ItemPrintFacts = {
  readableId: string;
  revision: string;
  trackingType: string;
  /** Empty when the item's shelf life is not managed. */
  shelfLifeType: string;
  /** The values of the custom fields of the item's own type table, formatted, by field id. */
  customFields: Record<string, string>;
};

/** The type table that holds an item's custom fields, keyed by the item's readable id. */
const TYPE_TABLES: Partial<
  Record<ItemType, "part" | "material" | "tool" | "consumable" | "service">
> = {
  Part: "part",
  Material: "material",
  Tool: "tool",
  Consumable: "consumable",
  Service: "service"
};
type TypeTable = NonNullable<(typeof TYPE_TABLES)[ItemType]>;

function must<T>(
  result: { data: T | null; error: unknown },
  what: string,
  companyId: string
): T {
  if (result.error || result.data == null) {
    logger.error("Failed to load {what}", {
      what,
      companyId,
      error: result.error
    });
    throw new Error(`Failed to load ${what}`);
  }
  return result.data;
}

/**
 * Read once what each item prints: its revision, tracking type, shelf-life
 * type and its type table's custom fields, dates through `printDate`. A material
 * field is absent on a part. Throws when a read fails.
 *
 * @param client - Reads the item facts; a label picks it with `labelFactsClient`.
 *   Every read pins `companyId`, so the service role reads one company only.
 */
export async function loadItemPrintFacts(
  client: Client,
  args: {
    companyId: string;
    itemIds: readonly string[];
    printDate: (value: string) => string;
  }
): Promise<Map<string, ItemPrintFacts>> {
  const { companyId, printDate } = args;
  const itemIds = [...new Set(args.itemIds)];
  const facts = new Map<string, ItemPrintFacts>();
  if (itemIds.length === 0) return facts;

  const [itemsResult, shelfLifeResult] = await Promise.all([
    fetchAllByIds(itemIds, (batch) =>
      client
        .from("item")
        .select("id, readableId, revision, type, itemTrackingType")
        .in("id", batch)
        .eq("companyId", companyId)
        .order("id")
    ),
    fetchAllByIds(itemIds, (batch) =>
      client
        .from("itemShelfLife")
        .select("itemId, mode")
        .in("itemId", batch)
        .eq("companyId", companyId)
        .order("itemId")
    )
  ]);
  const items = must(itemsResult, "items", companyId);
  const shelfLife = new Map(
    must(shelfLifeResult, "item shelf life", companyId).map((row) => [
      row.itemId,
      row.mode
    ])
  );

  const readableIdsByTable = new Map<TypeTable, Set<string>>();
  for (const item of items) {
    const table = TYPE_TABLES[item.type];
    if (!table) continue;
    const ids = readableIdsByTable.get(table) ?? new Set<string>();
    ids.add(item.readableId);
    readableIdsByTable.set(table, ids);
  }
  const tables = [...readableIdsByTable.keys()];

  const [typeRowResults, fieldsResult] = await Promise.all([
    Promise.all(
      tables.map((table) =>
        fetchAllByIds([...readableIdsByTable.get(table)!], (batch) =>
          client
            .from(table)
            .select("id, customFields")
            .in("id", batch)
            .eq("companyId", companyId)
            .order("id")
        )
      )
    ),
    tables.length > 0
      ? client
          .from("customField")
          .select(
            "id, table, attributeDataType(isBoolean, isDate, isUser, isCustomer, isSupplier)"
          )
          .eq("companyId", companyId)
          .in("table", tables)
      : Promise.resolve({ data: [], error: null })
  ]);

  const valuesByTable = new Map<string, Map<string, Record<string, unknown>>>();
  tables.forEach((table, index) => {
    const rows = must(typeRowResults[index]!, `${table} rows`, companyId);
    valuesByTable.set(
      table,
      new Map(
        rows.map((row) => [
          row.id,
          (row.customFields ?? {}) as Record<string, unknown>
        ])
      )
    );
  });
  const fields = must(fieldsResult, "custom fields", companyId);
  const fieldTypes = new Map<string, CustomFieldPrintType | null>(
    fields.map((field) => [field.id, field.attributeDataType])
  );
  // A switched-off Yes/No field can be missing from the row; it still prints No.
  const yesNoFieldIds = (table: TypeTable) =>
    fields.flatMap((field) =>
      field.table === table && field.attributeDataType?.isBoolean
        ? [field.id]
        : []
    );

  const names = await loadNames(
    client,
    companyId,
    [...valuesByTable.values()].flatMap((byId) => [...byId.values()]),
    fieldTypes
  );

  for (const item of items) {
    const table = TYPE_TABLES[item.type];
    const values = table
      ? (valuesByTable.get(table)?.get(item.readableId) ?? {})
      : {};
    const customFields: Record<string, string> = {};
    for (const fieldId of table ? yesNoFieldIds(table) : []) {
      customFields[fieldId] = "No";
    }
    for (const [fieldId, value] of Object.entries(values)) {
      if (!fieldTypes.has(fieldId)) continue;
      customFields[fieldId] = formatCustomFieldValue(
        value,
        fieldTypes.get(fieldId),
        names,
        printDate
      );
    }
    facts.set(item.id, {
      readableId: item.readableId,
      revision: item.revision ?? "",
      trackingType: item.itemTrackingType,
      shelfLifeType: shelfLifeTypeLabel(shelfLife.get(item.id)),
      customFields
    });
  }
  return facts;
}

/**
 * The names of the users, customers and suppliers the values hold, one read per
 * kind, each in this company only: a user is named only as one of its employees.
 */
async function loadNames(
  client: Client,
  companyId: string,
  valueSets: Record<string, unknown>[],
  fieldTypes: Map<string, CustomFieldPrintType | null>
): Promise<Map<string, string>> {
  const ids = {
    user: new Set<string>(),
    customer: new Set<string>(),
    supplier: new Set<string>()
  };
  for (const values of valueSets) {
    for (const [fieldId, value] of Object.entries(values)) {
      const kind = customFieldNameKind(fieldTypes.get(fieldId));
      if (kind && typeof value === "string" && value) ids[kind].add(value);
    }
  }

  const [users, customers, suppliers] = await Promise.all([
    fetchAllByIds([...ids.user], (batch) =>
      client
        .from("employees")
        .select("id, name")
        .in("id", batch)
        .eq("companyId", companyId)
        .order("id")
    ),
    fetchAllByIds([...ids.customer], (batch) =>
      client
        .from("customer")
        .select("id, name")
        .in("id", batch)
        .eq("companyId", companyId)
        .order("id")
    ),
    fetchAllByIds([...ids.supplier], (batch) =>
      client
        .from("supplier")
        .select("id, name")
        .in("id", batch)
        .eq("companyId", companyId)
        .order("id")
    )
  ]);
  return new Map([
    ...must(users, "users", companyId).flatMap((row) =>
      row.id ? [[row.id, row.name ?? ""] as const] : []
    ),
    ...must(customers, "customers", companyId).map(
      (row) => [row.id, row.name] as const
    ),
    ...must(suppliers, "suppliers", companyId).map(
      (row) => [row.id, row.name] as const
    )
  ]);
}

/** Who prints a label: the caller `authorize` returned, and the service role. */
export type LabelReader = {
  /** The caller's own client, under its row-level security. */
  client: Client;
  /** `authorize`'s role; `null` for an API key. */
  role: string | null;
  serviceRole: Client;
};

/**
 * An employee's label prints the company's facts whatever their module
 * permissions (shelf life, customer and supplier names sit behind them), as
 * `authorize`'s `bypassRls` grants an employee. Any other caller, an API key
 * included, reads under its own permissions.
 */
export function labelFactsClient(reader: LabelReader): Client {
  return reader.role === "employee" ? reader.serviceRole : reader.client;
}

/**
 * One tracking label per tracked entity of this company, in the order given,
 * with the item's real revision, the tracking `labelTrackingType` picks, the
 * batch's expiry and the item's shelf-life type and custom fields. Labels have
 * no locale: dates print as ISO `YYYY-MM-DD`, custom field values in `en-US`.
 * Throws when a read fails.
 */
export async function loadProductLabelItems(
  reader: LabelReader,
  args: { companyId: string; trackedEntityIds: readonly string[] }
): Promise<ProductLabelItem[]> {
  const client = labelFactsClient(reader);
  const { companyId } = args;
  const trackedEntityIds = [...new Set(args.trackedEntityIds)];
  if (trackedEntityIds.length === 0) return [];

  const entities = must(
    await fetchAllByIds(trackedEntityIds, (batch) =>
      client
        .from("trackedEntity")
        .select(
          "id, readableId, quantity, expirationDate, itemId, sourceDocument, sourceDocumentId, sourceDocumentReadableId"
        )
        .in("id", batch)
        .eq("companyId", companyId)
        .order("id")
    ),
    "tracked entities",
    companyId
  );
  // `sourceDocumentId` is the item only on an Item-sourced entity.
  const itemIdOf = (entity: (typeof entities)[number]) =>
    entity.itemId ??
    (entity.sourceDocument === "Item" ? entity.sourceDocumentId : null);

  const facts = await loadItemPrintFacts(client, {
    companyId,
    itemIds: entities.flatMap((entity) => itemIdOf(entity) ?? []),
    printDate: (value) => formatDate(value, undefined, "en-US")
  });

  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  return trackedEntityIds.flatMap((id) => {
    const entity = byId.get(id);
    if (!entity) return [];
    const item = facts.get(itemIdOf(entity) ?? "");
    return {
      itemId: item?.readableId ?? entity.sourceDocumentReadableId ?? "",
      revision: item?.revision ?? "",
      number: entity.readableId ?? "",
      trackedEntityId: entity.id,
      quantity: entity.quantity,
      trackingType: labelTrackingType(item?.trackingType, entity.quantity),
      expirationDate: entity.expirationDate?.slice(0, 10) ?? null,
      shelfLifeType: item?.shelfLifeType ?? "",
      customFields: item?.customFields ?? {}
    };
  });
}
