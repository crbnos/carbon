// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { EntitlementError } from "../entitlements.server";
import {
  type EarnedValueElement,
  parseEarnedValueBaseline
} from "./loaders.server";
import { budgetNotices, budgetOverrunMessage } from "./models";
import {
  buildAcwpExport,
  checkBudgetAvailability,
  computeProjectEarnedValue
} from "./service.server";

// This file runs in the Community edition, where no company has the feature.
// Neither handle can answer, so a read fails the test. With the feature:
// tests/integration/projects/project-control-budget.ee.test.ts.
describe("without Government Contracting", () => {
  const unused = {} as never;

  it("a company that lost the feature still saves its charges", async () => {
    expect(
      await checkBudgetAvailability(unused, unused, {
        companyId: "c1",
        source: "purchase",
        charges: [{ projectId: "p1", projectElementId: "e1", amount: 1500 }]
      })
    ).toEqual({ status: "ok", overruns: [] });
  });

  it("the actual cost export is refused", async () => {
    await expect(
      buildAcwpExport(unused, unused, {
        companyId: "c1",
        accountingPeriodId: "ap1"
      })
    ).rejects.toBeInstanceOf(EntitlementError);
  });
});

describe("budgetOverrunMessage", () => {
  it("names the element, its budget and the amount over", () => {
    expect(
      budgetOverrunMessage(
        {
          overruns: [
            {
              projectId: "p1",
              projectName: "Star Tracker",
              elementId: "wbs-1",
              readableId: "1",
              elementName: "Optics",
              budget: 10000,
              projected: 10500,
              overBy: 500,
              budgetControl: "Block",
              ownerId: null
            }
          ]
        },
        (n) => n.toString()
      )
    ).toBe("1 Optics goes over its budget of 10000 by 500.");
  });
});

describe("budgetNotices", () => {
  const overrun = {
    projectName: "Star Tracker",
    elementId: "wbs-1",
    readableId: "ST-1",
    elementName: "Optics",
    budget: 10000,
    projected: 10500,
    overBy: 500
  };

  it("sends one notice per Block project with an owner, never for Warn", () => {
    const notices = budgetNotices(
      {
        overruns: [
          {
            ...overrun,
            projectId: "p1",
            budgetControl: "Block",
            ownerId: "manager-1"
          },
          {
            ...overrun,
            projectId: "p2",
            budgetControl: "Warn",
            ownerId: "manager-2"
          },
          {
            ...overrun,
            projectId: "p3",
            budgetControl: "Block",
            ownerId: null
          }
        ]
      },
      (n) => n.toString()
    );

    expect(notices).toEqual([
      {
        projectId: "p1",
        ownerId: "manager-1",
        title: "Budget exceeded on Star Tracker",
        body: "ST-1 Optics goes over its budget of 10000 by 500."
      }
    ]);
  });
});

describe("computeProjectEarnedValue", () => {
  const element = (
    id: string,
    parentId: string | null,
    fields: Partial<EarnedValueElement> = {}
  ): EarnedValueElement => ({
    id,
    parentId,
    readableId: id.toUpperCase(),
    name: `Element ${id}`,
    isChargeable: true,
    isControlAccount: false,
    controlAccountManagerId: null,
    earnedValueTechnique: null,
    earnedValuePercent: null,
    apportionedToElementId: null,
    apportionedFactor: null,
    stateGroup: "Unstarted",
    ...fields
  });

  const project = (baseline: boolean) => ({
    projectId: "p1",
    elements: [
      element("ca", null, { isControlAccount: true, isChargeable: false }),
      element("wp", "ca", {
        earnedValueTechnique: "50/50",
        stateGroup: "Started"
      }),
      element("wp-task", "wp"),
      element("qa", "ca", {
        earnedValueTechnique: "Apportioned",
        apportionedToElementId: "wp",
        apportionedFactor: 0.1
      }),
      element("orphan", null, { earnedValueTechnique: "0/100" })
    ],
    baseline: baseline
      ? parseEarnedValueBaseline("pb1", {
          elements: [
            { id: "ca", parentId: null, budget: null },
            { id: "wp", parentId: "ca", budget: 10000 },
            { id: "wp-task", parentId: "wp", budget: null },
            { id: "qa", parentId: "ca", budget: 1000 }
          ],
          schedule: [
            { id: "wp", startDate: "2026-10-01", targetDate: "2026-12-31" },
            { id: "qa", startDate: "2026-10-01", targetDate: "2026-12-31" }
          ]
        })
      : null
  });

  const totals = (direct: number, burden: number, hours: number) => ({
    hours,
    byElement: {
      Labor: direct,
      Material: 0,
      Subcontract: 0,
      "Other Direct": 0,
      Overhead: burden,
      "G&A": 0
    },
    direct,
    burden
  });

  it("earns half of a started 50/50 work package and apportions from it", () => {
    const result = computeProjectEarnedValue(
      project(true),
      new Map([
        ["wp", totals(3000, 600, 30)],
        ["wp-task", totals(1000, 200, 10)]
      ]),
      "2026-10-31"
    );

    const wp = result.workPackages.find((p) => p.projectElementId === "wp");
    const qa = result.workPackages.find((p) => p.projectElementId === "qa");
    // Spec criterion "Earned value": BAC 10,000.00, started → BCWP 5,000.00.
    expect(wp).toMatchObject({
      controlAccountId: "ca",
      bac: 10000,
      bcws: 5000,
      bcwp: 5000,
      // ACWP is the direct cost of the subtree; burden stays out (C3).
      acwp: 4000,
      acwpHours: 40,
      baselineId: "pb1"
    });
    expect(wp?.acwpByElement.Overhead).toBe(800);
    expect(qa?.bcwp).toBe(500);
    // An element with a technique but no control account above it is not a
    // work package.
    expect(result.workPackages.map((p) => p.projectElementId)).toEqual([
      "wp",
      "qa"
    ]);
    expect(result.controlAccounts).toHaveLength(1);
    expect(result.controlAccounts[0]).toMatchObject({
      controlAccountId: "ca",
      readableId: "CA",
      bac: 11000,
      bcwp: 5500,
      acwp: 4000
    });
  });

  it("asks for a baseline when the project has work packages and none", () => {
    const result = computeProjectEarnedValue(
      project(false),
      undefined,
      "2026-10-31"
    );
    expect(result).toEqual({
      workPackages: [],
      controlAccounts: [],
      warnings: ["Take a baseline first"]
    });
  });
});
