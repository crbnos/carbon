// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { safePath } from "@carbon/utils/redirect";
import { describe, expect, it } from "vitest";
import { makeRedirectToFromHere } from "./http";

// The link a notification email carries (see buildNotificationLink).
const emailLink =
  "/api/link?event=approval-requested&documentId=po_1&companyId=co_1&documentType=purchaseOrder";

describe("makeRedirectToFromHere", () => {
  it("round-trips a URL with a query string through redirectTo", () => {
    const params = makeRedirectToFromHere(
      new Request(`https://app.carbon.ms${emailLink}`)
    );
    const login = new URL(`https://app.carbon.ms/login?${params}`);

    expect(safePath(login.searchParams.get("redirectTo"), "/x")).toBe(
      emailLink
    );
  });
});
