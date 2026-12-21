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
  const { id } = params;
  if (!id) throw new Error("Could not find id");
  const { api } = await authorize(request);

  const deleted = await api.items.deleteMethodCorrection({ id });
  if (deleted.error) {
    return data(
      { success: false },
      await flash(
        request,
        error(null, deleted.error.message ?? "Failed to delete correction")
      )
    );
  }

  return data(
    { success: true },
    await flash(request, success("Correction deleted"))
  );
}
