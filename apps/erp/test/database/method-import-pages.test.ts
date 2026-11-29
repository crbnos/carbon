// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database; skipped without one. A method import
// writes a parent's method only with Edit on the page of the parent's type.

import type { PageGate } from "@carbon/database/access";
import { describe, expect } from "vitest";
import { importMethods } from "~/modules/shared/shared.service";
import { databaseTest } from "./fixtures/local-database";
import { methodImportFixture } from "./fixtures/method-import";

describe("importing a method", () => {
  for (const [parentId, page, refused] of [
    ["TOOL-1", "parts.parts", true],
    ["TOOL-1", "parts.tools", false],
    ["ASSY", "parts.tools", true],
    ["ASSY", "parts.parts", false]
  ] as const) {
    databaseTest(`of ${parentId} with Edit on ${page} alone is ${refused ? "refused" : "written"}`, async () => {
      const f = await methodImportFixture();
      try {
        const summary = {
          inserted: 0,
          updated: 0,
          errors: [] as { row: number; reason: string }[],
          skipped: [] as { row: number; reason: string }[]
        };
        await importMethods(f.db, {
          table: "bom",
          mappedRecords: [{ parentId, componentId: "COMP-2", quantity: "1" }],
          companyId: f.companyId,
          userId: "system",
          summary,
          can: (gate: PageGate) =>
            Object.keys(gate).every((needed) => needed === page)
        });

        const lines = await f.db
          .selectFrom("methodMaterial")
          .select("itemId")
          .where("companyId", "=", f.companyId)
          .execute();
        expect({ errors: summary.errors.length, lines }).toEqual(
          refused
            ? { errors: 1, lines: [] }
            : { errors: 0, lines: [{ itemId: f.itemId("COMP-2") }] }
        );
      } finally {
        await f.cleanup();
      }
    });
  }
});
