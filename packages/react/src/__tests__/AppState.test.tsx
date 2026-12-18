// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import { appStateAttributes } from "@carbon/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { expect, it } from "vitest";
import { AppState } from "../AppState";

it("stamps the key of the location React put on screen, after each navigation", async () => {
  const router = createMemoryRouter([{ path: "*", element: <AppState /> }], {
    initialEntries: ["/x/lease/1/setup/payments"]
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const stamped = () =>
    document.documentElement.getAttribute(appStateAttributes.location);

  act(() => root.render(<RouterProvider router={router} />));
  expect(stamped()).toBe(router.state.location.key);

  const before = router.state.location.key;
  await act(() => router.navigate("/x/lease/1/setup/accounting"));
  expect(router.state.location.key).not.toBe(before);
  expect(stamped()).toBe(router.state.location.key);

  act(() => root.unmount());
  container.remove();
});
