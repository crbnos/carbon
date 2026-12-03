// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { withoutCompany } from "./user-permission-keys";

describe("withoutCompany", () => {
  it("takes only the deactivating company off every key", () => {
    expect(
      withoutCompany(
        { parts_view: ["cmp_1", "cmp_2"], sales_view: ["cmp_1"] },
        "cmp_1"
      )
    ).toEqual({ parts_view: ["cmp_2"], sales_view: [] });
  });
});
