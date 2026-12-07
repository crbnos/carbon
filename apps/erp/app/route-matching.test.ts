// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  createStaticHandler,
  matchRoutes,
  type RouteObject
} from "react-router";
import { describe, expect, it } from "vitest";
import routesConfig from "./routes";

type RouteEntry = {
  id: string;
  path?: string;
  index?: boolean;
  caseSensitive?: boolean;
  children?: RouteEntry[];
};

const toRoute = ({
  id,
  path,
  index,
  caseSensitive,
  children
}: RouteEntry): RouteObject =>
  index
    ? { id, path, index: true, caseSensitive }
    : { id, path, caseSensitive, children: children?.map(toRoute) };

/** The ERP's routes under the root, as the app's route config lists them. */
async function erpRoutes(): Promise<RouteObject[]> {
  const entries = (await routesConfig) as RouteEntry[];
  return [{ id: "root", path: "", children: entries.map(toRoute) }];
}

/**
 * A sample of the routes' paths with their params filled, and for some URLs
 * near them: below, in capitals, one letter longer. `matchRoutes` flattens
 * every route on each call (6 ms here, many times that on a busy CI runner),
 * so this is a regression guard of about 200 URLs. The patch was first
 * checked on 62,296 URLs over all 1,926 routes.
 */
function urlsNear(routes: RouteObject[]) {
  const urls = new Set(["/", "/x", "/X", "/nope", "/x/nope/at/all", "//x"]);
  urls.add("/x//receipt").add("/x/receipt/a%20b/details").add("/x/%E2%82%AC");
  let count = 0;
  const visit = (entries: RouteObject[], parent: string) => {
    for (const route of entries) {
      const path = route.path ? `${parent}/${route.path}` : parent;
      const url =
        path
          .split("/")
          .map((part) =>
            part.startsWith(":") ? "abc123" : part === "*" ? "a/b.pdf" : part
          )
          .join("/")
          .replace(/\?/g, "") || "/";
      const at = count++;
      if (at % 16 === 0) urls.add(url);
      if (at % 64 === 0)
        urls.add(`${url}/extra`).add(url.toUpperCase()).add(`${url}x`);
      visit(route.children ?? [], path);
    }
  };
  visit(routes, "");
  return [...urls];
}

// patches/react-router@7.18.5.patch: a data router matches through a tree of
// the fixed segments each route branch starts with, and `matchRoutes`, given
// no precomputed branches, still tries every branch in turn. The two must
// pick the same route for every URL.
describe("route matching", () => {
  it("picks the same route through the branch index as trying every branch", async () => {
    const routes = await erpRoutes();
    const handler = createStaticHandler(routes);
    let matched = 0;
    for (const path of urlsNear(routes)) {
      const url = new URL(`http://localhost${path}`);
      const plain = matchRoutes(routes, url.pathname);
      const context = await handler.query(new Request(url));
      if (context instanceof Response)
        throw new Error(`${path} answered ${context.status}`);
      if (!plain) {
        expect(context.statusCode, path).toBe(404);
        continue;
      }
      matched++;
      expect(
        context.matches.map(({ route, params }) => ({ id: route.id, params })),
        path
      ).toEqual(plain.map(({ route, params }) => ({ id: route.id, params })));
    }
    // Most of the URLs are some route's, so the comparison is not vacuous.
    expect(matched).toBeGreaterThan(100);
  }, 60_000);
});
