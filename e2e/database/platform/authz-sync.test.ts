// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

import { expect, test } from "@e2e/helpers/test";
import { manifest as authzManifest } from "@packages/database/src/authz/manifest";
import {
  inCompany,
  type Manifest,
  policies
} from "@packages/database/src/authz/rules";
import { syncAuthz } from "@packages/database/src/authz/sync";
import { describe } from "vitest";

describe("syncAuthz against a migrated database", () => {
  test("canonical tables already match their rule exactly", async ({
    transaction: { client }
  }) => {
    const manifest: Manifest = {
      documentTemplate: authzManifest.documentTemplate,
      dimension: authzManifest.dimension
    };
    const { changed } = await syncAuthz(client, manifest, {
      dryRun: true,
      helpers: []
    });
    expect(changed).toEqual([]);
  });

  test("applies, is idempotent, and heals a hand-added policy", async ({
    transaction: { client }
  }) => {
    const scratch = `authz_sync_test_${crypto.randomUUID().slice(0, 8)}`;
    await client.query(
      `CREATE TABLE public.${scratch} ("id" TEXT PRIMARY KEY, "companyId" TEXT NOT NULL)`
    );
    const manifest = {
      [scratch]: policies({ all: inCompany("companyId", "employee") })
    } as Manifest;
    const sync = async () =>
      (await syncAuthz(client, manifest, { helpers: [] })).changed;

    expect(await sync()).toEqual([scratch]);
    expect(await sync()).toEqual([]);

    await client.query(
      `CREATE POLICY "backdoor" ON public.${scratch} FOR SELECT USING (true)`
    );
    expect(await sync()).toEqual([scratch]);

    const { rows } = await client.query<{ policyname: string }>(
      `SELECT policyname FROM pg_policies WHERE tablename = $1 ORDER BY 1`,
      [scratch]
    );
    expect(rows.map((r) => r.policyname)).toEqual([
      "DELETE",
      "INSERT",
      "SELECT",
      "UPDATE"
    ]);
  });
});
