// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { makeMethodVersionValidator } from "~/modules/items/items.models";
import { getPathToMakeMethod } from "~/modules/items/ui/Methods/utils";

export async function action(args: ActionFunctionArgs) {
  const input = await validator(makeMethodVersionValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.items.createMethodVersion(input.data);
  if (result.error) return result;
  // The new Draft opens in the method editor.
  throw redirect(getPathToMakeMethod(result.data.id));
}
