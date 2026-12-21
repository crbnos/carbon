// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  deferRootActionPost,
  isRootActionPost,
  isSearchParamOnlyNavigation,
  ROOT_ACTION_SAVE,
  rootShouldRevalidate
} from "./revalidate";

const url = (href: string) => new URL(href, "https://erp.test");

describe("isSearchParamOnlyNavigation", () => {
  // A mutation may change shell data (saved views, company settings), so a
  // submission must always revalidate even when the URL is unchanged.
  it.each(["POST", "PUT", "PATCH", "DELETE"])(
    "is false for a %s submission",
    (formMethod) => {
      expect(
        isSearchParamOnlyNavigation({
          currentUrl: url("/x/items/parts"),
          nextUrl: url("/x/items/parts"),
          formMethod
        })
      ).toBe(false);
    }
  );

  it("is true for a GET submission, which cannot mutate", () => {
    expect(
      isSearchParamOnlyNavigation({
        currentUrl: url("/x/items/parts"),
        nextUrl: url("/x/items/parts?search=bolt"),
        formMethod: "GET"
      })
    ).toBe(true);
  });
});

describe("isRootActionPost", () => {
  it.each([
    { formAction: "/x/items", formMethod: "POST" },
    { formAction: "/", formMethod: "GET" },
    { formAction: undefined, formMethod: undefined }
  ])("is false for $formMethod $formAction", (args) => {
    expect(isRootActionPost(args)).toBe(false);
  });
});

// What React Router passes every route after an appearance save.
const appearanceSave = {
  currentUrl: url("/x/production"),
  nextUrl: url("/x/production"),
  formAction: ROOT_ACTION_SAVE.action,
  formMethod: ROOT_ACTION_SAVE.method.toUpperCase(),
  defaultShouldRevalidate: ROOT_ACTION_SAVE.defaultShouldRevalidate
};

describe("an appearance save", () => {
  it("re-runs the root loader", () => {
    expect(rootShouldRevalidate(appearanceSave)).toBe(true);
  });

  it("re-runs no route whose own rule re-runs after every post", () => {
    const afterEveryPost = deferRootActionPost(() => true);
    expect(afterEveryPost(appearanceSave)).toBe(false);
  });
});

describe("rootShouldRevalidate", () => {
  it("skips a same-page search-param change", () => {
    expect(
      rootShouldRevalidate({
        currentUrl: url("/x/items?page=1"),
        nextUrl: url("/x/items?page=2"),
        defaultShouldRevalidate: true
      })
    ).toBe(false);
  });

  it("follows the default for any other navigation or post", () => {
    expect(
      rootShouldRevalidate({
        currentUrl: url("/x/items"),
        nextUrl: url("/x/sales"),
        defaultShouldRevalidate: true
      })
    ).toBe(true);
  });
});
