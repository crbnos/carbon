// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  getTrackingProvider,
  isTrackingProviderId
} from "../tracking/registry";
import {
  mapShippoStatus,
  SHIPPO_PROBE_PARCEL,
  SHIPPO_SHIPMENTS_URL,
  SHIPPO_TRACKS_URL,
  shippoTrackingProvider as shippo,
  shippoCarrierFor,
  shippoKeyRefusal
} from "./provider";

const secret = "test-secret";
const secrets = { signingSecret: secret };
const body = '{"event":"track_updated"}';
const now = 1_800_000_000;
const base = "https://erp.example.com/api/webhook/tracking/shippo/co_1";
const sign = (t: number, payload = body, key = secret) =>
  `t=${t},v1=${createHmac("sha256", key).update(`${t}.${payload}`).digest("hex")}`;
const verify = (args: {
  signature?: string;
  token?: string;
  payload?: string;
  key?: Record<string, unknown>;
  nowSeconds?: number;
}) =>
  shippo.verify({
    body: args.payload ?? body,
    headers: new Headers(
      args.signature ? { "Shippo-Auth-Signature": args.signature } : {}
    ),
    url: new URL(
      args.token === undefined ? base : `${base}?token=${args.token}`
    ),
    secrets: args.key ?? secrets,
    nowMs: (args.nowSeconds ?? now) * 1000
  });

describe("the registry", () => {
  it("names Shippo and nothing it does not know", () => {
    expect(isTrackingProviderId("shippo")).toBe(true);
    expect(getTrackingProvider("shippo")).toBe(shippo);
    expect(isTrackingProviderId("carrier-tracking")).toBe(false);
    expect(getTrackingProvider("toString")).toBeNull();
  });
});

describe("verify", () => {
  it("accepts a signature made with the secret, in either case", () => {
    expect(verify({ signature: sign(now) })).toBe(true);
    expect(
      verify({
        signature: sign(now)
          .toUpperCase()
          .replace("T=", "t=")
          .replace("V1=", "v1=")
      })
    ).toBe(true);
  });

  it("refuses another secret, another body and a stale timestamp", () => {
    expect(verify({ signature: sign(now, body, "other") })).toBe(false);
    expect(verify({ signature: sign(now), payload: '{"x":1}' })).toBe(false);
    expect(verify({ signature: sign(now - 301) })).toBe(false);
    expect(verify({ signature: sign(now + 301) })).toBe(false);
    expect(verify({ signature: sign(now - 299) })).toBe(true);
  });

  it("refuses a malformed signature", () => {
    expect(verify({ signature: "v1=abc" })).toBe(false);
    expect(verify({ signature: "t=abc,v1=def" })).toBe(false);
  });

  it("accepts the URL token only when it equals the secret", () => {
    expect(verify({ token: secret })).toBe(true);
    expect(verify({ token: "nope" })).toBe(false);
  });

  it("does not fall back to the token when a signature fails", () => {
    expect(verify({ signature: sign(now, body, "other"), token: secret })).toBe(
      false
    );
  });

  it("refuses a delivery with no proof, or with no secret saved", () => {
    expect(verify({})).toBe(false);
    expect(verify({ token: "", key: { signingSecret: "" } })).toBe(false);
    expect(verify({ signature: sign(now, body, ""), key: {} })).toBe(false);
  });
});

describe("mapShippoStatus", () => {
  it("maps every Shippo status", () => {
    expect(mapShippoStatus("PRE_TRANSIT")).toBe("Label Created");
    expect(mapShippoStatus("TRANSIT", "package_departed")).toBe("In Transit");
    expect(mapShippoStatus("TRANSIT", "out_for_delivery")).toBe(
      "Out for Delivery"
    );
    expect(mapShippoStatus("DELIVERED")).toBe("Delivered");
    expect(mapShippoStatus("RETURNED")).toBe("Returned");
    expect(mapShippoStatus("FAILURE")).toBe("Exception");
    expect(mapShippoStatus("UNKNOWN")).toBe("Unknown");
    expect(mapShippoStatus("SOMETHING_NEW")).toBeNull();
  });
});

