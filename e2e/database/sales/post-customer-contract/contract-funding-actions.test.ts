// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  deleteContractFunding,
  upsertContractFunding
} from "~/modules/sales/sales.service";
import { createBillingCompany } from "../../../helpers/project-billing";
import { expect, test } from "../../../helpers/test";

const FUNDING = {
  modificationNumber: "P00001",
  fundedDate: "2026-10-01",
  acrn: "AA",
  fundedCost: 1000,
  fundedFee: 100
};

test("funding actions change only on a Draft or Active contract", async ({
  db
}) => {
  const company = await createBillingCompany(db);
  const project = await company.addProject("fa", "FA");
  const { contractId, lineId } = await company.addContract({
    key: "tm",
    projectId: project.projectId,
    projectElementId: project.rootId
  });
  const save = () =>
    upsertContractFunding(db, {
      ...FUNDING,
      customerContractLineId: lineId,
      companyId: company.companyId,
      userId: company.userId
    } as never);

  const { id } = await save();

  await db
    .updateTable("customerContract")
    .set({ status: "Ended" })
    .where("id", "=", contractId)
    .execute();

  await expect(save()).rejects.toThrow("Draft or Active");
  await expect(
    deleteContractFunding(db, {
      id,
      companyId: company.companyId,
      userId: company.userId
    })
  ).rejects.toThrow("Draft or Active");

  const rows = await db
    .selectFrom("customerContractFunding")
    .select("id")
    .where("customerContractLineId", "=", lineId)
    .execute();
  expect(rows).toEqual([{ id }]);
});
