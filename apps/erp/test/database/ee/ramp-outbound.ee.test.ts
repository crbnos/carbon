// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Runs against the local database; skipped without one. Pushing purchase orders
// and bills to Ramp with the real syncers and the real client: only Ramp's API
// is faked, and it keeps what it is sent.

import { RampBillSyncer, RampPurchaseOrderSyncer } from "@carbon/ee/ramp/entities";
import { sql } from "kysely";
import { describe, expect, vi } from "vitest";
// Not in the package's exports.
import { RampClient } from "@packages/ee/src/ramp/lib/client";
import { RampIntegrationMetadataSchema } from "@packages/ee/src/ramp/lib/models";
import { RampProvider } from "@packages/ee/src/ramp/lib/provider";
import { alwaysPostFixture, type Fixture, USER } from "../fixtures/always-post";
import { databaseTest } from "../fixtures/local-database";

type RampOrder = {
  id: string;
  external_id: string;
  purchase_order_number: string;
  line_items: { unit_quantity: number; unit_price: number }[];
  archived: boolean;
};

/** A Ramp business, as Ramp was seen to behave: a number is unique among live
 *  orders, an archived order is gone, and a create whose idempotency key it
 *  has seen answers with what that key created. */
class RampBusiness {
  orders: RampOrder[] = [];
  requests = 0;
  /** How often it was asked to create an order. */
  creates = 0;
  /** Answer the next create with a 500 after doing it: a lost response. */
  loseNextCreate = false;
  /** Refuse every update with this status. */
  refuseUpdates: number | null = null;
  /** Emptied, the keys are as old as Ramp may let them get. */
  createdByKey = new Map<string, RampOrder>();

  answer(
    method: string,
    path: string,
    search: URLSearchParams,
    body: Omit<RampOrder, "id" | "archived">,
    key: string | null
  ): Response {
    this.requests += 1;
    const problem = (status: number, code: string) =>
      Response.json({ error_v2: { error_code: code } }, { status });
    const [, id, archive] =
      path.match(/^\/purchase-orders(?:\/([^/]+?)(\/archive)?)?$/) ?? [];

    if (!path.startsWith("/purchase-orders")) {
      return Response.json({ data: [], page: { next: null } });
    }
    if (method === "GET") {
      const externalId = search.get("external_id");
      return Response.json({
        data: this.orders.filter(
          (order) => !order.archived && order.external_id === externalId
        )
      });
    }
    if (!id) {
      this.creates += 1;
      const replayed = key ? this.createdByKey.get(key) : undefined;
      if (replayed) return Response.json(replayed);
      if (
        this.orders.some(
          (order) =>
            !order.archived &&
            order.purchase_order_number === body.purchase_order_number
        )
      ) {
        return problem(400, "DEVELOPER_7063");
      }
      const order = {
        ...body,
        id: `ramp-${this.orders.length + 1}`,
        archived: false
      };
      this.orders.push(order);
      if (key) this.createdByKey.set(key, order);
      if (this.loseNextCreate) {
        this.loseNextCreate = false;
        return problem(500, "DEVELOPER_5000");
      }
      return Response.json(order);
    }
    const order = this.orders.find((o) => o.id === id && !o.archived);
    if (!order) return problem(404, "DEVELOPER_7002");
    if (archive) {
      order.archived = true;
      return Response.json({});
    }
    if (this.refuseUpdates) return problem(this.refuseUpdates, "DEVELOPER_7001");
    // Ramp refuses a whole update for one field only a create may carry.
    if (Object.keys(body).some((field) => field !== "line_items")) {
      return problem(422, "DEVELOPER_7001");
    }
    order.line_items = body.line_items;
    return Response.json(order);
  }
}

const businesses = new Map<string, RampBusiness>();
const realFetch = globalThis.fetch;
vi.stubGlobal(
  "fetch",
  async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const headers = init?.headers as Record<string, string> | undefined;
    const business = businesses.get(
      headers?.Authorization?.replace("Bearer ", "") ?? ""
    );
    if (!business) return realFetch(input, init);
    return business.answer(
      init?.method ?? "GET",
      url.pathname.replace("/developer/v1", ""),
      url.searchParams,
      init?.body ? JSON.parse(String(init.body)) : {},
      headers?.["Idempotency-Key"] ?? null
    );
  }
);

