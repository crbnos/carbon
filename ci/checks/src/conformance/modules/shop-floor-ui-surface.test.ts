// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { shopFloorUiSurface } from "./shop-floor-ui-surface";

const uiIndex = "packages/shop-floor/src/ui/index.ts";
const inspectionIndex = "packages/shop-floor/src/ui/inspection/index.ts";
const rootIndex = "packages/shop-floor/src/index.ts";

const find = (
  apps: Record<string, string>,
  indexes: Record<string, string> = {}
) =>
  shopFloorUiSurface
    .find({
      apps: Object.entries(apps).map(([file, contents]) => ({
        file,
        contents
      })),
      shopFloor: {
        entryPoints: [".", "./ui"],
        indexes: Object.entries(indexes).map(([file, contents]) => ({
          file,
          contents
        }))
      }
    })
    .map((v) => v.snippet);

describe("shopFloorUiSurface", () => {
  it("shop-floor-ui-surface flags an app import past the package's entry points", () => {
    expect(
      find({
        "apps/mes/app/components/JobOperation/JobOperation.tsx":
          'import { StepRow } from "@carbon/shop-floor/src/ui/StepRow";\n',
        "apps/erp/app/modules/items/ui/MethodEditor/ShopFloorPreview.tsx":
          'import { OperatorScreen } from "../../../../../../../packages/shop-floor/src/ui/OperatorScreen";\nconst lazy = () => import("@carbon/shop-floor/ui/assembly");\n'
      })
    ).toEqual([
      "@carbon/shop-floor/src/ui/StepRow",
      "../../../../../../../packages/shop-floor/src/ui/OperatorScreen",
      "@carbon/shop-floor/ui/assembly"
    ]);
  });

  it("accepts imports through the entry points package.json declares", () => {
    expect(
      find({
        "apps/mes/app/components/AssemblyView.tsx":
          'import { AssemblyRun } from "@carbon/shop-floor/ui";\nimport { issuedForUnit } from "@carbon/shop-floor";\nimport type { InspectionLot } from \'@carbon/shop-floor/ui\';\n'
      })
    ).toEqual([]);
  });

  it("shop-floor-ui-surface flags a layout part the ui entry exports", () => {
    expect(
      find(
        {},
        {
          [uiIndex]:
            'export { JobOperationRun } from "./JobOperationRun";\nexport {\n  OperatorScreen,\n  OPERATOR_SCREEN_CONTAINER\n} from "./OperatorScreen";\nexport { StepRow as Step, type StepRowProps } from "./StepRow";\n'
        }
      )
    ).toEqual(["OperatorScreen", "Step"]);
  });

  it("flags export * of a component file and a value an index declares", () => {
    expect(
      find(
        {},
        {
          [uiIndex]:
            'export * from "./inspection";\nexport * from "./OperatorScreen";\nexport const Dock = () => null;\n',
          [inspectionIndex]:
            'export { InspectionRun } from "./InspectionRun";\nexport function InspectionLotHeader() {}\n'
        }
      )
    ).toEqual([
      'export * from "./OperatorScreen"',
      "Dock",
      "InspectionLotHeader"
    ]);
  });

  it("flags the root entry re-exporting a component", () => {
    expect(
      find(
        {},
        {
          [rootIndex]:
            'export { measurementInRange } from "./measurement";\nexport { StepRow } from "./ui/StepRow";\n'
        }
      )
    ).toEqual(['from "./ui/StepRow"']);
  });

  it("accepts types of any name, a folder index, and the listed values", () => {
    expect(
      find(
        {},
        {
          [uiIndex]:
            'export * from "./inspection";\nexport type * from "./types";\nexport type { StepRowProps, OperatorScreenTab } from "./StepRow";\nexport { ScreenHeaderTimer, joinDetails } from "./ScreenHeader";\n',
          [inspectionIndex]:
            'export { InspectionRun } from "./InspectionRun";\n',
          [rootIndex]:
            'export { measurementInRange } from "./measurement";\nexport type * from "./types";\n'
        }
      )
    ).toEqual([]);
  });
});
