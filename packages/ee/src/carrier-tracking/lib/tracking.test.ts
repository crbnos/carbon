// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  mapShippoStatus,
  parseTrackingPayload,
  verifyTrackingDelivery
} from "./tracking";

const secret = "test-secret";
const body = '{"trackingNumber":"1Z999"}';
const now = 1_800_000_000;
const sign = (t: number, payload = body, key = secret) =>
  `t=${t},v1=${createHmac("sha256", key).update(`${t}.${payload}`).digest("hex")}`;

describe("verifyTrackingDelivery", () => {
  it("accepts a signature made with the secret", () => {
    expect(
      verifyTrackingDelivery({
        body,
        secret,
        signature: sign(now),
        nowMs: now * 1000
      })
    ).toBe(true);
  });

  it("accepts an upper-case hex signature", () => {
    expect(
      verifyTrackingDelivery({
        body,
        secret,
        signature: sign(now)
          .toUpperCase()
          .replace("T=", "t=")
          .replace("V1=", "v1="),
        nowMs: now * 1000
      })
    ).toBe(true);
  });

  it("refuses another secret, another body and a stale timestamp", () => {
    expect(
      verifyTrackingDelivery({
        body,
        secret,
        signature: sign(now, body, "other"),
        nowMs: now * 1000
      })
    ).toBe(false);
    expect(
      verifyTrackingDelivery({
        body: `${body} `,
        secret,
        signature: sign(now),
        nowMs: now * 1000
      })
    ).toBe(false);
    expect(
      verifyTrackingDelivery({
        body,
        secret,
        signature: sign(now - 301),
        nowMs: now * 1000
      })
    ).toBe(false);
  });

  it("refuses a malformed signature", () => {
    for (const signature of ["v1=abc", "t=abc,v1=abc", "garbage", "t=1"]) {
      expect(
        verifyTrackingDelivery({ body, secret, signature, nowMs: now * 1000 })
      ).toBe(false);
    }
  });

  it("accepts the URL token only when it equals the secret", () => {
    expect(
      verifyTrackingDelivery({ body, secret, token: secret, nowMs: now * 1000 })
    ).toBe(true);
    expect(
      verifyTrackingDelivery({ body, secret, token: "nope", nowMs: now * 1000 })
    ).toBe(false);
  });

  it("does not fall back to the token when a signature fails", () => {
    expect(
      verifyTrackingDelivery({
        body,
        secret,
        signature: sign(now, body, "other"),
        token: secret,
        nowMs: now * 1000
      })
    ).toBe(false);
  });

  it("refuses a delivery with no proof, or an empty secret", () => {
    expect(verifyTrackingDelivery({ body, secret, nowMs: now * 1000 })).toBe(
      false
    );
    expect(
      verifyTrackingDelivery({ body, secret: "", token: "", nowMs: now * 1000 })
    ).toBe(false);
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
    expect(mapShippoStatus("UNKNOWN")).toBeNull();
  });
});

describe("parseTrackingPayload", () => {
  it("reads Carbon's format, in UTC", () => {
    expect(
      parseTrackingPayload({
        trackingNumber: "1Z999",
        carrier: "UPS",
        events: [
          {
            status: "In Transit",
            occurredAt: "2026-11-18T09:30:00-05:00",
            location: "Louisville, KY",
            id: "e1"
          }
        ]
      })
    ).toEqual({
      source: "Carbon",
      trackingNumber: "1Z999",
      carrier: "UPS",
      events: [
        {
          status: "In Transit",
          occurredAt: "2026-11-18T14:30:00.000Z",
          location: "Louisville, KY",
          message: null,
          externalEventId: "e1"
        }
      ]
    });
  });

  it("drops a Carbon event with no time zone or a bad time", () => {
    const update = parseTrackingPayload({
      trackingNumber: "1Z999",
      events: [
        { status: "Delivered", occurredAt: "2026-11-18T09:30:00" },
        { status: "Delivered", occurredAt: "yesterday" },
        { status: "Delivered", occurredAt: "2026-11-18T09:30:00Z" }
      ]
    });
    expect(update?.events.map((event) => event.occurredAt)).toEqual([
      "2026-11-18T09:30:00.000Z"
    ]);
  });

  it("refuses an unknown Carbon status", () => {
    expect(
      parseTrackingPayload({
        trackingNumber: "1Z999",
        events: [{ status: "Lost", occurredAt: "2026-11-18T09:30:00Z" }]
      })
    ).toBeNull();
  });

  it("reads a Shippo track_updated event, history first", () => {
    const update = parseTrackingPayload({
      event: "track_updated",
      test: false,
      data: {
        tracking_number: "9205",
        carrier: "usps",
        tracking_status: {
          object_id: "s3",
          status: "DELIVERED",
          status_details: "Delivered to the mailbox.",
          status_date: "2026-11-20T15:00:00Z",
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
            substatus: { code: "out_for_delivery" },
            status_date: "2026-11-20T08:00:00Z"
          }
        ]
      }
    });
    expect(update?.source).toBe("Shippo");
    expect(
      update?.events.map((event) => [event.status, event.occurredAt])
    ).toEqual([
      ["Out for Delivery", "2026-11-20T08:00:00.000Z"],
      ["Delivered", "2026-11-20T15:00:00.000Z"]
    ]);
    expect(update?.events[1]?.location).toBe("Houston, TX, 77002, US");
  });

  it("returns null for anything else", () => {
    expect(parseTrackingPayload({ event: "transaction_created" })).toBeNull();
    expect(parseTrackingPayload(null)).toBeNull();
    expect(parseTrackingPayload({ trackingNumber: "", events: [] })).toBeNull();
  });
});
