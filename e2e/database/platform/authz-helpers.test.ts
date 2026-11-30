// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { syncAuthz } from "@packages/database/src/authz/sync";
import type { Client } from "pg";
import { describe } from "vitest";
import { expect, test } from "../../helpers/test";

const fn = (name: string, body = "SELECT 1") =>
  `CREATE OR REPLACE FUNCTION public.${name}() RETURNS integer LANGUAGE sql AS $$ ${body} $$;`;

/** A helper function of the test's own, returning 1. */
async function helperIn(client: Client): Promise<string> {
  const name = `authz_helper_test_${crypto.randomUUID().slice(0, 8)}`;
  await client.query(fn(name));
  return name;
}

describe("syncHelpers against a migrated database", () => {
  test("replaces only a helper that differs, and a second run changes nothing", async ({
    transaction: { client }
  }) => {
    const name = await helperIn(client);
    const helpers = [{ name, sql: fn(name, "SELECT 2") }];
    expect((await syncAuthz(client, {}, { helpers })).helpers).toEqual([name]);
    expect((await syncAuthz(client, {}, { helpers })).helpers).toEqual([]);
    const { rows } = await client.query(`SELECT public.${name}() AS value`);
    expect(rows).toEqual([{ value: 2 }]);
  });

  test("a signature change fails loudly and changes nothing", async ({
    transaction: { client }
  }) => {
    const name = await helperIn(client);
    const helpers = [
      {
        name,
        sql: `CREATE OR REPLACE FUNCTION public.${name}(x integer) RETURNS integer LANGUAGE sql AS $$ SELECT x $$;`
      }
    ];
    await expect(syncAuthz(client, {}, { helpers })).rejects.toThrow(
      /signature/
    );
    const { rows } = await client.query(
      "SELECT count(*)::int AS n FROM pg_proc WHERE proname = $1",
      [name]
    );
    expect(rows[0].n).toBe(1);
  });
});
