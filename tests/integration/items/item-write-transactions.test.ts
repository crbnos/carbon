// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The item writes that land in one transaction
// or not at all, read back from the rows.

import { createServiceContext } from "@carbon/api/service-fn.server";
import type { Database } from "@carbon/database";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { SERVICE_RULE_ERROR_CODE } from "@carbon/errors/rule-error";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { insertCompany, locationOf, seed } from "@tests/helpers/company";
import { type Db, testId } from "@tests/helpers/database";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe, vi } from "vitest";
import * as items from "~/modules/items/items.server";
import * as itemsService from "~/modules/items/items.service";
import { setCustomFields } from "~/utils/form";

const client = getTestServiceRoleClient();

const prefix = testId();
const ids = {
  company: `${prefix}-company`,
  group: `${prefix}-group`,
  location: `${prefix}-location`,
  storageUnit: `${prefix}-bin`,
  part: `${prefix}-part`,
  partWithoutUngrouped: `${prefix}-part-no-ungrouped`,
  ungrouped: `${prefix}-cpg-ungrouped`,
  sizeGroup: `${prefix}-cpg-size`,
  colorGroup: `${prefix}-cpg-color`,
  orphanGroup: `${prefix}-cpg-orphan`,
  otherCompany: `${prefix}-other`,
  otherGroup: `${prefix}-other-group`,
  otherPart: `${prefix}-other-part`,
  otherCompanyGroup: `${prefix}-other-cpg`,
  otherParameter: `${prefix}-cp-other`,
  postingGroup: `${prefix}-ipg`,
  otherPostingGroup: `${prefix}-other-ipg`
};

let db: Db;

// The system, so the permission gate passes: what refuses is the operation.
const ctx = ({
  pg = db,
  caller = client
}: {
  pg?: Kysely<KyselyDatabase>;
  caller?: SupabaseClient<Database>;
} = {}) =>
  createServiceContext({
    actor: { type: "system", onBehalfOf: "system" },
    company: { id: ids.company, groupId: ids.group },
    caller,
    system: () => client,
    pg: () => pg,
    kv: () => {
      throw new Error("No operation here reads the cache");
    }
  });

/** The local service-role client, with every read of the `materials` view
 *  held until `until` settles. */
function holdingMaterialsReads(until: Promise<unknown>) {
  return createClient<Database>(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    {
      auth: { autoRefreshToken: false, persistSession: false },
      global: {
        fetch: async (input, init) => {
          const url = input instanceof Request ? input.url : String(input);
          if (new URL(url).pathname === "/rest/v1/materials") await until;
          return fetch(input, init);
        }
      }
    }
  );
}

test.beforeAll(async ({ db: connection }) => {
  if (!client) return;
  db = connection;
  const createdBy = "system";
  await seed({ db }, async (trx) => {
    for (const [companyId, groupId] of [
      [ids.company, ids.group],
      [ids.otherCompany, ids.otherGroup]
    ] as const) {
      await insertCompany(trx, {
        prefix: companyId,
        companyId: companyId,
        groupId: groupId
      });
      // The company insert makes its settings row; IDs are typed by hand.
      await trx
        .updateTable("companySettings")
        .set({ materialGeneratedIds: false })
        .where("id", "=", companyId)
        .execute();
      await trx
        .insertInto("unitOfMeasure")
        .values({ code: "EA", name: "Each", companyId, createdBy })
        .execute();
    }
    await trx
      .insertInto("location")
      .values(locationOf({ companyId: ids.company }, ids.location, "Plant"))
      .execute();
    await trx
      .insertInto("storageUnit")
      .values({
        id: ids.storageUnit,
        name: "Bin 1",
        locationId: ids.location,
        companyId: ids.company,
        createdBy
      })
      .execute();

    const part = (id: string, companyId: string) => ({
      id,
      readableId: id,
      name: "Configurable bracket",
      type: "Part" as const,
      itemTrackingType: "Inventory" as const,
      unitOfMeasureCode: "EA",
      companyId,
      createdBy
    });
    await trx
      .insertInto("item")
      .values([
        part(ids.part, ids.company),
        part(ids.partWithoutUngrouped, ids.company),
        part(ids.otherPart, ids.otherCompany)
      ])
      .execute();
    const group = (
      id: string,
      itemId: string,
      companyId: string,
      isUngrouped = false
    ) => ({
      id,
      itemId,
      name: isUngrouped ? "Ungrouped" : "Size",
      isUngrouped,
      companyId
    });
    await trx
      .insertInto("configurationParameterGroup")
      .values([
        group(ids.ungrouped, ids.part, ids.company, true),
        group(ids.sizeGroup, ids.part, ids.company),
        { ...group(ids.colorGroup, ids.part, ids.company), name: "Color" },
        group(ids.orphanGroup, ids.partWithoutUngrouped, ids.company),
        group(ids.otherCompanyGroup, ids.otherPart, ids.otherCompany)
      ])
      .execute();
    const parameter = (key: string, itemId: string, groupId: string) => ({
      id: `${prefix}-cp-${key}`,
      itemId,
      key,
      label: key,
      dataType: "numeric" as const,
      configurationParameterGroupId: groupId,
      companyId: ids.company,
      createdBy
    });
    await trx
      .insertInto("configurationParameter")
      .values([
        parameter("width", ids.part, ids.sizeGroup),
        parameter("height", ids.part, ids.sizeGroup),
        parameter("length", ids.part, ids.ungrouped),
        parameter("weight", ids.part, ids.ungrouped),
        parameter("depth", ids.partWithoutUngrouped, ids.orphanGroup),
        {
          ...parameter("other", ids.otherPart, ids.otherCompanyGroup),
          companyId: ids.otherCompany
        }
      ])
      .execute();
    await trx
      .insertInto("itemPostingGroup")
      .values([
        {
          id: ids.postingGroup,
          name: "Raw stock",
          companyId: ids.company,
          createdBy
        },
        {
          id: ids.otherPostingGroup,
          name: "Raw stock",
          companyId: ids.otherCompany,
          createdBy
        }
      ])
      .execute();
  });
});