async function rampFixture() {
  const f = await alwaysPostFixture();
  const token = `access-${f.companyId}`;
  const ramp = new RampBusiness();
  businesses.set(token, ramp);
  const credentials = {
    type: "oauth2" as const,
    accessToken: token,
    expiresAt: "2099-01-01T00:00:00.000Z"
  };
  // A new syncer each time, as each drain makes one.
  const syncer = (Syncer: typeof RampPurchaseOrderSyncer | typeof RampBillSyncer) =>
    new Syncer({
      database: f.db,
      companyId: f.companyId,
      provider: new RampProvider(
        new RampClient(credentials),
        f.companyId,
        RampIntegrationMetadataSchema.parse({ credentials, entityId: "ent_1" })
      ),
      entityType:
        Syncer === RampPurchaseOrderSyncer ? "purchaseOrder" : "bill",
      config: {
        enabled: true,
        direction: "push-to-accounting",
        owner: "carbon"
      }
    } as never);
  return {
    ...f,
    ramp,
    pushOrder: (id: string) =>
      syncer(RampPurchaseOrderSyncer).pushToAccounting(id),
    pushBill: (id: string) => syncer(RampBillSyncer).pushToAccounting(id),
    /** An edit of the order after its last push. */
    async edit(id: string, status?: "Closed" | "To Receive") {
      await f.db
        .updateTable("purchaseOrder")
        .set({
          updatedAt: sql`now() + interval '1 hour'`,
          ...(status ? { status } : {})
        })
        .where("id", "=", id)
        .execute();
    },
    mapping: async (entityType: string, entityId: string) =>
      (
        await f.db
          .selectFrom("externalIntegrationMapping")
          .select("externalId")
          .where("companyId", "=", f.companyId)
          .where("integration", "=", "ramp")
          .where("entityType", "=", entityType)
          .where("entityId", "=", entityId)
          .executeTakeFirst()
      )?.externalId
  };
}

type RampFixture = Awaited<ReturnType<typeof rampFixture>>;

async function withRamp(run: (f: RampFixture) => Promise<void>) {
  const f = await rampFixture();
  try {
    await run(f);
  } finally {
    await f.cleanup();
  }
}

