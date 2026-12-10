// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { collectEntityRefs } from "./entityRefs";

const purchaseOrder = {
  kind: "entity",
  of: "purchaseOrder",
  id: "po_HRbRnBg9dqExJERAZ52jcu"
};

describe("collectEntityRefs", () => {
  it("collapses the same record referenced many times to one ref", () => {
    const refs = collectEntityRefs([
      { record: purchaseOrder },
      { before: purchaseOrder, after: purchaseOrder }
    ]);
    expect(refs).toStrictEqual([
      { table: "purchaseOrder", id: "po_HRbRnBg9dqExJERAZ52jcu" }
    ]);
  });
});
