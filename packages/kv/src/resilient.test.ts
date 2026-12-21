// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type Redis from "ioredis";
import { describe, expect, it } from "vitest";
import { reconnectStrategy, withResilience } from "./resilient";

/** A client whose every command rejects immediately (Redis unreachable). */

describe("reconnectStrategy", () => {
  // Never null: that would stop ioredis reconnecting for good.
  it.each([
    [1, 200],
    [2, 400],
    [25, 5000],
    [1000, 5000]
  ])(
    "waits before attempt %i for %i ms, at most five seconds",
    (times, delay) => {
      expect(reconnectStrategy(times)).toBe(delay);
    }
  );
});

/**
 * A client that counts what it is sent. `get` answers "v" when `up`, and
 * rejects when not; `status` is what ioredis reports for the connection.
 */
function countingClient(state: { up: boolean; status: string }) {
  const sent: string[] = [];
  const answer = (command: string) => () => {
    sent.push(command);
    return state.up
      ? Promise.resolve("v")
      : Promise.reject(new Error("ECONNREFUSED"));
  };
  const client = {
    get status() {
      return state.status;
    },
    getBuiltinCommands: () => ["get", "set", "keys"],
    on: () => {
      sent.push("on");
      return "listening";
    },
    get: answer("get"),
    set: answer("set"),
    keys: answer("keys"),
    pipeline: () => ({ exec: answer("exec") })
  } as unknown as Redis;
  return { client, sent };
}

describe("a Redis that is known to be down", () => {
  it("is not sent the next commands: they get their fallback at once", async () => {
    const state = { up: false, status: "reconnecting" };
    const { client, sent } = countingClient(state);
    const redis = withResilience(client);

    expect(await redis.get("a")).toBeNull();
    expect(await redis.set("a", "1")).toBeNull();
    expect(await redis.keys("*")).toEqual([]);
    expect(await redis.pipeline().exec()).toEqual([]);

    expect(sent).toEqual(["get"]);
  });

  it("still runs what is not a Redis command", async () => {
    const state = { up: false, status: "reconnecting" };
    const { client, sent } = countingClient(state);
    const redis = withResilience(client);
    await redis.get("a");

    expect(redis.on("error", () => undefined)).toBe("listening");
    expect(sent).toEqual(["get", "on"]);
  });
});
