// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { equals } from "@carbon/database/precision";
import { getErrorMessage } from "@carbon/utils/errors";
import type { SupabaseClient } from "@supabase/supabase-js";
import { erpPosting } from "#/services/erp";
import { isPickingListLocked } from "#/services/models";
import { parseItemCode } from "#/utils/itemScan";
import {
  type PickScanTarget,
  planPickScan,
  splitPickScan
} from "#/utils/pickScan";

type Client = SupabaseClient<Database>;

export type PickScanItem = {
  id: string;
  name: string;
  readableId: string;
  unitOfMeasureCode: string | null;
};

/** Where one target's parts go: the box a kitter fills for a job operation. */
export type PickScanKit = {
  jobId: string | null;
  operation: string | null;
  workCenter: string | null;
};

export type PickScanResult =
  | { kind: "notOnList" }
  | { kind: "closed" }
  | { kind: "complete"; item: PickScanItem }
  | { kind: "tracked"; item: PickScanItem; lineId: string }
  | {
      kind: "pick";
      item: PickScanItem;
      total: number;
      targets: (PickScanTarget & { kit: PickScanKit })[];
    };

const STALE = "This list changed since the scan. Scan the item again.";

/**
 * The list's status and location, and its lines of one item: by id for an
 * item sticker, else by part number. Both reads go out together.
 */
async function readScanLines(
  client: Client,
  args: {
    companyId: string;
    pickingListId: string;
    itemId?: string;
    readableId?: string;
  }
) {
  let lines = client
    .from("pickingListLine")
    .select(
      "id, itemId, status, quantityToPick, quantityPicked, item!inner(name, readableId, unitOfMeasureCode, itemTrackingType), job(jobId, dueDate), jobOperation(order, process(name), workCenter(name))"
    )
    .eq("pickingListId", args.pickingListId)
    .eq("companyId", args.companyId);
  lines = args.itemId
    ? lines.eq("itemId", args.itemId)
    : lines.eq("item.readableId", args.readableId ?? "");

  const [list, rows] = await Promise.all([
    client
      .from("pickingList")
      .select("status, locationId")
      .eq("id", args.pickingListId)
      .eq("companyId", args.companyId)
      .maybeSingle(),
    lines
  ]);
  if (list.error) return { error: list.error } as const;
  if (rows.error) return { error: rows.error } as const;
  if (!list.data) return { error: "Picking list not found" } as const;
  return { list: list.data, lines: rows.data } as const;
}

type ScanRows = Extract<
  Awaited<ReturnType<typeof readScanLines>>,
  { lines: unknown }
>["lines"];

function plan(rows: ScanRows): PickScanResult {
  // A part number names one item; two revisions sharing it are refused
  // rather than guessed between.
  const itemIds = new Set(rows.map((row) => row.itemId));
  if (rows.length === 0 || itemIds.size > 1) return { kind: "notOnList" };
  const first = rows[0]!;
  const item: PickScanItem = {
    id: first.itemId,
    name: first.item.name,
    readableId: first.item.readableId,
    unitOfMeasureCode: first.item.unitOfMeasureCode
  };
  const isTracked =
    first.item.itemTrackingType === "Serial" ||
    first.item.itemTrackingType === "Batch";
  const result = planPickScan(
    rows.map((row) => ({
      id: row.id,
      status: row.status,
      quantityToPick: Number(row.quantityToPick ?? 0),
      quantityPicked: Number(row.quantityPicked ?? 0),
      dueDate: row.job?.dueDate ?? null,
      operationOrder: row.jobOperation?.order ?? null
    })),
    isTracked
  );
  if (result.kind === "notOnList") return result;
  if (result.kind !== "pick") return { ...result, item };
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    ...result,
    item,
    targets: result.targets.map((target) => {
      const row = byId.get(target.lineId)!;
      return {
        ...target,
        kit: {
          jobId: row.job?.jobId ?? null,
          operation: row.jobOperation?.process?.name ?? null,
          workCenter: row.jobOperation?.workCenter?.name ?? null
        }
      };
    })
  };
}

/** What a scan on the list asks the picker to take. Reads only. */
export async function planListScan(
  client: Client,
  args: { companyId: string; pickingListId: string; code: string }
): Promise<{ data: PickScanResult; error: null } | { error: unknown }> {
  const code = args.code.trim();
  const itemId = parseItemCode(code);
  const read = await readScanLines(client, {
    companyId: args.companyId,
    pickingListId: args.pickingListId,
    ...(itemId ? { itemId } : { readableId: code })
  });
  if ("error" in read) return { error: read.error };
  if (isPickingListLocked(read.list.status)) {
    return { data: { kind: "closed" }, error: null };
  }
  return { data: plan(read.lines), error: null };
}

/**
 * Picks the count the picker took, split across the kits in priority order.
 * `expected` is what each line had picked when the scan was planned; if any
 * line moved since, nothing is picked. The ERP checks it again under the
 * lines' locks, so a retry of a confirm that went through is refused too.
 */
export async function confirmListScan(
  client: Client,
  args: {
    companyId: string;
    userId: string;
    pickingListId: string;
    itemId: string;
    quantity: number;
    expected: { lineId: string; picked: number }[];
  },
  /** The operator's client: the posting runs as them. */
  operator: Client
): Promise<{ data: { quantity: number }; error: null } | { error: string }> {
  const read = await readScanLines(client, {
    companyId: args.companyId,
    pickingListId: args.pickingListId,
    itemId: args.itemId
  });
  if ("error" in read) {
    return { error: getErrorMessage(read.error, "Failed to pick material") };
  }
  if (isPickingListLocked(read.list.status)) {
    return {
      error: "This picking list is closed. Reopen it from the ERP to continue."
    };
  }
  const current = plan(read.lines);
  if (current.kind !== "pick") return { error: STALE };
  const expected = new Map(args.expected.map((e) => [e.lineId, e.picked]));
  const unchanged =
    expected.size === current.targets.length &&
    current.targets.every((target) => {
      const picked = expected.get(target.lineId);
      return picked !== undefined && equals(picked, target.picked);
    });
  if (!unchanged) return { error: STALE };

  let split: ReturnType<typeof splitPickScan>;
  try {
    split = splitPickScan(current.targets, args.quantity);
  } catch {
    return { error: `Pick between 1 and ${current.total}` };
  }

  const result = await erpPosting(
    "post-picking",
    { client: operator, companyId: args.companyId, userId: args.userId },
    {
      type: "inventoryLines",
      pickingListId: args.pickingListId,
      locationId: read.list.locationId,
      picks: split.map((pick) => ({
        pickingListLineId: pick.lineId,
        quantity: pick.quantity,
        expectedPicked: pick.expectedPicked
      }))
    }
  );
  if (result.error) {
    return { error: getErrorMessage(result.error, "Failed to pick material") };
  }
  return { data: { quantity: args.quantity }, error: null };
}
