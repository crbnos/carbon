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
async function serverRender(thrown: unknown, logoutAction?: string) {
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
          logoutAction={logoutAction}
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

/** What each action on the screen is: a button, a link or a form that posts. */
function actionKinds(page: Document) {
  return [...page.querySelectorAll("main a, main button")].map((element) =>
    element.closest("form")
      ? "form"
      : element.tagName === "A"
        ? "link"
        : "button"
  );
}

describe("RootErrorBoundary", () => {
  // A session whose every page fails (a console operator's, when the shell
  // cannot load) has no menu left: retry and home load the same failing shell,
  // and sign-out needs a POST.
  it.each<[string, unknown]>([
    ["a crash", new Error("SUPABASE_JWT_SECRET is required")],
    ["a 500", data("relation does not exist", { status: 500 })],
    ["a refusal", data("Forbidden", { status: 403 })],
    ["a missing page", data("Not found", { status: 404 })]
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

  // The server refuses a sign-out during maintenance and cannot receive one
  // while it restarts or is out of reach; these screens retry instead.
  it.each<[string, unknown]>([
    ["a service restarting", data("Try again in a moment.", { status: 503 })],
    ["maintenance", data({ message: "maintenance" }, { status: 503 })],
    ["a lost connection", new TypeError("Failed to fetch")]
  ])("offers no sign-out after %s", async (_, thrown) => {
    expect(actionKinds(await serverRender(thrown, "/logout"))).toEqual(
      actionKinds(await serverRender(thrown))
    );
  });

  it("offers no sign-out when the app gives none", async () => {
    expect(actionKinds(await serverRender(new Error("x")))).toEqual([
      "button",
      "link"
    ]);
  });
});
