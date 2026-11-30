// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Releasing a Pending rental unit against the live database: the unit never
// left the yard, so its billing stops at the release date and it is free
// again, with no document. Refused for a unit that is not Pending, one treated
// as a sale, one on an open rental document, and a future date.

import { datetime } from "@carbon/utils/datetime";
import { sql } from "kysely";
import { postRentalAgreement } from "~/modules/sales/sales.service";
import { invokePosting, invokeCreate } from "~/modules/shared/shared.service";
import { handlesOf } from "../../../helpers/handles";
import { type Rental, createRental } from "../../../helpers/rental";
import { expect, test } from "../../../helpers/test";
// The fixture company's timezone.
const TIME_ZONE = "America/New_York";

function release(f: Rental, returnedAt: string) {
  return invokePosting(
    handlesOf(f.ctx),
    "post-rental-agreement",
    {
      type: "release",
      rentalAgreementId: f.agreementId,
      rentalAgreementLineId: f.lineIds[0]!,
      returnedAt
    },
    postRentalAgreement
  );
}

async function setLine(
  f: Rental,
  values: { status?: "On Rent"; lessorClassification?: "Sale" }
) {
  await f.db
    .updateTable("rentalAgreementLine")
    .set(values)
    .where("id", "=", f.lineIds[0]!)
    .where("companyId", "=", f.companyId)
    .execute();
}

test("a released Pending unit stops billing and is free again", async ({
  db
}) => {
  const rental = await createRental(db);
  const lineId = rental.lineIds[0]!;
  const result = await release(rental, "2026-09-20");
  expect(result.error).toBeNull();

  const line = await db
    .selectFrom("rentalAgreementLine")
    .select(["status", sql<string | null>`"returnedAt"::text`.as("returnedAt")])
    .where("id", "=", lineId)
    .where("companyId", "=", rental.companyId)
    .executeTakeFirstOrThrow();
  expect(line).toEqual({ status: "Returned", returnedAt: "2026-09-20" });

  const periods = await db
    .selectFrom("rentalBillingPeriod")
    .select([
      sql<string>`"periodStart"::text`.as("periodStart"),
      "status",
      "isAdjustment"
    ])
    .where("rentalAgreementLineId", "=", lineId)
    .where("companyId", "=", rental.companyId)
    .execute();
  expect(
    periods.filter(
      (period) =>
        period.status === "Pending" && period.periodStart > "2026-09-20"
    )
  ).toEqual([]);
  expect(periods.filter((period) => period.isAdjustment)).toHaveLength(1);

  const fleet = await db
    .selectFrom("fleetAssets")
    .select("fleetStatus")
    .where("id", "=", rental.fixedAssetIds[0]!)
    .where("companyId", "=", rental.companyId)
    .executeTakeFirstOrThrow();
  expect(fleet.fleetStatus).toEqual("Available");

  const asset = await db
    .selectFrom("fixedAsset")
    .select("locationId")
    .where("id", "=", rental.fixedAssetIds[0]!)
    .where("companyId", "=", rental.companyId)
    .executeTakeFirstOrThrow();
  expect(asset.locationId).toEqual(rental.locationId);
});

test("an On Rent unit is not released", async ({ db }) => {
  const rental = await createRental(db);
  await setLine(rental, { status: "On Rent" });
  const result = await release(rental, "2026-09-20");
  expect(result.error?.message).toContain(
    "is On Rent; only a Pending unit can be released"
  );
});

test("a release is never dated after today", async ({ db }) => {
  const rental = await createRental(db);
  const tomorrow = datetime.today(TIME_ZONE).add({ days: 1 }).toString();
  const result = await release(rental, tomorrow);
  expect(result.error?.message).toContain(
    "The release date cannot be in the future"
  );
});

test("a unit treated as a sale is not released", async ({ db }) => {
  const rental = await createRental(db);
  await setLine(rental, { lessorClassification: "Sale" });
  const result = await release(rental, "2026-09-20");
  expect(result.error?.message).toContain(
    "is treated as a sale; return it on a rental receipt instead"
  );
});

test("a unit on an open rental shipment is not released", async ({ db }) => {
  const rental = await createRental(db);
  const shipment = await invokeCreate(handlesOf(rental.ctx), {
    type: "shipmentFromRentalAgreement",
    rentalAgreementId: rental.agreementId
  });
  expect(shipment.error).toBeNull();

  const result = await release(rental, "2026-09-20");
  expect(result.error?.message).toContain("is on shipment SHP-");
});
