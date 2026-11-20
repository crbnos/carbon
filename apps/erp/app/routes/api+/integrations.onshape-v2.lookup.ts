// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import {
  GATEWAY_SIGNATURE_HEADER,
  GATEWAY_TIMESTAMP_HEADER,
  getIntegrationsGatewaySecret,
  hasOnshapePanelConnectionFor,
  verifyGatewaySignature
} from "@carbon/ee/onshape.server";
import { getLogger } from "@carbon/logger";
import type { LoaderFunctionArgs } from "react-router";
import { data } from "react-router";

/** Node runtime: `verifyGatewaySignature` compares HMACs with `node:crypto`. */
export const config = { runtime: "nodejs" };

const logger = getLogger("erp", "integrations", "onshape-gateway");

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * The integrations gateway's question to this instance: is Onshape company X
 * connected here? No session; the gateway's HMAC is the credential. Answers
 * `{ connected }` for an active panel connection listing the id and nothing
 * else, so the gateway learns no Carbon company. An instance with no
 * `INTEGRATIONS_GATEWAY_SECRET` is not behind a gateway and has no such route.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const secret = getIntegrationsGatewaySecret();
  if (!secret) {
    return data({ error: "not-found" }, { status: 404, headers: NO_STORE });
  }

  const url = new URL(request.url);
  const verdict = verifyGatewaySignature({
    secret,
    timestamp: request.headers.get(GATEWAY_TIMESTAMP_HEADER),
    signature: request.headers.get(GATEWAY_SIGNATURE_HEADER),
    request: {
      method: request.method,
      pathname: url.pathname,
      rawQuery: url.search.slice(1)
    },
    now: Date.now() / 1000
  });
  if (!verdict.ok) {
    logger.warning("Onshape gateway lookup refused", {
      reason: verdict.reason
    });
    return data({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }

  const onshapeCompanyId =
    url.searchParams.get("onshapeCompanyId")?.trim() ?? "";
  if (!onshapeCompanyId) {
    return data(
      { error: "missing-onshape-company-id" },
      { status: 400, headers: NO_STORE }
    );
  }

  const connected = await hasOnshapePanelConnectionFor(
    getCarbonServiceRole(),
    onshapeCompanyId
  );
  if (connected.error) {
    logger.error("Onshape gateway lookup failed", { error: connected.error });
    return data({ error: "lookup-failed" }, { status: 500, headers: NO_STORE });
  }
  return data({ connected: connected.data }, { headers: NO_STORE });
}
