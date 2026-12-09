// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { materialRequestStatus } from "@carbon/database/lifecycle";
import { getLogger } from "@carbon/logger";
import { useRevalidator } from "@carbon/query";
import { Badge, Button, Tabs, TabsList, TabsTrigger } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import {
  LuBox,
  LuCircleCheck,
  LuCircleSlash,
  LuCircleX,
  LuMapPin,
  LuMessageSquarePlus,
  LuRefreshCw
} from "react-icons/lu";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData, useSearchParams } from "react-router";
import { DateTime } from "#/components";
import Avatar from "#/components/Avatar";
import ItemThumbnail from "#/components/ItemThumbnail";
import { MesAppBar, MesQueueHeader } from "#/components/MesAppBar";
import { MesEmptyState } from "#/components/MesEmptyState";
import {
  ResolveMaterialRequestButton,
  useMaterialRequestToasts
} from "#/components/ResolveMaterialRequestButton";
import { userContext } from "#/context";
import type {
  ClosedMaterialRequest,
  MaterialRequestBin,
  OpenMaterialRequest
} from "#/services/material-request.service";
import {
  binsByItem,
  getClosedMaterialRequests,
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

type Status = (typeof materialRequestStatus.states)[number];

/** The `status` the URL asks for; anything else is the open board. */
function statusOf(request: Request): Status {
  const asked = new URL(request.url).searchParams.get("status");
  return materialRequestStatus.states.find((s) => s === asked) ?? "Open";
}

// Neither a failed read nor a missing location is an empty list: the screen
// says which.
const noRequests = {
  requests: [] as OpenMaterialRequest[],
  bins: {} as Record<string, MaterialRequestBin[]>,
  history: [] as ClosedMaterialRequest[],
  loadFailed: false,
  noLocation: false
};

export async function loader({ context, request }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(request, {
    "inventory.pickingLists": "View"
  });
  const status = statusOf(request);
  const locationId = context.get(userContext)?.locationId;
  if (!locationId) return { ...noRequests, status, noLocation: true };

  if (status !== "Open") {
    const history = await getClosedMaterialRequests(client, {
      companyId,
      locationId,
      status
    });
    if (history.error) {
      logger.error("Failed to load closed material requests", {
        companyId,
        locationId,
        status,
        error: history.error
      });
      return { ...noRequests, status, loadFailed: true };
    }
    return { ...noRequests, status, history: history.data };
  }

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
    return { ...noRequests, status, loadFailed: true };
  }
  return {
    ...noRequests,
    status,
    requests: requests.data,
    bins: binsByItem(bins.data ?? [])
  };
}

