// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { handlesOf } from "@tests/helpers/handles";
import { createBillingCompany } from "@tests/helpers/project-billing";
import { expect, test } from "@tests/helpers/test";
import { createProjectBillingInvoices } from "~/modules/sales/sales.service";
import { invokePosting } from "~/modules/shared/shared.service";

// A Monthly / Calendar / Arrears contract from 2026-01-01: on 2026-03-05 the
// latest ended period is February.
const AS_OF = "2026-03-05";

test("drafts one invoice for the period's items and stamps them Billed, once", async ({
  db
}) => {
  const company = await createBillingCompany(db);
  const project = await company.addProject("inv", "IN");
  const { contractId, lineId } = await company.addContract({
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
      laborCategoryId: company.laborCategoryId,
      postingDate: "2026-02-10"
    },
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Material",
      amount: 200,
      postingDate: "2026-02-12"
    },
    // March is not over yet: this item waits for the next invoice.
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Material",
      amount: 50,
      postingDate: "2026-03-02"
    }
  ]);

  const first = await invokePosting(
    handlesOf(company.ctx),
    "create-project-billing-invoices",
    { asOf: AS_OF },
    createProjectBillingInvoices
  );
  expect(first.error).toBeNull();
  expect(first.data?.failures).toEqual([]);
  expect(first.data?.invoices).toHaveLength(1);
  const invoiceId = first.data!.invoiceIds[0]!;

  const invoice = await db
    .selectFrom("salesInvoice")
    .select(["status", "customerContractId", "subtotal"])
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
  expect(invoice.status).toBe("Draft");
  expect(invoice.customerContractId).toBe(contractId);
  expect(Number(invoice.subtotal)).toBe(1120);

  const lines = await db
    .selectFrom("salesInvoiceLine")
    .select([
      "id",
      "description",
      "quantity",
      "unitPrice",
      "customerContractLineId",
      "customerContractInvoiceLineId"
    ])
    .where("invoiceId", "=", invoiceId)
    .orderBy("sortOrder")
    .execute();
  expect(
    lines.map((line) => [
      line.description,
      Number(line.quantity),
      Number(line.unitPrice),
      line.customerContractLineId,
      line.customerContractInvoiceLineId
    ])
  ).toEqual([
    ["Engineer II", 6, 150, lineId, null],
    ["Material", 1, 220, lineId, null]
  ]);

  const items = await company.items(project.projectId);
  const billed = items.filter((item) => item.status === "Billed");
  expect(billed.map((item) => Number(item.amount)).sort()).toEqual([220, 900]);
  expect(
    billed.every((item) =>
      lines.some((line) => line.id === item.salesInvoiceLineId)
    )
  ).toBe(true);
  expect(
    items
      .filter((item) => item.status === "Unbilled")
      .map((item) => Number(item.amount))
  ).toEqual([55]);

  const second = await invokePosting(
    handlesOf(company.ctx),
    "create-project-billing-invoices",
    {
      asOf: AS_OF
    },
    createProjectBillingInvoices
  );
  expect(second.error).toBeNull();
  expect(second.data?.invoices).toEqual([]);
});

test("stops at the funded amount and holds the rest with Funding limit", async ({
  db
}) => {
  const company = await createBillingCompany(db);
  const project = await company.addProject("fund", "FU");
  await company.addContract({
    key: "tm",
    projectId: project.projectId,
    projectElementId: project.rootId,
    materialHandlingPercent: 0,
    fundedAmount: 10_000
  });
  await company.post([
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Material",
      amount: 6000,
      postingDate: "2026-02-10"
    },
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Material",
      amount: 5000,
      postingDate: "2026-02-11"
    }
  ]);

  const result = await invokePosting(
    handlesOf(company.ctx),
    "create-project-billing-invoices",
    {
      asOf: AS_OF
    },
    createProjectBillingInvoices
  );
  expect(result.error).toBeNull();
  expect(result.data?.invoices).toHaveLength(1);

  const invoice = await db
    .selectFrom("salesInvoice")
    .select("subtotal")
    .where("id", "=", result.data!.invoiceIds[0]!)
    .executeTakeFirstOrThrow();
  expect(Number(invoice.subtotal)).toBe(6000);

  const items = await company.items(project.projectId);
  const byAmount = new Map(items.map((item) => [Number(item.amount), item]));
  expect(byAmount.get(6000)?.status).toBe("Billed");
  expect(byAmount.get(5000)?.status).toBe("Unbilled");
  expect(byAmount.get(5000)?.statusReason).toBe("Funding limit");
});

