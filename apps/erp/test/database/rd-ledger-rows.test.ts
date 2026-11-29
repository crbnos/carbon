// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL); skipped without one.

// The R&D tax report's ledger rows: funded research gives no credit, so each
// row says whether its project's contract pays for it.

import { describe } from "vitest";
import { getRdLedgerRows } from "~/modules/projects/projects.service";
import { hasLocalDatabase } from "./fixtures/database";
import {
  createBillingCompany,
  type BillingCompany
} from "./fixtures/project-billing";
import { expect, test } from "./test";

let f: BillingCompany;

/** A Direct project whose root element is a business component, with a cost
 *  of 100 posted to the element under it. Returns the project and root ids. */
async function research(
  of: BillingCompany,
  key: string,
  costObjective: "Direct" | "IR&D" = "Direct"
) {
  const project = await of.addProject(key, key.toUpperCase());
  await of.db
    .updateTable("project")
    .set({ costObjective })
    .where("id", "=", project.projectId)
    .execute();
  await of.db
    .updateTable("projectElement")
    .set({ isBusinessComponent: true, rdComponentType: "Product" })
    .where("id", "=", project.rootId)
    .execute();
  await of.post([
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Labor",
      amount: 100
    }
  ]);
  return project;
}

/** A contract with one line on the project, and its stored answer. */
async function contract(
  project: { projectId: string; rootId: string },
  key: string,
  line: {
    billingMethod: "Fixed" | "Time & Materials" | "Cost Plus";
    researchFunded: boolean | null;
  }
) {
  const { contractId } = await f.addContract({
    key,
    projectId: project.projectId,
    projectElementId: project.rootId,
    billingMethod: line.billingMethod,
    revenueMethod:
      line.billingMethod === "Fixed" ? "Percent Complete" : "Right to Invoice"
  });
  await f.db
    .updateTable("customerContract")
    .set({ researchFunded: line.researchFunded })
    .where("id", "=", contractId)
    .execute();
  return contractId;
}

const rows = (companyId = f.companyId) =>
  getRdLedgerRows(f.db, { companyId, from: "2026-01-01", to: "2026-12-31" });

describe.skipIf(!hasLocalDatabase)("getRdLedgerRows", () => {
  test.beforeEach(async ({ fileDb }) => {
    f = await createBillingCompany(fileDb);
  });

  for (const [billingMethod, researchFunded, funded] of [
    ["Cost Plus", null, true],
    ["Time & Materials", null, true],
    ["Fixed", null, false],
    ["Cost Plus", false, false],
    ["Fixed", true, true]
  ] as const) {
    test(`a ${billingMethod} contract line whose stored answer is ${researchFunded} is ${funded ? "" : "not "}funded research`, async () => {
      const project = await research(f, "res");
      await contract(project, "con", { billingMethod, researchFunded });
      expect(await rows()).toMatchObject([
        { componentId: project.rootId, amount: 100, funded }
      ]);
    });
  }

  test("a project with no contract, or one that is not Direct, is not funded", async () => {
    const none = await research(f, "none");
    const own = await research(f, "own", "IR&D");
    await contract(own, "con", {
      billingMethod: "Cost Plus",
      researchFunded: null
    });
    const found = await rows();
    expect(
      Object.fromEntries(found.map((r) => [r.componentId, r.funded]))
    ).toEqual({ [none.rootId]: false, [own.rootId]: false });
  });

  test("a contract named by its project alone, or by a line's element alone, funds it", async () => {
    const byContract = await research(f, "byc");
    const byElement = await research(f, "bye");
    const elsewhere = await f.addProject("else", "ELSE");
    const contractId = await contract(elsewhere, "byc-con", {
      billingMethod: "Fixed",
      researchFunded: true
    });
    await f.db
      .updateTable("customerContract")
      .set({ projectId: byContract.projectId })
      .where("id", "=", contractId)
      .execute();
    const elementContractId = await contract(byElement, "bye-con", {
      billingMethod: "Fixed",
      researchFunded: true
    });
    await f.db
      .updateTable("customerContractLine")
      .set({ projectId: null })
      .where("customerContractId", "=", elementContractId)
      .execute();

    expect(
      Object.fromEntries((await rows()).map((r) => [r.componentId, r.funded]))
    ).toEqual({ [byContract.rootId]: true, [byElement.rootId]: true });
  });

  test("reads only the company's costs in the range, each on its nearest component", async ({
    db
  }) => {
    const company = await createBillingCompany(db);
    const project = await research(f, "own");
    const theirs = await research(company, "their");
    // the child is a component of its own, and the root has its own cost
    await f.db
      .updateTable("projectElement")
      .set({ isBusinessComponent: true, rdComponentType: "Process" })
      .where("id", "=", project.childId)
      .execute();
    const cost = {
      projectId: project.projectId,
      projectElementId: project.rootId,
      costType: "Material" as const
    };
    await f.post([
      { ...cost, amount: 40 },
      { ...cost, amount: 7, postingDate: "2025-12-31" },
      { ...cost, amount: 9, postingDate: "2027-01-01" }
    ]);

    const found = (await rows()).map((r) => [r.componentId, r.amount]);
    expect(found).toHaveLength(2);
    expect(Object.fromEntries(found)).toEqual({
      [project.childId]: 100,
      [project.rootId]: 40
    });
    expect(await rows(company.companyId)).toMatchObject([
      { componentId: theirs.rootId, amount: 100 }
    ]);
  });
});