export default function MaterialRequestsRoute() {
  // The page outlives the cards of requests that close.
  useMaterialRequestToasts();
  const { status, requests, bins, history, loadFailed, noLocation } =
    useLoaderData<typeof loader>();
  const [, setSearchParams] = useSearchParams();
  const revalidator = useRevalidator();
  const { t } = useLingui();
  const open = requests.length;
  const shown = status === "Open" ? open : history.length;
  const title = <Trans>Material requests</Trans>;
  const tabs: Record<Status, string> = {
    Open: t`Open`,
    Resolved: t`Resolved`,
    Dismissed: t`Dismissed`,
    Cancelled: t`Cancelled`
  };
  const empty: Record<Status, ReactNode> = {
    Open: <Trans>No open material requests</Trans>,
    Resolved: <Trans>No resolved material requests</Trans>,
    Dismissed: <Trans>No dismissed material requests</Trans>,
    Cancelled: <Trans>No cancelled material requests</Trans>
  };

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
        <Tabs
          value={status}
          // The open board is the page's own URL; a history tab names itself.
          onValueChange={(next) =>
            setSearchParams(next === "Open" ? {} : { status: next })
          }
          className="px-4 pt-4"
        >
          <TabsList
            aria-label={t`Status`}
            className="max-md:-mx-4 max-md:w-[calc(100%+2rem)] max-md:justify-start max-md:overflow-x-auto max-md:px-4 scrollbar-hide max-md:scroll-fade-x"
          >
            {materialRequestStatus.states.map((value) => (
              <TabsTrigger key={value} value={value}>
                {tabs[value]}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {shown > 0 ? (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,360px),1fr))] gap-4 p-4">
            {status === "Open"
              ? requests.map((request) => (
                  <RequestCard
                    key={request.id}
                    request={request}
                    bins={(request.item && bins[request.item.id]) || NO_BINS}
                  />
                ))
              : history.map((request) => (
                  <ClosedRequestCard key={request.id} request={request} />
                ))}
          </ul>
        ) : (
          <MesEmptyState
            className="flex-1 w-full h-[calc(100%-var(--header-height)-3.5rem)]"
            title={
              loadFailed ? (
                <Trans>Failed to load material requests</Trans>
              ) : noLocation ? (
                <Trans>Select a location to see its material requests</Trans>
              ) : (
                empty[status]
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

/** What both an open and a closed card show of a request. */
type RequestSummaryFields = Pick<
  OpenMaterialRequest,
  | "createdAt"
  | "note"
  | "quantity"
  | "workCenter"
  | "jobOperation"
  | "requester"
> & {
  item: Pick<
    NonNullable<OpenMaterialRequest["item"]>,
    | "readableIdWithRevision"
    | "name"
    | "thumbnailPath"
    | "type"
    | "unitOfMeasureCode"
  > | null;
};

function RequestCard({
  request,
  bins
}: {
  request: OpenMaterialRequest;
  bins: MaterialRequestBin[];
}) {
  const { item } = request;
  const hidden = bins.length - BINS_SHOWN;
  const { t } = useLingui();

  return (
    <li className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <RequestSummary request={request} />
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
      <RequestFooter request={request} />
      <ResolveMaterialRequestButton
        materialRequestId={request.id}
        hasItem={!!item}
      />
    </li>
  );
}

/** A request no longer open: what became of it, who closed it and when. */
function ClosedRequestCard({ request }: { request: ClosedMaterialRequest }) {
  const unit = request.item?.unitOfMeasureCode;
  const delivered = request.deliveredQuantity;
  const bin = request.storageUnit?.name;
  const closedBy = request.closedBy?.fullName;

  return (
    <li className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <RequestSummary request={request} />
      <RequestFooter request={request} />
      <div className="flex flex-col gap-1 rounded-md border px-3 py-2 text-sm">
        <span className="flex items-start gap-2 font-medium">
          {request.status === "Resolved" ? (
            <LuCircleCheck
              aria-hidden
              className="mt-0.5 size-4 shrink-0 text-emerald-600"
            />
          ) : request.status === "Dismissed" ? (
            <LuCircleX
              aria-hidden
              className="mt-0.5 size-4 shrink-0 text-red-600"
            />
          ) : (
            <LuCircleSlash
              aria-hidden
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            />
          )}
          <span className="min-w-0 whitespace-pre-wrap">
            {request.status === "Resolved" ? (
              delivered != null ? (
                bin ? (
                  <Trans>
                    Delivered {delivered} {unit} from {bin}
                  </Trans>
                ) : (
                  <Trans>
                    Delivered {delivered} {unit}
                  </Trans>
                )
              ) : (
                <Trans>Closed without delivering</Trans>
              )
            ) : request.status === "Dismissed" ? (
              request.dismissedReason
            ) : (
              <Trans>Cancelled by the requester</Trans>
            )}
          </span>
        </span>
        <span className="pl-6 text-muted-foreground">
          {closedBy && <>{closedBy} · </>}
          {request.updatedAt && (
            <DateTime value={request.updatedAt} variant="relative" />
          )}
        </span>
      </div>
    </li>
  );
}

/** Who asked, where, for what and how many. */
function RequestSummary({ request }: { request: RequestSummaryFields }) {
  const { item, workCenter, requester } = request;
  const unit = item?.unitOfMeasureCode;

  return (
    <>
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
    </>
  );
}

/** The operator's note and the job it is for. */
function RequestFooter({ request }: { request: RequestSummaryFields }) {
  const { jobOperation } = request;
  return (
    <>
      {request.note && (
        <p className="whitespace-pre-wrap rounded-md bg-muted px-3 py-2 text-sm">
          {request.note}
        </p>
      )}
      <p className="mt-auto truncate text-sm text-muted-foreground">
        {[jobOperation?.job?.jobId, jobOperation?.description]
          .filter(Boolean)
          .join(" · ")}
      </p>
    </>
  );
}
