// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { keyCaller } from "@tests/helpers/callers";
import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { updatePayment } from "~/modules/invoicing/invoicing.server";

const documents = [
  {
    table: "salesOrder",
    label: "sales order",
    closed: "Closed",
    page: "sales.salesOrders"
  },
  {
    table: "rentalAgreement",
    label: "rental agreement",
    closed: "Closed",
    page: "sales.rentalAgreements"
  },
  {
    table: "customerContract",
    label: "contract",
    closed: "Ended",
    page: "sales.serviceContracts"
  },
  {
    table: "purchaseOrder",
    label: "purchase order",
    closed: "Closed",
    page: "purchasing.purchaseOrders"
  }
] as const;

type DepositDocument = (typeof documents)[number];

const paymentsEdit = { "invoicing.payments": "Edit" } as const;
const paymentClaims = {
  "invoicing.payments": ["view", "create", "update"]
} as const;

async function depositDocument(
  company: Company,
  table: DepositDocument["table"],
  number = 1
) {
  const { companyId, customerId, supplierId, locationId, today } = company;
  const id = `${company.prefix}-${table}-${number}`;
  const header = { id, companyId, currencyCode: "USD", createdBy: USER };
  await seedBatch(company, async (trx) => {
    switch (table) {
      case "salesOrder":
        await trx
          .insertInto("salesOrder")
          .values({ ...header, salesOrderId: id, customerId, locationId })
          .execute();
        break;
      case "rentalAgreement":
        await trx
          .insertInto("rentalAgreement")
          .values({
            ...header,
            rentalAgreementId: id,
            customerId,
            locationId,
            discountRate: 0,
            startDate: today,
            status: "Active"
          })
          .execute();
        break;
      case "customerContract":
        await trx
          .insertInto("customerContract")
          .values({
            ...header,
            customerContractId: id,
            customerId,
            name: "Deposit contract",
            startDate: today,
            closeDate: today,
            status: "Active"
          })
          .execute();
        break;
      case "purchaseOrder": {
        const interaction = await trx
          .insertInto("supplierInteraction")
          .values({ companyId, supplierId })
          .returning("id")
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("purchaseOrder")
          .values({
            ...header,
            purchaseOrderId: id,
            supplierId,
            supplierInteractionId: interaction.id,
            status: "To Receive and Invoice"
          })
          .execute();
        break;
      }
    }
  });
  return id;
}

async function draftPayment(
  company: Company,
  table: DepositDocument["table"],
  documentId?: string
) {
  const supplier = table === "purchaseOrder";
  const field = `${table}Id` as const;
  const party: "supplier" | "customer" = supplier ? "supplier" : "customer";
  const partyField = `${party}Id` as const;
  const id = `${company.prefix}-payment`;
  const paymentId = `${company.prefix}-PAY-1`;
  const input = {
    id,
    paymentType: supplier ? ("Disbursement" as const) : ("Receipt" as const),
    [partyField]: company[partyField],
    paymentDate: company.today,
    currencyCode: "USD",
    exchangeRate: 1,
    totalAmount: 125,
    bankAccount: company.account("bank")
  };
  await seedBatch(company, (trx) =>
    trx
      .insertInto("payment")
      .values({
        ...input,
        paymentId,
        [field]: documentId ?? null,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  const read = () =>
    company.db
      .selectFrom("payment")
      .selectAll()
      .where("companyId", "=", company.companyId)
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  return { input, field, party, partyField, read, saved: { id, paymentId } };
}

async function closeDepositDocument(
  company: Company,
  { table, closed }: DepositDocument,
  id: string
) {
  await seedBatch(company, (trx) =>
    trx
      .updateTable(table)
      .set({ status: closed })
      .where("companyId", "=", company.companyId)
      .where("id", "=", id)
      .execute()
  );
}

test.for(documents)(
  "a Payments-only key can keep or clear its own $label even after it closes",
  async (document, { as, company }) => {
    const documentId = await depositDocument(company, document.table);
    const { input, field, party, read, saved } = await draftPayment(
      company,
      document.table,
      documentId
    );
    const caller = as.apiKey(paymentClaims, {
      caller: await keyCaller(company, paymentsEdit)
    });
    const keep = { ...input, [field]: documentId, totalAmount: 175 };

    expect.soft(await updatePayment(caller, keep)).toBeOk(saved);
    expect.soft(await read()).toMatchObject({
      [field]: documentId,
      totalAmount: 175
    });

    await closeDepositDocument(company, document, documentId);
    const edit = { ...keep, totalAmount: 240, reference: "Deposit revised" };
    expect.soft(await updatePayment(caller, edit)).toBeOk(saved);
    expect.soft(await updatePayment(caller, edit)).toBeOk(saved);
    expect.soft(await read()).toMatchObject({
      [field]: documentId,
      totalAmount: 240,
      reference: edit.reference
    });

    expect(await updatePayment(caller, { ...input, totalAmount: 300 })).toBeOk(
      saved
    );
    const cleared = await read();
    expect(cleared).toMatchObject({ [field]: null, totalAmount: 300 });

    const noun = party === "supplier" ? "purchase order" : "deposit document";
    expect(await updatePayment(caller, keep)).toBeRefused({
      category: "validation",
      message: `The ${noun} was not found`
    });
    expect(await read()).toEqual(cleared);
  }
);

test.for(documents)(
  "a Payments key with document View can link and replace an open $label of its own party",
  async (document, { as, company, otherCompany }) => {
    const { table, label, closed, page } = document;
    const documentId = await depositDocument(company, table);
    const replacementId = await depositDocument(company, table, 2);
    const foreignId = await depositDocument(otherCompany, table);
    const { input, field, party, partyField, read, saved } = await draftPayment(
      company,
      table
    );
    const anotherParty = `${company.prefix}-second-${party}`;
    await seedBatch(company, (trx) =>
      trx
        .insertInto(party)
        .values({
          id: anotherParty,
          readableId: "SECOND",
          name: "Another party",
          companyId: company.companyId
        })
        .execute()
    );
    const caller = as.apiKey(
      { ...paymentClaims, [page]: ["view"] },
      { caller: await keyCaller(company, { ...paymentsEdit, [page]: "View" }) }
    );

    expect(
      await updatePayment(caller, { ...input, [field]: documentId })
    ).toBeOk(saved);
    expect(await read()).toMatchObject({ [field]: documentId });
    expect(
      await updatePayment(caller, { ...input, [field]: replacementId })
    ).toBeOk(saved);
    const before = await read();
    expect(before).toMatchObject({ [field]: replacementId });
    await closeDepositDocument(company, document, documentId);

    const supplier = party === "supplier";
    const noun = supplier ? "purchase order" : "deposit document";
    for (const [link, partyId, message] of [
      [foreignId, company[partyField], `The ${noun} was not found`],
      [
        replacementId,
        anotherParty,
        `The ${noun} belongs to a different ${party}`
      ],
      [
        documentId,
        company[partyField],
        `The ${label} is ${closed} and cannot take a new ${supplier ? "prepayment" : "deposit"}`
      ]
    ] as const) {
      const result = await updatePayment(caller, {
        ...input,
        [field]: link,
        [partyField]: partyId,
        totalAmount: 600
      });
      expect.soft(result).toBeRefused({ category: "validation", message });
      expect.soft(await read()).toEqual(before);
    }
  }
);
