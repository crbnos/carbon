// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TrackedActivityAttributes } from "@carbon/utils/types";

export type BatchRow = { index: number; id: string; quantity: number };
export type SerialRow = { index: number; id: string };

/**
 * What the operator set on each row of an issue, only the fields they set:
 * `null` until they set one.
 */
export type RowEdits<Row extends { index: number }> = Array<
  Partial<Omit<Row, "index">>
> | null;

/**
 * The rows an issue shows: what the operator set on each row, over the rows
 * the dialog fills in (the lots a picking list brought or suggests, the sole
 * lot, or an empty row). Until the operator sets something, the filled-in
 * rows show as they are, so lots that arrive late still fill in. A field the
 * operator set stands; a field they did not follows the filled-in row, so a
 * quantity typed before the picked lot arrived is issued from that lot.
 */
export function shownRows<Row extends { index: number }>(
  base: Row[],
  edits: RowEdits<Row>,
  blank: Row
): Row[] {
  if (!edits) return base;
  return edits.map((edit, index) => ({
    ...(base[index] ?? blank),
    ...edit,
    index
  }));
}

function editsOf<Row extends { index: number }>(
  edits: RowEdits<Row>,
  count: number
): Array<Partial<Omit<Row, "index">>> {
  return edits ?? Array.from({ length: count }, () => ({}));
}

/** The edits after the operator sets `change` on one of `count` shown rows. */
export function editRow<Row extends { index: number }>(
  edits: RowEdits<Row>,
  args: { count: number; index: number; change: Partial<Omit<Row, "index">> }
): Array<Partial<Omit<Row, "index">>> {
  return editsOf(edits, args.count).map((edit, index) =>
    index === args.index ? { ...edit, ...args.change } : edit
  );
}

/** The edits after the operator adds `row` after the `count` shown rows. */
export function addRow<Row extends { index: number }>(
  edits: RowEdits<Row>,
  args: { count: number; row: Omit<Row, "index"> }
): Array<Partial<Omit<Row, "index">>> {
  return [...editsOf(edits, args.count), args.row];
}

/**
 * The edits after the operator removes one of the shown rows. The rows after
 * it move up, so each row left keeps what it shows: an edit kept by position
 * would land on another row's filled-in lot.
 */
export function removeRow<Row extends { index: number }>(
  shown: Row[],
  index: number
): Array<Partial<Omit<Row, "index">>> {
  return shown
    .filter((row) => row.index !== index)
    .map(({ index: _index, ...row }) => row);
}

/**
 * The parts inside a unit that were consumed on this job material. One item
 * can be on several lines, and a give-back or a scrap is booked against the
 * line it is opened from. An old record that names no line shows on each.
 */
export function inputsOfMaterial<Input extends { activityAttributes: unknown }>(
  inputs: Input[],
  materialId: string | null | undefined
): Input[] {
  if (!materialId) return [];
  return inputs.filter((input) => {
    const line = (
      input.activityAttributes as TrackedActivityAttributes | null
    )?.["Job Material"];
    return !line || line === materialId;
  });
}
