// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createWorkflowCatalog } from "@carbon/ee/workflows";
import { describe, expect, it } from "vitest";
import { routeAction } from "./services";

const catalog = createWorkflowCatalog();

describe("routeAction", () => {
  // Routing off the id's shape would send this to the update executor, which
  // would write to a table no action declared.
  it("refuses an unknown id that merely looks like an update", () => {
    expect(routeAction(catalog, "madeUp.update", undefined)).toEqual({
      run: "refuse",
      error: "This step is no longer available."
    });
  });

  it("refuses a create when the app has installed no dispatcher", () => {
    expect(routeAction(catalog, "job.create", undefined)).toEqual({
      run: "refuse",
      error: "This step is not available in this environment."
    });
  });
});
