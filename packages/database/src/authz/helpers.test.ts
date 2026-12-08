// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, test } from "vitest";
import { helperKey, loadHelpers, validateHelper } from "./helpers";

const fn = (name: string, body = "SELECT 1") =>
  `CREATE OR REPLACE FUNCTION public.${name}() RETURNS integer LANGUAGE sql AS $$ ${body} $$;`;

describe("validateHelper: a helper file is one function, and the right one", () => {
  test("accepts exactly one CREATE OR REPLACE FUNCTION public.<name>", async () => {
    await expect(
      validateHelper({ name: "h", sql: fn("h") })
    ).resolves.toBeUndefined();
  });

  test("rejects a second statement smuggled in", async () => {
    await expect(
      validateHelper({ name: "h", sql: `${fn("h")} DROP TABLE item;` })
    ).rejects.toThrow();
  });

  test("rejects a function the file is not named for", async () => {
    await expect(
      validateHelper({ name: "h", sql: fn("other") })
    ).rejects.toThrow();
  });

  test("a file named for a schema defines the function in that schema", async () => {
    const sql = fn("h").replace("public.h", "util.h");
    await expect(
      validateHelper({ schema: "util", name: "h", sql })
    ).resolves.toBeUndefined();
    await expect(validateHelper({ name: "h", sql })).rejects.toThrow();
    await expect(
      validateHelper({ schema: "util", name: "h", sql: fn("h") })
    ).rejects.toThrow();
  });

  test("rejects CREATE without OR REPLACE", async () => {
    await expect(
      validateHelper({ name: "h", sql: fn("h").replace("OR REPLACE ", "") })
    ).rejects.toThrow();
  });

  test("every committed file passes, RLS helpers and event-system functions", async () => {
    const helpers = await loadHelpers();
    expect(helpers.map(helperKey)).toEqual(
      expect.arrayContaining([
        "get_companies_with_employee_role",
        "dispatch_event_batch",
        "util.wake_event_queue"
      ])
    );
  });
});
