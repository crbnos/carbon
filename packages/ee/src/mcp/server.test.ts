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
    module: "sales",
    classification: "READ"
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

describe("serveMcpRequest", () => {
  beforeEach(() => vi.clearAllMocks());

  it("serves a 2026-07-28 client with the same tools", async () => {
    const client = await connect(undefined, false, "modern");
    expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    expect(client.getInstructions()).toContain("search_tools");

    const result = await client.callTool({
      name: "call_read_tool",
      arguments: { name: "sales_getCustomer", arguments: { customerId: "c" } }
    });
    expect(result.content).toEqual([
      { type: "text", text: "# sales_getCustomer.csv\r\nid\r\ncust_1" }
    ]);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "call_destructive_tool",
      "call_read_tool",
      "call_write_tool",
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
    expect(body.result.tools).toHaveLength(5);
  });

  // A 2025-03-26 client may batch messages; its call_tool must still run.
  it("runs the unlisted call_tool inside a batch", async () => {
    const response = await serveMcpRequest(
      new Request("https://carbon.test/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream"
        },
        body: JSON.stringify([
          { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
          {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: {
              name: "call_tool",
              arguments: { name: "sales_getCustomer", arguments: {} }
            }
          }
        ])
      }),
      ctx,
      "2026-10-01",
      {
        callOperation,
        operationsByName: new Map([
          [
            "sales_getCustomer",
            {
              name: "sales_getCustomer",
              module: "sales",
              classification: "READ"
            }
          ]
        ]),
        isListOperation: () => false,
        catalogSearch: { search: async () => ({ matches: [], total: 0 }) },
        toolMetadata: { tools: [], totalTools: 0, modules: 0 }
      } as never
    );
    const [, call] = await response.json();
    expect(call.result.isError).toBeFalsy();
    expect(callOperation).toHaveBeenCalledTimes(1);
  });

  // A client sets approval per tool: reads run unasked only if no write can
  // reach the read-only tool.
  it("marks only the reads and the lookups read-only, and only deletes destructive", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const hints = Object.fromEntries(
      tools.map((tool) => [
        tool.name,
        [tool.annotations?.readOnlyHint, tool.annotations?.destructiveHint]
      ])
    );
    expect(hints).toEqual({
      call_read_tool: [true, false],
      call_write_tool: [false, false],
      call_destructive_tool: [false, true],
      describe_tool: [true, false],
      search_tools: [true, false]
    });
  });

  it.each([
    { label: "READ", classification: "READ", runs: "call_read_tool" },
    { label: "WRITE", classification: "WRITE", runs: "call_write_tool" },
    {
      label: "DESTRUCTIVE",
      classification: "DESTRUCTIVE",
      runs: "call_destructive_tool"
    },
    {
      label: "unclassified",
      classification: undefined,
      runs: "call_write_tool"
    }
  ])(
    "runs $label operations only through $runs",
    async ({ classification, runs }) => {
      const client = await connect({
        name: "sales_postThing",
        module: "sales",
        classification
      });
      for (const tool of [
        "call_read_tool",
        "call_write_tool",
        "call_destructive_tool"
      ]) {
        callOperation.mockClear();
        const result = await client.callTool({
          name: tool,
          arguments: { name: "sales_postThing", arguments: {} }
        });
        if (tool === runs) {
          expect(result.isError).toBeFalsy();
          expect(callOperation).toHaveBeenCalledTimes(1);
        } else {
          expect(result).toMatchObject({
            isError: true,
            content: [
              {
                type: "text",
                text: `Error: sales_postThing is ${classification ?? "unclassified"}: call it with ${runs}. Nothing was called.`
              }
            ]
          });
          expect(callOperation).not.toHaveBeenCalled();
        }
      }
    }
  );

  // A session that listed its tools before call_write_tool existed still
  // calls call_tool; a new session never sees it.
  it("keeps the unlisted call_tool running reads and writes, with a deprecation notice", async () => {
    for (const [classification, era] of [
      ["READ", "legacy"],
      ["WRITE", "modern"]
    ] as const) {
      const client = await connect(
        { name: "sales_postThing", module: "sales", classification },
        false,
        era
      );
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).not.toContain("call_tool");

      callOperation.mockClear();
      const result = await client.callTool({
        name: "call_tool",
        arguments: { name: "sales_postThing", arguments: {} }
      });
      expect(result.isError).toBeFalsy();
      expect(callOperation).toHaveBeenCalledTimes(1);
      expect(result.content).toEqual([
        { type: "text", text: "# sales_postThing.csv\r\nid\r\ncust_1" },
        {
          type: "text",
          text: expect.stringContaining("call_tool is deprecated")
        }
      ]);
    }
  });

  it("refuses a DESTRUCTIVE operation through the unlisted call_tool", async () => {
    const client = await connect({
      name: "sales_deleteThing",
      module: "sales",
      classification: "DESTRUCTIVE"
    });
    const result = await client.callTool({
      name: "call_tool",
      arguments: { name: "sales_deleteThing", arguments: {} }
    });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      {
        type: "text",
        text: "Error: sales_deleteThing is DESTRUCTIVE: call it with call_destructive_tool. Nothing was called."
      },
      { type: "text", text: expect.stringContaining("call_tool is deprecated") }
    ]);
    expect(callOperation).not.toHaveBeenCalled();
  });

  it("refuses a subscription instead of holding the request open", async () => {
    const client = await connect(undefined, false, "modern");
    await expect(client.listen({ toolsListChanged: true })).rejects.toThrow(
      "Subscription limit reached"
    );
  });
});
