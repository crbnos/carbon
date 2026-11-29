// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An issue item's quantity: who may set it, and how linked units grow it.
import { sql } from "kysely";
import { expect, it } from "vitest";
import {
  linkEntitiesToIssueItemRow,
  updateIssueItemQuantity
} from "~/modules/quality/quality.service";
import {
  alwaysPostFixture,
  type Fixture,
  seed,
  USER
} from "./fixtures/always-post";
import {
  connectLocalTestDatabase,
  hasLocalDatabase
} from "./fixtures/local-database";
import { backendPid, waitUntilBlocked } from "./fixtures/row-lock-race";

/** An In Progress issue with one empty row of the fixture's part. */
async function issueFixture() {
  const f = await alwaysPostFixture();
  const issueId = `${f.prefix}-issue`;
  const rowId = `${f.prefix}-row`;
  await seed(f, async (trx) => {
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
    seed(f, (trx) =>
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
    await seed(f, (trx) =>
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

type IssueFixture = Awaited<ReturnType<typeof issueFixture>>;
const issueTest = (name: string, run: (f: IssueFixture) => Promise<void>) =>
  it.skipIf(!hasLocalDatabase)(
    name,
    async () => {
      const f = await issueFixture();
      try {
        await run(f);
      } finally {
        await f.cleanup();
      }
    },
    60_000
  );

issueTest(
  "an older save that completes after a newer one is refused",
  async (f) => {
    expect((await f.edit(7, 0)).error).toBeNull();
    expect((await f.edit(5, 0)).error?.message).toMatch(
      /changed since the page loaded/
    );
    expect(await f.rows()).toEqual([{ id: f.rowId, quantity: 7 }]);
  }
);

issueTest(
  "the quantity of a linked, inspected or closed issue's row, or another company's, is not edited",
  async (f) => {
    const other: Fixture = await alwaysPostFixture();
    try {
      expect(
        (await f.edit(4, 0, { companyId: other.companyId })).error?.message
      ).toBe("Issue item not found");

      const inspection = `${f.prefix}-inspection`;
      await seed(f, async (trx) => {
        // The inspection itself is not read.
        await sql`SET LOCAL session_replication_role = replica`.execute(trx);
        await trx
          .insertInto("nonConformanceInspection")
          .values({
            id: inspection,
            nonConformanceId: f.issueId,
            inspectionId: inspection,
            companyId: f.companyId,
            createdBy: USER
          })
          .execute();
      });
      expect((await f.edit(4, 0)).error?.message).toMatch(/inspection lot/);
      await seed(f, (trx) =>
        trx
          .deleteFrom("nonConformanceInspection")
          .where("id", "=", inspection)
          .execute()
      );

      await seed(f, (trx) =>
        trx
          .updateTable("nonConformance")
          .set({ status: "Closed" })
          .where("id", "=", f.issueId)
          .execute()
      );
      expect((await f.edit(4, 0)).error?.message).toMatch(/closed issue/);
      await seed(f, (trx) =>
        trx
          .updateTable("nonConformance")
          .set({ status: "In Progress" })
          .where("id", "=", f.issueId)
          .execute()
      );

      await f.link([await f.unit(1)]);
      expect((await f.edit(4, 1)).error?.message).toMatch(
        /linked tracked entities/
      );
      expect(await f.rows()).toEqual([{ id: f.rowId, quantity: 1 }]);
    } finally {
      await other.cleanup();
    }
  }
);

issueTest(
  "an edit waits for the issue's lock and then sees the unit linked under it",
  async (f) => {
    const unit = await f.unit(2);
    const [holder, editor, monitor] = await Promise.all([
      connectLocalTestDatabase(),
      connectLocalTestDatabase(),
      connectLocalTestDatabase()
    ]);
    try {
      const pid = await backendPid(editor);
      const edit = await holder.transaction().execute(async (trx) => {
        await sql`SELECT 1 FROM "nonConformance" WHERE "id" = ${f.issueId} FOR NO KEY UPDATE`.execute(
          trx
        );
        let finished = false;
        const started = f.edit(5, 0, { db: editor }).finally(() => {
          finished = true;
        });
        await waitUntilBlocked(
          monitor,
          await backendPid(trx),
          pid,
          () => finished
        );
        // Not through the row: the edit's own compare-and-set would miss it.
        await trx
          .insertInto("nonConformanceItemTrackedEntity")
          .values({
            nonConformanceItemId: f.rowId,
            nonConformanceId: f.issueId,
            trackedEntityId: unit.id,
            quantity: unit.quantity,
            companyId: f.companyId,
            createdBy: USER
          })
          .execute();
        return { started };
      });
      expect((await edit.started).error?.message).toMatch(
        /linked tracked entities/
      );
      expect(await f.rows()).toEqual([{ id: f.rowId, quantity: 0 }]);
    } finally {
      await Promise.all([holder, editor, monitor].map((db) => db.destroy()));
    }
  }
);

issueTest(
  "linked units grow the row once each, and a fallback only fills an empty row with no units",
  async (f) => {
    await f.link([], 12);
    expect(await f.rows()).toEqual([{ id: f.rowId, quantity: 12 }]);
    await f.link([], 20);
    expect(await f.rows()).toEqual([{ id: f.rowId, quantity: 12 }]);
    await f.edit(0, 12);

    const [a, b] = [await f.unit(2), await f.unit(3)];
    await f.link([a]);
    await f.link([a, b]);
    await f.link([a, b], 12);
    expect(await f.rows()).toEqual([{ id: f.rowId, quantity: 5 }]);
    expect(await f.links()).toEqual(
      [a, b]
        .map(({ id, quantity }) => ({
          nonConformanceItemId: f.rowId,
          trackedEntityId: id,
          quantity
        }))
        .sort((x, y) => (x.trackedEntityId < y.trackedEntityId ? -1 : 1))
    );
  }
);

issueTest(
  "units link onto the oldest of a split item's rows, or onto a new row",
  async (f) => {
    const oldest = `${f.prefix}-zz-oldest`;
    await f.addRow(oldest, "2026-01-01T00:00:00Z");
    await f.link([await f.unit(4)]);
    expect(await f.rows()).toEqual([
      { id: f.rowId, quantity: 0 },
      { id: oldest, quantity: 4 }
    ]);

    await seed(f, async (trx) => {
      await trx
        .deleteFrom("nonConformanceItemTrackedEntity")
        .where("nonConformanceId", "=", f.issueId)
        .execute();
      await trx
        .deleteFrom("nonConformanceItem")
        .where("nonConformanceId", "=", f.issueId)
        .execute();
    });
    await f.link([await f.unit(4)]);
    expect(await f.rows()).toEqual([{ id: expect.any(String), quantity: 4 }]);
  }
);
