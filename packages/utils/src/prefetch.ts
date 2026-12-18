// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Lets the browser keep a prefetched response for a few seconds, so the click
 * that follows is answered from it instead of asking the server again.
 *
 *   export const middleware = [..., prefetchCacheMiddleware];
 *
 * Page data is served without a lifetime, so a `<link rel="prefetch">` was
 * never reused: the click made a second request, and the browser held it until
 * the prefetch's response arrived. Only a prefetch gets the lifetime, and only
 * `private`. The fix React Router points to for this
 * (remix-run/react-router#13255).
 *
 * A save ends that lifetime. Every request of another method changes a cookie,
 * and a prefetched response is kept for requests with the same cookies
 * (`Vary: Cookie`), so nothing read after a save is from before it: not its
 * reload, and not the page opened next.
 */
export const PREFETCH_MAX_AGE_SECONDS = 5;

// Browsers have named the header differently over the years.
const PURPOSE_HEADERS = [
  "Sec-Purpose",
  "Purpose",
  "X-Purpose",
  "Sec-Fetch-Purpose",
  "X-Moz"
];

export function isPrefetchRequest(request: Request) {
  if (request.method !== "GET") return false;
  return PURPOSE_HEADERS.some((name) =>
    request.headers.get(name)?.toLowerCase().startsWith("prefetch")
  );
}

/** Says a save happened, for as long as a prefetch from before it can live. */
const lastSave = () =>
  `carbon-last-save=${crypto.randomUUID()}; Path=/; Max-Age=${PREFETCH_MAX_AGE_SECONDS}; HttpOnly; SameSite=Lax`;

export async function prefetchCacheMiddleware<Result>(
  { request }: { request: Request },
  next: () => Promise<Result>
): Promise<Result> {
  const response = await next();
  if (!(response instanceof Response)) return response;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return withHeaders(response, [["Set-Cookie", lastSave()]]);
  }
  if (
    response.status !== 200 ||
    response.headers.has("Cache-Control") ||
    !isPrefetchRequest(request)
  ) {
    return response;
  }
  return withHeaders(response, [
    ["Cache-Control", `private, max-age=${PREFETCH_MAX_AGE_SECONDS}`],
    ["Vary", "Cookie"]
  ]);
}

function withHeaders<Result>(
  response: Result & Response,
  headers: [string, string][]
): Result {
  const add = (to: Response) => {
    for (const [name, value] of headers) to.headers.append(name, value);
  };
  try {
    add(response);
    return response;
  } catch {
    // Immutable headers (a proxied `fetch` response): copy, then add.
    const copy = new Response(response.body, response);
    add(copy);
    return copy as Result;
  }
}
