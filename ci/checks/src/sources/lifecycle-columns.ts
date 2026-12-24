// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Enums named like a status that are not a lifecycle: a classification or
 * a measured result that is set to whatever is true now, never moved from
 * one expected state to the next, and the progress of a single background
 * job.
 */
export const NOT_LIFECYCLE_ENUMS = new Set([
  // Classification, edited freely.
  "flsaStatus",
  "itemRevisionStatus",
  // An on/off switch.
  "accountingPeriodStatus",
  "gaugeStatus",
  // A measured result.
  "inspectionStatus",
  "gaugeCalibrationStatus",
  // One job's own progress, written only by that job.
  "modelProcessingStatus",
  "documentExtractionStatus",
  // A run's outcome, written once when the run ends.
  "planningRunStatus"
]);

/**
 * Append-only logs not named `…History`: each row keeps a record's status as
 * it was when the row was written, and nothing moves it after.
 */
export const LOG_TABLES = new Set([
  // the planning actions an MRP run created, updated or deleted
  "planningRunActionChange"
]);

/**
 * The enum-typed lifecycle columns per table: `status` and `…Status`, less
 * `NOT_LIFECYCLE_ENUMS`. A `…History` table, or one of `LOG_TABLES`, is an
 * append-only log, so it is left out.
 */
export const lifecycleColumns = (
  columnTypes: Map<string, Map<string, string>>
): Map<string, Set<string>> => {
  const out = new Map<string, Set<string>>();
  for (const [table, columns] of columnTypes) {
    if (/History$/.test(table) || LOG_TABLES.has(table)) continue;
    const status = [...columns]
      .filter(([name, type]) => {
        if (!/^(?:status|\w+Status)$/.test(name)) return false;
        const enumName =
          /^Database\["public"\]\["Enums"\]\["(\w+)"\](?: \| null)?$/.exec(
            type
          )?.[1];
        return enumName !== undefined && !NOT_LIFECYCLE_ENUMS.has(enumName);
      })
      .map(([name]) => name);
    if (status.length > 0) out.set(table, new Set(status));
  }
  return out;
};

/** A machine's export name: `salesOrder` + `status` → `salesOrderStatus`. */
export const machineName = (table: string, column: string) =>
  `${table}${column.charAt(0).toUpperCase()}${column.slice(1)}`;
