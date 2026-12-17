// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import { renderToStaticMarkup } from "react-dom/server";
import {
  createStaticHandler,
  createStaticRouter,
  data,
  StaticRouterProvider,
  useRouteError
} from "react-router";
import { describe, expect, it } from "vitest";
import { RootErrorBoundary } from "./RootErrorBoundary";

// What a reload of a failing page gets: the server renders the root boundary
// for whatever the loader threw. Read as HTML alone, before any hydration.
async function serverRender(thrown: unknown, signOutAction?: string) {
  const handler = createStaticHandler([
    {
      id: "root",
      path: "/",
      loader: () => {
        throw thrown;
      },
      ErrorBoundary: () => (
        <RootErrorBoundary
          error={useRouteError()}
          signOutAction={signOutAction}
        />
      )
    }
  ]);
  const context = await handler.query(new Request("http://localhost/"));
  if (context instanceof Response) throw new Error("unexpected redirect");
  const html = renderToStaticMarkup(
    <StaticRouterProvider
      router={createStaticRouter(handler.dataRoutes, context)}
      context={context}
      hydrate={false}
    />
  );
  return new DOMParser().parseFromString(html, "text/html");
}

function signOutForm(page: Document) {
  const form = page.querySelector("form");
  if (!form) return null;
  return {
    method: form.getAttribute("method"),
    action: form.getAttribute("action"),
    submits: form.querySelector('button[type="submit"]') !== null
  };
}

describe("RootErrorBoundary", () => {
  // A session whose every page fails (a console operator's, when the shell
  // cannot load) has no menu left: retry and home load the same failing shell,
  // and sign-out needs a POST.
  it.each<[string, unknown]>([
    ["a crash", new Error("SUPABASE_JWT_SECRET is required")],
    ["a 500", data("relation does not exist", { status: 500 })],
    ["a refusal", data("Forbidden", { status: 403 })],
    ["a missing page", data("Not found", { status: 404 })],
    ["a service restarting", data("Try again in a moment.", { status: 503 })],
    ["maintenance", data({ message: "maintenance" }, { status: 503 })],
    ["a lost connection", new TypeError("Failed to fetch")]
  ])(
    "offers a sign-out that posts without hydration after %s",
    async (_, thrown) => {
      expect(signOutForm(await serverRender(thrown, "/logout"))).toEqual({
        method: "post",
        action: "/logout",
        submits: true
      });
    }
  );

  it("offers no sign-out when the app gives none", async () => {
    const page = await serverRender(new Error("x"));
    expect(page.querySelector("main")?.textContent).toContain("retry");
    expect(signOutForm(page)).toBeNull();
  });
});
