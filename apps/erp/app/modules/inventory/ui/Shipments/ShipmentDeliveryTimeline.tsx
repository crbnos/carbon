// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  cn
} from "@carbon/react";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useParams } from "react-router";
import { DateTime } from "~/components";
import { useRouteData } from "~/hooks";
import { path } from "~/utils/path";
import type {
  DeliveryTimeline,
  DeliveryTimelineItem
} from "../../inventory.utils";

type ShipmentDeliveryTimelineData = DeliveryTimeline & {
  shippingMethodName: string | null;
  trackingNumber: string | null;
};

/**
 * A posted sales shipment's journey: shipped, each carrier tracking event,
 * the estimate, delivered and the order's promised arrival, oldest first.
 * Carrier events come from a tracking integration (Shippo); without one the
 * card still shows the dates Carbon knows.
 */
export default function ShipmentDeliveryTimeline() {
  const { t } = useLingui();
  const { shipmentId } = useParams();
  const routeData = useRouteData<{
    deliveryTimeline: ShipmentDeliveryTimelineData | null;
  }>(path.to.shipment(shipmentId!));
  const timeline = routeData?.deliveryTimeline;
  if (!timeline || timeline.items.length === 0) return null;

  const description = [timeline.shippingMethodName, timeline.trackingNumber]
    .filter((part): part is string => !!part)
    .join(" · ");

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t`Delivery`}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent>
        <ol className="relative flex flex-col gap-4 border-l border-border pl-5">
          {timeline.items.map((item, index) => (
            <TimelineRow key={index} item={item} timeline={timeline} />
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

function TimelineRow({
  item,
  timeline
}: {
  item: DeliveryTimelineItem;
  timeline: DeliveryTimeline;
}) {
  const { t } = useLingui();
  const statusLabel: Record<string, string> = {
    Unknown: t`Awaiting carrier scan`,
    "Label Created": t`Label created`,
    "In Transit": t`In transit`,
    "Out for Delivery": t`Out for delivery`,
    Delivered: t`Delivered`,
    Exception: t`Exception`,
    Returned: t`Returned`
  };

  let title: string;
  let detail: string | null = null;
  let value: string;
  let badge: { label: string; tone: "green" | "red" | "gray" } | null = null;
  let muted = false;

  switch (item.kind) {
    case "posted":
      title = t`Shipped`;
      value = item.date;
      break;
    case "event": {
      title = statusLabel[item.status] ?? item.status;
      // A carrier's text often repeats the status ("In transit") or the
      // other text; show each distinct one once.
      const shown = new Set([title.toLowerCase(), item.status.toLowerCase()]);
      const texts = [item.message, item.detail].filter(
        (text): text is string => {
          const key = text?.trim().toLowerCase();
          if (!key || shown.has(key)) return false;
          shown.add(key);
          return true;
        }
      );
      detail = [item.location, ...texts]
        .filter((part): part is string => !!part)
        .join(" — ");
      value = item.at;
      if (item.actionRequired) {
        badge = { label: t`Action required`, tone: "red" };
      }
      break;
    }
    case "estimated":
      title = t`Estimated delivery`;
      value = item.date;
      muted = true;
      break;
    case "carrierEta":
      title = t`Carrier ETA`;
      value = item.date;
      muted = true;
      break;
    case "delivered": {
      title = t`Delivery date`;
      detail =
        item.source === "Carrier"
          ? t`Reported by the carrier`
          : t`Marked delivered`;
      value = item.date;
      const against = timeline.againstEstimate;
      if (against) {
        badge =
          against.result === "on time"
            ? { label: t`On time`, tone: "green" }
            : against.result === "early"
              ? {
                  label: t`${plural(against.days, {
                    one: "# business day early",
                    other: "# business days early"
                  })}`,
                  tone: "green"
                }
              : {
                  label: t`${plural(against.days, {
                    one: "# business day late",
                    other: "# business days late"
                  })}`,
                  tone: "red"
                };
      }
      break;
    }
    case "promised":
      title = t`Promised arrival`;
      value = item.date;
      muted = true;
      if (timeline.againstPromise) {
        badge =
          timeline.againstPromise === "on time"
            ? { label: t`Arrived on time`, tone: "green" }
            : { label: t`Arrived late`, tone: "red" };
      }
      break;
  }

  return (
    <li className="relative">
      <span
        aria-hidden
        className={cn(
          "absolute -left-[25px] top-1.5 h-2 w-2 rounded-full",
          muted ? "border border-border bg-background" : "bg-foreground"
        )}
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className={cn("font-medium", muted && "text-muted-foreground")}>
          {title}
        </span>
        <span className="text-muted-foreground">
          <DateTime
            value={value}
            variant={item.kind === "event" ? "absolute" : "date"}
          />
        </span>
        {badge && <Badge variant={badge.tone}>{badge.label}</Badge>}
      </div>
      {detail && (
        <p className="mt-0.5 text-xs text-muted-foreground">{detail}</p>
      )}
      {item.kind === "carrierEta" && item.originalDate && (
        <p className="mt-0.5 text-xs text-muted-foreground">
          {t`First estimate`}{" "}
          <DateTime value={item.originalDate} variant="date" />
        </p>
      )}
    </li>
  );
}
