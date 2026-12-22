// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A Revision or a Replacement Part on a change notice mints a new item of the
// affected item's type when it is added, so, like a New Part, it needs Create on
// that type's page. Run with a real user token: the database's own checks
// take part.
import "~/modules/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { type Company, seed, USER } from "@tests/helpers/company";
import { needsAccess } from "@tests/helpers/page-claims";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";

async function openNotice(company: Company) {
  const id = `${company.prefix}-co`;
  await seed(company, (trx) =>
    trx
      .insertInto("changeOrder")
      .values({
        id,
        changeOrderId: `${company.prefix}-CN`,
        name: "Revisions",
        status: "Start",
        openDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

const counts = async (company: Company, changeNoticeId: string) => ({
  parts: (
    await company.db
      .selectFrom("item")
      .select("id")
      .where("type", "=", "Part")
      .where("companyId", "=", company.companyId)
      .execute()
  ).length,
  affected: (
    await company.db
      .selectFrom("changeOrderAffectedItem")
      .select("id")
      .where("changeOrderId", "=", changeNoticeId)
      .where("companyId", "=", company.companyId)
      .execute()
  ).length
});

test.for(["Revision", "Replacement Part"] as const)(
  "refuses a %s to a Change Notices user who can only view Parts, naming Parts Create, and creates nothing",
  async (changeType, { company }) => {
    const notice = await openNotice(company);
    const before = await counts(company, notice);
    const { headers } = await employeeSession(company, [
      { module: "Parts", page: "parts.changeNotices", level: "Full" },
      { module: "Parts", page: "parts.parts", level: "View" }
    ]);
    const { api } = await authorize(
      new Request("http://localhost/x/change-notice", { headers }),
      {}
    );

    const result = await api.items.addChangeNoticeAffectedItem({
      changeNoticeId: notice,
      itemId: company.partId,
      changeType
    });

    expect(result).toMatchObject({
      error: {
        category: "forbidden",
        reason: needsAccess("parts.parts", "Create")
      }
    });
    expect(await counts(company, notice)).toEqual(before);
  }
);
