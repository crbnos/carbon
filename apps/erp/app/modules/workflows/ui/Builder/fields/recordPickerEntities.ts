// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { REGISTRY_ENTRIES } from "@carbon/ee/workflows";

/** The entities `RECORD_PICKERS` has a selector for. Apart from the pickers so
 * pure field logic can ask without importing React components or Lingui. */
export const RECORD_PICKER_ENTITIES = [
  "customer",
  "supplier",
  "item",
  "location",
  "nonConformanceType",
  "user",
  "group"
] as const;

export type RecordPickerEntity = (typeof RECORD_PICKER_ENTITIES)[number];

export const hasRecordPicker = (entity: string): entity is RecordPickerEntity =>
  (RECORD_PICKER_ENTITIES as readonly string[]).includes(entity);

/**
 * Whether the search picker can offer this record: it has no selector of its
 * own, and a number a person reads names it (`J000002`). A job operation is
 * named by a description many jobs share, so it comes only from an earlier step.
 */
export const hasSearchPicker = (entity: string): boolean =>
  !hasRecordPicker(entity) &&
  (REGISTRY_ENTRIES[entity]?.display?.[0]?.endsWith("Id") ?? false);

/** Whether a person can choose this record by hand, without an earlier step. */
export const canPickRecord = (entity: string): boolean =>
  hasRecordPicker(entity) || hasSearchPicker(entity);
