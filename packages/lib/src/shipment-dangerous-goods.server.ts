// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { chunkArray } from "@carbon/utils/arrays";
import {
  type DangerousGoodsClassification,
  toDangerousGoodsClassification
} from "@carbon/utils/dangerous-goods";
import type { SupabaseClient } from "@supabase/supabase-js";

type Client = SupabaseClient<Database>;
type ShipmentStatus = Database["public"]["Enums"]["shipmentStatus"];

/** A shipment line's id and its item, as `shipmentLine` and the `shipmentLines` view give them. */
type Line = { id: string | null; itemId: string | null };

/** The classification of each dangerous goods line of a shipment, by shipment line id. */
export type ShipmentLineDangerousGoods = Record<
  string,
  DangerousGoodsClassification
>;

type Result =
  | { data: ShipmentLineDangerousGoods; error: null }
  | { data: null; error: { message: string; code?: string } };

/** Item ids in one `.in()` filter: a longer list makes the request's URL too long. */
const ITEM_IDS_PER_READ = 50;

const DETAIL =
  "unNumber, properShippingName, technicalName, hazardClass, compatibilityGroup, subsidiaryHazards, packingGroup, limitedQuantity, marinePollutant" as const;

/**
 * What each line of a shipment is classified as, for its packing slip and the
 * shipment page. A line that is not dangerous goods has no entry.
 *
 * A Posted or Voided shipment reads the copies made when it posted
 * (`shipmentLineDangerousGoods`), so a reprint shows what shipped whatever the
 * item says now, and a shipment posted before the item was classified shows
 * nothing. A Draft or Pending shipment has no copy yet and reads its items.
 *
 * No read for each line: one for the copies, or one for each 50 items. Pass a client that may read both
 * tables for `companyId`: a shipping user can lack `parts_view`, so the
 * callers pass the service role after they check the shipment is the
 * company's.
 */
export async function getDangerousGoodsOfLines(
  client: Client,
  args: {
    companyId: string;
    shipmentId: string;
    status: ShipmentStatus;
    lines: Line[];
  }
): Promise<Result> {
  const { companyId, shipmentId, status, lines } = args;
  const data: ShipmentLineDangerousGoods = {};

  if (status === "Posted" || status === "Voided") {
    const copies = await client
      .from("shipmentLineDangerousGoods")
      .select(`shipmentLineId, ${DETAIL}, shipmentLine!inner(shipmentId)`)
      .eq("shipmentLine.shipmentId", shipmentId)
      .eq("companyId", companyId);
    if (copies.error) return { data: null, error: copies.error };
    for (const copy of copies.data) {
      const classification = toDangerousGoodsClassification(copy);
      if (classification) data[copy.shipmentLineId] = classification;
    }
    return { data, error: null };
  }

  const itemIds = [
    ...new Set(
      lines.map((line) => line.itemId).filter((id): id is string => !!id)
    )
  ];
  if (itemIds.length === 0) return { data, error: null };

  // In chunks: the ids go in the URL, and a shipment of several hundred
  // items would pass the gateway's limit.
  const chunks = await Promise.all(
    chunkArray(itemIds, ITEM_IDS_PER_READ).map((ids) =>
      client
        .from("itemDangerousGoods")
        .select(`itemId, ${DETAIL}`)
        .in("itemId", ids)
        .eq("companyId", companyId)
        .eq("regulated", true)
    )
  );
  const byItem = new Map<string, DangerousGoodsClassification>();
  for (const items of chunks) {
    if (items.error) return { data: null, error: items.error };
    for (const item of items.data) {
      const classification = toDangerousGoodsClassification(item);
      if (classification) byItem.set(item.itemId, classification);
    }
  }
  for (const line of lines) {
    const classification = line.itemId ? byItem.get(line.itemId) : undefined;
    if (line.id && classification) data[line.id] = classification;
  }
  return { data, error: null };
}

/**
 * {@link getDangerousGoodsOfLines} for a caller that holds only the shipment's
 * id: reads the status and the lines first. An unknown shipment has no lines,
 * and so no dangerous goods.
 */
export async function getShipmentLineDangerousGoods(
  client: Client,
  args: { shipmentId: string; companyId: string }
): Promise<Result> {
  const { shipmentId, companyId } = args;
  const [shipment, lines] = await Promise.all([
    client
      .from("shipment")
      .select("status")
      .eq("id", shipmentId)
      .eq("companyId", companyId)
      .maybeSingle(),
    client
      .from("shipmentLine")
      .select("id, itemId")
      .eq("shipmentId", shipmentId)
      .eq("companyId", companyId)
  ]);
  if (shipment.error) return { data: null, error: shipment.error };
  if (lines.error) return { data: null, error: lines.error };
  if (!shipment.data) return { data: {}, error: null };

  return getDangerousGoodsOfLines(client, {
    companyId,
    shipmentId,
    status: shipment.data.status,
    lines: lines.data
  });
}

/**
 * The company's emergency response telephone (49 CFR 172.604), which a
 * packing slip prints beside a dangerous good. Null when none is set.
 */
export async function getDangerousGoodsEmergencyPhone(
  client: Client,
  companyId: string
): Promise<
  | { data: string | null; error: null }
  | { data: null; error: { message: string; code?: string } }
> {
  const settings = await client
    .from("companySettings")
    .select("dangerousGoodsEmergencyPhone")
    .eq("id", companyId)
    .maybeSingle();
  if (settings.error) return { data: null, error: settings.error };
  return {
    data: settings.data?.dangerousGoodsEmergencyPhone ?? null,
    error: null
  };
}
