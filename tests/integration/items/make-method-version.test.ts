// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The
// copy runs as the system through the database, so a copy failure is made
// real by refusing the step slide insert (`withRefusedWrites`).

import { createServiceContext } from "@carbon/api/service-fn.server";
import { claimsFor } from "@carbon/database/access";
import { type Company, seed, USER } from "@tests/helpers/company";
import "~/modules/carbon.server";
import { withRefusedWrites } from "@tests/helpers/database";
import { employeeSession } from "@tests/helpers/session";
import {
  getTestAnonClient,
  getTestServiceRoleClient
} from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  activateMethodVersion,
  createMethodVersion
} from "~/modules/items/items.server";
import {
  createChangeNoticeDraftMethod,
  createMakeMethodVersion
} from "~/modules/items/items.service";
import {
  ensureDraftMakeMethod,
  removeManualMethodLines
} from "~/modules/settings/settings.service";
import { action as activate } from "~/routes/x+/items+/methods+/versions.activate.$id";

const system = getTestServiceRoleClient();
const refused = getTestAnonClient();

const PINS = [
  { id: "pin-1", x: 0.25, y: 0.5, color: "#ef4444" },
  { id: "pin-2", x: 0.7, y: 0.75, color: "#ef4444", label: "Torque" }
];

async function sourceMethod(company: Company, status: "Draft" | "Active") {
  const method = await company.db
    .selectFrom("makeMethod")
    .select("id")
    .where("itemId", "=", company.assemblyId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const processId = `${company.prefix}-process`;
  await seed(company, async (trx) => {
    await trx
      .updateTable("makeMethod")
      .set({ status })
      .where("id", "=", method.id)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .insertInto("process")
      .values({
        id: processId,
        name: "Assemble",
        defaultStandardFactor: "Hours/Piece",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    const operation = await trx
      .insertInto("methodOperation")
      .values({
        makeMethodId: method.id,
        processId,
        description: "Assemble",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const step = await trx
      .insertInto("methodOperationStep")
      .values({
        operationId: operation.id,
        name: "Check the bracket",
        type: "Task",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("methodOperationStepSlide")
      .values({
        stepId: step.id,
        imagePath: `${company.companyId}/step.png`,
        annotations: JSON.stringify(PINS),
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("methodMaterial")
      .values({
        makeMethodId: method.id,
        itemId: company.partId,
        itemType: "Part",
        quantity: 2,
        unitOfMeasureCode: "EA",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return method.id;
}

async function versions(company: Company) {
  return company.db
    .selectFrom("makeMethod")
    .select(["id", "version", "status"])
    .where("itemId", "=", company.assemblyId)
    .where("companyId", "=", company.companyId)
    .orderBy("version")
    .execute();
}

async function copied(company: Company, makeMethodId: string) {
  const materials = await company.db
    .selectFrom("methodMaterial")
    .select("id")
    .where("makeMethodId", "=", makeMethodId)
    .where("companyId", "=", company.companyId)
    .execute();
  const slides = await company.db
    .selectFrom("methodOperationStepSlide as slide")
    .innerJoin("methodOperationStep as step", "step.id", "slide.stepId")
    .innerJoin(
      "methodOperation as operation",
      "operation.id",
      "step.operationId"
    )
    .select("slide.annotations")
    .where("operation.makeMethodId", "=", makeMethodId)
    .where("slide.companyId", "=", company.companyId)
    .execute();
  return {
    materials: materials.length,
    annotations: slides.map((slide) => slide.annotations)
  };
}

// Every line in the company, on any method: rolled-back copies leave none.
async function companyLines(company: Company) {
  const count = async (
    table: "methodMaterial" | "methodOperation" | "methodOperationStep"
  ) =>
    (
      await company.db
        .selectFrom(table)
        .select((eb) => eb.fn.countAll<number>().as("count"))
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).count;
  return {
    materials: Number(await count("methodMaterial")),
    operations: Number(await count("methodOperation")),
    steps: Number(await count("methodOperationStep"))
  };
}

// The operation and its step are copied before the slide, so a refused slide
// insert fails the copy after it has written rows into the new version.
async function withFailingSlideCopy(company: Company, fn: () => Promise<void>) {
  const sources = await company.db
    .selectFrom("methodOperationStepSlide")
    .select("stepId")
    .where("companyId", "=", company.companyId)
    .execute();
  await withRefusedWrites(
    company.db,
    "methodOperationStepSlide",
    sql`"companyId" = ${sql.lit(company.companyId)} AND "stepId" NOT IN (${sql.join(
      sources.map((slide) => sql.lit(slide.stepId))
    )})`,
    fn
  );
}

const version = (
  company: Company,
  copyFromId: string,
  options: { activate?: boolean; changeOrderId?: string } = {}
) => ({
  copyFromId,
  version: 2,
  ...options,
  companyId: company.companyId,
  createdBy: USER
});

test("copies the source and sets a Draft source Active", async ({
  db,
  company,
  client
}) => {
  const source = await sourceMethod(company, "Draft");

  const result = await createMakeMethodVersion(
    system,
    db,
    version(company, source, { activate: true })
  );

  expect(result.error).toBeNull();
  const draftId = result.data!.id;
  expect(result.data).toMatchObject({
    itemId: company.assemblyId,
    type: "Part"
  });
  expect(await versions(company)).toEqual([
    { id: source, version: 1, status: "Active" },
    { id: draftId, version: 2, status: "Draft" }
  ]);
  expect(await copied(company, draftId)).toEqual({
    materials: 1,
    annotations: [PINS]
  });
});

test("rolls back the version, the activation and the copied lines when the copy fails", async ({
  db,
  company,
  client
}) => {
  const source = await sourceMethod(company, "Draft");
  const before = await companyLines(company);

  await withFailingSlideCopy(company, async () => {
    const result = await createMakeMethodVersion(
      system,
      db,
      version(company, source, { activate: true })
    );
    expect(result.error).toMatchObject({ status: 500 });
  });

  expect(await versions(company)).toEqual([
    { id: source, version: 1, status: "Draft" }
  ]);
  expect(await companyLines(company)).toEqual(before);
});

test("leaves an Active source Active when the copy fails", async ({
  db,
  company,
  client
}) => {
  const source = await sourceMethod(company, "Active");

  await withFailingSlideCopy(company, async () => {
    const result = await createMakeMethodVersion(
      system,
      db,
      version(company, source, { activate: true })
    );
    expect(result.error).toMatchObject({ status: 500 });
  });

  expect(await versions(company)).toEqual([
    { id: source, version: 1, status: "Active" }
  ]);
});

test("joins a transaction it is handed, and rolls back with it", async ({
  db,
  company,
  client
}) => {
  const source = await sourceMethod(company, "Draft");
  const before = await companyLines(company);

  await expect(
    db.transaction().execute(async (trx) => {
      const result = await createMakeMethodVersion(
        system,
        trx,
        version(company, source, { activate: true })
      );
      expect(result.error).toBeNull();
      throw new Error("the caller's later write failed");
    })
  ).rejects.toThrow("the caller's later write failed");

  expect(await versions(company)).toEqual([
    { id: source, version: 1, status: "Draft" }
  ]);
  expect(await companyLines(company)).toEqual(before);
});

test("writes nothing for a caller who cannot read the version", async ({
  db,
  company,
  client
}) => {
  const source = await sourceMethod(company, "Draft");

  const result = await createMakeMethodVersion(
    refused,
    db,
    version(company, source, { activate: true })
  );

  // The anonymous caller reads no version to copy.
  expect(result.error).toMatchObject({ code: "PGRST116" });
  expect(await versions(company)).toEqual([
    { id: source, version: 1, status: "Draft" }
  ]);
});

/** The operation's context, as the system on behalf of the test user. */
function contextOf(company: Company) {
  return createServiceContext({
    actor: { type: "system", onBehalfOf: USER },
    company: { id: company.companyId, groupId: company.groupId },
    caller: system,
    system: () => system,
    pg: () => company.db,
    kv: () => {
      throw new Error("Creating a version reads no cache");
    }
  });
}

test("refuses to set Active a version other than the one copied", async ({
  company,
  client
}) => {
  const source = await sourceMethod(company, "Draft");

  const result = await createMethodVersion(contextOf(company), {
    copyFromId: source,
    activeVersionId: `${company.prefix}-other`,
    version: 2
  });

  expect(result.error?.category).toBe("rule");
  expect(await versions(company)).toEqual([
    { id: source, version: 1, status: "Draft" }
  ]);
});

test("reports a failed copy as internal", async ({ company, client }) => {
  const source = await sourceMethod(company, "Draft");

  await withFailingSlideCopy(company, async () => {
    const result = await createMethodVersion(contextOf(company), {
      copyFromId: source,
      activeVersionId: source,
      version: 2
    });
    expect(result.error).toMatchObject({
      category: "internal",
      message: "Failed to create new version"
    });
  });

  expect(await versions(company)).toEqual([
    { id: source, version: 1, status: "Draft" }
  ]);
});

async function changeNotice(company: Company) {
  return company.db
    .insertInto("changeOrder")
    .values({
      changeOrderId: `${company.prefix}-CN-${crypto.randomUUID().slice(0, 8)}`,
      name: "Swap the bracket",
      openDate: "2026-10-22",
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
}

test("a Version change notice activates a Draft base and owns its new Draft", async ({
  db,
  company,
  client
}) => {
  const source = await sourceMethod(company, "Draft");
  const notice = await changeNotice(company);

  const result = await createChangeNoticeDraftMethod(system, db, {
    changeNoticeId: notice.id,
    itemId: company.assemblyId,
    changeType: "Version",
    companyId: company.companyId,
    userId: USER
  });

  expect(result.error).toBeNull();
  const draftId = result.data!.draftMakeMethodId!;
  expect(result.data).toMatchObject({ baseMakeMethodId: source });
  expect(await versions(company)).toEqual([
    { id: source, version: 1, status: "Active" },
    { id: draftId, version: 2, status: "Draft" }
  ]);
  const draft = await db
    .selectFrom("makeMethod")
    .select("changeOrderId")
    .where("id", "=", draftId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(draft.changeOrderId).toBe(notice.id);
  expect(await copied(company, draftId)).toEqual({
    materials: 1,
    annotations: [PINS]
  });
});

test("a failed copy leaves a Version change notice no Draft and the base a Draft", async ({
  db,
  company,
  client
}) => {
  const source = await sourceMethod(company, "Draft");
  const notice = await changeNotice(company);

  await withFailingSlideCopy(company, async () => {
    const result = await createChangeNoticeDraftMethod(system, db, {
      changeNoticeId: notice.id,
      itemId: company.assemblyId,
      changeType: "Version",
      companyId: company.companyId,
      userId: USER
    });
    expect(result.error).toMatchObject({ status: 500 });
  });

  expect(await versions(company)).toEqual([
    { id: source, version: 1, status: "Draft" }
  ]);
});

// The source's one line, owned by an earlier Onshape push. Line ownership rows
// carry no externalId, as `insertOwnedMethodLines` writes them.
async function ownSourceLine(company: Company, sourceId: string) {
  const line = await company.db
    .selectFrom("methodMaterial")
    .select("id")
    .where("makeMethodId", "=", sourceId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  await company.db
    .insertInto("externalIntegrationMapping")
    .values({
      entityType: "methodMaterial",
      entityId: line.id,
      integration: ONSHAPE_V2,
      metadata: JSON.stringify({ makeMethodId: sourceId }),
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
}

const ONSHAPE_V2 = "onshape-v2";

async function onshapeMappings(company: Company) {
  return company.db
    .selectFrom("externalIntegrationMapping")
    .select(["entityType", "entityId", "metadata"])
    .where("companyId", "=", company.companyId)
    .where("integration", "=", ONSHAPE_V2)
    .orderBy("entityType")
    .orderBy("createdAt")
    .execute();
}

test("the Onshape Draft carries line ownership and its marker with the copy", async ({
  db,
  company,
  client
}) => {
  const source = await sourceMethod(company, "Active");
  await ownSourceLine(company, source);

  const result = await ensureDraftMakeMethod(system, db, {
    itemId: company.assemblyId,
    activeMethodId: source,
    companyId: company.companyId,
    userId: USER,
    reusableDraft: null
  });

  expect(result).toMatchObject({ ok: true, created: true, version: 2 });
  const draftId = (result as { id: string }).id;
  expect(await versions(company)).toEqual([
    { id: source, version: 1, status: "Active" },
    { id: draftId, version: 2, status: "Draft" }
  ]);
  const copiedLine = await db
    .selectFrom("methodMaterial")
    .select("id")
    .where("makeMethodId", "=", draftId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const mappings = await onshapeMappings(company);
  expect(mappings).toHaveLength(3);
  expect(mappings).toEqual(
    expect.arrayContaining([
      {
        entityType: "makeMethod",
        entityId: draftId,
        metadata: { sourceMethodId: source, itemId: company.assemblyId }
      },
      {
        entityType: "methodMaterial",
        entityId: copiedLine.id,
        metadata: { makeMethodId: draftId }
      }
    ])
  );
});

test("the Onshape Draft leaves nothing behind when its marker cannot be written", async ({
  db,
  company,
  client
}) => {
  const source = await sourceMethod(company, "Active");
  await ownSourceLine(company, source);
  const before = {
    lines: await companyLines(company),
    mappings: await onshapeMappings(company)
  };

  await withRefusedWrites(
    db,
    "externalIntegrationMapping",
    sql`"companyId" = ${sql.lit(company.companyId)} AND "entityType" = 'makeMethod'`,
    async () => {
      const result = await ensureDraftMakeMethod(system, db, {
        itemId: company.assemblyId,
        activeMethodId: source,
        companyId: company.companyId,
        userId: USER,
        reusableDraft: null
      });
      expect(result).toMatchObject({ ok: false });
    }
  );

  expect(await versions(company)).toEqual([
    { id: source, version: 1, status: "Active" }
  ]);
  expect({
    lines: await companyLines(company),
    mappings: await onshapeMappings(company)
  }).toEqual(before);
});

async function methodLines(company: Company, makeMethodId: string) {
  return company.db
    .selectFrom("methodMaterial")
    .select("id")
    .where("makeMethodId", "=", makeMethodId)
    .where("companyId", "=", company.companyId)
    .execute()
    .then((rows) => rows.map((row) => row.id).sort());
}

test("the Onshape Draft names the copy of each line a review asks to remove", async ({
  db,
  company
}) => {
  const source = await sourceMethod(company, "Active");
  const [sourceLine] = await methodLines(company, source);

  const result = await ensureDraftMakeMethod(system, db, {
    itemId: company.assemblyId,
    activeMethodId: source,
    companyId: company.companyId,
    userId: USER,
    reusableDraft: null,
    mapLineIds: [sourceLine!]
  });

  expect(result).toMatchObject({ ok: true, created: true });
  const draftId = (result as { id: string }).id;
  const [copiedLine] = await methodLines(company, draftId);
  expect([
    ...(result as { copiedLineIds: Map<string, string> }).copiedLineIds
  ]).toEqual([[sourceLine, copiedLine]]);
});

// Hand lines on the Draft: one plain, one an Onshape push owns.
async function draftWithHandLines(company: Company) {
  const draft = await sourceMethod(company, "Draft");
  await seed(company, async (trx) => {
    await trx
      .insertInto("methodMaterial")
      .values(
        [1, 3].map((quantity) => ({
          makeMethodId: draft,
          itemId: company.partId,
          itemType: "Part" as const,
          quantity,
          unitOfMeasureCode: "EA",
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  const byQuantity = new Map(
    (
      await company.db
        .selectFrom("methodMaterial")
        .select(["id", "quantity"])
        .where("makeMethodId", "=", draft)
        .where("companyId", "=", company.companyId)
        .execute()
    ).map((row) => [Number(row.quantity), row.id])
  );
  // `sourceMethod` wrote the quantity 2 line.
  const [first, second, third] = [1, 2, 3].map((q) => byQuantity.get(q));
  await company.db
    .insertInto("externalIntegrationMapping")
    .values({
      entityType: "methodMaterial",
      entityId: third!,
      integration: ONSHAPE_V2,
      metadata: JSON.stringify({ makeMethodId: draft }),
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  return { draft, plain: [first!, second!], owned: third! };
}

test("a push removes a repeated hand line from its Draft, never an owned line or another method's", async ({
  db,
  company
}) => {
  const { draft, plain, owned } = await draftWithHandLines(company);

  const result = await removeManualMethodLines(db, {
    companyId: company.companyId,
    lines: [
      { lineId: plain[0]!, makeMethodId: draft },
      { lineId: owned, makeMethodId: draft },
      // A stale review: the line is not on the method it names.
      { lineId: plain[1]!, makeMethodId: `${company.prefix}-other-method` }
    ]
  });

  expect(result).toEqual({ removed: [plain[0]], error: null });
  expect(await methodLines(company, draft)).toEqual([plain[1]!, owned].sort());
});

test("a push never removes a hand line from an Active method", async ({
  db,
  company
}) => {
  const active = await sourceMethod(company, "Active");
  const [line] = await methodLines(company, active);

  const result = await removeManualMethodLines(db, {
    companyId: company.companyId,
    lines: [{ lineId: line!, makeMethodId: active }]
  });

  expect(result).toEqual({ removed: [], error: null });
  expect(await methodLines(company, active)).toEqual([line]);
});

// The route admits Edit on any item page and the activation runs as the
// system: the operation checks the page of the method's own item type.
test("is activated only by someone with Edit on the item type's page", async ({
  db,
  company,
  client
}) => {
  const source = await sourceMethod(company, "Active");
  const draft = await createMakeMethodVersion(
    system,
    db,
    version(company, source)
  );
  const draftId = draft.data!.id;
  const edits = (page: string) =>
    employeeSession(company, [{ module: "Parts", page, level: "Edit" }]);

  const { headers } = await edits("parts.tools");
  const refusal = await activate({
    request: new Request(
      `http://localhost/x/items/methods/versions/activate/${draftId}?methodToReplace=${source}`,
      {
        method: "POST",
        headers: {
          ...headers,
          referer: `http://localhost/x/part/${company.assemblyId}/make/${source}`
        }
      }
    ),
    params: { id: draftId },
    context: {}
  } as unknown as Parameters<typeof activate>[0]);
  expect(refusal).toEqual({
    success: false,
    message: expect.stringMatching(/permission/i)
  });
  expect(await versions(company)).toMatchObject([
    { id: source, status: "Active" },
    { id: draftId, status: "Draft" }
  ]);

  const editor = await edits("parts.parts");
  const activated = await activateMethodVersion(
    createServiceContext({
      actor: {
        type: "user",
        userId: editor.userId,
        role: "employee",
        permissions: claimsFor(
          {
            role: "employee",
            grants: [
              {
                subject: "role",
                module: "Parts",
                page: "parts.parts",
                level: "Edit"
              }
            ]
          },
          company.companyId
        ).permissions
      },
      company: { id: company.companyId, groupId: company.groupId },
      caller: editor.client as never,
      system: () => system as never,
      pg: () => db as never,
      kv: () => {
        throw new Error("No kv in a database test");
      }
    }),
    { id: draftId }
  );
  expect(activated.error).toBeNull();
  expect(await versions(company)).toMatchObject([
    { id: source, status: "Archived" },
    { id: draftId, status: "Active" }
  ]);
});
