// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import * as route from "./_index";

describe("/x", () => {
  // React Router serves a route without a component as a resource route: a
  // shell that fails there answers with a plain-text 500 and no way out.
  it("is a page, so a shell that fails here shows the root error screen", () => {
    expect(route.default).toBeTypeOf("function");
  });
});
