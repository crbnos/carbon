// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { snippets } from "../findings";
import { bannedClasses } from "./banned-classes";

describe("banned-classes", () => {
  it("flags ease-in, a curve typed by hand and a class that does not exist", () => {
    expect(
      snippets(
        bannedClasses,
        `const panel = <div className="transition ease-in" />;
const sheet = cn("data-[state=closed]:ease-in", open && "flex");
const curve = cn(\`ease-[cubic-bezier(0.4,0,0.2,1)] \${size}\`);
const title = <h1 className="text-wrap-balance" />;`
      )
    ).toHaveLength(4);
  });

  it("accepts the theme's easings and the real text classes", () => {
    expect(
      snippets(
        bannedClasses,
        `const panel = <div className="ease-in-out ease-out text-balance text-pretty" />;
const words = "please release-in time";`
      )
    ).toEqual([]);
  });
});
