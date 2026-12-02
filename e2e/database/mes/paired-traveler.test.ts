// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Company, USER } from "@e2e/helpers/company";
import { interceptErpPostings } from "@e2e/helpers/erp-postings";
import { mesFloor, pairFloorUnit } from "@e2e/helpers/mes-floor";
import { expect, test } from "@e2e/helpers/test";
import {
  findTrackedEntityByCode,
  scanTraveler
} from "@mes/services/traveler.server";
import { parseTravelerCode, travelerIssueSerial } from "@mes/utils/traveler";
import { sql } from "kysely";
import { afterAll, beforeAll, vi } from "vitest";

let erp: ReturnType<typeof interceptErpPostings>;
beforeAll(() => {
  erp = interceptErpPostings();
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const stockUnit = (f: Company, serial: string) =>
  f.db
    .insertInto("trackedEntity")
    .values({
      readableId: serial,
      quantity: 1,
      status: "Available",
      sourceDocument: "Item",
      sourceDocumentId: f.partId,
      itemId: f.partId,
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();

test("resolves only an active, exact pack-out pair sharing the printed serial", async ({
  company,
  db,
  client
}) => {
  const floor = await mesFloor(company);
  const serial = " SN-123 ";
  const { source, output, binding } = await pairFloorUnit(
    company,
    floor,
    serial
  );
  const scan = (code: string) =>
    findTrackedEntityByCode(client, { companyId: company.companyId, code });
  expect(await scan(serial)).toMatchObject({
    kind: "found",
    entity: {
      id: output.id,
      companyId: company.companyId,
      readableId: serial,
      status: "Available"
    }
  });
  expect(await scan(source.id)).toMatchObject({
    kind: "found",
    entity: {
      id: source.id,
      companyId: company.companyId,
      readableId: serial,
      status: "Consumed"
    }
  });
  expect(await scan(serial.trim())).toEqual({ kind: "notFound" });
  const third = await stockUnit(company, serial);
  expect(await scan(serial)).toEqual({ kind: "ambiguous" });
  await db
    .updateTable("trackedEntity")
    .set({ readableId: "changed" })
    .where("id", "=", third.id)
    .where("companyId", "=", company.companyId)
    .execute();
  await db
    .updateTable("jobUnitPairing")
    .set({ releasedAt: sql`now()` })
    .where("id", "=", binding.id)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(await scan(serial)).toEqual({ kind: "ambiguous" });
});

test("an ID-only QR observed before a renumber does not confirm the new printed serial", async ({
  company,
  client
}) => {
  const stock = await stockUnit(company, "NEW");
  const qr = `https://labels.test/x/traveler/${stock.id}`;
  const result = await findTrackedEntityByCode(client, {
    companyId: company.companyId,
    code: parseTravelerCode(qr)!
  });
  if (result.kind !== "found")
    throw new Error("Expected the same physical unit");
  expect(travelerIssueSerial(qr, result.entity)).toBeUndefined();
  expect(travelerIssueSerial(stock.id, result.entity)).toBeUndefined();
  expect(travelerIssueSerial(qr, result.entity, "OLD")).toBe("OLD");
  expect(travelerIssueSerial("NEW", result.entity)).toBe("NEW");
});

test("delays an ID-only pack-out claim and refuses a stale chooser submission", async ({
  company,
  db,
  client
}) => {
  await db
    .updateTable("companySettings")
    .set({ serialNumberFromComponent: true })
    .where("id", "=", company.companyId)
    .execute();
  await db
    .updateTable("item")
    .set({ itemTrackingType: "Serial" })
    .where("id", "=", company.partId)
    .where("companyId", "=", company.companyId)
    .execute();
  const floor = await mesFloor(company, { quantity: 1 });
  await db
    .updateTable("jobMaterial")
    .set({ requiresSerialTracking: true, quantity: 1, estimatedQuantity: 1 })
    .where("id", "=", floor.materialId)
    .where("companyId", "=", company.companyId)
    .execute();
  const source = await stockUnit(company, "NEW");
  const args = {
    companyId: company.companyId,
    locationId: company.locationId,
    userId: USER,
    employeeId: null,
    trackedEntityId: source.id,
    at: { operationId: floor.operationId, trackedEntityId: floor.unit(1) }
  };
  expect(await scanTraveler(client, args)).toMatchObject({
    resolution: { kind: "claim", unit: { id: source.id, readableId: "NEW" } },
    claimed: null,
    error: null
  });
  expect(
    await scanTraveler(client, {
      ...args,
      confirmedChoice: true,
      expectedSerial: "OLD"
    })
  ).toMatchObject({
    resolution: null,
    claimed: null,
    error: expect.stringContaining("changed")
  });
  expect(erp.sentFor(company.companyId)).toEqual([]);
});
