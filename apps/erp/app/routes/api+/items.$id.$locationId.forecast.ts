// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import type { Database } from "@carbon/database";
import { anyOf, ITEM_PAGES } from "@carbon/database/access";
import { consumableInWholeAssemblies } from "@carbon/database/supersession-pick";
import {
  freeStockByWeek,
  jobCompletionDate,
  loadSupplyAndDemand,
  purchaseOrderLineArrivalDate,
  supplyAndDemandKey
} from "@carbon/planning";
import { datetime } from "@carbon/utils/datetime";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import {
  mergeDemandProjections,
  getItemDemand,
  getItemNettableQuantities,
  getOpenJobMaterials
} from "~/modules/items/items.service";
import { bucketSupplyByPeriod } from "~/modules/items/ui/Item/planningSupplyDemand";
import {
  getLocationTimeZone,
  getOrCreatePeriods,
  PLANNING_WEEKS
} from "~/modules/shared/shared.service";
import { getDatabaseClient } from "~/services/database.server";

const defaultResponse = {
  demand: [],
  demandForecast: [],
  demandForecastSources: [],
  supply: [],
  availableToPromise: [],
  periods: [],
  quantityOnHand: 0,
  quantityNonNettable: 0,
  quantityNettable: 0,
  openSalesOrderLines: [],
  openJobMaterials: [],
  openProductionOrders: [],
  openPurchaseOrderLines: []
};

type OpenJobMaterialLine = NonNullable<
  Awaited<ReturnType<typeof getOpenJobMaterials>>["data"]
>[number] & { redirectedFromReadableId?: string | null };

