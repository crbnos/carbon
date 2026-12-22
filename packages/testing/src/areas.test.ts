// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { changeAreas, reachedTests, testAreas } from "./areas";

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
    import { inspection } from "./records/quality/inspection.ts";
    import { workCenter } from "./records/resources/work-center.ts";
    import { itemPostingGroup } from "./records/items/item-posting-group.ts";
    import { part } from "./records/items/part.ts";`,
  "tests/e2e/records/resources/work-center.ts": `
    import type { w } from "~/modules/resources/resources.models";`,
  "tests/e2e/records/items/item-posting-group.ts": "",
  "tests/e2e/records/items/part.ts": `
    const postingGroupId = await setup.itemPostingGroup();`,
  "tests/e2e/production/job.e2e.ts": `
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const workCenter = await carbon.setup.workCenter();`,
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

describe("testAreas through setup", () => {
  it("reaches the records a test or a record makes through setup", () => {
    expect(testAreas(layout, "tests/e2e/production/job.e2e.ts", read)).toEqual(
      new Set(["production", "items", "resources"])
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

describe("reachedTests", () => {
  const tests = [
    "tests/e2e/sales/order.e2e.ts",
    "tests/e2e/quality/inspection.e2e.ts"
  ];
  const run = (changed: string[]) => reachedTests(layout, changed, tests, read);

  it("leaves out a test the change does not reach", () => {
    expect(run(["apps/erp/app/modules/inventory/receipt.ts"])).toEqual({
      files: ["tests/e2e/sales/order.e2e.ts"],
      note: "modules changed: inventory"
    });
  });

  it("reaches no test for a translation the tests do not read", () => {
    expect(run(["packages/locale/locales/de/erp.po"])).toEqual({
      files: [],
      note: "modules changed: none"
    });
    expect(run(["packages/locale/locales/en/erp.po"]).files).toBeUndefined();
  });

  it("reaches no test for a change to CI's workflows, the browser tests' own included", () => {
    expect(
      run([
        ".github/workflows/browser-tests.yml",
        ".github/workflows/check.yml"
      ])
    ).toEqual({ files: [], note: "modules changed: none" });
  });

  it("runs every test for a change in no one module", () => {
    expect(run(["packages/react/src/Button.tsx"])).toEqual({
      note: "packages/react/src/Button.tsx is in no one module, so every test runs"
    });
  });
});
