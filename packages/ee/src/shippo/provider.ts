// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { APP_ENV } from "@carbon/env";
import { z } from "zod";
import type {
  CarrierAddress,
  CarrierServiceLevel,
  ProviderFailure,
  TrackingEvent,
  TrackingProvider,
  TrackingRegistration,
  TrackingStatus,
  TransitQuote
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
export const SHIPPO_SHIPMENTS_URL = "https://api.goshippo.com/shipments/";
export const SHIPPO_CARRIER_ACCOUNTS_URL =
  "https://api.goshippo.com/carrier_accounts/?service_levels=true&results=100";

/**
 * The parcel a transit quote rates: 1 lb in a 10 × 10 × 10 in box. Transit
 * time does not depend on the size of a small parcel; the price, unused here,
 * does.
 */
export const SHIPPO_PROBE_PARCEL = {
  length: "10",
  width: "10",
  height: "10",
  distance_unit: "in",
  weight: "1",
  mass_unit: "lb"
} as const;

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

function shippoAddress(address: CarrierAddress) {
  return {
    name: address.name || "Shipping",
    street1: address.street1,
    street2: address.street2 ?? "",
    city: address.city,
    state: address.state ?? "",
    zip: address.postalCode,
    country: address.countryCode
  };
}

function failure(status: number | null, reason: string): ProviderFailure {
  return { ok: false, status, reason };
}

/** A fetch that failed or timed out, as a failure; never throws. */
async function shippoFetch(
  fetchImpl: typeof fetch | undefined,
  url: string,
  apiKey: string,
  init: { method: "GET" } | { method: "POST"; body: unknown }
): Promise<{ ok: true; json: unknown } | ProviderFailure> {
  try {
    const response = await (fetchImpl ?? fetch)(url, {
      method: init.method,
      headers: {
        Authorization: `ShippoToken ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: init.method === "POST" ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(SHIPPO_TIMEOUT_MS)
    });
    if (!response.ok) {
      return failure(
        response.status,
        response.status === 401 ? "unauthorized" : "rejected"
      );
    }
    return { ok: true, json: await response.json() };
  } catch (error) {
    return failure(
      null,
      error instanceof Error && error.name === "TimeoutError"
        ? "timeout"
        : "network"
    );
  }
}

const carrierAccountsResponse = z.object({
  results: z.array(
    z.object({
      carrier: z.string(),
      active: z.boolean().nullish(),
      service_levels: z
        .array(z.object({ token: z.string(), name: z.string() }))
        .nullish()
    })
  )
});

const ratesResponse = z.object({
  rates: z.array(
    z.object({
      servicelevel: z.object({ token: z.string() }),
      estimated_days: z.number().int().nullish(),
      duration_terms: z.string().nullish()
    })
  )
});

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

  /**
   * The service levels of the account's active carrier accounts for one
   * carrier, each token once (an account can hold two of a carrier). With no
   * carrier, every carrier's.
   */
  async listServiceLevels({ secrets, carrier, fetchImpl }) {
    const apiKey = secretText(secrets, "apiKey");
    if (!apiKey) return failure(null, "no-api-key");
    if (shippoKeyRefusal(apiKey, APP_ENV)) {
      return failure(null, "live-key-outside-production");
    }
    const shippoCarrier = carrier ? (SHIPPO_CARRIERS[carrier] ?? null) : null;
    if (carrier && !shippoCarrier) return { ok: true, serviceLevels: [] };
    const response = await shippoFetch(
      fetchImpl,
      SHIPPO_CARRIER_ACCOUNTS_URL,
      apiKey,
      { method: "GET" }
    );
    if (!response.ok) return response;
    const parsed = carrierAccountsResponse.safeParse(response.json);
    if (!parsed.success) return failure(null, "unreadable");
    const byToken = new Map<string, CarrierServiceLevel>();
    for (const account of parsed.data.results) {
      if (account.active === false) continue;
      if (shippoCarrier && account.carrier !== shippoCarrier) continue;
      for (const level of account.service_levels ?? []) {
        if (!byToken.has(level.token)) {
          byToken.set(level.token, { token: level.token, name: level.name });
        }
      }
    }
    return {
      ok: true,
      serviceLevels: [...byToken.values()].sort((a, b) =>
        a.name.localeCompare(b.name)
      )
    };
  },

  /**
   * Shippo's rates for a probe parcel between two street addresses, as
   * business days by service level. Shippo documents `estimated_days` as the
   * provider's average; a carrier quotes it in business days ("Delivery by the
   * end of the second business day"). A service level quoted twice (two
   * accounts of one carrier) keeps its fastest.
   */
  async quoteTransit({ secrets, from, to, fetchImpl }) {
    const apiKey = secretText(secrets, "apiKey");
    if (!apiKey) return failure(null, "no-api-key");
    if (shippoKeyRefusal(apiKey, APP_ENV)) {
      return failure(null, "live-key-outside-production");
    }
    const response = await shippoFetch(
      fetchImpl,
      SHIPPO_SHIPMENTS_URL,
      apiKey,
      {
        method: "POST",
        body: {
          address_from: shippoAddress(from),
          address_to: shippoAddress(to),
          parcels: [SHIPPO_PROBE_PARCEL],
          async: false
        }
      }
    );
    if (!response.ok) return response;
    const parsed = ratesResponse.safeParse(response.json);
    if (!parsed.success) return failure(null, "unreadable");
    const byToken = new Map<string, TransitQuote>();
    for (const rate of parsed.data.rates) {
      const days = rate.estimated_days;
      if (days === null || days === undefined || days < 0) continue;
      const token = rate.servicelevel.token;
      const known = byToken.get(token);
      if (!known || days < known.transitDays) {
        byToken.set(token, {
          token,
          transitDays: days,
          durationTerms: rate.duration_terms || null
        });
      }
    }
    return { ok: true, quotes: [...byToken.values()] };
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
