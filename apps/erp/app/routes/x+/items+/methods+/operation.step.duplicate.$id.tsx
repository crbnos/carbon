// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { id } = params;
  if (!id) {
    throw new Error("id not found");
  }

  const { api } = await authorize(request);
  const result = await api.items.duplicateMethodOperationStep({ id });
  if (result.error) {
    return data(
      { id: null },
      await flash(request, error(null, result.error.message))
    );
  }

  return { id: result.data.id };
}
