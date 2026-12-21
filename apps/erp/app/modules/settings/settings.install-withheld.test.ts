// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"cloud"}

import { unreachable } from "@tests/helpers/test-context";
import { expect, it } from "vitest";

// Only Carbon Cloud withholds an install; `@carbon/env` reads it as it loads.
const { isIntegrationInstallWithheld, isWithheldByInstall } =
  await import("./settings.service");

// Where it was installed, its own admins can still reconnect it.
it.each([
  ["no row", { data: null, error: null }, true],
  ["an inactive row", { data: { active: false }, error: null }, true],
  ["an active row", { data: { active: true }, error: null }, false],
  ["a read that failed", { data: null, error: { message: "Down" } }, true]
])(
  "decides an internal-only install for a customer with %s",
  (_, install, expected) => {
    expect(isWithheldByInstall(install)).toBe(expected);
  }
);

it("withholds nothing from Carbon's staff, and no public integration, without reading the install", async () => {
  const withheld = (integrationId: string, email = "someone@customer.com") =>
    isIntegrationInstallWithheld(unreachable("client"), {
      companyId: "company-1",
      integrationId,
      email,
      userId: "user-1"
    });

  expect(await withheld("onshape-v2", "dev@carbon.ms")).toBe(false);
  expect(await withheld("ramp")).toBe(false);
  expect(await withheld("unknown")).toBe(false);
});
