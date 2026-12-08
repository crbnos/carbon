// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { compare } from "./diff.ts";
import { changes } from "./effects.ts";
import { DEFAULT_OPTIONS, normalize, type Options } from "./normalize.ts";
import type { Exchange } from "./types.ts";

const request = {
  method: "POST",
  path: "/x",
  headers: {},
  body: { kind: "empty" as const }
};
const json = (
  value: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Exchange["response"] => ({
  status,
  headers: { "content-type": "application/json", ...headers },
  body: { kind: "json", value }
});
const run = (
  id: string,
  response: Exchange["response"],
  effects?: Exchange["effects"]
): Exchange => ({
  id,
  request,
  response,
  effects
});
const options: Options = DEFAULT_OPTIONS;

describe("normalize", () => {
  it("masks minted ids, tokens and timestamps, numbered by first use", () => {
    const a = run(
      "1",
      json({
        id: "d1x9",
        companyId: "c1",
        token: "eyJa.eyJb.c",
        createdAt: "2026-12-08T22:40:37.123Z"
      })
    );
    const b = run(
      "1",
      json({
        id: "zz77",
        companyId: "c1",
        token: "eyJq.eyJr.s",
        createdAt: "2026-12-09T01:00:00+00:00"
      })
    );
    expect(normalize(a, options)).toEqual(normalize(b, options));
  });

  it("keeps which id refers to which: a response naming the wrong row differs", () => {
    const effects = (id: string) => ({
      "public.item": {
        inserted: [{ id, name: "bolt" }],
        deleted: [],
        updated: []
      }
    });
    const right = run("1", json({ id: "new1" }), effects("new1"));
    const linked = run("1", json({ id: "new2" }), effects("new2"));
    const wrong = run("1", json({ id: "old9" }), effects("new3"));
    expect(normalize(linked, options)).toEqual(normalize(right, options));
    expect(normalize(wrong, options)).not.toEqual(normalize(right, options));
  });

  it("masks ids inside strings, such as a Location URL", () => {
    const a = run(
      "1",
      json(null, 302, {
        location: "/item/0d1c3e8a-1111-4a3b-9c2d-111111111111/edit"
      })
    );
    const b = run(
      "1",
      json(null, 302, {
        location: "/item/9f9f9f9f-2222-4a3b-9c2d-222222222222/edit"
      })
    );
    expect(normalize(a, options)).toEqual(normalize(b, options));
  });

  it("compares a cookie's name and attributes, not its value or expiry", () => {
    const cookie = (v: string, d: string) =>
      `sb=${v}; Path=/; Expires=${d}; HttpOnly`;
    const a = run(
      "1",
      json(null, 200, {
        "set-cookie": cookie("abc", "Wed, 09 Dec 2026 10:00:00 GMT")
      })
    );
    const b = run(
      "1",
      json(null, 200, {
        "set-cookie": cookie("xyz", "Thu, 10 Dec 2026 10:00:00 GMT")
      })
    );
    const c = run(
      "1",
      json(null, 200, {
        "set-cookie": "sb=xyz; Path=/; Expires=Thu, 10 Dec 2026 10:00:00 GMT"
      })
    );
    expect(normalize(a, options)).toEqual(normalize(b, options));
    expect(normalize(a, options)).not.toEqual(normalize(c, options));
  });

  it("orders row changes, which come back in no promised order", () => {
    const inserted = (rows: { id: string; n: number }[]) => ({
      "public.item": { inserted: rows, deleted: [], updated: [] }
    });
    const a = run(
      "1",
      undefined,
      inserted([
        { id: "a", n: 2 },
        { id: "b", n: 1 }
      ])
    );
    const b = run(
      "1",
      undefined,
      inserted([
        { id: "x", n: 1 },
        { id: "y", n: 2 }
      ])
    );
    const c = run(
      "1",
      undefined,
      inserted([
        { id: "x", n: 1 },
        { id: "y", n: 3 }
      ])
    );
    expect(normalize(a, options)).toEqual(normalize(b, options));
    expect(normalize(a, options)).not.toEqual(normalize(c, options));
  });
});

describe("compare", () => {
  it("passes matching runs and reports the path of a difference", () => {
    const reference = [
      run("1", json({ id: "a", ok: true })),
      run("2", json({ n: 1 }))
    ];
    const candidate = [
      run("1", json({ id: "b", ok: true })),
      run("2", json({ n: 2 }))
    ];
    const report = compare(reference, candidate, options);
    expect(report.matched).toBe(1);
    expect(report.failed).toEqual([
      {
        id: "2",
        differences: [
          { path: "response.body.n", a: 1, b: 2, accepted: undefined }
        ]
      }
    ]);
  });

  it("fails a case the candidate never ran", () => {
    const report = compare([run("1", json({}))], [], options);
    expect(report.failed.map((c) => c.id)).toEqual(["1"]);
  });

  it("lets an accepted difference through, and only that one", () => {
    const reference = [run("1", json({ msg: "Invalid login", code: 400 }))];
    const candidate = [
      run("1", json({ msg: "Invalid credentials", code: 401 }))
    ];
    const accepted = [
      { id: "*", path: "response.body.msg", reason: "wording" }
    ];
    const report = compare(reference, candidate, options, accepted);
    expect(report.failed).toHaveLength(1);
    const both = compare(reference, candidate, options, [
      ...accepted,
      { id: "1", path: "response.body.code", reason: "x" }
    ]);
    expect(both.failed).toHaveLength(0);
    expect(both.accepted).toHaveLength(1);
  });

  it("ignores paths a capability declares irrelevant", () => {
    const report = compare(
      [run("1", json({ v: "1.0" }))],
      [run("1", json({ v: "2.0" }))],
      {
        ...options,
        ignore: ["response.body.v"]
      }
    );
    expect(report.failed).toHaveLength(0);
  });
});

describe("changes", () => {
  it("reports inserted, deleted and updated rows by primary key", () => {
    const keys = new Map([["public.t", ["id"]]]);
    const snap = (rows: Record<string, unknown>[]) =>
      new Map([
        ["public.t", new Map(rows.map((r) => [JSON.stringify([r.id]), r]))]
      ]);
    const effects = changes(
      snap([
        { id: 1, v: "a" },
        { id: 2, v: "b" }
      ]),
      snap([
        { id: 1, v: "z" },
        { id: 3, v: "c" }
      ]),
      keys
    );
    expect(effects).toEqual({
      "public.t": {
        inserted: [{ id: 3, v: "c" }],
        deleted: [{ id: 2, v: "b" }],
        updated: [{ key: { id: 1 }, changes: { v: ["a", "z"] } }]
      }
    });
  });
});
