// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import { redirect } from "@carbon/utils/redirect";
import {
  createContext,
  type MiddlewareFunction,
  type RouterContextProvider
} from "react-router";
import {
  buildContentSecurityPolicy,
  type ContentSecurityPolicyOptions,
  createNonce,
  isCrossOriginRequestAllowed,
  isCrossSiteNavigation
} from "../lib/security";

/** Where every app receives CSP violation reports (`api+/csp-report.ts`). */
export const CSP_REPORT_PATH = "/api/csp-report";

/**
 * The strict policy on a document response. Report-only until production
 * reports are clean; enforcing it is renaming the header here.
 */
export function setStrictContentSecurityPolicy(
  headers: Headers,
  nonce: string,
  options: Omit<ContentSecurityPolicyOptions, "nonce" | "reportUri">
): void {
  if (!nonce) return;
  headers.set(
    "Content-Security-Policy-Report-Only",
    buildContentSecurityPolicy({
      ...options,
      nonce,
      reportUri: CSP_REPORT_PATH
    })
  );
}

const log = getLogger("auth", "security");

/** This request's CSP nonce; `entry.server` hands it to React Router. */
const nonceContext = createContext<string>("");

export const getNonce = (context: Readonly<RouterContextProvider>) =>
  context.get(nonceContext);

// On every response, resource and `.data` routes included: `entry.server` only
// runs for documents.
const RESPONSE_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains"
};

function withSecurityHeaders(response: Response): Response {
  const missing = Object.entries(RESPONSE_HEADERS).filter(
    ([name]) => !response.headers.has(name)
  );
  if (missing.length === 0) return response;
  try {
    for (const [name, value] of missing) response.headers.set(name, value);
    return response;
  } catch {
    // Immutable headers (a proxied `fetch` response): copy, then set.
    const copy = new Response(response.body, response);
    for (const [name, value] of missing) copy.headers.set(name, value);
    return copy;
  }
}

/**
 * Root middleware for every app: refuses cross-origin state-changing requests
 * (CSRF), issues the CSP nonce, and adds the baseline security headers.
 */
export const securityMiddleware: MiddlewareFunction<Response> = async (
  { request, context },
  next
) => {
  const { pathname } = new URL(request.url);
  if (!isCrossOriginRequestAllowed(request.method, pathname, request.headers)) {
    log.warning("Refused a cross-origin {method} {pathname}", {
      method: request.method,
      pathname,
      origin: request.headers.get("origin"),
      secFetchSite: request.headers.get("sec-fetch-site")
    });
    return withSecurityHeaders(
      new Response("Cross-origin request refused", { status: 403 })
    );
  }
  context.set(nonceContext, createNonce());
  return withSecurityHeaders(await next());
};

/**
 * For a loader that writes on GET: a link on another site must not be able to
 * trigger it through the SameSite=Lax session cookie. Behind a printed code,
 * use `mustConfirmScan`.
 */
export function rejectCrossSiteNavigation(request: Request): void {
  if (!isCrossSiteNavigation(request.headers)) return;
  const { pathname } = new URL(request.url);
  log.warning("Refused a cross-site navigation to {pathname}", { pathname });
  throw new Response("Cross-site request refused", { status: 403 });
}

const SCAN_CONFIRM_PARAM = "confirm";

/**
 * For a loader that writes on GET behind a printed code (a traveler's start
 * and end, a kanban card). A phone's camera or lens app hands the scanned link
 * to the browser as a navigation from another site, so refusing it breaks
 * scanning. True means the loader must write nothing and show the scan for the
 * person to confirm: the confirm posts to the route's action from this site.
 *
 * The confirm rides in the URL, so Back, a reload, a revalidation or the
 * return from sign-in shows it again: each of those arrives from this site and
 * would otherwise write.
 *
 * @throws a redirect to the same link marked to confirm, for a navigation
 * from another site. Call it before `authorize`, so a sign-in returns there.
 */
export function mustConfirmScan(request: Request): boolean {
  const url = new URL(request.url);
  if (url.searchParams.has(SCAN_CONFIRM_PARAM)) return true;
  if (!isCrossSiteNavigation(request.headers)) return false;
  log.info("Asked to confirm a cross-site navigation to {pathname}", {
    pathname: url.pathname
  });
  url.searchParams.set(SCAN_CONFIRM_PARAM, "1");
  throw redirect(`${url.pathname}${url.search}`);
}

/**
 * `report-uri` target for the report-only CSP. Logs a trimmed violation and
 * never fails: the reporter is the browser and nothing reads the reply.
 */
export async function cspReportAction(request: Request): Promise<Response> {
  const body = (await request.text()).slice(0, 16_384);
  try {
    const report = JSON.parse(body)["csp-report"];
    if (!report || typeof report !== "object") throw new Error("not a report");
    log.warning("CSP violation: {directive} {blocked}", {
      directive: report["effective-directive"] ?? report["violated-directive"],
      blocked: report["blocked-uri"],
      document: report["document-uri"],
      source: report["source-file"],
      line: report["line-number"]
    });
  } catch {
    log.warning("Unreadable CSP report", { body: body.slice(0, 512) });
  }
  return new Response(null, { status: 204 });
}