const groupOf = async (parameterKey: string) =>
  (
    await db
      .selectFrom("configurationParameter")
      .select("configurationParameterGroupId")
      .where("id", "=", `${prefix}-cp-${parameterKey}`)
      .executeTakeFirstOrThrow()
  ).configurationParameterGroupId;

const groupExists = async (id: string) =>
  (await db
    .selectFrom("configurationParameterGroup")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst()) !== undefined;

async function storageTypes(key: string) {
  const ours = `${prefix}-${key}-frozen`;
  const theirs = `${prefix}-${key}-other`;
  await db
    .insertInto("storageType")
    .values([
      { id: ours, name: "Frozen", companyId: ids.company, createdBy: "system" },
      {
        id: theirs,
        name: "Frozen",
        companyId: ids.otherCompany,
        createdBy: "system"
      }
    ])
    .execute();
  return { ours, theirs };
}

// Direct writes bypass the inventory card's check. The database must refuse them too.
test("an item cannot be assigned another company's storage type by insert or update", async () => {
  const { ours, theirs } = await storageTypes("direct");
  const link = {
    itemId: ids.part,
    companyId: ids.company,
    createdBy: "system"
  };
  const assign = (storageTypeId: string) =>
    db
      .insertInto("itemStorage")
      .values({ ...link, storageTypeId })
      .execute();
  const foreignType = {
    code: "23503",
    cause: { constraint: "itemStorage_storageTypeId_fkey" }
  };
  await expect(assign(theirs)).rejects.toMatchObject(foreignType);
  await assign(ours);
  await expect(
    db
      .updateTable("itemStorage")
      .set({ storageTypeId: theirs })
      .where("itemId", "=", link.itemId)
      .where("companyId", "=", link.companyId)
      .execute()
  ).rejects.toMatchObject(foreignType);
  await expect(
    db
      .updateTable("storageType")
      .set({ companyId: ids.otherCompany })
      .where("id", "=", ours)
      .where("companyId", "=", ids.company)
      .execute()
  ).rejects.toMatchObject(foreignType);
  await db
    .deleteFrom("storageType")
    .where("id", "=", ours)
    .where("companyId", "=", ids.company)
    .returning("id")
    .executeTakeFirstOrThrow();
  expect(
    await db
      .selectFrom("itemStorage")
      .select("storageTypeId")
      .where("itemId", "=", link.itemId)
      .where("companyId", "=", link.companyId)
      .execute()
  ).toEqual([]);
});

describe("deleting a configuration parameter group", () => {
  test("refuses the Ungrouped group", async () => {
    const result = await items.deleteConfigurationParameterGroup(ctx(), {
      id: ids.ungrouped
    });

    expect(result).toBeRefused({ category: "rule" });
    expect(await groupExists(ids.ungrouped)).toBe(true);
  });

  test("refuses a group whose item has no Ungrouped group, and moves nothing", async () => {
    const result = await items.deleteConfigurationParameterGroup(ctx(), {
      id: ids.orphanGroup
    });

    expect(result).toBeRefused({ category: "rule" });
    expect(await groupExists(ids.orphanGroup)).toBe(true);
    expect(await groupOf("depth")).toBe(ids.orphanGroup);
  });

  test("refuses another company's group", async () => {
    const result = await items.deleteConfigurationParameterGroup(ctx(), {
      id: ids.otherCompanyGroup
    });

    expect(result).toBeRefused({ category: "rule" });
    expect(await groupExists(ids.otherCompanyGroup)).toBe(true);
  });

  test("moves the group's parameters to the item's Ungrouped group and deletes it", async () => {
    const result = await items.deleteConfigurationParameterGroup(ctx(), {
      id: ids.sizeGroup
    });

    expect(result).toBeOk([{ id: ids.sizeGroup }]);
    expect(await groupExists(ids.sizeGroup)).toBe(false);
    expect(await groupOf("width")).toBe(ids.ungrouped);
    expect(await groupOf("height")).toBe(ids.ungrouped);
  });
});