function redirectJobMaterialLines(
  lines: OpenJobMaterialLine[],
  mode: string,
  onHand: number
): { kept: OpenJobMaterialLine[]; moved: OpenJobMaterialLine[] } {
  const kept: OpenJobMaterialLine[] = [];
  const moved: OpenJobMaterialLine[] = [];
  let remaining = mode === "Consume First" ? Math.max(0, onHand) : 0;
  const sorted = [...lines].sort((a, b) =>
    (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999")
  );
  for (const line of sorted) {
    const quantity = Number(line.quantity ?? 0);
    const covered = Math.min(
      quantity,
      consumableInWholeAssemblies(
        remaining,
        Number(line.quantityPerParent ?? 0)
      )
    );
    remaining -= covered;
    if (covered > 0) kept.push({ ...line, quantity: covered });
    if (quantity - covered > 0) {
      moved.push({ ...line, quantity: quantity - covered });
    }
  }
  return { kept, moved };
}

const REDIRECTING_MODES = new Set([
  "Consume First",
  "Prefer New",
  "Stock Only"
]);

async function getRedirectedOpenJobMaterials(
  client: Parameters<typeof getOpenJobMaterials>[0],
  args: {
    itemId: string;
    locationId: string;
    companyId: string;
    today: string;
    onHand: number;
    lines: OpenJobMaterialLine[];
  }
): Promise<OpenJobMaterialLine[]> {
  const { itemId, locationId, companyId, today, onHand } = args;
  const effective = (rule: {
    supersessionMode: Database["public"]["Enums"]["supersessionMode"];
    successorItemId: string | null;
    successorEffectivityDate: string | null;
  }) =>
    REDIRECTING_MODES.has(rule.supersessionMode) &&
    !!rule.successorItemId &&
    (!rule.successorEffectivityDate || rule.successorEffectivityDate <= today);

  const [own, incoming] = await Promise.all([
    client
      .from("itemSupersession")
      .select("supersessionMode, successorItemId, successorEffectivityDate")
      .eq("itemId", itemId)
      .eq("companyId", companyId)
      .maybeSingle(),
    client
      .from("itemSupersession")
      .select(
        "itemId, supersessionMode, successorItemId, successorEffectivityDate, conversionFactor, predecessor:item!itemSupersession_itemId_fkey(readableIdWithRevision)"
      )
      .eq("successorItemId", itemId)
      .eq("companyId", companyId)
  ]);

  if (own.error) throw new Error(own.error.message);
  if (incoming.error) throw new Error(incoming.error.message);

  let lines = args.lines;
  if (own.data && effective(own.data)) {
    lines = redirectJobMaterialLines(
      lines,
      own.data.supersessionMode,
      onHand
    ).kept;
  }

  for (const rule of incoming.data ?? []) {
    if (!effective(rule)) continue;
    const [predecessorLines, stock] = await Promise.all([
      getOpenJobMaterials(client, {
        itemId: rule.itemId,
        companyId,
        locationId
      }),
      getItemNettableQuantities(client, rule.itemId, companyId, locationId)
    ]);
    if (predecessorLines.error) {
      throw new Error(predecessorLines.error.message);
    }
    if (stock.error) throw new Error(stock.error.message);
    const factor = Number(rule.conversionFactor ?? 1) || 1;
    const { moved } = redirectJobMaterialLines(
      predecessorLines.data ?? [],
      rule.supersessionMode,
      Number(stock.data?.quantityOnHand ?? 0) -
        Number(stock.data?.quantityNonNettable ?? 0)
    );
    for (const line of moved) {
      lines.push({
        ...line,
        quantity: Number(line.quantity ?? 0) * factor,
        redirectedFromReadableId:
          rule.predecessor?.readableIdWithRevision ?? rule.itemId
      });
    }
  }
  return lines;
}

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    anyOf(ITEM_PAGES, "View")
  );

  const { id: itemId, locationId } = params;
  if (!itemId) throw new Error("Could not find itemId");
  if (!locationId) throw new Error("Could not find locationId");

  const today = datetime.today(
    await getLocationTimeZone(client, locationId, companyId)
  );
  const periods = await getOrCreatePeriods(
    getDatabaseClient(),
    companyId,
    today,
    PLANNING_WEEKS
  );
  const todayIso = today.toString();

  const [
    demand,
    quantities,
    stock,
    openSalesOrderLines,
    openJobMaterials,
    openProductionOrders,
    openPurchaseOrderLines,
    demandForecastSources,
    freeStock
  ] = await Promise.all([
    getItemDemand(client, {
      itemId,
      locationId,
      periods: periods.map((p) => p.id ?? ""),
      companyId
    }),
    api.items.getItemQuantities({ itemId, locationId }),
    getItemNettableQuantities(client, itemId, companyId, locationId),
    api.items.getOpenSalesOrderLines({ itemId, companyId, locationId }),
    api.items.getOpenJobMaterials({ itemId, companyId, locationId }),
    api.items.getOpenProductionOrders({ itemId, companyId, locationId }),
    api.items.getOpenPurchaseOrderLines({ itemId, companyId, locationId }),
    api.items.getDemandForecastSources({
      itemId,
      locationId,
      periods: periods.map((p) => p.id ?? ""),
      companyId
    }),
    // The flows the delivery date check promises against (real orders and
    // jobs only; a planned or suggested order is not a commitment). Read as
    // the service role, as `checkDeliveryDates` reads them: every stock stripe
    // and project must count, and the route has already authorized the item.
    loadSupplyAndDemand({
      client: getCarbonServiceRole(),
      companyId,
      keys: [{ itemId, locationId }],
      todayByLocation: new Map([[locationId, todayIso]]),
      excludeSalesOrderLineIds: []
    }).then(
      (flows) => {
        const data = flows.get(supplyAndDemandKey(itemId, locationId));
        // every requested key is seeded, so a missing one is a read gone wrong
        return data
          ? { data, error: null as unknown }
          : { data: null, error: new Error("No free stock entry was read") };
      },
      (error: unknown) => ({ data: null, error })
    )
  ]);

  // Merge planner-authored projections into the forecast series, NET of MRP
  // forecast consumption: the planning RPCs' demand_data counts
  // GREATEST(forecastQuantity - consumedQuantity, 0) per projection, and the
  // chart must agree with the grid. Netting happens here, before the shared
  // merge, so mergeDemandProjections stays a plain per-period merge.
  const netProjections = demand.projections.map(
    ({ consumedQuantity, ...projection }) => ({
      ...projection,
      forecastQuantity: Math.max(
        (projection.forecastQuantity ?? 0) - (consumedQuantity ?? 0),
        0
      )
    })
  );
  const demandForecast = mergeDemandProjections(
    demand.forecasts,
    netProjections,
    periods.map((p) => p.id ?? "")
  );

  // A failed read answers 500: a 200 with empty data would chart as "nothing
  // planned" and the query would cache it as an answer.
  const failed = async (cause: unknown, message: string) =>
    data(defaultResponse, {
      status: 500,
      ...(await flash(request, error(cause, message)))
    });
  // An item with no demand yet is not a failure: it still has stock and
  // supply to chart.
  if (demand.error) return failed(demand.error, "Failed to load demand");
  // A failed stock read must not chart quarantined stock as supply.
  if (stock.error) return failed(stock.error, "Failed to load stock");
  // A failed supply read must not chart as "no supply".
  if (openPurchaseOrderLines.error || openProductionOrders.error) {
    return failed(
      openPurchaseOrderLines.error ?? openProductionOrders.error,
      "Failed to load supply"
    );
  }
  // A failed read must not chart as "nothing free to promise".
  if (freeStock.error || !freeStock.data) {
    return failed(freeStock.error, "Failed to load free stock");
  }

  // The card shows physical on-hand; the projection starts from nettable
  // stock, read from the same aggregate runMrp plans against.
  const quantityOnHand = Number(quantities.data?.quantityOnHand ?? 0);
  const quantityNonNettable = Number(stock.data?.quantityNonNettable ?? 0);
  const quantityNettable =
    Number(stock.data?.quantityOnHand ?? 0) - quantityNonNettable;

  const redirectedOpenJobMaterials = await getRedirectedOpenJobMaterials(
    client,
    {
      itemId,
      locationId,
      companyId,
      today: today.toString(),
      onHand: quantityNettable,
      lines: openJobMaterials.data ?? []
    }
  );

  const purchaseOrderLines = (openPurchaseOrderLines.data ?? []).map(
    (line) => ({
      ...line,
      dueDate: purchaseOrderLineArrivalDate(line, todayIso)
    })
  );
  const productionOrders = (openProductionOrders.data ?? []).map((job) => ({
    ...job,
    completionDate: jobCompletionDate(job, todayIso)
  }));

  const supply = bucketSupplyByPeriod(
    periods.map((p) => ({
      id: p.id ?? "",
      startDate: p.startDate ?? "",
      endDate: p.endDate ?? ""
    })),
    todayIso,
    [
      ...purchaseOrderLines.map((line) => ({
        sourceType: "Purchase Order" as const,
        quantity: Number(line.quantity ?? 0),
        dueDate: line.dueDate
      })),
      ...productionOrders.map((job) => ({
        sourceType: "Production Order" as const,
        quantity: Number(job.quantity ?? 0),
        dueDate: job.completionDate
      }))
    ]
  );

  // Available to promise per chart week: the smallest projected balance from
  // that week on, never below 0, so a later order's stock is never promised
  // twice. The look-ahead runs over every charted week, where the delivery
  // date check looks only to the item's lead time, so the chart can show
  // less free stock than the check would still promise: a shortage far out
  // reserves stock here that the check does not see. The weeks are the
  // company's planning weeks, as `getOrCreatePeriods` makes them.
  const weeks = periods.map((p) => p.startDate ?? "");
  const free = freeStockByWeek({ ...freeStock.data, weeks, todayIso });
  const availableToPromise = periods.map((p, index) => ({
    periodId: p.id ?? "",
    quantity: free[index] ?? 0
  }));

  return {
    demand: demand.actuals,
    demandForecast,
    demandForecastSources: demandForecastSources.data ?? [],
    supply,
    availableToPromise,
    periods,
    quantityOnHand,
    quantityNonNettable,
    quantityNettable,
    openSalesOrderLines: openSalesOrderLines.data ?? [],
    openJobMaterials: redirectedOpenJobMaterials,
    openProductionOrders: productionOrders,
    openPurchaseOrderLines: purchaseOrderLines
  };
}
