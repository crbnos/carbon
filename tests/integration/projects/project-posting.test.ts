// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createBillingCompany } from "@tests/helpers/project-billing";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  assertChargeable,
  buildContractBillableItem,
  buildProjectLedgerRow,
  isUnallowableCharge,
  ProjectChargeError,
  projectExpenseRefusal,
  projectExpenseRefusalOnEveryDate,
  type ProjectPostingAsset,
  type ProjectPostingContext,
  type ProjectPostingElement,
  type ProjectPostingProject,
  resolveProjectPostingAccount,
  reverseBillableItem
} from "~/modules/projects/projects.service";

const defaults = {
  projectExpenseAccount: "acct-expense",
  projectWorkInProgressAccount: "acct-wip"
};

function project(
  overrides: Partial<ProjectPostingProject> = {}
): ProjectPostingProject {
  return {
    id: "prj-1",
    identifier: "ST",
    status: "Released",
    costTreatment: "Expense",
    costAccountId: null,
    fixedAssetId: null,
    restrictCharging: false,
    memberIds: [],
    ...overrides
  };
}

function element(
  overrides: Partial<ProjectPostingElement> = {}
): ProjectPostingElement {
  return {
    id: "el-1",
    readableId: "ST-1",
    parentId: null,
    isChargeable: true,
    stateGroup: "Started",
    costTreatment: null,
    costTreatmentEffectiveFrom: null,
    costAccountId: null,
    isFinalAsset: false,
    fixedAssetId: null,
    isUnallowable: false,
    ...overrides
  };
}

function context(
  overrides: Partial<ProjectPostingContext> = {}
): ProjectPostingContext {
  return {
    project: project(),
    element: null,
    ancestors: [],
    defaults,
    assets: new Map(),
    accountAllowability: {},
    ...overrides
  };
}

describe("resolveProjectPostingAccount", () => {
  test("posts an Expense project with no element to Project Expense", () => {
    expect(resolveProjectPostingAccount(context(), "2026-03-01")).toEqual({
      treatment: "Expense",
      accountId: "acct-expense",
      fixedAssetId: null,
      postCapitalization: false
    });
  });

  test("posts a Contract project to Project Work in Progress", () => {
    const ctx = context({ project: project({ costTreatment: "Contract" }) });
    expect(resolveProjectPostingAccount(ctx, "2026-03-01")).toEqual({
      treatment: "Contract",
      accountId: "acct-wip",
      fixedAssetId: null,
      postCapitalization: false
    });
  });

  test("posts a Statistical project to no project account", () => {
    const ctx = context({ project: project({ costTreatment: "Statistical" }) });
    expect(resolveProjectPostingAccount(ctx, "2026-03-01")).toEqual({
      treatment: "Statistical",
      accountId: null,
      fixedAssetId: null,
      postCapitalization: false
    });
  });

  test("applies an ancestor override only from its effective date", () => {
    const parent = element({
      id: "el-parent",
      costTreatment: "Contract",
      costTreatmentEffectiveFrom: "2026-03-01"
    });
    const ctx = context({
      element: element({ parentId: "el-parent" }),
      ancestors: [parent]
    });
    expect(resolveProjectPostingAccount(ctx, "2026-02-28").treatment).toBe(
      "Expense"
    );
    expect(resolveProjectPostingAccount(ctx, "2026-03-01")).toEqual({
      treatment: "Contract",
      accountId: "acct-wip",
      fixedAssetId: null,
      postCapitalization: false
    });
  });

  test("uses an explicit account on the element over the defaults", () => {
    const ctx = context({
      element: element({
        costTreatment: "Expense",
        costAccountId: "acct-explicit"
      })
    });
    expect(resolveProjectPostingAccount(ctx, "2026-03-01").accountId).toBe(
      "acct-explicit"
    );
  });

  test("refuses when the default account is not set", () => {
    const ctx = context({
      defaults: { ...defaults, projectExpenseAccount: null }
    });
    expect(() => resolveProjectPostingAccount(ctx, "2026-03-01")).toThrow(
      ProjectChargeError
    );
    expect(() => resolveProjectPostingAccount(ctx, "2026-03-01")).toThrow(
      /Set Project Expense in Account Defaults/
    );
  });
});