describe("saving a configuration parameter", () => {
  const edit = (configurationParameterGroupId: string) =>
    items.upsertConfigurationParameter(ctx(), {
      id: `${prefix}-cp-length`,
      itemId: ids.part,
      key: "length",
      label: "Length",
      dataType: "numeric",
      configurationParameterGroupId
    });

  test("refuses a group of another item and keeps the parameter's group", async () => {
    const result = await edit(ids.orphanGroup);

    expect(result).toBeRefused({ category: "rule" });
    expect(await groupOf("length")).toBe(ids.ungrouped);
  });

  test("refuses a group of another company and keeps the parameter's group", async () => {
    const result = await edit(ids.otherCompanyGroup);

    expect(result).toBeRefused({ category: "rule" });
    expect(await groupOf("length")).toBe(ids.ungrouped);
  });

  test("moves the parameter to another group of its item", async () => {
    const result = await edit(ids.colorGroup);

    expect(result).toBeOk();
    expect(await groupOf("length")).toBe(ids.colorGroup);
  });
});

describe("reordering a configuration parameter", () => {
  const move = (configurationParameterGroupId: string | null) =>
    items.updateConfigurationParameterOrder(ctx(), {
      id: `${prefix}-cp-weight`,
      sortOrder: 1,
      configurationParameterGroupId
    });

  test("refuses a group of another item and keeps the parameter's group", async () => {
    const result = await move(ids.orphanGroup);

    expect(result).toBeRefused({ category: "rule" });
    expect(await groupOf("weight")).toBe(ids.ungrouped);
  });

  test("refuses a group of another company and keeps the parameter's group", async () => {
    const result = await move(ids.otherCompanyGroup);

    expect(result).toBeRefused({ category: "rule" });
    expect(await groupOf("weight")).toBe(ids.ungrouped);
  });

  test("moves the parameter to another group of its item", async () => {
    const result = await move(ids.colorGroup);

    expect(result).toBeOk();
    expect(await groupOf("weight")).toBe(ids.colorGroup);
  });

  test("takes the parameter out of every group", async () => {
    const result = await move(null);

    expect(result).toBeOk();
    expect(await groupOf("weight")).toBeNull();
  });

  test("refuses another company's parameter and leaves it where it was", async () => {
    const result = await items.updateConfigurationParameterOrder(ctx(), {
      id: ids.otherParameter,
      sortOrder: 7,
      configurationParameterGroupId: ids.otherCompanyGroup
    });

    // The update matched no row of this company.
    expect(result).toBeRefused({
      reason: { code: "notApplied" }
    });
    expect(
      await db
        .selectFrom("configurationParameter")
        .select(["companyId", "sortOrder", "configurationParameterGroupId"])
        .where("id", "=", ids.otherParameter)
        .executeTakeFirstOrThrow()
    ).toEqual({
      companyId: ids.otherCompany,
      sortOrder: 1,
      configurationParameterGroupId: ids.otherCompanyGroup
    });
  });
});

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function backendPid(connection: Kysely<KyselyDatabase>) {
  const { rows } = await sql<{
    pid: number;
  }>`SELECT pg_backend_pid() AS pid`.execute(connection);
  return rows[0]!.pid;
}

async function waitForBlockedConnection(
  monitor: Kysely<KyselyDatabase>,
  waitingPid: number
) {
  await vi.waitUntil(
    async () => {
      const { rows } = await sql<{ blocked: boolean }>`
      SELECT cardinality(pg_blocking_pids(${waitingPid})) > 0 AS blocked
    `.execute(monitor);
      return rows[0]?.blocked;
    },
    { timeout: 15_000, interval: 20 }
  );
}

