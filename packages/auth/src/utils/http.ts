// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import { safePath, withoutRoutesParam } from "@carbon/utils/redirect";
import { path } from "./path";

const log = getLogger("auth");

export function getCurrentPath(request: Request) {
  const { pathname, search } = new URL(request.url);
  // Middleware sees `_routes` (MES runs auth there), and it must not reach a page.
  return withoutRoutesParam(`${pathname}${search}`);
}

export function makeRedirectToFromHere(request: Request) {
  const currentPath = getCurrentPath(request);
  return new URLSearchParams([["redirectTo", currentPath]]);
}

export function getRedirectTo(
  request: Request,
  defaultRedirectTo = path.to.authenticatedRoot
) {
  const url = new URL(request.url);
  return safePath(url.searchParams.get("redirectTo"), defaultRedirectTo);
}

/** Whether the request only reads: a GET or a HEAD. */
export function isRead(request: Request) {
  return request.method === "GET" || request.method === "HEAD";
}

/**
 * The page of this app a write was sent from (a form, or a fetcher in a
 * dialog), read from its Referer; null for a read, a Referer of another site,
 * or none.
 */
export function pageReferer(request: Request): URL | null {
  if (isRead(request)) return null;
  const referer = request.headers.get("Referer");
  if (!referer) return null;
  try {
    const page = new URL(referer);
    return page.origin === new URL(request.url).origin ? page : null;
  } catch {
    return null;
  }
}

/** A route's own path: a single-fetch `.data` request and a trailing slash name the same route. */
const routePath = (url: URL) =>
  url.pathname.replace(/\.data$/, "").replace(/(.)\/$/, "$1");

/** A write from the page that owns the action; one to an action-only route would land on a blank page. */
export function staysOnForm(request: Request): boolean {
  const page = pageReferer(request);
  return page !== null && routePath(page) === routePath(new URL(request.url));
}

export function isGet(request: Request) {
  return request.method.toLowerCase() === "get";
}

export function isPost(request: Request) {
  return request.method.toLowerCase() === "post";
}

export function isDelete(request: Request) {
  return request.method.toLowerCase() === "delete";
}

export function notAuthorized(message: string) {
  return new Response(message, { status: 401 });
}

export function notFound(message: string) {
  return new Response(message, { status: 404 });
}

function notAllowedMethod(message: string) {
  return new Response(message, { status: 405 });
}

export function badRequest(message: string) {
  return new Response(message, { status: 400 });
}

export function getRequiredParam(
  params: Record<string, string | undefined>,
  key: string
) {
  const value = params[key];

  if (!value) {
    throw badRequest(`Missing required request param "${key}"`);
  }

  return value;
}

export function assertIsPost(request: Request, message = "Method not allowed") {
  if (!isPost(request)) {
    throw notAllowedMethod(message);
  }
}

export function assertIsDelete(
  request: Request,
  message = "Method not allowed"
) {
  if (!isDelete(request)) {
    throw notAllowedMethod(message);
  }
}

export function parseNumberFromUrlParam(
  params: URLSearchParams,
  key: string,
  defaultValue: number
): number {
  const value = params.get(key);
  if (!value) {
    return defaultValue;
  }

  const parsed = parseInt(value, 10);
  if (isNaN(parsed)) {
    return defaultValue;
  }

  return parsed;
}

export function parseVercelId(id: string | null) {
  const parts = id?.split(":").filter(Boolean);
  if (!parts) {
    log.debug('"x-vercel-id" header not present. Running on localhost?');
    return { proxyRegion: "localhost", computeRegion: "localhost" };
  }
  const proxyRegion = parts[0];
  const computeRegion = parts[parts.length - 2];
  return { proxyRegion, computeRegion };
}
