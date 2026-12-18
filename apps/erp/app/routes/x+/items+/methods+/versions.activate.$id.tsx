// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { anyOf, ITEM_PAGES } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import { getRequestOrigin } from "@carbon/utils/headers";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { requestReferrer } from "~/utils/path";

const logger = getLogger("erp", "items");

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { api, companyId } = await authorize(
    request,
    anyOf(ITEM_PAGES, "Edit")
  );

  const url = new URL(request.url);
  const methodToReplace = url.searchParams.get("methodToReplace");

  const { id } = params;
  if (!id) {
    logger.warning("Method version activation called without an id");
    return { success: false, message: "Invalid operation tool id" };
  }

  // Validate redirect inputs BEFORE mutating: activation switches the live
  // BOM/BOP, so a missing query param or referrer must fail without having
  // already flipped the method.
  if (!methodToReplace) {
    logger.warning("Method version activation missing methodToReplace", {
      methodVersionId: id
    });
    return {
      success: false,
      message: "Method to replace is required"
    };
  }

  const redirectPath = requestReferrer(request)?.replace(methodToReplace, id);

  if (!redirectPath) {
    // requestReferrer returns null when the Referer is missing or points at
    // another origin.
    logger.warning("Method version activation could not resolve a redirect", {
      methodVersionId: id,
      methodToReplace,
      referer: request.headers.get("referer"),
      requestUrl: request.url,
      origin: getRequestOrigin(request)
    });
    return {
      success: false,
      message: "Failed to redirect to the correct page"
    };
  }

  // A form may carry the release note; a bare POST activates without one.
  const note = /form/.test(request.headers.get("content-type") ?? "")
    ? (await request.formData()).get("releaseNote")
    : null;
  const releaseNote =
    typeof note === "string" && note.trim() ? note.trim() : undefined;

  // The service function checks the revision lock and Edit on the page of
  // the method's item type.
  const update = await api.items.activateMethodVersion({ id, releaseNote });

  if (update.error) {
    logger.warning("Failed to activate method version", {
      methodVersionId: id,
      companyId,
      error: update.error
    });
    return {
      success: false,
      message: update.error.message || "Failed to activate method version"
    };
  }

  // Release control on warn: activated, with the lock's message (`withLockNotice`).
  const notice = "notice" in update.data ? String(update.data.notice) : null;
  const message = [releaseMessage(update.data), notice]
    .filter(Boolean)
    .join(" ");
  return redirect(
    redirectPath,
    message ? await flash(request, success(message)) : undefined
  );
}

const jobs = (n: number) => (n === 1 ? "1 open job" : `${n} open jobs`);

/** "v1.2.1 is active. 3 open jobs upgraded; 1 needs review." */
function releaseMessage(data: {
  release?: { versionLabel: string };
  rollout?: { upgraded: number; needsReview: number };
}): string | null {
  if (!data.release) return null;
  const { upgraded = 0, needsReview = 0 } = data.rollout ?? {};
  const parts = [
    upgraded > 0 && `${jobs(upgraded)} upgraded`,
    needsReview > 0 &&
      `${needsReview} ${needsReview === 1 ? "needs" : "need"} review`
  ].filter(Boolean);
  return `v${data.release.versionLabel} is active.${
    parts.length > 0 ? ` ${parts.join("; ")}.` : ""
  }`;
}
