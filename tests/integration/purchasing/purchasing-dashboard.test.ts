// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The purchasing dashboard as an employee loads it, its open invoice count
// read refused by PostgREST.

import "~/modules/carbon.server";
import { callRoute } from "@tests/helpers/route";
import { employeeSession } from "@tests/helpers/session";
import { localEnv } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeAll, vi } from "vitest";
import { loader } from "~/routes/x+/purchasing+/_index";

beforeAll(() => {
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input)
    );
    if (pathname.endsWith("/rest/v1/purchaseInvoices")) {
      return Response.json({ message: "statement timeout" }, { status: 500 });
    }
    // The gateway knows the local stack's anonymous key, not the stub the app holds.
    const headers = new Headers(init?.headers);
    if (headers.get("apikey") === "test") {
      headers.set("apikey", localEnv().SUPABASE_ANON_KEY!);
    }
    return network(input, { ...init, headers });
  }) satisfies typeof fetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

test("fails the page instead of showing no open invoices when the count read fails", async ({
  company
}) => {
  const { headers } = await employeeSession(company, [
    { module: "Purchasing", page: "purchasing.purchaseOrders", level: "View" },
    { module: "Invoicing", page: "invoicing.purchaseInvoices", level: "View" }
  ]);

  const thrown = await callRoute(
    loader,
    new Request("http://localhost/x/purchasing", { headers })
  ).catch((response: unknown) => response);

  if (!(thrown instanceof Response)) throw thrown;
  expect({ status: thrown.status, text: await thrown.text() }).toEqual({
    status: 500,
    text: "Failed to load open purchase invoices"
  });
});
