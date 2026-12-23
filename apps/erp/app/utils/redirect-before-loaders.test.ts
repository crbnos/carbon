// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { redirect, redirectBeforeLoaders } from "@carbon/utils/redirect";
import {
  createStaticHandler,
  data,
  type LoaderFunctionArgs,
  RouterContextProvider,
  type StaticHandlerContext
} from "react-router";
import { describe, expect, it, vi } from "vitest";

/**
 * What the router answers `request` with, as a server request runs it: the
 * middleware's own response, or the context the loaders rendered.
 */
async function query(
  handler: ReturnType<typeof createStaticHandler>,
  request: Request
) {
  let context: StaticHandlerContext | undefined;
  const response = (await handler.query(request, {
    requestContext: new RouterContextProvider(),
    generateMiddlewareResponse: async (query) => {
      const inner = await query(request);
      if (inner instanceof Response) return inner;
      context = inner;
      return new Response("rendered");
    }
  })) as Response;
  return { response, context };
}

// The shape of every entity page: a layout with a loader and an action, and an
// index route that only redirects to the details child.
function entityRoutes() {
  const layoutLoader = vi.fn(async () => ({ entity: true }));
  const layoutAction = vi.fn(async () => ({ saved: true }));
  const indexLoader = ({ params }: LoaderFunctionArgs) => {
    throw redirect(`/x/issue/${params.id}/details`);
  };
  const handler = createStaticHandler([
    {
      id: "layout",
      path: "/x/issue/:id",
      loader: layoutLoader,
      action: layoutAction,
      children: [
        {
          id: "index",
          index: true,
          loader: indexLoader,
          middleware: [redirectBeforeLoaders(indexLoader)]
        },
        { id: "details", path: "details", loader: async () => ({}) }
      ]
    }
  ]);
  const run = async (request: Request) =>
    (await query(handler, request)).response;
  return { layoutAction, layoutLoader, run };
}

describe("redirectBeforeLoaders", () => {
  it("redirects a GET of the bare URL without running the layout loader", async () => {
    const { layoutLoader, run } = entityRoutes();
    const response = await run(new Request("http://erp/x/issue/nc_1"));
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/x/issue/nc_1/details");
    expect(layoutLoader).not.toHaveBeenCalled();
  });

  it("lets a POST to the bare URL reach the layout's action", async () => {
    const { layoutAction, run } = entityRoutes();
    await run(
      new Request("http://erp/x/issue/nc_1", { body: "a=1", method: "POST" })
    );
    expect(layoutAction).toHaveBeenCalledTimes(1);
  });

  it("honours a loader that returns its redirect instead of throwing it", async () => {
    const parentLoader = vi.fn(async () => ({}));
    const indexLoader = () => redirect("/x/operations");
    const handler = createStaticHandler([
      {
        id: "shell",
        path: "/x",
        loader: parentLoader,
        children: [
          {
            id: "index",
            index: true,
            loader: indexLoader,
            middleware: [redirectBeforeLoaders(indexLoader)]
          }
        ]
      }
    ]);
    const { response } = await query(handler, new Request("http://mes/x"));
    expect(response.headers.get("Location")).toBe("/x/operations");
    expect(parentLoader).not.toHaveBeenCalled();
  });

  // Middleware sees React Router's `_routes`; in the page URL it makes a later
  // reload run only those loaders.
  it("forwards the query without _routes", async () => {
    const indexLoader = ({ request }: LoaderFunctionArgs) => {
      throw redirect(`/x/setup/chart${new URL(request.url).search}`);
    };
    const handler = createStaticHandler([
      {
        id: "setup",
        path: "/x/setup",
        loader: indexLoader,
        middleware: [redirectBeforeLoaders(indexLoader)]
      }
    ]);
    const { response } = await query(
      handler,
      new Request("http://erp/x/setup?date=2026-11-01&_routes=root%2Cx")
    );
    expect(response.headers.get("Location")).toBe(
      "/x/setup/chart?date=2026-11-01"
    );
  });

  // The MES shell shows its PIN pad for this 403 only with its own data.
  it("renders a refusal in the parent's boundary, with the parent's data", async () => {
    const shellLoader = async () => ({ shell: true });
    const indexLoader = () => {
      throw data({ message: "Pin in to continue." }, { status: 403 });
    };
    const handler = createStaticHandler([
      {
        id: "shell",
        path: "/x",
        loader: shellLoader,
        hasErrorBoundary: true,
        children: [
          {
            id: "index",
            index: true,
            loader: indexLoader,
            middleware: [redirectBeforeLoaders(indexLoader)]
          }
        ]
      }
    ]);
    const { context } = await query(handler, new Request("http://mes/x"));
    expect(context?.statusCode).toBe(403);
    expect(context?.loaderData.shell).toEqual({ shell: true });
    expect(context?.errors?.shell?.status).toBe(403);
  });

  it("leaves the details URL alone", async () => {
    const { layoutLoader, run } = entityRoutes();
    const response = await run(new Request("http://erp/x/issue/nc_1/details"));
    expect(response.status).toBe(200);
    expect(layoutLoader).toHaveBeenCalledTimes(1);
  });
});
