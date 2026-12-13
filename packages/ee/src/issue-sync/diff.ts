// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type {
  FieldValues,
  LinkSync,
  SnapshotValue,
  SyncedField
} from "./types";

const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? null) === (b ?? null);

/**
 * The fields whose Carbon value differs from the snapshot's `carbon` value.
 * With no snapshot (a first sync, or a link made before snapshots), every
 * field counts as changed.
 */
export function changedOutbound(
  fields: SyncedField[],
  carbon: FieldValues,
  sync: LinkSync | null
): SyncedField[] {
  if (!sync) return [...fields];
  return fields.filter((f) => !same(carbon[f], sync.values[f]?.carbon));
}

/** The fields whose issue value differs from the snapshot's `remote` value. */
export function changedInbound(
  fields: SyncedField[],
  remote: FieldValues,
  sync: LinkSync | null
): SyncedField[] {
  if (!sync) return [...fields];
  return fields.filter((f) => !same(remote[f], sync.values[f]?.remote));
}

/** What a snapshot holds of `fields` once both sides have the same change. */
export function snapshotUpdates(
  fields: SyncedField[],
  carbon: FieldValues,
  remote: FieldValues
): Partial<Record<SyncedField, SnapshotValue>> {
  const updates: Partial<Record<SyncedField, SnapshotValue>> = {};
  for (const field of fields) {
    updates[field] = {
      carbon: carbon[field] ?? null,
      remote: remote[field] ?? null
    };
  }
  return updates;
}

/**
 * Merge field updates into a snapshot. Fields not in `updates` keep their
 * values. `refused` replaces the old refusal when it is given; `null` clears it.
 */
export function nextSync(
  sync: LinkSync | null,
  updates: Partial<Record<SyncedField, SnapshotValue>>,
  refused?: LinkSync["refused"]
): LinkSync {
  return {
    values: { ...(sync?.values ?? {}), ...updates },
    refused: refused === undefined ? (sync?.refused ?? null) : refused
  };
}

/**
 * The fields a first outbound sync pushes: only what Carbon has. An empty
 * Carbon value never overwrites the issue's (a picked assignee, a description).
 */
export function firstSyncOutbound(
  fields: SyncedField[],
  carbon: FieldValues
): SyncedField[] {
  return fields.filter((field) => (carbon[field] ?? null) !== null);
}

/**
 * The fields a first inbound sync takes: the issue's values, but never an
 * empty one, and never over a description Carbon already has (that one goes
 * to the issue instead).
 */
export function firstSyncInbound(
  fields: SyncedField[],
  remote: FieldValues,
  carbon: FieldValues
): SyncedField[] {
  return fields.filter(
    (field) =>
      (remote[field] ?? null) !== null &&
      !(field === "description" && (carbon.description ?? null) !== null)
  );
}
