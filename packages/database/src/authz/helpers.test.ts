// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, test } from "vitest";
import { validateHelper } from "./helpers";

const fn = (name: string, body = "SELECT 1") =>
  `CREATE OR REPLACE FUNCTION public.${name}() RETURNS integer LANGUAGE sql AS $$ ${body} $$;`;

describe("validateHelper: a helper file is one function, and the right one", () => {
  test("rejects a second statement smuggled in", async () => {
    await expect(
      validateHelper({ name: "h", sql: `${fn("h")} DROP TABLE item;` })
    ).rejects.toThrow();
  });
});