describe("creating a material", () => {
  const material = (id: string) => ({
    id,
    name: "Aluminum plate",
    replenishmentSystem: "Buy" as const,
    defaultMethodType: "Pull from Inventory" as const,
    itemTrackingType: "Inventory" as const,
    unitOfMeasureCode: "EA"
  });

  const revisionsOf = async (readableId: string) =>
    db
      .selectFrom("item")
      .leftJoin("itemCost", "itemCost.itemId", "item.id")
      .select(["item.revision", "itemCost.unitCost"])
      .where("item.readableId", "=", readableId)
      .where("item.companyId", "=", ids.company)
      .orderBy("item.revision")
      .execute();

  const materialRowExists = async (readableId: string) =>
    (await db
      .selectFrom("material")
      .select("id")
      .where("id", "=", readableId)
      .where("companyId", "=", ids.company)
      .executeTakeFirst()) !== undefined;

  const itemGroupsOf = async (readableId: string) =>
    (
      await db
        .selectFrom("item")
        .innerJoin("itemCost", "itemCost.itemId", "item.id")
        .select("itemCost.itemPostingGroupId")
        .where("item.readableId", "=", readableId)
        .where("item.companyId", "=", ids.company)
        .orderBy("item.revision")
        .execute()
    ).map((row) => row.itemPostingGroupId);

  test("saves the company's item group on every revision", async () => {
    const readableId = `${prefix}-MAT-GROUP`;

    const result = await items.createMaterial(ctx(), {
      ...material(readableId),
      postingGroupId: ids.postingGroup,
      sizes: ["A", "B"]
    });

    expect(result).toBeOk();
    expect(await itemGroupsOf(readableId)).toEqual([
      ids.postingGroup,
      ids.postingGroup
    ]);
  });

  test("refuses another company's item group, and adds no revision", async () => {
    const readableId = `${prefix}-MAT-FOREIGN-GROUP`;

    const result = await items.createMaterial(ctx(), {
      ...material(readableId),
      postingGroupId: ids.otherPostingGroup,
      sizes: ["A", "B"]
    });

    expect(result).toBeRefused({ category: "rule" });
    expect(await revisionsOf(readableId)).toEqual([]);
    expect(await materialRowExists(readableId)).toBe(false);
  });

  test("refuses another company's item group on an update, and keeps the item's group", async () => {
    const readableId = `${prefix}-MAT-UPDATE-GROUP`;
    const created = await items.createMaterial(ctx(), {
      ...material(readableId),
      postingGroupId: ids.postingGroup
    });
    expect(created).toBeOk();

    const { id: _readableId, ...fields } = material(readableId);
    const result = await items.updateMaterial(ctx(), {
      ...fields,
      id: created.unwrap()!.id,
      postingGroupId: ids.otherPostingGroup
    });

    expect(result).toBeRefused({ category: "rule" });
    expect(await itemGroupsOf(readableId)).toEqual([ids.postingGroup]);
  });

  test("returns the revision it created when the material is renamed as it commits", async ({
    connect
  }) => {
    const readableId = `${prefix}-MAT-RETURNED`;
    const renamedId = `${prefix}-MAT-RETURNED-NEW`;
    const holder = await connect();
    const renamer = await connect();
    const monitor = await connect();
    const createPid = await backendPid(db);
    const renamePid = await backendPid(renamer);
    const held = signal();
    const release = signal();
    const renamed = signal();
    let holding: Promise<void> | undefined;
    let creating: ReturnType<typeof items.createMaterial> | undefined;
    let renaming: Promise<void> | undefined;
    try {
      // An uncommitted revision of the ID stops the create at its item insert,
      // after it has taken the ID's lock; rolled back, it lets the create on.
      holding = holder.transaction().execute(async (trx) => {
        await trx
          .insertInto("item")
          .values({
            readableId,
            revision: "0",
            name: "Aluminum plate",
            type: "Material",
            itemTrackingType: "Inventory",
            unitOfMeasureCode: "EA",
            companyId: ids.company,
            createdBy: "system"
          })
          .execute();
        held.resolve();
        await release.promise;
        throw new Error("rolled back");
      });
      void holding.catch(() => {});
      await Promise.race([held.promise, holding]);

      // A read of the materials list after the commit lands after the rename.
      creating = items.createMaterial(
        ctx({ caller: holdingMaterialsReads(renamed.promise) }),
        material(readableId)
      );
      await waitForBlockedConnection(monitor, createPid);

      // A rename of the ID waits for the create's lock and commits after it.
      renaming = renamer.transaction().execute(async (trx) => {
        await itemsService.lockMaterialReadableId(trx, ids.company, readableId);
        await trx
          .updateTable("material")
          .set({ id: renamedId })
          .where("id", "=", readableId)
          .where("companyId", "=", ids.company)
          .execute();
        await trx
          .updateTable("item")
          .set({ readableId: renamedId })
          .where("readableId", "=", readableId)
          .where("companyId", "=", ids.company)
          .where("type", "=", "Material")
          .execute();
      });
      void renaming.finally(renamed.resolve).catch(() => {});
      await waitForBlockedConnection(monitor, renamePid);
      release.resolve();

      const result = await creating;
      await renaming;
      const revisions = await db
        .selectFrom("item")
        .select("id")
        .where("readableId", "=", renamedId)
        .where("companyId", "=", ids.company)
        .execute();
      expect(revisions).toHaveLength(1);
      expect(result).toBeOk({ id: revisions[0]!.id });
    } finally {
      release.resolve();
      renamed.resolve();
      await holding?.catch(() => {});
      await creating?.catch(() => {});
      await renaming?.catch(() => {});
    }
  });

  test("writes one revision per distinct size, each with the cost sent", async () => {
    const readableId = `${prefix}-MAT-SIZES`;

    const result = await items.createMaterial(ctx(), {
      ...material(readableId),
      unitCost: 12.5,
      sizes: ["A", "A", "B"]
    });

    expect(result).toBeOk();
    expect(await revisionsOf(readableId)).toEqual([
      { revision: "A", unitCost: 12.5 },
      { revision: "B", unitCost: 12.5 }
    ]);
    expect(await materialRowExists(readableId)).toBe(true);
  });

  test("writes the initial revision for an empty size list", async () => {
    const readableId = `${prefix}-MAT-NOSIZES`;

    const result = await items.createMaterial(ctx(), {
      ...material(readableId),
      sizes: []
    });

    expect(result).toBeOk();
    expect((await revisionsOf(readableId)).map((row) => row.revision)).toEqual([
      "0"
    ]);
    expect(await materialRowExists(readableId)).toBe(true);
  });

  test("reusing a material number replaces the deleted item's custom fields", async () => {
    const readableId = `${prefix}-MAT-REUSED`;
    await db
      .insertInto("material")
      .values({
        id: readableId,
        companyId: ids.company,
        createdBy: "system",
        customFields: JSON.stringify({ discontinued: "yes" })
      })
      .execute();

    const form = new FormData();
    form.set("original-custom-grade", "A");
    form.set("custom-grade", "A");
    const result = await items.createMaterial(ctx(), {
      ...material(readableId),
      customFields: setCustomFields(form, { isCreate: true })
    });

    expect(result).toBeOk();
    expect((await revisionsOf(readableId)).map((row) => row.revision)).toEqual([
      "0"
    ]);
    expect(
      await db
        .selectFrom("material")
        .select("customFields")
        .where("companyId", "=", ids.company)
        .where("id", "=", readableId)
        .executeTakeFirstOrThrow()
    ).toEqual({ customFields: { grade: "A" } });
  });

  test("opening inventory preserves a pick method saved after the initial lookup", async () => {
    const created = await items.createMaterial(
      ctx(),
      material(`${prefix}-PICK-RACE`)
    );
    const itemId = created.unwrap()!.id;
    const key = {
      itemId,
      companyId: ids.company,
      locationId: ids.location,
      createdBy: "system"
    };
    const read = () =>
      itemsService.getPickMethod(client, itemId, ids.company, ids.location);
    const missing = await read();
    expect(missing.error).toBeNull();
    expect(missing.data).toBeNull();

    // Another form creates the row before this loader can initialize it.
    const saved = await itemsService.upsertPickMethod(client, {
      ...key,
      customFields: { bin: "B2" },
      defaultStorageUnitId: ids.storageUnit
    });
    expect(saved.error).toBeNull();
    const initialized = await itemsService.initializePickMethod(client, key);
    expect(initialized.error).toBeNull();
    const stored = await read();
    expect(stored.error).toBeNull();
    expect(stored.data?.customFields).toEqual({ bin: "B2" });
    expect(stored.data?.defaultStorageUnitId).toBe(ids.storageUnit);
  });

  test("a missing pick method refuses the inventory save before changing shelf life", async () => {
    const created = await items.createMaterial(ctx(), {
      ...material(`${prefix}-MISSING-PICK`),
      itemTrackingType: "Batch",
      shelfLifeMode: "Set on Receipt"
    });
    const itemId = created.unwrap()!.id;
    await expect(
      itemsService.upsertPickMethodWithShelfLife(db, {
        itemId,
        locationId: ids.location,
        companyId: ids.company,
        userId: "system",
        shelfLife: { mode: "NotManaged" }
      })
    ).rejects.toThrow("Pick method not found");
    expect(
      await db
        .selectFrom("itemShelfLife")
        .select("mode")
        .where("companyId", "=", ids.company)
        .where("itemId", "=", itemId)
        .executeTakeFirstOrThrow()
    ).toEqual({ mode: "Set on Receipt" });
  });

  test("writes the pick method and shelf life of every revision with it", async () => {
    const readableId = `${prefix}-MAT-SETUP`;

    const result = await items.createMaterial(ctx(), {
      ...material(readableId),
      itemTrackingType: "Batch",
      defaultStorageUnitId: ids.storageUnit,
      shelfLifeMode: "Set on Receipt",
      sizes: ["A", "B"]
    });

    expect(result).toBeOk();
    const setup = await db
      .selectFrom("item")
      .leftJoin("pickMethod", "pickMethod.itemId", "item.id")
      .leftJoin("itemShelfLife", "itemShelfLife.itemId", "item.id")
      .select([
        "item.revision",
        "pickMethod.locationId",
        "pickMethod.defaultStorageUnitId",
        "itemShelfLife.mode"
      ])
      .where("item.readableId", "=", readableId)
      .where("item.companyId", "=", ids.company)
      .orderBy("item.revision")
      .execute();
    expect(setup).toEqual(
      ["A", "B"].map((revision) => ({
        revision,
        locationId: ids.location,
        defaultStorageUnitId: ids.storageUnit,
        mode: "Set on Receipt"
      }))
    );
  });

  test("writes every revision's shelf life in one statement", async () => {
    const readableId = `${prefix}-MAT-BULK-SHELFLIFE`;
    // Statements that name itemShelfLife, by kind: a per-revision loop would
    // read and insert once per size under the ID's lock.
    const statements: string[] = [];
    const counted = db.withPlugin({
      transformQuery: ({ node }) => {
        if (JSON.stringify(node).includes('"name":"itemShelfLife"')) {
          statements.push(node.kind);
        }
        return node;
      },
      transformResult: async ({ result }) => result
    });

    const result = await items.createMaterial(ctx({ pg: counted }), {
      ...material(readableId),
      itemTrackingType: "Batch",
      shelfLifeMode: "Set on Receipt",
      sizes: ["A", "B", "C"]
    });

    expect(result).toBeOk();
    expect(statements).toEqual(["InsertQueryNode"]);
    const modes = await db
      .selectFrom("item")
      .innerJoin("itemShelfLife", "itemShelfLife.itemId", "item.id")
      .select(["item.revision", "itemShelfLife.mode"])
      .where("item.readableId", "=", readableId)
      .where("item.companyId", "=", ids.company)
      .orderBy("item.revision")
      .execute();
    expect(modes).toEqual(
      ["A", "B", "C"].map((revision) => ({ revision, mode: "Set on Receipt" }))
    );
  });

  test("changes an item's shelf life in place from the inventory card, and removes it", async () => {
    const readableId = `${prefix}-MAT-CARD-SHELFLIFE`;
    const created = await items.createMaterial(ctx(), {
      ...material(readableId),
      itemTrackingType: "Batch",
      defaultStorageUnitId: ids.storageUnit,
      shelfLifeMode: "Set on Receipt"
    });
    expect(created).toBeOk();
    const itemId = created.unwrap()!.id;
    const card = (shelfLife: {
      mode: "Fixed Duration" | "NotManaged";
      days?: number;
    }) =>
      itemsService.upsertPickMethodWithShelfLife(db, {
        itemId,
        locationId: ids.location,
        companyId: ids.company,
        userId: "system",
        shelfLife
      });
    const policy = () =>
      db
        .selectFrom("itemShelfLife")
        .select(["mode", "days"])
        .where("itemId", "=", itemId)
        .executeTakeFirst();

    await card({ mode: "Fixed Duration", days: 30 });
    expect(await policy()).toEqual({ mode: "Fixed Duration", days: 30 });

    await card({ mode: "NotManaged" });
    expect(await policy()).toBeUndefined();
  });

  test("saves an item's storage type from the inventory card, refuses another company's, and clears it", async () => {
    const readableId = `${prefix}-MAT-CARD-STORAGE`;
    const created = await items.createMaterial(ctx(), material(readableId));
    expect(created).toBeOk();
    const itemId = created.unwrap()!.id;
    // Opening the inventory card initializes the pick method before the first save.
    const initialized = await itemsService.initializePickMethod(client, {
      itemId,
      companyId: ids.company,
      locationId: ids.location,
      createdBy: "system"
    });
    expect(initialized.error).toBeNull();
    const { ours, theirs } = await storageTypes("card");
    const card = (storageTypeId: string | null) =>
      itemsService.upsertPickMethodWithShelfLife(db, {
        itemId,
        locationId: ids.location,
        companyId: ids.company,
        userId: "system",
        shelfLife: { mode: "NotManaged" },
        storageTypeId
      });
    const storageType = () =>
      db
        .selectFrom("itemStorage")
        .select("storageTypeId")
        .where("itemId", "=", itemId)
        .where("companyId", "=", ids.company)
        .executeTakeFirst();

    await card(ours);
    expect(await storageType()).toEqual({ storageTypeId: ours });

    await expect(card(theirs)).rejects.toThrow("Storage type not found");
    expect(await storageType()).toEqual({ storageTypeId: ours });

    await card(null);
    expect(await storageType()).toBeUndefined();
  });

  test("rolls the whole create back when the shelf life is refused, and the ID stays free", async () => {
    const readableId = `${prefix}-MAT-SHELFLIFE`;

    // A new material has no recipe, so no process can trigger its shelf life.
    const refused = await items.createMaterial(ctx(), {
      ...material(readableId),
      itemTrackingType: "Batch",
      defaultStorageUnitId: ids.storageUnit,
      shelfLifeMode: "Fixed Duration",
      shelfLifeDays: 30,
      shelfLifeTriggerProcessId: `${prefix}-no-such-process`
    });

    expect(refused).toBeRefused({ category: "rule" });
    expect(await revisionsOf(readableId)).toEqual([]);
    expect(await materialRowExists(readableId)).toBe(false);

    const retried = await items.createMaterial(ctx(), {
      ...material(readableId),
      itemTrackingType: "Batch",
      shelfLifeMode: "Fixed Duration",
      shelfLifeDays: 30
    });
    expect(retried).toBeOk();
  });

  test("rolls a whole update back when its shelf life is refused", async () => {
    const readableId = `${prefix}-MAT-UPDATE-SHELFLIFE`;
    const created = await items.createMaterial(ctx(), {
      ...material(readableId),
      unitCost: 5
    });
    expect(created).toBeOk();
    const itemId = created.unwrap()!.id;

    const { id: _readableId, ...fields } = material(readableId);
    const refused = await items.updateMaterial(ctx(), {
      ...fields,
      id: itemId,
      name: "Aluminum plate offcuts",
      unitCost: 9,
      defaultStorageUnitId: ids.storageUnit,
      shelfLifeMode: "Fixed Duration",
      shelfLifeDays: 30,
      shelfLifeTriggerProcessId: `${prefix}-no-such-process`
    });

    expect(refused).toBeRefused({ category: "rule" });
    expect(await revisionsOf(readableId)).toEqual([
      { revision: "0", unitCost: 5 }
    ]);
    expect(
      await db
        .selectFrom("item")
        .select("name")
        .where("id", "=", itemId)
        .executeTakeFirstOrThrow()
    ).toEqual({ name: "Aluminum plate" });
    expect(
      await db
        .selectFrom("pickMethod")
        .select("itemId")
        .where("itemId", "=", itemId)
        .execute()
    ).toEqual([]);
  });

  test("refuses a create of an ID another create holds, and adds no revision", async ({
    connect
  }) => {
    const readableId = `${prefix}-MAT-RACE`;
    const holder = await connect();
    const monitor = await connect();
    const held = signal();
    const release = signal();
    let holding: Promise<void> | undefined;
    let creating: ReturnType<typeof items.createMaterial> | undefined;
    try {
      // The first create holds the ID's lock and has written its revision.
      holding = holder.transaction().execute(async (trx) => {
        await itemsService.lockMaterialReadableId(trx, ids.company, readableId);
        await trx
          .insertInto("item")
          .values({
            readableId,
            revision: "A",
            name: "Aluminum plate",
            type: "Material",
            itemTrackingType: "Inventory",
            unitOfMeasureCode: "EA",
            companyId: ids.company,
            createdBy: "system"
          })
          .execute();
        held.resolve();
        await release.promise;
      });
      void holding.catch(() => {});
      await Promise.race([held.promise, holding]);

      creating = items.createMaterial(ctx(), {
        ...material(readableId),
        sizes: ["B"]
      });
      await waitForBlockedConnection(monitor, await backendPid(db));
      release.resolve();
      await holding;

      const result = await creating;
      expect(result).toBeRefused({ category: "rule" });
      expect(
        (await revisionsOf(readableId)).map((row) => row.revision)
      ).toEqual(["A"]);
      expect(await materialRowExists(readableId)).toBe(false);
    } finally {
      release.resolve();
      await holding?.catch(() => {});
      await creating?.catch(() => {});
    }
  });

  test("refuses a rename to an ID a create holds, and keeps the material's ID", async ({
    connect
  }) => {
    const source = `${prefix}-MAT-RENAME-SRC`;
    const target = `${prefix}-MAT-RENAME-NEW`;
    const created = await items.createMaterial(ctx(), material(source));
    expect(created).toBeOk();
    const holder = await connect();
    const monitor = await connect();
    const held = signal();
    const release = signal();
    let holding: Promise<void> | undefined;
    let renaming: ReturnType<typeof items.updateMaterial> | undefined;
    try {
      // A create of the target ID holds its lock and has written its revision.
      holding = holder.transaction().execute(async (trx) => {
        await itemsService.lockMaterialReadableId(trx, ids.company, target);
        await trx
          .insertInto("item")
          .values({
            readableId: target,
            revision: "A",
            name: "Aluminum plate",
            type: "Material",
            itemTrackingType: "Inventory",
            unitOfMeasureCode: "EA",
            companyId: ids.company,
            createdBy: "system"
          })
          .execute();
        held.resolve();
        await release.promise;
      });
      void holding.catch(() => {});
      await Promise.race([held.promise, holding]);

      const { id: _readableId, ...fields } = material(source);
      renaming = items.updateMaterial(ctx(), {
        ...fields,
        id: created.unwrap()!.id,
        readableId: target
      });
      await waitForBlockedConnection(monitor, await backendPid(db));
      release.resolve();
      await holding;

      const result = await renaming;
      expect(result).toBeRefused({ category: "rule" });
      expect((await revisionsOf(source)).map((row) => row.revision)).toEqual([
        "0"
      ]);
      expect((await revisionsOf(target)).map((row) => row.revision)).toEqual([
        "A"
      ]);
      expect(await materialRowExists(source)).toBe(true);
    } finally {
      release.resolve();
      await holding?.catch(() => {});
      await renaming?.catch(() => {});
    }
  });

  test("refuses a new revision of a material renamed while it waited, and adds none", async ({
    connect
  }) => {
    const source = `${prefix}-MAT-REVISION-SRC`;
    const target = `${prefix}-MAT-REVISION-NEW`;
    const created = await items.createMaterial(ctx(), material(source));
    expect(created).toBeOk();
    const sourceItem = await itemsService.getItem(client, created.unwrap()!.id);
    expect(sourceItem.error).toBeNull();
    const holder = await connect();
    const monitor = await connect();
    const held = signal();
    const release = signal();
    let holding: Promise<void> | undefined;
    let revising: ReturnType<typeof itemsService.createRevision> | undefined;
    try {
      // A rename holds both IDs' locks and has moved the rows to the new ID.
      holding = holder.transaction().execute(async (trx) => {
        await itemsService.lockMaterialReadableIds(trx, ids.company, [
          source,
          target
        ]);
        await trx
          .updateTable("material")
          .set({ id: target })
          .where("id", "=", source)
          .where("companyId", "=", ids.company)
          .execute();
        await trx
          .updateTable("item")
          .set({ readableId: target })
          .where("readableId", "=", source)
          .where("companyId", "=", ids.company)
          .where("type", "=", "Material")
          .execute();
        held.resolve();
        await release.promise;
      });
      void holding.catch(() => {});
      await Promise.race([held.promise, holding]);

      // The revision was read before the rename committed.
      revising = itemsService.createRevision(client, db, {
        item: sourceItem.data!,
        revision: "B",
        createdBy: "system"
      });
      await waitForBlockedConnection(monitor, await backendPid(db));
      release.resolve();
      await holding;

      const result = await revising;
      expect(result.error).toMatchObject({ code: SERVICE_RULE_ERROR_CODE });
      expect(await revisionsOf(source)).toEqual([]);
      expect((await revisionsOf(target)).map((row) => row.revision)).toEqual([
        "0"
      ]);
    } finally {
      release.resolve();
      await holding?.catch(() => {});
      await revising?.catch(() => {});
    }
  });
});

