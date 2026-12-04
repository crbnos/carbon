// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { noInlineSqlstate } from "./no-inline-sqlstate";

describe("noInlineSqlstate", () => {
  const scan = (file: string, src: string) => noInlineSqlstate.scan(file, src);

  it("flags a SQLSTATE comparison in a route", () => {
    const v = scan(
      "apps/erp/app/routes/x.tsx",
      `if (result.error?.code === "23505") {\n  return fail();\n}`
    );
    expect(v).toHaveLength(1);
    expect(v[0]?.line).toBe(1);
  });

  it("flags a PostgREST code and a list of codes", () => {
    expect(
      scan("packages/lib/src/x.ts", `if (error.code === "PGRST116") {}`)
    ).toHaveLength(1);
    expect(
      scan("packages/ee/src/x.ts", `const RETRY = new Set(["40001", '55P03']);`)
    ).toHaveLength(2);
  });

  it("accepts a kind read through classify", () => {
    expect(
      scan(
        "apps/erp/app/routes/x.tsx",
        `if (classify(result.error)?.kind === "duplicate") return fail();`
      )
    ).toHaveLength(0);
  });

  it("leaves numbers that are not codes alone", () => {
    expect(
      scan(
        "packages/database/src/x.ts",
        `const zip = "10001"; const n = "99999";`
      )
    ).toHaveLength(0);
  });

  it("exempts the file that classifies every code", () => {
    expect(
      scan(
        "packages/database/src/database-error.ts",
        `const NO_ROW = "PGRST116";`
      )
    ).toHaveLength(0);
  });
});