describe("resolveProjectPostingAccount: Capitalize", () => {
  function assets(...list: ProjectPostingAsset[]) {
    return new Map(list.map((asset) => [asset.id, asset]));
  }
  const projectAsset: ProjectPostingAsset = {
    id: "fa-project",
    status: "Under Construction",
    classAssetAccountId: "acct-cip"
  };

  test("posts a project with no final-asset elements to the project asset's CIP account", () => {
    const ctx = context({
      project: project({
        costTreatment: "Capitalize",
        fixedAssetId: "fa-project"
      }),
      element: element(),
      assets: assets(projectAsset)
    });
    expect(resolveProjectPostingAccount(ctx, "2026-03-01")).toEqual({
      treatment: "Capitalize",
      accountId: "acct-cip",
      fixedAssetId: "fa-project",
      postCapitalization: false
    });
  });

  test("posts an element under a final-asset branch to that branch's asset", () => {
    const branch = element({
      id: "el-branch",
      isFinalAsset: true,
      fixedAssetId: "fa-branch"
    });
    const ctx = context({
      project: project({
        costTreatment: "Capitalize",
        fixedAssetId: "fa-project"
      }),
      element: element({ parentId: "el-branch" }),
      ancestors: [branch],
      assets: assets(projectAsset, {
        id: "fa-branch",
        status: "Under Construction",
        classAssetAccountId: "acct-cip-branch"
      })
    });
    expect(resolveProjectPostingAccount(ctx, "2026-03-01")).toEqual({
      treatment: "Capitalize",
      accountId: "acct-cip-branch",
      fixedAssetId: "fa-branch",
      postCapitalization: false
    });
  });

  test("posts a late cost on an Active branch asset to its class asset account", () => {
    const ctx = context({
      project: project({ costTreatment: "Capitalize" }),
      element: element({ isFinalAsset: true, fixedAssetId: "fa-branch" }),
      assets: assets({
        id: "fa-branch",
        status: "Active",
        classAssetAccountId: "acct-machinery"
      })
    });
    expect(resolveProjectPostingAccount(ctx, "2026-03-01")).toEqual({
      treatment: "Capitalize",
      accountId: "acct-machinery",
      fixedAssetId: "fa-branch",
      postCapitalization: true
    });
  });

  test("refuses a Capitalize project with no asset", () => {
    const ctx = context({ project: project({ costTreatment: "Capitalize" }) });
    expect(() => resolveProjectPostingAccount(ctx, "2026-03-01")).toThrow(
      "This capital project has no asset under construction. Release the project first."
    );
  });
});

// The element page shows this refusal on Charge cost, word for word.
const capitalProjectRefusal =
  "An expense entry cannot charge a capital project. Use a charge or a purchase invoice.";

describe("projectExpenseRefusal", () => {
  test.each(["Statistical", "Expense", "Contract"] as const)(
    "lets an expense entry charge a %s project",
    (costTreatment) => {
      const ctx = context({ project: project({ costTreatment }) });
      expect(projectExpenseRefusal(ctx, "2026-03-01")).toBeNull();
    }
  );

  test("refuses an expense entry on a Capitalize project", () => {
    const ctx = context({
      project: project({ costTreatment: "Capitalize" }),
      element: element()
    });
    expect(projectExpenseRefusal(ctx, "2026-03-01")).toBe(
      capitalProjectRefusal
    );
  });

  test("refuses only on and after the date an ancestor's Capitalize takes effect", () => {
    const parent = element({
      id: "el-parent",
      costTreatment: "Capitalize",
      costTreatmentEffectiveFrom: "2026-03-01"
    });
    const ctx = context({
      element: element({ parentId: "el-parent" }),
      ancestors: [parent]
    });
    expect(projectExpenseRefusal(ctx, "2026-02-28")).toBeNull();
    expect(projectExpenseRefusal(ctx, "2026-03-01")).toBe(
      capitalProjectRefusal
    );
  });

  test("lets an element that expenses its own cost charge a Capitalize project", () => {
    const ctx = context({
      project: project({ costTreatment: "Capitalize" }),
      element: element({ costTreatment: "Expense" })
    });
    expect(projectExpenseRefusal(ctx, "2026-03-01")).toBeNull();
  });
});

describe("projectExpenseRefusalOnEveryDate", () => {
  test("refuses a Capitalize project, and an undated Capitalize override under an Expense project", () => {
    expect(
      projectExpenseRefusalOnEveryDate(
        context({
          project: project({ costTreatment: "Capitalize" }),
          element: element()
        })
      )
    ).toBe(capitalProjectRefusal);
    expect(
      projectExpenseRefusalOnEveryDate(
        context({ element: element({ costTreatment: "Capitalize" }) })
      )
    ).toBe(capitalProjectRefusal);
  });

  test("refuses a dated Capitalize override over a Capitalize project", () => {
    const ctx = context({
      project: project({ costTreatment: "Capitalize" }),
      element: element({
        costTreatment: "Capitalize",
        costTreatmentEffectiveFrom: "2026-03-01"
      })
    });
    expect(projectExpenseRefusalOnEveryDate(ctx)).toBe(capitalProjectRefusal);
  });

  test("lets a dated Capitalize override through: the dates before it post", () => {
    const ctx = context({
      element: element({
        costTreatment: "Capitalize",
        costTreatmentEffectiveFrom: "2026-03-01"
      })
    });
    expect(projectExpenseRefusalOnEveryDate(ctx)).toBeNull();
  });

  test("lets a window an ancestor's dated Expense opens under a Capitalize project through", () => {
    const parent = element({
      id: "el-parent",
      costTreatment: "Expense",
      costTreatmentEffectiveFrom: "2026-01-01"
    });
    const ctx = context({
      project: project({ costTreatment: "Capitalize" }),
      element: element({
        parentId: "el-parent",
        costTreatment: "Capitalize",
        costTreatmentEffectiveFrom: "2026-03-01"
      }),
      ancestors: [parent]
    });
    expect(projectExpenseRefusal(ctx, "2025-12-31")).toBe(
      capitalProjectRefusal
    );
    expect(projectExpenseRefusal(ctx, "2026-03-01")).toBe(
      capitalProjectRefusal
    );
    expect(projectExpenseRefusalOnEveryDate(ctx)).toBeNull();
  });
});

