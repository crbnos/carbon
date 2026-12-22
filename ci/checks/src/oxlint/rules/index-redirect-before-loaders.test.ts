// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { indexRedirectBeforeLoaders } from "./index-redirect-before-loaders";

const redirectOnly = `import { redirect } from "@carbon/utils/redirect";

export async function loader({ params }: LoaderFunctionArgs) {
  throw redirect(path.to.issueDetails(params.id));
}
`;

describe("index-redirect-before-loaders", () => {
  it("flags the shape that ran the issue layout for every hovered link", () => {
    expect(
      findings(indexRedirectBeforeLoaders, redirectOnly).map(({ line }) => line)
    ).toEqual([3]);
  });

  it("flags a const loader that returns its redirect", () => {
    expect(
      snippets(
        indexRedirectBeforeLoaders,
        "export const loader: LoaderFunction = async () => {\n  return redirect(path.to.operations);\n};"
      )
    ).toHaveLength(1);
  });

  it("accepts the route once the redirect is exported as middleware", () => {
    expect(
      snippets(
        indexRedirectBeforeLoaders,
        `${redirectOnly}\nexport const middleware = [redirectBeforeLoaders(loader)];`
      )
    ).toEqual([]);
  });

  it("is not satisfied by a middleware export that does something else", () => {
    expect(
      snippets(
        indexRedirectBeforeLoaders,
        `${redirectOnly}\nexport const middleware = [authMiddleware];`
      )
    ).toHaveLength(1);
  });

  it.each([
    "export default function Page() {\n  return null;\n}",
    "const Page = () => null;\nexport { Page as default };"
  ])("ignores an index route that renders a page: %s", (page) => {
    expect(
      snippets(indexRedirectBeforeLoaders, `${redirectOnly}\n${page}`)
    ).toEqual([]);
  });

  it("ignores a resource route", () => {
    expect(
      snippets(
        indexRedirectBeforeLoaders,
        "export async function loader() {\n  return { ok: true };\n}"
      )
    ).toEqual([]);
  });
});
