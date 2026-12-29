// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Tooltip, TooltipContent, TooltipTrigger } from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import {
  LuCircleAlert,
  LuCircleCheck,
  LuClock,
  LuPackageCheck,
  LuStamp
} from "react-icons/lu";
import { AlmostDoneIcon } from "~/assets/icons/AlmostDoneIcon";
import { InProgressStatusIcon } from "~/assets/icons/InProgressStatusIcon";
import { TodoStatusIcon } from "~/assets/icons/TodoStatusIcon";
import {
  getJobOrderStatusCategory,
  shortfallAction
} from "~/modules/production/production.models";
import type { ItemOrderStatus } from "~/modules/production/types";
import { useItems } from "~/stores";

/**
 * Presentation only — precedence lives in getJobOrderStatusCategory (shared with
 * the status filter); this maps the resolved category to an icon + label.
 */
export function JobOrderStatusBadge({
  status,
  itemId,
  methodType
}: {
  status: ItemOrderStatus | undefined;
  itemId: string | null;
  methodType: string | null;
}) {
  const badge = (icon: ReactNode, label: ReactNode) => (
    <Tooltip>
      <TooltipTrigger className="flex w-5 items-center justify-center">
        {icon}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );

  const category = getJobOrderStatusCategory(status);
  const [items] = useItems();
  const substitute = status?.substituteItemId
    ? (items.find((i) => i.id === status.substituteItemId)
        ?.readableIdWithRevision ?? status.substituteItemId)
    : null;

  switch (category) {
    case "issued":
      return badge(
        <LuPackageCheck className="text-muted-foreground" />,
        <Trans>Issued</Trans>
      );
    case "inStock":
      return badge(
        <LuCircleCheck className="text-emerald-600" />,
        substitute ? (
          <Trans>In stock, the remainder as {substitute}</Trans>
        ) : (
          <Trans>In stock</Trans>
        )
      );
    case "needsOrder": {
      // The substitute is what will be supplied, so it decides make vs order.
      const suppliedItemId = status?.substituteItemId ?? itemId;
      const isMade =
        shortfallAction(
          methodType,
          items.find((i) => i.id === suppliedItemId)?.replenishmentSystem
        ) === "make";
      return badge(
        <LuCircleAlert className="text-red-500" />,
        isMade ? (
          substitute ? (
            <Trans>
              Make {status?.shortfall} × {substitute} for this job
            </Trans>
          ) : (
            <Trans>Make {status?.shortfall} for this job</Trans>
          )
        ) : substitute ? (
          <Trans>
            Order {status?.shortfall} × {substitute} for this job
          </Trans>
        ) : (
          <Trans>Order {status?.shortfall} for this job</Trans>
        )
      );
    }
    case "needsJob":
      return badge(
        <LuClock className="text-red-500" />,
        <Trans>Needs job</Trans>
      );
    case "planned":
      return badge(
        <TodoStatusIcon className="text-blue-600" />,
        <Trans>Planned purchase order</Trans>
      );
    case "awaitingApproval":
      return badge(
        <LuStamp className="text-amber-400" />,
        <Trans>Awaiting approval</Trans>
      );
    case "received":
      return badge(
        <InProgressStatusIcon />,
        <Trans>
          Received {status?.received} of {status?.ordered}
        </Trans>
      );
    case "onOrder":
      return badge(<AlmostDoneIcon />, <Trans>On order</Trans>);
    case "plannedJob":
      return badge(
        <LuClock className="text-amber-400" />,
        status?.supplyJobStatus === "Planned" ? (
          <Trans>Planned job</Trans>
        ) : (
          <Trans>Job in progress</Trans>
        )
      );
    default:
      return null;
  }
}
