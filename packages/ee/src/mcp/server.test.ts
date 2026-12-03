// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}
import {
  Client,
  StreamableHTTPClientTransport
} from "@modelcontextprotocol/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { serveMcpRequest } from "./server";
import type { McpCallResult } from "./types";

const callOperation = vi.fn(async (): Promise<McpCallResult> => ({
  success: true,
  data: [{ id: "cust_1" }]
}));

const ctx = {
  client: {},
  companyId: "co1",
  companyGroupId: "g1",
  userId: "u1"
} as never;

/**
 * A real MCP client talking HTTP to `serveMcpRequest`, the function the route
 * calls. `era` picks the protocol: "legacy" is the 2025 `initialize` handshake
 * every client uses by default; "modern" pins the 2026-07-28 revision.
 */
async function connect(
  entry: Record<string, unknown> = {
    name: "sales_getCustomer",
    module: "sales"
  },
  isList = false,
  era: "legacy" | "modern" = "legacy"
) {
  const deps = {
    callOperation,
    operationsByName: new Map([[entry.name, entry]]),
    isListOperation: () => isList,
    catalogSearch: { search: async () => ({ matches: [], total: 0 }) },
    toolMetadata: { tools: [{ module: "sales" }], totalTools: 1, modules: 1 }
  } as never;
  const transport = new StreamableHTTPClientTransport(
    new URL("https://carbon.test/api/mcp"),
    {
      fetch: (url, init) =>
        serveMcpRequest(new Request(url, init), ctx, "2026-10-01", deps)
    }
  );
  const client = new Client(
    { name: "test", version: "0.0.0" },
    {
      versionNegotiation: {
        mode: era === "modern" ? { pin: "2026-07-28" } : "legacy"
      }
    }
  );
  await client.connect(transport);
  return client;
}

