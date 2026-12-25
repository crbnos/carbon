// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { respond } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { bankReconciliationKeyValidator } from "~/modules/accounting/accounting.models";
import { path } from "~/utils/path";
export async function action(args: ActionFunctionArgs) {
  const input = await validator(bankReconciliationKeyValidator).request(args, {
    params: ["bankReconciliationId"]
  });
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const id = input.params.bankReconciliationId;
  const result = await api.accounting.deleteBankReconciliation({
    ...input.data,
    id
  });
  const detail = path.to.bankReconciliation(id, input.data.bankAccountId);
  return respond(args.request, result).redirect(path.to.bankReconciliations, {
    message: "Bank reconciliation deleted",
    onError: detail
  });
}
