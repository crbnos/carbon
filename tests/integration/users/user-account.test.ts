// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// There
// is no file storage here: each delete sent to it is recorded.

import { clientRefusing } from "@tests/helpers/callers";
import {
  type Company,
  createEmployee,
  seedBatch
} from "@tests/helpers/company";
import { testId } from "@tests/helpers/database";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { DataType } from "~/modules/shared/types";
import {
  deleteAttributeValue,
  updateOwnAvatar,
  updatePersonAvatar,
  upsertAttributeValue
} from "~/modules/users/users.server";

const GENERATED = "dicebear:voxel-art:3f2b8c4e-6a1d-4f7e-9b2c:1e3a8a";
// Anyone holding a grant in the company is a member of it.
const MEMBER = { documents: ["view"] } as const;

async function person(company: Company, avatarUrl?: string) {
  const id = crypto.randomUUID();
  await seedBatch(company, (trx) =>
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

      expect(result.isOk()).toBe(removed !== null);
      expect(deleted).toEqual((removed ?? []).map(own));
      expect(await avatar()).toEqual({
        avatarUrl: own(removed === null ? previous : next)
      });
    });
  }
});

// The person page once saved another person's photo on the caller's own row,
// and deleted the caller's photo.
describe("changing another person's avatar", () => {
  const EDITOR = {
    "people.employees": ["update"],
    "users.accounts": ["update"]
  } as const;
  const EDITOR_GRANTS = [
    { module: "People", page: "people.employees", level: "Edit" },
    { module: "Users", page: "users.accounts", level: "Edit" }
  ] as const;
  const VIEWER_GRANTS = [
    { module: "People", page: "people.employees", level: "View" }
  ] as const;

  async function employeeWithPhoto(
    company: Company,
    options?: { active?: boolean }
  ) {
    const id = await createEmployee(company, options);
    await company.db
      .updateTable("user")
      .set({ avatarUrl: `${id}.webp` })
      .where("id", "=", id)
      .execute();
    return id;
  }
  const avatarOf = async ({ db }: Company, id: string) =>
    (
      await db
        .selectFrom("user")
        .select("avatarUrl")
        .where("id", "=", id)
        .executeTakeFirstOrThrow()
    ).avatarUrl;
  const recording = (deleted: string[]) =>
    clientRefusing(({ path, body }) => {
      if (!path.includes("storage/v1")) return false;
      deleted.push(...JSON.parse(body).prefixes);
      return true;
    });

  test("saves on that person's row and deletes the photo it replaced, never the caller's", async ({
    as,
    company
  }) => {
    const userId = await employeeWithPhoto(company);
    const other = await employeeWithPhoto(company);
    const deleted: string[] = [];

    const result = await updatePersonAvatar(
      as.employee(EDITOR, { userId, caller: recording(deleted) }),
      { userId: other, path: `${other}.png` }
    );

    expect(result).toBeOk();
    expect(await avatarOf(company, other)).toBe(`${other}.png`);
    expect(await avatarOf(company, userId)).toBe(`${userId}.webp`);
    expect(deleted).toEqual([`${other}.webp`]);
  });

  for (const [name, held, who, category] of [
    [
      "Edit on Employees alone",
      { "people.employees": ["update"] },
      "coworker",
      "forbidden"
    ],
    [
      "Edit on Accounts alone",
      { "people.employees": ["view"], "users.accounts": ["update"] },
      "coworker",
      "forbidden"
    ],
    ["an inactive employee", EDITOR, "inactive", "notFound"],
    ["another company's employee", EDITOR, "elsewhere", "notFound"],
    ["the caller's own file as the photo", EDITOR, "coworker", "validation"]
  ] as const) {
    test(`is refused for ${name}`, async ({ as, company, otherCompany }) => {
      const userId = await employeeWithPhoto(company);
      const other = await employeeWithPhoto(
        who === "elsewhere" ? otherCompany : company,
        { active: who !== "inactive" }
      );
      const deleted: string[] = [];

      const result = await updatePersonAvatar(
        as.employee(held, { userId, caller: recording(deleted) }),
        {
          userId: other,
          path: category === "validation" ? `${userId}.webp` : GENERATED
        }
      );

      expect(result).toBeRefused({ category });
      expect(await avatarOf(company, other)).toBe(`${other}.webp`);
      expect(deleted).toEqual([]);
    });
  }

  test("saves under the row-level security of the two levels it asks for", async ({
    as,
    company
  }) => {
    const editor = await employeeSession(company, [...EDITOR_GRANTS]);
    const other = await employeeSession(company, [...VIEWER_GRANTS]);

    const result = await updatePersonAvatar(
      as.employee(EDITOR, { userId: editor.userId, caller: editor.client }),
      { userId: other.userId, path: GENERATED }
    );

    expect(result).toBeOk();
    expect(await avatarOf(company, other.userId)).toBe(GENERATED);
  });
});

// Anyone with Edit on People → Attributes may change anyone's attribute
// values; others only their own, of an attribute marked as self-managed.
describe("an attribute's value", () => {
  async function attribute(company: Company, canSelfManage: boolean) {
    const id = `${company.prefix}-attribute`;
    await seedBatch(company, async (trx) => {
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
      expect(refused).toBeRefused({ category: "forbidden" });
    }
    expect(await valuesOf(company, id)).toEqual([]);

    const changed = await upsertAttributeValue(
      as.employee({ "people.attributes": ["update"] }, { userId }),
      value(id, other)
    );
    expect(changed).toBeOk();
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
    expect(own).toBeOk();
    expect(await valuesOf(company, selfManaged)).toEqual([
      { userId, valueText: "Blue" }
    ]);

    const userAttributeValueId = `${company.prefix}-value`;
    await seedBatch(company, (trx) =>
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
      expect(result).toBeRefused({ category: "forbidden" });
    }
    expect(await valuesOf(company, managed)).toEqual([
      { userId, valueText: "Kept" }
    ]);
  });
});
