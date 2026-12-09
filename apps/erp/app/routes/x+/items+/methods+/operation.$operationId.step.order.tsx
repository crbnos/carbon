// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { api } = await authorize(request);

  const formData = await request.formData();
  const updateMap = formData.get("updates") as string;

  const { operationId } = params;
  if (!operationId) {
    return data(
      {},
      await flash(request, error(null, "Failed to receive an operation id"))
    );
  }

  if (!updateMap) {
    return data(
      {},
      await flash(request, error(null, "Failed to receive a new sort order"))
    );
  }

  const updates = Object.entries(JSON.parse(updateMap)).map(
    ([id, sortOrderString]) => ({ id, sortOrder: Number(sortOrderString) })
  );

  const updated = await api.production.updateMethodOperationStepOrder({
    operationId,
    updates
  });
  if (updated.error) {
    return data(
      {},
      await flash(request, error(updated.error, "Failed to update sort order"))
    );
  }

  // Release control that warns rather than refuses.
  if ("notice" in updated.data && typeof updated.data.notice === "string") {
    return data(
      { success: true },
      await flash(request, success(updated.data.notice))
    );
  }

  return { success: true };
}