describe("call_tool keeps list output small", () => {
  beforeEach(() => vi.clearAllMocks());

  it("clamps a paged read's limit, projects fields and names the next page", async () => {
    callOperation.mockResolvedValueOnce({
      success: true,
      data: [{ id: "cust_1", name: "Acme", fax: "x", notes: "long" }],
      count: 300
    });
    const client = await connect(
      { name: "sales_getCustomers", module: "sales", paginates: true },
      true
    );

    const result = await client.callTool({
      name: "call_tool",
      arguments: {
        name: "sales_getCustomers",
        arguments: { limit: 1000, offset: 40 },
        fields: ["id", "name"]
      }
    });

    expect(callOperation).toHaveBeenCalledWith(
      "sales_getCustomers",
      expect.anything(),
      { limit: 100, offset: 40 }
    );
    expect(result.content).toEqual([
      {
        type: "text",
        text: "# sales_getCustomers.csv\r\nid,name\r\ncust_1,Acme\n(rows 41-41 of 300; next page: offset 41)"
      }
    ]);
  });

  it("passes the caller's limit through with truncate false", async () => {
    callOperation.mockResolvedValueOnce({
      success: true,
      data: [{ id: "cust_1" }],
      count: 300
    });
    const client = await connect(
      { name: "sales_getCustomers", module: "sales", paginates: true },
      true
    );

    await client.callTool({
      name: "call_tool",
      arguments: {
        name: "sales_getCustomers",
        arguments: { limit: 500 },
        truncate: false
      }
    });

    expect(callOperation).toHaveBeenCalledWith(
      "sales_getCustomers",
      expect.anything(),
      { limit: 500, offset: 0 }
    );
  });

  it("pages a full-set read at the boundary with the clamped limit", async () => {
    callOperation.mockResolvedValueOnce({
      success: true,
      data: Array.from({ length: 250 }, (_, i) => ({ id: i }))
    });
    const client = await connect(
      { name: "sales_getCustomersList", module: "sales", paginates: false },
      true
    );

    const result = await client.callTool({
      name: "call_tool",
      arguments: {
        name: "sales_getCustomersList",
        arguments: { limit: 500, offset: 200 }
      }
    });

    expect(callOperation).toHaveBeenCalledWith(
      "sales_getCustomersList",
      expect.anything(),
      {}
    );
    const text = (result.content as { text: string }[])[0]!.text;
    const lines = text.split(/\r?\n/);
    expect(lines.slice(0, 3)).toEqual([
      "# sales_getCustomersList.csv",
      "id",
      "200"
    ]);
    expect(lines).not.toContain("199");
    expect(text).not.toContain("next page");
  });

  it("pages a list the catalog could not identify, keeping limit and offset off the call", async () => {
    // No response schema: the catalog cannot mark `shared_getCountries` a list
    // before the call, and its strict input declares no paging.
    callOperation.mockResolvedValueOnce({
      success: true,
      data: Array.from({ length: 250 }, (_, i) => ({ id: i }))
    });
    const client = await connect(
      {
        name: "shared_getCountries",
        module: "shared",
        paginates: false,
        schema: { type: "object", properties: { region: { type: "string" } } }
      },
      false
    );

    const result = await client.callTool({
      name: "call_tool",
      arguments: {
        name: "shared_getCountries",
        arguments: { region: "EU", limit: 2, offset: 200 }
      }
    });

    expect(callOperation).toHaveBeenCalledWith(
      "shared_getCountries",
      expect.anything(),
      { region: "EU" }
    );
    const text = (result.content as { text: string }[])[0]!.text;
    expect(text.split(/\r?\n/).slice(0, 4)).toEqual([
      "# shared_getCountries.csv",
      "id",
      "200",
      "201"
    ]);
    expect(text).toContain("(rows 201-202 of 250; next page: offset 202)");
  });

  it("defaults an unidentified list to 25 rows without paging arguments", async () => {
    callOperation.mockResolvedValueOnce({
      success: true,
      data: Array.from({ length: 30 }, (_, id) => ({ id }))
    });
    const client = await connect({
      name: "shared_getCountries",
      module: "shared",
      paginates: false,
      schema: { type: "object", properties: {} }
    });
    const result = await client.callTool({
      name: "call_tool",
      arguments: { name: "shared_getCountries", arguments: {} }
    });
    expect((result.content as { text: string }[])[0]!.text).toBe(
      "# shared_getCountries.csv\r\nid\r\n" +
        Array.from({ length: 25 }, (_, id) => id).join("\r\n") +
        "\n(rows 1-25 of 30; next page: offset 25)"
    );
  });

  it("ignores stray paging on a single-record read", async () => {
    callOperation.mockResolvedValueOnce({
      success: true,
      data: { id: "cust_1", name: "Acme" }
    });
    const client = await connect(
      {
        name: "sales_getCustomer",
        module: "sales",
        paginates: false,
        schema: { type: "object", properties: { id: { type: "string" } } }
      },
      false
    );

    const result = await client.callTool({
      name: "call_tool",
      arguments: {
        name: "sales_getCustomer",
        arguments: { id: "cust_1", limit: 5 }
      }
    });

    expect(callOperation).toHaveBeenCalledWith(
      "sales_getCustomer",
      expect.anything(),
      { id: "cust_1" }
    );
    expect((result.content as { text: string }[])[0]!.text).toBe(
      '{"id":"cust_1","name":"Acme"}'
    );
  });
});

describe("call_tool pages a full-set read with a strict input", () => {
  beforeEach(() => vi.clearAllMocks());

  it("takes limit and offset, and still refuses any other unknown argument", async () => {
    callOperation.mockResolvedValueOnce({
      success: true,
      data: [{ id: "m1" }, { id: "m2" }, { id: "m3" }]
    });
    const client = await connect(
      {
        name: "projects_getProjectMembers",
        module: "projects",
        paginates: false,
        schema: {
          type: "object",
          properties: { projectId: { type: "string" } }
        }
      },
      true
    );

    const paged = await client.callTool({
      name: "call_tool",
      arguments: {
        name: "projects_getProjectMembers",
        arguments: { projectId: "p1", limit: 1, offset: 1 }
      }
    });
    expect(paged.isError).toBeFalsy();
    expect(callOperation).toHaveBeenCalledWith(
      "projects_getProjectMembers",
      expect.anything(),
      { projectId: "p1" }
    );
    const lines = (paged.content as { text: string }[])[0]!.text.split(/\r?\n/);
    expect(lines.slice(0, 3)).toEqual([
      "# projects_getProjectMembers.csv",
      "id",
      "m2"
    ]);

    const refused = await client.callTool({
      name: "call_tool",
      arguments: {
        name: "projects_getProjectMembers",
        arguments: { projectId: "p1", role: "Lead" }
      }
    });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain("does not take role");
  });
});

