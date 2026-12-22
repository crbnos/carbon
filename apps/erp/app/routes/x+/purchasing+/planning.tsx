// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import {
  RecordOutlet,
  ResizablePanel,
  ResizablePanelGroup,
  VStack
} from "@carbon/react";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import {
  PLANNING_DRAWER_PARAM,
  resolvePlanningActionScope,
  resolvePlanningSegmentScope
} from "~/modules/production/production.models";
import { getPlanningActions } from "~/modules/production/production.service";
import { withPlanningActions } from "~/modules/production/ui/Planning/planning-action-scope";
import { PlanningOverdueBorrows } from "~/modules/production/ui/Planning/PlanningOverdueBorrows";
import { getProjectBorrows } from "~/modules/projects/projects.service";
import {
  getPurchasingPlanning,
  getPurchasingPlanningSuppliers,
  PURCHASING_PLANNING_PAGING
} from "~/modules/purchasing/purchasing.service";
import type { PurchasingPlanningItem } from "~/modules/purchasing/types";
import PurchasingPlanningTable from "~/modules/purchasing/ui/Planning/PurchasingPlanningTable";
import {
  getLocationTimeZone,
  getOrCreatePeriods,
  PLANNING_WEEKS,
  resolveLocationId
} from "~/modules/shared/shared.service";
import { getDatabaseClient } from "~/services/database.server";
import { toPage } from "~/utils/cursor";
import type { Handle } from "~/utils/handle";
import { listErrorPage } from "~/utils/list-registry/list-error";
import { path } from "~/utils/path";
import { getGenericQueryFilters } from "~/utils/query";

const logger = getLogger("erp", "purchasing", "planning");

