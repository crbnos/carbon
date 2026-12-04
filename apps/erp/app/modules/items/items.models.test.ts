// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { changeOrderStatus } from "@carbon/database/lifecycle";
import { describe, expect, it } from "vitest";
import { changeNoticeStatusTransitions } from "./items.models";

describe("changeNoticeStatusTransitions", () => {
  it("every header action is a move changeOrderStatus allows", () => {
    const refused = changeOrderStatus.states.flatMap((from) =>
      changeNoticeStatusTransitions[from]
        .filter((to) => !changeOrderStatus.can(from, to))
        .map((to) => `${from} → ${to}`)
    );
    expect(refused).toEqual([]);
  });
});
