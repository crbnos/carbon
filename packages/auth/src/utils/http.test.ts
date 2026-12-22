// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { safePath } from "@carbon/utils/redirect";
import { describe, expect, it } from "vitest";
import { makeRedirectToFromHere, pageReferer, staysOnForm } from "./http";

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

describe("pageReferer", () => {
  const post = (referer?: string) =>
    new Request("https://mes.test/x/issue", {
      method: "POST",
      headers: referer ? { Referer: referer } : {}
    });

  it("is never another site, a missing page or the page of a read", () => {
    expect(pageReferer(post("https://evil.test/x/operation/op-1"))).toBeNull();
    expect(pageReferer(post())).toBeNull();
    expect(pageReferer(post("not a url"))).toBeNull();
    expect(
      pageReferer(
        new Request("https://mes.test/x/issue", {
          headers: { Referer: "https://mes.test/x/operation/op-1" }
        })
      )
    ).toBeNull();
  });
});

const request = (url: string, method: string, referer?: string) =>
  new Request(url, {
    method,
    headers: referer ? { Referer: referer } : undefined
  });

describe("staysOnForm", () => {
  it("stays for a POST from the page that owns the action", () => {
    expect(
      staysOnForm(
        request(
          "https://erp.test/x/part/new",
          "POST",
          "https://erp.test/x/part/new?type=Part"
        )
      )
    ).toBe(true);
  });

  it("goes back for a POST to an action-only route from another page", () => {
    expect(
      staysOnForm(
        request(
          "https://erp.test/x/receipt/new",
          "POST",
          "https://erp.test/x/purchase-order/po_1/details"
        )
      )
    ).toBe(false);
  });
});