test("bills a row written without the posting hook, as the job-completion SQL does", async ({
  db
}) => {
  const company = await createBillingCompany(db);
  const project = await company.addProject("sql", "SQ");
  await company.addContract({
    key: "tm",
    projectId: project.projectId,
    projectElementId: project.rootId,
    materialHandlingPercent: 0.1
  });
  // A direct insert, as `backflush_job_materials` writes it: no item.
  await db
    .insertInto("projectLedger")
    .values({
      companyId: company.companyId,
      projectId: project.projectId,
      projectElementId: project.childId,
      postingDate: "2026-02-20",
      costType: "Material",
      documentType: "Job Consumption",
      documentId: "job-1",
      quantity: 2,
      amount: 100,
      createdBy: company.userId
    })
    .execute();
  expect(await company.items(project.projectId)).toEqual([]);

  const result = await invokePosting(
    handlesOf(company.ctx),
    "create-project-billing-invoices",
    {
      asOf: AS_OF
    },
    createProjectBillingInvoices
  );
  expect(result.error).toBeNull();
  expect(result.data?.invoices).toHaveLength(1);
  const items = await company.items(project.projectId);
  expect(items.map((item) => [Number(item.amount), item.status])).toEqual([
    [110, "Billed"]
  ]);
});

test("heads a CLIN's lines with a comment line and allocates it to the ACRNs", async ({
  db
}) => {
  const company = await createBillingCompany(db);
  const project = await company.addProject("clin", "CL");
  const { lineId } = await company.addContract({
    key: "tm",
    projectId: project.projectId,
    projectElementId: project.rootId,
    materialHandlingPercent: 0
  });
  await db
    .updateTable("customerContractLine")
    .set({ lineItemNumber: "0001" })
    .where("id", "=", lineId)
    .execute();
  await db
    .insertInto("customerContractFunding")
    .values({
      customerContractLineId: lineId,
      modificationNumber: "P00001",
      fundedDate: "2026-01-01",
      acrn: "AA",
      fundedCost: 500,
      fundedFee: 0,
      companyId: company.companyId,
      createdBy: company.userId
    })
    .execute();
  await company.post([
    {
      projectId: project.projectId,
      projectElementId: project.childId,
      costType: "Material",
      amount: 1000,
      postingDate: "2026-02-10"
    }
  ]);

  const result = await invokePosting(
    handlesOf(company.ctx),
    "create-project-billing-invoices",
    {
      asOf: AS_OF
    },
    createProjectBillingInvoices
  );
  expect(result.error).toBeNull();
  expect(result.data?.failures).toEqual([]);
  const invoiceId = result.data!.invoiceIds[0]!;

  const lines = await db
    .selectFrom("salesInvoiceLine")
    .select([
      "invoiceLineType",
      "description",
      "quantity",
      "unitPrice",
      "customerContractLineId"
    ])
    .where("invoiceId", "=", invoiceId)
    .orderBy("sortOrder")
    .execute();
  expect(lines.map((line) => line.invoiceLineType)).toEqual([
    "Comment",
    "Service"
  ]);
  expect(lines[0]!.description).toMatch(
    /^CLIN 0001 — .+: 1,000\.00 \(ACRN AA 500\.00; Unallocated 500\.00\)$/
  );
  expect(lines[0]!.customerContractLineId).toBeNull();
  expect(Number(lines[1]!.unitPrice)).toBe(1000);

  const invoice = await db
    .selectFrom("salesInvoice")
    .select("subtotal")
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
  expect(Number(invoice.subtotal)).toBe(1000);

  const allocations = await db
    .selectFrom("salesInvoiceFundingAllocation")
    .select(["customerContractLineId", "acrn", "amount"])
    .where("salesInvoiceId", "=", invoiceId)
    .execute();
  expect(
    allocations.map((row) => [
      row.customerContractLineId,
      row.acrn,
      Number(row.amount)
    ])
  ).toEqual([[lineId, "AA", 500]]);
});
