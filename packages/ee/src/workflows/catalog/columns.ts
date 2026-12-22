// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { WorkflowCatalog } from "../definition/catalog";
import type { ValueType } from "../definition/types";
import { REGISTRY_ENTRIES } from "./entities";

/** Ids a person types in by hand, such as a supplier's delivery note number. */
const TYPED_ID_COLUMNS = new Set(["externalDocumentId"]);

/**
 * Whether `column` holds a number a person reads, such as `J000002`: the
 * record's own (`jobId` on a job, `readableId`) or another record's
 * (`jobReadableId`).
 */
export function isReadableIdColumn(
  entity: string,
  column: string,
  display: readonly string[] | undefined
): boolean {
  return (
    column === "readableId" ||
    column.endsWith("ReadableId") ||
    column === `${entity}Id` ||
    (column.endsWith("Id") && (display?.includes(column) ?? false))
  );
}

/**
 * Whether a builder hides `column` from a person: the row's `id`, or text that
 * holds another row's internal id (`customerId` on a job, not linked as a
 * record). A saved workflow that names one still runs.
 */
export function isInternalColumn(
  entity: string,
  column: string,
  type: ValueType | undefined,
  display: readonly string[] | undefined
): boolean {
  if (column === "id") return true;
  if (type?.kind !== "primitive" || type.of !== "string") return false;
  if (!column.endsWith("Id")) return false;
  if (TYPED_ID_COLUMNS.has(column)) return false;
  return !isReadableIdColumn(entity, column, display);
}

/**
 * A record's fields a person may pick, without the internal ids
 * (`isInternalColumn`). `keep` stays listed, so a saved choice still shows.
 */
export function pickableProperties(
  catalog: WorkflowCatalog,
  entity: string,
  keep?: string
): [string, ValueType][] {
  const display = REGISTRY_ENTRIES[entity]?.display;
  return Object.entries(catalog.getEntity(entity)?.properties ?? {}).filter(
    ([column, type]) =>
      column === keep || !isInternalColumn(entity, column, type, display)
  );
}
