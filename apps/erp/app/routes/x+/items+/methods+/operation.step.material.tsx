// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";

/**
 * Toggle a part↔step link from the step editor's "Parts" picker (method/item tier).
 */
export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const formData = await request.formData();
  const methodMaterialId = String(formData.get("materialId") ?? "");
  const methodOperationStepId = String(formData.get("stepId") ?? "");
  const linked = formData.get("linked") === "true";
  // Per-step share of the BOM line; absent/blank = the full line quantity.
  // Zero is refused — a step that uses none of a part should be unlinked.
  const rawQuantity = formData.get("quantity");
  const quantity =
    rawQuantity === null || String(rawQuantity).trim() === ""
      ? null
      : Number(rawQuantity);

  if (
    !methodMaterialId ||
    !methodOperationStepId ||
    (quantity !== null && (!Number.isFinite(quantity) || quantity <= 0))
  ) {
    return data({ success: false }, { status: 400 });
  }

  const { api } = await authorize(request);
  const result = await api.items.setMethodMaterialStepLink({
    methodMaterialId,
    methodOperationStepId,
    linked,
    quantity
  });
  if (result.error) {
    return data(
      { success: false },
      await flash(request, error(null, result.error.message))
    );
  }

  return { success: true };
}
