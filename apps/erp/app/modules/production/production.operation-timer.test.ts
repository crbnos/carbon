// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Shop-floor time belongs to the person who did the work. A key acts as its
// creator, who did not do the work, so the API's timer Start and End refuse a
// key or the system that names no operator.

import type { Actor } from "@carbon/api/service-fn.server";
import { pageClaims } from "@tests/helpers/page-claims";
import { testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import {
  endOperationTimer,
  startOperationTimer
} from "~/modules/production/production.server";

const permissions = pageClaims({
  production: { view: ["c1"], create: ["c1"], update: ["c1"], delete: [] }
});

// Every handle of the context throws when used: a refusal that read
// anything fails.
const contextAs = (actor: Actor) =>
  testContext({ actor, company: { id: "c1", groupId: "g1" } });

const apiKey: Actor = { type: "apiKey", createdBy: "u1", permissions };
const system: Actor = { type: "system", onBehalfOf: "u1" };

describe("the API's shop-floor timer", () => {
  it.each([
    ["an API key", apiKey],
    ["the system", system]
  ])(
    "refuses a Start from %s naming no operator, before reading anything",
    async (_, actor) => {
      const result = await startOperationTimer(contextAs(actor), {
        jobOperationId: "op1",
        type: "Labor"
      });
      expect(result).toBeRefused("OperatorRequired");
    }
  );

  it.each([
    ["an API key", apiKey],
    ["the system", system]
  ])(
    "refuses an End from %s naming no operator, before reading anything",
    async (_, actor) => {
      const result = await endOperationTimer(contextAs(actor), {
        productionEventId: "ev1"
      });
      expect(result).toBeRefused("OperatorRequired");
    }
  );
});
