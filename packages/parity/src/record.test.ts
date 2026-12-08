// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { compare } from "./diff.ts";
import { DEFAULT_OPTIONS } from "./normalize.ts";
import { record } from "./record.ts";
import { replay } from "./replay.ts";
import type { Exchange } from "./types.ts";

/** A stand-in for a service: mints an id per call; `broken` gets one status wrong. */
function service(broken: boolean): Server {
  let n = 0;
  return createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { name } = JSON.parse(body || "{}") as { name?: string };
      if (!name) {
        res.writeHead(broken ? 500 : 400, {
          "content-type": "application/json"
        });
        return res.end(JSON.stringify({ error: "name required" }));
      }
      res.writeHead(201, {
        "content-type": "application/json",
        "set-cookie": [`s=${++n}; Path=/`, "t=1; Path=/"]
      });
      res.end(
        JSON.stringify({
          id: `${broken ? "b" : "a"}${n}`,
          name,
          createdAt: new Date().toISOString()
        })
      );
    });
  });
}

const listen = (server: Server) =>
  new Promise<string>((resolve) =>
    server.listen(0, () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    )
  );

const servers: Server[] = [];
let reference = "";
let candidate = "";
let broken = "";
beforeAll(async () => {
  const [a, b, c] = [service(false), service(false), service(true)];
  servers.push(a, b, c);
  [reference, candidate, broken] = await Promise.all([
    listen(a),
    listen(b),
    listen(c)
  ]);
});
afterAll(() => {
  for (const s of servers) s.close();
});

const collect = async (corpus: Exchange[], target: string) => {
  const out: Exchange[] = [];
  for await (const e of replay(corpus, { target })) out.push(e);
  return out;
};

it("records through the proxy, replays, and finds only the real regression", async () => {
  const file = path.join(
    mkdtempSync(path.join(tmpdir(), "parity-")),
    "corpus.jsonl"
  );
  const proxy = await record({
    upstream: reference,
    port: 0,
    out: file,
    prefix: "t"
  });
  const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;

  const created = await fetch(`${url}/items`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer secret"
    },
    body: JSON.stringify({ name: "bolt" })
  });
  // The client sees the upstream's response, repeated cookies intact.
  expect(created.status).toBe(201);
  expect(created.headers.getSetCookie()).toHaveLength(2);
  await fetch(`${url}/items`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}"
  });
  await new Promise<void>((resolve) => proxy.close(() => resolve()));
  await new Promise((r) => setTimeout(r, 20));

  const corpus = readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Exchange);
  expect(corpus.map((e) => e.id)).toEqual(["t-00001", "t-00002"]);
  expect(corpus[0]!.request.headers.authorization).toBe("<redacted>");

  const same = compare(
    corpus,
    await collect(corpus, candidate),
    DEFAULT_OPTIONS
  );
  expect(same.failed).toEqual([]);

  const regressed = compare(
    corpus,
    await collect(corpus, broken),
    DEFAULT_OPTIONS
  );
  expect(regressed.failed).toEqual([
    {
      id: "t-00002",
      differences: [
        { path: "response.status", a: 400, b: 500, accepted: undefined }
      ]
    }
  ]);
});
