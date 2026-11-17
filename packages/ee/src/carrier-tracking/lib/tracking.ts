// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { createHmac, timingSafeEqual } from "node:crypto";
import { parseAbsolute } from "@internationalized/date";
import { z } from "zod";

/**
 * The Carrier Tracking integration's webhook: who signed a delivery, and which
 * tracking events it carries. Pure, so a test pins every format.
 * Spec: .ai/specs/2026-11-17-carrier-transit-ship-by-dates.md, section 9.
 */

export const TRACKING_STATUSES = [
  "Label Created",
  "In Transit",
  "Out for Delivery",
  "Delivered",
  "Exception",
  "Returned"
] as const;
export type TrackingStatus = (typeof TRACKING_STATUSES)[number];

/** Which payload format delivered the events. */
export type TrackingSource = "Carbon" | "Shippo";

export type TrackingEvent = {
  status: TrackingStatus;
  /** an ISO instant in UTC */
  occurredAt: string;
  location: string | null;
  message: string | null;
  externalEventId: string | null;
};

export type TrackingUpdate = {
  source: TrackingSource;
  trackingNumber: string;
  carrier: string | null;
  events: TrackingEvent[];
};

/** A signature whose timestamp is further than this from now fails. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

function equalText(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Whether a delivery comes from someone who holds the integration's secret:
 * a `t=<unix>,v1=<hex>` signature (Carbon-Signature or Shippo-Auth-Signature,
 * HMAC-SHA256 of `${t}.${body}`), else Shippo's URL token. A signature header,
 * when present, must pass; the token is not a fallback for a bad signature.
 */
export function verifyTrackingDelivery(args: {
  body: string;
  secret: string;
  signature?: string | null;
  token?: string | null;
  /** the current time, in milliseconds since the epoch */
  nowMs: number;
}): boolean {
  if (!args.secret) return false;

  if (args.signature) {
    const parts = new Map(
      args.signature.split(",").map((part) => {
        const index = part.indexOf("=");
        return [part.slice(0, index).trim(), part.slice(index + 1).trim()];
      })
    );
    const timestamp = parts.get("t");
    const signature = parts.get("v1")?.toLowerCase();
    if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
    if (
      Math.abs(args.nowMs - Number(timestamp) * 1000) >
      SIGNATURE_TOLERANCE_SECONDS * 1000
    ) {
      return false;
    }
    const expected = createHmac("sha256", args.secret)
      .update(`${timestamp}.${args.body}`)
      .digest("hex");
    return equalText(signature, expected);
  }

  if (args.token) return equalText(args.token, args.secret);
  return false;
}

/** An ISO instant as UTC, or null when it is not one. */
function toUtcInstant(value: string): string | null {
  try {
    return parseAbsolute(value, "UTC").toAbsoluteString();
  } catch {
    return null;
  }
}

const carbonPayload = z.object({
  trackingNumber: z.string().trim().min(1),
  carrier: z.string().nullish(),
  events: z
    .array(
      z.object({
        status: z.enum(TRACKING_STATUSES),
        occurredAt: z.string().min(1),
        location: z.string().nullish(),
        message: z.string().nullish(),
        id: z.string().nullish()
      })
    )
    .min(1)
});

const shippoStatus = z.object({
  object_id: z.string().nullish(),
  status: z.string(),
  substatus: z.object({ code: z.string().nullish() }).nullish(),
  status_details: z.string().nullish(),
  status_date: z.string().nullish(),
  location: z
    .object({
      city: z.string().nullish(),
      state: z.string().nullish(),
      zip: z.string().nullish(),
      country: z.string().nullish()
    })
    .nullish()
});

const shippoPayload = z.object({
  event: z.literal("track_updated"),
  data: z.object({
    tracking_number: z.string().trim().min(1),
    carrier: z.string().nullish(),
    tracking_status: shippoStatus.nullish(),
    tracking_history: z.array(shippoStatus).nullish()
  })
});

/**
 * Shippo's status and substatus as a tracking status; null for UNKNOWN (the
 * carrier has not found the parcel), which is not stored.
 */
export function mapShippoStatus(
  status: string,
  substatus?: string | null
): TrackingStatus | null {
  switch (status.toUpperCase()) {
    case "PRE_TRANSIT":
      return "Label Created";
    case "TRANSIT":
      return substatus === "out_for_delivery"
        ? "Out for Delivery"
        : "In Transit";
    case "DELIVERED":
      return "Delivered";
    case "RETURNED":
      return "Returned";
    case "FAILURE":
      return "Exception";
    default:
      return null;
  }
}

function shippoLocation(location: z.infer<typeof shippoStatus>["location"]) {
  if (!location) return null;
  const text = [location.city, location.state, location.zip, location.country]
    .filter((part): part is string => !!part)
    .join(", ");
  return text || null;
}

/**
 * The tracking update a delivery carries, or null when the body is neither
 * Carbon's format nor a Shippo `track_updated` event. Events with no valid
 * time, and Shippo's UNKNOWN status, are dropped.
 */
export function parseTrackingPayload(body: unknown): TrackingUpdate | null {
  const carbon = carbonPayload.safeParse(body);
  if (carbon.success) {
    const events: TrackingEvent[] = [];
    for (const event of carbon.data.events) {
      const occurredAt = toUtcInstant(event.occurredAt);
      if (!occurredAt) continue;
      events.push({
        status: event.status,
        occurredAt,
        location: event.location ?? null,
        message: event.message ?? null,
        externalEventId: event.id ?? null
      });
    }
    return {
      source: "Carbon",
      trackingNumber: carbon.data.trackingNumber,
      carrier: carbon.data.carrier ?? null,
      events
    };
  }

  const shippo = shippoPayload.safeParse(body);
  if (shippo.success) {
    const { data } = shippo.data;
    const statuses = [
      ...(data.tracking_history ?? []),
      ...(data.tracking_status ? [data.tracking_status] : [])
    ];
    const events: TrackingEvent[] = [];
    for (const entry of statuses) {
      const status = mapShippoStatus(entry.status, entry.substatus?.code);
      const occurredAt = entry.status_date
        ? toUtcInstant(entry.status_date)
        : null;
      if (!status || !occurredAt) continue;
      events.push({
        status,
        occurredAt,
        location: shippoLocation(entry.location),
        message: entry.status_details ?? null,
        externalEventId: entry.object_id ?? null
      });
    }
    return {
      source: "Shippo",
      trackingNumber: data.tracking_number,
      carrier: data.carrier ?? null,
      events
    };
  }

  return null;
}