describe("creating a part, tool or consumable", () => {
  const item = (id: string) => ({
    id,
    name: "Gloves",
    replenishmentSystem: "Buy" as const,
    defaultMethodType: "Pull from Inventory" as const,
    itemTrackingType: "Batch" as const,
    unitOfMeasureCode: "EA"
  });
  const creates = [
    [
      "createPart",
      (id: string, sent: object = {}) =>
        items.createPart(ctx(), { ...item(id), revision: "0", ...sent })
    ],
    [
      "createTool",
      (id: string, sent: object = {}) =>
        items.createTool(ctx(), { ...item(id), revision: "0", ...sent })
    ],
    [
      "createConsumable",
      (id: string, sent: object = {}) =>
        items.createConsumable(ctx(), { ...item(id), ...sent })
    ]
  ] as const;

  const itemsNumbered = async (readableId: string) =>
    db
      .selectFrom("item")
      .select("id")
      .where("readableId", "=", readableId)
      .where("companyId", "=", ids.company)
      .execute();

  test.each(creates)(
    "%s clears custom fields when a blank form reuses the number of a deleted item",
    async (name, create) => {
      const table = {
        createPart: "part",
        createTool: "tool",
        createConsumable: "consumable"
      } as const;
      const id = `${prefix}-${name}-REUSED`;
      await db
        .insertInto(table[name])
        .values({
          id,
          companyId: ids.company,
          createdBy: "system",
          customFields: JSON.stringify({ discontinued: "yes" })
        })
        .execute();
      const result = await create(id, {
        customFields: setCustomFields(new FormData(), { isCreate: true })
      });
      expect(result).toBeOk();
      expect(
        await db
          .selectFrom(table[name])
          .select("customFields")
          .where("companyId", "=", ids.company)
          .where("id", "=", id)
          .executeTakeFirstOrThrow()
      ).toEqual({ customFields: {} });
    }
  );

  test.each(creates)(
    "%s rolls the whole create back when the shelf life is refused, and the number stays free",
    async (name, create) => {
      const readableId = `${prefix}-${name}-SHELFLIFE`;

      // A new item has no recipe, so no process can trigger its shelf life.
      const refused = await create(readableId, {
        unitCost: 4,
        defaultStorageUnitId: ids.storageUnit,
        shelfLifeMode: "Fixed Duration",
        shelfLifeDays: 30,
        shelfLifeTriggerProcessId: `${prefix}-no-such-process`
      });

      expect(refused).toBeRefused({ category: "rule" });
      expect(await itemsNumbered(readableId)).toEqual([]);

      const retried = await create(readableId, {
        shelfLifeMode: "Fixed Duration",
        shelfLifeDays: 30
      });
      expect(retried).toBeOk();
      expect(await itemsNumbered(readableId)).toEqual([
        { id: retried.unwrap()!.id }
      ]);
    }
  );

  test.each(creates)(
    "%s refuses another company's item group, and adds no item",
    async (name, create) => {
      const readableId = `${prefix}-${name}-FOREIGN-GROUP`;

      const result = await create(readableId, {
        postingGroupId: ids.otherPostingGroup
      });

      expect(result).toBeRefused({ category: "rule" });
      expect(await itemsNumbered(readableId)).toEqual([]);
    }
  );

  test.each(creates)(
    "%s saves the item group, unit cost and default storage unit",
    async (name, create) => {
      const readableId = `${prefix}-${name}-SETUP`;

      const result = await create(readableId, {
        postingGroupId: ids.postingGroup,
        unitCost: 4,
        defaultStorageUnitId: ids.storageUnit
      });

      expect(result).toBeOk();
      expect(
        await db
          .selectFrom("item")
          .innerJoin("itemCost", "itemCost.itemId", "item.id")
          .innerJoin("pickMethod", "pickMethod.itemId", "item.id")
          .select([
            "item.id",
            "itemCost.itemPostingGroupId",
            "itemCost.unitCost",
            "pickMethod.defaultStorageUnitId"
          ])
          .where("item.readableId", "=", readableId)
          .where("item.companyId", "=", ids.company)
          .execute()
      ).toEqual([
        {
          id: result.unwrap()!.id,
          itemPostingGroupId: ids.postingGroup,
          unitCost: 4,
          defaultStorageUnitId: ids.storageUnit
        }
      ]);
    }
  );
});
