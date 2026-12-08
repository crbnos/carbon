// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { compareBaseline, type Finding, scanText, toBaseline } from "./scan.ts";

describe("scanText", () => {
  it.each([
    ["SELECT auth.uid()", ["auth"]],
    [`SELECT "auth"."uid"()`, ["auth"]],
    ["(storage.foldername(name))[1]", ["storage"]],
    ["SELECT decrypted_secret FROM vault.decrypted_secrets", ["vault"]],
    ["PERFORM net.http_post(url := u)", ["pg_net"]],
    ["SELECT cron.schedule('x', '* * * * *', 'y')", ["pg_cron"]],
    ["SELECT pgmq.send('q', m)", ["pgmq"]],
    ["PERFORM realtime.send(p, 'e', t, true)", ["realtime"]],
    ["IF auth.role() = 'service_role' THEN", ["auth", "supabase_roles"]],
    ["SET LOCAL ROLE authenticated", ["supabase_roles"]]
  ])("tags %s", (text, tags) => {
    expect(scanText(text)).toEqual(tags);
  });

  it.each([
    // Aliases and columns that share a schema's name.
    "SELECT net.amount FROM totals net",
    "UPDATE item SET storage = 'bin'",
    // The word in prose.
    "RAISE EXCEPTION 'user is not authenticated'",
    "-- only authenticated users reach this"
  ])("does not tag %s", (text) => {
    expect(scanText(text)).toEqual([]);
  });
});

describe("baseline ratchet", () => {
  const findings: Finding[] = [
    { check: "function", id: "public.b()", tags: ["auth"] },
    { check: "function", id: "public.a()", tags: ["auth"] },
    { check: "policy", id: "public.t:p", tags: ["auth"] }
  ];

  it("sorts ids per check so the file merges line by line", () => {
    expect(toBaseline(findings)).toEqual({
      function: ["public.a()", "public.b()"],
      policy: ["public.t:p"]
    });
  });

  it("reports new dependencies and retired ones, by identity not count", () => {
    // One retired and one added: a count would call this unchanged.
    const now: Finding[] = [
      { check: "function", id: "public.a()", tags: ["auth"] },
      { check: "function", id: "public.c()", tags: ["pg_net"] },
      { check: "policy", id: "public.t:p", tags: ["auth"] }
    ];
    const { added, removed } = compareBaseline(now, toBaseline(findings));
    expect(added.map((f) => f.id)).toEqual(["public.c()"]);
    expect(removed).toEqual([{ check: "function", id: "public.b()" }]);
  });

  it("passes when nothing changed", () => {
    expect(compareBaseline(findings, toBaseline(findings))).toEqual({
      added: [],
      removed: []
    });
  });
});
