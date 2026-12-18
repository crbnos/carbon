// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// An integration that owns an issue's outcome completes it with one
// disposition for every part. It fills only Pending parts, never overwrites a
// disposition a person chose, and closes through the Complete button's rules.

import { createServiceContext } from "@carbon/api/service-fn.server";
import {
  type Company,
  createCompany,
  seedBatch,
  USER
} from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  closeIssue,
  completeIssueWithDisposition
} from "~/modules/quality/quality.service";

type Disposition = "Pending" | "Use As Is" | "Rework" | "Scrap";

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("completing an issue with an integration's disposition", () => {
  let f: Company;
  let other: Company;
  let typeId: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    other = await createCompany(db);
    typeId = `${f.prefix}-type`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("nonConformanceType")
        .values({
          id: typeId,
          name: typeId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("item")
        .values(
          (["Inventory", "Serial"] as const).map((tracking) => ({
            id: `${f.prefix}-item-${tracking}`,
            readableId: `${f.prefix}-${tracking}`.toUpperCase(),
            name: tracking,
            type: "Part" as const,
            itemTrackingType: tracking,
            unitOfMeasureCode: "EA",
            replenishmentSystem: "Buy" as const,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
    });
  });

  const inventoryItem = () => `${f.prefix}-item-Inventory`;

  async function issueWith(
    key: string,
    dispositions: Disposition[],
    overrides: {
      status?: "Registered" | "In Progress" | "Closed";
      approvalRequirements?: "MRB"[];
    } = {}
  ) {
    const issueId = `${f.prefix}-ncr-${key}`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("nonConformance")
        .values({
          id: issueId,
          nonConformanceId: `${f.prefix}-NCR-${key}`.toUpperCase(),
          name: key,
          source: "Internal",
          locationId: f.locationId,
          nonConformanceTypeId: typeId,
          openDate: f.today,
          status: overrides.status ?? "In Progress",
          approvalRequirements: overrides.approvalRequirements ?? [],
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      if (dispositions.length > 0) {
        await trx
          .insertInto("nonConformanceItem")
          .values(
            dispositions.map((disposition) => ({
              nonConformanceId: issueId,
              itemId: inventoryItem(),
              disposition,
              quantity: 1,
              companyId: f.companyId,
              createdBy: USER
            }))
          )
          .execute();
      }
    });
    return issueId;
  }

  function contextOf(
    company: Company,
    client: Parameters<typeof createServiceContext>[0]["caller"],
    db: Db = company.db
  ) {
    return createServiceContext({
      actor: { type: "system", onBehalfOf: USER },
      company: { id: company.companyId, groupId: company.groupId },
      caller: client,
      system: () => client,
      pg: () => db,
      kv: () => {
        throw new Error("Completing an issue reads no cache");
      }
    });
  }

  async function stateOf(issueId: string) {
    const issue = await f.db
      .selectFrom("nonConformance")
      .select("status")
      .where("id", "=", issueId)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    const items = await f.db
      .selectFrom("nonConformanceItem")
      .select("disposition")
      .where("nonConformanceId", "=", issueId)
      .where("companyId", "=", f.companyId)
      .orderBy("disposition")
      .execute();
    return {
      status: issue.status,
      dispositions: items.map((item) => item.disposition)
    };
  }

  test("sets the disposition on every Pending part and closes the issue", async ({
    client
  }) => {
    const issueId = await issueWith("pending", ["Pending", "Pending"]);
    await expect(
      completeIssueWithDisposition(contextOf(f, client), {
        nonConformanceId: issueId,
        disposition: "Use As Is"
      })
    ).resolves.toMatchObject({ id: issueId, closedNow: true });
    expect(await stateOf(issueId)).toEqual({
      status: "Closed",
      dispositions: ["Use As Is", "Use As Is"]
    });
  });

  test("keeps a part a person already set to the same disposition", async ({
    client
  }) => {
    const issueId = await issueWith("same", ["Use As Is", "Pending"]);
    await completeIssueWithDisposition(contextOf(f, client), {
      nonConformanceId: issueId,
      disposition: "Use As Is"
    });
    expect(await stateOf(issueId)).toEqual({
      status: "Closed",
      dispositions: ["Use As Is", "Use As Is"]
    });
  });

  test("refuses, writing nothing, when a person chose a different disposition", async ({
    client
  }) => {
    const issueId = await issueWith("different", ["Rework", "Pending"]);
    await expect(
      completeIssueWithDisposition(contextOf(f, client), {
        nonConformanceId: issueId,
        disposition: "Use As Is"
      })
    ).rejects.toMatchObject({ category: "rule" });
    expect(await stateOf(issueId)).toEqual({
      status: "In Progress",
      dispositions: ["Pending", "Rework"]
    });
  });

  test("refuses Scrap of serial units on a part that is not serial-tracked", async ({
    client
  }) => {
    const issueId = await issueWith("not-serial", ["Pending"]);
    await expect(
      completeIssueWithDisposition(contextOf(f, client), {
        nonConformanceId: issueId,
        disposition: "Scrap",
        serialOnly: true
      })
    ).rejects.toMatchObject({ category: "rule" });
    expect(await stateOf(issueId)).toEqual({
      status: "In Progress",
      dispositions: ["Pending"]
    });
  });

  test("refuses an issue that needs an approval in Carbon", async ({
    client
  }) => {
    const issueId = await issueWith("approval", ["Pending"], {
      approvalRequirements: ["MRB"]
    });
    await expect(
      completeIssueWithDisposition(contextOf(f, client), {
        nonConformanceId: issueId,
        disposition: "Use As Is"
      })
    ).rejects.toMatchObject({ category: "rule" });
    expect(await stateOf(issueId)).toEqual({
      status: "In Progress",
      dispositions: ["Pending"]
    });
  });

  test("refuses an issue with no parts", async ({ client }) => {
    const issueId = await issueWith("no-parts", []);
    await expect(
      completeIssueWithDisposition(contextOf(f, client), {
        nonConformanceId: issueId,
        disposition: "Use As Is"
      })
    ).rejects.toMatchObject({ category: "rule" });
    expect((await stateOf(issueId)).status).toBe("In Progress");
  });

  test("answers an issue already closed without changing it", async ({
    client
  }) => {
    const issueId = await issueWith("closed", ["Rework"], { status: "Closed" });
    await expect(
      completeIssueWithDisposition(contextOf(f, client), {
        nonConformanceId: issueId,
        disposition: "Use As Is"
      })
    ).resolves.toEqual({ id: issueId, closedNow: false });
    expect(await stateOf(issueId)).toEqual({
      status: "Closed",
      dispositions: ["Rework"]
    });
  });

  test("scraps the serial units on the issue and writes their stock off", async ({
    client
  }) => {
    const issueId = await issueWith("serial-scrap", []);
    const unitId = `${f.prefix}-unit-serial-scrap`;
    const itemId = `${f.prefix}-item-Serial`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("trackedEntity")
        .values({
          id: unitId,
          quantity: 1,
          sourceDocument: "Item",
          sourceDocumentId: itemId,
          itemId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("itemLedger")
        .values({
          itemId,
          trackedEntityId: unitId,
          quantity: 1,
          locationId: f.locationId,
          entryType: "Positive Adjmt.",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      const row = await trx
        .insertInto("nonConformanceItem")
        .values({
          nonConformanceId: issueId,
          itemId,
          disposition: "Pending",
          quantity: 1,
          companyId: f.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("nonConformanceItemTrackedEntity")
        .values({
          nonConformanceId: issueId,
          nonConformanceItemId: row.id,
          trackedEntityId: unitId,
          quantity: 1,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
    await completeIssueWithDisposition(contextOf(f, client), {
      nonConformanceId: issueId,
      disposition: "Scrap",
      serialOnly: true
    });
    expect(await stateOf(issueId)).toEqual({
      status: "Closed",
      dispositions: ["Scrap"]
    });
    const writeOffs = await f.db
      .selectFrom("itemLedger")
      .select(["trackedEntityId", "quantity"])
      .where("documentType", "=", "Non-Conformance")
      .where("documentId", "=", issueId)
      .where("companyId", "=", f.companyId)
      .execute();
    expect(
      writeOffs.map((row) => ({ ...row, quantity: Number(row.quantity) }))
    ).toEqual([{ trackedEntityId: unitId, quantity: -1 }]);
  });

  // A person who sets a disposition while the integration completes the
  // issue decides it: their write is waited for and read, never filled over.
  test("waits for a person's disposition write and then refuses, writing nothing", async ({
    client,
    connect
  }) => {
    const issueId = await issueWith("race", ["Pending", "Pending"]);
    const [first] = await f.db
      .selectFrom("nonConformanceItem")
      .select("id")
      .where("nonConformanceId", "=", issueId)
      .where("companyId", "=", f.companyId)
      .orderBy("id")
      .execute();
    const person = await connect();
    const poster = await connect();
    const monitor = await connect();
    const personPid = await backendPid(person);
    const posterPid = await backendPid(poster);
    const held = signal();
    const release = signal();
    const writing = person.transaction().execute(async (trx) => {
      await trx
        .updateTable("nonConformanceItem")
        .set({ disposition: "Rework" })
        .where("id", "=", first!.id)
        .where("companyId", "=", f.companyId)
        .execute();
      held.resolve();
      await release.promise;
    });
    void writing.catch(() => undefined);
    let completing: Promise<unknown> | undefined;
    try {
      await Promise.race([held.promise, writing]);
      completing = completeIssueWithDisposition(contextOf(f, client, poster), {
        nonConformanceId: issueId,
        disposition: "Scrap"
      });
      void completing.catch(() => undefined);
      await waitUntilBlocked(monitor, personPid, posterPid);
      release.resolve();
      await writing;
      await expect(completing).rejects.toMatchObject({ category: "rule" });
      expect(await stateOf(issueId)).toEqual({
        status: "In Progress",
        dispositions: ["Pending", "Rework"]
      });
    } finally {
      release.resolve();
      await writing.catch(() => undefined);
      await completing?.catch(() => undefined);
    }
  });

  test("the close refuses when a part's disposition is not the one expected", async ({
    client
  }) => {
    const issueId = await issueWith("close-expects", ["Use As Is", "Rework"]);
    const closed = await closeIssue(client, f.db, {
      nonConformanceId: issueId,
      companyId: f.companyId,
      userId: USER,
      disposition: "Use As Is"
    });
    expect(closed.data).toBeNull();
    expect(await stateOf(issueId)).toEqual({
      status: "In Progress",
      dispositions: ["Rework", "Use As Is"]
    });
  });

  test("does not find another company's issue", async ({ client }) => {
    const issueId = await issueWith("foreign", ["Pending"]);
    await expect(
      completeIssueWithDisposition(contextOf(other, client), {
        nonConformanceId: issueId,
        disposition: "Use As Is"
      })
    ).rejects.toMatchObject({ category: "notFound" });
    expect(await stateOf(issueId)).toEqual({
      status: "In Progress",
      dispositions: ["Pending"]
    });
  });
});
