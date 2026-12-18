// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An issue item's quantity: who may set it, and how linked units grow it.
import { createCompany, USER, seedBatch } from "@tests/helpers/company";
import { type Db } from "@tests/helpers/database";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  linkEntitiesToIssueItemRow,
  updateIssueItemQuantity
} from "~/modules/quality/quality.service";

/** An In Progress issue with one empty row of the fixture's part. */
async function createIssue(db: Db) {
  const f = await createCompany(db);
  const issueId = `${f.prefix}-issue`;
  const rowId = `${f.prefix}-row`;
  await seedBatch(f, async (trx) => {
    const type = await trx
      .insertInto("nonConformanceType")
      .values({ name: "Damage", companyId: f.companyId, createdBy: USER })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("nonConformance")
      .values({
        id: issueId,
        nonConformanceId: issueId,
        name: "Damaged brackets",
        source: "Internal",
        status: "In Progress",
        locationId: f.locationId,
        nonConformanceTypeId: type.id!,
        openDate: f.today,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  const addRow = (id: string, createdAt: string) =>
    seedBatch(f, (trx) =>
      trx
        .insertInto("nonConformanceItem")
        .values({
          id,
          nonConformanceId: issueId,
          itemId: f.partId,
          quantity: 0,
          createdAt,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
  await addRow(rowId, "2026-02-01T00:00:00Z");
  const unit = async (quantity: number) => {
    const id = crypto.randomUUID();
    await seedBatch(f, (trx) =>
      trx
        .insertInto("trackedEntity")
        .values({
          id,
          quantity,
          sourceDocument: "Item",
          sourceDocumentId: f.partId,
          itemId: f.partId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
    return { id, quantity };
  };
  return {
    ...f,
    issueId,
    rowId,
    addRow,
    unit,
    edit: (
      quantity: number,
      expectedQuantity: number,
      { db = f.db, companyId = f.companyId } = {}
    ) =>
      updateIssueItemQuantity(db, {
        id: rowId,
        companyId,
        userId: USER,
        quantity,
        expectedQuantity
      }),
    link: (
      entities: { id: string; quantity: number }[],
      fallbackQuantity?: number
    ) =>
      f.db.transaction().execute((trx) =>
        linkEntitiesToIssueItemRow(trx, {
          nonConformanceId: issueId,
          companyId: f.companyId,
          userId: USER,
          itemId: f.partId,
          entities,
          fallbackQuantity
        })
      ),
    rows: async () =>
      (
        await f.db
          .selectFrom("nonConformanceItem")
          .select(["id", "quantity"])
          .where("nonConformanceId", "=", issueId)
          .orderBy("id")
          .execute()
      ).map(({ id, quantity }) => ({ id, quantity: Number(quantity) })),
    links: () =>
      f.db
        .selectFrom("nonConformanceItemTrackedEntity")
        .select(["nonConformanceItemId", "trackedEntityId", "quantity"])
        .where("nonConformanceId", "=", issueId)
        .orderBy("trackedEntityId")
        .execute()
  };
}

test("an older save that completes after a newer one is refused", async ({
  db
}) => {
  const issue = await createIssue(db);
  expect((await issue.edit(7, 0)).error).toBeNull();
  expect((await issue.edit(5, 0)).error?.message).toMatch(
    /changed since the page loaded/
  );
  expect(await issue.rows()).toEqual([{ id: issue.rowId, quantity: 7 }]);
});

test("the quantity of a linked, inspected or closed issue's row, or another company's, is not edited", async ({
  db
}) => {
  const issue = await createIssue(db);
  const other = await createIssue(db);
  expect(
    (await issue.edit(4, 0, { companyId: other.companyId })).error?.message
  ).toBe("Issue item not found");

  const inspection = `${issue.prefix}-inspection`;
  await seedBatch(issue, async (trx) => {
    // The inspection itself is not read.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("nonConformanceInspection")
      .values({
        id: inspection,
        nonConformanceId: issue.issueId,
        inspectionId: inspection,
        companyId: issue.companyId,
        createdBy: USER
      })
      .execute();
  });
  expect((await issue.edit(4, 0)).error?.message).toMatch(/inspection lot/);
  await seedBatch(issue, (trx) =>
    trx
      .deleteFrom("nonConformanceInspection")
      .where("id", "=", inspection)
      .execute()
  );

  await seedBatch(issue, (trx) =>
    trx
      .updateTable("nonConformance")
      .set({ status: "Closed" })
      .where("id", "=", issue.issueId)
      .execute()
  );
  expect((await issue.edit(4, 0)).error?.message).toMatch(/closed issue/);
  await seedBatch(issue, (trx) =>
    trx
      .updateTable("nonConformance")
      .set({ status: "In Progress" })
      .where("id", "=", issue.issueId)
      .execute()
  );

  await issue.link([await issue.unit(1)]);
  expect((await issue.edit(4, 1)).error?.message).toMatch(
    /linked tracked entities/
  );
  expect(await issue.rows()).toEqual([{ id: issue.rowId, quantity: 1 }]);
});

test("an edit waits for the issue's lock and then sees the unit linked under it", async ({
  connect,
  db
}) => {
  const issue = await createIssue(db);
  const unit = await issue.unit(2);
  const [holder, editor, monitor] = await Promise.all([
    connect(),
    connect(),
    connect()
  ]);
  const pid = await backendPid(editor);
  const edit = await holder.transaction().execute(async (trx) => {
    await sql`SELECT 1 FROM "nonConformance" WHERE "id" = ${issue.issueId} FOR NO KEY UPDATE`.execute(
      trx
    );
    let finished = false;
    const started = issue.edit(5, 0, { db: editor }).finally(() => {
      finished = true;
    });
    await waitUntilBlocked(monitor, await backendPid(trx), pid, () => finished);
    // Not through the row: the edit's own compare-and-set would miss it.
    await trx
      .insertInto("nonConformanceItemTrackedEntity")
      .values({
        nonConformanceItemId: issue.rowId,
        nonConformanceId: issue.issueId,
        trackedEntityId: unit.id,
        quantity: unit.quantity,
        companyId: issue.companyId,
        createdBy: USER
      })
      .execute();
    return { started };
  });
  expect((await edit.started).error?.message).toMatch(
    /linked tracked entities/
  );
  expect(await issue.rows()).toEqual([{ id: issue.rowId, quantity: 0 }]);
});

test("linked units grow the row once each, and a fallback only fills an empty row with no units", async ({
  db
}) => {
  const issue = await createIssue(db);
  await issue.link([], 12);
  expect(await issue.rows()).toEqual([{ id: issue.rowId, quantity: 12 }]);
  await issue.link([], 20);
  expect(await issue.rows()).toEqual([{ id: issue.rowId, quantity: 12 }]);
  await issue.edit(0, 12);

  const [a, b] = [await issue.unit(2), await issue.unit(3)];
  await issue.link([a]);
  await issue.link([a, b]);
  await issue.link([a, b], 12);
  expect(await issue.rows()).toEqual([{ id: issue.rowId, quantity: 5 }]);
  expect(await issue.links()).toEqual(
    [a, b]
      .map(({ id, quantity }) => ({
        nonConformanceItemId: issue.rowId,
        trackedEntityId: id,
        quantity
      }))
      .sort((x, y) => (x.trackedEntityId < y.trackedEntityId ? -1 : 1))
  );
});

test("units link onto the oldest of a split item's rows, or onto a new row", async ({
  db
}) => {
  const issue = await createIssue(db);
  const oldest = `${issue.prefix}-zz-oldest`;
  await issue.addRow(oldest, "2026-01-01T00:00:00Z");
  await issue.link([await issue.unit(4)]);
  expect(await issue.rows()).toEqual([
    { id: issue.rowId, quantity: 0 },
    { id: oldest, quantity: 4 }
  ]);

  await seedBatch(issue, async (trx) => {
    await trx
      .deleteFrom("nonConformanceItemTrackedEntity")
      .where("nonConformanceId", "=", issue.issueId)
      .execute();
    await trx
      .deleteFrom("nonConformanceItem")
      .where("nonConformanceId", "=", issue.issueId)
      .execute();
  });
  await issue.link([await issue.unit(4)]);
  expect(await issue.rows()).toEqual([{ id: expect.any(String), quantity: 4 }]);
});
