// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MaterialRequestDelivery } from "@carbon/database/material-request";
import { Badge, VStack } from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import { LuCircleCheck, LuCircleSlash, LuCircleX } from "react-icons/lu";
import { DateTime } from "#/components";
import type { MaterialRequestForDelivery } from "#/services/material-request.service";

/**
 * Says what delivering a request does to its job, where it is not simply
 * issued: an extra part, or one the feeder only brings.
 */
export function DeliveryBadge({
  delivery
}: {
  delivery: MaterialRequestDelivery;
}) {
  if (delivery === "extra") {
    return (
      <Badge variant="yellow">
        <Trans>Extra part</Trans>
      </Badge>
    );
  }
  if (delivery === "bring") {
    return (
      <Badge variant="secondary">
        <Trans>Bring only</Trans>
      </Badge>
    );
  }
  return null;
}

/** A closed request's outcome, as a history card and a dialog show it. */
export type ClosedRequestFields = Pick<
  MaterialRequestForDelivery,
  "status" | "deliveredQuantity" | "dismissedReason" | "updatedAt"
> & {
  item: { unitOfMeasureCode: string | null } | null;
  storageUnit: { name: string } | null;
  closedBy: { fullName: string | null } | null;
};

/** What became of a closed request, who closed it and when. */
export function RequestOutcome({ request }: { request: ClosedRequestFields }) {
  const unit = request.item?.unitOfMeasureCode;
  const delivered = request.deliveredQuantity;
  const bin = request.storageUnit?.name;
  const closedBy = request.closedBy?.fullName;

  return (
    <div className="flex w-full flex-col gap-1 rounded-md border px-3 py-2 text-sm">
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
  );
}

/** What another feeder or the requester did while this dialog was open. */
export function ClosedMeanwhile({
  request
}: {
  request: MaterialRequestForDelivery;
}) {
  return (
    <VStack spacing={3} className="w-full">
      <p className="text-sm text-muted-foreground">
        <Trans>This request was closed while you had it open.</Trans>
      </p>
      <RequestOutcome request={request} />
    </VStack>
  );
}
