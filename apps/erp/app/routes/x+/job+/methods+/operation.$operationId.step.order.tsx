// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);
  const { api } = await authorize(request, { "production.jobs": "Edit" });

  const updateMap = (await request.formData()).get("updates") as string;
  if (!updateMap) {
    return data(
      {},
      await flash(request, error(null, "Failed to receive a new sort order"))
    );
  }

  const updates = Object.entries(JSON.parse(updateMap)).map(([id, value]) => ({
    id,
    sortOrder: Number(value)
  }));

  const updated = await api.production.updateJobOperationStepOrder({ updates });
  if (updated.error) {
    return data(
      {},
      await flash(request, error(updated.error, "Failed to update sort order"))
    );
  }

  return { success: true };
}
