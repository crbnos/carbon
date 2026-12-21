// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { noParentImport } from "./no-parent-import";

const scan = (
  contents: string,
  file = "apps/erp/app/modules/sales/ui/SalesOrder/SalesOrderForm.tsx"
) => noParentImport.scan(file, contents);

describe("no-parent-import", () => {
  it("no-parent-import flags a ../ import, export and dynamic import, naming the alias to use", () => {
    const found = scan(`import { a } from "../../sales.models";
export { b } from "../Quote/QuoteForm";
const c = await import("../../sales.server");`);
    expect(found.map(({ line }) => line)).toEqual([1, 2, 3]);
    expect(found[0]?.message).toContain('"~/modules/sales/sales.models"');
    expect(
      scan(
        `import { d } from "../utils/traveler";`,
        "apps/mes/app/services/traveler.server.ts"
      )[0]?.message
    ).toContain('"#/utils/traveler"');
  });

  it("passes an alias, a sibling import and a path that leaves the app", () => {
    expect(
      scan(`import { a } from "~/modules/sales/sales.models";
import { b } from "./SalesOrderLines";
import { c } from "../../../../../../scripts/lib/program";`)
    ).toEqual([]);
  });
});
