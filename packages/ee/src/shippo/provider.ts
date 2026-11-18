// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { APP_ENV } from "@carbon/env";
import { z } from "zod";
import type {
  TrackingEvent,
  TrackingProvider,
  TrackingRegistration,
  TrackingStatus
} from "../tracking/types";
import {
  equalText,
  secretText,
  toUtcInstant,
  verifyTimestampedHmac
} from "../tracking/util";

/**
 * Shippo as a tracking provider: its `track_updated` webhook, its two ways to
 * authenticate a delivery, and `POST /tracks/` to start tracking a number.
 * Docs: https://docs.goshippo.com/docs/tracking/webhooks and
 * https://docs.goshippo.com/docs/tracking/webhooksecurity
 */

export const SHIPPO_TRACKS_URL = "https://api.goshippo.com/tracks/";

/** How long Carbon waits for Shippo before it gives up on a registration. */
export const SHIPPO_TIMEOUT_MS = 8000;

const SHIPPO_CARRIERS: Record<string, string> = {
  UPS: "ups",
  FedEx: "fedex",
  USPS: "usps",
  DHL: "dhl_express"
};

/**
 * The Shippo carrier token for a shipping method's carrier. Shippo's test
 * tracking numbers (`SHIPPO_DELIVERED`, `SHIPPO_TRANSIT`, …) only work with
 * its own test carrier, `shippo`. Null when Shippo cannot track the carrier
 * (`Other`, or no shipping method).
 */
export function shippoCarrierFor(
  carrier: string | null | undefined,
  trackingNumber: string
): string | null {
  if (/^SHIPPO_[A-Z_]+$/.test(trackingNumber.trim())) return "shippo";
  return carrier ? (SHIPPO_CARRIERS[carrier] ?? null) : null;
}

/**
 * Why an API key cannot be used here, or null. A live key (`shippo_live_`)
 * works only in production, so a local or preview stack never spends money.
 */
export function shippoKeyRefusal(
  apiKey: string,
  appEnv: string | undefined
): string | null {
  if (apiKey.trim().startsWith("shippo_live_") && appEnv !== "production") {
    return "A live Shippo API key (shippo_live_…) works only in production. Use a test key (shippo_test_…) here.";
  }
  return null;
}

/**
 * Shippo's status and substatus as a tracking status. UNKNOWN (the carrier
 * has the parcel's details but no scan yet) is "Unknown"; a status Shippo
 * does not document is null and not stored.
 */
export function mapShippoStatus(
  status: string,
  substatus?: string | null
): TrackingStatus | null {
  switch (status.toUpperCase()) {
    case "UNKNOWN":
      return "Unknown";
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

const shippoStatus = z.object({
  object_id: z.string().nullish(),
  status: z.string(),
  substatus: z
    .object({
      code: z.string().nullish(),
      text: z.string().nullish(),
      action_required: z.boolean().nullish()
    })
    .nullish(),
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
    eta: z.string().nullish(),
    original_eta: z.string().nullish(),
    tracking_status: shippoStatus.nullish(),
    tracking_history: z.array(shippoStatus).nullish()
  })
});

function shippoLocation(location: z.infer<typeof shippoStatus>["location"]) {
  if (!location) return null;
  const text = [location.city, location.state, location.zip, location.country]
    .filter((part): part is string => !!part)
    .join(", ");
  return text || null;
}

export const shippoTrackingProvider: TrackingProvider = {
  id: "shippo",
  name: "Shippo",

  /**
   * A `Shippo-Auth-Signature: t=<unix>,v1=<hex>` header (HMAC-SHA256 of
   * `${t}.${body}`), else Shippo's `?token=` on the URL. A signature header,
   * when present, must pass: the token is not a fallback for a bad signature.
   */
  verify({ body, headers, url, secrets, nowMs }) {
    const secret = secretText(secrets, "signingSecret");
    if (!secret) return false;
    const signature = headers.get("shippo-auth-signature");
    if (signature) {
      return verifyTimestampedHmac({ body, secret, signature, nowMs });
    }
    const token = url.searchParams.get("token");
    return token ? equalText(token, secret) : false;
  },

  /** Events with no valid time, and Shippo's UNKNOWN status, are dropped. */
  parse(body) {
    const parsed = shippoPayload.safeParse(body);
    if (!parsed.success) return null;
    const { data } = parsed.data;
    const statuses = [
      ...(data.tracking_history ?? []),
      ...(data.tracking_status ? [data.tracking_status] : [])
    ];
    const events: TrackingEvent[] = [];
    // tracking_status repeats the last history entry (same object_id, a few
    // milliseconds later): keep the first one only.
    const seen = new Set<string>();
    for (const entry of statuses) {
      if (entry.object_id) {
        if (seen.has(entry.object_id)) continue;
        seen.add(entry.object_id);
      }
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
        carrierStatus: entry.status,
        carrierSubstatus: entry.substatus?.code ?? null,
        detail: entry.substatus?.text ?? null,
        actionRequired: entry.substatus?.action_required === true,
        externalEventId: entry.object_id ?? null
      });
    }
    return {
      trackingNumber: data.tracking_number,
      carrier: data.carrier ?? null,
      eta: data.eta ? toUtcInstant(data.eta) : null,
      originalEta: data.original_eta ? toUtcInstant(data.original_eta) : null,
      events
    };
  },

  checkSecrets(secrets) {
    return shippoKeyRefusal(secretText(secrets, "apiKey"), APP_ENV);
  },

  async register({
    secrets,
    carrier,
    trackingNumber,
    fetchImpl
  }): Promise<TrackingRegistration> {
    const apiKey = secretText(secrets, "apiKey");
    if (!apiKey) return { outcome: "skipped", reason: "no-api-key" };
    if (shippoKeyRefusal(apiKey, APP_ENV)) {
      return { outcome: "skipped", reason: "live-key-outside-production" };
    }
    const shippoCarrier = shippoCarrierFor(carrier, trackingNumber);
    if (!shippoCarrier) {
      return { outcome: "skipped", reason: "carrier-not-supported" };
    }
    try {
      const response = await (fetchImpl ?? fetch)(SHIPPO_TRACKS_URL, {
        method: "POST",
        headers: {
          Authorization: `ShippoToken ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          carrier: shippoCarrier,
          tracking_number: trackingNumber.trim()
        }),
        signal: AbortSignal.timeout(SHIPPO_TIMEOUT_MS)
      });
      if (response.ok) return { outcome: "registered" };
      return {
        outcome: "failed",
        status: response.status,
        reason: response.status === 401 ? "unauthorized" : "rejected"
      };
    } catch (error) {
      return {
        outcome: "failed",
        status: null,
        reason:
          error instanceof Error && error.name === "TimeoutError"
            ? "timeout"
            : "network"
      };
    }
  }
};
