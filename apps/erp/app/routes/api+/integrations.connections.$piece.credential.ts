// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { carbon } from "@carbon/api/carbon.server";
import { requirePermissions } from "@carbon/auth/auth.server";
import { CREDENTIAL_FIELD_PREFIX } from "@carbon/ee/integrations/credential-fields";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { integrationCredentialValidator } from "~/modules/settings/settings.models";
import { pieceConnectRefusal } from "~/modules/settings/settings.service";

export const config = {
  runtime: "nodejs"
};

/**
 * Saves a credential pasted into a workflow integration's Accounts tab — the
 * non-OAuth counterpart of the connect route and its callback. Answers the
 * fetcher with `saveIntegrationCredential`'s result: `{ saved: true }`, or
 * `{ saved: false, code }` with a `connection` code of `integration-errors.ts`.
 */
export async function action(args: ActionFunctionArgs) {
  const { client, companyId, userId, email } = await requirePermissions(
    args.request,
    { update: "settings" }
  );

  const piece = args.params.piece;
  if (!piece)
    return { data: { saved: false, code: "unavailable" }, error: null };

  // The install action's checks: a switched-off card, the plan, a withheld install.
  const refusal = await pieceConnectRefusal(client, {
    companyId,
    integrationId: piece,
    email,
    userId
  });
  if (refusal !== null) {
    return { data: { saved: false, code: refusal }, error: null };
  }

  // Read before the validator: it consumes the request body.
  const formData = await args.request.clone().formData();
  const input = await validator(integrationCredentialValidator).request(args);
  if ("invalid" in input) return input.invalid;

  // Every credential field, by its prefixed name; a multi-select sends a list.
  const values: Record<string, string | string[]> = {};
  for (const key of new Set(formData.keys())) {
    if (!key.startsWith(CREDENTIAL_FIELD_PREFIX)) continue;
    const all = formData
      .getAll(key)
      .filter((value): value is string => typeof value === "string");
    values[key] = all.length === 1 ? all[0]! : all;
  }

  return (await carbon(args.request)).settings.saveIntegrationCredential({
    piece,
    name: input.data.name,
    connectionId: input.data.connectionId,
    values
  });
}
