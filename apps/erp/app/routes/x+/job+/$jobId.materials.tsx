// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { useMount, VStack } from "@carbon/react";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { usePanels } from "~/components/Layout";
import { getPicksByJobMaterial } from "~/modules/inventory/inventory.service";
import {
  type getJob,
  getJobMaterialsWithQuantityOnHand
} from "~/modules/production/production.service";
import { JobMaterialsTable } from "~/modules/production/ui/Jobs";
import { getLocationTimeZone } from "~/modules/shared/shared.service";
import { path } from "~/utils/path";
import { getGenericQueryFilters } from "~/utils/query";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Production.Jobs.View
  );

  const { jobId } = params;
  if (!jobId) throw new Error("Could not find jobId");

  const url = new URL(request.url);
  const searchParams = new URLSearchParams(url.search);
  const search = searchParams.get("search");
  const { limit, cursor, sorts, filters } =
    getGenericQueryFilters(searchParams);

  const job = await api.production.getJob({ id: jobId });
  if (job.error) {
    throw redirect(
      path.to.jobs,
      await flash(request, error(job.error, "Failed to fetch job"))
    );
  }

  const locationId = job.data.locationId ?? "";

  // Independent — run in parallel.
  const [materials, settings, jobItems, picks] = await Promise.all([
    getJobMaterialsWithQuantityOnHand(client, jobId, companyId, locationId, {
      search,
      limit,
      cursor,
      sorts,
      // orderStatus is filtered client-side — not a column the RPC can filter on.
      // readableIdWithRevision was the Item filter's column before it moved to
      // jobMaterialItemId; saved views and bookmarks from then still replay it,
      // and the RPC has no such column (42703).
      filters: (filters ?? []).filter(
        (f) =>
          f.column !== "orderStatus" && f.column !== "readableIdWithRevision"
      )
    }),
    api.settings.getCompanySettings({}),
    api.production.getJobMaterialItemIds({ jobId }),
    getPicksByJobMaterial(client, jobId, companyId)
  ]);

  if (materials.error) {
    throw redirect(
      path.to.production,
      await flash(
        request,
        error(materials.error, "Failed to fetch job materials")
      )
    );
  }

  if (picks.error) {
    throw redirect(
      path.to.production,
      await flash(request, error(picks.error, "Failed to fetch picks"))
    );
  }

  const rows = materials.data ?? [];
  const nearExpiryWarningDays =
    (
      settings.data?.inventoryShelfLife as {
        nearExpiryWarningDays?: number | null;
      } | null
    )?.nearExpiryWarningDays ?? null;

  const materialItemIds = Array.from(
    new Set(
      rows
        .map((m) => m.jobMaterialItemId)
        .filter((id): id is string => Boolean(id))
    )
  );

  const today = datetime
    .today(await getLocationTimeZone(client, locationId, companyId))
    .toString();

  const [expiredItemIds, orderStatusByMaterialId, supersessions] =
    await Promise.all([
      getExpiredItemIds(
        client,
        companyId,
        rows,
        nearExpiryWarningDays,
        locationId
      ),
      api.production
        .getJobOrderStatusMap({
          jobId,
          locationId,
          jobStatus: job.data.status,
          materials: rows,
          asOfDate: today
        })
        .then(dataOrThrow),
      api.items.getItemSupersessionsForItems({ itemIds: materialItemIds })
    ]);
  if (supersessions.error) {
    throw redirect(
      path.to.production,
      await flash(
        request,
        error(supersessions.error, "Failed to fetch supersessions")
      )
    );
  }
  const consumeFirstByItemId: Record<string, ConsumeFirstRule> = {};
  for (const rule of supersessions.data ?? []) {
    if (rule.supersessionMode !== "Consume First") continue;
    if (!rule.successorItemId) continue;
    if (
      rule.successorEffectivityDate &&
      rule.successorEffectivityDate > today
    ) {
      continue;
    }
    consumeFirstByItemId[rule.itemId] = {
      successorItemId: rule.successorItemId,
      successorReadableId:
        rule.successor?.readableIdWithRevision ?? rule.successorItemId,
      conversionFactor: Number(rule.conversionFactor ?? 1) || 1
    };
  }

  const jobItemIds = Array.from(
    new Set(
      (jobItems.data ?? [])
        .map((row) => row.itemId)
        .filter((id): id is string => Boolean(id))
    )
  );

  return {
    count: materials.count ?? 0,
    jobItemIds,
    materials: rows.map((m) => ({
      ...m,
      hasExpiredBatch: expiredItemIds.has(m.jobMaterialItemId ?? "")
    })),
    nearExpiryWarningDays,
    orderStatusByMaterialId,
    picksByMaterialId: picks.data,
    consumeFirstByItemId
  };
}

export type ConsumeFirstRule = {
  successorItemId: string;
  successorReadableId: string;
  conversionFactor: number;
};

// Item ids with stock already past its expiration date (the "Expired batch" badge).
async function getExpiredItemIds(
  client: Parameters<typeof getJob>[0],
  companyId: string,
  materials: { jobMaterialItemId: string | null }[],
  nearExpiryWarningDays: number | null,
  locationId: string
): Promise<Set<string>> {
  if (nearExpiryWarningDays === null) return new Set();
  const itemIds = materials
    .map((m) => m.jobMaterialItemId)
    .filter((id): id is string => Boolean(id));
  if (itemIds.length === 0) return new Set();

  const { data } = await client
    .from("trackedEntity")
    .select("sourceDocumentId")
    .in("sourceDocumentId", itemIds)
    .eq("companyId", companyId)
    .not("expirationDate", "is", null)
    .lt(
      "expirationDate",
      datetime
        .today(await getLocationTimeZone(client, locationId, companyId))
        .toString()
    );

  return new Set(
    (data ?? [])
      .map((e) => e.sourceDocumentId)
      .filter((id): id is string => Boolean(id))
  );
}

export default function JobMaterialsRoute() {
  const {
    count,
    materials,
    nearExpiryWarningDays,
    jobItemIds,
    orderStatusByMaterialId,
    picksByMaterialId,
    consumeFirstByItemId
  } = useLoaderData<typeof loader>();
  const { setIsExplorerCollapsed } = usePanels();

  useMount(() => {
    setIsExplorerCollapsed(true);
  });

  return (
    <VStack
      spacing={0}
      className="h-[calc(100dvh-var(--topbar-height)-var(--header-height)-var(--content-inset))]"
    >
      <JobMaterialsTable
        data={materials}
        count={count}
        nearExpiryWarningDays={nearExpiryWarningDays}
        jobItemIds={jobItemIds}
        orderStatusByMaterialId={orderStatusByMaterialId}
        picksByMaterialId={picksByMaterialId}
        consumeFirstByItemId={consumeFirstByItemId}
      />
    </VStack>
  );
}