const interaction = async (f: Fixture) =>
  (
    await f.db
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;

/** A purchase order of 5 at 10.00, whose readable id is `PO000018`. */
async function order(
  f: Fixture,
  status: "To Receive" | "Draft" | "Closed" = "To Receive"
): Promise<string> {
  const id = `${f.prefix}-po`;
  const supplierInteractionId = await interaction(f);
  await f.db.transaction().execute(async (trx) => {
    await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(trx);
    await trx
      .insertInto("purchaseOrder")
      .values({
        id,
        purchaseOrderId: "PO000018",
        status,
        supplierId: f.supplierId,
        supplierInteractionId,
        currencyCode: "USD",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseOrderLine")
      .values({
        id: `${id}-line`,
        purchaseOrderId: id,
        purchaseOrderLineType: "Part",
        itemId: f.partId,
        purchaseQuantity: 5,
        supplierUnitPrice: 10,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

/** The orders Ramp still shows. */
const live = (f: RampFixture) =>
  f.ramp.orders
    .filter((o) => !o.archived)
    .map(({ id, external_id, purchase_order_number, line_items }) => ({
      id,
      external_id,
      purchase_order_number,
      lines: line_items.map((l) => [l.unit_quantity, l.unit_price])
    }));

describe("pushing a purchase order to Ramp", () => {
  databaseTest("creates it once, then updates its lines in place", () =>
    withRamp(async (f) => {
      const id = await order(f);
      const inRamp = {
        id: "ramp-1",
        external_id: id,
        purchase_order_number: "PO000018-1",
        lines: [[5, 10]]
      };

      expect(await f.pushOrder(id)).toMatchObject({
        status: "success",
        action: "created",
        remoteId: "ramp-1"
      });
      expect(live(f)).toEqual([inRamp]);
      expect(await f.mapping("purchaseOrder", id)).toBe("ramp-1");

      await f.db
        .updateTable("purchaseOrderLine")
        .set({ purchaseQuantity: 7 })
        .where("id", "=", `${id}-line`)
        .execute();
      await f.edit(id);
      expect(await f.pushOrder(id)).toMatchObject({ remoteId: "ramp-1" });
      expect(live(f)).toEqual([{ ...inRamp, lines: [[7, 10]] }]);
    })
  );

  // Ramp refuses a second order under the number for good, so a push that
  // forgot the first one could never succeed again.
  databaseTest("adopts the order a lost response created, however late", () =>
    withRamp(async (f) => {
      const id = await order(f);
      f.ramp.loseNextCreate = true;
      expect((await f.pushOrder(id)).status).toBe("error");
      expect(await f.mapping("purchaseOrder", id)).toBeUndefined();

      f.ramp.createdByKey.clear();
      expect(await f.pushOrder(id)).toMatchObject({
        status: "success",
        remoteId: "ramp-1"
      });
      expect(live(f)).toHaveLength(1);
      expect(await f.mapping("purchaseOrder", id)).toBe("ramp-1");
    })
  );

  databaseTest(
    "creates a new one when Ramp no longer has the one it mapped, each time",
    () =>
      withRamp(async (f) => {
        const id = await order(f);
        await f.pushOrder(id);
        for (const [gone, created] of [
          ["ramp-1", "ramp-2"],
          ["ramp-2", "ramp-3"]
        ]) {
          f.ramp.orders.find((o) => o.id === gone)!.archived = true;
          await f.edit(id);
          expect(await f.pushOrder(id)).toMatchObject({ remoteId: created });
          expect(live(f).map((o) => o.id)).toEqual([created]);
          expect(await f.mapping("purchaseOrder", id)).toBe(created);
        }
      })
  );

  databaseTest("does not recreate one Ramp refuses to update", () =>
    withRamp(async (f) => {
      const id = await order(f);
      await f.pushOrder(id);
      f.ramp.refuseUpdates = 422;
      await f.edit(id);

      expect((await f.pushOrder(id)).status).toBe("error");
      expect(f.ramp.creates).toBe(1);
      expect(live(f).map((o) => o.id)).toEqual(["ramp-1"]);
    })
  );

  databaseTest("archives a closed one, and creates none to archive", () =>
    withRamp(async (f) => {
      const id = await order(f);
      await f.pushOrder(id);
      await f.edit(id, "Closed");

      expect((await f.pushOrder(id)).status).toBe("success");
      expect(live(f)).toEqual([]);
      expect(f.ramp.orders).toHaveLength(1);
    })
  );

  for (const status of ["Draft", "Closed"] as const) {
    databaseTest(`never creates one that is ${status}`, () =>
      withRamp(async (f) => {
        const id = await order(f, status);
        expect((await f.pushOrder(id)).status).toBe("skipped");
        expect(f.ramp.orders).toEqual([]);
      })
    );
  }

  databaseTest("does not push another company's", () =>
    withRamp(async (f) => {
      const theirs = await alwaysPostFixture();
      try {
        const id = await order(theirs);
        expect((await f.pushOrder(id)).status).toBe("error");
        expect(f.ramp.requests).toBe(0);
      } finally {
        await theirs.cleanup();
      }
    })
  );
});

describe("pushing a bill to Ramp", () => {
  const bill = async (
    f: RampFixture,
    {
      status = "Open",
      mappedTo,
      employee = false
    }: {
      status?: "Open" | "Paid";
      mappedTo?: string;
      employee?: boolean;
    }
  ) => {
    const id = `${f.prefix}-invoice`;
    const supplierInteractionId = await interaction(f);
    await f.db.transaction().execute(async (trx) => {
      await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(trx);
      if (employee) {
        // Its insert trigger wants the permission group `seed-company` makes.
        await sql`SET LOCAL session_replication_role = replica`.execute(trx);
        const type = await trx
          .insertInto("supplierType")
          .values({ name: "Employee", companyId: f.companyId, createdBy: USER })
          .returning("id")
          .executeTakeFirstOrThrow();
        await sql`SET LOCAL session_replication_role = origin`.execute(trx);
        await trx
          .updateTable("supplier")
          .set({ supplierTypeId: type.id })
          .where("id", "=", f.supplierId)
          .execute();
      }
      await trx
        .insertInto("purchaseInvoice")
        .values({
          id,
          invoiceId: "AP000008",
          status,
          supplierId: f.supplierId,
          supplierInteractionId,
          invoiceSupplierId: f.supplierId,
          currencyCode: "USD",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
    if (mappedTo) {
      await f.db
        .insertInto("externalIntegrationMapping")
        .values({
          entityType: "bill",
          entityId: id,
          integration: "ramp",
          externalId: mappedTo,
          companyId: f.companyId
        })
        .execute();
    }
    return f.pushBill(id);
  };

  // A draft bill can be neither changed nor made again, so reaching for Ramp
  // could only fail.
  databaseTest("leaves one Ramp already has alone", () =>
    withRamp(async (f) => {
      const result = await bill(f, { mappedTo: "draft_abc" });
      expect(result.status).toBe("skipped");
      expect(result.error).toContain("draft_abc");
      expect(f.ramp.requests).toBe(0);
    })
  );

  databaseTest("goes to Ramp with one it does not have", () =>
    withRamp(async (f) => {
      await bill(f, {});
      expect(f.ramp.requests).toBeGreaterThan(0);
    })
  );

  // Whoever reads the sync needs the reason it is ineligible, not that Ramp
  // has it.
  databaseTest("says a paid bill is paid", () =>
    withRamp(async (f) => {
      const result = await bill(f, { status: "Paid", mappedTo: "draft_abc" });
      expect(result.status).toBe("skipped");
      expect(result.error).toContain("Paid");
    })
  );

  databaseTest("never pushes an employee's reimbursement back", () =>
    withRamp(async (f) => {
      const result = await bill(f, { employee: true, mappedTo: "draft_abc" });
      expect(result.status).toBe("skipped");
      expect(result.error).toContain("Employee");
      expect(f.ramp.requests).toBe(0);
    })
  );
});
