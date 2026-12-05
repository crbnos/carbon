// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";

import { expectRefusal } from "@carbon/testing/result";
import { employee, testContext } from "@tests/helpers/test-context";
import { insertModelUpload } from "~/modules/items/items.server";
import { createJiraIssue, importCsvFile } from "~/modules/shared/shared.server";
import { createWorkflow } from "~/modules/workflows/workflows.server";

type Held = Parameters<typeof employee>[0];

// Each of these refuses before it reads or writes anything.
const as = (held: Held) => testContext({ actor: employee(held) });

describe("uploading a model", () => {
  const upload = {
    modelId: "model-1",
    name: "bracket.step",
    size: 1024
  };
  const ctx = as({ parts: ["create", "update"] });

  it("refuses a path under another company's prefix", async () => {
    const result = await insertModelUpload(ctx, {
      ...upload,
      path: "company-2/models/model-1.step"
    });
    expect(expectRefusal(result)).toMatchObject({
      category: "validation",
      message: "Invalid model path"
    });
  });

  it("refuses a path that climbs out of the company's prefix", async () => {
    const result = await insertModelUpload(ctx, {
      ...upload,
      path: "company-1/../company-2/models/model-1.step"
    });
    expect(expectRefusal(result)).toMatchObject({ category: "validation" });
  });
});

describe("importing a CSV file", () => {
  const stockImport = {
    table: "inventoryQuantity" as const,
    filePath: "company-1/imports/stock.csv",
    columnMappings: {}
  };

  // Edit on Inventory → Quantities, as the single-record adjustment needs.
  it("needs Edit on Quantities to post stock: Create is refused", async () => {
    const result = await importCsvFile(
      as({ inventory: ["view", "create"] }),
      stockImport
    );
    expect(expectRefusal(result)).toMatchObject({ category: "forbidden" });
  });

  it("needs the table's own module", async () => {
    const result = await importCsvFile(as({ sales: ["update"] }), {
      ...stockImport,
      table: "part"
    });
    expect(expectRefusal(result)).toMatchObject({ category: "forbidden" });
  });

  it("refuses a file whose required fields are not mapped", async () => {
    // The mapping form posts an unmapped field as an empty choice.
    const result = await importCsvFile(as({ parts: ["update"] }), {
      ...stockImport,
      table: "part",
      columnMappings: { id: "", readableId: "Part Number", name: "Name" }
    });
    expect(expectRefusal(result).category).toBe("validation");
    expect(expectRefusal(result).message).toContain("ID is required");
  });

  // A moved table still imports for the page that keeps writing it; reaching
  // the mapping check means the gate admitted the caller.
  it.each([
    ["storageType", "parts"],
    ["itemPostingGroup", "accounting"]
  ] as const)(
    "imports %s with Edit on %s, which keeps writing it",
    async (table, module) => {
      const result = await importCsvFile(as({ [module]: ["update"] }), {
        ...stockImport,
        table
      });
      expect(expectRefusal(result).category).toBe("validation");
    }
  );

  it.each(["storageType", "itemPostingGroup"] as const)(
    "refuses %s to a caller without its pages",
    async (table) => {
      const result = await importCsvFile(as({ sales: ["update"] }), {
        ...stockImport,
        table
      });
      expect(expectRefusal(result)).toMatchObject({ category: "forbidden" });
    }
  );
});

describe("creating a Jira issue for an action task", () => {
  const task = {
    actionId: "task-1",
    projectKey: "ENG",
    issueTypeId: "10001",
    title: "Replace the bracket"
  };

  it("needs parts, not quality, for a change notice's task", async () => {
    const result = await createJiraIssue(as({ quality: ["update"] }), {
      ...task,
      entityType: "changeOrderActionTask"
    });
    expect(expectRefusal(result)).toMatchObject({ category: "forbidden" });
  });

  it("needs quality, not parts, for an issue's task", async () => {
    const result = await createJiraIssue(as({ parts: ["update"] }), {
      ...task,
      entityType: "nonConformanceActionTask"
    });
    expect(expectRefusal(result)).toMatchObject({ category: "forbidden" });
  });
});

describe("creating a workflow", () => {
  it("is refused when the company's plan has no workflows", async () => {
    const ctx = as({ workflows: ["create"] });
    const result = await createWorkflow(ctx, { name: "Notify on release" });
    expect(expectRefusal(result)).toMatchObject({ category: "entitlement" });
  });
});