describe("assertChargeable", () => {
  test("refuses a new charge on a Draft project, a Backlog element and a non-chargeable element", () => {
    expect(() =>
      assertChargeable(
        context({ project: project({ status: "Draft" }) }),
        "new"
      )
    ).toThrow(ProjectChargeError);
    expect(() =>
      assertChargeable(
        context({ element: element({ stateGroup: "Backlog" }) }),
        "new"
      )
    ).toThrow(ProjectChargeError);
    expect(() =>
      assertChargeable(
        context({ element: element({ isChargeable: false }) }),
        "new"
      )
    ).toThrow(ProjectChargeError);
    expect(() =>
      assertChargeable(context({ element: element() }), "new")
    ).not.toThrow();
  });

  test("accepts a commitment on a Completed element of an On Hold project, and refuses a Cancelled element", () => {
    expect(() =>
      assertChargeable(
        context({
          project: project({ status: "On Hold" }),
          element: element({ stateGroup: "Completed" })
        }),
        "commitment"
      )
    ).not.toThrow();
    expect(() =>
      assertChargeable(
        context({
          project: project({ status: "On Hold" }),
          element: element({ stateGroup: "Cancelled" })
        }),
        "commitment"
      )
    ).toThrow(ProjectChargeError);
  });

  test("names the project in the refusal", () => {
    expect(() =>
      assertChargeable(
        context({ project: project({ status: "Closed" }) }),
        "commitment"
      )
    ).toThrow(/Project ST is Closed/);
  });

  test("refuses a non-member's time on a project that restricts charging", () => {
    const ctx = context({
      project: project({ restrictCharging: true, memberIds: ["user-a"] })
    });
    expect(() => assertChargeable(ctx, "new", "user-b")).toThrow(
      /ST accepts time only from its members/
    );
  });

  test("accepts a member's time, and any charge with no employee", () => {
    const ctx = context({
      project: project({ restrictCharging: true, memberIds: ["user-a"] })
    });
    expect(() => assertChargeable(ctx, "new", "user-a")).not.toThrow();
    expect(() => assertChargeable(ctx, "new")).not.toThrow();
    expect(() => assertChargeable(ctx, "commitment")).not.toThrow();
  });
});

describe("isUnallowableCharge", () => {
  test("flags an element under an unallowable parent", () => {
    const parent = element({ id: "el-parent", isUnallowable: true });
    const ctx = context({
      element: element({ parentId: "el-parent" }),
      ancestors: [parent],
      accountAllowability: { "acct-expense": "Allowable" }
    });
    expect(isUnallowableCharge(ctx, "acct-expense")).toBe(true);
  });

  test("flags an Expressly Unallowable account", () => {
    const ctx = context({
      element: element(),
      accountAllowability: { "acct-expense": "Expressly Unallowable" }
    });
    expect(isUnallowableCharge(ctx, "acct-expense")).toBe(true);
  });

  test("allows an Allowable account with no flagged element", () => {
    const ctx = context({
      element: element(),
      ancestors: [element({ id: "el-parent" })],
      accountAllowability: { "acct-expense": "Allowable" }
    });
    expect(isUnallowableCharge(ctx, "acct-expense")).toBe(false);
    expect(isUnallowableCharge(ctx, null)).toBe(false);
  });
});

describe("buildProjectLedgerRow", () => {
  test("rounds the amount and fills the optional columns with null", () => {
    const row = buildProjectLedgerRow({
      companyId: "co-1",
      projectId: "prj-1",
      projectElementId: null,
      postingDate: "2026-03-01",
      costType: "Labor",
      documentType: "Timesheet",
      documentId: "tse-1",
      quantity: 6,
      amount: 510.0000049,
      unallowable: false,
      createdBy: "user-1"
    });
    expect(row.amount).toBe(510);
    expect(row.journalLineId).toBeNull();
    expect(row.reversalOfId).toBeNull();
  });
});

