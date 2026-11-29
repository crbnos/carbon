// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A signed call MES makes is accepted once: the endpoint claims its nonce in
// Redis. The one test here needs the stack's Redis, which CI boots.

import { signInternalCall } from "@carbon/api/internal-call";
import { type Postings, registerPostings } from "@carbon/api/postings.server";
import { redis } from "@carbon/kv";
import { expect } from "vitest";
import { action } from "~/routes/api+/internal.postings.$name";
import { databaseTest } from "./fixtures/local-database";

// The one posting the calls below reach, registered through the app's seam.
const received: unknown[] = [];
registerPostings({
  issue: async (_handles, input) => {
    received.push(input);
    return { data: { success: true }, error: null };
  }
} as Postings);

// SESSION_SECRET as vitest.config.ts sets it.
const signed = (body: string) =>
  signInternalCall(
    "test",
    { name: "issue", companyId: "c1", userId: "u1", mode: "system" },
    body,
    ""
  );

databaseTest(
  "refuses the same signed call twice, and accepts a new one",
  async () => {
    expect(await redis.ping()).toBe("PONG");
    const body = JSON.stringify({
      type: "jobOperation",
      id: "op1",
      quantity: 2
    });
    const send = async (headers: ReturnType<typeof signed>) =>
      (
        await action({
          request: new Request("http://erp.test/api/internal/postings/issue", {
            method: "POST",
            headers,
            body
          }),
          params: { name: "issue" },
          context: {}
        } as never)
      ).status;

    const first = signed(body);
    expect(await send(first)).toBe(200);
    expect(await send(first)).toBe(409);
    expect(received).toHaveLength(1);

    expect(await send(signed(body))).toBe(200);
    expect(received).toHaveLength(2);
  }
);
