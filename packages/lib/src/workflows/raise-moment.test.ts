// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { momentEvent } from "./raise-moment";

const payload = {
  outputs: { stockTransfer: { id: "st_1" }, kanban: { id: "kb_1" } },
  companyId: "co_1",
  actorId: null
};

describe("momentEvent", () => {
  // A retried job raises the same moment twice; the matcher dedupes on this id.
  it("uses a caller's stable id as the moment and event id", () => {
    expect(
      momentEvent("inventory.kanbanReplenished", {
        ...payload,
        momentId: "kanban-replenished:st_1"
      })
    ).toEqual({
      id: "kanban-replenished:st_1",
      data: {
        momentId: "kanban-replenished:st_1",
        moment: "inventory.kanbanReplenished",
        ...payload
      }
    });
  });

  it("mints a fresh id per call when the caller gives none", () => {
    const first = momentEvent("inventory.kanbanReplenished", payload);
    const second = momentEvent("inventory.kanbanReplenished", payload);
    expect(first.id).not.toBe(second.id);
    expect(first.data.momentId).toBe(first.id);
  });
});
