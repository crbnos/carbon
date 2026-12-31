// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { describeRealtimeFrame } from "./realtime-frames";

const text = (...frame: unknown[]) => JSON.stringify(frame);
const topic = "realtime:company:c1:customer";

/** A broadcast as Realtime sends it: binary, with a JSON payload. */
function binaryBroadcast(payload: unknown, encoding = 1) {
  const encode = (value: string) => new TextEncoder().encode(value);
  const parts = [
    encode(topic),
    encode("broadcast"),
    encode('{"id":"m1"}'),
    encode(JSON.stringify(payload))
  ];
  const header = [4, parts[0]!.length, parts[1]!.length, parts[2]!.length];
  return new Uint8Array([
    ...header,
    encoding,
    ...parts.flatMap((part) => [...part])
  ]);
}

describe("describeRealtimeFrame", () => {
  it("names a channel the page joins and leaves", () => {
    expect(
      describeRealtimeFrame(text("3", "3", topic, "phx_join", {}), "sent")
    ).toBe(`→ join ${topic}`);
    expect(
      describeRealtimeFrame(text("3", "9", topic, "phx_leave", {}), "sent")
    ).toBe(`→ leave ${topic}`);
  });

  it("gives a join's answer, with the reason the server refused it", () => {
    expect(
      describeRealtimeFrame(
        text("3", "3", topic, "phx_reply", { status: "ok", response: {} }),
        "received"
      )
    ).toBe(`← reply ok ${topic}`);
    expect(
      describeRealtimeFrame(
        text("3", "3", topic, "phx_reply", {
          status: "error",
          response: { reason: "ChannelRateLimitReached: Too many channels" }
        }),
        "received"
      )
    ).toBe(
      `← reply error ${topic}: ChannelRateLimitReached: Too many channels`
    );
  });

  it("names a channel the server closes or fails, and why", () => {
    expect(
      describeRealtimeFrame(text("3", "3", topic, "phx_close", {}), "received")
    ).toBe(`← close ${topic}`);
    expect(
      describeRealtimeFrame(text("3", "3", topic, "phx_error", {}), "received")
    ).toBe(`← error ${topic}`);
    expect(
      describeRealtimeFrame(
        text(null, null, topic, "system", {
          status: "error",
          message: "Too many messages per second"
        }),
        "received"
      )
    ).toBe(`← system error ${topic}: Too many messages per second`);
  });

  it("reads a binary broadcast's topic, table, operation and ids", () => {
    expect(
      describeRealtimeFrame(
        binaryBroadcast({ table: "customer", op: "INSERT", ids: ["cust_1"] }),
        "received"
      )
    ).toBe(`← broadcast ${topic} INSERT customer (1 ids)`);
    expect(
      describeRealtimeFrame(
        binaryBroadcast({ table: "customer", op: "UPDATE", ids: null }),
        "received"
      )
    ).toBe(`← broadcast ${topic} UPDATE customer (all rows)`);
    expect(describeRealtimeFrame(binaryBroadcast({}, 0), "received")).toBe(
      `← broadcast ${topic}`
    );
  });

  it("leaves out heartbeats, token refreshes and the page's own pushes", () => {
    expect(
      describeRealtimeFrame(text(null, "5", "phoenix", "heartbeat", {}), "sent")
    ).toBeUndefined();
    expect(
      describeRealtimeFrame(
        text(null, "6", "phoenix", "phx_reply", { status: "ok" }),
        "received"
      )
    ).toBeUndefined();
    expect(
      describeRealtimeFrame(
        text("3", "7", topic, "access_token", { access_token: "t" }),
        "sent"
      )
    ).toBeUndefined();
    expect(
      describeRealtimeFrame(new Uint8Array([3, 0, 0, 0, 0]), "sent")
    ).toBeUndefined();
  });
});