describe("serveMcpRequest", () => {
  beforeEach(() => vi.clearAllMocks());

  it("serves a 2026-07-28 client with the same tools", async () => {
    const client = await connect(undefined, false, "modern");
    expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    expect(client.getInstructions()).toContain("search_tools");

    const result = await client.callTool({
      name: "call_tool",
      arguments: { name: "sales_getCustomer", arguments: { customerId: "c" } }
    });
    expect(result.content).toEqual([
      { type: "text", text: "# sales_getCustomer.csv\r\nid\r\ncust_1" }
    ]);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "call_destructive_tool",
      "call_tool",
      "describe_tool",
      "search_tools"
    ]);
  });

  it("answers a 2025 client with JSON, not an event stream", async () => {
    const response = await serveMcpRequest(
      new Request("https://carbon.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream"
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {}
        })
      }),
      ctx,
      "2026-10-01",
      {
        callOperation,
        operationsByName: new Map(),
        isListOperation: () => false,
        catalogSearch: { search: async () => ({ matches: [], total: 0 }) },
        toolMetadata: { tools: [], totalTools: 0, modules: 0 }
      } as never
    );
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = await response.json();
    expect(body.result.tools).toHaveLength(4);
  });

  it("refuses a subscription instead of holding the request open", async () => {
    const client = await connect(undefined, false, "modern");
    await expect(client.listen({ toolsListChanged: true })).rejects.toThrow(
      "Subscription limit reached"
    );
  });

  it("refuses an argument a strict input would drop, and passes a loose input's", async () => {
    const strict = await connect({
      name: "production_setJobOperationWorkInstruction",
      module: "production",
      schema: {
        type: "object",
        properties: { id: { type: "string" }, text: { type: "string" } }
      }
    });
    const refused = await strict.callTool({
      name: "call_tool",
      arguments: {
        name: "production_setJobOperationWorkInstruction",
        arguments: { id: "op_1", text: "Tap", assignee: "u2" }
      }
    });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain(
      "does not take assignee, so nothing was called. Its arguments: id, text."
    );
    expect(callOperation).not.toHaveBeenCalled();

    const loose = await connect({
      name: "purchasing_getPurchaseOrders",
      module: "purchasing",
      schema: {
        type: "object",
        properties: { search: { type: "string" } },
        additionalProperties: {}
      }
    });
    await loose.callTool({
      name: "call_tool",
      arguments: {
        name: "purchasing_getPurchaseOrders",
        arguments: { filters: [] }
      }
    });
    expect(callOperation).toHaveBeenCalledWith(
      "purchasing_getPurchaseOrders",
      expect.anything(),
      expect.objectContaining({ filters: [] })
    );
  });

  it("runs a DESTRUCTIVE tool only through call_destructive_tool", async () => {
    const client = await connect({
      name: "inventory_deleteReceipt",
      module: "inventory",
      classification: "DESTRUCTIVE"
    });
    const viaCallTool = await client.callTool({
      name: "call_tool",
      arguments: {
        name: "inventory_deleteReceipt",
        arguments: { receiptId: "r" }
      }
    });
    expect(viaCallTool.isError).toBe(true);
    expect(JSON.stringify(viaCallTool.content)).toContain(
      "call it with call_destructive_tool"
    );
    expect(callOperation).not.toHaveBeenCalled();

    const { tools } = await client.listTools();
    expect(
      tools.find((tool) => tool.name === "call_destructive_tool")?.annotations
        ?.destructiveHint
    ).toBe(true);
    await client.callTool({
      name: "call_destructive_tool",
      arguments: {
        name: "inventory_deleteReceipt",
        arguments: { receiptId: "r" }
      }
    });
    expect(callOperation).toHaveBeenCalledWith(
      "inventory_deleteReceipt",
      expect.anything(),
      { receiptId: "r" }
    );
  });

  it("names the closest tools for an unknown one instead of calling it", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "call_tool",
      arguments: { name: "sales_getCustomr", arguments: {} }
    });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      {
        type: "text",
        text: "Tool 'sales_getCustomr' not found. Did you mean: sales_getCustomer?"
      }
    ]);
    expect(callOperation).not.toHaveBeenCalled();
  });
});
