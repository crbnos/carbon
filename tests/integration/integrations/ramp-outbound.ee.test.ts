// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Pushing purchase orders
// and bills to Ramp with the real syncers and the real client: only Ramp's API
// is faked, and it keeps what it is sent.

import {
  RampBillSyncer,
  RampPurchaseOrderSyncer
} from "@carbon/ee/ramp/entities";
import { sql } from "kysely";
import { afterAll, describe, vi } from "vitest";
// Not in the package's exports.
import { RampClient } from "@packages/ee/src/ramp/lib/client";
import { RampIntegrationMetadataSchema } from "@packages/ee/src/ramp/lib/models";
import { RampProvider } from "@packages/ee/src/ramp/lib/provider";
import {
  createCompany,
  type Company,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { type Db } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";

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
    if (this.refuseUpdates)
      return problem(this.refuseUpdates, "DEVELOPER_7001");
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
afterAll(() => vi.unstubAllGlobals());

async function rampFixture(db: Db) {
  const f = await createCompany(db);
  const token = `access-${f.companyId}`;
  const ramp = new RampBusiness();
  businesses.set(token, ramp);
  const credentials = {
    type: "oauth2" as const,
    accessToken: token,
    expiresAt: "2099-01-01T00:00:00.000Z"
  };
  // A new syncer each time, as each drain makes one.
  const syncer = (
    Syncer: typeof RampPurchaseOrderSyncer | typeof RampBillSyncer
  ) =>
    new Syncer({
      database: f.db,
      companyId: f.companyId,
      provider: new RampProvider(
        new RampClient(credentials),
        f.companyId,
        RampIntegrationMetadataSchema.parse({ credentials, entityId: "ent_1" })
      ),
      entityType: Syncer === RampPurchaseOrderSyncer ? "purchaseOrder" : "bill",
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
    /** A page of orders, pushed in one call as the drain does. */
    pushOrders: (ids: string[]) =>
      syncer(RampPurchaseOrderSyncer).pushBatchToAccounting(ids),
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

async function withRamp(db: Db, run: (f: RampFixture) => Promise<void>) {
  const f = await rampFixture(db);
  await run(f);
}

const interaction = async (company: Company) =>
  (
    await company.db
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;

/** A purchase order of 5 at 10.00, whose readable id is `PO000018`. */
async function order(
  company: Company,
  status: "To Receive" | "Draft" | "Closed" = "To Receive",
  purchaseOrderId = "PO000018"
): Promise<string> {
  const id = `${company.prefix}-${purchaseOrderId}`;
  const supplierInteractionId = await interaction(company);
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("purchaseOrder")
      .values({
        id,
        purchaseOrderId,
        status,
        supplierId: company.supplierId,
        supplierInteractionId,
        currencyCode: "USD",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseOrderLine")
      .values({
        id: `${id}-line`,
        purchaseOrderId: id,
        purchaseOrderLineType: "Part",
        itemId: company.partId,
        purchaseQuantity: 5,
        supplierUnitPrice: 10,
        locationId: company.locationId,
        companyId: company.companyId,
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
  test("creates it once, then updates its lines in place", ({ db }) =>
    withRamp(db, async (f) => {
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
    }));

  // Ramp refuses a second order under the number for good, so a push that
  // forgot the first one could never succeed again.
  test("adopts the order a lost response created, however late", ({ db }) =>
    withRamp(db, async (f) => {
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
    }));

  test("creates a new one when Ramp no longer has the one it mapped, each time", ({
    db
  }) =>
    withRamp(db, async (f) => {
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
    }));

  // What waits for an order to exist at Ramp, its files, starts on "created".
  test("tells an order new to Ramp from one it had, in a drain's batch", ({
    db
  }) =>
    withRamp(db, async (f) => {
      const id = await order(f);
      const push = async () =>
        (await f.pushOrders([id])).results.map(
          (r) => `${r.action} ${r.remoteId}`
        );
      expect(await push()).toEqual(["created ramp-1"]);
      expect(await push()).toEqual(["updated ramp-1"]);
      f.ramp.orders[0]!.archived = true;
      expect(await push()).toEqual(["created ramp-2"]);
    }));

  test("does not recreate one Ramp refuses to update", ({ db }) =>
    withRamp(db, async (f) => {
      const id = await order(f);
      await f.pushOrder(id);
      f.ramp.refuseUpdates = 422;
      await f.edit(id);

      expect((await f.pushOrder(id)).status).toBe("error");
      expect(f.ramp.creates).toBe(1);
      expect(live(f).map((o) => o.id)).toEqual(["ramp-1"]);
    }));

  test("archives a closed one, and creates none to archive", ({ db }) =>
    withRamp(db, async (f) => {
      const id = await order(f);
      await f.pushOrder(id);
      await f.edit(id, "Closed");

      expect((await f.pushOrder(id)).status).toBe("success");
      expect(live(f)).toEqual([]);
      expect(f.ramp.orders).toHaveLength(1);
    }));

  for (const status of ["Draft", "Closed"] as const) {
    test(`never creates one that is ${status}`, ({ db }) =>
      withRamp(db, async (f) => {
        const id = await order(f, status);
        expect((await f.pushOrder(id)).status).toBe("skipped");
        expect(f.ramp.orders).toEqual([]);
      }));
  }

  // The drain pushes a page in one call. An order Ramp took keeps its mapping
  // when a later one fails, or its retry would create it again.
  test("keeps the mapping of an order Ramp took when the next one fails", ({
    db
  }) =>
    withRamp(db, async (f) => {
      const taken = await order(f);
      const refused = await order(f, "To Receive", "PO000019");
      // Ramp already has a live order under the second's number.
      f.ramp.orders.push({
        id: "ramp-other",
        external_id: "elsewhere",
        purchase_order_number: "PO000019-1",
        line_items: [],
        archived: false
      });

      const pushed = await f.pushOrders([taken, refused]);

      expect(pushed).toMatchObject({
        successCount: 1,
        errorCount: 1,
        skippedCount: 0,
        results: [
          { status: "success", localId: taken, remoteId: "ramp-2" },
          { status: "error", localId: refused }
        ]
      });
      expect(await f.mapping("purchaseOrder", taken)).toBe("ramp-2");
      expect(await f.mapping("purchaseOrder", refused)).toBeUndefined();
    }));

  test("does not push another company's", ({ db }) =>
    withRamp(db, async (f) => {
      const theirs = await createCompany(db);
      const id = await order(theirs);
      expect((await f.pushOrder(id)).status).toBe("error");
      expect(f.ramp.requests).toBe(0);
    }));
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
    await seedBatch(f, async (trx) => {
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
  test("leaves one Ramp already has alone", ({ db }) =>
    withRamp(db, async (f) => {
      const result = await bill(f, { mappedTo: "draft_abc" });
      expect(result.status).toBe("skipped");
      expect(result.error).toContain("draft_abc");
      expect(f.ramp.requests).toBe(0);
    }));

  // Every new Ramp bill comes from a payment request: an invoice Ramp does not
  // have goes there through its requests, never whole.
  test("leaves one it does not have to its payment requests", ({ db }) =>
    withRamp(db, async (f) => {
      const result = await bill(f, {});
      expect(result.status).toBe("skipped");
      expect(result.error).toContain("payment requests");
      expect(f.ramp.requests).toBe(0);
    }));

  // Whoever reads the sync needs the reason it is ineligible, not that Ramp
  // has it.
  test("says a paid bill is paid", ({ db }) =>
    withRamp(db, async (f) => {
      const result = await bill(f, { status: "Paid", mappedTo: "draft_abc" });
      expect(result.status).toBe("skipped");
      expect(result.error).toContain("Paid");
    }));

  test("never pushes an employee's reimbursement back", ({ db }) =>
    withRamp(db, async (f) => {
      const result = await bill(f, { employee: true, mappedTo: "draft_abc" });
      expect(result.status).toBe("skipped");
      expect(result.error).toContain("Employee");
      expect(f.ramp.requests).toBe(0);
    }));
});
