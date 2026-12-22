// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  cn,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { Trans } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import { LuCalendarCheck, LuCalendarX } from "react-icons/lu";
import { DeliveryDateReason } from "~/modules/sales/ui/SalesOrder/DeliveryDateReason";
import type { useQuoteDeliveryDateCheck } from "./useQuoteDeliveryDateCheck";

type QuoteDeliveryCheck = ReturnType<
  typeof useQuoteDeliveryDateCheck
>["checks"][number];

/**
 * Whether a quantity break's lead time can be kept, as the sales order line
 * would be checked once the quote is converted. It warns; it never blocks.
 */
export function QuoteDeliveryDateBadge({
  check,
  isUpdating = false
}: {
  check: QuoteDeliveryCheck | null;
  isUpdating?: boolean;
}) {
  const { locale } = useLocale();
  const result = check?.result;
  if (!check || !result) {
    return <span className="text-muted-foreground">—</span>;
  }

  const promised = formatDate(check.promisedDate, undefined, locale);
  const missed = result.status === "Missed" && result.earliestDate;
  const earliest = formatDate(result.earliestDate, undefined, locale);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant={missed ? "orange" : "green"}
          className={cn("gap-1 transition-opacity", isUpdating && "opacity-60")}
        >
          {missed ? (
            <LuCalendarX className="h-3 w-3" />
          ) : (
            <LuCalendarCheck className="h-3 w-3" />
          )}
          {missed ? <Trans>Earliest {earliest}</Trans> : <Trans>On time</Trans>}
        </Badge>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        {missed ? (
          <div className="flex flex-col gap-1">
            <span>
              <Trans>{promised} cannot be met.</Trans>{" "}
              <DeliveryDateReason
                check={result}
                promisedDate={check.promisedDate}
              />
            </span>
            {result.constraint === "Capacity" && result.cause && (
              <span className="text-muted-foreground">{result.cause}</span>
            )}
          </div>
        ) : (
          <Trans>Can be delivered by {promised}.</Trans>
        )}
      </TooltipContent>
    </Tooltip>
  );
}
