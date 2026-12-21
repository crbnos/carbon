// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { snippets } from "../findings";
import { sandboxReadThroughHelper } from "./sandbox-read-through-helper";

describe("sandbox-read-through-helper", () => {
  it("flags a select of the sandbox columns, as text or as a list", () => {
    expect(
      snippets(
        sandboxReadThroughHelper,
        `const company = await client.from("company").select("isSandbox").eq("id", companyId).single();
const rows = await client.from("company").select("name, sandboxRecipients");
const row = await db.selectFrom("company").select(["name", "sandboxRecipients"]).executeTakeFirst();`
      )
    ).toEqual([
      '"isSandbox"',
      '"name, sandboxRecipients"',
      '"sandboxRecipients"'
    ]);
  });

  // A row read with `*` still carries the flag: reading it there skips the
  // helper just the same.
  it("flags a column read off a row in server code only", () => {
    const code = "const sandbox = company.data.isSandbox;";
    expect(
      snippets(
        sandboxReadThroughHelper,
        code,
        "packages/jobs/src/webhooks/send.ts"
      )
    ).toEqual(["company.data.isSandbox"]);
    expect(
      snippets(
        sandboxReadThroughHelper,
        code,
        "apps/erp/app/modules/sales/sales.service.ts"
      )
    ).toEqual(["company.data.isSandbox"]);
    expect(
      snippets(
        sandboxReadThroughHelper,
        code,
        "apps/erp/app/components/Layout/Topbar/Topbar.tsx"
      )
    ).toEqual([]);
  });

  it("accepts the helper's result and selects of other columns", () => {
    expect(
      snippets(
        sandboxReadThroughHelper,
        `const sandbox = await getCompanySandbox(client, companyId);
if (sandbox.enabled) stop();
const company = await client.from("company").select("name");`,
        "packages/jobs/src/webhooks/send.ts"
      )
    ).toEqual([]);
  });
});
