// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { areasFilter, changeAreas, testAreas } from "./areas";

const layout = {
  suite: "tests/e2e",
  modules: "apps/erp/app/modules",
  routes: "apps/erp/app/routes"
};

/** A suite of two tests: an order paid end to end, and a quality check. */
const files: Record<string, string> = {
  "tests/e2e/test.ts": `
    import { receipt } from "./records/inventory/receipt.ts";
    import { purchaseOrder } from "./records/purchasing/purchase-order.ts";
    import { supplier } from "./records/purchasing/supplier.ts";
    import { inspection } from "./records/quality/inspection.ts";`,
  "tests/e2e/records/purchasing/purchase-order.ts": `
    import type { x } from "~/modules/purchasing/purchasing.models";
    import { receipt } from "../inventory/receipt.ts";
    import { laterDate } from "../made-up.ts";`,
  "tests/e2e/records/inventory/receipt.ts": `
    import { expectJournal } from "../journal.ts";`,
  "tests/e2e/records/purchasing/supplier.ts": `
    import type { y } from "~/modules/purchasing/purchasing.models";`,
  "tests/e2e/records/quality/inspection.ts": "",
  "tests/e2e/records/made-up.ts": "",
  "tests/e2e/records/journal.ts": `
    import type { z } from "~/modules/accounting/accounting.models";`,
  "tests/e2e/sales/order.e2e.ts": `
    const supplier = await carbon.approvedSupplier();
    const order = await carbon.purchaseOrder.create({ supplier });`,
  "tests/e2e/quality/inspection.e2e.ts": `
    await carbon.inspection.reject();`,
  "apps/erp/app/routes/x+/inspection+/$id.tsx": `
    import { x } from "~/modules/quality/quality.models";
    import { y } from "~/modules/shared/shared.service";`,
  "apps/erp/app/routes/x+/settings+/theme.tsx": `
    import { y } from "~/modules/shared/shared.service";`
};
const read = (path: string) => {
  const file = files[path];
  if (file === undefined) throw new Error(`no file ${path}`);
  return file;
};

describe("testAreas", () => {
  it("takes its folder and every module its records reach", () => {
    expect(testAreas(layout, "tests/e2e/sales/order.e2e.ts", read)).toEqual(
      new Set(["sales", "purchasing", "inventory", "accounting"])
    );
  });
});

describe("changeAreas", () => {
  it("maps a module, a record and a test file", () => {
    expect(
      changeAreas(
        layout,
        [
          "apps/erp/app/modules/quality/quality.service.ts",
          "tests/e2e/records/inventory/receipt.ts",
          "tests/e2e/sales/order.e2e.ts",
          ".ai/plans/x.md"
        ],
        read
      )
    ).toEqual({
      modules: new Set(["quality", "inventory"]),
      testFiles: new Set(["tests/e2e/sales/order.e2e.ts"])
    });
  });

  it("maps a route to the modules it imports", () => {
    expect(
      changeAreas(layout, ["apps/erp/app/routes/x+/inspection+/$id.tsx"], read)
    ).toEqual({ modules: new Set(["quality"]), testFiles: new Set() });
  });

  it("names the first file in no one module", () => {
    for (const file of [
      "packages/form/src/ValidatedForm.tsx",
      "apps/erp/app/modules/shared/shared.service.ts",
      // It imports only the shared module.
      "apps/erp/app/routes/x+/settings+/theme.tsx",
      // A deleted route.
      "apps/erp/app/routes/x+/receipt+/$gone.tsx",
      "pnpm-lock.yaml"
    ]) {
      expect(changeAreas(layout, [file], read)).toEqual({ unmapped: file });
    }
  });
});

describe("areasFilter", () => {
  const tests = [
    { id: "setup", file: "sign-in.setup.e2e.ts", titlePath: [], tags: [] },
    { id: "order", file: "sales/order.e2e.ts", titlePath: [], tags: [] },
    {
      id: "inspection",
      file: "quality/inspection.e2e.ts",
      titlePath: [],
      tags: []
    }
  ];
  const run = (changed: string[]) =>
    // The filter reads files by their absolute paths.
    areasFilter(layout, (path) => read(path.replace("/repo/", ""))).filter(
      tests,
      {
        projectRoot: "/repo/tests/e2e",
        changes: { base: "abc", root: "/repo", files: changed },
        signal: new AbortController().signal,
        log: () => {},
        redact: (text) => text
      }
    );

  it("leaves out a test the change does not reach", () => {
    const result = run(["apps/erp/app/modules/inventory/receipt.ts"]);
    expect(Object.keys(result.exclude)).toEqual(["inspection"]);
    expect(result.relevance).toEqual({ order: 1 });
  });

  it("runs every test for a change in no one module", () => {
    const result = run(["packages/react/src/Button.tsx"]);
    expect(result.exclude).toEqual({});
    expect(result.note).toContain("packages/react/src/Button.tsx");
  });
});
