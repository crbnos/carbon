// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";

// Only Carbon Cloud withholds an install; `@carbon/env` reads it as it loads.
vi.hoisted(() => vi.stubEnv("CARBON_EDITION", "cloud"));
const { isIntegrationInstallWithheld } = await import("./settings.service");

const withheld = (
  integrationId: string,
  answer: () => Response,
  email = "someone@customer.com"
) =>
  isIntegrationInstallWithheld(
    createClient<Database>("http://settings.test", "key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async () => answer() }
    }),
    { companyId: "company-1", integrationId, email, userId: "user-1" }
  );
const rows =
  (...found: object[]) =>
  () =>
    Response.json(found);
const ONSHAPE_V2 = "onshape-v2";

// Where it was installed, its own admins can still reconnect it.
it.each([
  ["no row", rows(), true],
  ["an inactive row", rows({ active: false }), true],
  ["an active row", rows({ active: true }), false],
  [
    "a read that failed",
    () => Response.json({ message: "Down" }, { status: 400 }),
    true
  ]
])(
  "decides an internal-only install for a customer with %s",
  async (_, answer, expected) => {
    expect(await withheld(ONSHAPE_V2, answer)).toBe(expected);
  }
);

it("withholds nothing from Carbon's staff, and no public integration", async () => {
  expect(await withheld(ONSHAPE_V2, rows(), "dev@carbon.ms")).toBe(false);
  expect(await withheld("ramp", rows())).toBe(false);
  expect(await withheld("unknown", rows())).toBe(false);
});
