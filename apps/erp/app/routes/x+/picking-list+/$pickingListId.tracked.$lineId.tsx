// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { withSplitParents } from "@carbon/lib/production/material-issue";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";

/**
 * GET: available tracked lots for a picking line (non-lineside, deduped),
 * smart-ordered for the TrackedEntityPicker. POST: pick/unpick a chosen lot.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Inventory.PickingLists.View
  );
  const { lineId } = params;
  if (!lineId) throw new Response("Not found", { status: 404 });

  const lineResult = await client
    .from("pickingListLine")
    .select(
      "id, itemId, projectId, quantityToPick, quantityPicked, pickingList(locationId), item(itemTrackingType)"
    )
    .eq("id", lineId)
    .single();

  if (lineResult.error || !lineResult.data) {
    throw new Response("Line not found", { status: 404 });
  }

  const line = lineResult.data;
  const locationId = (line.pickingList as { locationId: string } | null)
    ?.locationId;
  const trackingType =
    (line.item as { itemTrackingType: string } | null)?.itemTrackingType ??
    "Batch";

  const [entities, settings, defaultOrder] = await Promise.all([
    locationId
      ? api.inventory.getAvailableTrackedEntities({
          itemId: line.itemId,
          companyId,
          locationId,
          excludeLineside: true,
          excludeNonNettable: true,
          excludeAllocated: true,
          excludeLineId: lineId,
          // A pick line draws one stock stripe: list the lots in it.
          projectIds: [line.projectId ?? null]
        })
      : { data: [] },
    api.settings.getCompanySettings({}),
    locationId
      ? api.inventory
          .getPickOrder({ itemId: line.itemId, locationId, companyId })
          .then(dataOrThrow)
      : ("Default" as const)
  ]);
  const shelfLife = (settings.data?.inventoryShelfLife ?? {}) as {
    nearExpiryWarningDays?: number | null;
    expiredEntityPolicy?: "Warn" | "Block" | "BlockWithOverride";
  };

  return {
    entities: await withSplitParents(client, companyId, entities.data ?? []),
    trackingType,
    quantityRequired: Math.max(
      0,
      Number(line.quantityToPick ?? 0) - Number(line.quantityPicked ?? 0)
    ),
    nearExpiryWarningDays: shelfLife.nearExpiryWarningDays ?? 0,
    expiredEntityPolicy: shelfLife.expiredEntityPolicy ?? "Warn",
    defaultOrder
  };
}

const trackedPick = z.object({
  trackedEntityId: z.string().min(1, { message: "Missing tracked entity" }),
  fromStorageUnitId: zfd.text(z.string().optional()),
  quantity: zfd.numeric(z.number().min(0).default(0)),
  unpick: zfd.checkbox({ trueValue: "true" })
});

export async function action(args: ActionFunctionArgs) {
  const input = await validator(trackedPick).request(args, {
    params: ["pickingListId", "lineId"]
  });
  if ("invalid" in input) return input.invalid;

  const { api } = await authorize(args.request);
  return api.inventory.pickPickingListLineEntity({
    pickingListId: input.params.pickingListId,
    pickingListLineId: input.params.lineId,
    ...input.data,
    fromStorageUnitId: input.data.fromStorageUnitId ?? null
  });
}
