// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// There
// is no file storage here: each delete sent to it is recorded.

import { clientRefusing } from "@tests/helpers/callers";
import { type Company, seed } from "@tests/helpers/company";
import { testId } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { DataType } from "~/modules/shared/types";
import {
  deleteAttributeValue,
  updateOwnAvatar,
  upsertAttributeValue
} from "~/modules/users/users.server";

const GENERATED = "dicebear:voxel-art:3f2b8c4e-6a1d-4f7e-9b2c:1e3a8a";
// Anyone holding a grant in the company is a member of it.
const MEMBER = { documents: ["view"] } as const;

async function person(company: Company, avatarUrl?: string) {
  const id = crypto.randomUUID();
  await seed(company, (trx) =>
    trx
      .insertInto("user")
      .values({
        id,
        email: `${testId()}@carbon.ms`,
        firstName: "Sam",
        lastName: "Test",
        avatarUrl: avatarUrl?.replace("{id}", id)
      })
      .execute()
  );
  return id;
}

// Saving the avatar saves the new value, then deletes the photo it replaced:
// deleting first and then failing the save left avatarUrl pointing at a file
// that no longer existed.
describe("changing one's own avatar", () => {
  for (const [name, previous, next, removed] of [
    ["deletes the photo it replaced", "{id}.webp", GENERATED, ["{id}.webp"]],
    [
      "deletes nothing that was generated",
      "dicebear:croodles-neutral:abc",
      GENERATED,
      []
    ],
    [
      "keeps a photo the new upload overwrote in place",
      "{id}.webp",
      "{id}.webp",
      []
    ],
    [
      "deletes an old upload with another extension",
      "{id}.webp",
      "{id}.png",
      ["{id}.webp"]
    ],
    [
      "refuses another user's file, and deletes nothing",
      "{id}.webp",
      "someone-else.webp",
      null
    ],
    ["keeps the photo when the save fails", "{id}.webp", GENERATED, null]
  ] as const) {
    test(name, async ({ as, company }) => {
      const userId = await person(company, previous);
      const own = (path: string) => path.replace("{id}", userId);
      const deleted: string[] = [];
      const caller = clientRefusing(async ({ method, path, body }) => {
        if (path.includes("storage/v1")) {
          // The new value is saved before anything is deleted.
          expect((await avatar()).avatarUrl).toBe(own(next));
          deleted.push(...JSON.parse(body).prefixes);
          return true;
        }
        return (
          name.includes("save fails") && method === "PATCH" && path === "user"
        );
      });
      const avatar = () =>
        company.db
          .selectFrom("user")
          .select("avatarUrl")
          .where("id", "=", userId)
          .executeTakeFirstOrThrow();

      const result = await updateOwnAvatar(
        as.employee(MEMBER, { userId, caller }),
        {
          path: own(next)
        }
      );

      expect(result.error === null).toBe(removed !== null);
      expect(deleted).toEqual((removed ?? []).map(own));
      expect(await avatar()).toEqual({
        avatarUrl: own(removed === null ? previous : next)
      });
    });
  }
});

// Anyone with Edit on People → Attributes may change anyone's attribute
// values; others only their own, of an attribute marked as self-managed.
describe("an attribute's value", () => {
  async function attribute(company: Company, canSelfManage: boolean) {
    const id = `${company.prefix}-attribute`;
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
          id,
          name: "Color",
          userAttributeCategoryId: `${company.prefix}-category`,
          attributeDataTypeId: DataType.Text,
          canSelfManage,
          createdBy: "system"
        })
        .execute();
    });
    return id;
  }
  const valuesOf = (company: Company, userAttributeId: string) =>
    company.db
      .selectFrom("userAttributeValue")
      .select(["userId", "valueText"])
      .where("userAttributeId", "=", userAttributeId)
      .execute();
  // A refusal names the page that would admit the change.
  const NEEDS_ATTRIBUTES_EDIT = {
    code: "needsAccess",
    values: {
      pages: [{ page: "people.attributes", level: "Edit" }],
      match: "all"
    }
  };
  const value = (userAttributeId: string, userId: string) => ({
    userAttributeId,
    userId,
    type: "text",
    value: "Blue"
  });

  test("of another person is changed only with Edit on Attributes", async ({
    as,
    company
  }) => {
    const userId = await person(company);
    const other = await person(company);
    const id = await attribute(company, true);

    for (const held of [
      MEMBER,
      // The registry put attributes on People → Attributes: resources no
      // longer reaches them.
      { resources: ["update"] }
    ] as const) {
      const refused = await upsertAttributeValue(
        as.employee(held, { userId }),
        value(id, other)
      );
      expect(refused.error?.category).toBe("forbidden");
      expect(refused.error?.reason).toEqual(NEEDS_ATTRIBUTES_EDIT);
    }
    expect(await valuesOf(company, id)).toEqual([]);

    const changed = await upsertAttributeValue(
      as.employee({ "people.attributes": ["update"] }, { userId }),
      value(id, other)
    );
    expect(changed.error).toBeNull();
    expect(await valuesOf(company, id)).toEqual([
      { userId: other, valueText: "Blue" }
    ]);
  });

  test("of one's own is changed only where self-managed", async ({
    as,
    company,
    otherCompany
  }) => {
    const userId = await person(company);
    const ctx = as.employee(MEMBER, { userId });
    const selfManaged = await attribute(company, true);
    const managed = await attribute(otherCompany, false);

    const own = await upsertAttributeValue(ctx, value(selfManaged, userId));
    expect(own.error).toBeNull();
    expect(await valuesOf(company, selfManaged)).toEqual([
      { userId, valueText: "Blue" }
    ]);

    const userAttributeValueId = `${company.prefix}-value`;
    await seed(company, (trx) =>
      trx
        .insertInto("userAttributeValue")
        .values({
          id: userAttributeValueId,
          userAttributeId: managed,
          userId,
          valueText: "Kept",
          createdBy: "system"
        })
        .execute()
    );
    const results = [
      await upsertAttributeValue(ctx, value(managed, userId)),
      await deleteAttributeValue(ctx, {
        userId,
        userAttributeId: managed,
        userAttributeValueId
      })
    ];
    for (const result of results) {
      expect(result.error?.category).toBe("forbidden");
      expect(result.error?.reason).toEqual(NEEDS_ATTRIBUTES_EDIT);
    }
    expect(await valuesOf(company, managed)).toEqual([
      { userId, valueText: "Kept" }
    ]);
  });
});
