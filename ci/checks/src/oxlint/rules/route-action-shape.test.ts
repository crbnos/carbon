// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { snippets } from "../findings";
import { routeActionShape } from "./route-action-shape";

describe("route-action-shape", () => {
  it("flags a client write across lines, with or without a comment in the chain", () => {
    expect(
      snippets(
        routeActionShape,
        `await client
  .from("job")
  .update({ status })
  .eq("id", id);
await client.from("job")
  // why
  .delete();`
      )
    ).toEqual([
      'client\n  .from("job")\n  .update',
      'client.from("job")\n  // why\n  .delete'
    ]);
  });

  it("flags Kysely writes and postings", () => {
    expect(
      snippets(
        routeActionShape,
        `await db.updateTable("job").set({}).execute();
await invokeCreate(ctx, { type: "receiptDefault" });
await invokePosting(ctx, "post-receipt", {}, postReceipt);`
      )
    ).toEqual(["db.updateTable", "invokeCreate", "invokePosting"]);
  });

  it("leaves reads and non-database deletes alone", () => {
    expect(
      snippets(
        routeActionShape,
        `await client.from("job").select("id");
formData.delete("intent");
url.searchParams.delete("x");`
      )
    ).toEqual([]);
  });
});
