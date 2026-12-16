// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";
import { path } from "~/utils/path";

// The post modal's form: `acknowledged` is set when the user accepts the
// rule violations shown to them, with the `acknowledgement` those violations
// came with, and `postingDate` dates a rental return.
const postForm = z.object({
  acknowledged: zfd.checkbox({ trueValue: "true" }),
  acknowledgement: zfd.text(z.string().optional()),
  postingDate: zfd.text(z.string().optional())
});

export async function action(args: ActionFunctionArgs) {
  const input = await validator(postForm).request(args, {
    params: ["receiptId"]
  });
  if ("invalid" in input) return input.invalid;
  const { receiptId } = input.params;
  const { api } = await authorize(args.request);
  const result = await api.inventory.postReceipt({
    receiptId,
    ...input.data
  });
  // An error, toasted by the modal.
  if (!result.data) return result;
  // A blocking rule: the violation modal reads these.
  if ("violations" in result.data) return result.data;
  throw redirect(path.to.receipt(receiptId));
}
