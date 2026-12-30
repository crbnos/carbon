// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";

/**
 * For an index route whose loader only redirects
 * (`/x/issue/:id` → `/x/issue/:id/details`, `/x/settings` → its first page):
 *
 *   export const middleware = [redirectBeforeLoaders(loader)];
 *
 * The loaders of a matched branch run in parallel, so every parent's loader
 * ran in full for a request the index was about to redirect — once per
 * prefetch of the bare URL, and twice per click. Middleware runs before any
 * loader, so the redirect is all such a request costs.
 *
 * GET and HEAD only: a form may post to the bare URL to reach a parent's
 * action. The loader stays exported, since it is what makes a client
 * navigation to the bare URL ask the server at all. A fetcher that LOADS the
 * bare URL to read a parent's data would be redirected as well.
 *
 * A 401 or 403 the loader throws is left to the loader phase, which runs the
 * loader again and throws it there. A throw from middleware stops every
 * loader, so the parents' error boundaries would have nothing to render: an
 * unpinned MES console terminal would get the root error page, not the
 * shell's PIN pad. A loader given here must refuse before it writes, as one
 * that calls `authorize` first does: the second run then writes nothing, and
 * `authorize` logs the refusal once per request (`logPermissionDenied`). Any
 * other throw stays in middleware: a loader that writes on GET (the MES scan
 * links) may fail after its write.
 *
 * Every index route that has a loader and renders nothing must export this:
 * the `index-redirect-before-loaders` lint rule enforces it.
 */
export function redirectBeforeLoaders<Args extends { request: Request }>(
  loader: (args: Args) => unknown
) {
  return async <Result>(
    args: Args,
    next: () => Promise<Result>
  ): Promise<Result> => {
    const { method } = args.request;
    if (method === "GET" || method === "HEAD") {
      let result: unknown;
      try {
        result = await loader(args);
      } catch (thrown) {
        if (isRefusal(thrown)) return next();
        throw thrown;
      }
      // A loader may return its redirect instead of throwing it.
      if (result instanceof Response) return result as Result;
    }
    return next();
  };
}

/**
 * A thrown 401 or 403: a `Response`, or React Router's `data()`, which throws
 * a `DataWithResponseInit` (matched by shape: this package does not depend on
 * React Router).
 */
function isRefusal(thrown: unknown): boolean {
  const status =
    thrown instanceof Response
      ? thrown.status
      : typeof thrown === "object" &&
          thrown !== null &&
          (thrown as { type?: unknown }).type === "DataWithResponseInit"
        ? (thrown as { init?: { status?: unknown } | null }).init?.status
        : undefined;
  return status === 401 || status === 403;
}

const logger = getLogger("utils", "redirect");

const HOME = "/";

type RedirectTarget = FormDataEntryValue | null | undefined;

// Never a real host: only what a target resolves to against it is compared.
const BASE = "https://own.invalid";

function isOwnPath(to: RedirectTarget): to is string {
  if (typeof to !== "string" || !to.startsWith("/")) return false;
  // Resolved the way a browser resolves a Location header, rather than by
  // listing the spellings of another origin: `//host`, `/\host`, and `/` then
  // a tab or newline then `/host` (browsers drop those characters) all leave.
  try {
    return new URL(to, BASE).origin === BASE;
  } catch {
    return false;
  }
}

/** `to` when it is a path on this origin, otherwise `fallback`. */
export function safePath(to: RedirectTarget, fallback: string = HOME): string {
  return isOwnPath(to) ? to : fallback;
}

/**
 * `path` without `_routes`, React Router's single-fetch transport param: which
 * loaders one data request runs. Loaders never see it, but middleware does, so a
 * target that forwards `request.url`'s query would put it in the page URL — and a
 * later reload of that page (a company switch) then runs only those loaders and
 * fails with "No result found for routeId". Cut from the text, so the rest comes
 * back exactly as written.
 */
export function withoutRoutesParam(path: string): string {
  const beforeHash = path.split("#", 1)[0] ?? "";
  const start = beforeHash.indexOf("?");
  if (start === -1) return path;
  const params = beforeHash.slice(start + 1).split("&");
  const kept = params.filter(
    (param) => !new URLSearchParams(param).has("_routes")
  );
  if (kept.length === params.length) return path;
  const query = kept.length > 0 ? `?${kept.join("&")}` : "";
  return `${path.slice(0, start)}${query}${path.slice(beforeHash.length)}`;
}

function dropRoutesParamFromPageUrl(): void {
  const { origin, pathname, search, hash } = window.location;
  const here = `${pathname}${search}${hash}`;
  const clean = withoutRoutesParam(here);
  if (clean === here) return;
  window.history.replaceState(window.history.state, "", `${origin}${clean}`);
}

/**
 * Cleans page URLs that already carry `_routes` from an older redirect: the one
 * the page loads on (a bookmark, a reload) and any history entry Back or Forward
 * returns to. Called before hydration, so this listener runs before the router's
 * and the router never sees the param.
 */
export function keepRoutesParamOutOfPageUrl(): void {
  dropRoutesParamFromPageUrl();
  window.addEventListener("popstate", dropRoutesParamFromPageUrl);
}

/** What a browser reads `url` as, in the characters a header can hold: it drops
 *  tabs and newlines and percent-encodes the rest. Only those change, so the
 *  path stays as written — the parser's own could read as `//host`. */
function headerSafe(url: string): string {
  return url
    .replace(/[\t\n\r]/g, "")
    .replace(/\p{Surrogate}/gu, "\uFFFD")
    .replace(/[^\x20-\x7e]+/g, encodeURIComponent);
}

function redirectResponse(url: string, init: number | ResponseInit = 302) {
  const responseInit = typeof init === "number" ? { status: init } : init;
  const headers = new Headers(responseInit.headers);
  headers.set("Location", headerSafe(url));
  return new Response(null, {
    ...responseInit,
    status: responseInit.status ?? 302,
    headers
  });
}

/**
 * The only `redirect` a loader or action uses (lint enforces it). It
 * goes to a path on this origin; anything else — an absolute URL, `//host`, an
 * empty value — lands on the home page, so a destination read from a query
 * string, a form or a database row cannot send the browser off-site.
 *
 * Leaving the origin on purpose (an OAuth provider, Stripe, the other app) is
 * `redirectExternal`.
 */
export function redirect(to: RedirectTarget, init?: number | ResponseInit) {
  if (!isOwnPath(to)) {
    if (to) logger.warning("Refused a redirect target off this origin", { to });
    return redirectResponse(HOME, init);
  }
  return redirectResponse(withoutRoutesParam(headerSafe(to)), init);
}

/**
 * A redirect that leaves this origin. The URL must be one the server built —
 * never a value a request supplied — and must be http(s).
 */
export function redirectExternal(url: string, init?: number | ResponseInit) {
  let protocol: string | undefined;
  try {
    protocol = new URL(url).protocol;
  } catch {
    // not an absolute URL
  }
  if (protocol !== "https:" && protocol !== "http:") {
    logger.warning("Refused an external redirect URL that is not http(s)", {
      url
    });
    return redirectResponse(HOME, init);
  }
  return redirectResponse(url, init);
}
