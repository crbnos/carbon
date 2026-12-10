// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler
} from "kysely";
import { describe, expect, it } from "vitest";
import type { KyselyDatabase } from "./client.ts";
import {
  consoleMayMove,
  type HelpCallMove,
  insertHelpCallQuery,
  moveHelpCallQuery
} from "./help-call.ts";

// Compiles only: what Postgres does with the SQL is in
// tests/integration/mes/help-call.test.ts.
const db = new Kysely<KyselyDatabase>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (k) => new PostgresIntrospector(k),
    createQueryCompiler: () => new PostgresQueryCompiler()
  }
});

const move = (to: HelpCallMove, canEdit: boolean) =>
  moveHelpCallQuery(db, {
    companyId: "c1",
    userId: "u1",
    helpCallId: "hc1",
    to,
    canEdit,
    at: "2026-12-10T08:00:00Z"
  }).compile();

describe("help call writes", () => {
  it("a second tap meets the active call's unique index and inserts nothing", () => {
    const query = insertHelpCallQuery(db, {
      companyId: "c1",
      reasonId: "hcr1",
      locationId: "loc1",
      workCenterId: null,
      jobOperationId: null,
      note: null,
      createdBy: "u1"
    }).compile();
    expect(query.sql).toContain(
      'on conflict ("companyId", "createdBy", "reasonId", "locationId", "workCenterId") where "status" in ($8, $9) do nothing'
    );
    expect(query.parameters).toEqual([
      "c1",
      "hcr1",
      "loc1",
      null,
      null,
      null,
      "u1",
      "Open",
      "Acknowledged"
    ]);
  });

  it.each([
    ["Acknowledged", ["Open"]],
    ["Resolved", ["Open", "Acknowledged"]],
    ["Cancelled", ["Open", "Acknowledged"]]
  ] as const)("a move to %s starts only from %j", (to, from) => {
    const query = move(to, true);
    const list = from.map((_, i) => `$${i + 1}`);
    const at = query.sql.indexOf('"status" in (');
    expect(at).toBeGreaterThan(query.sql.indexOf(" where "));
    const placeholders = query.sql
      .slice(at + '"status" in ('.length, query.sql.indexOf(")", at))
      .split(", ");
    expect(placeholders).toHaveLength(list.length);
    expect(
      placeholders.map((ph) => query.parameters[Number(ph.slice(1)) - 1])
    ).toEqual(from);
  });

  it("a responder without edit rights must be in one of the reason's notify groups", () => {
    const query = move("Acknowledged", false);
    expect(query.sql).toContain(
      '"r"."id" = "helpCall"."reasonId" and "r"."companyId" = $'
    );
    expect(query.sql).toMatch(
      /"r"\."notifyGroupIds" && groups_for_user\(\$\d+\)/
    );
  });

  it("an editor moves a call without the group check", () => {
    expect(move("Acknowledged", true).sql).not.toContain("groups_for_user");
    expect(move("Resolved", true).sql).not.toContain("groups_for_user");
  });

  it("a resolve from Open also stamps who answered it", () => {
    expect(move("Resolved", true).sql).toContain(
      '"acknowledgedBy" = COALESCE("acknowledgedBy", $'
    );
    expect(move("Acknowledged", true).sql).not.toContain("COALESCE");
  });

  it("only the caller cancels, and the notify groups do not matter", () => {
    const cancel = move("Cancelled", false);
    expect(cancel.sql).toMatch(/"createdBy" = \$\d+/);
    expect(cancel.sql).not.toContain("groups_for_user");
    expect(move("Resolved", false).sql).not.toMatch(/"createdBy" = \$\d+/);
  });
});

describe("consoleMayMove", () => {
  it("a console cancels its own call but never acknowledges or resolves one", () => {
    expect(consoleMayMove("Cancelled")).toBe(true);
    expect(consoleMayMove("Acknowledged")).toBe(false);
    expect(consoleMayMove("Resolved")).toBe(false);
  });
});
