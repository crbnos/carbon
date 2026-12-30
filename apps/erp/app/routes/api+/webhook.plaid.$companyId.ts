// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  getPostgresClient,
  getProcessPool,
  type KyselyDatabase
} from "@carbon/database/client";
import { bankFeedWebhook, verifyPlaidWebhook } from "@carbon/ee/banking.server";
import { trigger } from "@carbon/jobs";
import type { ActionFunctionArgs } from "react-router";

export const config = { runtime: "nodejs" };

export async function action({ request, params }: ActionFunctionArgs) {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const companyId = params.companyId;
  const signature = request.headers.get("Plaid-Verification");
  if (!companyId || !signature) return new Response(null, { status: 401 });
  const body = await request.text();
  if (!(await verifyPlaidWebhook(body, signature)))
    return new Response(null, { status: 401 });
  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    return new Response(null, { status: 400 });
  }
  const db = getPostgresClient<KyselyDatabase>(getProcessPool());
  const feeds = await bankFeedWebhook(db, companyId, event);
  await Promise.all(
    feeds.map((feedId) => trigger("bank-feed-sync", { companyId, feedId }))
  );
  return { success: true };
}