describe("billable items", () => {
  const billed = {
    id: "pbi-1",
    companyId: "co-1",
    projectId: "prj-1",
    projectElementId: "el-1",
    projectLedgerId: "pjl-1",
    customerContractLineId: null,
    itemId: null,
    description: "Labor",
    quantity: 2,
    unitPrice: 95,
    amount: 190,
    status: "Unbilled" as const,
    createdBy: "user-1"
  };

  test("writes off an Unbilled item when its charge is reversed", () => {
    expect(reverseBillableItem(billed)).toEqual({
      update: { status: "Written Off", statusReason: "Reversed" }
    });
  });

  test("credits a Billed item with a negative Unbilled copy", () => {
    const { insert, update } = reverseBillableItem(
      { ...billed, status: "Billed" },
      { projectLedgerId: "pjl-2", createdBy: "user-2" }
    );
    expect(update).toBeUndefined();
    expect(insert).toMatchObject({
      projectLedgerId: "pjl-2",
      quantity: -2,
      unitPrice: 95,
      amount: -190,
      status: "Unbilled",
      reversalOfId: "pbi-1",
      createdBy: "user-2"
    });
  });
});

describe("contract billable items", () => {
  const ledgerRow = {
    id: "pl-1",
    companyId: "co-1",
    projectId: "prj-1",
    projectElementId: "el-1",
    postingDate: "2026-02-10",
    costType: "Labor" as const,
    quantity: 6,
    amount: 600,
    itemId: null,
    employeeId: null,
    laborCategoryId: "lc-eng-2",
    unallowable: false
  };
  const categoryRates = [
    { laborCategoryId: "lc-eng-2", billRate: 150, effectiveFrom: "2026-01-01" }
  ];

  test("returns null for a Cost Plus line: the commercial generator prices it", () => {
    expect(
      buildContractBillableItem({
        ledgerRow,
        line: {
          id: "line-1",
          billingMethod: "Cost Plus",
          materialHandlingPercent: null
        },
        contractRates: [],
        categoryRates,
        description: "Labor",
        createdBy: "user-1"
      })
    ).toBeNull();
  });

  test("prices 6 h of Engineer II at 150.00 on a Time & Materials line", () => {
    expect(
      buildContractBillableItem({
        ledgerRow,
        line: {
          id: "line-1",
          billingMethod: "Time & Materials",
          materialHandlingPercent: 0.1
        },
        contractRates: [],
        categoryRates,
        description: "Labor",
        createdBy: "user-1"
      })
    ).toMatchObject({
      customerContractLineId: "line-1",
      projectLedgerId: "pl-1",
      quantity: 6,
      unitPrice: 150,
      amount: 900,
      status: "Unbilled",
      statusReason: null,
      reversalOfId: null
    });
  });
});

test("posting under a live Time & Materials line writes its billable items", async ({
  db
}) => {
  const company = await createBillingCompany(db);
  const project = await company.addProject("p101", "P101");
  await company.addContract({
    key: "tm",
    projectId: project.projectId,
    projectElementId: project.rootId,
    materialHandlingPercent: 0.1
  });

  await company.post([
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Labor",
      quantity: 6,
      amount: 600,
      laborCategoryId: company.laborCategoryId
    },
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Material",
      quantity: 4,
      amount: 200
    },
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Overhead",
      amount: 75
    }
  ]);

  const items = await company.items(project.projectId);
  expect(items.map((item) => [Number(item.amount), item.status])).toEqual([
    [900, "Unbilled"],
    [220, "Unbilled"]
  ]);
  expect(Number(items[0]!.quantity)).toBe(6);
  expect(Number(items[0]!.unitPrice)).toBe(150);
});

test("a timesheet correction writes off its Unbilled contract item", async ({
  db
}) => {
  const company = await createBillingCompany(db);
  const project = await company.addProject("p102", "P102");
  await company.addContract({
    key: "tm",
    projectId: project.projectId,
    projectElementId: project.rootId
  });

  const [labor] = await company.post([
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Labor",
      quantity: 6,
      amount: 600,
      laborCategoryId: company.laborCategoryId,
      documentType: "Timesheet"
    }
  ]);
  await company.post([
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Labor",
      quantity: -6,
      amount: -600,
      laborCategoryId: company.laborCategoryId,
      reversalOfId: labor!.id,
      documentType: "Timesheet"
    }
  ]);

  const items = await company.items(project.projectId);
  expect(items).toHaveLength(1);
  expect(items[0]!.status).toBe("Written Off");
  expect(items[0]!.statusReason).toBe("Reversed");
});
