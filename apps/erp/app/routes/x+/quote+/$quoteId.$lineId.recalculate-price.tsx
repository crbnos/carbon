// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { z } from "zod";
import { priceTraceStepValidator } from "~/modules/sales/sales.models";
import { upsertQuoteLinePrices } from "~/modules/sales/sales.service";
import { getDatabaseClient } from "~/services/database.server";

const logger = getLogger("erp", "quoteid-lineid-recalculate-price");

const numberArrayValidator = z.array(z.number());

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);

  const { companyId, userId } = await authorize(
    request,
    Permissions.Sales.Quotes.Edit
  );

  const { quoteId, lineId } = params;
  if (!quoteId) throw new Error("Could not find quoteId");
  if (!lineId) throw new Error("Could not find lineId");

  const formData = await request.formData();

  const unitPricesByQuantity = numberArrayValidator.safeParse(
    JSON.parse((formData.get("unitPricesByQuantity") ?? "[]") as string)
  );

  const quantities = numberArrayValidator.safeParse(
    JSON.parse((formData.get("quantities") ?? "[]") as string)
  );

  const categoryMarkupsByQuantityValidator = z.record(
    z.string(),
    z.record(z.string(), z.number().min(0))
  );
  const categoryMarkupsByQuantity =
    categoryMarkupsByQuantityValidator.safeParse(
      JSON.parse((formData.get("categoryMarkupsByQuantity") as string) ?? "{}")
    );

  // The trace each price was resolved with, index-aligned with the prices.
  const priceTracesByQuantity = z
    .array(z.array(priceTraceStepValidator).nullable())
    .safeParse(
      JSON.parse((formData.get("priceTracesByQuantity") as string) ?? "[]")
    );

  if (unitPricesByQuantity.success === false) {
    return data(
      { data: null, errors: unitPricesByQuantity.error.issues?.[0].message },
      { status: 400 }
    );
  }

  if (quantities.success === false) {
    return data(
      { data: null, errors: quantities.error.issues?.[0].message },
      { status: 400 }
    );
  }

  if (categoryMarkupsByQuantity.success === false) {
    return data(
      { data: null, errors: "Invalid category markups" },
      { status: 400 }
    );
  }

  if (priceTracesByQuantity.success === false) {
    return data(
      { data: null, errors: "Invalid price traces" },
      { status: 400 }
    );
  }

  if (unitPricesByQuantity.data.length !== quantities.data.length) {
    return data(
      { data: null, errors: "Prices and quantities must have the same length" },
      { status: 400 }
    );
  }

  const inserts = unitPricesByQuantity.data.map((unitPrice, index) => {
    const quantity = quantities.data[index];
    const markups = categoryMarkupsByQuantity.data[quantity];
    return {
      quoteLineId: lineId,
      quantity,
      unitPrice,
      priceTrace: priceTracesByQuantity.data[index] ?? null,
      createdBy: userId,
      // discountPercent / leadTime / shippingCost are intentionally omitted so
      // upsertQuoteLinePrices preserves the user-entered values for each quantity
      // — a recalc only recomputes the unit price.
      categoryMarkups: markups ?? undefined,
      // Applying a markup is explicit cost-plus intent: that row goes back to
      // system pricing so future BOM changes reprice it. A quantity with no
      // markup omits priceSource, so a manual row keeps its manual source.
      ...(markups !== undefined ? { priceSource: "system" as const } : {})
    };
  });

  try {
    await upsertQuoteLinePrices(
      getDatabaseClient(),
      companyId,
      quoteId,
      lineId,
      inserts
    );
  } catch (err) {
    logger.error("Failed to recalculate quote line prices", { error: err });
    return data(
      { data: null, error: "Failed to recalculate quote line prices" },
      { status: 400 }
    );
  }

  return { data: null, error: null };
}