describe("parse", () => {
  it("reads a track_updated event, history first, in UTC", () => {
    const update = shippo.parse({
      event: "track_updated",
      test: false,
      data: {
        tracking_number: "9205",
        carrier: "usps",
        tracking_status: {
          object_id: "s3",
          status: "DELIVERED",
          status_details: "Delivered to the mailbox.",
          status_date: "2026-11-20T10:00:00-05:00",
          location: {
            city: "Houston",
            state: "TX",
            zip: "77002",
            country: "US"
          }
        },
        tracking_history: [
          {
            object_id: "s1",
            status: "UNKNOWN",
            status_date: "2026-11-17T10:00:00Z"
          },
          {
            object_id: "s2",
            status: "TRANSIT",
            substatus: {
              code: "out_for_delivery",
              text: "Out for delivery today.",
              action_required: false
            },
            status_date: "2026-11-20T08:00:00Z",
            object_created: "2026-11-20T08:05:00Z"
          },
          { object_id: "s4", status: "TRANSIT", status_date: "yesterday" }
        ]
      }
    });
    expect(update?.trackingNumber).toBe("9205");
    expect(update?.carrier).toBe("usps");
    expect(
      update?.events.map((event) => [event.status, event.occurredAt])
    ).toEqual([
      ["Unknown", "2026-11-17T10:00:00.000Z"],
      ["Out for Delivery", "2026-11-20T08:00:00.000Z"],
      ["Delivered", "2026-11-20T15:00:00.000Z"]
    ]);
    expect(update?.events[2]).toMatchObject({
      location: "Houston, TX, 77002, US",
      message: "Delivered to the mailbox.",
      carrierStatus: "DELIVERED",
      carrierSubstatus: null,
      detail: null,
      actionRequired: false,
      externalEventId: "s3"
    });
    expect(update?.events[1]).toMatchObject({
      carrierStatus: "TRANSIT",
      carrierSubstatus: "out_for_delivery",
      detail: "Out for delivery today.",
      actionRequired: false
    });
  });

  it("keeps one event when the current status repeats the last history entry", () => {
    // Shippo sends the same event (same object_id) twice, with times a few
    // milliseconds apart: once in tracking_history, once as tracking_status.
    const returned = {
      object_id: "r1",
      status: "RETURNED",
      status_date: "2026-11-16T17:28:48.342Z"
    };
    const update = shippo.parse({
      event: "track_updated",
      data: {
        tracking_number: "SHIPPO_RETURNED",
        tracking_status: {
          ...returned,
          status_date: "2026-11-16T17:28:48.345Z"
        },
        tracking_history: [
          {
            object_id: "t1",
            status: "TRANSIT",
            status_date: "2026-11-13T11:13:48Z"
          },
          returned
        ]
      }
    });
    expect(
      update?.events.map((event) => [event.status, event.occurredAt])
    ).toEqual([
      ["In Transit", "2026-11-13T11:13:48.000Z"],
      ["Returned", "2026-11-16T17:28:48.342Z"]
    ]);
  });

  it("reads a status_date with no zone as UTC, as Shippo documents", () => {
    const update = shippo.parse({
      event: "track_updated",
      test: true,
      data: {
        tracking_number: "SHIPPO_TRANSIT",
        tracking_status: {
          object_id: "z1",
          status: "TRANSIT",
          status_details: "Your shipment has departed from the origin.",
          status_date: "2018-07-29T16:44:42.586"
        }
      }
    });
    expect(update?.events.map((event) => event.occurredAt)).toEqual([
      "2018-07-29T16:44:42.586Z"
    ]);
  });

  it("reads the carrier's ETA as UTC, and none when it is missing", () => {
    const withEta = shippo.parse({
      event: "track_updated",
      data: {
        tracking_number: "1Z",
        eta: "2026-11-21T07:32:32.268Z",
        original_eta: "2026-11-19T07:32:32Z",
        tracking_status: {
          status: "TRANSIT",
          status_date: "2026-11-18T10:00:00Z"
        }
      }
    });
    expect(withEta?.eta).toBe("2026-11-21T07:32:32.268Z");
    expect(withEta?.originalEta).toBe("2026-11-19T07:32:32.000Z");
    const withoutEta = shippo.parse({
      event: "track_updated",
      data: { tracking_number: "1Z", eta: null }
    });
    expect(withoutEta?.eta).toBeNull();
    expect(withoutEta?.originalEta).toBeNull();
  });

  it("marks an event that needs action", () => {
    const update = shippo.parse({
      event: "track_updated",
      data: {
        tracking_number: "1Z",
        tracking_status: {
          object_id: "f1",
          status: "FAILURE",
          substatus: {
            code: "address_issue",
            text: "Address is incorrect.",
            action_required: true
          },
          status_details: "Address issue",
          status_date: "2026-11-12T18:00:00Z"
        }
      }
    });
    expect(update?.events).toEqual([
      {
        status: "Exception",
        occurredAt: "2026-11-12T18:00:00.000Z",
        location: null,
        message: "Address issue",
        carrierStatus: "FAILURE",
        carrierSubstatus: "address_issue",
        detail: "Address is incorrect.",
        actionRequired: true,
        externalEventId: "f1"
      }
    ]);
  });

  it("returns null for anything else", () => {
    expect(shippo.parse({ event: "transaction_created" })).toBeNull();
    expect(shippo.parse(null)).toBeNull();
    expect(
      shippo.parse({ event: "track_updated", data: { tracking_number: "" } })
    ).toBeNull();
    expect(
      shippo.parse({
        trackingNumber: "1Z999",
        events: [{ status: "Delivered", occurredAt: "2026-11-18T09:30:00Z" }]
      })
    ).toBeNull();
  });
});

