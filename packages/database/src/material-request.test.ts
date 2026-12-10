// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  type MaterialRequestDeliveryInput,
  materialRequestDelivery
} from "./material-request.ts";

const request = (
  over: Partial<MaterialRequestDeliveryInput> = {}
): MaterialRequestDeliveryInput => ({
  item: { id: "bolt", type: "Part", itemTrackingType: "Inventory" },
  line: { itemId: "bolt", methodType: "Pull from Inventory" },
  hasUnit: false,
  ...over
});

// The feeder, the operator and the posting must agree on what a delivery
// does to the job: one rule decides it for all of them.
describe("materialRequestDelivery", () => {
  it("issues a stocked part to the job's own line for it", () => {
    expect(materialRequestDelivery(request())).toBe("issue");
  });

  it("issues a part bought for the job to its line", () => {
    expect(
      materialRequestDelivery(
        request({ line: { itemId: "bolt", methodType: "Purchase to Order" } })
      )
    ).toBe("issue");
  });

  it("adds a stocked part the job does not list as an extra", () => {
    expect(materialRequestDelivery(request({ line: null }))).toBe("extra");
  });

  it("adds a part as an extra when its line now takes another part", () => {
    expect(
      materialRequestDelivery(
        request({ line: { itemId: "nut", methodType: "Pull from Inventory" } })
      )
    ).toBe("extra");
  });

  it("only brings a part the job makes itself", () => {
    expect(
      materialRequestDelivery(
        request({ line: { itemId: "bolt", methodType: "Make to Order" } })
      )
    ).toBe("bring");
  });

  it.each(["Serial", "Batch"] as const)(
    "issues a %s part into the unit the request names",
    (itemTrackingType) => {
      expect(
        materialRequestDelivery(
          request({
            item: { id: "bolt", type: "Part", itemTrackingType },
            hasUnit: true
          })
        )
      ).toBe("issue");
    }
  );

  it("adds a serial part the job does not list as an extra in its unit", () => {
    expect(
      materialRequestDelivery(
        request({
          item: { id: "bolt", type: "Part", itemTrackingType: "Serial" },
          line: null,
          hasUnit: true
        })
      )
    ).toBe("extra");
  });

  // Without the unit a lot goes into, the station scans it in.
  it.each(["Serial", "Batch"] as const)(
    "only brings a %s part when the request names no unit",
    (itemTrackingType) => {
      expect(
        materialRequestDelivery(
          request({ item: { id: "bolt", type: "Part", itemTrackingType } })
        )
      ).toBe("bring");
    }
  );

  it("only brings a part not kept in stock", () => {
    expect(
      materialRequestDelivery(
        request({
          item: { id: "bolt", type: "Part", itemTrackingType: "Non-Inventory" },
          hasUnit: true
        })
      )
    ).toBe("bring");
  });

  it("only brings a serial tool, even for a unit", () => {
    expect(
      materialRequestDelivery(
        request({
          item: { id: "bolt", type: "Tool", itemTrackingType: "Serial" },
          hasUnit: true
        })
      )
    ).toBe("bring");
  });

  it.each(["Tool", "Fixture"] as const)(
    "only brings a %s: it is lent to the station, not used up",
    (type) => {
      expect(
        materialRequestDelivery(
          request({
            item: { id: "bolt", type, itemTrackingType: "Inventory" },
            line: null
          })
        )
      ).toBe("bring");
    }
  );

  it("closes a request that names no part", () => {
    expect(materialRequestDelivery(request({ item: null, line: null }))).toBe(
      "close"
    );
  });
});
