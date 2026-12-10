// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/// <reference types="node" />
import { createServer, type Server } from "node:http";
import { OpenFeature } from "@openfeature/server-sdk";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";
import { recordedLogs, recordLogs } from "../../logger/src/log-test-fixture";
import {
  CarbonFlagsProvider,
  evaluateBrowserFlags,
  type FlagsStore,
  flags,
  parseHeaders,
  type StoredFlags
} from "./flags.server";

const warnings = () =>
  recordedLogs().filter((record) => record.level === "warning");

type Rule = Record<string, unknown>;

const flagDoc = (
  targeting: Rule | null,
  metadata: Record<string, unknown> = {}
) =>
  JSON.stringify({
    $schema: "https://flagd.dev/schema/v0/flags.json",
    flags: {
      "multi-company-management": {
        state: "ENABLED",
        variants: { on: true, off: false },
        defaultVariant: "off",
        ...(targeting ? { targeting } : {}),
        metadata
      }
    }
  });

const companyRule = (ids: string[]) => ({
  if: [{ in: [{ var: "companyId" }, ids] }, "on", null]
});

/** A local flags source. `doc` and `mode` can change between requests. */
let server: Server;
let url = "";
let doc = flagDoc(companyRule(["cmp_123"]));
let etag = '"v1"';
let mode: "ok" | "hang" | "big" | "down" = "ok";
let requests: {
  ifNoneMatch?: string;
  authorization?: string;
  commit?: string;
}[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push({
      ifNoneMatch: req.headers["if-none-match"] as string | undefined,
      authorization: req.headers.authorization,
      commit: req.headers["x-carbon-commit"] as string | undefined
    });
    if (mode === "hang") return;
    if (mode === "down") return res.writeHead(503).end();
    if (mode === "big")
      return res.writeHead(200).end("x".repeat((1 << 20) + 10));
    if (req.headers["if-none-match"] === etag) return res.writeHead(304).end();
    res.writeHead(200, { ETag: etag }).end(doc);
  }).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}/flags`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

afterEach(async () => {
  doc = flagDoc(companyRule(["cmp_123"]));
  etag = '"v1"';
  mode = "ok";
  requests = [];
  vi.unstubAllGlobals();
  await OpenFeature.clearProviders();
});

beforeEach(recordLogs);

/** A shared store in memory, with the same lease semantics as Redis. */
function memoryStore(): FlagsStore & { data: Map<string, StoredFlags> } {
  const data = new Map<string, StoredFlags>();
  const leases = new Set<string>();
  return {
    data,
    readMeta: async (scope) => {
      const value = data.get(scope);
      return value ? { etag: value.etag, fetchedAt: value.fetchedAt } : null;
    },
    readBody: async (scope) => data.get(scope)?.body ?? null,
    write: async (scope, value) => {
      data.set(scope, { ...(data.get(scope) as StoredFlags), ...value });
    },
    tryLease: async (scope) => {
      if (leases.has(scope)) return { status: "held" };
      leases.add(scope);
      return {
        status: "acquired",
        release: async () => {
          leases.delete(scope);
        }
      };
    }
  };
}

let domain = 0;
async function start(provider: CarbonFlagsProvider) {
  const name = `test-${domain++}`;
  await OpenFeature.setProviderAndWait(name, provider);
  const client = OpenFeature.getClient(name);
  return (companyId: string, userId?: string) =>
    client.getBooleanValue("multi-company-management", false, {
      targetingKey: userId ?? companyId,
      companyId
    });
}

describe("parseHeaders", () => {
  it("keeps '+', decodes '%2C' and '=', and skips a malformed pair", () => {
    expect(
      parseHeaders(
        "Authorization=Bearer%20ab+c%2Cd=,X-Bad=%zz, X-Carbon-Instance = inst_1,no-equals"
      )
    ).toEqual({
      authorization: "Bearer ab+c,d=",
      "x-carbon-instance": "inst_1"
    });
    expect(warnings()).toHaveLength(1);
  });
});

describe("CarbonFlagsProvider", () => {
  it("answers the default when no endpoint is set", async () => {
    const read = await start(new CarbonFlagsProvider({}));
    expect(await read("cmp_123")).toBe(false);
    expect(requests).toHaveLength(0);
  });

  it("waits at most 2 s at boot when the source hangs and the store is empty", async () => {
    mode = "hang";
    const started = Date.now();
    const read = await start(
      new CarbonFlagsProvider({ endpoint: url, store: memoryStore() })
    );
    expect(Date.now() - started).toBeLessThan(2_600);
    expect(await read("cmp_123")).toBe(false);
  });

  it("loads a data: endpoint once and never fetches again", async () => {
    const provider = new CarbonFlagsProvider({
      endpoint: `data:application/json;base64,${Buffer.from(doc).toString("base64")}`
    });
    const read = await start(provider);
    expect(await read("cmp_123")).toBe(true);
    await read("cmp_123");
    expect(requests).toHaveLength(0);
  });

  // http: off localhost would send the token unencrypted.
  it("answers the default for a DISABLED flag", async () => {
    doc = JSON.stringify({
      flags: {
        "multi-company-management": {
          state: "DISABLED",
          variants: { on: true, off: false },
          defaultVariant: "on"
        }
      }
    });
    const read = await start(new CarbonFlagsProvider({ endpoint: url }));
    expect(await read("cmp_123")).toBe(false);
  });
});

describe("flags and evaluateBrowserFlags", () => {
  it("read the registry default and the evaluated value", async () => {
    expect(
      await flags.bool("multi-company-management", { companyId: "cmp_123" })
    ).toBe(false);

    await OpenFeature.setProviderAndWait(
      new CarbonFlagsProvider({ endpoint: url })
    );
    expect(
      await flags.bool("multi-company-management", { companyId: "cmp_123" })
    ).toBe(true);
    expect(
      await flags.bool("integration-early-access", { companyId: "cmp_123" })
    ).toBe(false);
    expect(await evaluateBrowserFlags({ companyId: "cmp_123" })).toEqual({
      "multi-company-management": true,
      "receipt-serial-import": false
    });
  });
  it("match a user rule by email, in lower case", async () => {
    const doc = JSON.stringify({
      flags: {
        "integration-early-access": {
          state: "ENABLED",
          variants: { on: true, off: false },
          defaultVariant: "off",
          targeting: {
            if: [
              {
                and: [
                  { "==": [{ var: "companyId" }, "cmp_A"] },
                  { in: [{ var: "email" }, ["raul@acme.com"]] }
                ]
              },
              "on",
              null
            ]
          }
        }
      }
    });
    await OpenFeature.setProviderAndWait(
      new CarbonFlagsProvider({
        endpoint: `data:application/json;base64,${Buffer.from(doc).toString("base64")}`
      })
    );
    const read = (companyId: string, email?: string) =>
      flags.bool("integration-early-access", { companyId, email });
    expect(await read("cmp_A", " Raul@Acme.com ")).toBe(true);
    expect(await read("cmp_B", "raul@acme.com")).toBe(false);
    expect(await read("cmp_A", "sid@acme.com")).toBe(false);
    expect(await read("cmp_A")).toBe(false);
  });
});
