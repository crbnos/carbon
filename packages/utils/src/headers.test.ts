// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getClientIp,
  getPreferenceHeaders,
  getRequestHost,
  getRequestOrigin,
  getRequestProtocol,
  requestReferrer
} from "./headers";

const req = (
  headers: Record<string, string>,
  url = "http://127.0.0.1:3000/x"
) => new Request(url, { headers });

afterEach(() => vi.unstubAllEnvs());

describe("getClientIp", () => {
  it("takes the address the proxy in front of us saw, not what the caller claimed", () => {
    // The ALB appends the real client to a caller-supplied header.
    expect(
      getClientIp(req({ "x-forwarded-for": "6.6.6.6, 203.0.113.9" }))
    ).toBe("203.0.113.9");
    expect(getClientIp(req({ "x-forwarded-for": "203.0.113.9" }))).toBe(
      "203.0.113.9"
    );
  });

  it("is null when no proxy reported one", () => {
    expect(getClientIp(req({}))).toBeNull();
    expect(getClientIp(req({ "x-forwarded-for": " , " }))).toBeNull();
  });

  it("skips our own proxies when there are several (TRUSTED_PROXIES)", () => {
    vi.stubEnv("TRUSTED_PROXIES", "2");
    // Behind an ALB and then Traefik: a forged entry, the client the ALB saw,
    // then the ALB itself.
    expect(
      getClientIp(
        req({ "x-forwarded-for": "6.6.6.6, 203.0.113.9, 10.0.50.136" })
      )
    ).toBe("203.0.113.9");
    // Fewer entries than proxies: the first is the client.
    expect(getClientIp(req({ "x-forwarded-for": "203.0.113.9" }))).toBe(
      "203.0.113.9"
    );
    vi.stubEnv("TRUSTED_PROXIES", "nonsense");
    expect(
      getClientIp(req({ "x-forwarded-for": "203.0.113.9, 10.0.50.136" }))
    ).toBe("10.0.50.136");
  });
});

describe("getRequestProtocol", () => {
  it("prefers the proxy's scheme over request.url's", () => {
    expect(getRequestProtocol(req({ "x-forwarded-proto": "https" }))).toBe(
      "https"
    );
    expect(
      getRequestProtocol(req({ "x-forwarded-proto": "HTTPS, http" }))
    ).toBe("https");
  });

  it("ignores anything that is not http or https", () => {
    expect(getRequestProtocol(req({ "x-forwarded-proto": "ftp" }))).toBe(
      "http"
    );
    expect(getRequestProtocol(req({}, "https://app.carbon.ms/x"))).toBe(
      "https"
    );
  });
});

describe("getRequestHost / getRequestOrigin", () => {
  it("uses the forwarded host, then Host, then request.url", () => {
    expect(
      getRequestHost(
        req({ "x-forwarded-host": "erp.x.dev, internal", host: "127.0.0.1" })
      )
    ).toBe("erp.x.dev");
    expect(getRequestHost(req({ host: "app.carbon.ms" }))).toBe(
      "app.carbon.ms"
    );
    expect(getRequestHost({ headers: new Headers() })).toBeNull();
  });

  it("builds the public origin behind a TLS-terminating proxy", () => {
    expect(
      getRequestOrigin(
        req({ "x-forwarded-host": "erp.x.dev", "x-forwarded-proto": "https" })
      )
    ).toBe("https://erp.x.dev");
  });
});

describe("getPreferenceHeaders", () => {
  const request = (headers: Record<string, string>) =>
    new Request("https://app.carbon.ms/x", { headers });

  it("reads the locale cookie", () => {
    expect(
      getPreferenceHeaders(request({ cookie: "locale=de-DE" })).locale
    ).toBe("de-DE");
  });

  it("falls back instead of throwing on a malformed locale cookie", () => {
    expect(
      getPreferenceHeaders(
        request({ cookie: "locale=en_US!!", "accept-language": "fr-FR" })
      ).locale
    ).toBe("fr-FR");
    expect(
      getPreferenceHeaders(request({ cookie: "locale=en_US!!" })).locale
    ).toBe("en-US");
  });

  it("skips a malformed Accept-Language entry", () => {
    expect(
      getPreferenceHeaders(request({ "accept-language": "x_y!!, es-ES;q=0.8" }))
        .locale
    ).toBe("es-ES");
  });
});

describe("requestReferrer", () => {
  const referrer = (url: string, headers: Record<string, string>) =>
    requestReferrer(req(headers, url));

  it("returns the same-origin referer as a relative path", () => {
    expect(
      referrer("https://app.example.com/x/action", {
        referer: "https://app.example.com/x/part/1/details?tab=a#b"
      })
    ).toBe("/x/part/1/details?tab=a#b");
  });

  it("returns null without a referer", () => {
    expect(referrer("https://app.example.com/x", {})).toBeNull();
  });

  // The load balancer ends TLS and forwards over http, so request.url is http
  // while the browser's Referer is https.
  it.each(["https", "https, http"])(
    "accepts an https referer behind a proxy that says %s",
    (proto) => {
      expect(
        referrer("http://app.example.com/x/action", {
          referer: "https://app.example.com/x/part/1",
          "x-forwarded-proto": proto
        })
      ).toBe("/x/part/1");
    }
  );

  it.each<[string, Record<string, string>]>([
    ["a cross-origin referer", { referer: "https://evil.example.net/x/1" }],
    [
      "a cross-origin referer behind a proxy",
      {
        referer: "https://evil.example.net/x/1",
        "x-forwarded-proto": "https"
      }
    ],
    [
      "a proxy scheme that is not http or https",
      {
        referer: "javascript://app.example.com/x",
        "x-forwarded-proto": "javascript"
      }
    ]
  ])("rejects %s", (_name, headers) => {
    expect(referrer("https://app.example.com/x/action", headers)).toBeNull();
  });
});
