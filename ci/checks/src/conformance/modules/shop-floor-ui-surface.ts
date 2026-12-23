// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCheck, type Violation } from "../../check";
import { lineOf } from "../../sources/text";
import { loadTypescriptFiles } from "../../sources/typescript";

// The MES and the ERP's shop floor preview mount the same operator screens
// from @carbon/shop-floor/ui. Before the package drew each screen whole, each
// app composed the package's layout parts (header, dock, steps) its own way,
// and the preview drifted from what operators saw. Now a host mounts
// `JobOperationRun`, `AssemblyRun` or `InspectionRun` and passes data,
// callbacks and slots. Two ways back to drift are closed here: an app that
// imports a file of the package past its entry points, and an entry point that
// exports a layout part again. Types are free to export: a type draws nothing.
export const shopFloorUiSurface = defineCheck({
  id: "shop-floor-ui-surface",
  description:
    "The ERP and MES import @carbon/shop-floor only through its package.json entry points, and @carbon/shop-floor/ui exports only the screens, their providers and the slot-sized pieces its list names.",
  provenance: {
    deprecates:
      "an app composing the operator screen from the package's layout parts",
    replacedBy:
      "JobOperationRun, AssemblyRun and InspectionRun, with the host's data, callbacks and slots",
    since: "2026-12-18",
    guards: {
      rule: "packages/shop-floor/AGENTS.md",
      reason:
        "A layout part an app can import is a second layout: the ERP preview stops showing what the MES operator sees, and nothing fails"
    }
  },
  reads: {
    apps: (root) => loadTypescriptFiles(root, ["apps/erp/app", "apps/mes/app"]),
    shopFloor: (root) => {
      const manifest = join(root, "packages/shop-floor/package.json");
      const exports: Record<string, unknown> = existsSync(manifest)
        ? (JSON.parse(readFileSync(manifest, "utf8")).exports ?? {})
        : {};
      return {
        entryPoints: Object.keys(exports),
        // The root entry and the ui entry with its folders' index files.
        indexes: loadTypescriptFiles(root, ["packages/shop-floor/src"]).filter(
          ({ file }) =>
            file === "packages/shop-floor/src/index.ts" ||
            /^packages\/shop-floor\/src\/ui\/(?:[^/]+\/)?index\.ts$/.test(file)
        )
      };
    }
  },
  rule() {
    // The values @carbon/shop-floor/ui may export. A new one is a screen, its
    // provider, or a piece a host draws inside a slot; never a layout part.
    const allowed = new Set([
      // The screens and their providers.
      "AssemblyRun",
      "InspectionRun",
      "InspectionScreenProvider",
      "JobOperationRun",
      "useInspectionLotState",
      // The ERP's device frame.
      "OPERATOR_SCREEN_CONTAINER",
      // Slot-sized pieces.
      "AssemblyStepDone",
      "AssemblyStepPrimary",
      "CompletePassedButton",
      // The correction a step result calls for: the MES prompt and the ERP
      // preview's sample prompt draw it inside their own dialogs.
      "CorrectionSummary",
      "MentionCard",
      "MentionCardActions",
      "MentionCardFigures",
      "MentionCardHint",
      "MentionCardLoading",
      "MentionCardNote",
      "PassFailButtons",
      "ProcedureStepTypeIcon",
      "StepMedia",
      "useEventTotals",
      "useMeasurementLimits",
      // The header family, also the chrome of the MES's other work screens.
      "completeButtonClass",
      "joinDetails",
      "ScreenAppBar",
      "ScreenAppBarBack",
      "ScreenBottomBar",
      "ScreenHeader",
      "ScreenHeaderAction",
      "ScreenHeaderBack",
      "ScreenHeaderClock",
      "ScreenHeaderTimer"
    ]);
    const rootIndex = "packages/shop-floor/src/index.ts";
    const specifier =
      /["'`]((?:@carbon\/shop-floor|[^"'`\s]*packages\/shop-floor)(?:\/[^"'`\s]*)?)["'`]/g;
    const reExportAll = /export\s+\*\s+from\s+["']([^"']+)["']/g;
    const namedValues = /export\s+\{([^}]*)\}/g;
    const ownValue =
      /export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|enum)\s+(\w+)/g;
    const fromUi = /from\s+["']\.\/ui(?:\/[^"']*)?["']/g;

    return ({ apps, shopFloor }) => {
      const violations: Violation[] = [];
      const entryPoints = new Set(shopFloor.entryPoints);

      for (const { file, contents } of apps) {
        for (const match of contents.matchAll(specifier)) {
          const spec = match[1] ?? "";
          const subpath = spec.startsWith("@carbon/shop-floor")
            ? `.${spec.slice("@carbon/shop-floor".length)}`
            : null;
          if (subpath !== null && entryPoints.has(subpath)) continue;
          violations.push({
            file,
            line: lineOf(contents, match.index),
            snippet: spec,
            message: `"${spec}" reaches past @carbon/shop-floor's entry points (${[...entryPoints].join(", ")} in packages/shop-floor/package.json). Import from "@carbon/shop-floor" or "@carbon/shop-floor/ui"; if a screen lacks something, add a prop or slot to its *Run screen.`
          });
        }
      }

      const indexFiles = new Set(shopFloor.indexes.map((s) => s.file));
      for (const { file, contents } of shopFloor.indexes) {
        if (file === rootIndex) {
          for (const match of contents.matchAll(fromUi)) {
            violations.push({
              file,
              line: lineOf(contents, match.index),
              snippet: match[0],
              message:
                "The root entry holds the types and pure functions; the components are exported only by ./ui, through its list in shop-floor-ui-surface."
            });
          }
          continue;
        }
        const dir = file.slice(0, file.lastIndexOf("/"));
        for (const match of contents.matchAll(reExportAll)) {
          const target = `${dir}/${(match[1] ?? "").replace(/^\.\//, "")}/index.ts`;
          if (indexFiles.has(target)) continue;
          violations.push({
            file,
            line: lineOf(contents, match.index),
            snippet: match[0],
            message:
              "`export *` of a component file exports every part in it. Name the exports, or re-export a folder's index.ts (which this check also reads)."
          });
        }
        for (const match of contents.matchAll(namedValues)) {
          for (const item of (match[1] ?? "").split(",")) {
            const trimmed = item.trim();
            if (!trimmed || /^type\s/.test(trimmed)) continue;
            const name = trimmed.split(/\s+as\s+/).pop() ?? trimmed;
            if (allowed.has(name)) continue;
            violations.push({
              file,
              line: lineOf(contents, match.index),
              snippet: name,
              message: `@carbon/shop-floor/ui exports ${name}, which is not on the list in ci/checks/src/conformance/modules/shop-floor-ui-surface.ts. A layout part stays inside the package: hosts mount JobOperationRun, AssemblyRun or InspectionRun. Add a slot-sized piece to the list only if a host draws it inside a slot.`
            });
          }
        }
        for (const match of contents.matchAll(ownValue)) {
          const name = match[1] ?? "";
          if (allowed.has(name)) continue;
          violations.push({
            file,
            line: lineOf(contents, match.index),
            snippet: name,
            message: `${file} declares ${name}. An index file only re-exports, and @carbon/shop-floor/ui exports only the names on the list in shop-floor-ui-surface.`
          });
        }
      }
      return violations;
    };
  }
});
