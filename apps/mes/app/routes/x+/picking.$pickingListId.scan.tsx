// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { pickingPermission } from "@carbon/api/postings";
import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";
import { userContext } from "#/context";
import { confirmListScan, planListScan } from "#/services/pickScan.server";
import { printTravelersOnStart } from "#/services/printing.server";
import { queueWriteGate } from "#/utils/queues";

/** A scan on the picking list: what to take, and for which kits. Reads only. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Mes.Picking.View
  );
  const code = new URL(request.url).searchParams.get("code") ?? "";
  if (!code.trim()) {
    return Response.json({ message: "Missing code" }, { status: 400 });
  }
  const result = await planListScan(client, {
    companyId,
    pickingListId: params.pickingListId!,
    code
  });
  if (!("data" in result)) {
    return Response.json(
      { message: "Could not look up this scan. Try again." },
      { status: 500 }
    );
  }
  return Response.json(result.data);
}

const confirmValidator = z.object({
  itemId: z.string().min(1),
  quantity: zfd.numeric(z.number().positive()),
  // What each line had picked when the scan was planned: [[lineId, picked]].
  expected: zfd.json(
    z
      .array(z.tuple([z.string().min(1), z.number().nonnegative()]))
      .min(1)
      .max(100)
  )
});

/** Picks the count taken, split across the kits as the scan planned. */
export async function action({ context, request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  // Picks past RLS: `post-picking` asks for no page, so the route checks it.
  const { client, userId, companyId } = await authorize(
    request,
    queueWriteGate("picking", pickingPermission)
  );
  const effectiveUserId = context.get(userContext)?.effectiveUserId ?? userId;
  const validation = await validator(confirmValidator).validate(
    await request.formData()
  );
  if (validation.error) return validationError(validation.error);

  const serviceRole = getCarbonServiceRole();
  const pickingListId = params.pickingListId!;
  const { itemId, quantity, expected } = validation.data;
  const result = await confirmListScan(
    serviceRole,
    {
      companyId,
      userId: effectiveUserId,
      pickingListId,
      itemId,
      quantity,
      expected: expected.map(([lineId, picked]) => ({ lineId, picked }))
    },
    client
  );
  if (result.error !== null) {
    return { success: false as const, message: result.error };
  }

  // The first pick moves the list out of Draft, which starts it. After the
  // pick, so a print failure never blocks it.
  await printTravelersOnStart({
    serviceRole,
    pickingListId,
    companyId,
    userId: effectiveUserId
  });
  return { success: true as const, quantity: result.data.quantity };
}
