// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// Contract financing from request to liquidation: a request is numbered when
// it is submitted, the deposit that pays it makes it Paid, and the contract's
// delivery invoices then draw that deposit down.

import {
  addFinancingRate,
  approveFinancingRequest,
  completePbpEvent,
  createFinancingRequest,
  FinancingError,
  getContractFinancing,
  getExpectedLiquidation,
  getFinancingRequest,
  linkFinancingPayment,
  overrideRequestLine,
  submitFinancingRequest,
  upsertContractFinancing,
  upsertPbpEvent,
  withdrawFinancingRequest
} from "@carbon/ee/contract-financing.server";
import { seed, unwrap, USER, seedBatch } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { createInvoicedCompany } from "@tests/helpers/payment";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  createPayment,
  postPayment,
  voidPayment
} from "~/modules/invoicing/invoicing.server";

type Client = Parameters<typeof operationContext>[1];
type Method = "Progress Payments" | "Performance-Based Payments";

/** A 1,000,000 contract financed at 80% (and liquidated at 80%) or by events
 *  up to 90% of its price. Its project has cost 200,000 that may be claimed
 *  and 10,000 that may not. */
async function financedContract(db: Db, client: Client, method: Method) {
  const company = await createInvoicedCompany(db);
  const { companyId, customerId } = company;
  const customerContractId = `${companyId}-contract`;
  const projectId = `${companyId}-project`;
  const projectElementId = `${companyId}-element`;
  const stateId = `${companyId}-todo`;
  const cost = (amount: number, unallowable: boolean) => ({
    projectId,
    projectElementId,
    costType: "Material" as const,
    documentType: "Project Issue",
    documentId: "issue",
    postingDate: "2026-08-15",
    amount,
    unallowable,
    companyId,
    createdBy: USER
  });
  await seed(company, async (trx) => {
    await trx
      .updateTable("accountDefault")
      // The fixture's liability stands for customer prepayments.
      .set({ prepaymentAccount: company.account("employee-payable") })
      .where("companyId", "=", companyId)
      .execute();
    await trx
      .insertInto("project")
      .values({
        id: projectId,
        name: "Satellite",
        identifier: "SAT",
        status: "Released",
        costTreatment: "Contract",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("projectState")
      .values({
        id: stateId,
        name: "Todo",
        group: "Unstarted",
        color: "#000000",
        sortOrder: 0,
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("projectElement")
      .values({
        id: projectElementId,
        projectId,
        readableId: "SAT-1",
        sequence: 1,
        type: "Task",
        name: "Build",
        stateId,
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("projectLedger")
      .values([cost(200_000, false), cost(10_000, true)])
      .execute();
    await trx
      .insertInto("customerContract")
      .values({
        id: customerContractId,
        customerContractId: "CON-1",
        name: "Satellite",
        customerId,
        status: "Active",
        closeDate: "2026-01-01",
        startDate: "2026-01-01",
        endDate: "2026-12-31",
        currencyCode: "USD",
        projectId,
        companyId,
        createdBy: USER
      })
      .execute();
  });

  const actor = { companyId, userId: USER, customerContractId };
  await upsertContractFinancing(client, db, {
    ...actor,
    financingMethod: method,
    contractPrice: 1_000_000,
    initialAwardDate: "2026-01-01",
    isSmallBusiness: false,
    maximumPaymentShare: 0.9
  });
  await addFinancingRate(client, db, {
    ...actor,
    effectiveDate: "2026-01-01",
    progressPaymentRate: method === "Progress Payments" ? 0.8 : undefined,
    liquidationRate: 0.8
  });

  const ctx = operationContext(company, client, USER);
  const onRequest = (requestId: string) => ({ ...actor, requestId });
  return {
    ...company,
    actor,
    create: () =>
      createFinancingRequest(client, db, {
        ...actor,
        requestDate: "2026-09-01",
        costsThroughDate: "2026-08-31",
        estimateToComplete: 300_000
      }),
    override: (
      requestId: string,
      override: { value?: number; reason?: string }
    ) =>
      overrideRequestLine(client, db, {
        ...onRequest(requestId),
        line: "12b",
        ...override
      }),
    submit: (requestId: string) =>
      submitFinancingRequest(client, db, onRequest(requestId)),
    approve: (requestId: string, approvedAmount: number) =>
      approveFinancingRequest(client, db, {
        ...onRequest(requestId),
        approvedAmount
      }),
    withdraw: (requestId: string) =>
      withdrawFinancingRequest(client, db, onRequest(requestId)),
    link: (requestId: string, paymentId: string) =>
      linkFinancingPayment(client, db, { ...onRequest(requestId), paymentId }),
    request: async (requestId: string) => {
      const request = await getFinancingRequest(db, {
        companyId,
        customerContractId,
        requestId
      });
      return (
        request && {
          status: request.status,
          number: request.requestNumber,
          requested: Number(request.requestedAmount),
          approved:
            request.approvedAmount === null
              ? null
              : Number(request.approvedAmount),
          paymentId: request.paymentId,
          events: request.events.map((event) => event.eventCode)
        }
      );
    },
    /** The request's own columns the form prints from. */
    form: (requestId: string) =>
      db
        .selectFrom("contractFinancingRequest")
        .select(["lines", "overrides"])
        .where("id", "=", requestId)
        .where("companyId", "=", companyId)
        .executeTakeFirstOrThrow(),
    financing: () => getContractFinancing(db, actor),
    /** A Draft receipt: a deposit held against the contract, or one for its
     *  invoices. */
    receive: async (
      totalAmount: number,
      receipt: { financingRequestId?: string; seedInvoiceIds?: string[] }
    ) => {
      const paymentId = `PAY-${crypto.randomUUID()}`;
      const { id } = unwrap(
        await createPayment(ctx, {
          paymentId,
          paymentType: "Receipt",
          customerId,
          customerContractId: receipt.seedInvoiceIds
            ? undefined
            : customerContractId,
          currencyCode: "USD",
          exchangeRate: 1,
          totalAmount,
          paymentDate: "2026-09-15",
          bankAccount: company.account("bank"),
          ...receipt
        })
      );
      return id;
    },
    post: async (paymentId: string) =>
      unwrap(await postPayment(ctx, { paymentId })),
    void: async (paymentId: string) =>
      unwrap(await voidPayment(ctx, { paymentId })),
    /** A posted invoice of the contract. */
    deliver: async (amount: number, postingDate: string) => {
      const invoiceId = await company.invoice({ amount, rate: 1 });
      await seedBatch(company, async (trx) => {
        await trx
          .updateTable("salesInvoice")
          .set({
            currencyCode: "USD",
            subtotal: amount,
            postingDate,
            dateIssued: postingDate
          })
          .where("id", "=", invoiceId)
          .execute();
        await trx
          .updateTable("salesInvoiceLine")
          .set({ customerContractId })
          .where("invoiceId", "=", invoiceId)
          .execute();
      });
      return invoiceId;
    },
    expectedLiquidation: (salesInvoiceId: string) =>
      getExpectedLiquidation(client, db, { companyId, salesInvoiceId })
  };
}

describe("a progress payment request", () => {
  test("is computed, overridden, submitted, approved and paid", async ({
    db,
    client
  }) => {
    const f = await financedContract(db, client, "Progress Payments");

    const id = await f.create();
    // 80% of the 200,000 that may be claimed.
    const draft = {
      status: "Draft",
      number: null,
      requested: 160_000,
      approved: null,
      paymentId: null,
      events: []
    };
    expect(await f.request(id)).toEqual(draft);
    const computed = {
      "5": 1_000_000,
      "11": 200_000,
      "12a": 210_000,
      "12b": 300_000,
      "12c": 510_000,
      "18": 0,
      "26": 160_000
    };
    expect((await f.form(id)).lines).toMatchObject(computed);

    // 210,000 + 1,040,000 is over the price: only 80% of the cost counts, and
    // 80% of that is 128,000.
    await f.override(id, { value: 1_040_000, reason: "Redesign" });
    expect(await f.request(id)).toEqual({ ...draft, requested: 128_000 });
    expect(await f.form(id)).toMatchObject({
      lines: computed,
      overrides: {
        "12b": { value: 1_040_000, reason: "Redesign", by: USER }
      }
    });

    expect(await f.submit(id)).toBe(1);
    await f.approve(id, 120_000);
    const paymentId = await f.receive(120_000, { financingRequestId: id });
    const approved = {
      ...draft,
      status: "Approved",
      number: 1,
      requested: 128_000,
      approved: 120_000,
      paymentId
    };
    expect(await f.request(id)).toEqual(approved);

    await f.post(paymentId);
    expect(await f.request(id)).toEqual({ ...approved, status: "Paid" });
    expect((await f.financing()).unliquidated).toBe(120_000);

    // The money went back: the request is owed again, and takes another payment.
    await f.void(paymentId);
    expect(await f.request(id)).toEqual(approved);
    const secondPaymentId = await f.receive(120_000, {
      financingRequestId: id
    });
    await f.post(secondPaymentId);
    expect(await f.request(id)).toEqual({
      ...approved,
      paymentId: secondPaymentId,
      status: "Paid"
    });
  });

  test("clearing an override puts the computed request back", async ({
    db,
    client
  }) => {
    const f = await financedContract(db, client, "Progress Payments");
    const id = await f.create();
    await f.override(id, { value: 1_040_000, reason: "Redesign" });

    await f.override(id, {});

    expect((await f.request(id))?.requested).toBe(160_000);
    expect((await f.form(id)).overrides).toEqual({});
  });

  test("asks for what the earlier ones did not, and a withdrawn one keeps its number", async ({
    db,
    client
  }) => {
    const f = await financedContract(db, client, "Progress Payments");
    const first = await f.create();
    await f.override(first, { value: 1_040_000, reason: "Redesign" });
    await f.submit(first);

    // 160,000 less the 128,000 already asked for.
    const second = await f.create();
    expect((await f.request(second))?.requested).toBe(32_000);
    expect(await f.submit(second)).toBe(2);
    await f.withdraw(second);
    expect(await f.request(second)).toMatchObject({
      status: "Withdrawn",
      number: 2
    });

    // The withdrawn one asks for nothing, and its number is not used again.
    const third = await f.create();
    expect((await f.request(third))?.requested).toBe(32_000);
    expect(await f.submit(third)).toBe(3);
  });

  test("takes each step only from its own status", async ({ db, client }) => {
    const f = await financedContract(db, client, "Progress Payments");
    const id = await f.create();
    const refused = async (...steps: (() => Promise<unknown>)[]) => {
      const before = await f.request(id);
      for (const step of steps) {
        await expect(step()).rejects.toThrow(FinancingError);
      }
      expect(await f.request(id)).toEqual(before);
    };
    const override = () => f.override(id, { value: 1, reason: "Late" });
    const submit = () => f.submit(id);
    const approve = () => f.approve(id, 1);
    const link = () => f.link(id, "payment");
    const withdraw = () => f.withdraw(id);

    await refused(approve, link);
    await submit();
    await refused(override, submit, link);
    await approve();
    await refused(override, submit, approve, withdraw);

    const other = await f.create();
    await f.submit(other);
    await f.withdraw(other);
    await expect(f.withdraw(other)).rejects.toThrow(FinancingError);
    await expect(f.submit(other)).rejects.toThrow(FinancingError);
  });

  test("another company can neither finance the contract nor move its request", async ({
    db,
    client
  }) => {
    const f = await financedContract(db, client, "Progress Payments");
    const other = await financedContract(db, client, "Progress Payments");
    const id = await f.create();
    const actor = { ...f.actor, companyId: other.companyId };

    for (const step of [
      () =>
        upsertContractFinancing(client, db, {
          ...actor,
          financingMethod: "Progress Payments",
          contractPrice: 1,
          initialAwardDate: "2026-01-01",
          isSmallBusiness: true
        }),
      () =>
        createFinancingRequest(client, db, {
          ...actor,
          requestDate: "2026-09-01",
          costsThroughDate: "2026-08-31"
        }),
      () => submitFinancingRequest(client, db, { ...actor, requestId: id }),
      () => withdrawFinancingRequest(client, db, { ...actor, requestId: id })
    ]) {
      await expect(step()).rejects.toThrow(FinancingError);
    }
    expect((await f.request(id))?.status).toBe("Draft");
    expect(Number((await f.financing()).terms?.contractPrice)).toBe(1_000_000);
  });

  test("two people cannot both start one", async ({ db, client, connect }) => {
    const f = await financedContract(db, client, "Progress Payments");
    const two = await connect({ maxConnections: 2 });
    const create = () =>
      createFinancingRequest(client, two, {
        ...f.actor,
        requestDate: "2026-09-01",
        costsThroughDate: "2026-08-31"
      });

    const results = await Promise.allSettled([create(), create()]);

    expect(results.map((result) => result.status).sort()).toEqual([
      "fulfilled",
      "rejected"
    ]);
    expect((await f.financing()).requests).toHaveLength(1);
  });
});

describe("a performance-based payment request", () => {
  /** Two complete events of 100,000 and 200,000, and an open one of
   *  700,000. */
  async function withEvents(db: Db, client: Client) {
    const f = await financedContract(db, client, "Performance-Based Payments");
    const event = (sequence: number, eventCode: string, amount: number) =>
      upsertPbpEvent(client, db, {
        ...f.actor,
        sequence,
        eventCode,
        description: eventCode,
        eventType: "Severable",
        amount
      });
    const complete = (id: string) =>
      completePbpEvent(client, db, {
        ...f.actor,
        id,
        completedDate: "2026-08-31"
      });
    await complete(await event(1, "PDR", 100_000));
    await complete(await event(2, "CDR", 200_000));
    const launch = await event(3, "LAUNCH", 700_000);
    return { ...f, completeLaunch: () => complete(launch) };
  }

  test("bills each complete event once, and a deleted Draft or a withdrawn request frees them", async ({
    db,
    client
  }) => {
    const f = await withEvents(db, client);
    const billed = async () =>
      (await f.financing()).events
        .filter((event) => event.billed)
        .map((event) => event.eventCode);

    const draft = await f.create();
    expect(await f.request(draft)).toMatchObject({
      status: "Draft",
      requested: 300_000,
      events: ["PDR", "CDR"]
    });
    expect((await f.form(draft)).lines).toEqual({
      "1a": 0,
      "1b": 300_000,
      "1c": 300_000,
      // Every cost, the unallowable too: information only.
      "2": 210_000
    });
    expect(await billed()).toEqual(["PDR", "CDR"]);

    await f.withdraw(draft);
    expect(await f.request(draft)).toBeNull();
    expect(await billed()).toEqual([]);

    const submitted = await f.create();
    expect(await f.submit(submitted)).toBe(1);
    await expect(f.create()).rejects.toThrow(FinancingError);
    await f.withdraw(submitted);
    expect(await billed()).toEqual([]);
    expect((await f.request(await f.create()))?.events).toEqual(["PDR", "CDR"]);
  });

  test("counts the earlier requests toward the share of the price it may reach", async ({
    db,
    client
  }) => {
    const f = await withEvents(db, client);
    await f.submit(await f.create());
    await f.completeLaunch();

    // 300,000 + 700,000 is over 90% of 1,000,000.
    await expect(f.create()).rejects.toThrow(FinancingError);

    expect((await f.financing()).requests).toHaveLength(1);
  });

  test("takes no override", async ({ db, client }) => {
    const f = await withEvents(db, client);
    const id = await f.create();
    await expect(f.override(id, { value: 1, reason: "Late" })).rejects.toThrow(
      FinancingError
    );
  });
});

describe("the liquidation of a delivery invoice", () => {
  /** A posted deposit of 120,000 held against the contract. */
  async function withDeposit(db: Db, client: Client) {
    const f = await financedContract(db, client, "Progress Payments");
    const id = await f.create();
    await f.submit(id);
    await f.approve(id, 120_000);
    await f.post(await f.receive(120_000, { financingRequestId: id }));
    return f;
  }

  test("is 80% of the invoice, oldest first, up to the deposits left", async ({
    db,
    client
  }) => {
    const f = await withDeposit(db, client);
    const { customerContractId } = f.actor;
    const second = await f.deliver(100_000, "2026-09-20");
    const first = await f.deliver(100_000, "2026-09-10");
    const third = await f.deliver(100_000, "2026-09-25");

    expect(await f.expectedLiquidation(first)).toEqual({
      amount: 80_000,
      customerContractId
    });
    // 120,000 − 80,000.
    expect(await f.expectedLiquidation(second)).toEqual({
      amount: 40_000,
      customerContractId
    });
    expect(await f.expectedLiquidation(third)).toBeNull();
  });

  test("takes the deposit down when the invoice is paid, and leaves the rest to the next", async ({
    db,
    client
  }) => {
    const f = await withDeposit(db, client);
    const first = await f.deliver(100_000, "2026-09-10");
    const second = await f.deliver(100_000, "2026-09-20");
    expect((await f.financing()).unliquidated).toBe(120_000);

    // 20,000 of cash, and 80,000 of the deposit.
    await f.post(await f.receive(20_000, { seedInvoiceIds: [first] }));

    expect((await f.financing()).unliquidated).toBe(40_000);
    expect(await f.expectedLiquidation(first)).toBeNull();
    expect(await f.expectedLiquidation(second)).toMatchObject({
      amount: 40_000
    });
  });

  test("is none on an invoice of no financed contract", async ({
    db,
    client
  }) => {
    const f = await withDeposit(db, client);
    const other = await financedContract(db, client, "Progress Payments");
    const theirs = await other.deliver(100_000, "2026-09-10");

    expect(await f.expectedLiquidation(f.invoiceId)).toBeNull();
    expect(await f.expectedLiquidation(theirs)).toBeNull();
    // Their own contract holds no deposit.
    expect(await other.expectedLiquidation(theirs)).toBeNull();
  });
});
