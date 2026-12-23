// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { z } from "zod";

const bodyValidator = z.object({
  column: z.enum([
    "operationQuantity",
    "quantityComplete",
    "quantityScrapped",
    "quantityReworked"
  ]),
  value: z.number().min(0)
});

/** Saves one quantity cell of the job's operations table. */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { id } = params;
  if (!id) throw new Error("id not found");

  const body = bodyValidator.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return data(
      { success: false, message: "Invalid quantity" },
      { status: 400 }
    );
  }

  const { api } = await authorize(request);
  const result = await api.production.setJobOperationQuantity({
    id,
    ...body.data
  });
  if (result.error) {
    return data(
      { success: false, message: result.error.message },
      { status: result.error.status }
    );
  }
  return { success: true };
}
