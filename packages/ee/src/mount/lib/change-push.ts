// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * Push on change: with "Push on change" on for an entity type, a change to a
 * customer, supplier or part asks for a push of that entity type a minute
 * later, instead of waiting for the daily sweep. Pure: the event handler,
 * the debounced job and the subscription writers own the reads and writes.
 */

import {
  MOUNT_ENTITY_TYPES,
  type MountEntityType,
  type MountPublishRecord
} from "./types";

/**
 * The metadata key holding push on change, one boolean per entity type
 * (`pushOnChange.customer`). The switch beside each Push action writes it.
 */
export const MOUNT_PUSH_ON_CHANGE_SETTING = "pushOnChange";

/** The name of the company's event-system subscriptions for push on change. */
export const MOUNT_CHANGE_SUBSCRIPTION_NAME = "mount-publish";

/**
 * The tables whose changes make a record stale in Mount, the entity type each
 * one stales, and the columns of it Mount receives. Tax ids live on their own
 * rows, so an edit there leaves the customer or supplier row untouched. A
 * part's `active` and `revision` decide which revision the `parts` view
 * surfaces, and that revision is the one pushed.
 */
export const MOUNT_CHANGE_SOURCES: ReadonlyArray<{
  table: "customer" | "customerTax" | "supplier" | "supplierTax" | "item";
  entityType: MountEntityType;
  fields: readonly string[];
  /** Database-level filter on the new row: only parts are pushed. */
  filter?: Record<string, string>;
}> = [
  {
    table: "customer",
    entityType: "customer",
    fields: ["readableId", "name", "website"]
  },
  {
    table: "customerTax",
    entityType: "customer",
    fields: ["taxId", "vatNumber"]
  },
  {
    table: "supplier",
    entityType: "supplier",
    fields: ["readableId", "name", "website"]
  },
  {
    table: "supplierTax",
    entityType: "supplier",
    fields: ["taxId", "vatNumber"]
  },
  {
    table: "item",
    entityType: "item",
    fields: ["readableId", "name", "type", "active", "revision"],
    filter: { type: "Part" }
  }
];

/**
 * How long a change waits for a running push of its entity type to end, per
 * check, and how many checks before it asks for its own push anyway.
 */
export const MOUNT_CHANGE_WAIT = "60s";
export const MOUNT_CHANGE_MAX_WAITS = 20;

/**
 * A run record not written for this long is no longer running: its job died
 * without recording the failure. A change then stops waiting for it.
 */
const RUNNING_RECORD_STALE_MS = 15 * 60 * 1000;

/**
 * Whether push on change is on for an entity type. Only a stored `true` is
 * on: a company that never turned it on has no value, and stays off.
 */
export function isMountPushOnChangeEnabled(
  metadata: unknown,
  entityType: MountEntityType
): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  const setting = (metadata as Record<string, unknown>)[
    MOUNT_PUSH_ON_CHANGE_SETTING
  ];
  if (!setting || typeof setting !== "object") return false;
  return (setting as Record<string, unknown>)[entityType] === true;
}

/** Push on change for every entity type, off where nothing is stored. */
export function mountPushOnChangeByType(
  metadata: unknown
): Record<MountEntityType, boolean> {
  return Object.fromEntries(
    MOUNT_ENTITY_TYPES.map((entityType) => [
      entityType,
      isMountPushOnChangeEnabled(metadata, entityType)
    ])
  ) as Record<MountEntityType, boolean>;
}

type MountChangeEvent = {
  table: string;
  operation: "INSERT" | "UPDATE" | "DELETE" | "TRUNCATE";
  new: Record<string, unknown> | null;
  old: Record<string, unknown> | null;
};

/**
 * The entity type a queued change stales in Mount, or null when Mount gets
 * nothing new from it: an update of columns Mount does not receive (the
 * embedding job's write after a name edit is one), a delete, or a table that
 * is not a source.
 */
export function mountChangeEntityType(
  event: MountChangeEvent
): MountEntityType | null {
  const source = MOUNT_CHANGE_SOURCES.find(
    (entry) => entry.table === event.table
  );
  if (!source) return null;

  const after = event.new ?? {};
  if (
    source.filter &&
    !Object.entries(source.filter).every(([key, value]) => after[key] === value)
  ) {
    return null;
  }

  if (event.operation === "INSERT") return source.entityType;
  if (event.operation !== "UPDATE") return null;

  const before = event.old ?? {};
  const changed = source.fields.some(
    (field) => (before[field] ?? null) !== (after[field] ?? null)
  );
  return changed ? source.entityType : null;
}

/**
 * What a change does once its debounce ends: nothing when the integration is
 * inactive or push on change is off for its entity type; wait while a push of its entity type is
 * running, so two runs do not overwrite each other's record on the page;
 * otherwise go on to look for stale records.
 */
export function mountChangePushGate({
  active,
  metadata,
  entityType,
  record,
  now,
  waits
}: {
  active: boolean;
  metadata: unknown;
  entityType: MountEntityType;
  record: MountPublishRecord | undefined;
  now: string;
  waits: number;
}): "off" | "wait" | "go" {
  if (!active || !isMountPushOnChangeEnabled(metadata, entityType)) {
    return "off";
  }
  if (waits >= MOUNT_CHANGE_MAX_WAITS) return "go";
  if (record?.status !== "running" || !record.at) return "go";
  const age = Date.parse(now) - Date.parse(record.at);
  return age < RUNNING_RECORD_STALE_MS ? "wait" : "go";
}
