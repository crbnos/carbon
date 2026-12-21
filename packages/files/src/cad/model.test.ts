// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { isModelRawDownloadable } from "./model";

describe("isModelRawDownloadable", () => {
  it.each(["co1/models/a.step", "co1/models/a.stl", "co1/models/a.stl.zst"])(
    "offers %s, which opens as the file the customer uploaded",
    (path) => expect(isModelRawDownloadable(path)).toBe(true)
  );

  it.each(["co1/models/a.xbf", "co1/models/a.xbf.zst", "co1/models/a.XBF.ZST"])(
    "never offers %s, which no CAD tool opens",
    (path) => expect(isModelRawDownloadable(path)).toBe(false)
  );

  it.each([null, undefined, ""])(
    "offers nothing for a missing path (%s)",
    (path) => expect(isModelRawDownloadable(path)).toBe(false)
  );
});
