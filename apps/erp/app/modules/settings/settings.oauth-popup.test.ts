// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { oauthPopupResponse } from "./settings.service";
import { OAUTH_POPUP_MESSAGE } from "./settings.utils";

describe("oauthPopupResponse", () => {
  it("renders an html page carrying the result and the fallback url", async () => {
    const response = oauthPopupResponse(
      { integration: "onshape", ok: true },
      "http://localhost:3000/x/settings/integrations"
    );
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/html");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(html).toContain(
      JSON.stringify({
        type: OAUTH_POPUP_MESSAGE,
        integration: "onshape",
        ok: true
      })
    );
    expect(html).toContain('"http://localhost:3000/x/settings/integrations"');
    expect(html).toContain(
      "opener.postMessage(message, window.location.origin)"
    );
    expect(html).toContain("window.close()");
  });
});
