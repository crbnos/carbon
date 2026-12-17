// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { sandboxReadThroughHelper } from "./sandbox-read-through-helper";

describe("sandboxReadThroughHelper", () => {
  const scan = (file: string, contents: string) =>
    sandboxReadThroughHelper.scan(file, contents).map((v) => v.snippet);

  it("sandbox-read-through-helper flags a select of the sandbox columns outside the helper", () => {
    expect(
      scan(
        "packages/ee/src/accounting/core/connect.ts",
        `const company = await client.from("company").select("isSandbox").eq("id", companyId).single();
const rows = await client.from("company").select("name, sandboxRecipients");`
      )
    ).toEqual(['.select("isSandbox', '.select("name, sandboxRecipients']);
  });

  // A row read with `*` still carries the flag: reading it there skips the
  // helper just the same.
  it("sandbox-read-through-helper flags a server read of the columns from a row or a Kysely select", () => {
    expect(
      scan(
        "packages/jobs/src/webhooks/send.ts",
        `const company = await client.from("company").select("*").eq("id", companyId).single();
if (company.data.isSandbox) return;
const row = await db.selectFrom("company").select(["name", "sandboxRecipients"]).executeTakeFirst();`
      )
    ).toEqual(['.select(["name", "sandboxRecipients', ".isSandbox"]);
  });

  it("accepts the app shell's flag in browser code", () => {
    expect(
      scan(
        "apps/erp/app/components/Layout/Topbar/Topbar.tsx",
        "{user.company.isSandbox ? <Badge /> : null}"
      )
    ).toEqual([]);
  });

  it("accepts the helper itself and selects of other columns", () => {
    expect(
      scan(
        "packages/database/src/sandbox.ts",
        `.select("isSandbox, sandboxRecipients")`
      )
    ).toEqual([]);
    expect(
      scan(
        "apps/erp/app/modules/settings/settings.server.ts",
        `const sandbox = await getCompanySandbox(client, companyId);
const company = await client.from("company").select("name");`
      )
    ).toEqual([]);
  });
});
