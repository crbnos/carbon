// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";

type Outcome<T> = {
  data: T | null;
  error: { message: string; status: number } | null;
};

/** `{ success: true, data }`, or `{ success: false, message }` with the refusal's status. */
function releaseResponse<T>(result: Outcome<T>) {
  if (result.error) {
    return Response.json(
      { success: false, message: result.error.message },
      { status: result.error.status }
    );
  }
  return Response.json({ success: true, data: result.data });
}

/** GET — the version's latest release request, the approval it needs, its label, size and changes. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { api } = await authorize(request);
  return releaseResponse(
    await api.items.getMethodRelease({
      makeMethodId: params.makeMethodId ?? ""
    })
  );
}

const formValidator = z.object({
  intent: z.enum(["request", "withdraw", "approve", "reject"]),
  note: zfd.text(z.string().optional()),
  notes: zfd.text(z.string().optional())
});

/**
 * POST form `intent` — `request` (with `note`: what changed and why),
 * `withdraw`, `approve` or `reject` (with `notes`) the version's release.
 * `approve` makes the version Active and answers its `release` and `rollout`.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  const form = formValidator.safeParse(
    Object.fromEntries(await request.formData())
  );
  if (!form.success) {
    return Response.json(
      { success: false, message: "Invalid release action" },
      { status: 400 }
    );
  }
  const makeMethodId = params.makeMethodId ?? "";
  const { api } = await authorize(request);
  const { intent, note, notes } = form.data;
  switch (intent) {
    case "request":
      return releaseResponse(
        await api.items.requestMethodRelease({ makeMethodId, note: note ?? "" })
      );
    case "withdraw":
      return releaseResponse(
        await api.items.withdrawMethodRelease({ makeMethodId })
      );
    case "approve":
    case "reject":
      return releaseResponse(
        await api.items.decideMethodRelease({
          makeMethodId,
          decision: intent === "approve" ? "Approved" : "Rejected",
          notes
        })
      );
  }
}
