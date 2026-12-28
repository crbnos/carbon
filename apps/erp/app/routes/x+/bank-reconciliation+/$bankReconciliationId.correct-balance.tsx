// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { bankBalanceCorrectionFormValidator } from "~/modules/accounting/accounting.models";

export async function action(args: ActionFunctionArgs) {
  const input = await validator(bankBalanceCorrectionFormValidator).request(
    args,
    {
      params: ["bankReconciliationId"]
    }
  );
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  return api.accounting.correctBankReconciliationBalance({
    ...input.data,
    id: input.params.bankReconciliationId
  });
}
