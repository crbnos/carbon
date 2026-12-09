// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getLogger } from "@carbon/logger";
import { useRevalidator } from "@carbon/query";
import { Badge, Button } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  LuBox,
  LuMapPin,
  LuMessageSquarePlus,
  LuRefreshCw
} from "react-icons/lu";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { DateTime } from "#/components";
import Avatar from "#/components/Avatar";
import ItemThumbnail from "#/components/ItemThumbnail";
import { MesAppBar, MesQueueHeader } from "#/components/MesAppBar";
import { MesEmptyState } from "#/components/MesEmptyState";
import { ResolveMaterialRequestButton } from "#/components/ResolveMaterialRequestButton";
import { userContext } from "#/context";
import type {
  MaterialRequestBin,
  OpenMaterialRequest
} from "#/services/material-request.service";
import {
  binsByItem,
  getMaterialRequestBins,
  getOpenMaterialRequests
} from "#/services/material-request.service";
import type { Handle } from "#/utils/handle";
import { pageMeta } from "#/utils/meta";

const logger = getLogger("mes", "material-requests");

export const handle: Handle = {
  realtime: ["materialRequest"]
};

export const meta: MetaFunction = () => pageMeta("Material requests");

const NO_BINS: MaterialRequestBin[] = [];

// Neither a failed read nor a missing location is an empty list: the screen
// says which.
const noRequests = {
  requests: [] as OpenMaterialRequest[],
  bins: {} as Record<string, MaterialRequestBin[]>,
  loadFailed: false,
  noLocation: false
};

export async function loader({ context, request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(request, {
    "inventory.pickingLists": "View"
  });
  const locationId = context.get(userContext)?.locationId;
  if (!locationId) return { ...noRequests, noLocation: true };

  const [requests, bins] = await Promise.all([
    getOpenMaterialRequests(client, { companyId, locationId }),
    getMaterialRequestBins(client, { companyId, locationId })
  ]);
  if (requests.error || bins.error) {
    logger.error("Failed to load material requests", {
      companyId,
      locationId,
      error: requests.error ?? bins.error
    });
    return { ...noRequests, loadFailed: true };
  }
  return {
    ...noRequests,
    requests: requests.data,
    bins: binsByItem(bins.data ?? [])
  };
}

export default function MaterialRequestsRoute() {
  const { requests, bins, loadFailed, noLocation } =
    useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const open = requests.length;
  const title = <Trans>Material requests</Trans>;

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <MesAppBar title={title} />
      <MesQueueHeader
        title={title}
        actions={
          open > 0 && (
            <Badge variant="yellow" className="tabular-nums">
              <Trans>{open} open</Trans>
            </Badge>
          )
        }
      />
      <div className="flex-1 min-h-0 w-full overflow-y-auto scrollbar-thin scrollbar-thumb-accent scrollbar-track-transparent">
        {open > 0 ? (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,360px),1fr))] gap-4 p-4">
            {requests.map((request) => (
              <RequestCard
                key={request.id}
                request={request}
                bins={(request.item && bins[request.item.id]) || NO_BINS}
              />
            ))}
          </ul>
        ) : (
          <MesEmptyState
            className="flex-1 w-full h-[calc(100%-var(--header-height))]"
            title={
              loadFailed ? (
                <Trans>Failed to load material requests</Trans>
              ) : noLocation ? (
                <Trans>Select a location to see its material requests</Trans>
              ) : (
                <Trans>No open material requests</Trans>
              )
            }
            action={
              loadFailed && (
                <Button
                  size="lg"
                  variant="secondary"
                  leftIcon={<LuRefreshCw />}
                  onClick={() => revalidator.revalidate()}
                >
                  <Trans>Try again</Trans>
                </Button>
              )
            }
          />
        )}
      </div>
    </div>
  );
}

/** The bins a card names before it folds the rest into a count. */
const BINS_SHOWN = 3;

function RequestCard({
  request,
  bins
}: {
  request: OpenMaterialRequest;
  bins: MaterialRequestBin[];
}) {
  const { item, workCenter, jobOperation, requester } = request;
  const job = jobOperation?.job?.jobId;
  const unit = item?.unitOfMeasureCode;
  const hidden = bins.length - BINS_SHOWN;
  const { t } = useLingui();

  return (
    <li className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <div className="flex items-center gap-3">
        <Avatar
          size="sm"
          name={requester?.fullName ?? undefined}
          path={requester?.avatarUrl}
        />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          {requester?.fullName ?? <Trans>Unknown requester</Trans>}
        </span>
        <span className="shrink-0 text-sm text-muted-foreground">
          <DateTime value={request.createdAt} variant="relative" />
        </span>
      </div>
      <div className="flex items-center gap-2">
        <LuMapPin
          aria-hidden
          className="size-5 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 truncate text-lg font-semibold">
          {workCenter?.name ?? <Trans>No station</Trans>}
        </span>
      </div>
      <div className="flex items-center gap-3">
        {item ? (
          <ItemThumbnail
            size="xl"
            thumbnailPath={item.thumbnailPath}
            type={item.type}
          />
        ) : (
          <div className="flex size-16 shrink-0 items-center justify-center rounded-lg bg-muted">
            <LuMessageSquarePlus className="size-8 text-muted-foreground" />
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-base/6 font-medium">
            {item ? (
              (item.readableIdWithRevision ?? item.name)
            ) : (
              <Trans>Something else</Trans>
            )}
          </span>
          {item && (
            <span className="line-clamp-2 text-sm text-muted-foreground">
              {item.name}
            </span>
          )}
        </div>
        {request.quantity != null && (
          <span className="shrink-0 text-xl font-semibold tabular-nums">
            × {request.quantity}
            {unit && (
              <span className="ml-1 text-sm font-normal text-muted-foreground">
                {unit}
              </span>
            )}
          </span>
        )}
      </div>
      {item &&
        (bins.length > 0 ? (
          <ul aria-label={t`Bins`} className="flex flex-wrap gap-2">
            {bins.slice(0, BINS_SHOWN).map((bin) => (
              <li key={bin.storageUnitId}>
                <Badge variant="secondary" className="gap-1 tabular-nums">
                  <LuBox aria-hidden className="size-3" />
                  {bin.storageUnitName} · {bin.quantity}
                </Badge>
              </li>
            ))}
            {hidden > 0 && (
              <li>
                <Badge variant="outline" className="tabular-nums">
                  <Trans>+{hidden} more</Trans>
                </Badge>
              </li>
            )}
          </ul>
        ) : (
          <Badge variant="red" className="self-start">
            <Trans>No stock at this location</Trans>
          </Badge>
        ))}
      {request.note && (
        <p className="whitespace-pre-wrap rounded-md bg-muted px-3 py-2 text-sm">
          {request.note}
        </p>
      )}
      <p className="mt-auto truncate text-sm text-muted-foreground">
        {[job, jobOperation?.description].filter(Boolean).join(" · ")}
      </p>
      <ResolveMaterialRequestButton
        materialRequestId={request.id}
        hasItem={!!item}
      />
    </li>
  );
}
