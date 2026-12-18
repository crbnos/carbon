// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { DeliveryDateResult } from "@carbon/planning";
import { formatDate } from "@carbon/utils/date";
import { Plural, Trans } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import { useQuantityFormatter } from "~/hooks";

/**
 * Why a delivery date cannot be met, and the earliest date that can: the
 * words the sales order line's warning and the quote's delivery badge share.
 */
export function DeliveryDateReason({
  check,
  promisedDate
}: {
  check: DeliveryDateResult;
  promisedDate: string | null;
}) {
  const { locale } = useLocale();
  const formatQuantity = useQuantityFormatter();
  const promised = formatDate(promisedDate, undefined, locale);
  const earliest = formatDate(check.earliestDate, undefined, locale);
  const free = formatQuantity(check.freeQuantity ?? 0);

  return (
    <>
      {check.constraint === "Stock" ? (
        <Trans>
          Free stock by {promised} is only {free}.
        </Trans>
      ) : check.constraint === "Capacity" ? (
        <Trans>The shop cannot finish this by {promised}.</Trans>
      ) : (
        <Plural
          value={check.leadTimeDays}
          one="The lead time is # day."
          other="The lead time is # days."
        />
      )}{" "}
      <Trans>The earliest delivery date is {earliest}.</Trans>
    </>
  );
}