export const handle: Handle = {
  appBarSubtitle: msg`Purchasing`,
  breadcrumb: msg`Material Planning`,
  to: path.to.purchasingPlanning
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Purchasing.MaterialPlanning.View,
    { bypassRls: true }
  );

  const url = new URL(request.url);
  const searchParams = new URLSearchParams(url.search);
  const search = searchParams.get("search");

  const { limit, cursor, sorts, filters } =
    getGenericQueryFilters(searchParams);

  const locationId = await resolveLocationId(client, request, {
    searchParams,
    userId,
    companyId,
    onDefaultsError: path.to.inventory,
    onNoLocations: path.to.purchasing
  });

  const locationToday = datetime.today(
    await getLocationTimeZone(client, locationId, companyId)
  );
  const periods = await getOrCreatePeriods(
    getDatabaseClient(),
    companyId,
    locationToday,
    PLANNING_WEEKS
  );

  // The grid's Actions and Assignee filters are not RPC
  // columns: they go to the RPC as arguments, which keeps the items with a
  // matching OPEN action inside each item's planning horizon.
  const actionScope = resolvePlanningActionScope({ filters });
  const { actionTypes, actionAssignees } = actionScope;
  // The Segment filter is not an RPC column either: Common is the empty
  // segment id, which a URL filter cannot carry.
  const { gridFilters, segments } = resolvePlanningSegmentScope({
    filters: actionScope.gridFilters
  });

  const periodIds = periods.map((p) => p.id);
  const asOf = locationToday.toString();

  // A link to a row's order drawer (`?item=`) opens it even when the row is
  // not on this page — the plan has changed since the link was made, or it
  // came from another page. That row is read on its own, alongside the page.
  // A later page (`?after=`) is read for its rows and their actions only.
  const drawerItemId = cursor ? null : searchParams.get(PLANNING_DRAWER_PARAM);

  // The Supplier filter's options: the suppliers the plan lists. A later page
  // keeps the first page's filter, so only the first page reads them.
  const [items, drawerItemRead, supplierRead] = await Promise.all([
    getPurchasingPlanning(client, locationId, companyId, periodIds, {
      search,
      limit,
      cursor,
      sorts,
      filters: gridFilters,
      asOf,
      actionTypes,
      actionAssignees,
      segments
    }),
    drawerItemId
      ? getPurchasingPlanning(client, locationId, companyId, periodIds, {
          search: null,
          limit: 1,
          cursor: null,
          sorts: [],
          filters: [{ column: "id", operator: "eq", value: drawerItemId }],
          asOf
        })
      : null,
    cursor
      ? null
      : getPurchasingPlanningSuppliers(client, locationId, companyId, periodIds)
  ]);

  if (items.error) {
    logger.error("Failed to load the planning items", {
      companyId,
      locationId,
      laterPage: Boolean(cursor),
      error: items.error
    });
    if (cursor) return listErrorPage("items");
    throw redirect(
      path.to.purchasing,
      await flash(request, error(items.error, "Failed to fetch planning items"))
    );
  }

  // A failed read of the linked row only leaves its drawer closed: the grid
  // drops a link it cannot resolve.
  if (drawerItemRead?.error) {
    logger.error("Failed to load the linked planning item", {
      companyId,
      locationId,
      itemId: drawerItemId,
      error: drawerItemRead.error
    });
  }
  // A failed read leaves the filter offering every supplier, as it did before.
  if (supplierRead?.error) {
    logger.error("Failed to load the planning suppliers", {
      companyId,
      locationId,
      error: supplierRead.error
    });
  }
  const supplierIds =
    supplierRead && !supplierRead.error
      ? (supplierRead.data ?? []).map((row) => row.supplierId)
      : null;

  const page = toPage(
    (items.data ?? []) as PurchasingPlanningItem[],
    { limit, sorts },
    PURCHASING_PLANNING_PAGING
  );
  const pageItems = page.rows;
  const linkedItem = (drawerItemRead?.data?.[0] ??
    null) as PurchasingPlanningItem | null;
  const drawerItem =
    linkedItem && !pageItems.some((item) => item.id === linkedItem.id)
      ? linkedItem
      : null;

  // The persisted MRP action worklist for the rows on THIS page (and the
  // drawer's row). Every action is loaded, whatever its date: the grid hides
  // the ones beyond each row's time fence, and a planner can widen one row's
  // fence without a reload.
  // The projects that are netting segments (a project with project stock),
  // for the Segment column's names and its filter. One read of a bounded set.
  const segmentProjectsRead = client
    .from("project")
    .select("id, identifier, name")
    .eq("companyId", companyId)
    .eq("projectStock", true)
    .order("identifier");

  const planningActions = await getPlanningActions(client, {
    companyId,
    locationId,
    kind: "Buy",
    itemIds: [...pageItems, ...(drawerItem ? [drawerItem] : [])].map(
      (item) => item.id
    )
  });

  // No fallback to an empty list: a grid with no actions reads as "nothing to
  // do", which is the one thing a failed read must not look like.
  if (planningActions.error) {
    logger.error("Failed to load planning actions", {
      companyId,
      locationId,
      error: planningActions.error
    });
    if (cursor) return listErrorPage("items");
    throw new Response("Failed to load planning actions", { status: 500 });
  }

  // Open borrows at the location past their payback date: the worklist's
  // read-only Overdue borrows group, under the Segment filter (a borrow is in
  // the segments of its borrower and its lender; common holds none).
  const [segmentProjects, overdueBorrowsRead] = await Promise.all([
    segmentProjectsRead,
    getProjectBorrows(client, companyId, {
      status: ["Open"],
      locationId,
      dueBefore: asOf
    })
  ]);
  if (overdueBorrowsRead.error) {
    logger.error("Failed to load overdue project borrows", {
      companyId,
      locationId,
      error: overdueBorrowsRead.error
    });
  }
  const overdueBorrows = (overdueBorrowsRead.data ?? []).filter(
    (borrow) =>
      !segments ||
      segments.includes(borrow.borrowerProjectId) ||
      segments.includes(borrow.lenderProjectId)
  );
  if (segmentProjects.error) {
    logger.error("Failed to load the planning segment projects", {
      companyId,
      error: segmentProjects.error
    });
    if (cursor) return listErrorPage("items");
    throw new Response("Failed to load planning segments", { status: 500 });
  }

  // Each row carries its own actions (per item and netting segment), so a
  // later page brings its rows' actions.
  const actions = planningActions.data ?? [];
  return {
    items: withPlanningActions(pageItems, actions),
    // The row a `?item=` link opens the drawer on, when it is not in `items`.
    drawerItem: drawerItem
      ? (withPlanningActions([drawerItem], actions)[0] ?? null)
      : null,
    count: items.count ?? 0,
    nextCursor: page.nextCursor,
    // The Actions-column filter the rows were matched on: each row shows only
    // its actions of these types.
    actionTypes: actionTypes ?? null,
    // The projects that net in their own segment ('' is common).
    segmentProjects: segmentProjects.data ?? [],
    overdueBorrows,
    periods,
    locationId,
    // The Supplier filter's options; null offers every supplier.
    supplierIds,
    // Planned-order date defaults are business dates on the plant's calendar —
    // the drawer must not seed them from the planner's browser zone.
    locationToday: locationToday.toString()
  };
}

export default function PurchasingPlanningRoute() {
  const {
    items,
    drawerItem,
    count,
    nextCursor,
    locationId,
    periods,
    actionTypes,
    segmentProjects,
    overdueBorrows,
    supplierIds,
    locationToday
  } = useLoaderData<typeof loader>();

  return (
    <VStack spacing={0} className="h-full ">
      <ResizablePanelGroup direction="horizontal" stackOnCompact>
        <ResizablePanel
          defaultSize={50}
          maxSize={70}
          minSize={25}
          className="bg-background"
        >
          <div className="flex h-full flex-col">
            <PlanningOverdueBorrows borrows={overdueBorrows} />
            <div className="min-h-0 flex-1">
              <PurchasingPlanningTable
                data={items}
                drawerItem={drawerItem}
                count={count}
                nextCursor={nextCursor}
                locationId={locationId}
                periods={periods}
                actionTypes={actionTypes}
                segmentProjects={segmentProjects}
                supplierIds={supplierIds}
                locationToday={locationToday}
              />
            </div>
          </div>
        </ResizablePanel>
        <RecordOutlet />
      </ResizablePanelGroup>
    </VStack>
  );
}
