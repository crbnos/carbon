// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { testMocksOwnModule } from "./test-mocks-own-module";

const findMocks = (contents: string) =>
  testMocksOwnModule.find({
    files: [{ file: "apps/erp/app/x.test.ts", contents }],
    dependencies: new Map([
      ["", new Set(["husky"])],
      ["apps/erp", new Set(["@carbon/kv", "@lingui/core", "undici"])],
      ["packages/jobs", new Set(["resend"])]
    ])
  });

describe("testMocksOwnModule", () => {
  it.each([
    ['vi.mock("./x.service")', 'vi.mock("./x.service")'],
    ["vi.mock('../../db', () => ({}))", 'vi.mock("../../db")'],
    ["vi.doMock(`~/modules/items`)", 'vi.doMock("~/modules/items")'],
    ['vi.mock(import("./client"), () => ({}))', 'vi.mock("./client")'],
    ['vi.mock("@carbon/ee/plan.server")', 'vi.mock("@carbon/ee/plan.server")'],
    ['vi.doMock("@carbon/kv")', 'vi.doMock("@carbon/kv")'],
    // Declared by another package, or by none.
    ['vi.mock("resend")', 'vi.mock("resend")'],
    ['vi.mock("botid/server")', 'vi.mock("botid/server")'],
    ['vi.mock("@lingui/react/macro")', 'vi.mock("@lingui/react/macro")']
  ])("flags %s", (source, snippet) => {
    expect(findMocks(source).map((v) => v.snippet)).toEqual([snippet]);
  });

  it("accepts mocks of installed packages and node built-ins", () => {
    expect(
      findMocks(`vi.mock("undici");
vi.mock("husky");
vi.mock("node:fs");
vi.mock("dns/promises");
vi.mock("@lingui/core/macro", () => ({}));`)
    ).toEqual([]);
  });

  it("reports the line of each mock", () => {
    expect(
      findMocks(`import { vi } from "vitest";
vi.mock("./a");

vi.mock("./b");`).map((v) => v.line)
    ).toEqual([2, 4]);
  });
});