describe("shippoCarrierFor", () => {
  it("maps each carrier Shippo tracks, and nothing else", () => {
    expect(shippoCarrierFor("UPS", "1Z999")).toBe("ups");
    expect(shippoCarrierFor("FedEx", "123")).toBe("fedex");
    expect(shippoCarrierFor("USPS", "9400")).toBe("usps");
    expect(shippoCarrierFor("DHL", "JD01")).toBe("dhl_express");
    expect(shippoCarrierFor("Other", "123")).toBeNull();
    expect(shippoCarrierFor(null, "123")).toBeNull();
  });

  it("sends Shippo's test numbers to its test carrier, whatever the method", () => {
    expect(shippoCarrierFor("UPS", "SHIPPO_DELIVERED")).toBe("shippo");
    expect(shippoCarrierFor(null, " SHIPPO_TRANSIT ")).toBe("shippo");
    expect(shippoCarrierFor("UPS", "shippo_delivered")).toBe("ups");
  });
});

describe("live keys", () => {
  it("allows a live key only in production", () => {
    expect(shippoKeyRefusal("shippo_live_abc", "production")).toBeNull();
    expect(shippoKeyRefusal("shippo_live_abc", "development")).toMatch(
      /only in production/
    );
    expect(shippoKeyRefusal(" shippo_live_abc", "preview")).toMatch(
      /only in production/
    );
    expect(shippoKeyRefusal("shippo_live_abc", undefined)).toMatch(
      /only in production/
    );
    expect(shippoKeyRefusal("shippo_test_abc", "development")).toBeNull();
    expect(shippoKeyRefusal("", "development")).toBeNull();
  });

  it("refuses a live key on save and never calls Shippo with one", async () => {
    // Tests run outside production.
    expect(shippo.checkSecrets?.({ apiKey: "shippo_live_abc" })).toMatch(
      /only in production/
    );
    expect(shippo.checkSecrets?.({ apiKey: "shippo_test_abc" })).toBeNull();
    const fetchImpl = vi.fn();
    expect(
      await shippo.register({
        secrets: { apiKey: "shippo_live_abc" },
        carrier: "UPS",
        trackingNumber: "1Z",
        fetchImpl
      })
    ).toEqual({ outcome: "skipped", reason: "live-key-outside-production" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("register", () => {
  it("posts the carrier and the trimmed number with the API key", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 201 }));
    const result = await shippo.register({
      secrets: { apiKey: " shippo_test_abc " },
      carrier: "UPS",
      trackingNumber: " SHIPPO_DELIVERED ",
      fetchImpl
    });
    expect(result).toEqual({ outcome: "registered" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit
    ];
    expect(url).toBe(SHIPPO_TRACKS_URL);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "ShippoToken shippo_test_abc"
    );
    expect(JSON.parse(init.body as string)).toEqual({
      carrier: "shippo",
      tracking_number: "SHIPPO_DELIVERED"
    });
  });

  it("skips without a key or a carrier Shippo tracks, and calls nothing", async () => {
    const fetchImpl = vi.fn();
    expect(
      await shippo.register({
        secrets: {},
        carrier: "UPS",
        trackingNumber: "1Z",
        fetchImpl
      })
    ).toEqual({ outcome: "skipped", reason: "no-api-key" });
    expect(
      await shippo.register({
        secrets: { apiKey: "k" },
        carrier: "Other",
        trackingNumber: "1Z",
        fetchImpl
      })
    ).toEqual({ outcome: "skipped", reason: "carrier-not-supported" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reports a rejected key and a network failure without throwing", async () => {
    expect(
      await shippo.register({
        secrets: { apiKey: "bad" },
        carrier: "UPS",
        trackingNumber: "1Z",
        fetchImpl: async () => new Response("{}", { status: 401 })
      })
    ).toEqual({ outcome: "failed", status: 401, reason: "unauthorized" });
    expect(
      await shippo.register({
        secrets: { apiKey: "k" },
        carrier: "UPS",
        trackingNumber: "1Z",
        fetchImpl: async () => {
          throw new TypeError("fetch failed");
        }
      })
    ).toEqual({ outcome: "failed", status: null, reason: "network" });
  });
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

describe("listServiceLevels", () => {
  const accounts = {
    results: [
      {
        carrier: "ups",
        active: true,
        service_levels: [
          { token: "ups_ground", name: "Ground" },
          { token: "ups_next_day_air", name: "Next Day Air®" }
        ]
      },
      // A second UPS account repeats the tokens.
      {
        carrier: "ups",
        active: true,
        service_levels: [{ token: "ups_ground", name: "Ground" }]
      },
      {
        carrier: "usps",
        active: true,
        service_levels: [{ token: "usps_priority", name: "Priority Mail" }]
      },
      {
        carrier: "fedex",
        active: false,
        service_levels: [{ token: "fedex_ground", name: "FedEx Ground®" }]
      }
    ]
  };

  it("lists one carrier's levels once each, by name", async () => {
    const result = await shippo.listServiceLevels?.({
      secrets: { apiKey: "shippo_test_k" },
      carrier: "UPS",
      fetchImpl: async () => json(accounts)
    });
    expect(result).toEqual({
      ok: true,
      serviceLevels: [
        { token: "ups_ground", name: "Ground" },
        { token: "ups_next_day_air", name: "Next Day Air®" }
      ]
    });
  });

  it("leaves out inactive accounts, and a carrier Shippo does not know", async () => {
    const fedex = await shippo.listServiceLevels?.({
      secrets: { apiKey: "shippo_test_k" },
      carrier: "FedEx",
      fetchImpl: async () => json(accounts)
    });
    expect(fedex).toEqual({ ok: true, serviceLevels: [] });
    const fetchImpl = vi.fn();
    const other = await shippo.listServiceLevels?.({
      secrets: { apiKey: "shippo_test_k" },
      carrier: "Other",
      fetchImpl
    });
    expect(other).toEqual({ ok: true, serviceLevels: [] });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("fails without a key, with a live key here, and on a rejected key", async () => {
    expect(
      await shippo.listServiceLevels?.({ secrets: {}, carrier: "UPS" })
    ).toEqual({ ok: false, status: null, reason: "no-api-key" });
    expect(
      await shippo.listServiceLevels?.({
        secrets: { apiKey: "shippo_live_k" },
        carrier: "UPS"
      })
    ).toEqual({
      ok: false,
      status: null,
      reason: "live-key-outside-production"
    });
    expect(
      await shippo.listServiceLevels?.({
        secrets: { apiKey: "shippo_test_k" },
        carrier: "UPS",
        fetchImpl: async () => json({}, 401)
      })
    ).toEqual({ ok: false, status: 401, reason: "unauthorized" });
  });
});

describe("quoteTransit", () => {
  const from = {
    name: "Manufacturing Plant",
    street1: "4500 Space Commerce",
    street2: null,
    city: "Houston",
    state: "TX",
    postalCode: "77058",
    countryCode: "US"
  };
  const to = {
    ...from,
    name: null,
    city: "San Francisco",
    state: "CA",
    postalCode: "94105"
  };

  it("posts both addresses and the probe parcel, synchronously", async () => {
    const fetchImpl = vi.fn(async () => json({ rates: [] }));
    await shippo.quoteTransit?.({
      secrets: { apiKey: "shippo_test_k" },
      from,
      to,
      fetchImpl
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit
    ];
    expect(url).toBe(SHIPPO_SHIPMENTS_URL);
    expect(JSON.parse(init.body as string)).toEqual({
      address_from: {
        name: "Manufacturing Plant",
        street1: "4500 Space Commerce",
        street2: "",
        city: "Houston",
        state: "TX",
        zip: "77058",
        country: "US"
      },
      address_to: {
        name: "Shipping",
        street1: "4500 Space Commerce",
        street2: "",
        city: "San Francisco",
        state: "CA",
        zip: "94105",
        country: "US"
      },
      parcels: [SHIPPO_PROBE_PARCEL],
      async: false
    });
  });

  it("turns rates into business days by service level, the fastest once", async () => {
    const result = await shippo.quoteTransit?.({
      secrets: { apiKey: "shippo_test_k" },
      from,
      to,
      fetchImpl: async () =>
        json({
          rates: [
            {
              servicelevel: { token: "ups_ground" },
              estimated_days: 4,
              duration_terms: "Delivered usually in 1-5 business days."
            },
            // The same level from a second account.
            { servicelevel: { token: "ups_ground" }, estimated_days: 3 },
            {
              servicelevel: { token: "ups_ground_saver" },
              estimated_days: 5,
              duration_terms: ""
            },
            { servicelevel: { token: "usps_priority" }, estimated_days: null },
            { servicelevel: { token: "usps_media_mail" }, estimated_days: -1 }
          ]
        })
    });
    expect(result).toEqual({
      ok: true,
      quotes: [
        { token: "ups_ground", transitDays: 3, durationTerms: null },
        { token: "ups_ground_saver", transitDays: 5, durationTerms: null }
      ]
    });
  });

  it("never throws: a timeout, a network error and an unreadable body fail", async () => {
    const timeout = Object.assign(new Error("timed out"), {
      name: "TimeoutError"
    });
    expect(
      await shippo.quoteTransit?.({
        secrets: { apiKey: "shippo_test_k" },
        from,
        to,
        fetchImpl: async () => {
          throw timeout;
        }
      })
    ).toEqual({ ok: false, status: null, reason: "timeout" });
    expect(
      await shippo.quoteTransit?.({
        secrets: { apiKey: "shippo_test_k" },
        from,
        to,
        fetchImpl: async () => json({ unexpected: true })
      })
    ).toEqual({ ok: false, status: null, reason: "unreadable" });
    expect(await shippo.quoteTransit?.({ secrets: {}, from, to })).toEqual({
      ok: false,
      status: null,
      reason: "no-api-key"
    });
  });
});
