// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Row security hides a managed attribute from a person without People access,
// so the self-managed check must read "no row" as "not self-managed" and refuse
// by the page, not fail on the read.
import "~/modules/carbon.server";
import { seed } from "@tests/helpers/company";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { DataType } from "~/modules/shared/types";
import { action as upsertValue } from "~/routes/x+/account+/$userId.attribute";

test("refuses a person their own value of a managed attribute, naming the page they need", async ({
  company
}) => {
  const { userId, headers } = await employeeSession(company, [
    { module: "Documents", page: null, level: "View" }
  ]);
  const managed = `${company.prefix}-managed-attribute-id`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("userAttributeCategory")
      .values({
        id: `${company.prefix}-category`,
        name: "Personal",
        companyId: company.companyId,
        createdBy: "system"
      } as never)
      .execute();
    await trx
      .insertInto("userAttribute")
      .values({
        id: managed,
        name: "Badge",
        userAttributeCategoryId: `${company.prefix}-category`,
        attributeDataTypeId: DataType.Text,
        canSelfManage: false,
        createdBy: "system"
      })
      .execute();
  });

  const body = new FormData();
  body.set("type", "text");
  body.set("userAttributeId", managed);
  body.set("value", "Blue");
  const refused = await upsertValue({
    request: new Request(`http://localhost/x/account/${userId}/attribute`, {
      method: "POST",
      headers,
      body
    }),
    params: { userId },
    context: {}
  } as unknown as Parameters<typeof upsertValue>[0]);

  expect(refused).toMatchObject({
    error: {
      category: "forbidden",
      reason: {
        code: "needsAccess",
        values: {
          pages: [{ page: "people.attributes", level: "Edit" }],
          match: "all"
        }
      }
    }
  });
});
