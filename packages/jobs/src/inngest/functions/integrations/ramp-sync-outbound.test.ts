// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  loadRampOutboundCandidates,
  OUTBOUND_PAGE_SIZE
} from "./ramp-sync-outbound";

// Which orders and invoices are found is in the ERP's database tests
// (ramp-outbound-candidates.test.ts).

const pushed = {
  enabled: true,
  direction: "push-to-accounting" as const,
  owner: "carbon" as const
};

/** The sweep over PostgREST answering `respond`, and the tables it asked. */
async function load(
  configs: Record<string, unknown>,
  respond: (asked: string[]) => Response = () => Response.json([])
) {
  const asked: string[] = [];
  const client = createClient<Database>("http://supabase.test", "key", {
    global: {
      fetch: async (input) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input)
        );
        asked.push(url.pathname.replace("/rest/v1/", ""));
        return respond(asked);
      }
    }
  });
  const result = await loadRampOutboundCandidates({
    client,
    companyId: "company-1",
    provider: {
      getSyncConfig: ((entity: string) =>
        configs[entity] ?? { ...pushed, enabled: false }) as never
    },
    todayIso: "2026-09-28"
  });
  return { result, asked };
}

describe("loadRampOutboundCandidates", () => {
  // The provider's own toggles, never the generic defaults, where both are on.
  it.each([
    [{ bill: pushed }, ["purchaseInvoice"], ["purchase orders: push disabled"]],
    [{ purchaseOrder: pushed }, ["purchaseOrder"], ["invoices: push disabled"]],
    [
      { bill: { ...pushed, direction: "pull-from-accounting" } },
      [],
      ["purchase orders: push disabled", "invoices: push disabled"]
    ],
    [{}, [], ["purchase orders: push disabled", "invoices: push disabled"]]
  ])("with %o reads only %o", async (configs, tables, skippedReasons) => {
    const { result, asked } = await load(configs);
    expect(asked).toEqual(tables);
    expect(result.skippedReasons).toEqual(skippedReasons);
  });

  it("reads on until a page is short", async () => {
    const page = Array.from({ length: OUTBOUND_PAGE_SIZE }, (_, i) => ({
      id: `po-${i}`
    }));
    const { result, asked } = await load({ purchaseOrder: pushed }, (pages) =>
      Response.json(pages.length < 3 ? page : page.slice(0, 1))
    );
    expect(asked).toHaveLength(3);
    expect(result.scanned).toEqual({
      purchaseOrders: 2 * OUTBOUND_PAGE_SIZE + 1,
      invoices: 0
    });
  });

  it("throws when a read fails, rather than sweeping what it has", async () => {
    await expect(
      load({ purchaseOrder: pushed }, () =>
        Response.json({ message: "connection reset" }, { status: 500 })
      )
    ).rejects.toThrow("connection reset");
  });
});
