// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment node

import { renderToString } from "react-dom/server";
import { StaticRouter } from "react-router";
import { expect, it, vi } from "vitest";
import { AppState } from "./AppState";

// Every page renders AppState on the server: a layout effect there makes
// React warn on every request.
it("renders on the server without a warning", () => {
  const warn = vi.spyOn(console, "error").mockImplementation(() => {});
  renderToString(
    <StaticRouter location="/">
      <AppState />
    </StaticRouter>
  );

  expect(warn).not.toHaveBeenCalled();
  warn.mockRestore();
});
