// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { allowedQueues } from "./queues";

/** Claims holding View on these pages in company c1, and nothing else. */
const viewOf = (...pages: string[]) =>
  Object.fromEntries(
    pages.map((page) => [
      page,
      { view: ["c1"], create: [], update: [], delete: [] }
    ])
  );

describe("allowedQueues", () => {
  // Line feed also reads picking lists, so its MES page alone does not show it.
  it("shows only the queues whose MES page the person holds, with Line feed also needing Picking Lists", () => {
    expect(
      allowedQueues(
        viewOf("mes.assigned", "mes.picking", "mes.schedule", "mes.lineFeed"),
        "c1"
      )
    ).toEqual(["operations", "assigned", "picking"]);
    expect(
      allowedQueues(viewOf("mes.lineFeed", "inventory.pickingLists"), "c1")
    ).toEqual(["lineFeed"]);
    expect(allowedQueues(viewOf("mes.jobs"), "c2")).toEqual([]);
  });
});
