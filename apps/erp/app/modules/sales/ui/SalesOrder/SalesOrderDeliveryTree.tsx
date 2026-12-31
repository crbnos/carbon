// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn, VStack } from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { SCALE_FORMAT } from "@carbon/utils/format";
import { getItemReadableId } from "@carbon/utils/items";
import { Plural, Trans } from "@lingui/react/macro";
import { useLocale, useNumberFormatter } from "@react-aria/i18n";
import { LuCalendarRange, LuChevronDown, LuChevronRight } from "react-icons/lu";
import type { SalesOrderLine } from "~/modules/sales/types";
import { useItems } from "~/stores/items";
import type { SalesOrderDeliverySchedule } from "./DeliveryScheduleModal";
import { useDeliveryFrequencyLabels } from "./DeliveryScheduleModal";

/**
 * The parent row of a schedule's deliveries. Clicking it folds them away.
 * The calendar icon sits on the axis the branch lines below hang from.
 */
export function DeliveryScheduleHeader({
  schedule,
  lines,
  isExpanded,
  onToggle
}: {
  schedule: SalesOrderDeliverySchedule | undefined;
  lines: SalesOrderLine[];
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const { locale } = useLocale();
  const [items] = useItems();
  const frequencyLabels = useDeliveryFrequencyLabels();
  const quantityFormatter = useNumberFormatter(SCALE_FORMAT);

  const first = lines[0];
  const last = lines[lines.length - 1];
  const total = lines.reduce((sum, line) => sum + (line.saleQuantity ?? 0), 0);
  const shipped = lines.reduce(
    (sum, line) => sum + (line.quantitySent ?? 0),
    0
  );
  const itemName = getItemReadableId(items, first?.itemId) ?? "";
  const frequency = schedule ? frequencyLabels[schedule.frequency] : "";
  const firstDate = formatDate(first?.promisedDate, undefined, locale);
  const lastDate = formatDate(last?.promisedDate, undefined, locale);
  const totalText = quantityFormatter.format(total);
  const shippedText = quantityFormatter.format(shipped);
  // An over-shipment leaves nothing to ship, not a negative remainder.
  const remainingText = quantityFormatter.format(
    total > shipped ? total - shipped : 0
  );
  const count = lines.length;

  return (
    <button
      type="button"
      aria-expanded={isExpanded}
      onClick={onToggle}
      className={cn(
        "relative flex w-full items-start gap-2 bg-muted/40 px-3 py-2 text-left text-xs text-muted-foreground hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        !isExpanded && "border-b"
      )}
    >
      <LuCalendarRange
        className="relative z-10 mt-0.5 size-4 shrink-0 text-foreground"
        aria-hidden
      />
      {/* The trunk the deliveries branch from. */}
      {isExpanded && (
        <span
          aria-hidden
          className={cn("absolute bottom-0 top-6", BRANCH_LINE)}
        />
      )}
      <VStack spacing={0} className="min-w-0 flex-1">
        <span className="font-medium text-foreground line-clamp-1">
          {frequency ? `${itemName} · ${frequency}` : itemName}
        </span>
        <span className="tabular-nums">
          {firstDate} – {lastDate} ·{" "}
          <span className="whitespace-nowrap">
            <Plural value={count} one="# delivery" other="# deliveries" />
          </span>
        </span>
        <span className="tabular-nums">
          <Trans>
            {totalText} total · {shippedText} shipped · {remainingText}{" "}
            remaining
          </Trans>
        </span>
      </VStack>
      {isExpanded ? (
        <LuChevronDown className="mt-0.5 size-4 shrink-0" aria-hidden />
      ) : (
        <LuChevronRight className="mt-0.5 size-4 shrink-0" aria-hidden />
      )}
    </button>
  );
}

// The branch lines hang from the schedule header's calendar icon (`left-5`,
// its centre). The elbow meets a delivery row at its date line: the row's
// padding plus half that line, the same on desktop and phone.
const BRANCH_LINE = "left-5 border-l border-muted-foreground/40";
const BRANCH_ELBOW_TOP = "top-[21px]";
const BRANCH_ELBOW_HEIGHT = "h-[21px]";

/**
 * One delivery hung from its schedule's trunk: the trunk runs on past every
 * delivery but the last, which ends it in an elbow. The elbow sits at a
 * fixed height (`BRANCH_ELBOW_TOP`), so opening a row's details below it
 * does not move it.
 */
export function DeliveryBranch({
  isLast,
  children
}: {
  isLast: boolean;
  children: React.ReactNode;
}) {
  return (
    // An open schedule reads as one block: no divider between its deliveries,
    // one under the last, drawn across the full width under the branch lines.
    <div
      className={cn(
        "relative w-full pl-8 [&>*]:border-b-0",
        isLast && "border-b"
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute top-0",
          BRANCH_LINE,
          isLast ? BRANCH_ELBOW_HEIGHT : "bottom-0"
        )}
      />
      <span
        aria-hidden
        className={cn(
          "absolute left-5 w-3 border-t border-muted-foreground/40",
          BRANCH_ELBOW_TOP
        )}
      />
      {children}
    </div>
  );
}
